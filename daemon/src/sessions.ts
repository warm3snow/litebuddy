import type { AgentProvider } from './providers/types';
import { buildUserPrompt } from './attachments';
import { augmentedEnv } from './bin-path';
import { log } from './log';
import { buildSystemPrompt, detectResponseLanguage } from './system-prompt';
import { collectTurnArtifacts, snapshotOutputFiles } from './artifacts';
import { MAX_SESSION_QUEUE, type Artifact, type Attachment, type AuditEntry, type QueueItem, type QueueMode, type RunTrace, type ServerMsg, type TraceStep } from './protocol';
import type { ApprovalQueue } from './approvals';
import type { Notifier } from './notify';
import type { SessionRow, SessionStore } from './session-store';
import type { Workspace } from './workspace';
import { appendTraceSignal, startTraceRun, type TraceRun } from './trace';

interface SessionManagerOptions {
  providers: { get(id: string): AgentProvider | undefined };
  approvals: ApprovalQueue;
  notifier: Notifier;
  store: SessionStore;
  workspace: Workspace;
  broadcast: (msg: ServerMsg) => void;
  defaultProvider: () => string;
  mcpConfigFor: (opts: { sessionId: string; provider: string }) => string;
  settingsFor: (opts: { sessionId: string; provider: string }) => string;
  memoryContext?: () => string;
  audit?: (entry: AuditEntry) => void;
  traceEnabled?: () => boolean;
  providerVersion?: (id: string) => string | undefined;
}

interface SendRequest {
  sessionId?: string;
  provider?: string;
  model?: string;
  text: string;
  attachments?: Attachment[];
  mode?: QueueMode;
}

interface QueuedMessage {
  id: string;
  mode: QueueMode;
  text: string;
  attachments: Attachment[];
  model?: string;
  createdAt: number;
}

interface RunningEntry {
  abort: () => void;
  sendLive?: (item: QueuedMessage) => boolean;
  injected: Set<string>;
}

function titleFrom(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return 'New chat';
  return t.length > 24 ? t.slice(0, 24) + '…' : t;
}

function plainText(content: string): string {
  return String(content ?? '')
    .replace(/<\/(p|div|li|h[1-6]|tr|pre|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const MAX_REPLAY_CHARS = 12000;
const MAX_CONCURRENT_RUNS = Math.max(1, Number(process.env.LITEBUDDY_MAX_RUNS) || 6);
const RUN_TIMEOUT_MS = Math.max(0, Number(process.env.LITEBUDDY_RUN_TIMEOUT_MS) || 0);

const CONTINUE_PROMPT =
  'The previous run was interrupted by an app restart. Continue the task from where it stopped.';

function withConversationHistory(messages: Array<{ role: 'user' | 'assistant'; content: string }>, text: string): string {
  const lines: string[] = [];
  for (const m of messages) {
    const body = plainText(m.content);
    if (!body) continue;
    lines.push(`${m.role === 'user' ? 'User' : 'Assistant'}: ${body}`);
  }
  let history = lines.join('\n\n');
  if (history.length > MAX_REPLAY_CHARS) {
    history = '...(earlier messages truncated)\n' + history.slice(-MAX_REPLAY_CHARS);
  }
  return [
    '<conversation_history>',
    'The conversation was rewound; continue from this earlier context:',
    history,
    '</conversation_history>',
    '',
    text,
  ].join('\n');
}

async function readLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (line.trim()) onLine(line);
      }
    }
    buf += decoder.decode();
    if (buf.trim()) onLine(buf);
  } catch {
    /* stream closed early */
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let out = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
  } catch {
    /* ignore */
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
  return out;
}

export class SessionManager {
  private readonly running = new Map<string, RunningEntry>();
  private readonly queues = new Map<string, QueuedMessage[]>();

  constructor(private readonly opts: SessionManagerOptions) {}

  isRunning(sessionId: string): boolean {
    return this.running.has(sessionId);
  }

  queueMsg(sessionId: string): ServerMsg {
    return { type: 'session.queue', sessionId, items: this.queueItems(sessionId), max: MAX_SESSION_QUEUE };
  }

  private queueItems(sessionId: string): QueueItem[] {
    return (this.queues.get(sessionId) ?? []).map((item) => ({
      id: item.id,
      mode: item.mode,
      text: item.text,
      createdAt: item.createdAt,
      ...(item.attachments.length ? { attachments: item.attachments.map((a) => ({ kind: a.kind, name: a.name })) } : {}),
    }));
  }

  private broadcastQueue(sessionId: string): void {
    this.opts.broadcast(this.queueMsg(sessionId));
  }

  private recordUserMessage(sessionId: string, text: string): void {
    const id = this.opts.store.addMessage(sessionId, 'user', text);
    this.opts.broadcast({ type: 'user.message', sessionId, id, content: text });
  }

  removeQueued(sessionId: string, id: string): boolean {
    const queue = this.queues.get(sessionId);
    if (!queue?.length) return false;
    const idx = queue.findIndex((item) => item.id === id);
    if (idx < 0) return false;
    const [item] = queue.splice(idx, 1);
    if (!queue.length) this.queues.delete(sessionId);
    this.running.get(sessionId)?.injected.delete(item.id);
    this.broadcastQueue(sessionId);
    return true;
  }

  list(): SessionRow[] {
    return this.opts.store.list();
  }

  cancel(sessionId: string): void {
    const entry = this.running.get(sessionId);
    if (entry) entry.abort();
    this.opts.approvals.cancel(sessionId);
    if (this.queues.delete(sessionId)) this.broadcastQueue(sessionId);
  }

  async send(req: SendRequest): Promise<string> {
    const { broadcast } = this.opts;
    let session = req.sessionId ? this.opts.store.get(req.sessionId) : null;
    if (req.sessionId && !session) {
      broadcast({ type: 'error', code: 'session_not_found', message: 'Session not found' });
      return req.sessionId;
    }

    const requestedProvider = req.provider || undefined;
    let providerId = session?.provider ?? requestedProvider ?? this.opts.defaultProvider();
    let provider = this.opts.providers.get(providerId);
    if (!provider) {
      broadcast({ type: 'error', code: 'provider_unavailable', message: `Provider not found: ${providerId}` });
      return session?.id ?? '';
    }

    if (!session) session = this.opts.store.create(providerId, titleFrom(req.text));
    const sid = session.id;

    if (this.running.has(sid)) {
      if (req.mode) return this.enqueue(sid, req, req.mode);
      broadcast({ type: 'error', code: 'busy', message: 'This session is already running' });
      return sid;
    }
    if (this.running.size >= MAX_CONCURRENT_RUNS) {
      broadcast({
        type: 'error',
        code: 'too_many_runs',
        message: `Too many running tasks (max ${MAX_CONCURRENT_RUNS}); wait for one to finish`,
      });
      return sid;
    }

    if (requestedProvider && requestedProvider !== session.provider) {
      const next = this.opts.providers.get(requestedProvider);
      if (!next) {
        broadcast({ type: 'error', code: 'provider_unavailable', message: `Provider not found: ${requestedProvider}` });
        return sid;
      }
      providerId = requestedProvider;
      provider = next;
      const fromProvider = session.provider;
      this.opts.store.setProvider(sid, providerId);
      session.provider = providerId;
      session.nativeSessionId = null;
      if (this.opts.traceEnabled?.()) appendTraceSignal({ kind: 'provider_switch', sessionId: sid, from: fromProvider, to: providerId });
    }

    let attachments = req.attachments ?? [];
    if (attachments.length) {
      attachments = await this.opts.workspace.stageUploads(sid, attachments);
    }
    const priorMessages = this.opts.store.messages(sid);
    if (!session.language) {
      const firstUserMessage = priorMessages.find((m) => m.role === 'user')?.content ?? req.text;
      session.language = detectResponseLanguage(firstUserMessage);
      this.opts.store.setLanguage(sid, session.language);
    }
    this.recordUserMessage(sid, req.text);

    await this.execute(sid, session, provider, providerId, req.text, attachments, priorMessages, req.model);
    return sid;
  }

  private async enqueue(sid: string, req: SendRequest, mode: QueueMode): Promise<string> {
    const { broadcast } = this.opts;
    if ((this.queues.get(sid)?.length ?? 0) >= MAX_SESSION_QUEUE) {
      broadcast({ type: 'error', code: 'queue_full', message: `Queue is full (max ${MAX_SESSION_QUEUE} pending messages)` });
      return sid;
    }
    let attachments = req.attachments ?? [];
    if (attachments.length) attachments = await this.opts.workspace.stageUploads(sid, attachments);
    let queue = this.queues.get(sid) ?? [];
    if (queue.length >= MAX_SESSION_QUEUE) {
      broadcast({ type: 'error', code: 'queue_full', message: `Queue is full (max ${MAX_SESSION_QUEUE} pending messages)` });
      return sid;
    }
    const item: QueuedMessage = {
      id: crypto.randomUUID(),
      mode,
      text: req.text,
      attachments,
      model: req.model,
      createdAt: Date.now(),
    };
    queue.push(item);
    this.queues.set(sid, queue);
    this.broadcastQueue(sid);
    if (mode === 'steer') this.tryInjectSteer(sid, item);
    return sid;
  }

  private tryInjectSteer(sid: string, item: QueuedMessage): void {
    const entry = this.running.get(sid);
    if (!entry?.sendLive || entry.injected.has(item.id)) return;
    try {
      if (entry.sendLive(item)) entry.injected.add(item.id);
    } catch {
      /* stay queued and deliver after the current run */
    }
  }

  private drainNext(sid: string): void {
    if (this.running.has(sid)) return;
    const queue = this.queues.get(sid);
    if (!queue?.length) return;
    const session = this.opts.store.get(sid);
    if (!session) {
      this.queues.delete(sid);
      this.broadcastQueue(sid);
      return;
    }
    const provider = this.opts.providers.get(session.provider);
    if (!provider) {
      this.queues.delete(sid);
      this.broadcastQueue(sid);
      this.opts.broadcast({ type: 'error', code: 'provider_unavailable', message: `Provider not found: ${session.provider}` });
      return;
    }
    let idx = queue.findIndex((item) => item.mode === 'steer');
    if (idx < 0) idx = 0;
    const [item] = queue.splice(idx, 1);
    if (!queue.length) this.queues.delete(sid);
    this.broadcastQueue(sid);
    const priorMessages = this.opts.store.messages(sid);
    if (!session.language) {
      const firstUserMessage = priorMessages.find((m) => m.role === 'user')?.content ?? item.text;
      session.language = detectResponseLanguage(firstUserMessage);
      this.opts.store.setLanguage(sid, session.language);
    }
    this.opts.broadcast({
      type: 'queue.delivered',
      sessionId: sid,
      id: item.id,
      mode: item.mode,
      text: item.text,
      ...(item.attachments.length ? { attachments: item.attachments.map((a) => ({ kind: a.kind, name: a.name })) } : {}),
      live: false,
    });
    this.recordUserMessage(sid, item.text);
    void this.execute(sid, session, provider, session.provider, item.text, item.attachments, priorMessages, item.model).catch((err) => {
      this.opts.broadcast({ type: 'error', code: 'internal', message: err instanceof Error ? err.message : String(err) });
    });
  }

  async continue(sessionId: string): Promise<string> {
    const { broadcast } = this.opts;
    const session = this.opts.store.get(sessionId);
    if (!session) {
      broadcast({ type: 'error', code: 'session_not_found', message: 'Session not found' });
      return sessionId;
    }
    if (this.running.has(sessionId)) {
      broadcast({ type: 'error', code: 'busy', message: 'This session is already running' });
      return sessionId;
    }
    if (this.running.size >= MAX_CONCURRENT_RUNS) {
      broadcast({
        type: 'error',
        code: 'too_many_runs',
        message: `Too many running tasks (max ${MAX_CONCURRENT_RUNS}); wait for one to finish`,
      });
      return sessionId;
    }
    if (session.runState !== 'interrupted') {
      broadcast({ type: 'error', code: 'invalid_state', message: 'Session is not interrupted' });
      return sessionId;
    }
    const provider = this.opts.providers.get(session.provider);
    if (!provider) {
      broadcast({ type: 'error', code: 'provider_unavailable', message: `Provider not found: ${session.provider}` });
      return sessionId;
    }
    const priorMessages = this.opts.store.messages(sessionId);
    await this.execute(sessionId, session, provider, session.provider, CONTINUE_PROMPT, [], priorMessages, undefined);
    return sessionId;
  }

  private async execute(
    sid: string,
    session: SessionRow,
    provider: AgentProvider,
    providerId: string,
    text: string,
    attachments: Attachment[],
    priorMessages: Array<{ role: 'user' | 'assistant'; content: string }>,
    model: string | undefined,
  ): Promise<void> {
    const { broadcast } = this.opts;
    const round = session.nativeSessionId ? 1 : 0;
    // A rewound session keeps its retained messages in our DB but needs a fresh provider-native session,
    // so start a new CLI session and replay the retained transcript as context.
    const replayed = round === 0 && priorMessages.length > 0;
    // Cleared conversations have no retained history but still need a new provider-native session
    // so the provider does not resume the discarded transcript.
    const cliSessionId = session.nativeSessionId || (replayed || session.fresh ? crypto.randomUUID() : sid);
    const runText = replayed ? withConversationHistory(priorMessages, text) : text;
    const initialPromptText = buildUserPrompt(runText, attachments).trim();

    this.opts.store.setRunState(sid, 'running');
    broadcast({
      type: 'session.state',
      sessionId: sid,
      provider: providerId,
      title: session.title,
      running: true,
      runState: 'running',
    });
    broadcast({ type: 'run.start', sessionId: sid, provider: providerId });

    const t0 = Date.now();
    let stepCount = 0;
    let lastHtml = '';
    let resultOk: boolean | null = null;
    let resultError: string | undefined;
    let aborted = false;
    let timedOut = false;
    let abortProc: (() => void) | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    let initialUserSeen = false;
    const midSegments: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    // Guard the session as running synchronously so concurrent sends can't double-start it.
    const entry: RunningEntry = {
      abort: () => {
        aborted = true;
        try {
          abortProc?.();
        } catch {
          /* already exited */
        }
      },
      injected: new Set(),
    };
    this.running.set(sid, entry);
    let traceRun: TraceRun | null = null;
    const traceSteps: TraceStep[] = [];
    const toolTrace = new Map<string, TraceStep>();
    const toolStarted = new Map<string, number>();
    let thinkingStep: TraceStep | null = null;
    let thinkingStart = 0;
    const finishThinking = (now = Date.now()) => {
      if (!thinkingStep) return;
      thinkingStep.status = 'done';
      thinkingStep.durationMs = Math.max(0, now - thinkingStart);
      thinkingStep = null;
      thinkingStart = 0;
    };
    const collectTrace = (durationMs: number, ok: boolean): RunTrace => {
      finishThinking();
      const steps = traceSteps.filter((s) => s.kind !== 'thinking' || (s.text ?? '').trim());
      return { durationMs, ok, steps };
    };

    try {
      const outputsDir = this.opts.workspace.outputsDir(sid);
      const uploadsDir = this.opts.workspace.uploadsDir(sid);
      const outputsBefore = snapshotOutputFiles(outputsDir);
      const basePrompt = buildSystemPrompt(this.opts.memoryContext?.(), session.language ?? undefined);
      const systemPrompt = [
        basePrompt,
        `Current session directories: workspace ${this.opts.workspace.workspaceDir()}; save generated artifacts to ${outputsDir}; user uploads are in ${uploadsDir}. Mention the file names when done; new files automatically appear in the session Files directory.`,
      ].join('\n\n');
      const turn = provider.buildTurn({
        sessionId: cliSessionId,
        round,
        cwd: this.opts.workspace.workspaceDir(),
        text: runText,
        attachments,
        model: model,
        systemPrompt,
        history: priorMessages,
        mcpConfigPath: this.opts.mcpConfigFor({ sessionId: sid, provider: providerId }),
        settingsPath: this.opts.settingsFor({ sessionId: sid, provider: providerId }),
      });

      // GUI-launched apps have a narrow PATH: augment common CLI dirs so CLIs and their #!/usr/bin/env node shebangs work
      const env = augmentedEnv({ ...(process.env as Record<string, string>), ...(turn.env ?? {}) });
      const proc = Bun.spawn({
        cmd: turn.cmd,
        cwd: this.opts.workspace.workspaceDir(),
        env,
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      });

      abortProc = () => proc.kill();
      if (aborted) abortProc();
      if (RUN_TIMEOUT_MS > 0) {
        timeoutTimer = setTimeout(() => {
          timedOut = true;
          aborted = true;
          try {
            abortProc?.();
          } catch {
            /* already exited */
          }
        }, RUN_TIMEOUT_MS);
        timeoutTimer.unref?.();
      }

      if (turn.sessionId && !session.nativeSessionId) {
        session.nativeSessionId = turn.sessionId;
        this.opts.store.setNativeSessionId(sid, turn.sessionId);
      }

      let stdinClosed = false;
      const closeStdin = () => {
        if (stdinClosed) return;
        stdinClosed = true;
        try {
          void proc.stdin?.end();
        } catch {
          /* process may already be gone */
        }
      };

      if (provider.supportsLiveSteer && provider.encodeLiveSteer && turn.keepStdinOpen) {
        entry.sendLive = (item) => {
          if (aborted || !proc.stdin) return false;
          try {
            proc.stdin.write(provider.encodeLiveSteer!(item.text, item.attachments));
            return true;
          } catch {
            return false;
          }
        };
        for (const item of this.queues.get(sid) ?? []) {
          if (item.mode === 'steer') this.tryInjectSteer(sid, item);
        }
      }

      try {
        if (this.opts.traceEnabled?.()) {
          traceRun = startTraceRun({
            sessionId: sid,
            round,
            cliSessionId,
            nativeSessionId: session.nativeSessionId ?? null,
            provider: providerId,
            providerVersion: this.opts.providerVersion?.(providerId),
            model: model ?? undefined,
            cwd: this.opts.workspace.workspaceDir(),
            systemPrompt,
            userText: text,
            attachments: attachments.map((a) => ({ kind: a.kind, name: a.name, path: a.path })),
            replayed,
            priorMessages,
            cmd: turn.cmd,
            stdin: turn.stdin,
          });
        }
      } catch {
        traceRun = null;
      }

      // Write stdin; keep it open for providers that support live steer input
      try {
        if (proc.stdin) {
          if (turn.stdin) proc.stdin.write(turn.stdin);
          if (!turn.keepStdinOpen) await proc.stdin.end();
        }
      } catch {
        /* process may exit before reading stdin */
      }

      const handleLine = (line: string) => {
        traceRun?.appendRaw(line);
        for (const ev of provider.parseLine(line)) {
          if (ev.type === 'session.init') {
            if (!session!.nativeSessionId) {
              session!.nativeSessionId = ev.sessionId;
              this.opts.store.setNativeSessionId(sid, ev.sessionId);
            }
          } else if (ev.type === 'step.start') {
            stepCount++;
            const step: TraceStep = {
              kind: 'tool',
              id: ev.id,
              code: ev.code,
              title: ev.title,
              meta: ev.meta,
              detail: ev.detail,
              status: 'running',
            };
            traceSteps.push(step);
            toolTrace.set(ev.id, step);
            toolStarted.set(ev.id, Date.now());
            broadcast({ type: 'step.start', sessionId: sid, id: ev.id, code: ev.code, title: ev.title, meta: ev.meta, detail: ev.detail });
          } else if (ev.type === 'step.update') {
            const step = toolTrace.get(ev.id);
            if (step) {
              step.status = ev.status;
              if (ev.meta !== undefined) step.meta = ev.meta;
              if (ev.status !== 'running' && ev.status !== 'waiting' && step.durationMs === undefined) {
                step.durationMs = Math.max(0, Date.now() - (toolStarted.get(ev.id) ?? Date.now()));
              }
            }
            broadcast({ type: 'step.update', sessionId: sid, id: ev.id, status: ev.status, meta: ev.meta });
          } else if (ev.type === 'thinking.start') {
            finishThinking();
            thinkingStep = { kind: 'thinking', id: `think-${traceSteps.length + 1}`, text: '', status: 'running' };
            thinkingStart = Date.now();
            traceSteps.push(thinkingStep);
            broadcast({ type: 'thinking.start', sessionId: sid });
          } else if (ev.type === 'thinking.delta') {
            if (thinkingStep) {
              thinkingStep.text = ((thinkingStep.text ?? '') + ev.text).slice(0, 16000);
            }
            broadcast({ type: 'thinking.delta', sessionId: sid, text: ev.text });
          } else if (ev.type === 'thinking.end') {
            finishThinking();
            broadcast({ type: 'thinking.end', sessionId: sid });
          } else if (ev.type === 'text.delta') {
            broadcast({ type: 'text.delta', sessionId: sid, text: ev.text });
          } else if (ev.type === 'text.done') {
            lastHtml = ev.html;
            broadcast({ type: 'text.done', sessionId: sid, html: ev.html });
          } else if (ev.type === 'user.message') {
            const queue = this.queues.get(sid);
            const wanted = ev.text.trim();
            const idx =
              queue?.findIndex(
                (q) =>
                  q.mode === 'steer' &&
                  (buildUserPrompt(q.text, q.attachments).trim() === wanted || q.text.trim() === wanted)
              ) ?? -1;
            if (queue && idx >= 0) {
              const [item] = queue.splice(idx, 1);
              if (!queue.length) this.queues.delete(sid);
              this.broadcastQueue(sid);
              if (lastHtml.trim()) midSegments.push({ role: 'assistant', content: lastHtml });
              lastHtml = '';
              midSegments.push({ role: 'user', content: item.text });
              broadcast({
                type: 'queue.delivered',
                sessionId: sid,
                id: item.id,
                mode: item.mode,
                text: item.text,
                ...(item.attachments.length ? { attachments: item.attachments.map((a) => ({ kind: a.kind, name: a.name })) } : {}),
                live: true,
              });
            } else if (!initialUserSeen && wanted === initialPromptText) {
              initialUserSeen = true;
            }
          } else if (ev.type === 'run.end') {
            resultOk = ev.ok;
            resultError = ev.error;
            if (turn.keepStdinOpen) closeStdin();
          }
        }
      };

      const stdoutTask = readLines(proc.stdout as ReadableStream<Uint8Array>, handleLine);
      const stderrTask = readAll(proc.stderr as ReadableStream<Uint8Array>);
      await Promise.all([stdoutTask, proc.exited, stderrTask]);
      const stderrTail = (await stderrTask).slice(-4096);
      const exitCode = proc.exitCode;

      const ok = !aborted && exitCode === 0 && resultOk !== false && !resultError;
      const error = aborted
        ? timedOut
          ? `Timed out after ${Math.round(RUN_TIMEOUT_MS / 1000)}s`
          : 'Cancelled'
        : resultError || (ok ? undefined : exitCode !== 0 ? stderrTail.trim() || `Process exited with code ${exitCode}` : 'Run failed');

      const sessionExists = Boolean(this.opts.store.get(sid));
      let turnArtifacts: Artifact[] = [];
      if (sessionExists) {
        try {
          turnArtifacts = collectTurnArtifacts({
            sessionId: sid,
            outputsDir: this.opts.workspace.outputsDir(sid),
            before: outputsBefore,
            texts: [lastHtml, error || ''],
          });
          if (turnArtifacts.length) broadcast({ type: 'artifacts', sessionId: sid, items: turnArtifacts });
        } catch {
          /* Artifact collection failure must not break run completion */
        }
      }
      const durationMs = Date.now() - t0;
      traceRun?.finish({ exitCode, ok, aborted, error, durationMs, stderrTail });
      finishThinking();
      broadcast({ type: 'run.end', sessionId: sid, ok, durationMs, steps: stepCount, error });
      if (sessionExists) {
        for (const seg of midSegments) {
          if (seg.role === 'user') this.recordUserMessage(sid, seg.content);
          else this.opts.store.addMessage(sid, seg.role, seg.content);
        }
        this.opts.store.addMessage(sid, 'assistant', ok ? lastHtml : error || '', collectTrace(durationMs, ok));
        broadcast({
          type: 'session.state',
          sessionId: sid,
          provider: providerId,
          title: session.title,
          running: false,
          runState: 'idle',
        });

        if (!aborted) {
          this.opts.notifier.notify({
            kind: ok ? 'done' : 'error',
            sessionId: sid,
            taskTitle: session.title,
            title: ok ? 'Task complete' : 'Task failed',
            body: ok ? `Completed ${stepCount} steps` : (error || 'Run failed').slice(0, 200),
            ...(turnArtifacts.length ? { artifactCount: turnArtifacts.length } : {}),
          });
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      aborted = true;
      log('error', 'session run failed', { sessionId: sid, provider: providerId, error: message });
      const durationMs = Date.now() - t0;
      traceRun?.finish({ exitCode: -1, ok: false, aborted: true, error: message, durationMs });
      finishThinking();
      broadcast({ type: 'run.end', sessionId: sid, ok: false, durationMs, steps: stepCount, error: message });
      if (this.opts.store.get(sid)) {
        broadcast({
          type: 'session.state',
          sessionId: sid,
          provider: providerId,
          title: session.title,
          running: false,
          runState: 'idle',
        });
        for (const seg of midSegments) {
          if (seg.role === 'user') this.recordUserMessage(sid, seg.content);
          else this.opts.store.addMessage(sid, seg.role, seg.content);
        }
        this.opts.store.addMessage(sid, 'assistant', message, collectTrace(durationMs, false));
        this.opts.notifier.notify({ kind: 'error', sessionId: sid, taskTitle: session.title, title: 'Task failed', body: message.slice(0, 200) });
      }
    } finally {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      this.running.delete(sid);
      this.opts.store.setRunState(sid, 'idle');
      queueMicrotask(() => this.drainNext(sid));
    }
  }
}

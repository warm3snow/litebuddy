import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, type ServerHandle } from './server';
import { log } from './log';
import { paths } from './paths';
import { startHookServer } from './hooks';
import { getProvider } from './providers/registry';
import { applyLatestVersions, detectProviders, detectProvidersFast, getDetectedProviders, installProvider, loadCachedProviders, prefetchLatestVersions, refreshProviderLogin } from './providers/runtime';
import { PolicyGuard } from './policy';
import { ApprovalQueue } from './approvals';
import { Notifier } from './notify';
import { SessionStore } from './session-store';
import { SessionManager } from './sessions';
import { Workspace } from './workspace';
import { collectArtifacts, deleteArtifact } from './artifacts';
import { MemoryStore } from './memory';
import { DecisionLog } from './decisions';
import { DreamRunner, memoryStateFor } from './dream';
import { loadConfig, saveConfig } from './config';
import { appendAudit } from './store';
import { writeMcpConfig } from './mcp-config';
import { writeGeminiSessionConfig, writePiSessionConfig, writeSessionHookConfig } from './hook-configs';
import { appendTraceSignal } from './trace';
import { UpdateService } from './update';
import { BrowserSession, buildBrowserTools } from './tools/browser';
import { VERSION, type Artifact, type ClientMsg, type RunTrace, type ServerMsg, type SessionSummary } from './protocol';

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const token = process.env.LITEBUDDY_TOKEN || randomToken();
const port = Number(process.env.LITEBUDDY_PORT || 0) || undefined;

let server: ServerHandle | null = null;
const broadcast = (msg: ServerMsg): void => {
  server?.broadcast(msg);
};

const workspace = new Workspace();
workspace.ensure();

/** Remove stale temp files and old downloaded update packages so disk usage stays bounded. */
function cleanupOldData(): void {
  const now = Date.now();
  const sweep = (dir: string, maxAgeMs: number) => {
    let removed = 0;
    try {
      for (const name of readdirSync(dir)) {
        const file = join(dir, name);
        try {
          const st = statSync(file);
          if (st.isFile() && now - st.mtimeMs > maxAgeMs) {
            rmSync(file, { force: true });
            removed++;
          }
        } catch {
          /* skip unreadable entry */
        }
      }
    } catch {
      /* directory may not exist */
    }
    return removed;
  };
  const removedTmp = sweep(paths.tmpDir(), 24 * 60 * 60 * 1000);
  const removedUpdates = sweep(paths.updatesDir(), 7 * 24 * 60 * 60 * 1000);
  if (removedTmp || removedUpdates) log('info', 'cleanup removed stale files', { removedTmp, removedUpdates });
}
cleanupOldData();

const initialConfig = loadConfig();
const extraDeny = ((initialConfig as unknown as { policy?: { extraDeny?: string[] } }).policy?.extraDeny ?? []).filter((x) => typeof x === 'string');
const guard = new PolicyGuard({ extraDeny });
const notifier = new Notifier(broadcast);
const updater = new UpdateService({ broadcast });
const store = new SessionStore();
store.recoverInterrupted();
const memory = new MemoryStore();
const decisions = new DecisionLog();
const browser = new BrowserSession({
  headless: process.env.LITEBUDDY_BROWSER_HEADED !== '1',
  channel: process.env.LITEBUDDY_BROWSER_CHANNEL || undefined,
  onFrame: (frame) =>
    broadcast({
      type: 'live.frame',
      kind: frame.kind,
      dataUrl: frame.dataUrl,
      caption: frame.caption,
      ...(frame.interactive ? { interactive: true } : {}),
    }),
});
const browserTools = new Map(buildBrowserTools(browser).map((t) => [t.name, t]));
const memoryStateMsg = () => memoryStateFor(memory, decisions);
const approvals = new ApprovalQueue({
  notifier,
  broadcast,
  onUserDecision: (req, action) => {
    if (req.kind === 'memory') {
      appendAudit({
        ts: Date.now(),
        sessionId: req.sessionId,
        provider: req.provider,
        tool: req.tool,
        summary: `${req.title}: ${req.target}`.slice(0, 200),
        decision: action === 'allow' ? 'allow' : 'deny',
        source: 'high-risk-user',
      });
      return;
    }
    decisions.append({
      source: 'approval',
      sessionId: req.sessionId,
      provider: req.provider,
      topic: `approval-${req.tool.toLowerCase()}`,
      category: 'decision',
      decision: `User ${action === 'allow' ? 'allowed' : 'denied'} ${req.title}${req.target ? `: ${req.target}` : ''}`,
      context: 'High-risk action decision made by the user in the confirmation card',
    });
    broadcast(memoryStateMsg());
  },
  onResolved: (req, action) => {
    if (req.kind !== 'memory' || (action !== 'timeout' && action !== 'cancelled')) return;
    appendAudit({
      ts: Date.now(),
      sessionId: req.sessionId,
      provider: req.provider,
      tool: req.tool,
      summary: `${req.title}: ${req.target}`.slice(0, 200),
      decision: 'deny',
      source: action === 'timeout' ? 'high-risk-timeout' : 'high-risk-cancelled',
    });
  },
});

const hookServer = startHookServer({
  token,
  guard,
  approvals,
  audit: appendAudit,
  getProvider,
  memory,
  decisions,
  memoryState: memoryStateMsg,
  broadcast,
  browserTool: async (name, args) => {
    const tool = browserTools.get(name);
    if (!tool) throw new Error(`Unknown browser tool: ${name}`);
    return tool.handler(args);
  },
});
const hookUrl = hookServer.url;

const sessions = new SessionManager({
  providers: { get: getProvider },
  approvals,
  notifier,
  store,
  workspace,
  broadcast,
  defaultProvider: () => loadConfig().defaultProvider,
  mcpConfigFor: ({ sessionId, provider }) => writeMcpConfig({ sessionId, provider, daemonUrl: hookUrl, token }),
  settingsFor: ({ sessionId, provider }) => {
    if (provider === 'gemini') {
      try {
        return writeGeminiSessionConfig({ sessionId, hookUrl, token, daemonUrl: hookUrl }).dir;
      } catch {
        return '';
      }
    }
    if (provider === 'codex') return '';
    if (provider === 'pi') {
      try {
        return writePiSessionConfig({ sessionId, daemonUrl: hookUrl, token }).extensionPath;
      } catch {
        return '';
      }
    }
    const p = getProvider(provider);
    if (!p || p.transport === 'acp') return '';
    try {
      return writeSessionHookConfig(p, sessionId, hookUrl, token).settingsPath;
    } catch {
      return '';
    }
  },
  memoryContext: () => memory.contextForPrompt(),
  audit: appendAudit,
  traceEnabled: () => Boolean(loadConfig().trace),
  providerVersion: (id) => getDetectedProviders().find((p) => p.id === id)?.version,
});

function sessionSummaries(): SessionSummary[] {
  return sessions.list().map((s) => ({ id: s.id, provider: s.provider, title: s.title, running: sessions.isRunning(s.id), runState: s.runState, createdAt: s.createdAt, updatedAt: s.updatedAt }));
}

const artifactCache = new Map<string, { ts: number; items: Artifact[] }>();
const ARTIFACT_CACHE_TTL_MS = 5000;

function sessionHistoryMsg(sessionId: string): ServerMsg {
  const rows = store.messages(sessionId);
  const msgs: Array<{ id: number; role: 'user' | 'assistant'; content: string; createdAt: number; trace?: RunTrace }> = rows.map((m) => ({
    id: m.id,
    role: m.role,
    content: m.content,
    createdAt: m.createdAt,
    ...(m.trace ? { trace: m.trace } : {}),
  }));
  // Session-level artifact directory: every file produced or mentioned in this session, once, newest first.
  let artifacts: Artifact[] = [];
  const cached = artifactCache.get(sessionId);
  if (cached && Date.now() - cached.ts < ARTIFACT_CACHE_TTL_MS) {
    artifacts = cached.items;
  } else {
    try {
      artifacts = collectArtifacts({ sessionId, texts: rows.map((m) => m.content), limit: 100 });
      artifactCache.set(sessionId, { ts: Date.now(), items: artifacts });
    } catch {
      /* ignore collection failure */
    }
  }
  return { type: 'session.messages', sessionId, messages: msgs, artifacts };
}

loadCachedProviders();
server = startServer({
  token,
  port,
  providers: () => getDetectedProviders(),
  onConnect(ws) {
    for (const req of approvals.pending()) {
      server?.send(ws, { type: 'approval.request', ...req });
    }
    const updateState = updater.getState();
    if (updateState.status === 'checking' || updateState.status === 'downloading' || updateState.status === 'ready') {
      server?.send(ws, { type: 'update.state', ...updateState });
    }
  },
  handle(ws, msg: ClientMsg) {
    switch (msg.type) {
      case 'chat.send':
        sessions
          .send({ sessionId: msg.sessionId, provider: msg.provider, model: msg.model, text: msg.text, attachments: msg.attachments, mode: msg.mode })
          .catch((err) => {
            log('error', 'chat.send failed', { sessionId: msg.sessionId, error: err instanceof Error ? err.message : String(err) });
            broadcast({ type: 'error', code: 'internal', message: err instanceof Error ? err.message : String(err) });
          });
        break;
      case 'run.cancel':
        sessions.cancel(msg.sessionId);
        break;
      case 'login.input':
        void browser.handleLoginInput(msg);
        break;
      case 'login.open_window':
        void browser.openLoginWindow().catch((err) => {
          broadcast({ type: 'error', code: 'browser_login_window', message: err instanceof Error ? err.message : String(err) });
        });
        break;
      case 'approval.respond':
        approvals.respond(msg.id, msg.action);
        break;
      case 'session.list':
        server?.send(ws, { type: 'sessions.state', sessions: sessionSummaries() });
        break;
      case 'session.create': {
        const provider = msg.provider || loadConfig().defaultProvider;
        const s = store.create(provider, 'New chat');
        server?.send(ws, { type: 'session.state', sessionId: s.id, provider: s.provider, title: s.title, running: false, runState: s.runState });
        server?.send(ws, { type: 'sessions.state', sessions: sessionSummaries() });
        break;
      }
      case 'session.resume': {
        const s = store.get(msg.id);
        if (!s) {
          server?.send(ws, { type: 'error', code: 'session_not_found', message: 'Session not found' });
        } else {
          server?.send(ws, { type: 'session.state', sessionId: s.id, provider: s.provider, title: s.title, running: sessions.isRunning(s.id), runState: s.runState });
          server?.send(ws, sessionHistoryMsg(s.id));
          server?.send(ws, sessions.queueMsg(s.id));
        }
        break;
      }
      case 'session.continue':
        sessions
          .continue(msg.sessionId)
          .catch((err) => broadcast({ type: 'error', code: 'internal', message: err instanceof Error ? err.message : String(err) }));
        break;
      case 'session.rewind': {
        const s = store.get(msg.sessionId);
        if (!s) {
          server?.send(ws, { type: 'error', code: 'session_not_found', message: 'Session not found' });
        } else if (sessions.isRunning(s.id)) {
          server?.send(ws, { type: 'error', code: 'rewind_busy', message: 'Stop the running task before rewinding' });
        } else if (!store.rewindToUser(s.id, msg.beforeUserIndex, msg.messageId)) {
          server?.send(ws, { type: 'error', code: 'rewind_failed', message: 'Message not found; nothing was rewound' });
        } else {
          if (loadConfig().trace) appendTraceSignal({ kind: 'rewind', sessionId: s.id, beforeUserIndex: msg.beforeUserIndex });
          server?.send(ws, sessionHistoryMsg(s.id));
        }
        break;
      }
      case 'session.queue.remove':
        sessions.removeQueued(msg.sessionId, msg.id);
        break;
      case 'session.clear': {
        const s = store.get(msg.sessionId);
        if (!s) {
          server?.send(ws, { type: 'error', code: 'session_not_found', message: 'Session not found' });
        } else if (sessions.isRunning(s.id)) {
          server?.send(ws, { type: 'error', code: 'clear_busy', message: 'Stop the running task before clearing.' });
        } else {
          sessions.cancel(s.id);
          store.clear(s.id);
          server?.send(ws, { type: 'session.state', sessionId: s.id, provider: s.provider, title: s.title, running: false, runState: 'idle' });
          server?.send(ws, sessionHistoryMsg(s.id));
          broadcast({ type: 'sessions.state', sessions: sessionSummaries() });
        }
        break;
      }
      case 'session.delete':
        sessions.cancel(msg.id);
        store.delete(msg.id);
        artifactCache.delete(msg.id);
        server?.send(ws, { type: 'sessions.state', sessions: sessionSummaries() });
        break;
      case 'session.delete_all':
        for (const s of store.list()) sessions.cancel(s.id);
        store.deleteAll();
        artifactCache.clear();
        broadcast({ type: 'sessions.state', sessions: sessionSummaries() });
        break;
      case 'memory.get':
        server?.send(ws, memoryStateMsg());
        break;
      case 'memory.update':
        try {
          memory.update(msg.id, {
            ...(msg.category ? { category: memory.normalizeCategory(msg.category) } : {}),
            ...(msg.text !== undefined ? { text: msg.text } : {}),
          });
          broadcast(memoryStateMsg());
        } catch (err) {
          server?.send(ws, { type: 'error', code: 'memory_failed', message: err instanceof Error ? err.message : String(err) });
        }
        break;
      case 'memory.delete':
        try {
          memory.remove(msg.id);
          broadcast(memoryStateMsg());
        } catch (err) {
          server?.send(ws, { type: 'error', code: 'memory_failed', message: err instanceof Error ? err.message : String(err) });
        }
        break;
      case 'memory.soul.set':
        try {
          memory.setSoul(msg.text);
          broadcast(memoryStateMsg());
        } catch (err) {
          server?.send(ws, { type: 'error', code: 'memory_failed', message: err instanceof Error ? err.message : String(err) });
        }
        break;
      case 'artifact.delete':
        try {
          deleteArtifact(msg.path);
          broadcast({ type: 'artifact.deleted', sessionId: msg.sessionId, path: msg.path });
        } catch (err) {
          server?.send(ws, { type: 'error', code: 'artifact_delete_failed', message: err instanceof Error ? err.message : String(err) });
        }
        break;
      case 'update.check':
        void updater.checkAndInstall();
        break;
      case 'providers.list':
        detectProviders()
          .then((providers) => server?.send(ws, { type: 'providers.state', providers }))
          .catch((err) => server?.send(ws, { type: 'error', code: 'providers_failed', message: String(err) }));
        break;
      case 'providers.install':
        void installProvider(msg.id)
          .then(() => {
            broadcast({ type: 'providers.state', providers: getDetectedProviders() });
            server?.send(ws, { type: 'providers.action', action: 'install', id: msg.id, ok: true });
          })
          .catch((err) => {
            server?.send(ws, {
              type: 'providers.action',
              action: 'install',
              id: msg.id,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        break;
      case 'providers.refresh_login':
        void refreshProviderLogin(msg.id)
          .then((provider) => {
            if (!provider) throw new Error('Agent not found');
            broadcast({ type: 'providers.state', providers: getDetectedProviders() });
            server?.send(ws, { type: 'providers.action', action: 'refresh_login', id: msg.id, ok: true });
          })
          .catch((err) => {
            server?.send(ws, {
              type: 'providers.action',
              action: 'refresh_login',
              id: msg.id,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        break;
      case 'config.get':
        server?.send(ws, { type: 'config.state', config: loadConfig() });
        break;
      case 'config.set': {
        const cfg = saveConfig(msg.patch);
        broadcast({ type: 'config.state', config: cfg });
        break;
      }
      default:
        break;
    }
  },
});

// Print the connection URLs before any CLI probing so the app can connect immediately.
log('info', 'daemon started', { version: VERSION });
process.stdout.write(`LITEBUDDY_WS=${server.url}?token=${token}\n`);
process.stdout.write(`LITEBUDDY_HOOK=${hookServer.url}\n`);

// Fast filesystem-only detection first, then async CLI version/login probes in the background
void detectProvidersFast()
  .then((providers) => {
    if (providers.length) broadcast({ type: 'providers.state', providers });
    return detectProviders(true);
  })
  .then((providers) => broadcast({ type: 'providers.state', providers }))
  .catch((err) => log('error', 'provider detection failed', String(err)));

// Check latest runtime versions once at startup, delayed so it does not compete with first paint
setTimeout(() => {
  void prefetchLatestVersions()
    .then(() => {
      const providers = applyLatestVersions();
      if (providers.length) broadcast({ type: 'providers.state', providers });
      else return detectProviders(true).then((list) => broadcast({ type: 'providers.state', providers: list }));
    })
    .catch((err) => log('warn', 'latest version prefetch failed', String(err)));
}, 2500);

// Run Dream memory consolidation at 03:00 local time daily (catches up missed decisions on startup)
const dreamRunner = new DreamRunner({ memory, decisions, onState: (msg) => broadcast(msg) });
dreamRunner.start();

const shutdown = () => {
  log('info', 'daemon shutting down');
  dreamRunner.stop();
  server?.stop();
  hookServer.stop();
  store.close();
  void browser.close().finally(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('uncaughtException', (err) => log('error', 'uncaught exception', err instanceof Error ? err.stack || err.message : String(err)));
process.on('unhandledRejection', (reason) => log('error', 'unhandled rejection', reason instanceof Error ? reason.stack || reason.message : String(reason)));

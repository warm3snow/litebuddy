import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildUserPrompt } from '../attachments';
import { augmentedEnv, findExecutable } from '../bin-path';
import { describeTool } from '../describe';
import { textToHtml } from '../html';
import { PolicyGuard, stripMcp, type ToolKind } from '../policy';
import type { AgentEvent, Attachment, ProviderDetect, StepCode } from '../protocol';
import type { AgentProvider, TurnContext } from './types';

function codeForKind(kind: ToolKind): StepCode {
  switch (kind) {
    case 'fsRead':
    case 'fsWrite':
      return 'fs';
    case 'shell':
      return 'sh';
    case 'web':
      return 'web';
    case 'computer':
      return 'cpu';
    case 'browser':
      return 'brw';
    default:
      return 'think';
  }
}

function snippet(text: string, n = 120): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

function resultText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    const content = (result as { content?: unknown }).content;
    if (Array.isArray(content)) {
      return content
        .map((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' ? String((b as { text?: unknown }).text ?? '') : ''))
        .filter(Boolean)
        .join('\n');
    }
    if (typeof content === 'string') return content;
  }
  return '';
}

function assistantText(message: Record<string, unknown>): string {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' ? String((b as { text?: unknown }).text ?? '') : ''))
    .filter(Boolean)
    .join('\n');
}

function piSessionId(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^[^a-zA-Z0-9]+/, '').replace(/[^a-zA-Z0-9]+$/, '');
  return clean || 'lb-session';
}

async function readModels(bin: string): Promise<string[] | undefined> {
  try {
    const proc = Bun.spawn({
      cmd: [bin, '--list-models'],
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: augmentedEnv(),
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        /* already exited */
      }
    }, 3000);
    const [out, exitCode] = await Promise.all([
      new Response(proc.stdout as ReadableStream<Uint8Array>).text().catch(() => ''),
      proc.exited.catch(() => -1),
    ]);
    clearTimeout(timer);
    if (exitCode !== 0) return undefined;
    const models: string[] = [];
    for (const line of out.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('provider')) continue;
      const [provider, model] = trimmed.split(/\s+/);
      if (!provider || !model) continue;
      const id = `${provider}/${model}`;
      if (!models.includes(id)) models.push(id);
    }
    return models.length ? models.slice(0, 40) : undefined;
  } catch {
    return undefined;
  }
}

class PiProvider implements AgentProvider {
  readonly id = 'pi';
  readonly displayName = 'Pi';
  readonly supportsLiveSteer = true;
  readonly capabilities = {
    streaming: true,
    partialMessages: true,
    images: false,
    resume: true,
    subagents: false,
    hooks: 'none' as const,
  };

  private readonly guard = new PolicyGuard();
  private cachedBin: string | null | undefined;

  binPath(): string {
    if (this.cachedBin === undefined) this.cachedBin = findExecutable('pi');
    return this.cachedBin ?? 'pi';
  }

  async detect(): Promise<ProviderDetect> {
    const bin = findExecutable('pi');
    if (!bin) return { id: this.id, displayName: this.displayName, installed: false };
    const loggedIn = existsSync(join(homedir(), '.pi', 'agent', 'auth.json'));
    return {
      id: this.id,
      displayName: this.displayName,
      installed: true,
      path: bin,
      ...(loggedIn ? { loggedIn: true } : {}),
    };
  }

  async probe(bin: string): Promise<Partial<ProviderDetect>> {
    const models = await readModels(bin);
    return models?.length ? { models } : {};
  }

  buildTurn(t: TurnContext): { cmd: string[]; env?: Record<string, string>; stdin?: string; keepStdinOpen?: boolean; sessionId?: string } {
    const sessionId = piSessionId(t.sessionId);
    const args = ['--mode', 'rpc', '--no-approve', '--session-id', sessionId];
    if (t.settingsPath) args.push('--extension', t.settingsPath);
    if (t.systemPrompt) args.push('--append-system-prompt', t.systemPrompt);
    if (t.model) args.push('--model', t.model);
    if (t.extraArgs?.length) args.push(...t.extraArgs);
    const stdin = JSON.stringify({ type: 'prompt', id: 'prompt', message: buildUserPrompt(t.text, t.attachments) }) + '\n';
    return { cmd: [this.binPath(), ...args], stdin, keepStdinOpen: true, sessionId };
  }

  encodeLiveSteer(text: string, attachments?: Attachment[]): string {
    return JSON.stringify({ type: 'steer', message: buildUserPrompt(text, attachments ?? []) }) + '\n';
  }

  parseLine(line: string): AgentEvent[] {
    const trimmed = line.trim();
    if (!trimmed) return [];
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return [];
    }
    const type = msg.type;

    if (type === 'response' && msg.success === false && msg.command === 'prompt') {
      const err = typeof msg.error === 'string' && msg.error ? msg.error : 'Pi command failed';
      return [{ type: 'run.end', ok: false, error: err }];
    }

    if (type === 'session' && typeof msg.id === 'string' && msg.id) {
      return [{ type: 'session.init', sessionId: msg.id }];
    }

    if (type === 'message_start') {
      const message = msg.message as Record<string, unknown> | undefined;
      if (!message || message.role !== 'user') return [];
      const text = assistantText(message);
      return text.trim() ? [{ type: 'user.message', text }] : [];
    }

    if (type === 'message_update') {
      const ev = msg.assistantMessageEvent as Record<string, unknown> | undefined;
      if (!ev || typeof ev !== 'object') return [];
      const evType = ev.type;
      if (evType === 'text_delta' && typeof ev.delta === 'string' && ev.delta) {
        return [{ type: 'text.delta', text: ev.delta }];
      }
      if (evType === 'thinking_start') return [{ type: 'thinking.start' }];
      if (evType === 'thinking_delta' && typeof ev.delta === 'string' && ev.delta) {
        return [{ type: 'thinking.delta', text: ev.delta }];
      }
      if (evType === 'thinking_end') return [{ type: 'thinking.end' }];
      return [];
    }

    if (type === 'message_end') {
      const message = msg.message as Record<string, unknown> | undefined;
      if (!message || message.role !== 'assistant') return [];
      const stopReason = typeof message.stopReason === 'string' ? message.stopReason : '';
      if (stopReason === 'error') {
        const err = typeof message.errorMessage === 'string' && message.errorMessage ? message.errorMessage : 'Pi run failed';
        return [{ type: 'run.end', ok: false, error: err }];
      }
      if (stopReason === 'aborted') {
        return [{ type: 'run.end', ok: false, error: 'Cancelled' }];
      }
      const text = assistantText(message);
      return text.trim() ? [{ type: 'text.done', html: textToHtml(text) }] : [];
    }

    if (type === 'tool_execution_start') {
      const name = stripMcp(String(msg.toolName ?? 'tool'));
      const input = (msg.args && typeof msg.args === 'object' ? msg.args : {}) as Record<string, unknown>;
      const desc = describeTool(name, input);
      const kind = this.toolKind(name);
      return [
        {
          type: 'step.start',
          id: String(msg.toolCallId ?? crypto.randomUUID()),
          code: codeForKind(kind),
          title: desc.title,
          meta: name,
          detail: desc.target || desc.detail || undefined,
        },
      ];
    }

    if (type === 'tool_execution_end') {
      const id = String(msg.toolCallId ?? '');
      if (!id) return [];
      const out = resultText(msg.result);
      const failed = msg.isError === true;
      return [
        {
          type: 'step.update',
          id,
          status: failed ? 'error' : 'done',
          meta: failed ? `Failed · ${snippet(out) || 'Error'}` : snippet(out) || 'Done',
        },
      ];
    }

    if (type === 'agent_end') {
      const messages = Array.isArray(msg.messages) ? (msg.messages as Array<Record<string, unknown>>) : [];
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (!m || m.role !== 'assistant') continue;
        if (m.stopReason === 'error') {
          const err = typeof m.errorMessage === 'string' && m.errorMessage ? m.errorMessage : 'Pi run failed';
          return [{ type: 'run.end', ok: false, error: err }];
        }
        if (m.stopReason === 'aborted') return [{ type: 'run.end', ok: false, error: 'Cancelled' }];
        break;
      }
      return [{ type: 'run.end', ok: true }];
    }

    if (type === 'auto_retry_end' && msg.success === false) {
      const err = typeof msg.finalError === 'string' && msg.finalError ? msg.finalError : 'Pi run failed';
      return [{ type: 'run.end', ok: false, error: err }];
    }

    return [];
  }

  resumeArg(sessionId: string): string[] {
    return ['--session-id', piSessionId(sessionId)];
  }

  sessionIdOf(events: AgentEvent[]): string | null {
    const found = events.find((e) => e.type === 'session.init');
    return found && found.type === 'session.init' ? found.sessionId : null;
  }

  toolKind(tool: string): ToolKind {
    const t = stripMcp(tool).toLowerCase();
    if (t === 'find' || t === 'ls') return 'fsRead';
    return this.guard.kindOf(this.id, tool);
  }

  hookSpec() {
    return { events: [], approvalEvents: [] };
  }

  encodeHookDecision(decision: 'allow' | 'deny', reason: string): Record<string, unknown> {
    return decision === 'allow' ? {} : { block: true, reason };
  }
}

export const piProvider: AgentProvider = new PiProvider();

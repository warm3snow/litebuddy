import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { findExecutable, readVersion } from '../bin-path';
import { describeTool } from '../describe';
import { textToHtml } from '../html';
import { PolicyGuard, stripMcp, type ToolKind } from '../policy';
import type { AgentEvent, ProviderDetect, StepCode } from '../protocol';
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
  const one = String(text ?? '').replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

class GeminiProvider implements AgentProvider {
  readonly id = 'gemini';
  readonly displayName = 'Gemini CLI';
  readonly capabilities = {
    streaming: true,
    partialMessages: true,
    images: false,
    resume: true,
    subagents: false,
    hooks: 'managed-config' as const,
  };

  private readonly guard = new PolicyGuard();
  private cachedBin: string | null | undefined;

  binPath(): string {
    if (this.cachedBin === undefined) this.cachedBin = findExecutable('gemini');
    return this.cachedBin ?? 'gemini';
  }

  async detect(): Promise<ProviderDetect> {
    const bin = findExecutable('gemini');
    if (!bin) return { id: this.id, displayName: this.displayName, installed: false };
    const version = readVersion(bin, 2000);
    const loggedIn = existsSync(join(homedir(), '.gemini'));
    return {
      id: this.id,
      displayName: this.displayName,
      installed: true,
      version,
      path: bin,
      loggedIn,
      models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'],
    };
  }

  buildTurn(t: TurnContext): { cmd: string[]; env?: Record<string, string>; stdin?: string } {
    const prompt = t.systemPrompt ? `${t.systemPrompt}\n\n---\n\n${t.text}` : t.text;
    const args = ['-p', prompt, '--output-format', 'stream-json', '--approval-mode', 'default'];
    if (t.model) args.push('--model', t.model);
    if (t.round > 0) args.push(...this.resumeArg(t.sessionId));
    if (t.extraArgs?.length) args.push(...t.extraArgs);
    const env: Record<string, string> = {};
    if (t.settingsPath) env.GEMINI_CLI_HOME = t.settingsPath;
    return { cmd: [this.binPath(), ...args], env };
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

    if (type === 'init') {
      const sid = msg.session_id ?? msg.sessionId;
      return typeof sid === 'string' && sid ? [{ type: 'session.init', sessionId: sid }] : [];
    }
    if (type === 'message') {
      const role = msg.role;
      if (typeof role === 'string' && role !== 'assistant' && role !== 'model') return [];
      const content = typeof msg.content === 'string' ? msg.content : '';
      if (!content) return [];
      if (msg.delta === true) return [{ type: 'text.delta', text: content }];
      return [{ type: 'text.done', html: textToHtml(content) }];
    }
    if (type === 'tool_call') {
      const name = stripMcp(String(msg.tool_name ?? msg.name ?? 'tool'));
      const input = (msg.parameters ?? msg.args ?? msg.input ?? {}) as Record<string, unknown>;
      const desc = describeTool(name, input);
      const kind = this.toolKind(name);
      return [
        {
          type: 'step.start',
          id: String(msg.tool_id ?? msg.call_id ?? crypto.randomUUID()),
          code: codeForKind(kind),
          title: desc.title,
          meta: name,
          detail: desc.target || desc.detail || undefined,
        },
      ];
    }
    if (type === 'tool_result') {
      const id = String(msg.tool_id ?? msg.call_id ?? '');
      if (!id) return [];
      const out = typeof msg.output === 'string' ? msg.output : typeof msg.error === 'string' ? msg.error : '';
      const failed = msg.status === 'error' || msg.status === 'failed' || Boolean(msg.error);
      return [{ type: 'step.update', id, status: failed ? 'error' : 'done', meta: failed ? `Failed · ${snippet(out)}` : snippet(out) || 'Done' }];
    }
    if (type === 'result') {
      const ok = msg.status === 'success' || msg.status === undefined;
      const err = msg.error as { message?: string } | string | undefined;
      const message = typeof err === 'string' ? err : err?.message;
      return [{ type: 'run.end', ok, error: ok ? undefined : message || String(msg.status ?? 'Run failed') }];
    }
    if (type === 'error') {
      const err = msg.error as { message?: string } | string | undefined;
      return [{ type: 'run.end', ok: false, error: typeof err === 'string' ? err : err?.message || 'Gemini run failed' }];
    }
    return [];
  }

  resumeArg(sessionId: string): string[] {
    return ['-r', sessionId];
  }

  sessionIdOf(events: AgentEvent[]): string | null {
    const found = events.find((e) => e.type === 'session.init');
    return found && found.type === 'session.init' ? found.sessionId : null;
  }

  toolKind(tool: string): ToolKind {
    const t = stripMcp(tool).toLowerCase();
    if (t === 'run_shell_command' || t === 'shell') return 'shell';
    if (t === 'write_file' || t === 'replace' || t === 'edit_file') return 'fsWrite';
    if (t === 'read_file' || t === 'read_many_files' || t === 'glob' || t === 'grep_search') return 'fsRead';
    if (t === 'web_fetch' || t === 'google_web_search') return 'web';
    return this.guard.kindOf(this.id, tool);
  }

  hookSpec() {
    return { events: ['BeforeTool', 'AfterTool'], approvalEvents: ['BeforeTool'] };
  }

  encodeHookDecision(decision: 'allow' | 'deny', reason: string): Record<string, unknown> {
    return { decision: decision === 'allow' ? 'allow' : 'deny', reason };
  }
}

export const geminiProvider: AgentProvider = new GeminiProvider();

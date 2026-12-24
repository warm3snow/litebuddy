import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findExecutable, readVersion } from '../bin-path';
import { describeTool } from '../describe';
import { textToHtml } from '../html';
import { PolicyGuard, stripMcp, type ToolKind } from '../policy';
import type { AgentEvent, ProviderDetect, StepCode } from '../protocol';
import type { AgentProvider, TurnContext } from './types';

function tomlString(v: string): string {
  return JSON.stringify(v);
}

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

class CodexProvider implements AgentProvider {
  readonly id = 'codex';
  readonly displayName = 'Codex';
  readonly capabilities = {
    streaming: true,
    partialMessages: false,
    images: false,
    resume: true,
    subagents: false,
    hooks: 'none' as const,
  };

  private readonly guard = new PolicyGuard();
  private cachedBin: string | null | undefined;

  binPath(): string {
    if (this.cachedBin === undefined) this.cachedBin = findExecutable('codex');
    return this.cachedBin ?? 'codex';
  }

  async detect(): Promise<ProviderDetect> {
    const bin = findExecutable('codex');
    if (!bin) return { id: this.id, displayName: this.displayName, installed: false };
    const version = readVersion(bin, 2000);
    const loggedIn = existsSync(join(process.env.HOME ?? '', '.codex'));
    return {
      id: this.id,
      displayName: this.displayName,
      installed: true,
      version,
      path: bin,
      loggedIn,
      models: ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-6-astra', 'gpt-5.6-luna', 'gpt-5.3-codex', 'gpt-5.2-codex'],
    };
  }

  private mcpOverrides(mcpConfigPath?: string): string[] {
    if (!mcpConfigPath || !existsSync(mcpConfigPath)) return [];
    try {
      const cfg = JSON.parse(readFileSync(mcpConfigPath, 'utf8')) as {
        mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }>;
      };
      const server = cfg.mcpServers?.litebuddy;
      if (!server?.command) return [];
      const args: string[] = [];
      args.push('-c', `mcp_servers.litebuddy.command=${tomlString(server.command)}`);
      if (server.args?.length) {
        args.push('-c', `mcp_servers.litebuddy.args=[${server.args.map(tomlString).join(',')}]`);
      }
      if (server.env && Object.keys(server.env).length) {
        const entries = Object.entries(server.env).map(([k, v]) => `${k}=${tomlString(v)}`).join(',');
        args.push('-c', `mcp_servers.litebuddy.env={${entries}}`);
      }
      return args;
    } catch {
      return [];
    }
  }

  buildTurn(t: TurnContext): { cmd: string[]; env?: Record<string, string> } {
    const flags = [
      '-c',
      'approval_policy="on-request"',
      '-c',
      'sandbox_mode="workspace-write"',
      ...this.mcpOverrides(t.mcpConfigPath),
    ];
    if (t.model) flags.push('--model', t.model);
    if (t.extraArgs?.length) flags.push(...t.extraArgs);

    const prompt = this.buildPrompt(t);
    const common = ['--json', '--skip-git-repo-check'];
    // `codex exec resume` has no -C/--cd option; the spawned process cwd is inherited instead
    const cmd =
      t.round > 0
        ? [this.binPath(), 'exec', 'resume', ...common, ...flags, t.sessionId, prompt]
        : [this.binPath(), 'exec', ...common, '-C', t.cwd, ...flags, prompt];
    return { cmd };
  }

  private buildPrompt(t: TurnContext): string {
    const atts = t.attachments.length
      ? '\n\n<attachments>\n' +
        t.attachments.map((a) => `- [${a.kind}] ${a.name} → ${a.path}`).join('\n') +
        '\n</attachments>\n(These are local absolute paths; read them when needed; write generated artifacts to ~/.litebuddy/outputs/)'
      : '';
    const sys = t.systemPrompt ? `${t.systemPrompt}\n\n---\n\n` : '';
    return sys + t.text + atts;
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

    if (type === 'thread.started' && typeof msg.thread_id === 'string') {
      return [{ type: 'session.init', sessionId: msg.thread_id }];
    }
    if (type === 'turn.completed') {
      return [{ type: 'run.end', ok: true }];
    }
    if (type === 'turn.failed' || type === 'error') {
      const e = (msg.error as { message?: string } | undefined)?.message ?? (typeof msg.message === 'string' ? msg.message : 'Codex run failed');
      return [{ type: 'run.end', ok: false, error: e }];
    }
    if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
      const item = (msg.item ?? {}) as Record<string, unknown>;
      const itemType = String(item.type ?? '');
      const itemId = String(item.id ?? crypto.randomUUID());
      const status = String(item.status ?? '');

      if (itemType === 'command_execution') {
        const cmd = String(item.command ?? '');
        if (type === 'item.started') {
          const desc = describeTool('command_execution', { command: cmd });
          return [{ type: 'step.start', id: itemId, code: 'sh', title: desc.title, meta: 'command_execution', detail: cmd }];
        }
        if (type === 'item.completed') {
          const out = String(item.aggregated_output ?? '');
          const failed = item.exit_code !== undefined && item.exit_code !== 0;
          return [{ type: 'step.update', id: itemId, status: failed ? 'error' : 'done', meta: failed ? `Failed · ${snippet(out)}` : snippet(out) || 'Done' }];
        }
        return [];
      }
      if (itemType === 'file_change') {
        const changes = Array.isArray(item.changes) ? (item.changes as Array<Record<string, unknown>>) : [];
        const files = changes.map((c) => String(c.path ?? '')).filter(Boolean);
        if (type === 'item.started') {
          return [{ type: 'step.start', id: itemId, code: 'fs', title: 'Edit file', meta: 'file_change', detail: files.join('\n') }];
        }
        if (type === 'item.completed') {
          return [{ type: 'step.update', id: itemId, status: status === 'failed' || status === 'declined' ? 'error' : 'done', meta: files.length ? `${files.length} files` : 'Done' }];
        }
        return [];
      }
      if (itemType === 'mcp_tool_call') {
        const tool = String(item.tool ?? item.name ?? 'mcp_tool');
        if (type === 'item.started') {
          const desc = describeTool(tool, (item.arguments as Record<string, unknown>) ?? {});
          const kind = this.guard.kindOf(this.id, stripMcp(tool));
          return [{ type: 'step.start', id: itemId, code: codeForKind(kind), title: desc.title, meta: stripMcp(tool), detail: desc.target || undefined }];
        }
        if (type === 'item.completed') {
          const failed = status === 'failed';
          return [{ type: 'step.update', id: itemId, status: failed ? 'error' : 'done', meta: failed ? 'Failed' : 'Done' }];
        }
        return [];
      }
      if (itemType === 'agent_message') {
        const text = String(item.text ?? '').trim();
        if (!text) return [];
        // Both commentary and final_answer become text.done; the latter overrides the former
        return [{ type: 'text.done', html: textToHtml(text) }];
      }
      return [];
    }
    return [];
  }

  resumeArg(sessionId: string): string[] {
    return ['exec', 'resume', sessionId];
  }

  sessionIdOf(events: AgentEvent[]): string | null {
    const found = events.find((e) => e.type === 'session.init');
    return found && found.type === 'session.init' ? found.sessionId : null;
  }

  toolKind(tool: string): ToolKind {
    const t = stripMcp(tool).toLowerCase();
    if (t === 'command_execution') return 'shell';
    if (t === 'file_change' || t === 'apply_patch') return 'fsWrite';
    return this.guard.kindOf(this.id, tool);
  }

  hookSpec() {
    return { events: [], approvalEvents: [] };
  }

  encodeHookDecision(decision: 'allow' | 'deny', reason: string): Record<string, unknown> {
    return { decision, reason };
  }
}

export const codexProvider: AgentProvider = new CodexProvider();

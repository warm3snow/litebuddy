import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildUserPrompt } from '../attachments';
import { describeTool } from '../describe';
import { PolicyGuard, stripMcp, type ToolKind } from '../policy';
import type { AgentEvent, ProviderDetect, StepCode } from '../protocol';
import type { AgentProvider, TurnContext } from './types';
import { codebuddyProvider, CODEBUDDY_SYSTEM_PROMPT } from './codebuddy';

function codeForKind(kind: ToolKind, tool: string): StepCode {
  switch (kind) {
    case 'fsRead':
    case 'fsWrite':
      return 'fs';
    case 'shell':
      return 'sh';
    case 'web':
      return 'web';
    case 'computer':
      return tool.toLowerCase() === 'computer_screenshot' ? 'shot' : 'cpu';
    case 'browser':
      return 'brw';
    default:
      return 'think';
  }
}

class ClaudeProvider implements AgentProvider {
  readonly id = 'claude';
  readonly displayName = 'Claude Code';
  readonly capabilities = {
    streaming: true,
    partialMessages: true,
    images: false,
    resume: true,
    subagents: true,
    hooks: 'native' as const,
  };

  private readonly guard = new PolicyGuard();
  private cachedBin: string | null | undefined;

  binPath(): string {
    if (this.cachedBin === undefined) this.cachedBin = Bun.which('claude') ?? null;
    return this.cachedBin ?? 'claude';
  }

  async detect(): Promise<ProviderDetect> {
    const bin = Bun.which('claude') ?? null;
    if (!bin) return { id: this.id, displayName: this.displayName, installed: false };
    let version: string | undefined;
    try {
      const proc = Bun.spawnSync({ cmd: [bin, '--version'], stdout: 'pipe', stderr: 'pipe', timeout: 5000 });
      version = proc.stdout.toString().trim().split('\n')[0] || undefined;
    } catch {
      /* ignore */
    }
    const loggedIn = existsSync(join(homedir(), '.claude'));
    return { id: this.id, displayName: this.displayName, installed: true, version, path: bin, loggedIn };
  }

  buildTurn(t: TurnContext): { cmd: string[]; env?: Record<string, string>; stdin?: string } {
    const args = [
      '-p',
      '--output-format',
      'stream-json',
      '--input-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-mode',
      'default',
    ];
    if (t.mcpConfigPath) args.push('--mcp-config', t.mcpConfigPath);
    if (t.settingsPath) args.push('--settings', t.settingsPath);
    args.push('--append-system-prompt', t.systemPrompt || CODEBUDDY_SYSTEM_PROMPT);
    if (t.model) args.push('--model', t.model);
    if (t.round > 0) args.push(...this.resumeArg(t.sessionId));
    else args.push('--session-id', t.sessionId);
    if (t.extraArgs?.length) args.push(...t.extraArgs);

    const prompt = buildUserPrompt(t.text, t.attachments);
    const stdin =
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: prompt }] },
      }) + '\n';
    return { cmd: [this.binPath(), ...args], stdin };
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

    // 增量事件（--include-partial-messages）
    if (msg.type === 'stream_event') {
      const ev = msg.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
      if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && typeof ev.delta.text === 'string') {
        return [{ type: 'text.delta', text: ev.delta.text }];
      }
      return [];
    }

    // 工具步骤：记录 id → code，便于结果回填时保持一致
    if (msg.type === 'assistant') {
      const message = msg.message as { content?: unknown } | undefined;
      const blocks = Array.isArray(message?.content) ? (message.content as Array<Record<string, unknown>>) : [];
      const events: AgentEvent[] = [];
      for (const block of blocks) {
        if (block?.type === 'tool_use') {
          const name = String(block.name ?? 'tool');
          const input = (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, unknown>;
          const desc = describeTool(name, input);
          const kind = this.guard.kindOf(this.id, stripMcp(name));
          const id = String(block.id ?? crypto.randomUUID());
          events.push({
            type: 'step.start',
            id,
            code: codeForKind(kind, stripMcp(name)),
            title: desc.title,
            meta: stripMcp(name),
            detail: desc.target || desc.detail || undefined,
          });
        }
      }
      return events;
    }

    // 其余事件（init / user tool_result / result / text）与 CodeBuddy 同构
    return codebuddyProvider.parseLine(trimmed);
  }

  resumeArg(sessionId: string): string[] {
    return ['--resume', sessionId];
  }

  sessionIdOf(events: AgentEvent[]): string | null {
    const found = events.find((e) => e.type === 'session.init');
    return found && found.type === 'session.init' ? found.sessionId : null;
  }

  toolKind(tool: string): ToolKind {
    return this.guard.kindOf(this.id, tool);
  }

  hookSpec() {
    return {
      events: ['PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'Stop'],
      approvalEvents: ['PreToolUse', 'PermissionRequest'],
    };
  }

  encodeHookDecision(decision: 'allow' | 'deny', reason: string): Record<string, unknown> {
    return codebuddyProvider.encodeHookDecision(decision, reason);
  }
}

export const claudeProvider: AgentProvider = new ClaudeProvider();

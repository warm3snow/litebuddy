import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildUserPrompt } from '../attachments';
import { describeTool } from '../describe';
import { textToHtml } from '../html';
import { PolicyGuard, stripMcp, type ToolKind } from '../policy';
import type { AgentEvent, ProviderDetect, StepCode } from '../protocol';
import type { AgentProvider, TurnContext } from './types';

const SYSTEM_PROMPT = [
  '你是 litebuddy，一个运行在 macOS 桌面上的个人智能体。',
  '工作目录是 ~/.litebuddy/workspace；生成的文件请写入 ~/.litebuddy/outputs/<session>/，用户上传的文件在 ~/.litebuddy/uploads/<session>/。',
  '需要操作本机 App 时使用计算机工具（computer_open_app / computer_ui_tree / computer_click / computer_type / computer_key / computer_screenshot 等），关键动作后先截图确认。',
  '需要操作网页时使用浏览器工具（browser_open / browser_snapshot / browser_click 等）。',
  '不要尝试绕过 litebuddy 的策略限制；被拒绝的操作请向用户说明原因。',
].join('\n');

function argValue(v: unknown, n = 80): string {
  if (typeof v === 'string') return v.length > n ? v.slice(0, n - 1) + '…' : v;
  if (Array.isArray(v)) return v.map((x) => String(x)).join(' ').slice(0, n);
  return '';
}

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

function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => (block && typeof block === 'object' && (block as { type?: string }).type === 'text' ? String((block as { text?: unknown }).text ?? '') : ''))
      .filter(Boolean)
      .join('\n');
  }
  if (content && typeof content === 'object') return JSON.stringify(content);
  return '';
}

function snippet(text: string, n = 120): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > n ? oneLine.slice(0, n - 1) + '…' : oneLine;
}

class CodeBuddyProvider implements AgentProvider {
  readonly id = 'codebuddy';
  readonly displayName = 'CodeBuddy';
  readonly capabilities = {
    streaming: true,
    partialMessages: false,
    images: false,
    resume: true,
    subagents: true,
    hooks: 'native' as const,
  };

  private readonly guard = new PolicyGuard();
  private cachedBin: string | null | undefined;

  binPath(): string {
    if (this.cachedBin === undefined) {
      this.cachedBin = Bun.which('codebuddy') ?? Bun.which('cbc') ?? null;
    }
    return this.cachedBin ?? 'codebuddy';
  }

  async detect(): Promise<ProviderDetect> {
    const bin = Bun.which('codebuddy') ?? Bun.which('cbc') ?? null;
    if (!bin) return { id: this.id, displayName: this.displayName, installed: false };
    let version: string | undefined;
    try {
      const proc = Bun.spawnSync({ cmd: [bin, '--version'], stdout: 'pipe', stderr: 'pipe', timeout: 5000 });
      const out = proc.stdout.toString().trim();
      version = out.split('\n')[0]?.replace(/^.*?(\d+\.\d+\.\d+.*)$/, '$1') || out || undefined;
    } catch {
      /* ignore */
    }
    const loggedIn = existsSync(join(homedir(), '.codebuddy'));
    return { id: this.id, displayName: this.displayName, installed: true, version, path: bin, loggedIn };
  }

  buildTurn(t: TurnContext): { cmd: string[]; stdin?: string } {
    const args = [
      '-p',
      '--output-format',
      'stream-json',
      '--input-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'default',
    ];
    if (t.mcpConfigPath) args.push('--mcp-config', t.mcpConfigPath);
    if (t.settingsPath) args.push('--settings', t.settingsPath);
    args.push('--append-system-prompt', t.systemPrompt || SYSTEM_PROMPT);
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
    const type = msg.type;
    if (type === 'system') {
      if (msg.subtype === 'init' && typeof msg.session_id === 'string') {
        return [{ type: 'session.init', sessionId: msg.session_id }];
      }
      return [];
    }
    if (type === 'assistant') {
      const message = msg.message as { content?: unknown } | undefined;
      const blocks = Array.isArray(message?.content) ? (message?.content as Array<Record<string, unknown>>) : [];
      const events: AgentEvent[] = [];
      for (const block of blocks) {
        if (block?.type === 'tool_use') {
          const name = String(block.name ?? 'tool');
          const input = (block.input && typeof block.input === 'object' ? block.input : {}) as Record<string, unknown>;
          const desc = describeTool(name, input);
          const kind = this.guard.kindOf(this.id, stripMcp(name));
          events.push({
            type: 'step.start',
            id: String(block.id ?? crypto.randomUUID()),
            code: codeForKind(kind, stripMcp(name)),
            title: desc.title,
            meta: stripMcp(name),
            detail: desc.target || desc.detail || undefined,
          });
        } else if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
          events.push({ type: 'text.done', html: textToHtml(block.text) });
        }
      }
      return events;
    }
    if (type === 'user') {
      const message = msg.message as { content?: unknown } | undefined;
      const blocks = Array.isArray(message?.content) ? (message?.content as Array<Record<string, unknown>>) : [];
      const events: AgentEvent[] = [];
      for (const block of blocks) {
        if (block?.type === 'tool_result') {
          const text = toolResultText(block.content);
          const isError = block.is_error === true;
          events.push({
            type: 'step.update',
            id: String(block.tool_use_id ?? ''),
            status: isError ? 'error' : 'done',
            meta: isError ? `失败 · ${snippet(text)}` : snippet(text) || '完成',
          });
        }
      }
      return events;
    }
    if (type === 'result') {
      const events: AgentEvent[] = [];
      const isError = msg.is_error === true;
      const text = typeof msg.result === 'string' ? msg.result.trim() : '';
      if (text) events.push({ type: 'text.done', html: textToHtml(text) });
      events.push({
        type: 'run.end',
        ok: !isError,
        error: isError ? text || String(msg.subtype ?? 'error') : undefined,
      });
      return events;
    }
    return [];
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
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decision,
        permissionDecisionReason: reason,
      },
    };
  }
}

export const codebuddyProvider: AgentProvider = new CodeBuddyProvider();
export { SYSTEM_PROMPT as CODEBUDDY_SYSTEM_PROMPT };

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import type { ProviderId } from './protocol';
import { dataDir } from './paths';

export type ToolKind = 'shell' | 'fsWrite' | 'fsRead' | 'web' | 'computer' | 'browser' | 'other';

export type Decision =
  | { decision: 'allow'; source: 'auto'; summary: string }
  | { decision: 'deny'; source: 'hard-rule'; reason: string; summary: string }
  | { decision: 'confirm'; source: 'high-risk'; reason: string; summary: string };

export interface DecideInput {
  provider: ProviderId;
  tool: string;
  input?: Record<string, unknown>;
  sessionId?: string;
  cwd?: string;
}

export interface PolicyOptions {
  home?: string;
  litebuddyHome?: string;
  exists?: (p: string) => boolean;
  extraDeny?: string[];
}

const SHELL_TOOLS = new Set(['bash', 'powershell', 'command_execution', 'run_shell_command', 'exec_command', 'execute_shell', 'shell']);
const FS_WRITE_TOOLS = new Set(['write', 'edit', 'notebookedit', 'file_change', 'apply_patch']);
const FS_READ_TOOLS = new Set(['read', 'glob', 'grep', 'viewimage', 'listmcpresources', 'readmcpresource', 'lsp']);
const WEB_TOOLS = new Set(['websearch', 'webfetch', 'web_search']);
const SENSITIVE_APPS = ['系统设置', 'system settings', '系统偏好设置', 'system preferences', '终端', 'terminal', 'iterm', 'iterm2', '钥匙串访问', 'keychain access'];
const BROWSER_RISK_RE = /支付|付款|下单|删除|发布|确认订单|提交订单|\bpay\b|\bpayment\b|\bcheckout\b|submit order|\bdelete\b|\bpublish\b/i;

const SYSTEM_ROOTS = ['/System', '/usr', '/etc', '/bin', '/sbin', '/Library'];

export function stripMcp(tool: string): string {
  if (tool.startsWith('mcp__')) {
    const rest = tool.slice(5);
    const idx = rest.indexOf('__');
    if (idx >= 0) return rest.slice(idx + 2);
  }
  return tool;
}

function asString(v: unknown): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map((x) => String(x)).join(' ');
  return '';
}

function getCommand(input: Record<string, unknown>): string {
  return asString(input.command ?? input.cmd ?? input.script ?? '').trim();
}

function getPath(input: Record<string, unknown>): string {
  return asString(input.file_path ?? input.filePath ?? input.path ?? input.target_file ?? input.target ?? '').trim();
}

function getApp(input: Record<string, unknown>): string {
  return asString(input.app ?? input.application ?? input.name ?? '').trim();
}

function getUrl(input: Record<string, unknown>): string {
  return asString(input.url ?? input.href ?? '').trim();
}

function expandPath(p: string, home: string): string {
  let s = p.trim().replace(/^['"]|['"]$/g, '');
  if (s === '~') s = home;
  else if (s.startsWith('~/')) s = join(home, s.slice(2));
  else if (s.startsWith('$HOME/')) s = join(home, s.slice(6));
  else if (s.startsWith('${HOME}/')) s = join(home, s.slice(8));
  if (!isAbsolute(s)) s = resolve(join(home, '.litebuddy', 'workspace'), s);
  return resolve(s);
}

function isInside(p: string, root: string): boolean {
  const rel = relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function truncate(s: string, n = 80): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export class PolicyGuard {
  private readonly home: string;
  private readonly lbHome: string;
  private readonly exists: (p: string) => boolean;
  private readonly extraDeny: RegExp[];

  constructor(opts: PolicyOptions = {}) {
    this.home = opts.home ?? homedir();
    this.lbHome = resolve(opts.litebuddyHome ?? dataDir());
    this.exists = opts.exists ?? ((p: string) => existsSync(p));
    this.extraDeny = (opts.extraDeny ?? []).map((src) => new RegExp(src, 'i'));
  }

  /** 工具名归一为能力类别（与具体 provider 无关） */
  kindOf(_provider: ProviderId, tool: string): ToolKind {
    if (tool === 'ComputerUse') return 'other';
    const t = stripMcp(tool).toLowerCase();
    if (SHELL_TOOLS.has(t)) return 'shell';
    if (FS_WRITE_TOOLS.has(t)) return 'fsWrite';
    if (FS_READ_TOOLS.has(t)) return 'fsRead';
    if (WEB_TOOLS.has(t)) return 'web';
    if (t.startsWith('computer_')) return 'computer';
    if (t.startsWith('browser_')) return 'browser';
    return 'other';
  }

  decide(req: DecideInput): Decision {
    const input = req.input ?? {};
    const rawTool = req.tool;
    const tool = stripMcp(rawTool);
    const t = tool.toLowerCase();
    const kind = this.kindOf(req.provider, rawTool);
    const command = getCommand(input);
    const path = getPath(input);
    const app = getApp(input);
    const url = getUrl(input);
    const summary = this.summarize(kind, rawTool, input, command, path, app, url);

    // 1) 内置 ComputerUse 一律拒绝（应走受控的 computer_*）
    if (rawTool === 'ComputerUse') {
      return { decision: 'deny', source: 'hard-rule', summary, reason: '内置 ComputerUse 工具已禁用，请使用 litebuddy 的 computer_* 工具' };
    }

    // 2) 额外拒绝规则
    for (const re of this.extraDeny) {
      if (re.test(`${rawTool} ${command || path || url}`)) {
        return { decision: 'deny', source: 'hard-rule', summary, reason: `命中自定义拒绝规则：${re.source}` };
      }
    }

    // 3) 硬规则
    if (kind === 'shell') {
      const hard = this.hardDenyShell(command);
      if (hard) return { decision: 'deny', source: 'hard-rule', summary, reason: hard };
    }
    if (kind === 'fsWrite') {
      if (!path) return { decision: 'confirm', source: 'high-risk', summary, reason: '写入目标不明确，需要确认' };
      const abs = expandPath(path, this.home);
      const deny = this.hardDenyPath(abs);
      if (deny) return { decision: 'deny', source: 'hard-rule', summary, reason: deny };
      if (!isInside(abs, this.lbHome)) {
        if (this.exists(abs)) return { decision: 'confirm', source: 'high-risk', summary, reason: `将修改 ~/.litebuddy 之外已存在的文件：${abs}` };
        // 外部新建文件允许
      }
      return { decision: 'allow', source: 'auto', summary };
    }
    if (kind === 'browser' && url) {
      if (!/^(https?:\/\/|about:)/i.test(url)) {
        return { decision: 'deny', source: 'hard-rule', summary, reason: `仅允许 http/https 页面：${truncate(url, 60)}` };
      }
    }

    // 4) 高风险确认
    if (kind === 'shell') {
      const risk = this.highRiskShell(command);
      if (risk) return { decision: 'confirm', source: 'high-risk', summary, reason: risk };
    }
    if (kind === 'computer' && ['computer_open_app', 'computer_focus_window', 'computer_click', 'computer_type', 'computer_key', 'computer_drag'].includes(t)) {
      if (app && this.isSensitiveApp(app)) {
        return { decision: 'confirm', source: 'high-risk', summary, reason: `将操作敏感 App：${app}` };
      }
    }
    if (kind === 'browser' && ['browser_click', 'browser_type', 'browser_press'].includes(t)) {
      const text = `${asString(input.text)} ${asString(input.target)} ${asString(input.label)} ${url}`;
      if (BROWSER_RISK_RE.test(text)) {
        return { decision: 'confirm', source: 'high-risk', summary, reason: `浏览器操作可能涉及支付/删除/发布：${truncate(text.trim(), 60)}` };
      }
    }

    // 5) 默认放行
    return { decision: 'allow', source: 'auto', summary };
  }

  private isSensitiveApp(app: string): boolean {
    const a = app.trim().toLowerCase();
    return SENSITIVE_APPS.some((s) => a === s || a.includes(s));
  }

  private hardDenyShell(command: string): string | null {
    if (!command) return null;
    const rules: Array<{ re: RegExp; reason: string }> = [
      { re: /\bsudo\b/i, reason: '命令包含 sudo（提权操作）' },
      { re: /(^|[;&|]\s*)rm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(\/|\*|~|\$HOME|\$\{HOME\})(\s|$|\*)/i, reason: '命令会递归删除根目录或家目录' },
      { re: /\b(curl|wget)\b[^|]*\|\s*(sh|bash|zsh)\b/i, reason: '命令会从网络下载并直接执行脚本' },
      { re: />\s*(\/etc|\/System|\/usr|\$?HOME\/\.ssh|\$\{HOME\}\/\.ssh|\$?HOME\/\.codebuddy|\$\{HOME\}\/\.codebuddy)\b/i, reason: '命令会写入系统或凭据目录' },
      { re: /\b(chmod|chown)\b[^\n]*\s\/(etc|System|usr)\b/i, reason: '命令会修改系统目录权限' },
      {
        re: /(?:>|\b(?:tee|sed\s+-i|cp|mv|rm|truncate)\b)[^\n]*(?:SOUL|MEMORY)\.md/i,
        reason: '长期记忆只能通过确认流程或记忆面板修改，不能直接用命令改写',
      },
    ];
    for (const r of rules) {
      if (r.re.test(command)) return r.reason;
    }
    return null;
  }

  private hardDenyPath(abs: string): string | null {
    for (const root of SYSTEM_ROOTS) {
      if (abs === root || abs.startsWith(root + '/')) return `不能写入系统目录：${root}`;
    }
    const sshDir = join(this.home, '.ssh');
    if (isInside(abs, sshDir)) return '不能写入 SSH 凭据目录（~/.ssh）';
    const cbDir = join(this.home, '.codebuddy');
    if (isInside(abs, cbDir)) return '不能写入 CodeBuddy 凭据目录（~/.codebuddy）';
    const hooksDir = join(this.lbHome, 'agent-hooks');
    if (isInside(abs, hooksDir)) return '不能修改 litebuddy 内部 hook 配置';
    if (abs === join(this.lbHome, 'SOUL.md') || abs === join(this.lbHome, 'MEMORY.md')) {
      return '长期记忆只能通过确认流程或记忆面板修改，不能直接写 SOUL.md / MEMORY.md';
    }
    return null;
  }

  private highRiskShell(command: string): string | null {
    if (!command) return null;
    const patterns: Array<{ re: RegExp; reason: string }> = [
      { re: /\bbrew\s+(install|uninstall|reinstall|upgrade)\b/i, reason: '将安装或卸载软件（brew）' },
      { re: /\b(npm|pnpm|yarn|bun)\s+(install|add|remove|uninstall|i)\b[^\n]*(-g|--global)\b/i, reason: '将全局安装或卸载软件包' },
      { re: /\bpip3?\s+install\b/i, reason: '将安装 Python 包' },
      { re: /\b(kill|pkill|killall)\b/i, reason: '将结束进程' },
      { re: /\blaunchctl\b/i, reason: '将修改系统服务' },
      { re: /\bdefaults\s+write\b/i, reason: '将修改系统偏好设置' },
      { re: /\b(chmod|chown)\b/i, reason: '将修改文件权限或属主' },
      { re: /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)/i, reason: '将丢弃 Git 工作区改动' },
      { re: /\b(diskutil|mkfs|fdisk)\b/i, reason: '将执行磁盘级操作' },
    ];
    for (const p of patterns) {
      if (p.re.test(command)) return p.reason;
    }
    return this.destructiveTargetsReason(command);
  }

  private destructiveTargetsReason(command: string): string | null {
    const segments = command.split(/(?:&&|\|\||;|\|)/);
    const targets: string[] = [];
    for (const seg of segments) {
      const trimmed = seg.trim();
      if (!trimmed) continue;
      const tokens = trimmed.split(/\s+/).filter(Boolean).map((x) => x.replace(/^['"]|['"]$/g, ''));
      if (!tokens.length) continue;
      const head = basename(tokens[0]);
      if (['rm', 'rmdir', 'mv', 'truncate'].includes(head)) {
        for (const tok of tokens.slice(1)) {
          if (!tok.startsWith('-')) targets.push(tok);
        }
      }
      if (head === 'dd') return '将使用 dd 进行底层写入';
      const redirect = trimmed.match(/>>?\s*([^\s;&|]+)/);
      if (redirect) targets.push(redirect[1]);
    }
    if (!targets.length) return null;
    const outside = targets.filter((target) => {
      const abs = expandPath(target, this.home);
      return !isInside(abs, this.lbHome) && !abs.startsWith('/dev/');
    });
    if (!outside.length) return null;
    return `将删除/覆盖 ~/.litebuddy 之外的文件：${truncate(outside.join(' '), 80)}`;
  }

  private summarize(kind: ToolKind, tool: string, input: Record<string, unknown>, command: string, path: string, app: string, url: string): string {
    switch (kind) {
      case 'shell':
        return truncate(command || tool, 100);
      case 'fsWrite':
        return truncate(path || tool, 100);
      case 'fsRead':
        return truncate(path || url || tool, 100);
      case 'web':
        return truncate(asString(input.query ?? input.url) || tool, 100);
      case 'computer':
        return truncate(app ? `${stripMcp(tool)} · ${app}` : stripMcp(tool), 100);
      case 'browser':
        return truncate(`${stripMcp(tool)} · ${url || asString(input.ref) || ''}`.trim(), 100);
      default:
        return tool;
    }
  }
}

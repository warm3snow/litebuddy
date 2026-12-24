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

interface DecideInput {
  provider: ProviderId;
  tool: string;
  input?: Record<string, unknown>;
  sessionId?: string;
  cwd?: string;
}

interface PolicyOptions {
  home?: string;
  litebuddyHome?: string;
  exists?: (p: string) => boolean;
  extraDeny?: string[];
}

const SHELL_TOOLS = new Set(['bash', 'powershell', 'command_execution', 'run_shell_command', 'exec_command', 'execute_shell', 'shell']);
const FS_WRITE_TOOLS = new Set(['write', 'edit', 'notebookedit', 'file_change', 'apply_patch', 'delete', 'move']);
const FS_READ_TOOLS = new Set(['read', 'glob', 'grep', 'viewimage', 'listmcpresources', 'readmcpresource', 'lsp']);
const WEB_TOOLS = new Set(['websearch', 'webfetch', 'web_search']);
// Localized (Chinese) app names are escaped so the source stays ASCII while detection still works.
const SENSITIVE_APPS = [
  'system settings',
  'system preferences',
  'terminal',
  'iterm',
  'iterm2',
  'keychain access',
  '\u7cfb\u7edf\u8bbe\u7f6e',
  '\u7cfb\u7edf\u504f\u597d\u8bbe\u7f6e',
  '\u7ec8\u7aef',
  '\u94a5\u5319\u4e32\u8bbf\u95ee',
];
// English and localized (escaped Chinese) payment/delete/publish keywords.
const BROWSER_RISK_RE = /\bpay\b|\bpayment\b|\bcheckout\b|submit order|\bdelete\b|\bpublish\b|\u652f\u4ed8|\u4ed8\u6b3e|\u4e0b\u5355|\u5220\u9664|\u53d1\u5e03|\u786e\u8ba4\u8ba2\u5355|\u63d0\u4ea4\u8ba2\u5355/i;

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

  /** Normalize tool names into capability kinds (provider-agnostic) */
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

    // 1) Always deny built-in ComputerUse (must use controlled computer_* tools)
    if (rawTool === 'ComputerUse') {
      return { decision: 'deny', source: 'hard-rule', summary, reason: 'Built-in ComputerUse is disabled; use litebuddy computer_* tools instead' };
    }

    // 2) Extra deny rules
    for (const re of this.extraDeny) {
      if (re.test(`${rawTool} ${command || path || url}`)) {
        return { decision: 'deny', source: 'hard-rule', summary, reason: `Matched custom deny rule: ${re.source}` };
      }
    }

    // 3) Hard rules
    if (kind === 'shell') {
      const hard = this.hardDenyShell(command);
      if (hard) return { decision: 'deny', source: 'hard-rule', summary, reason: hard };
    }
    if (kind === 'fsWrite') {
      if (!path) return { decision: 'confirm', source: 'high-risk', summary, reason: 'Write target is unclear; confirmation required' };
      const abs = expandPath(path, this.home);
      const deny = this.hardDenyPath(abs);
      if (deny) return { decision: 'deny', source: 'hard-rule', summary, reason: deny };
      if (!isInside(abs, this.lbHome)) {
        if (this.exists(abs)) return { decision: 'confirm', source: 'high-risk', summary, reason: `Will modify an existing file outside ~/.litebuddy: ${abs}` };
        // Creating new files outside ~/.litebuddy is allowed
      }
      return { decision: 'allow', source: 'auto', summary };
    }
    if (kind === 'browser' && url) {
      if (!/^(https?:\/\/|about:)/i.test(url)) {
        return { decision: 'deny', source: 'hard-rule', summary, reason: `Only http/https pages are allowed: ${truncate(url, 60)}` };
      }
    }

    // 4) High-risk confirmation
    if (kind === 'shell') {
      const risk = this.highRiskShell(command);
      if (risk) return { decision: 'confirm', source: 'high-risk', summary, reason: risk };
    }
    if (kind === 'computer' && ['computer_open_app', 'computer_focus_window', 'computer_click', 'computer_type', 'computer_key', 'computer_drag'].includes(t)) {
      if (app && this.isSensitiveApp(app)) {
        return { decision: 'confirm', source: 'high-risk', summary, reason: `Will operate on a sensitive app: ${app}` };
      }
    }
    if (kind === 'browser' && ['browser_click', 'browser_type', 'browser_press'].includes(t)) {
      const text = `${asString(input.text)} ${asString(input.target)} ${asString(input.label)} ${url}`;
      if (BROWSER_RISK_RE.test(text)) {
        return { decision: 'confirm', source: 'high-risk', summary, reason: `Browser action may involve payment/delete/publish: ${truncate(text.trim(), 60)}` };
      }
    }

    // 5) Allow by default
    return { decision: 'allow', source: 'auto', summary };
  }

  private isSensitiveApp(app: string): boolean {
    const a = app.trim().toLowerCase();
    return SENSITIVE_APPS.some((s) => a === s || a.includes(s));
  }

  private hardDenyShell(command: string): string | null {
    if (!command) return null;
    const rules: Array<{ re: RegExp; reason: string }> = [
      { re: /\bsudo\b/i, reason: 'Command contains sudo (privilege escalation)' },
      { re: /(^|[;&|]\s*)rm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(\/|\*|~|\$HOME|\$\{HOME\})(\s|$|\*)/i, reason: 'Command recursively deletes root or home directory' },
      { re: /\b(curl|wget)\b[^|]*\|\s*(sh|bash|zsh)\b/i, reason: 'Command downloads and executes a script from the network' },
      { re: />\s*(\/etc|\/System|\/usr|\$?HOME\/\.ssh|\$\{HOME\}\/\.ssh|\$?HOME\/\.codebuddy|\$\{HOME\}\/\.codebuddy)\b/i, reason: 'Command writes to system or credential directories' },
      { re: /\b(chmod|chown)\b[^\n]*\s\/(etc|System|usr)\b/i, reason: 'Command changes permissions on system directories' },
      {
        re: /(?:>|\b(?:tee|sed\s+-i|cp|mv|rm|truncate)\b)[^\n]*(?:SOUL|MEMORY)\.md/i,
        reason: 'Long-term memory can only be changed through the confirmation flow or memory panel, not shell commands',
      },
    ];
    for (const r of rules) {
      if (r.re.test(command)) return r.reason;
    }
    return null;
  }

  private hardDenyPath(abs: string): string | null {
    for (const root of SYSTEM_ROOTS) {
      if (abs === root || abs.startsWith(root + '/')) return `Cannot write to system directory: ${root}`;
    }
    const sshDir = join(this.home, '.ssh');
    if (isInside(abs, sshDir)) return 'Cannot write to SSH credentials directory (~/.ssh)';
    const cbDir = join(this.home, '.codebuddy');
    if (isInside(abs, cbDir)) return 'Cannot write to CodeBuddy credentials directory (~/.codebuddy)';
    const hooksDir = join(this.lbHome, 'agent-hooks');
    if (isInside(abs, hooksDir)) return 'Cannot modify litebuddy internal hook configuration';
    if (abs === join(this.lbHome, 'SOUL.md') || abs === join(this.lbHome, 'MEMORY.md')) {
      return 'Long-term memory can only be changed through the confirmation flow or memory panel; do not write SOUL.md / MEMORY.md directly';
    }
    return null;
  }

  private highRiskShell(command: string): string | null {
    if (!command) return null;
    const patterns: Array<{ re: RegExp; reason: string }> = [
      { re: /\bbrew\s+(install|uninstall|reinstall|upgrade)\b/i, reason: 'Will install or uninstall software (brew)' },
      { re: /\b(npm|pnpm|yarn|bun)\s+(install|add|remove|uninstall|i)\b[^\n]*(-g|--global)\b/i, reason: 'Will install or uninstall a global package' },
      { re: /\bpip3?\s+install\b/i, reason: 'Will install a Python package' },
      { re: /\b(kill|pkill|killall)\b/i, reason: 'Will terminate processes' },
      { re: /\blaunchctl\b/i, reason: 'Will modify system services' },
      { re: /\bdefaults\s+write\b/i, reason: 'Will modify system preferences' },
      { re: /\b(chmod|chown)\b/i, reason: 'Will change file permissions or ownership' },
      { re: /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)/i, reason: 'Will discard Git workspace changes' },
      { re: /\b(diskutil|mkfs|fdisk)\b/i, reason: 'Will perform disk-level operations' },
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
      if (head === 'dd') return 'Will perform raw writes with dd';
      const redirect = trimmed.match(/>>?\s*([^\s;&|]+)/);
      if (redirect) targets.push(redirect[1]);
    }
    if (!targets.length) return null;
    const outside = targets.filter((target) => {
      const abs = expandPath(target, this.home);
      return !isInside(abs, this.lbHome) && !abs.startsWith('/dev/');
    });
    if (!outside.length) return null;
    return `Will delete/overwrite files outside ~/.litebuddy: ${truncate(outside.join(' '), 80)}`;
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

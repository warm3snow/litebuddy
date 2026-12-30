import { getAcpSpec } from './acp-specs';

export interface RuntimeInfo {
  description: string;
  npmPackage?: string;
  brewFormula?: string;
  loginCommand?: string;
  loginHint?: string;
  loginRequired?: boolean;
  loginDirs?: string[];
}

const BUILTIN_INFO: Record<string, RuntimeInfo> = {
  codebuddy: {
    description: 'CodeBuddy Code CLI with native stream-json output, hooks and MCP tools.',
    npmPackage: '@tencent-ai/codebuddy-code',
    loginCommand: 'codebuddy',
    loginHint: 'Run `codebuddy` in a terminal and use `/login` to sign in with your CodeBuddy account.',
    loginDirs: ['.codebuddy'],
  },
  claude: {
    description: 'Claude Code CLI with native stream-json output, hooks and resume.',
    npmPackage: '@anthropic-ai/claude-code',
    loginCommand: 'claude auth login',
    loginHint: 'Run `claude auth login` in a terminal to sign in with your Anthropic account.',
    loginDirs: ['.claude'],
  },
  codex: {
    description: 'OpenAI Codex CLI executed non-interactively with `codex exec --json`.',
    npmPackage: '@openai/codex',
    loginCommand: 'codex login',
    loginHint: 'Run `codex login` in a terminal to sign in with ChatGPT or your OpenAI account.',
    loginDirs: ['.codex'],
  },
  gemini: {
    description: 'Google Gemini CLI with stream-json output and managed settings.',
    npmPackage: '@google/gemini-cli',
    brewFormula: 'gemini-cli',
    loginCommand: 'gemini',
    loginHint: 'Run `gemini` in a terminal and complete the official Google sign-in flow.',
    loginDirs: ['.gemini'],
  },
  pi: {
    description: 'Pi native RPC runtime with live steer support.',
    loginRequired: false,
  },
};

const ACP_NPM_PACKAGES: Record<string, string> = {
  opencode: 'opencode-ai',
  copilot: '@github/copilot',
  qwen: '@qwen-code/qwen-code',
  cline: 'cline',
  kilo: '@kilocode/cli',
  auggie: '@augmentcode/auggie',
  dsh: '@deepseek-ai/dsh',
  qoder: '@qoder-ai/qodercli',
};

const ACP_LOGIN_COMMANDS: Record<string, string> = {
  opencode: 'opencode auth login',
  copilot: 'copilot',
  cursor: 'cursor-agent login',
  grok: 'grok',
  kimi: 'kimi',
  qwen: 'qwen',
  droid: 'droid',
  goose: 'goose configure',
  cline: 'cline',
  kilo: 'kilo',
  auggie: 'auggie login',
  hermes: 'hermes',
  antigravity: 'agy',
  kiro: 'kiro-cli login',
  devin: 'devin',
  dsh: 'dsh',
  qoder: 'qodercli login',
  omp: 'omp',
  muse: 'muse',
  mimo: 'mimo',
};

const NO_LOGIN_REQUIRED = new Set(['opencode', 'goose', 'cline', 'kilo', 'omp']);

function acpInfo(id: string, displayName: string): RuntimeInfo | null {
  const spec = getAcpSpec(id);
  if (!spec) return null;
  const command = ACP_LOGIN_COMMANDS[id] ?? spec.commands[0] ?? id;
  const loginRequired = !NO_LOGIN_REQUIRED.has(id);
  return {
    description: `${displayName} runtime connected over ACP (Agent Client Protocol).`,
    npmPackage: ACP_NPM_PACKAGES[id],
    loginRequired,
    loginCommand: command,
    loginHint: loginRequired
      ? `${displayName} uses its own official sign-in. Run \`${command}\` in a terminal and complete the provider login flow; litebuddy never stores your credentials.`
      : `${displayName} only needs its model and provider configured — no account sign-in is required.`,
    loginDirs: spec.loginDirs,
  };
}

export function runtimeInfoFor(id: string, displayName: string): RuntimeInfo {
  const builtin = BUILTIN_INFO[id];
  if (builtin) return { ...builtin };
  return acpInfo(id, displayName) ?? { description: `${displayName} CLI runtime.` };
}

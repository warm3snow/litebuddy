/**
 * ACP (Agent Client Protocol) agent launch specs, modeled after Orca's structured-agent registry.
 * Each entry starts the agent in its ACP server mode; litebuddy talks JSON-RPC over stdio to it.
 */
export interface AcpAgentSpec {
  id: string;
  displayName: string;
  /** Executable names (first match wins) or absolute paths */
  commands: string[];
  /** Arguments that put the CLI into ACP stdio server mode */
  args: string[];
  /** Extra environment passed to the ACP child only */
  env?: Record<string, string>;
  /** Inherited environment variables that must be removed for ACP mode */
  unsetEnv?: string[];
  /** Home-relative paths used only as a hint for the login indicator */
  loginDirs?: string[];
  models?: string[];
}

export const ACP_AGENT_SPECS: AcpAgentSpec[] = [
  {
    id: 'opencode',
    displayName: 'OpenCode',
    commands: ['opencode'],
    args: ['acp'],
    env: { OPENCODE_CLIENT: 'acp', OPENCODE_ENABLE_QUESTION_TOOL: 'false' },
    loginDirs: ['.local/share/opencode', '.config/opencode'],
  },
  {
    id: 'copilot',
    displayName: 'GitHub Copilot CLI',
    commands: ['copilot'],
    args: ['--acp'],
    // An inherited allow-all would widen Ask, and COPILOT_ASSISTED_APPROVAL aborts `copilot --acp`.
    unsetEnv: ['COPILOT_ALLOW_ALL', 'COPILOT_ASSISTED_APPROVAL'],
    loginDirs: ['.copilot'],
  },
  {
    id: 'cursor',
    displayName: 'Cursor CLI',
    commands: ['cursor-agent', 'cursor'],
    args: ['--disable-auto-update', 'acp'],
    loginDirs: ['.cursor'],
  },
  {
    id: 'grok',
    displayName: 'Grok',
    commands: ['grok'],
    args: ['agent', 'stdio'],
    loginDirs: ['.grok'],
  },
  {
    id: 'kimi',
    displayName: 'Kimi Code',
    commands: ['kimi'],
    args: ['acp'],
    env: { KIMI_CODE_NO_AUTO_UPDATE: '1' },
    loginDirs: ['.kimi', '.kimi-code'],
  },
  {
    id: 'qwen',
    displayName: 'Qwen Code',
    commands: ['qwen'],
    args: ['--acp'],
    loginDirs: ['.qwen'],
  },
  {
    id: 'droid',
    displayName: 'Droid (Factory)',
    commands: ['droid'],
    args: ['exec', '--output-format', 'acp'],
    env: { DROID_DISABLE_AUTO_UPDATE: 'true', FACTORY_DROID_AUTO_UPDATE_ENABLED: 'false' },
    loginDirs: ['.factory'],
  },
  {
    id: 'goose',
    displayName: 'Goose',
    commands: ['goose'],
    args: ['acp'],
    loginDirs: ['.config/goose'],
  },
  {
    id: 'cline',
    displayName: 'Cline',
    commands: ['cline'],
    args: ['--acp'],
    env: { CLINE_SESSION_BACKEND_MODE: 'local' },
    loginDirs: ['.cline'],
  },
  {
    id: 'kilo',
    displayName: 'Kilo Code',
    commands: ['kilo'],
    args: ['acp'],
    env: { KILO_ENABLE_QUESTION_TOOL: 'false' },
    loginDirs: ['.kilo', '.config/kilo'],
  },
  {
    id: 'auggie',
    displayName: 'Auggie',
    commands: ['auggie'],
    args: ['--acp'],
    loginDirs: ['.augment'],
  },
  {
    id: 'hermes',
    displayName: 'Hermes Agent',
    commands: ['hermes'],
    args: ['acp'],
    loginDirs: ['.hermes'],
  },
  {
    id: 'antigravity',
    displayName: 'Antigravity',
    commands: ['agy'],
    args: ['acp'],
    env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    loginDirs: ['.gemini/antigravity', '.antigravity'],
  },
  {
    id: 'kiro',
    displayName: 'Kiro CLI',
    commands: ['kiro-cli', 'kiro'],
    args: ['acp', '--agent-engine', 'v3', '--auth-method', 'cli'],
    loginDirs: ['.kiro'],
  },
  {
    id: 'devin',
    displayName: 'Devin',
    commands: ['devin'],
    args: ['acp', '--process-model', 'in-process'],
    loginDirs: ['.devin'],
  },
  {
    id: 'dsh',
    displayName: 'DeepSeek Harness',
    commands: ['dsh'],
    args: ['--profile', 'acp'],
    loginDirs: ['.dsh'],
  },
  {
    id: 'qoder',
    displayName: 'Qoder CLI',
    commands: ['qoderclicn', 'qodercli', 'qoder'],
    args: ['--acp'],
    loginDirs: ['.qoder', '.qodercli'],
  },
  {
    id: 'omp',
    displayName: 'OMP',
    commands: ['omp'],
    args: ['acp'],
    env: { PI_NO_PTY: '1' },
    loginDirs: ['.omp', '.pi/agent'],
  },
  {
    id: 'muse',
    displayName: 'Muse Code',
    commands: ['muse'],
    args: ['acp'],
    env: { MUSE_DISABLE_APPROVAL_JUDGE: '1' },
    loginDirs: ['.muse'],
  },
  {
    id: 'mimo',
    displayName: 'MiMo Code',
    commands: ['mimo'],
    args: ['acp'],
    env: { MIMOCODE_ENABLE_QUESTION_TOOL: 'false' },
    loginDirs: ['.mimocode'],
  },
];

export function getAcpSpec(id: string): AcpAgentSpec | undefined {
  return ACP_AGENT_SPECS.find((s) => s.id === id);
}

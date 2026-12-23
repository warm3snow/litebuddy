import type { AgentEvent, Attachment, ProviderDetect, ProviderId } from '../protocol';
import type { ToolKind } from '../policy';

export interface ProviderCapabilities {
  streaming: boolean;
  partialMessages: boolean;
  images: boolean;
  resume: boolean;
  subagents: boolean;
  hooks: 'native' | 'managed-config' | 'none';
}

export interface TurnContext {
  sessionId: string;
  round: number;
  cwd: string;
  text: string;
  attachments: Attachment[];
  model?: string;
  extraArgs?: string[];
  mcpConfigPath?: string;
  settingsPath?: string;
  hookUrl?: string;
  hookToken?: string;
  systemPrompt?: string;
}

export interface BuiltTurn {
  cmd: string[];
  env?: Record<string, string>;
  stdin?: string;
}

export interface HookSpec {
  /** 需要监听的 hook 事件名（各家命名见 provider 实现） */
  events: string[];
  /** 触发策略判定的审批类事件 */
  approvalEvents: string[];
}

export interface AgentProvider {
  id: ProviderId;
  displayName: string;
  capabilities: ProviderCapabilities;
  detect(): Promise<ProviderDetect>;
  buildTurn(t: TurnContext): BuiltTurn;
  parseLine(line: string): AgentEvent[];
  resumeArg(sessionId: string): string[];
  sessionIdOf(events: AgentEvent[]): string | null;
  toolKind(tool: string): ToolKind;
  hookSpec(): HookSpec;
  encodeHookDecision(decision: 'allow' | 'deny', reason: string): Record<string, unknown>;
}

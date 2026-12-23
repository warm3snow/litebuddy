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
  /** Hook event names to listen for (naming varies by provider implementation) */
  events: string[];
  /** Approval-type events that trigger policy checks */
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

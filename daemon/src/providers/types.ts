import type { AgentEvent, Attachment, ProviderDetect, ProviderId } from '../protocol';
import type { ToolKind } from '../policy';

interface ProviderCapabilities {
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
  /** Prior conversation messages, supplied for providers that may need to replay history */
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
}

interface BuiltTurn {
  cmd: string[];
  env?: Record<string, string>;
  stdin?: string;
}

interface HookSpec {
  /** Hook event names to listen for (naming varies by provider implementation) */
  events: string[];
  /** Approval-type events that trigger policy checks */
  approvalEvents: string[];
}

export interface AgentProvider {
  id: ProviderId;
  displayName: string;
  transport?: 'cli' | 'acp';
  binPath?(): string;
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

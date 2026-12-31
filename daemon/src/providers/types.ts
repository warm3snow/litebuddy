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
  /** Keep stdin open during the run so live steer messages can be written to the process. */
  keepStdinOpen?: boolean;
  /** Provider-native session id to persist when the process does not emit session.init. */
  sessionId?: string;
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
  /** Extra async metadata (e.g. model list) probed once the CLI is known to be installed. */
  probe?(bin: string): Promise<Partial<ProviderDetect>>;
  buildTurn(t: TurnContext): BuiltTurn;
  parseLine(line: string): AgentEvent[];
  /** Whether the running turn process accepts live steering input. */
  supportsLiveSteer?: boolean;
  /** Encode a steer message for the running process stdin. */
  encodeLiveSteer?(text: string, attachments?: Attachment[]): string;
  resumeArg(sessionId: string): string[];
  sessionIdOf(events: AgentEvent[]): string | null;
  toolKind(tool: string): ToolKind;
  hookSpec(): HookSpec;
  encodeHookDecision(decision: 'allow' | 'deny', reason: string): Record<string, unknown>;
}

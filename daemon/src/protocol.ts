import { z } from 'zod';
import type { RunState } from './session-store';

export const VERSION = '1.0.1';
/** Bump when the WebSocket message contract changes incompatibly. */
export const PROTOCOL_VERSION = 1;

export type ProviderId = string;
export type StepCode = 'think' | 'fs' | 'web' | 'cpu' | 'brw' | 'shot' | 'sh';
type StepStatus = 'running' | 'waiting' | 'done' | 'denied' | 'error';
export type Appearance = 'system' | 'light' | 'dark';
export type MemoryCategory = 'profile' | 'preference' | 'decision' | 'workflow';

export interface MemoryEntry {
  id: string;
  category: MemoryCategory;
  text: string;
  date: string;
  topic?: string;
}

export interface DreamSummary {
  at: number;
  date: string;
  decisions: number;
  topics: number;
  added: number;
  updated: number;
  unchanged: number;
  skippedFull: number;
  skippedOneOff: number;
}

export type ArtifactKind = 'image' | 'pdf' | 'doc' | 'sheet' | 'slide' | 'code' | 'archive' | 'audio' | 'video' | 'other';

export interface TraceStep {
  kind: 'thinking' | 'tool';
  id?: string;
  code?: StepCode;
  title?: string;
  meta?: string;
  detail?: string;
  text?: string;
  status?: StepStatus;
  durationMs?: number;
}

export interface RunTrace {
  durationMs: number;
  ok?: boolean;
  steps: TraceStep[];
}

export interface Artifact {
  path: string;
  name: string;
  kind: ArtifactKind;
  size?: number;
  mtimeMs?: number;
}

export interface Attachment {
  kind: 'file' | 'image' | 'pdf' | 'shot';
  path: string;
  name: string;
}

export type QueueMode = 'steer' | 'queue';

export const MAX_SESSION_QUEUE = 5;

export interface QueueItem {
  id: string;
  mode: QueueMode;
  text: string;
  createdAt: number;
  attachments?: Array<{ kind: Attachment['kind']; name: string }>;
}

export interface AuditEntry {
  ts: number;
  sessionId?: string;
  provider: ProviderId;
  tool: string;
  summary: string;
  decision: 'allow' | 'deny';
  source: 'auto' | 'hard-rule' | 'high-risk-user' | 'high-risk-timeout' | 'high-risk-cancelled';
}

export interface ProviderDetect {
  id: ProviderId;
  displayName: string;
  description?: string;
  installed: boolean;
  version?: string;
  path?: string;
  latestVersion?: string;
  updateAvailable?: boolean;
  canUpdate?: boolean;
  canDownload?: boolean;
  loginRequired?: boolean;
  loggedIn?: boolean;
  loginCommand?: string;
  loginHint?: string;
  models?: string[];
}

export interface SessionSummary {
  id: string;
  provider: ProviderId;
  title: string;
  running: boolean;
  runState: RunState;
  createdAt: number;
  updatedAt: number;
}

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  provider: ProviderId;
  kind?: 'risk' | 'memory';
  tool: string;
  title: string;
  target: string;
  detail?: string;
  createdAt: number;
}

export interface UpdateState {
  status: 'idle' | 'checking' | 'up_to_date' | 'downloading' | 'ready' | 'error';
  currentVersion: string;
  latestVersion?: string;
  progress?: number;
  downloaded?: number;
  total?: number;
  assetName?: string;
  assetPath?: string;
  releaseUrl?: string;
  error?: string;
}

export type Language = 'en' | 'zh';

export interface Config {
  appearance: Appearance;
  /** UI language: English (default) or Simplified Chinese. */
  language?: Language;
  defaultProvider: ProviderId;
  /** Record run trajectories under ~/.litebuddy/traces/ for model post-training (default off). */
  trace?: boolean;
  providers?: Record<string, { model?: string; args?: string[] }>;
  hotkey?: string;
  screenshotHotkey?: string;
  fileHotkey?: string;
  newChatHotkey?: string;
  sessionsHotkey?: string;
  artifactsHotkey?: string;
}

/** Unified event model: normalized output from each provider stream */
export type AgentEvent =
  | { type: 'session.init'; sessionId: string }
  | { type: 'step.start'; id: string; code: StepCode; title: string; meta: string; detail?: string }
  | { type: 'step.update'; id: string; status: StepStatus; meta?: string }
  | { type: 'thinking.start' }
  | { type: 'thinking.delta'; text: string }
  | { type: 'thinking.end' }
  | { type: 'text.delta'; text: string }
  | { type: 'text.done'; html: string }
  | { type: 'user.message'; text: string }
  | { type: 'run.end'; ok: boolean; error?: string };

/* ---------- client → daemon ---------- */

const AttachmentSchema = z.object({
  kind: z.enum(['file', 'image', 'pdf', 'shot']),
  path: z.string(),
  name: z.string(),
});

const MemoryCategorySchema = z.enum(['profile', 'preference', 'decision', 'workflow']);

const ClientMsgSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), token: z.string() }),
  z.object({ type: z.literal('ping') }),
  z.object({
    type: z.literal('chat.send'),
    sessionId: z.string().optional(),
    provider: z.string().optional(),
    model: z.string().optional(),
    text: z.string(),
    attachments: z.array(AttachmentSchema).optional(),
    mode: z.enum(['steer', 'queue']).optional(),
  }),
  z.object({ type: z.literal('run.cancel'), sessionId: z.string() }),
  z.object({ type: z.literal('approval.respond'), id: z.string(), action: z.enum(['allow', 'deny']) }),
  z.object({ type: z.literal('session.list') }),
  z.object({ type: z.literal('session.create'), provider: z.string().optional() }),
  z.object({ type: z.literal('session.resume'), id: z.string() }),
  z.object({ type: z.literal('session.continue'), sessionId: z.string().min(1) }),
  z.object({ type: z.literal('session.rewind'), sessionId: z.string().min(1), beforeUserIndex: z.number().int().min(0), messageId: z.number().int().positive().optional() }),
  z.object({ type: z.literal('session.clear'), sessionId: z.string().min(1) }),
  z.object({ type: z.literal('session.queue.remove'), sessionId: z.string().min(1), id: z.string().min(1) }),
  z.object({ type: z.literal('session.delete'), id: z.string() }),
  z.object({ type: z.literal('session.delete_all') }),
  z.object({
    type: z.literal('login.input'),
    action: z.enum(['mouse_down', 'mouse_move', 'mouse_up', 'wheel', 'type', 'key']),
    x: z.number().min(0).max(1).optional(),
    y: z.number().min(0).max(1).optional(),
    button: z.enum(['left', 'right', 'middle']).optional(),
    dx: z.number().min(-10000).max(10000).optional(),
    dy: z.number().min(-10000).max(10000).optional(),
    text: z.string().max(2000).optional(),
    key: z.string().max(64).optional(),
  }),
  z.object({ type: z.literal('login.open_window') }),
  z.object({ type: z.literal('memory.get') }),
  z.object({
    type: z.literal('memory.update'),
    id: z.string().min(1),
    category: MemoryCategorySchema.optional(),
    text: z.string().min(1).max(500).optional(),
  }),
  z.object({ type: z.literal('memory.delete'), id: z.string().min(1) }),
  z.object({ type: z.literal('memory.soul.set'), text: z.string().min(1).max(20000) }),
  z.object({ type: z.literal('artifact.delete'), sessionId: z.string().min(1), path: z.string().min(1) }),
  z.object({ type: z.literal('providers.list') }),
  z.object({ type: z.literal('providers.install'), id: z.string().min(1) }),
  z.object({ type: z.literal('providers.refresh_login'), id: z.string().min(1) }),
  z.object({ type: z.literal('update.check') }),
  z.object({ type: z.literal('config.get') }),
  z.object({
    type: z.literal('config.set'),
    patch: z
      .object({
        appearance: z.enum(['system', 'light', 'dark']).optional(),
        language: z.enum(['en', 'zh']).optional(),
        defaultProvider: z.string().optional(),
        trace: z.boolean().optional(),
        hotkey: z.string().min(1).max(64).optional(),
        screenshotHotkey: z.string().min(1).max(64).optional(),
        fileHotkey: z.string().min(1).max(64).optional(),
        newChatHotkey: z.string().min(1).max(64).optional(),
        sessionsHotkey: z.string().min(1).max(64).optional(),
        artifactsHotkey: z.string().min(1).max(64).optional(),
        providers: z
          .record(
            z.string(),
            z
              .object({
                model: z.string().max(200).optional(),
                args: z.array(z.string()).optional(),
              })
              .strict()
          )
          .optional(),
      })
      .strict(),
  }),
]);

export type ClientMsg = z.infer<typeof ClientMsgSchema>;

/* ---------- daemon → client ---------- */

export type ServerMsg =
  | { type: 'hello.ok'; version: string; protocolVersion?: number; providers: ProviderDetect[] }
  | { type: 'pong' }
  | { type: 'error'; code: string; message: string }
  | { type: 'session.state'; sessionId: string; provider: ProviderId; title: string; running: boolean; runState: RunState }
  | { type: 'run.start'; sessionId: string; provider: ProviderId }
  | { type: 'run.end'; sessionId: string; ok: boolean; durationMs: number; steps: number; error?: string }
  | { type: 'step.start'; sessionId: string; id: string; code: StepCode; title: string; meta: string; detail?: string }
  | { type: 'step.update'; sessionId: string; id: string; status: StepStatus; meta?: string }
  | { type: 'step.end'; sessionId: string; id: string; status: StepStatus; meta?: string }
  | { type: 'thinking.start'; sessionId: string }
  | { type: 'thinking.delta'; sessionId: string; text: string }
  | { type: 'thinking.end'; sessionId: string }
  | { type: 'text.delta'; sessionId: string; text: string }
  | { type: 'text.done'; sessionId: string; html: string }
  | { type: 'approval.request'; id: string; sessionId: string; provider: ProviderId; kind?: 'risk' | 'memory'; tool: string; title: string; target: string; detail?: string; createdAt: number }
  | { type: 'approval.resolved'; id: string; action: 'allow' | 'deny' | 'timeout' | 'cancelled' }
  | { type: 'notify'; kind: 'done' | 'approval' | 'error'; sessionId?: string; approvalId?: string; approvalKind?: 'risk' | 'memory'; taskTitle?: string; title: string; body: string; artifactCount?: number }
  | { type: 'live.frame'; kind: 'browser' | 'screen'; dataUrl: string; caption: string; interactive?: boolean }
  | { type: 'providers.state'; providers: ProviderDetect[] }
  | { type: 'providers.action'; action: 'install' | 'refresh_login'; id: string; ok: boolean; error?: string }
  | { type: 'sessions.state'; sessions: SessionSummary[] }
  | { type: 'session.messages'; sessionId: string; messages: Array<{ id: number; role: 'user' | 'assistant'; content: string; createdAt: number; trace?: RunTrace }>; artifacts?: Artifact[] }
  | { type: 'user.message'; sessionId: string; id: number; content: string }
  | { type: 'session.queue'; sessionId: string; items: QueueItem[]; max: number }
  | { type: 'queue.delivered'; sessionId: string; id: string; mode: QueueMode; text: string; attachments?: Array<{ kind: Attachment['kind']; name: string }>; live?: boolean }
  | { type: 'artifacts'; sessionId: string; items: Artifact[] }
  | { type: 'artifact.deleted'; sessionId: string; path: string }
  | { type: 'memory.state'; soul: string; entries: MemoryEntry[]; lastDream?: DreamSummary | null; pendingDecisions?: number }
  | ({ type: 'update.state' } & UpdateState)
  | { type: 'config.state'; config: Config };

export function parseClientMsg(raw: string): ClientMsg | null {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  const res = ClientMsgSchema.safeParse(obj);
  return res.success ? (res.data as ClientMsg) : null;
}

export function encodeServerMsg(msg: ServerMsg): string {
  return JSON.stringify(msg);
}

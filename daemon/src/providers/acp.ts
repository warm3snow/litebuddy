import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { findExecutable, readVersion } from '../bin-path';
import { buildUserPrompt } from '../attachments';
import { PolicyGuard, type ToolKind } from '../policy';
import type { AgentEvent, ProviderDetect } from '../protocol';
import type { AgentProvider, TurnContext } from './types';
import { ACP_AGENT_SPECS, type AcpAgentSpec } from './acp-specs';

/** Spawn the daemon binary (or source entry in dev) in ACP bridge mode. */
function acpBridgeCommand(): string[] {
  const bin = process.env.LITEBUDDY_MCP_BIN;
  if (bin) return [bin, '--acp-bridge'];
  const entry = join(import.meta.dir, '..', 'entry.ts');
  if (existsSync(entry)) return [process.execPath, entry, '--acp-bridge'];
  return [process.execPath, '--acp-bridge'];
}

function createAcpProvider(spec: AcpAgentSpec): AgentProvider {
  const guard = new PolicyGuard();
  let cachedBin: string | null | undefined;

  const binPath = (): string => {
    if (cachedBin === undefined) cachedBin = findExecutable(spec.commands);
    return cachedBin ?? spec.commands[0];
  };

  return {
    id: spec.id,
    displayName: spec.displayName,
    transport: 'acp',
    capabilities: {
      streaming: true,
      partialMessages: true,
      images: false,
      resume: true,
      subagents: false,
      hooks: 'none',
    },

    binPath,

    async detect(): Promise<ProviderDetect> {
      const bin = findExecutable(spec.commands);
      if (!bin) return { id: spec.id, displayName: spec.displayName, installed: false };
      const version = readVersion(bin, 3000);
      const home = homedir();
      const hasLogin = (spec.loginDirs ?? []).some((dir) => existsSync(join(home, dir)));
      return {
        id: spec.id,
        displayName: spec.displayName,
        installed: true,
        version,
        path: bin,
        // Only report logged-in/unknown: some CLIs authenticate via env vars or an OS keychain.
        loggedIn: hasLogin ? true : undefined,
        ...(spec.models?.length ? { models: spec.models } : {}),
      };
    },

    buildTurn(t: TurnContext) {
      const cmd = [
        ...acpBridgeCommand(),
        '--agent',
        spec.id,
        '--bin',
        binPath(),
        '--session',
        t.sessionId,
        '--round',
        String(t.round),
        '--mcp-config',
        t.mcpConfigPath ?? '',
      ];
      if (t.model) cmd.push('--model', t.model);
      const text = buildUserPrompt(t.text, t.attachments);
      const stdin = JSON.stringify({
        text,
        systemPrompt: t.systemPrompt ?? '',
        history: t.history ?? [],
      });
      return { cmd, stdin };
    },

    parseLine(line: string): AgentEvent[] {
      const trimmed = line.trim();
      if (!trimmed) return [];
      try {
        const ev = JSON.parse(trimmed) as { type?: unknown };
        if (ev && typeof ev === 'object' && typeof ev.type === 'string') return [ev as AgentEvent];
      } catch {
        /* ignore non-JSON lines from the bridge */
      }
      return [];
    },

    resumeArg(): string[] {
      return [];
    },

    sessionIdOf(events: AgentEvent[]): string | null {
      const found = events.find((e) => e.type === 'session.init');
      return found && found.type === 'session.init' ? found.sessionId : null;
    },

    toolKind(tool: string): ToolKind {
      return guard.kindOf(spec.id, tool);
    },

    hookSpec() {
      return { events: [], approvalEvents: [] };
    },

    encodeHookDecision(decision: 'allow' | 'deny', reason: string): Record<string, unknown> {
      return { decision, reason };
    },
  };
}

export const acpProviders: AgentProvider[] = ACP_AGENT_SPECS.map(createAcpProvider);
export const acpProviderIds = new Set(acpProviders.map((p) => p.id));
export { createAcpProvider };

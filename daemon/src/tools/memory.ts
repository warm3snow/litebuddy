import type { AuthorizeConfig } from './authorize';
import type { ToolDef } from './types';

async function postDaemon(cfg: AuthorizeConfig, path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!cfg.daemonUrl) throw new Error('daemon URL is not configured');
  const res = await fetch(`${cfg.daemonUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-lb-token': cfg.token },
    body: JSON.stringify({ provider: cfg.provider, sessionId: cfg.sessionId, ...body }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Request failed (HTTP ${res.status})${text ? ': ' + text.slice(0, 200) : ''}`);
  }
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

/**
 * Long-term memory tools:
 * - decision_record: record decisions the user made in conversation (no extra confirmation); the 03:00 nightly Dream distills them into MEMORY.md.
 * - memory_propose: used when the user explicitly asks to immediately update/forget existing memory or change working principles; requires a confirmation card.
 */
export function buildMemoryTools(cfg: AuthorizeConfig): ToolDef[] {
  return [
    {
      name: 'decision_record',
      description:
        'Record an explicit decision/choice/preference the user made in conversation so the 03:00 nightly Dream can distill it into long-term memory. ' +
        'Call only after the user clearly decides (e.g. picked an option, confirmed a format/naming/workflow, accepted or rejected a rule). ' +
        'Do not record undecided items, your own guesses, casual chat, or one-off operation details. ' +
        'Use the same topic for the same subject; Dream updates old memory with the latest decision.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'Stable short topic key such as report-format, package-manager, commit-style (keep it consistent)' },
          category: {
            type: 'string',
            enum: ['profile', 'preference', 'decision', 'workflow'],
            description: 'profile / preference / decision / workflow',
          },
          decision: { type: 'string', description: 'One third-person, actionable fact, e.g. "Uses paragraph-style text for weekly reports, not tables"' },
          context: { type: 'string', description: 'Optional: background, reason, or alternatives' },
        },
        required: ['topic', 'category', 'decision'],
      },
      handler: async (args) => {
        const data = await postDaemon(cfg, '/decision/record', {
          topic: args.topic,
          category: args.category,
          decision: args.decision,
          context: args.context,
        });
        if (!data.ok) throw new Error(typeof data.reason === 'string' ? data.reason : 'Failed to record decision');
        return { ok: true, recorded: true, record: data.record };
      },
    },
    {
      name: 'memory_propose',
      description:
        'Use only when the user explicitly asks to immediately maintain existing long-term memory: update = update an existing memory, forget = forget a memory, set_soul = change working principles (only on explicit request). ' +
        'Shows a confirmation card and writes only after user approval. Do not use this tool to add new memory (add is disabled); use decision_record so the 03:00 nightly Dream distills decisions.',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['update', 'forget', 'set_soul'],
            description: 'update = update existing memory; forget = forget a memory; set_soul = replace the full SOUL.md (only when the user explicitly asks to change working principles/role)',
          },
          category: {
            type: 'string',
            enum: ['profile', 'preference', 'decision', 'workflow'],
            description: 'Memory category: profile / preference / decision / workflow',
          },
          text: {
            type: 'string',
            description: 'New memory text for update; full SOUL.md content for set_soul; memory text to forget for forget',
          },
          id: {
            type: 'string',
            description: 'Memory id for update/forget (from the id shown after each memory in the system prompt)',
          },
          reason: {
            type: 'string',
            description: 'Why this change is worthwhile (shown to the user on the confirmation card)',
          },
        },
        required: ['action'],
      },
      handler: async (args) => {
        const data = await postDaemon(cfg, '/memory/propose', {
          action: args.action,
          category: args.category,
          text: args.text,
          id: args.id,
          reason: args.reason,
        });
        if (!data.ok) throw new Error(typeof data.reason === 'string' ? data.reason : 'User did not approve the long-term memory change');
        return {
          ok: true,
          action: args.action,
          ...(data.entry ? { entry: data.entry } : {}),
          ...(data.removed ? { removed: data.removed } : {}),
        };
      },
    },
  ];
}

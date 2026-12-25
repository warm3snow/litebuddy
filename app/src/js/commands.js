const COMMANDS = {
  help: { usage: '/help', desc: 'List slash commands and keyboard shortcuts' },
  model: { usage: '/model [name]', desc: 'Show current model, or switch model for the current Agent' },
  trace: { usage: '/trace [on|off]', desc: 'Record run trajectories for model post-training (default off)' },
  stop: { usage: '/stop', desc: 'Stop the currently running task' },
  undo: { usage: '/undo', desc: 'Rewind the conversation to before the last message' },
  clear: { usage: '/clear', desc: 'Clear the conversation context' },
};

export const SLASH_COMMANDS = Object.entries(COMMANDS).map(([name, c]) => ({ name, ...c }));
export const SLASH_COMMAND_NAMES = new Set(Object.keys(COMMANDS));

const SHORTCUTS = [
  { code: '⌘.', desc: 'Stop the current task' },
  { code: '⌘/', desc: 'Show commands and shortcuts' },
  { code: '⌘N', desc: 'New chat' },
  { code: '⌘L', desc: 'Show or hide the session list' },
  { code: '⌘W', desc: 'Hide window' },
  { code: 'Esc', desc: 'Close popover / command menu, or hide window' },
  { code: '⏎ / ⇧⏎', desc: 'Send / newline' },
  { code: '⏎ / ⌥⏎', desc: 'While running: steer now / queue a follow-up (max 5)' },
  { code: '/', desc: 'Open slash command suggestions' },
];

export function showHelp(ctx) {
  ctx.appendCard({
    label: 'COMMANDS',
    title: 'Slash commands',
    rows: Object.values(COMMANDS).map((c) => ({ code: c.usage, desc: c.desc })),
  });
  ctx.appendCard({
    label: 'SHORTCUTS',
    title: 'Keyboard shortcuts',
    rows: SHORTCUTS,
    footer: 'Global shortcuts are configurable from the keyboard button in the top bar.',
  });
}

export function parseSlashCommand(text) {
  const m = /^\/([a-z][a-z-]*)(?:\s+([\s\S]*))?$/.exec(String(text ?? '').trim());
  if (!m) return null;
  return { name: m[1], arg: (m[2] ?? '').trim() };
}

function resolveModel(models, arg) {
  if (models.includes(arg)) return { model: arg };
  const matches = models.filter((m) => {
    const tail = m.includes('/') ? m.slice(m.lastIndexOf('/') + 1) : m;
    return tail === arg || tail.split(':').pop() === arg;
  });
  if (matches.length === 1) return { model: matches[0] };
  if (matches.length > 1) return { error: `Ambiguous model "${arg}". Matches: ${matches.join(', ')}` };
  return { error: `Unknown model "${arg}". Available: ${models.join(', ')}` };
}

export function runSlashCommand(cmd, ctx) {
  switch (cmd.name) {
    case 'help': {
      showHelp(ctx);
      return true;
    }
    case 'trace': {
      const arg = cmd.arg.toLowerCase();
      const label = (on) => (on ? 'on' : 'off');
      if (!arg) {
        const on = Boolean(ctx.traceEnabled?.());
        ctx.appendSystem(`Trajectory recording is ${label(on)}. Use /trace on or /trace off.`);
        return true;
      }
      if (arg !== 'on' && arg !== 'off') {
        ctx.appendSystem('Usage: /trace on | /trace off', true);
        return true;
      }
      const next = arg === 'on';
      ctx.setTraceEnabled?.(next);
      ctx.appendSystem(
        next
          ? 'Trajectory recording is on. Runs will be saved to ~/.litebuddy/traces/.'
          : 'Trajectory recording is off.'
      );
      return true;
    }
    case 'stop': {
      if (!ctx.isRunning()) {
        ctx.appendSystem('No task is running.');
        return true;
      }
      ctx.stopTask();
      ctx.appendSystem('Stopping current task…');
      return true;
    }
    case 'undo': {
      ctx.undoLastTurn();
      return true;
    }
    case 'clear': {
      ctx.clearConversation();
      return true;
    }
    case 'model': {
      const providerId = ctx.currentProviderId();
      const provider = (ctx.providers?.() || []).find((p) => p.id === providerId);
      const models = Array.isArray(provider?.models) ? provider.models : [];
      const current = ctx.currentModelId(providerId);
      if (!cmd.arg) {
        ctx.appendCard({
          label: 'MODEL',
          title: `${providerId} · ${current || 'default'}`,
          subtitle: models.length
            ? `Available models for ${providerId}:`
            : 'This Agent exposes no model list and uses its own default.',
          chips: models.length
            ? [{ value: '', name: 'Default' }, ...models.map((m) => ({ value: m, name: m }))]
            : undefined,
          activeValue: current || '',
          onPick: models.length
            ? (value) => {
                ctx.selectModel(providerId, value);
                return `${providerId} · ${value || 'default'}`;
              }
            : undefined,
          footer: 'Click a model or use /model <name>; /model default follows Agent settings.',
        });
        return true;
      }
      if (cmd.arg === 'default') {
        ctx.selectModel(providerId, '');
        ctx.appendCard({
          label: 'MODEL',
          title: `${providerId} · default`,
          subtitle: 'Model reset to follow Agent settings.',
        });
        return true;
      }
      if (!models.length) {
        ctx.appendSystem(`Agent ${providerId} exposes no model list; keeping its default.`, true);
        return true;
      }
      const resolved = resolveModel(models, cmd.arg);
      if (resolved.error) {
        ctx.appendSystem(resolved.error, true);
        return true;
      }
      ctx.selectModel(providerId, resolved.model);
      ctx.appendCard({
        label: 'MODEL',
        title: `${providerId} · ${resolved.model}`,
        subtitle: 'Model switched for this Agent.',
      });
      return true;
    }
    default:
      return false;
  }
}

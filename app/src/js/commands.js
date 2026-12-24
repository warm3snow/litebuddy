const COMMANDS = {
  help: { usage: '/help', desc: 'List available slash commands' },
  model: { usage: '/model [name]', desc: 'Show current model, or switch model for the current Agent' },
  clear: { usage: '/clear', desc: 'Clear the conversation and start a new chat' },
};

export const SLASH_COMMAND_NAMES = new Set(Object.keys(COMMANDS));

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
      const lines = ['Commands:', ...Object.values(COMMANDS).map((c) => `${c.usage} — ${c.desc}`)];
      ctx.appendSystem(lines.join('\n'));
      return true;
    }
    case 'clear': {
      ctx.startNewChat();
      ctx.appendSystem('Chat cleared. Started a new chat.');
      return true;
    }
    case 'model': {
      const providerId = ctx.currentProviderId();
      const provider = (ctx.providers?.() || []).find((p) => p.id === providerId);
      const models = Array.isArray(provider?.models) ? provider.models : [];
      const current = ctx.currentModelId(providerId);
      if (!cmd.arg) {
        const lines = [`Model: ${providerId} · ${current || 'default'}`];
        if (models.length) lines.push(`Available: ${models.join(', ')}`);
        else lines.push('This Agent exposes no model list and uses its own default.');
        lines.push('Use /model <name> to switch, or /model default to follow Agent settings.');
        ctx.appendSystem(lines.join('\n'));
        return true;
      }
      if (cmd.arg === 'default') {
        ctx.selectModel(providerId, '');
        ctx.appendSystem(`Model reset: ${providerId} · default`);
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
      ctx.appendSystem(`Model set: ${providerId} · ${resolved.model}`);
      return true;
    }
    default:
      return false;
  }
}

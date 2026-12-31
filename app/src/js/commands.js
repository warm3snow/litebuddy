import { t } from './locale.js';

const COMMANDS = {
  help: { usage: '/help', descKey: 'commands.helpDesc' },
  model: { usage: '/model [name]', descKey: 'commands.modelDesc' },
  trace: { usage: '/trace [on|off]', descKey: 'commands.traceDesc' },
  stop: { usage: '/stop', descKey: 'commands.stopDesc' },
  undo: { usage: '/undo', descKey: 'commands.undoDesc' },
  clear: { usage: '/clear', descKey: 'commands.clearDesc' },
};

export function getSlashCommands() {
  return Object.entries(COMMANDS).map(([name, c]) => ({ name, usage: c.usage, desc: t(c.descKey) }));
}

export const SLASH_COMMAND_NAMES = new Set(Object.keys(COMMANDS));

const SHORTCUTS = [
  { code: '⌘.', descKey: 'sc.stop' },
  { code: '⌘/', descKey: 'sc.help' },
  { code: '⌘N', descKey: 'sc.newChat' },
  { code: '⌘L', descKey: 'sc.sessions' },
  { code: '⌘W', descKey: 'sc.hideWindow' },
  { code: 'Esc', descKey: 'sc.esc' },
  { code: '⏎ / ⇧⏎', descKey: 'sc.send' },
  { code: '⏎ / ⌥⏎', descKey: 'sc.queue' },
  { code: '/', descKey: 'sc.slash' },
];

export function showHelp(ctx) {
  ctx.appendCard({
    label: t('help.commandsLabel'),
    title: t('help.commandsTitle'),
    rows: getSlashCommands().map((c) => ({ code: c.usage, desc: c.desc })),
  });
  ctx.appendCard({
    label: t('help.shortcutsLabel'),
    title: t('help.shortcutsTitle'),
    rows: SHORTCUTS.map((s) => ({ code: s.code, desc: t(s.descKey) })),
    footer: t('help.shortcutsFooter'),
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
  if (matches.length > 1) return { error: t('commands.ambiguousModel', { arg, matches: matches.join(', ') }) };
  return { error: t('commands.unknownModel', { arg, models: models.join(', ') }) };
}

export function runSlashCommand(cmd, ctx) {
  switch (cmd.name) {
    case 'help': {
      showHelp(ctx);
      return true;
    }
    case 'trace': {
      const arg = cmd.arg.toLowerCase();
      const label = (on) => t(on ? 'commands.traceOn' : 'commands.traceOff');
      if (!arg) {
        const on = Boolean(ctx.traceEnabled?.());
        ctx.appendSystem(t('commands.traceState', { state: label(on) }));
        return true;
      }
      if (arg !== 'on' && arg !== 'off') {
        ctx.appendSystem(t('commands.traceUsage'), true);
        return true;
      }
      const next = arg === 'on';
      ctx.setTraceEnabled?.(next);
      ctx.appendSystem(t(next ? 'commands.traceEnabled' : 'commands.traceDisabled'));
      return true;
    }
    case 'stop': {
      if (!ctx.isRunning()) {
        ctx.appendSystem(t('commands.noTask'));
        return true;
      }
      ctx.stopTask();
      ctx.appendSystem(t('commands.stopping'));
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
          label: t('commands.modelLabel'),
          title: `${providerId} · ${current || t('providers.default')}`,
          subtitle: models.length
            ? t('commands.availableModels', { provider: providerId })
            : t('commands.noModelList'),
          chips: models.length
            ? [{ value: '', name: t('commands.defaultChip') }, ...models.map((m) => ({ value: m, name: m }))]
            : undefined,
          activeValue: current || '',
          onPick: models.length
            ? (value) => {
                ctx.selectModel(providerId, value);
                return `${providerId} · ${value || t('providers.default')}`;
              }
            : undefined,
          footer: t('commands.modelFooter'),
        });
        return true;
      }
      if (cmd.arg === 'default') {
        ctx.selectModel(providerId, '');
        ctx.appendCard({
          label: t('commands.modelLabel'),
          title: `${providerId} · ${t('providers.default')}`,
          subtitle: t('commands.modelReset'),
        });
        return true;
      }
      if (!models.length) {
        ctx.appendSystem(t('commands.noModelListShort', { provider: providerId }), true);
        return true;
      }
      const resolved = resolveModel(models, cmd.arg);
      if (resolved.error) {
        ctx.appendSystem(resolved.error, true);
        return true;
      }
      ctx.selectModel(providerId, resolved.model);
      ctx.appendCard({
        label: t('commands.modelLabel'),
        title: `${providerId} · ${resolved.model}`,
        subtitle: t('commands.modelSwitched'),
      });
      return true;
    }
    default:
      return false;
  }
}

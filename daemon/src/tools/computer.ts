import type { ToolDef } from './types';

export interface ComputerHelper {
  call(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
}

const appParam = { type: 'string', description: 'App name being operated on (used for policy checks, optional)' };

export function buildComputerTools(helper: ComputerHelper): ToolDef[] {
  return [
    {
      name: 'computer_screenshot',
      description: 'Capture the full screen or a specified window/region; returns PNG path and dimensions. Use after key actions to verify.',
      inputSchema: {
        type: 'object',
        properties: {
          window: { type: 'string', description: 'Window title or app name fragment (optional; full screen by default)' },
          region: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: '[x, y, width, height]' },
        },
      },
      handler: async (args) => helper.call('screenshot', { window: args.window, region: args.region }),
    },
    {
      name: 'computer_list_windows',
      description: 'List windows on screen (app, title, bounds, focus state).',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => helper.call('listWindows', {}),
    },
    {
      name: 'computer_open_app',
      description: 'Open or activate an app, e.g. Notes, Numbers, Safari.',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string', description: 'App name' } },
        required: ['name'],
      },
      handler: async (args) => {
        if (typeof args.name !== 'string' || !args.name.trim()) throw new Error('name is required');
        return helper.call('openApp', { name: args.name });
      },
    },
    {
      name: 'computer_focus_window',
      description: 'Focus an app or window (optional window title fragment).',
      inputSchema: {
        type: 'object',
        properties: { app: { type: 'string' }, title: { type: 'string' } },
      },
      handler: async (args) => helper.call('focusWindow', { app: args.app, title: args.title }),
    },
    {
      name: 'computer_ui_tree',
      description: 'Read the accessibility tree of the current (or specified) app; returns interactive elements with short ids for locating buttons/inputs.',
      inputSchema: {
        type: 'object',
        properties: {
          app: { type: 'string' },
          maxDepth: { type: 'number' },
          maxNodes: { type: 'number' },
        },
      },
      handler: async (args) =>
        helper.call('uiTree', { app: args.app, maxDepth: args.maxDepth ?? 8, maxNodes: args.maxNodes ?? 200 }),
    },
    {
      name: 'computer_click',
      description: 'Click screen coordinates or an accessibility element id (from computer_ui_tree).',
      inputSchema: {
        type: 'object',
        properties: {
          elementId: { type: 'string' },
          x: { type: 'number' },
          y: { type: 'number' },
          button: { type: 'string', enum: ['left', 'right'] },
          count: { type: 'number' },
          app: appParam,
        },
      },
      handler: async (args) => {
        const params: Record<string, unknown> = { button: args.button ?? 'left', count: args.count ?? 1 };
        if (typeof args.elementId === 'string' && args.elementId) {
          params.elementId = args.elementId;
        } else {
          if (typeof args.x !== 'number' || typeof args.y !== 'number') throw new Error('elementId or x/y coordinates are required');
          params.x = args.x;
          params.y = args.y;
        }
        return helper.call('click', params);
      },
    },
    {
      name: 'computer_type',
      description: 'Type text into the focused input (supports Unicode).',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' }, app: appParam },
        required: ['text'],
      },
      handler: async (args) => {
        if (typeof args.text !== 'string') throw new Error('text is required');
        return helper.call('type', { text: args.text });
      },
    },
    {
      name: 'computer_key',
      description: 'Send a key combo such as cmd+s, cmd+shift+4, enter, escape, tab.',
      inputSchema: {
        type: 'object',
        properties: { combo: { type: 'string' }, app: appParam },
        required: ['combo'],
      },
      handler: async (args) => {
        if (typeof args.combo !== 'string' || !args.combo) throw new Error('combo is required');
        return helper.call('key', { combo: args.combo });
      },
    },
    {
      name: 'computer_scroll',
      description: 'Scroll at coordinates (or current position). Positive dy scrolls down, positive dx scrolls right.',
      inputSchema: {
        type: 'object',
        properties: { x: { type: 'number' }, y: { type: 'number' }, dx: { type: 'number' }, dy: { type: 'number' }, app: appParam },
      },
      handler: async (args) =>
        helper.call('scroll', { x: args.x, y: args.y, dx: args.dx ?? 0, dy: args.dy ?? 0 }),
    },
    {
      name: 'computer_drag',
      description: 'Drag from one point to another.',
      inputSchema: {
        type: 'object',
        properties: {
          fromX: { type: 'number' },
          fromY: { type: 'number' },
          toX: { type: 'number' },
          toY: { type: 'number' },
          durationMs: { type: 'number' },
          app: appParam,
        },
        required: ['fromX', 'fromY', 'toX', 'toY'],
      },
      handler: async (args) => {
        for (const k of ['fromX', 'fromY', 'toX', 'toY']) {
          if (typeof args[k] !== 'number') throw new Error(`${k} is required`);
        }
        return helper.call('drag', {
          fromX: args.fromX,
          fromY: args.fromY,
          toX: args.toX,
          toY: args.toY,
          durationMs: args.durationMs ?? 300,
        });
      },
    },
  ];
}

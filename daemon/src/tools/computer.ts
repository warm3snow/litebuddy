import type { ToolDef } from './types';

export interface ComputerHelper {
  call(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
}

const appParam = { type: 'string', description: '当前操作的 App 名称（用于策略判断，可选）' };

export function buildComputerTools(helper: ComputerHelper): ToolDef[] {
  return [
    {
      name: 'computer_screenshot',
      description: '截取全屏或指定窗口/区域，返回 PNG 文件路径与尺寸。关键操作后用它确认结果。',
      inputSchema: {
        type: 'object',
        properties: {
          window: { type: 'string', description: '窗口标题或 App 名称关键词（可选，默认全屏）' },
          region: { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: '[x, y, width, height]' },
        },
      },
      handler: async (args) => helper.call('screenshot', { window: args.window, region: args.region }),
    },
    {
      name: 'computer_list_windows',
      description: '列出当前屏幕上的窗口（App、标题、位置大小、是否聚焦）。',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => helper.call('listWindows', {}),
    },
    {
      name: 'computer_open_app',
      description: '打开或激活指定 App，例如「备忘录」「Numbers」「Safari」。',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string', description: 'App 名称' } },
        required: ['name'],
      },
      handler: async (args) => {
        if (typeof args.name !== 'string' || !args.name.trim()) throw new Error('name 必填');
        return helper.call('openApp', { name: args.name });
      },
    },
    {
      name: 'computer_focus_window',
      description: '聚焦某个 App 或窗口（可指定窗口标题关键词）。',
      inputSchema: {
        type: 'object',
        properties: { app: { type: 'string' }, title: { type: 'string' } },
      },
      handler: async (args) => helper.call('focusWindow', { app: args.app, title: args.title }),
    },
    {
      name: 'computer_ui_tree',
      description: '读取当前（或指定）App 的辅助功能树，返回带短 id 的可交互元素，用于定位按钮/输入框。',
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
      description: '点击屏幕坐标或辅助功能树里的元素 id（来自 computer_ui_tree）。',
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
          if (typeof args.x !== 'number' || typeof args.y !== 'number') throw new Error('需要 elementId 或 x/y 坐标');
          params.x = args.x;
          params.y = args.y;
        }
        return helper.call('click', params);
      },
    },
    {
      name: 'computer_type',
      description: '向当前聚焦的输入位置输入文本（支持中文）。',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' }, app: appParam },
        required: ['text'],
      },
      handler: async (args) => {
        if (typeof args.text !== 'string') throw new Error('text 必填');
        return helper.call('type', { text: args.text });
      },
    },
    {
      name: 'computer_key',
      description: '发送组合键，如 cmd+s、cmd+shift+4、enter、escape、tab。',
      inputSchema: {
        type: 'object',
        properties: { combo: { type: 'string' }, app: appParam },
        required: ['combo'],
      },
      handler: async (args) => {
        if (typeof args.combo !== 'string' || !args.combo) throw new Error('combo 必填');
        return helper.call('key', { combo: args.combo });
      },
    },
    {
      name: 'computer_scroll',
      description: '在指定坐标（或当前位置）滚动。dy 为正向下，dx 为正向右。',
      inputSchema: {
        type: 'object',
        properties: { x: { type: 'number' }, y: { type: 'number' }, dx: { type: 'number' }, dy: { type: 'number' }, app: appParam },
      },
      handler: async (args) =>
        helper.call('scroll', { x: args.x, y: args.y, dx: args.dx ?? 0, dy: args.dy ?? 0 }),
    },
    {
      name: 'computer_drag',
      description: '从一点拖拽到另一点。',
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
          if (typeof args[k] !== 'number') throw new Error(`${k} 必填`);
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

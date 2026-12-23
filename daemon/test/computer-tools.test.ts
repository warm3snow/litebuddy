import { describe, expect, test } from 'bun:test';
import { buildComputerTools } from '../src/tools/computer';
import type { ToolDef } from '../src/tools/types';

function fakeHelper() {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  return {
    calls,
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === 'click') return { x: 12, y: 34 };
      if (method === 'screenshot') return { path: '/tmp/a.png', width: 100, height: 80 };
      if (method === 'uiTree') return { app: 'Notes', nodes: [] };
      if (method === 'listWindows') return [{ app: 'Finder', title: 'Desktop' }];
      return { ok: true };
    },
  };
}

function get(tools: ToolDef[], name: string): ToolDef {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error('missing tool ' + name);
  return t;
}

describe('computer tools', () => {
  test('exposes 10 tools, each with description and inputSchema', () => {
    const tools = buildComputerTools(fakeHelper());
    expect(tools.map((t) => t.name)).toEqual([
      'computer_screenshot',
      'computer_list_windows',
      'computer_open_app',
      'computer_focus_window',
      'computer_ui_tree',
      'computer_click',
      'computer_type',
      'computer_key',
      'computer_scroll',
      'computer_drag',
    ]);
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(4);
      expect(t.inputSchema).toMatchObject({ type: 'object' });
    }
  });

  test('computer_open_app validates name and forwards', async () => {
    const h = fakeHelper();
    const tools = buildComputerTools(h);
    await get(tools, 'computer_open_app').handler({ name: 'Notes' });
    expect(h.calls.at(-1)).toEqual({ method: 'openApp', params: { name: 'Notes' } });
    await expect(get(tools, 'computer_open_app').handler({})).rejects.toThrow('name');
  });

  test('computer_click supports elementId and coordinates', async () => {
    const h = fakeHelper();
    const tools = buildComputerTools(h);
    const click = get(tools, 'computer_click');
    await click.handler({ elementId: 'e3', app: 'Notes' });
    expect(h.calls.at(-1)).toEqual({ method: 'click', params: { button: 'left', count: 1, elementId: 'e3' } });
    await click.handler({ x: 10, y: 20, count: 2, button: 'right' });
    expect(h.calls.at(-1)).toEqual({ method: 'click', params: { button: 'right', count: 2, x: 10, y: 20 } });
    await expect(click.handler({})).rejects.toThrow('elementId');
  });

  test('type / key / drag validate required params', async () => {
    const h = fakeHelper();
    const tools = buildComputerTools(h);
    await get(tools, 'computer_type').handler({ text: 'hello' });
    expect(h.calls.at(-1)).toEqual({ method: 'type', params: { text: 'hello' } });
    await expect(get(tools, 'computer_type').handler({})).rejects.toThrow('text');

    await get(tools, 'computer_key').handler({ combo: 'cmd+s' });
    expect(h.calls.at(-1)).toEqual({ method: 'key', params: { combo: 'cmd+s' } });
    await expect(get(tools, 'computer_key').handler({})).rejects.toThrow('combo');

    await get(tools, 'computer_drag').handler({ fromX: 1, fromY: 2, toX: 3, toY: 4 });
    expect(h.calls.at(-1)).toEqual({ method: 'drag', params: { fromX: 1, fromY: 2, toX: 3, toY: 4, durationMs: 300 } });
    await expect(get(tools, 'computer_drag').handler({ fromX: 1 })).rejects.toThrow('fromY');
  });

  test('screenshot / uiTree / listWindows / scroll pass through and apply defaults', async () => {
    const h = fakeHelper();
    const tools = buildComputerTools(h);
    const shot = await get(tools, 'computer_screenshot').handler({ window: 'Notes', region: [0, 0, 100, 80] });
    expect(shot).toEqual({ path: '/tmp/a.png', width: 100, height: 80 });
    expect(h.calls.at(-1)).toEqual({ method: 'screenshot', params: { window: 'Notes', region: [0, 0, 100, 80] } });

    await get(tools, 'computer_ui_tree').handler({ app: 'Notes' });
    expect(h.calls.at(-1)).toEqual({ method: 'uiTree', params: { app: 'Notes', maxDepth: 8, maxNodes: 200 } });

    await get(tools, 'computer_list_windows').handler({});
    expect(h.calls.at(-1)?.method).toBe('listWindows');

    await get(tools, 'computer_scroll').handler({ dy: 120, x: 5, y: 6 });
    expect(h.calls.at(-1)).toEqual({ method: 'scroll', params: { x: 5, y: 6, dx: 0, dy: 120 } });
  });

  test('propagates helper errors', async () => {
    const tools = buildComputerTools({ call: async () => { throw new Error('Helper process exited'); } });
    await expect(get(tools, 'computer_list_windows').handler({})).rejects.toThrow('Helper process exited');
  });
});

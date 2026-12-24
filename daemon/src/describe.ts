import { basename } from 'node:path';
import { stripMcp } from './policy';

interface ToolDescription {
  title: string;
  target: string;
  label: string;
  detail?: string;
}

function asString(v: unknown): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map((x) => String(x)).join(' ');
  return '';
}

function truncate(s: string, n = 60): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

export function describeTool(tool: string, input: Record<string, unknown> = {}): ToolDescription {
  const raw = stripMcp(tool);
  const t = raw.toLowerCase();
  const command = asString(input.command ?? input.cmd ?? '');
  const filePath = asString(input.file_path ?? input.filePath ?? input.path ?? input.target_file ?? input.target ?? input.absolute_path ?? '');
  const app = asString(input.app ?? input.application ?? input.name ?? '');
  const url = asString(input.url ?? '');
  const query = asString(input.query ?? input.q ?? '');

  if (t === 'read_file' || t === 'read_many_files') {
    return { title: 'Read file', target: filePath, label: filePath ? basename(filePath) : 'File' };
  }
  if (t === 'write_file' || t === 'replace' || t === 'edit_file') {
    return { title: t === 'write_file' ? 'Write file' : 'Edit file', target: filePath, label: filePath ? basename(filePath) : 'File' };
  }
  if (t === 'write' || t === 'edit' || t === 'notebookedit' || t === 'file_change' || t === 'apply_patch' || t === 'delete' || t === 'move') {
    const title = t === 'write' || t === 'file_change' ? 'Write file' : t === 'delete' ? 'Delete file' : t === 'move' ? 'Move file' : 'Edit file';
    return { title, target: filePath, label: filePath ? basename(filePath) : 'File' };
  }
  if (t === 'read' || t === 'glob' || t === 'grep' || t === 'viewimage') {
    return { title: 'Read file', target: filePath || asString(input.pattern), label: filePath ? basename(filePath) : 'File' };
  }
  if (['bash', 'powershell', 'command_execution', 'run_shell_command', 'exec_command', 'execute_shell', 'shell'].includes(t)) {
    return { title: 'Run command', target: command, label: 'Terminal', detail: command };
  }
  if (t === 'websearch' || t === 'web_search' || t === 'google_web_search') {
    return { title: 'Search web', target: query, label: 'Search' };
  }
  if (t === 'webfetch' || t === 'web_fetch') {
    return { title: 'Read web page', target: url, label: 'Web' };
  }
  if (t === 'computer_open_app') {
    return { title: `Open ${app || 'App'}`, target: app, label: app || 'App' };
  }
  if (t === 'computer_focus_window') {
    return { title: `Focus window ${app || ''}`.trim(), target: app, label: app || 'Window' };
  }
  if (t === 'computer_ui_tree') {
    return { title: 'Inspect UI tree', target: app || 'Current app', label: app || 'UI' };
  }
  if (t === 'computer_screenshot') {
    return { title: 'Capture screen', target: asString(input.window) || asString(input.region) || 'Full screen', label: 'Screen' };
  }
  if (t === 'computer_click') {
    const pos = input.x !== undefined && input.y !== undefined ? `${input.x}, ${input.y}` : asString(input.elementId) || 'element';
    return { title: 'Click UI element', target: `Position ${pos}`, label: app || 'UI' };
  }
  if (t === 'computer_type') {
    return { title: 'Type text', target: truncate(asString(input.text ?? input.content)), label: app || 'UI' };
  }
  if (t === 'computer_key') {
    return { title: 'Send key combo', target: asString(input.combo ?? input.key ?? input.keys), label: app || 'UI' };
  }
  if (t === 'computer_scroll' || t === 'computer_drag') {
    return { title: t === 'computer_scroll' ? 'Scroll UI' : 'Drag UI element', target: app || 'Current app', label: app || 'UI' };
  }
  if (t === 'browser_open' || t === 'browser_navigate') {
    return { title: 'Open web page', target: url, label: 'Browser' };
  }
  if (t === 'browser_snapshot') {
    return { title: 'Inspect page', target: url || 'Current page', label: 'Browser' };
  }
  if (t === 'browser_click') {
    return { title: 'Click page element', target: asString(input.ref) || truncate(asString(input.text ?? input.target)), label: 'Browser' };
  }
  if (t === 'browser_type') {
    return { title: 'Fill page input', target: truncate(asString(input.text)), label: 'Browser' };
  }
  if (t === 'browser_extract') {
    return { title: 'Extract page text', target: asString(input.selector) || 'Body', label: 'Browser' };
  }
  if (t === 'browser_screenshot') {
    return { title: 'Capture page', target: url || 'Current page', label: 'Browser' };
  }
  if (t === 'browser_press' || t === 'browser_scroll' || t === 'browser_tabs') {
    return { title: `Browser action ${raw}`, target: asString(input.key ?? input.action ?? ''), label: 'Browser' };
  }
  if (t === 'decision_record' || t === 'decision') {
    const topic = asString(input.topic ?? '');
    return { title: 'Record user decision', target: `${topic ? `[${topic}] ` : ''}${truncate(asString(input.decision ?? ''))}`, label: 'Memory' };
  }
  if (t === 'memory_propose' || t === 'memory') {
    const action = asString(input.action ?? '');
    const label = action === 'forget' || action === 'delete' ? 'forget a memory' : action === 'update' ? 'update a memory' : action === 'set_soul' ? 'update working principles' : 'maintain memory';
    return { title: `Propose to ${label}`, target: truncate(asString(input.text ?? input.id ?? '')), label: 'Memory' };
  }

  let target = '';
  try {
    target = truncate(JSON.stringify(input), 80);
  } catch {
    target = '';
  }
  return { title: raw, target, label: raw };
}

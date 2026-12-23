import { basename } from 'node:path';
import { stripMcp } from './policy';

export interface ToolDescription {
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
    return { title: '读取文件', target: filePath, label: filePath ? basename(filePath) : '文件' };
  }
  if (t === 'write_file' || t === 'replace' || t === 'edit_file') {
    return { title: t === 'write_file' ? '写入文件' : '修改文件', target: filePath, label: filePath ? basename(filePath) : '文件' };
  }
  if (t === 'write' || t === 'edit' || t === 'notebookedit' || t === 'file_change' || t === 'apply_patch') {
    return { title: t === 'write' || t === 'file_change' ? '写入文件' : '修改文件', target: filePath, label: filePath ? basename(filePath) : '文件' };
  }
  if (t === 'read' || t === 'glob' || t === 'grep' || t === 'viewimage') {
    return { title: '读取文件', target: filePath || asString(input.pattern), label: filePath ? basename(filePath) : '文件' };
  }
  if (['bash', 'powershell', 'command_execution', 'run_shell_command', 'exec_command', 'execute_shell', 'shell'].includes(t)) {
    return { title: '执行终端命令', target: command, label: '终端', detail: command };
  }
  if (t === 'websearch' || t === 'web_search' || t === 'google_web_search') {
    return { title: '搜索网页', target: query, label: '搜索' };
  }
  if (t === 'webfetch' || t === 'web_fetch') {
    return { title: '读取网页', target: url, label: '网页' };
  }
  if (t === 'computer_open_app') {
    return { title: `打开 ${app || 'App'}`, target: app, label: app || 'App' };
  }
  if (t === 'computer_focus_window') {
    return { title: `聚焦窗口 ${app || ''}`.trim(), target: app, label: app || '窗口' };
  }
  if (t === 'computer_ui_tree') {
    return { title: '读取界面结构', target: app || '当前 App', label: app || '界面' };
  }
  if (t === 'computer_screenshot') {
    return { title: '截取屏幕', target: asString(input.window) || asString(input.region) || '全屏', label: '屏幕' };
  }
  if (t === 'computer_click') {
    const pos = input.x !== undefined && input.y !== undefined ? `${input.x}, ${input.y}` : asString(input.elementId) || '元素';
    return { title: '点击界面元素', target: `坐标 ${pos}`, label: app || '界面' };
  }
  if (t === 'computer_type') {
    return { title: '输入文本', target: truncate(asString(input.text ?? input.content)), label: app || '界面' };
  }
  if (t === 'computer_key') {
    return { title: '发送快捷键', target: asString(input.combo ?? input.key ?? input.keys), label: app || '界面' };
  }
  if (t === 'computer_scroll' || t === 'computer_drag') {
    return { title: t === 'computer_scroll' ? '滚动界面' : '拖拽界面元素', target: app || '当前 App', label: app || '界面' };
  }
  if (t === 'browser_open' || t === 'browser_navigate') {
    return { title: '打开网页', target: url, label: '浏览器' };
  }
  if (t === 'browser_snapshot') {
    return { title: '读取页面结构', target: url || '当前页面', label: '浏览器' };
  }
  if (t === 'browser_click') {
    return { title: '点击页面元素', target: asString(input.ref) || truncate(asString(input.text ?? input.target)), label: '浏览器' };
  }
  if (t === 'browser_type') {
    return { title: '填写页面内容', target: truncate(asString(input.text)), label: '浏览器' };
  }
  if (t === 'browser_extract') {
    return { title: '提取页面文本', target: asString(input.selector) || '正文', label: '浏览器' };
  }
  if (t === 'browser_screenshot') {
    return { title: '截取页面', target: url || '当前页面', label: '浏览器' };
  }
  if (t === 'browser_press' || t === 'browser_scroll' || t === 'browser_tabs') {
    return { title: `浏览器操作 ${raw}`, target: asString(input.key ?? input.action ?? ''), label: '浏览器' };
  }
  if (t === 'decision_record' || t === 'decision') {
    const topic = asString(input.topic ?? '');
    return { title: '记录用户决策', target: `${topic ? `[${topic}] ` : ''}${truncate(asString(input.decision ?? ''))}`, label: '长期记忆' };
  }
  if (t === 'memory_propose' || t === 'memory') {
    const action = asString(input.action ?? '');
    const label = action === 'forget' || action === 'delete' ? '忘记一条记忆' : action === 'update' ? '更新一条记忆' : action === 'set_soul' ? '更新工作原则' : '维护长期记忆';
    return { title: `提议${label}`, target: truncate(asString(input.text ?? input.id ?? '')), label: '长期记忆' };
  }

  let target = '';
  try {
    target = truncate(JSON.stringify(input), 80);
  } catch {
    target = '';
  }
  return { title: raw, target, label: raw };
}

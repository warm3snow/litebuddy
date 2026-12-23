import type { Attachment } from './protocol';

export function buildUserPrompt(text: string, attachments: Attachment[] = []): string {
  if (!attachments.length) return text;
  const body = text.trim();
  const lines = attachments.map((a) => `- [${a.kind}] ${a.name} → ${a.path}`);
  const hasImage = attachments.some((a) => a.kind === 'image' || a.kind === 'shot');
  const hints = ['以上为本地文件绝对路径；需要时用 Read 或 ViewImage 读取。'];
  if (hasImage) hints.push('图片附件请先查看后再回答。');
  hints.push('生成的产物请写入 ~/.litebuddy/outputs/。');
  return [body, '', '<attachments>', ...lines, '</attachments>', `（${hints.join('')}）`].join('\n');
}

import type { Attachment } from './protocol';

export function buildUserPrompt(text: string, attachments: Attachment[] = []): string {
  const body = text.trim();
  if (!attachments.length) return body;
  const lines = attachments.map((a) => `- [${a.kind}] ${a.name} → ${a.path}`);
  const hasImage = attachments.some((a) => a.kind === 'image' || a.kind === 'shot');
  return [
    body,
    '',
    '<attachments>',
    ...lines,
    '</attachments>',
    `（以上为本地文件绝对路径；需要时用 Read 或 ViewImage 读取。${hasImage ? '图片附件请先查看后再回答。' : ''}）`,
  ].join('\n');
}

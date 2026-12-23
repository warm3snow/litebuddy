import type { Attachment } from './protocol';

export function buildUserPrompt(text: string, attachments: Attachment[] = []): string {
  if (!attachments.length) return text;
  const body = text.trim();
  const lines = attachments.map((a) => `- [${a.kind}] ${a.name} → ${a.path}`);
  const hasImage = attachments.some((a) => a.kind === 'image' || a.kind === 'shot');
  const hints = ['Local files above use absolute paths; read them with Read or ViewImage when needed.'];
  if (hasImage) hints.push('Inspect image attachments before answering.');
  hints.push('Write generated artifacts to ~/.litebuddy/outputs/.');
  return [body, '', '<attachments>', ...lines, '</attachments>', `(${hints.join(' ')})`].join('\n');
}

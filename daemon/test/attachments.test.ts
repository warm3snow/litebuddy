import { describe, expect, test } from 'bun:test';
import { buildUserPrompt } from '../src/attachments';

describe('buildUserPrompt', () => {
  test('returns text unchanged with no attachments', () => {
    expect(buildUserPrompt('  hello  ', [])).toBe('  hello  ');
    expect(buildUserPrompt('hello')).toBe('hello');
  });

  test('builds attachments section with paths and artifact guidance', () => {
    const out = buildUserPrompt('Summarize this PDF', [
      { kind: 'pdf', path: '/Users/x/.litebuddy/uploads/s1/Q4 Review.pdf', name: 'Q4 Review.pdf' },
    ]);
    expect(out).toContain('Summarize this PDF');
    expect(out).toContain('<attachments>');
    expect(out).toContain('- [pdf] Q4 Review.pdf → /Users/x/.litebuddy/uploads/s1/Q4 Review.pdf');
    expect(out).toContain('</attachments>');
    expect(out).toContain('Read or ViewImage');
    expect(out).toContain('~/.litebuddy/outputs/');
    expect(out).not.toContain('Inspect image attachments');
  });

  test('image/screenshot attachments add inspect guidance and preserve paths', () => {
    const out = buildUserPrompt('Look at these two images', [
      { kind: 'shot', path: '/Users/x/.litebuddy/uploads/s1/Screenshot 11.24.png', name: 'Screenshot 11.24.png' },
      { kind: 'image', path: '/tmp/a b.png', name: 'a b.png' },
    ]);
    expect(out).toContain('- [shot] Screenshot 11.24.png → /Users/x/.litebuddy/uploads/s1/Screenshot 11.24.png');
    expect(out).toContain('- [image] a b.png → /tmp/a b.png');
    expect(out).toContain('Inspect image attachments before answering');
    expect(out).toContain('Write generated artifacts to ~/.litebuddy/outputs/');
  });
});

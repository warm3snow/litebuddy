import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

// 生成 1024x1024 的 litebuddy 图标（暖橙底 + 深色四角星），不依赖第三方库
const S = 1024;
const px = Buffer.alloc(S * S * 4);

function inStar(x: number, y: number): boolean {
  const cx = S / 2;
  const cy = S / 2;
  const dx = Math.abs(x - cx) / (S * 0.3);
  const dy = Math.abs(y - cy) / (S * 0.3);
  // 四角星：|x|^0.5 + |y|^0.5 <= 1
  return Math.sqrt(dx) + Math.sqrt(dy) <= 1;
}

function roundedAlpha(x: number, y: number): number {
  const r = S * 0.22;
  const margin = S * 0.06;
  const left = margin, right = S - margin, top = margin, bottom = S - margin;
  const nearX = Math.max(left + r - x, 0, x - (right - r));
  const nearY = Math.max(top + r - y, 0, y - (bottom - r));
  const d = Math.hypot(nearX, nearY);
  if (d <= r) {
    return d > r - 2 ? Math.round(255 * (r - d) / 2) : 255;
  }
  return 0;
}

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    const accent = [255, 122, 69];
    const dark = [26, 15, 8];
    const star = inStar(x, y);
    const c = star ? dark : accent;
    px[i] = c[0];
    px[i + 1] = c[1];
    px[i + 2] = c[2];
    px[i + 3] = roundedAlpha(x, y);
  }
}

// 组 PNG
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const outDir = join(import.meta.dir, '..', 'app', 'src-tauri', 'icons');
mkdirSync(outDir, { recursive: true });
const out = join(outDir, 'source.png');
writeFileSync(out, png);
console.log('wrote', out, png.length, 'bytes');

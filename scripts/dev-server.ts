const root = new URL('../app/src/', import.meta.url).pathname;
const port = Number(process.env.PORT || 1420);

Bun.serve({
  hostname: '127.0.0.1',
  port,
  async fetch(req) {
    const url = new URL(req.url);
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const file = Bun.file(root + rel);
    if (await file.exists()) return new Response(file);
    return new Response('not found', { status: 404 });
  },
});

console.log(`dev server http://localhost:${port}`);

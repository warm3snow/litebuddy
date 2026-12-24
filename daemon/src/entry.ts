// Single compiled entrypoint for both the daemon and the stdio MCP server.
// MCP clients launch this binary with `--mcp` (see mcp-config.ts).
import { runMcpStdio } from './mcp-server';

if (process.argv.includes('--mcp')) {
  await runMcpStdio();
} else {
  await import('./main');
}

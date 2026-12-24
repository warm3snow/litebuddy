// Single compiled entrypoint for both the daemon and the stdio MCP server.
// MCP clients launch this binary with `--mcp` (see mcp-config.ts).
import { runMcpStdio } from './mcp-server';
import { runAcpBridge } from './acp/bridge';

if (process.argv.includes('--mcp')) {
  await runMcpStdio();
} else if (process.argv.includes('--acp-bridge')) {
  await runAcpBridge(process.argv.slice(2));
} else {
  await import('./main');
}

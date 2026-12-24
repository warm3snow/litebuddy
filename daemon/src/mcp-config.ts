import { join } from 'node:path';
import { paths, safeSessionId } from './paths';
import { writeJsonAtomic } from './store';

export interface McpConfigOptions {
  sessionId: string;
  provider: string;
  daemonUrl: string;
  token: string;
}

/** How to launch the stdio MCP server: run TS with current bun in dev; LITEBUDDY_MCP_BIN points to the daemon binary in releases */
export function mcpServerCommand(): { command: string; args: string[] } {
  const bin = process.env.LITEBUDDY_MCP_BIN;
  if (bin) return { command: bin, args: ['--mcp'] };
  const script = join(import.meta.dir, 'mcp-server.ts');
  return { command: process.execPath, args: [script] };
}

export function writeMcpConfig(opts: McpConfigOptions): string {
  const file = join(paths.hooksDir(), `mcp-${opts.provider}-${safeSessionId(opts.sessionId)}.json`);
  const { command, args } = mcpServerCommand();
  const doc = {
    mcpServers: {
      litebuddy: {
        command,
        args,
        env: {
          LITEBUDDY_DAEMON_URL: opts.daemonUrl,
          LITEBUDDY_TOKEN: opts.token,
          LITEBUDDY_PROVIDER: opts.provider,
          LITEBUDDY_SESSION_ID: opts.sessionId,
        },
      },
    },
  };
  writeJsonAtomic(file, doc);
  return file;
}

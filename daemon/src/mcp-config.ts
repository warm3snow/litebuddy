import { join } from 'node:path';
import { paths, safeSessionId } from './paths';
import { writeJsonAtomic } from './store';

export interface McpConfigOptions {
  sessionId: string;
  provider: string;
  daemonUrl: string;
  token: string;
}

/** 如何启动 litebuddy-mcp：开发期用当前 bun 跑 TS；打包后由 LITEBUDDY_MCP_BIN 指向编译产物 */
export function mcpServerCommand(): { command: string; args: string[] } {
  const bin = process.env.LITEBUDDY_MCP_BIN;
  if (bin) return { command: bin, args: [] };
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

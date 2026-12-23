export interface AuthorizeConfig {
  daemonUrl: string;
  token: string;
  provider: string;
  sessionId: string;
}

export interface AuthorizeResult {
  allow: boolean;
  reason?: string;
}

export function authorizeConfigFromEnv(): AuthorizeConfig {
  return {
    daemonUrl: process.env.LITEBUDDY_DAEMON_URL ?? '',
    token: process.env.LITEBUDDY_TOKEN ?? '',
    provider: process.env.LITEBUDDY_PROVIDER ?? 'unknown',
    sessionId: process.env.LITEBUDDY_SESSION_ID ?? '',
  };
}

/** 向 daemon /mcp/authorize 询问该工具调用是否允许（confirm 时会在 daemon 侧挂起等待用户确认） */
export async function authorizeTool(tool: string, input: Record<string, unknown>, cfg: AuthorizeConfig): Promise<AuthorizeResult> {
  if (!cfg.daemonUrl) return { allow: false, reason: 'daemon 地址未配置' };
  try {
    const res = await fetch(`${cfg.daemonUrl}/mcp/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lb-token': cfg.token },
      body: JSON.stringify({ provider: cfg.provider, sessionId: cfg.sessionId, tool, input }),
    });
    if (!res.ok) return { allow: false, reason: `authorize 请求失败（HTTP ${res.status}）` };
    const data = (await res.json()) as { allow?: boolean; reason?: string };
    return { allow: data.allow === true, reason: data.reason };
  } catch {
    return { allow: false, reason: '无法连接 litebuddy daemon' };
  }
}

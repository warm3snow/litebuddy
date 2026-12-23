import type { AuthorizeConfig } from './authorize';
import type { ToolDef } from './types';

/**
 * 长期记忆工具：只提交提议，由 daemon 通过 ApprovalQueue 挂起等待用户确认；
 * 用户同意后 daemon 才真正写 SOUL.md / MEMORY.md。
 */
export function buildMemoryTools(cfg: AuthorizeConfig): ToolDef[] {
  return [
    {
      name: 'memory_propose',
      description:
        '向用户提议修改长期记忆（SOUL.md / MEMORY.md）。只有用户在确认卡片中同意后才会写入。' +
        '用于：用户明确说「记住…」「以后都…」「忘掉…」「更新记忆…」；或发现值得跨会话保留的用户画像、偏好、决策、工作流。' +
        '修改前先说明价值并调用本工具，不要让用户在对话里重复确认两次。',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['add', 'update', 'forget', 'set_soul'],
            description: 'add=新增记忆；update=更新已有记忆；forget=忘记一条记忆；set_soul=仅当用户明确要求修改工作原则/角色时替换完整 SOUL.md',
          },
          category: {
            type: 'string',
            enum: ['profile', 'preference', 'decision', 'workflow'],
            description: '记忆类别：profile 用户画像 / preference 偏好 / decision 决策 / workflow 工作流',
          },
          text: {
            type: 'string',
            description: 'add/update 的新记忆内容（一句话、可执行、最多 280 字）；set_soul 时为完整 SOUL.md 内容；forget 时可作为要忘记的记忆文本',
          },
          id: {
            type: 'string',
            description: 'update/forget 时的记忆 id（来自系统提示中每条记忆后的 id）',
          },
          reason: {
            type: 'string',
            description: '为什么值得记住或修改（会展示给用户作为确认信息）',
          },
        },
        required: ['action'],
      },
      handler: async (args) => {
        if (!cfg.daemonUrl) throw new Error('daemon 地址未配置');
        const res = await fetch(`${cfg.daemonUrl}/memory/propose`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-lb-token': cfg.token },
          body: JSON.stringify({
            provider: cfg.provider,
            sessionId: cfg.sessionId,
            action: args.action,
            category: args.category,
            text: args.text,
            id: args.id,
            reason: args.reason,
          }),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new Error(`记忆提议失败（HTTP ${res.status}）${text ? '：' + text.slice(0, 200) : ''}`);
        }
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          reason?: string;
          entry?: { id?: string; text?: string };
          removed?: { id?: string; text?: string };
        };
        if (!data.ok) throw new Error(data.reason || '用户未同意修改长期记忆');
        return {
          ok: true,
          action: args.action,
          ...(data.entry ? { entry: data.entry } : {}),
          ...(data.removed ? { removed: data.removed } : {}),
        };
      },
    },
  ];
}

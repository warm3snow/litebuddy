import type { AuthorizeConfig } from './authorize';
import type { ToolDef } from './types';

async function postDaemon(cfg: AuthorizeConfig, path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!cfg.daemonUrl) throw new Error('daemon 地址未配置');
  const res = await fetch(`${cfg.daemonUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-lb-token': cfg.token },
    body: JSON.stringify({ provider: cfg.provider, sessionId: cfg.sessionId, ...body }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`请求失败（HTTP ${res.status}）${text ? '：' + text.slice(0, 200) : ''}`);
  }
  return (await res.json().catch(() => ({}))) as Record<string, unknown>;
}

/**
 * 长期记忆相关工具：
 * - decision_record：记录用户在对话中做出的决策（无需额外确认），每晚 03:00 Dream 沉淀为 MEMORY.md。
 * - memory_propose：用户明确要求立即修改/忘记已有记忆或修改工作原则时使用，需要确认卡片。
 */
export function buildMemoryTools(cfg: AuthorizeConfig): ToolDef[] {
  return [
    {
      name: 'decision_record',
      description:
        '记录用户在对话中做出的明确决策/选择/偏好，供每晚 03:00 的 Dream 沉淀为长期记忆。' +
        '仅在用户明确做出决定后调用（如选择了某个方案、确认格式/命名/流程、接受或拒绝某条规则）；' +
        '不要记录未决定的事项、你自己的猜测、普通闲聊或一次性操作细节。' +
        '同一主题请使用相同的 topic，Dream 会用最新决定更新旧记忆。',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: '稳定的短主题标识，如 report-format、package-manager、commit-style（同一主题保持相同）' },
          category: {
            type: 'string',
            enum: ['profile', 'preference', 'decision', 'workflow'],
            description: 'profile 用户画像 / preference 偏好 / decision 决策 / workflow 工作流',
          },
          decision: { type: 'string', description: '一句第三人称、可执行的事实，例如「周报用分段文字，不用表格」' },
          context: { type: 'string', description: '可选：决策背景、原因或备选方案' },
        },
        required: ['topic', 'category', 'decision'],
      },
      handler: async (args) => {
        const data = await postDaemon(cfg, '/decision/record', {
          topic: args.topic,
          category: args.category,
          decision: args.decision,
          context: args.context,
        });
        if (!data.ok) throw new Error(typeof data.reason === 'string' ? data.reason : '记录决策失败');
        return { ok: true, recorded: true, record: data.record };
      },
    },
    {
      name: 'memory_propose',
      description:
        '仅用于用户明确要求立即维护已有长期记忆时：update=更新一条已有记忆，forget=忘记一条记忆，set_soul=修改工作原则（仅当用户明确要求）。' +
        '会弹确认卡片，用户同意后才会写入。新增记忆不要用本工具（add 已禁用），应通过 decision_record 记录决策并由每晚 03:00 的 Dream 沉淀。',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['update', 'forget', 'set_soul'],
            description: 'update=更新已有记忆；forget=忘记一条记忆；set_soul=替换完整 SOUL.md（仅当用户明确要求修改工作原则/角色时）',
          },
          category: {
            type: 'string',
            enum: ['profile', 'preference', 'decision', 'workflow'],
            description: '记忆类别：profile 用户画像 / preference 偏好 / decision 决策 / workflow 工作流',
          },
          text: {
            type: 'string',
            description: 'update 的新记忆内容；set_soul 时为完整 SOUL.md 内容；forget 时可作为要忘记的记忆文本',
          },
          id: {
            type: 'string',
            description: 'update/forget 时的记忆 id（来自系统提示中每条记忆后的 id）',
          },
          reason: {
            type: 'string',
            description: '为什么值得修改（会展示给用户作为确认信息）',
          },
        },
        required: ['action'],
      },
      handler: async (args) => {
        const data = await postDaemon(cfg, '/memory/propose', {
          action: args.action,
          category: args.category,
          text: args.text,
          id: args.id,
          reason: args.reason,
        });
        if (!data.ok) throw new Error(typeof data.reason === 'string' ? data.reason : '用户未同意修改长期记忆');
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

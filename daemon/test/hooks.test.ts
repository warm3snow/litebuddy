import { describe, expect, test } from 'bun:test';
import { startHookServer, normalizeHookPayload } from '../src/hooks';
import { PolicyGuard } from '../src/policy';
import { ApprovalQueue } from '../src/approvals';
import { Notifier } from '../src/notify';
import { codebuddyProvider } from '../src/providers/codebuddy';
import type { AuditEntry, ServerMsg } from '../src/protocol';

function setup(opts: { timeoutMs?: number } = {}) {
  const audit: AuditEntry[] = [];
  const msgs: ServerMsg[] = [];
  const notes: ServerMsg[] = [];
  const notifier = new Notifier((m) => notes.push(m));
  const approvals = new ApprovalQueue({ timeoutMs: opts.timeoutMs ?? 5000, notifier, broadcast: (m) => msgs.push(m) });
  const events: unknown[] = [];
  const srv = startHookServer({
    token: 'tok',
    guard: new PolicyGuard(),
    approvals,
    audit: (e) => audit.push(e),
    getProvider: (id) => (id === 'codebuddy' ? codebuddyProvider : undefined),
    broadcast: (m) => msgs.push(m),
    onToolEvent: (e) => events.push(e),
  });
  return { srv, audit, msgs, notes, approvals, events };
}

const post = (url: string, body: unknown, token = 'tok') =>
  fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-lb-token': token },
    body: JSON.stringify(body),
  });

async function waitFor(cond: () => boolean, ms = 1000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('waitFor timeout');
    await Bun.sleep(10);
  }
}

describe('hook endpoint', () => {
  test('PreToolUse hook immediately allows normal Write', async () => {
    const { srv, audit } = setup();
    try {
      const res = await post(`${srv.url}/hook/codebuddy`, {
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: { file_path: '/tmp/lb-test-x.txt' },
        session_id: 's1',
      });
      const body = (await res.json()) as { hookSpecificOutput?: { permissionDecision?: string } };
      expect(body.hookSpecificOutput?.permissionDecision).toBe('allow');
      expect(audit[0]).toMatchObject({ decision: 'allow', source: 'auto', tool: 'Write' });
    } finally {
      srv.stop();
    }
  });

  test('PreToolUse hook immediately denies sudo with a reason', async () => {
    const { srv, audit } = setup();
    try {
      const res = await post(`${srv.url}/hook/codebuddy`, {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'sudo ls' },
        session_id: 's1',
      });
      const body = (await res.json()) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
      expect(body.hookSpecificOutput?.permissionDecision).toBe('deny');
      expect(body.hookSpecificOutput?.permissionDecisionReason).toContain('sudo');
      expect(audit[0]).toMatchObject({ decision: 'deny', source: 'hard-rule' });
    } finally {
      srv.stop();
    }
  });

  test('PreToolUse hook suspends high-risk rm until approval.respond(allow)', async () => {
    const { srv, approvals, msgs, notes, audit } = setup();
    try {
      const fetchPromise = post(`${srv.url}/hook/codebuddy`, {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf ~/Downloads/old.dmg' },
        session_id: 's1',
      });
      await waitFor(() => approvals.pending().length === 1);
      expect(msgs.some((m) => m.type === 'approval.request')).toBe(true);
      expect(notes.some((n) => n.type === 'notify' && n.kind === 'approval')).toBe(true);
      const req = approvals.pending()[0];
      approvals.respond(req.id, 'allow');
      const res = await fetchPromise;
      const body = (await res.json()) as { hookSpecificOutput?: { permissionDecision?: string } };
      expect(body.hookSpecificOutput?.permissionDecision).toBe('allow');
      expect(audit.find((a) => a.decision === 'allow' && a.source === 'high-risk-user')).toBeTruthy();
    } finally {
      srv.stop();
    }
  });

  test('PreToolUse hook denies after respond(deny)', async () => {
    const { srv, approvals } = setup();
    try {
      const fetchPromise = post(`${srv.url}/hook/codebuddy`, {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf ~/Downloads/old.dmg' },
        session_id: 's1',
      });
      await waitFor(() => approvals.pending().length === 1);
      approvals.respond(approvals.pending()[0].id, 'deny');
      const res = await fetchPromise;
      const body = (await res.json()) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
      expect(body.hookSpecificOutput?.permissionDecision).toBe('deny');
      expect(body.hookSpecificOutput?.permissionDecisionReason).toContain('denied');
    } finally {
      srv.stop();
    }
  });

  test('X-LB-Session header overrides the provider-native session id on approvals', async () => {
    const { srv, approvals, msgs } = setup();
    try {
      const fetchPromise = fetch(`${srv.url}/hook/codebuddy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-lb-token': 'tok', 'x-lb-session': 'lb-session-1' },
        body: JSON.stringify({
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command: 'rm -rf ~/Downloads/old.dmg' },
          session_id: 'native-cli-session',
        }),
      });
      await waitFor(() => approvals.pending().length === 1);
      expect(approvals.pending()[0].sessionId).toBe('lb-session-1');
      const req = msgs.find((m) => m.type === 'approval.request');
      expect(req && req.type === 'approval.request' ? req.sessionId : '').toBe('lb-session-1');
      approvals.respond(approvals.pending()[0].id, 'deny');
      await fetchPromise;
    } finally {
      srv.stop();
    }
  });

  test('/mcp/authorize covers allow / deny / confirm', async () => {
    const { srv, approvals } = setup();
    try {
      const ok = (await (
        await post(`${srv.url}/mcp/authorize`, { provider: 'codebuddy', sessionId: 's1', tool: 'computer_click', input: { x: 1, y: 2, app: 'Notes' } })
      ).json()) as { allow: boolean };
      expect(ok.allow).toBe(true);

      const denied = (await (
        await post(`${srv.url}/mcp/authorize`, { provider: 'codebuddy', sessionId: 's1', tool: 'Bash', input: { command: 'sudo ls' } })
      ).json()) as { allow: boolean; reason?: string };
      expect(denied.allow).toBe(false);
      expect(denied.reason).toContain('sudo');

      const pendingFetch = post(`${srv.url}/mcp/authorize`, {
        provider: 'codebuddy',
        sessionId: 's1',
        tool: 'Bash',
        input: { command: 'rm -rf ~/Downloads/old.dmg' },
      });
      await waitFor(() => approvals.pending().length === 1);
      approvals.respond(approvals.pending()[0].id, 'deny');
      const confirmDeny = (await (await pendingFetch).json()) as { allow: boolean; reason?: string };
      expect(confirmDeny.allow).toBe(false);
      expect(confirmDeny.reason).toContain('denied');
    } finally {
      srv.stop();
    }
  });

  test('returns 401 without token; forwards PostToolUse events; broadcasts /live/frame', async () => {
    const { srv, events, msgs } = setup();
    try {
      const unauth = await fetch(`${srv.url}/hook/codebuddy`, { method: 'POST', body: '{}' });
      expect(unauth.status).toBe(401);

      const postRes = await post(`${srv.url}/hook/codebuddy`, {
        hook_event_name: 'PostToolUse',
        tool_name: 'Read',
        tool_input: { file_path: '/tmp/x' },
        session_id: 's1',
        tool_response: 'ok',
      });
      expect(await postRes.json()).toEqual({});
      expect(events).toHaveLength(1);

      const live = await post(`${srv.url}/live/frame`, { kind: 'browser', dataUrl: 'data:image/png;base64,AAA', caption: 'https://example.com' });
      expect(live.status).toBe(200);
      expect(msgs.some((m) => m.type === 'live.frame')).toBe(true);
    } finally {
      srv.stop();
    }
  });

  test('/browser/call forwards authenticated calls and returns tool errors', async () => {
    const seen: Array<{ name: string; args: Record<string, unknown> }> = [];
    const notifier = new Notifier(() => {});
    const approvals = new ApprovalQueue({ timeoutMs: 1000, notifier, broadcast: () => {} });
    const srv = startHookServer({
      token: 'tok',
      guard: new PolicyGuard(),
      approvals,
      audit: () => {},
      browserTool: async (name, args) => {
        seen.push({ name, args });
        if (name === 'browser_snapshot') return 'URL: https://example.com';
        throw new Error('Element e9 not found');
      },
    });
    try {
      const ok = await post(`${srv.url}/browser/call`, { name: 'browser_snapshot', args: {} });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ ok: true, result: 'URL: https://example.com' });

      const bad = await post(`${srv.url}/browser/call`, { name: 'browser_click', args: { ref: 'e9' } });
      expect(bad.status).toBe(400);
      expect(await bad.json()).toEqual({ ok: false, reason: 'Element e9 not found' });
      expect(seen).toEqual([
        { name: 'browser_snapshot', args: {} },
        { name: 'browser_click', args: { ref: 'e9' } },
      ]);

      const unauth = await fetch(`${srv.url}/browser/call`, { method: 'POST', body: '{}' });
      expect(unauth.status).toBe(401);
    } finally {
      srv.stop();
    }
  });

  test('normalizeHookPayload supports multiple field naming styles', () => {
    expect(
      normalizeHookPayload({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, session_id: 's' })
    ).toMatchObject({ event: 'PreToolUse', tool: 'Bash', input: { command: 'ls' }, sessionId: 's' });
    expect(normalizeHookPayload({ event: 'BeforeTool', toolName: 'run_shell_command', toolInput: { command: 'ls' } })).toMatchObject({
      event: 'BeforeTool',
      tool: 'run_shell_command',
      input: { command: 'ls' },
    });
  });
});

describe('hook endpoint hardening', () => {
  test('rejects query-string tokens, unknown providers and oversized bodies', async () => {
    const { srv } = setup();
    try {
      const queryToken = await fetch(`${srv.url}/hook/codebuddy?token=tok`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(queryToken.status).toBe(401);

      const unknown = await post(`${srv.url}/hook/not-a-provider`, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {} });
      expect(unknown.status).toBe(404);

      const huge = await post(`${srv.url}/hook/codebuddy`, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { pad: 'x'.repeat(1_200_000) } });
      expect(huge.status).toBe(413);
    } finally {
      srv.stop();
    }
  });
});

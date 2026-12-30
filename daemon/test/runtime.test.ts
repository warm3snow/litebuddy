import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseClientMsg } from '../src/protocol';
import { runtimeInfoFor } from '../src/providers/runtime-info';
import { compareVersions, isGeminiLoggedIn } from '../src/providers/runtime';

describe('runtime version comparison', () => {
  test('compares dotted versions numerically', () => {
    expect(compareVersions('2.38.0', '2.37.0')).toBe(1);
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
    expect(compareVersions('0.27.3', '0.27.3')).toBe(0);
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1);
    expect(compareVersions('v2.0.0', '2.0.0')).toBe(0);
    expect(compareVersions('codex-cli 0.177.4', '0.177.4')).toBe(0);
  });
});

describe('runtime metadata', () => {
  test('built-in runtimes expose package and official login command', () => {
    const claude = runtimeInfoFor('claude', 'Claude Code');
    expect(claude.npmPackage).toBe('@anthropic-ai/claude-code');
    expect(claude.loginCommand).toBe('claude auth login');
    expect(claude.loginRequired).not.toBe(false);
    const gemini = runtimeInfoFor('gemini', 'Gemini CLI');
    expect(gemini.brewFormula).toBe('gemini-cli');
    expect(runtimeInfoFor('pi', 'Pi').loginRequired).toBe(false);
    expect(runtimeInfoFor('pi', 'Pi').loginCommand).toBeUndefined();
  });

  test('ACP runtimes reuse spec login dirs and mark config-only runtimes as no sign-in', () => {
    const opencode = runtimeInfoFor('opencode', 'OpenCode');
    expect(opencode.loginRequired).toBe(false);
    expect(opencode.loginDirs).toContain('.local/share/opencode');
    const copilot = runtimeInfoFor('copilot', 'GitHub Copilot CLI');
    expect(copilot.npmPackage).toBe('@github/copilot');
    expect(copilot.loginCommand).toBe('copilot');
    expect(copilot.loginRequired).not.toBe(false);
  });
});

describe('gemini login state', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function homeWith(files: Record<string, string>): string {
    const home = mkdtempSync(join(tmpdir(), 'lb-gemini-'));
    dirs.push(home);
    mkdirSync(join(home, '.gemini'), { recursive: true });
    for (const [name, content] of Object.entries(files)) writeFileSync(join(home, '.gemini', name), content);
    return home;
  }

  test('does not treat failed-login old accounts as signed in', () => {
    const home = homeWith({ 'google_accounts.json': JSON.stringify({ active: null, old: ['someone@example.com'] }) });
    expect(isGeminiLoggedIn(home, {})).toBe(false);
  });

  test('accepts an active account or refresh token', () => {
    expect(isGeminiLoggedIn(homeWith({ 'google_accounts.json': JSON.stringify({ active: 'a@example.com' }) }), {})).toBe(true);
    expect(isGeminiLoggedIn(homeWith({ 'oauth_creds.json': JSON.stringify({ refresh_token: 'rt' }) }), {})).toBe(true);
  });

  test('requires a non-expired access token when no refresh token exists', () => {
    expect(
      isGeminiLoggedIn(
        homeWith({ 'oauth_creds.json': JSON.stringify({ access_token: 'at', expiry_date: Date.now() + 600_000 }) }),
        {}
      )
    ).toBe(true);
    expect(
      isGeminiLoggedIn(
        homeWith({ 'oauth_creds.json': JSON.stringify({ access_token: 'at', expiry_date: Date.now() - 600_000 }) }),
        {}
      )
    ).toBe(false);
    expect(isGeminiLoggedIn(homeWith({}), { GEMINI_API_KEY: 'key' })).toBe(true);
  });
});

describe('provider runtime protocol messages', () => {
  test('accepts install and refresh-login requests', () => {
    expect(parseClientMsg(JSON.stringify({ type: 'providers.install', id: 'cline' }))).toMatchObject({
      type: 'providers.install',
      id: 'cline',
    });
    expect(parseClientMsg(JSON.stringify({ type: 'providers.refresh_login', id: 'claude' }))).toMatchObject({
      type: 'providers.refresh_login',
      id: 'claude',
    });
    expect(parseClientMsg(JSON.stringify({ type: 'providers.install', id: '' }))).toBeNull();
  });
});

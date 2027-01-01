# Supported agents

litebuddy does not ship a vendor agent SDK. It drives the local agent CLI you already installed and signed in to, and exposes every agent through the same chat panel, session history, policy guard, and approval cards.

> This guide is currently English-only; the project README is available in [English](../README.md) and [简体中文](../README.zh-CN.md). For the security model see [security.md](security.md), and for the wire contract see [protocol.md](protocol.md).

There are two integration paths:

- **Native streaming providers** — built-in JSON/stream parsers with hooks, MCP config, and resume support.
- **ACP agents** — one generic [Agent Client Protocol](https://agentclientprotocol.com/) bridge. The agent runs in its own ACP stdio mode, litebuddy speaks JSON-RPC to it, and tool permission requests are routed back through litebuddy's policy and confirmation UI.

**25 agents are preconfigured.** litebuddy auto-detects installed CLIs, lists only ready agents in the top-bar picker, and lets you switch agent or model without starting a new chat. Open **More agents** from the bottom of the picker to check versions, download or update a runtime, and open its official sign-in in Terminal. When you switch agents mid-conversation, the existing session is kept and its history is replayed to the new agent.

![Agent picker](../site/screenshots/agents.png)

## Built-in streaming providers

| Agent | Executable | Highlights |
| --- | --- | --- |
| [CodeBuddy](https://www.codebuddy.ai/cli) | `codebuddy` or `cbc` | Native stream-json, hooks, MCP tools, resume |
| [Claude Code](https://docs.anthropic.com/claude/docs/claude-code) | `claude` | Native stream-json, partial messages, hooks, resume |
| [Codex](https://github.com/openai/codex) | `codex` | `codex exec --json`, MCP overrides, resume |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | `gemini` | `stream-json`, managed settings, hooks, resume |
| [Pi](https://pi.dev) | `pi` | Native RPC (`--mode rpc`), live steer, generated extension for MCP tools and policy approvals, resume |

## ACP agents

Added by reference to [Orca's supported agents](https://github.com/stablyai/orca#supported-agents). Each agent starts in ACP mode and gets litebuddy's MCP tools (`computer_*`, `browser_*`, files, memory) through `session/new`.

| Agent | Executable | ACP command |
| --- | --- | --- |
| [OpenCode](https://opencode.ai/docs/cli/) | `opencode` | `opencode acp` |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli) | `copilot` | `copilot --acp` |
| [Cursor CLI](https://cursor.com/cli) | `cursor-agent` | `cursor-agent --disable-auto-update acp` |
| [Grok](https://x.ai/cli) | `grok` | `grok agent stdio` |
| [Kimi Code](https://www.kimi.com/code/docs/en/kimi-code-cli/getting-started.html) | `kimi` | `kimi acp` |
| [Qwen Code](https://github.com/QwenLM/qwen-code) | `qwen` | `qwen --acp` |
| [Droid (Factory)](https://docs.factory.ai/cli/getting-started/quickstart) | `droid` | `droid exec --output-format acp` |
| [Goose](https://goose-docs.ai/docs/quickstart/) | `goose` | `goose acp` |
| [Cline](https://docs.cline.bot/cline-cli/overview) | `cline` | `cline --acp` |
| [Kilo Code](https://kilo.ai/docs/cli) | `kilo` | `kilo acp` |
| [Auggie](https://docs.augmentcode.com/cli/overview) | `auggie` | `auggie --acp` |
| [Hermes Agent](https://hermes-agent.nousresearch.com/docs/) | `hermes` | `hermes acp` |
| [Antigravity](https://antigravity.google/docs/getting-started?tab=cli) | `agy` | `agy acp` |
| [Kiro CLI](https://kiro.dev/docs/cli/) | `kiro-cli` or `kiro` | `kiro-cli acp --agent-engine v3 --auth-method cli` |
| [Devin](https://devin.ai/cli) | `devin` | `devin acp --process-model in-process` |
| [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/) | `dsh` | `dsh --profile acp` |
| [Qoder CLI](https://docs.qoder.com/cli/overview) | `qoderclicn` / `qodercli` / `qoder` | `qoder --acp` |
| [OMP](https://omp.sh) | `omp` | `omp acp` |
| [Muse Code](https://dev.meta.ai/docs/muse-code) | `muse` | `muse acp` |
| [MiMo Code](https://mimo.xiaomi.com/coder) | `mimo` | `mimo acp` |

> Install and sign in to an agent using its own official instructions, then confirm `<executable> --version` works in your terminal. litebuddy does not store agent credentials and does not bypass each CLI's login flow.

## Using agents

1. Open the top-bar agent chip and pick a ready agent.
2. Pick a model if the agent exposes one; **Default** lets the CLI use its own configured model.
3. Send a message. The selected agent and model are used for that turn.
4. Switch agent at any time. The conversation stays in the same session; litebuddy replays the prior messages to the new agent and continues with its model.
5. Use **More agents** in the agent picker if the CLI is missing, outdated, or signed out: it offers one-click install/update when an npm or Homebrew package is known, and opens each runtime's own official sign-in command in Terminal (for example `claude auth login`, `codex login`, or `opencode auth login`). Click **Recheck** after signing in. litebuddy never stores credentials or provides a unified login.

## How ACP permissions work

ACP agents do not run with a blanket bypass flag. Instead:

1. The agent sends `session/request_permission` with a tool call (`kind: execute | edit | delete | read | fetch | ...`).
2. litebuddy's bridge maps it to the same policy kinds as every other provider and calls the local `/mcp/authorize` endpoint.
3. Routine actions are auto-allowed, hard rules (`sudo`, `rm -rf /`, writes to `~/.ssh`, ...) are silently denied, and high-risk actions show the in-chat confirmation card.
4. Every decision is written to `~/.litebuddy/audit.jsonl`.

This means a newly added ACP agent inherits the same safety behavior as CodeBuddy, Claude Code, Codex, and Gemini without writing provider-specific hooks.

## Adding another ACP agent

Add one entry to [`daemon/src/providers/acp-specs.ts`](../daemon/src/providers/acp-specs.ts):

```ts
{
  id: 'my-agent',
  displayName: 'My Agent',
  commands: ['my-agent'],        // executable names or absolute paths, first match wins
  args: ['acp'],                 // arguments that put the CLI in ACP stdio mode
  env: { MY_AGENT_DISABLE_AUTO_UPDATE: '1' },
  loginDirs: ['.my-agent'],      // optional hint for the ready indicator
}
```

The provider is registered automatically and appears in the picker once detected. Add a launch-command assertion in [`daemon/test/acp.test.ts`](../daemon/test/acp.test.ts) so future changes keep the CLI flags correct.

If the CLI does not speak ACP, it can still be added as a native provider under `daemon/src/providers/` when it exposes a JSON event stream and a resume/session mechanism.

## Troubleshooting

- **Agent shows Not installed** — make sure its executable is on `PATH` or in a common directory (`/usr/local/bin`, `/opt/homebrew/bin`, `~/.local/bin`, `~/.bun/bin`, nvm/fnm/mise/asdf shims, ...). litebuddy reads the login shell `PATH` at startup, so entries added in `.zshrc`/`.bashrc` are picked up; restart the app after changing them. Open **More agents** in the agent picker to download it automatically when a package is known.
- **Run fails with a login/authentication error** — open **More agents**, click **Sign in** to run the official login command in Terminal, then click **Recheck**. ACP does not complete interactive login for you.
- **Selected model is ignored** — ACP agents decide whether they support `session/set_model`; when unsupported, use the agent's default model or set it in the CLI.
- **A long tool call has no confirmation card** — only tools the agent sends through `session/request_permission` reach litebuddy's policy. Agents that auto-approve everything internally bypass that prompt.

## Other agents and Orca

For a broader roster and a full coding IDE with worktrees, terminals, and PR review, see [Orca](https://github.com/stablyai/orca) and its [supported agents list](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/agents/supported.mdx). litebuddy stays a small local panel and reuses the same local CLI logins — adding an ACP spec is usually all it takes to bring another agent in.

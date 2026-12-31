# Protocol

This document summarises the wire contract between the Tauri frontend (`app/src/js/`) and the Bun daemon (`daemon/src/`). The authoritative schema is `daemon/src/protocol.ts`; update this file when you change it.

## Versioning

- `VERSION` in `daemon/src/protocol.ts` is the product version (matches `package.json`).
- `PROTOCOL_VERSION` (currently `1`) is bumped only for incompatible changes to the WebSocket message shapes.
- `hello.ok` carries `version` and `protocolVersion`. The frontend checks `protocolVersion`; on mismatch it stops reconnecting and shows an error asking you to update the app. A missing `protocolVersion` is treated as compatible with older daemons.

## WebSocket

Endpoint: `ws://127.0.0.1:<port>/ws?token=<token>`.

1. The frontend opens the socket and sends `{"type":"hello","token":"..."}`.
2. The daemon verifies the token in constant time. On failure it closes with code `4001`.
3. On success it replies with `hello.ok` and begins sending state.
4. Either side may send `{"type":"ping"}` / `{"type":"pong"}`. The frontend pings every 20 s and reconnects if no pong arrives within 45 s.

All messages are JSON objects with a `type` discriminator. Invalid client messages are rejected with an `error` message (`code: "bad_message"`).

### Client → daemon

| Type | Fields | Purpose |
| --- | --- | --- |
| `hello` | `token` | Authenticate the socket |
| `ping` | — | Heartbeat |
| `chat.send` | `sessionId?`, `provider?`, `model?`, `text`, `attachments?`, `mode?` (`steer` / `queue`) | Send a message or steer/queue while running |
| `run.cancel` | `sessionId` | Cancel the active run |
| `approval.respond` | `id`, `action` (`allow` / `deny`) | Answer a confirmation card |
| `session.list` | — | Request `sessions.state` |
| `session.create` | `provider?` | Create an empty session |
| `session.resume` | `id` | Load a session's messages and artifacts |
| `session.continue` | `sessionId` | Continue an interrupted run |
| `session.rewind` | `sessionId`, `beforeUserIndex`, `messageId?` | Rewind to before a user message (by stable `messageId` when available, otherwise by index) |
| `session.clear` | `sessionId` | Clear conversation context |
| `session.queue.remove` | `sessionId`, `id` | Remove a queued follow-up |
| `session.delete` | `id` | Delete one session |
| `session.delete_all` | — | Delete all sessions |
| `login.input` | `action`, `x?`, `y?`, `button?`, `dx?`, `dy?`, `text?`, `key?` | Drive the embedded login window |
| `login.open_window` | — | Open the login window |
| `memory.get` | — | Request `memory.state` |
| `memory.update` | `id`, `category?`, `text?` | Update a memory entry |
| `memory.delete` | `id` | Forget a memory entry |
| `memory.soul.set` | `text` | Replace `SOUL.md` |
| `artifact.delete` | `sessionId`, `path` | Delete one generated file (confined to `~/.litebuddy`) |
| `providers.list` | — | Request `providers.state` |
| `providers.install` | `id` | Install or update an agent CLI |
| `providers.refresh_login` | `id` | Re-check login status |
| `update.check` | — | Check GitHub Releases and install an update |
| `config.get` | — | Request `config.state` |
| `config.set` | `patch` | Update appearance, default provider, trace flag, hotkeys or per-provider model/args |

### Daemon → client

| Type | Key fields | Purpose |
| --- | --- | --- |
| `hello.ok` | `version`, `protocolVersion?`, `providers` | Handshake response |
| `pong` | — | Heartbeat reply |
| `error` | `code`, `message` | Protocol / run / action error |
| `session.state` | `sessionId`, `provider`, `title`, `running`, `runState` | Session summary changed |
| `sessions.state` | `sessions: SessionSummary[]` | Full session list, sorted by latest activity |
| `session.messages` | `sessionId`, `messages`, `artifacts?` | Session history (with message `id`, optional traces) and session artifacts |
| `user.message` | `sessionId`, `id`, `content` | Persisted user message id, used to tag optimistic UI bubbles for rewind |
| `session.queue` | `sessionId`, `items`, `max` | Queue snapshot |
| `queue.delivered` | `sessionId`, `id`, `mode`, `text`, `attachments?`, `live?` | Queued/steer message delivered |
| `run.start` | `sessionId`, `provider` | Run started |
| `run.end` | `sessionId`, `ok`, `durationMs`, `steps`, `error?` | Run finished |
| `step.start` / `step.update` / `step.end` | `sessionId`, `id`, `code`, `title`, `meta`, `status`, `detail?` | Tool/step trace events |
| `thinking.start` / `thinking.delta` / `thinking.end` | `sessionId`, `text?` | Thinking trace |
| `text.delta` | `sessionId`, `text` | Streaming answer text |
| `text.done` | `sessionId`, `html` | Final sanitized HTML answer |
| `approval.request` | `id`, `sessionId`, `provider`, `kind?`, `tool`, `title`, `target`, `detail?`, `createdAt` | Confirmation card request |
| `approval.resolved` | `id`, `action` (`allow` / `deny` / `timeout` / `cancelled`) | Confirmation resolved |
| `notify` | `kind`, `sessionId?`, `approvalId?`, `title`, `body`, `artifactCount?` | System/panel notification |
| `live.frame` | `kind`, `dataUrl`, `caption`, `interactive?` | Live browser/screen preview frame |
| `providers.state` | `providers: ProviderDetect[]` | Agent detection results |
| `providers.action` | `action`, `id`, `ok`, `error?` | Result of install / refresh-login |
| `artifacts` | `sessionId`, `items` | Artifacts updated for a session |
| `artifact.deleted` | `sessionId`, `path` | Artifact removed |
| `memory.state` | `soul`, `entries`, `lastDream?`, `pendingDecisions?` | Memory snapshot |
| `update.state` | `status`, `currentVersion`, `latestVersion?`, `progress?`, `error?` | Updater state machine |
| `config.state` | `config` | Current config |

## Hook HTTP server

Local HTTP server started by the daemon and used by provider hooks, MCP tools and the browser/computer bridge.

- Base URL is printed by the daemon as `LITEBUDDY_HOOK=<url>`.
- All routes are `POST`, require the `x-lb-token` header, and accept JSON bodies (1 MB limit; `/live/frame` allows 8 MB).
- Failures: `401 unauthorized`, `404 unknown_provider` / `not_found`, `405 method_not_allowed`, `413 payload_too_large`, `400 bad_request`.

| Route | Body | Behaviour |
| --- | --- | --- |
| `/hook/:providerId` | Provider hook payload (normalized fields: `hook_event_name`/`event`, `tool_name`/`tool`, `tool_input`/`input`, `session_id`, `cwd`, `tool_response`) | Runs the policy guard for pre-tool/permission events and returns the provider's allow/deny decision; other events are forwarded to the session trace |
| `/mcp/authorize` | `provider`, `sessionId?`, `tool`, `input` | Policy decision for an MCP tool call; returns `{ allow, reason? }` |
| `/memory/propose` | `provider`, `sessionId?`, `action` (`update` / `forget` / `set_soul`), `id?`, `text?`, `category?`, `reason?` | Asks for user confirmation, then updates memory |
| `/decision/record` | `provider`, `sessionId?`, `topic`, `category`, `decision`, `context?` | Records a conversation decision for nightly Dream |
| `/live/frame` | `kind` (`screen` / `browser`), `dataUrl`, `caption` | Broadcasts a live preview frame to the panel |
| `/browser/call` | `name`, `args` | Executes a browser tool and returns `{ ok, result }` |

## Adding a message

1. Add the schema/type in `daemon/src/protocol.ts`.
2. Handle it in `daemon/src/main.ts` (or `server.ts` for transport-level messages).
3. Send or consume it in the matching `app/src/js/` module.
4. Bump `PROTOCOL_VERSION` only for breaking changes; add a test under `daemon/test/`.
5. Update this table.

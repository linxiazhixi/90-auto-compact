# Magpie 90-auto-compact

Signal native Codex compaction after 90 combined tool-call and text-answer rounds per API site in each context window for Xingchi, OmniAI, APIKey Casa, or ChatflowsAI. Xingchi's origin is `https://api.xingchiapi.com` with no `/v1` suffix. Compaction requests are excluded from the count. After compaction, the new context window starts a fresh cycle.

The plugin matches these API origins: `https://api.xingchiapi.com`, `https://sub.omniai.cc`, `https://apikey.casa`, and `https://ai.chatflowsai.com`. The default is enabled, with a 90-round limit. At the threshold it reports `usage.total_tokens = 10000000` to signal native Codex compaction; that value does not represent a 10-million-token prompt or request body. Codex performs native compaction at its next turn boundary, subject to its own settings and provider behavior.

## API matching

The middleware reads `ctx.provider.origin` during Magpie's `onProvider` stage and compares scheme, hostname, and port. Same-session counts are stored separately for each matching API site. Requests are skipped when a provider plugin does not expose an `origin`.

## Install and configure

Install the GitHub repository in Magpie's plugin page, or run in PowerShell:

```powershell
magpie plugin add github:linxiazhixi/90-auto-compact
```

The GitHub repository and Magpie plugin are both named `90-auto-compact`. After installing and verifying it, disable the old `magpie-xingchi-90-autocompact` plugin to prevent duplicate signals. Legacy saved Xingchi URLs ending in `/v1` remain compatible.

```json
{
  "enabled": true,
  "apiUrls": ["https://api.xingchiapi.com", "https://sub.omniai.cc", "https://apikey.casa", "https://ai.chatflowsai.com"],
  "agents": ["codex"],
  "protocols": ["responses"],
  "roundLimit": 90,
  "contextWindowTokens": 10000000,
  "panelPort": 3499
}
```

To set options with the Magpie CLI:

```powershell
magpie plugin options github:linxiazhixi/90-auto-compact '{"enabled":true,"apiUrls":["https://api.xingchiapi.com","https://sub.omniai.cc","https://apikey.casa","https://ai.chatflowsai.com"],"agents":["codex"],"protocols":["responses"],"roundLimit":90,"contextWindowTokens":10000000,"panelPort":3499}'
```

At round 90, the plugin sets the completed response's reported `usage.total_tokens` to `10000000` as the signal; the default `contextWindowTokens` is also `10000000`. These are separate fields: `usage.total_tokens` is the client-visible signal, while nonzero `contextWindowTokens` enables it. The actual request, response content, `input_tokens`, and `output_tokens` remain unchanged. `contextWindowTokens: 0` disables the signal for compatibility. Codex runs native compaction at the next turn boundary.

Disable the older `magpie-save-xingchi-100` plugin if it is also enabled, to avoid duplicate compaction signals.

## Counting and validation

The native request hook loads separate counters for the current thread/window; response middleware chooses the final actual site. Each tool call in a successful response contributes one round; a nonblank text answer contributes one additional round. Three tool calls plus one answer is four rounds, whether emitted together or across successive responses. A plain answer is one round. Multiple text messages in the same response count as one answer; explicit commentary is not a final answer.

Failed/cancelled API requests, blank output, failed/cancelled/incomplete/error call items, duplicate call IDs in the same output, and duplicate completion delivery do not advance the count. The observable event is a successfully returned API tool-call item. Client-side tool execution can return arbitrary content without a standard success flag; this does not guarantee detection of every client tool execution failure.

For example: site A reaches 50, the first plain answer from B is B's round 1, B reaches 30, and one plain answer after returning to A gives A's round 51. Switching API keys or model names at the same site preserves the site's count. A new Codex context window after compaction resets the counters for that window.

Version 0.4.0 starts a new verified counting ledger. Older history-derived panel values cannot establish which site produced each reply and are not imported into the ledger. They are replaced when the next matched request completes. Requests before this version cannot be reconstructed reliably from conversation history alone. Missing stable thread/window metadata disables counting instead of guessing from the full history.

## Session progress panel

The API session panel shows each local Codex session's site, title, ID, latest combined round count, limit, signal state and response time. Four site filters show the corresponding session counts; if one conversation uses multiple sites, each site has a separate row. The view refreshes every two seconds and supports search.

Only successful matched local requests observed after installation are recorded. The panel associates them with the read-only Codex catalog (`$CODEX_HOME/state_*.sqlite`), rollout files under `sessions` and `archived_sessions`, and Magpie's session trash manifests. Catalog deletion or moving a session to Magpie's trash removes its row at the next synchronization. Archiving preserves it. Read errors retain existing rows with a warning. Unknown session identities remain pending until a local session can be matched. Remote/WSL session stores require an instance in the corresponding environment.

The **Clean deleted sessions** button beside Refresh removes deleted and unmatched local panel records, including stale pending records. Active and archived sessions remain. Scan or save failures preserve records. Each row's **Delete** button removes only that site's panel metadata, leaving the Codex conversation and compaction calculation intact. A later successful response to that site restores the row using the persistent independent counter for that site.

After early compaction, the next completed Xingchi response updates the displayed round count for the new window. “Signal sent” reports the plugin's signal, not confirmed client compaction.

The guard sums tool calls and text answers separately for each site. If round 90 is a tool call, the plugin waits for the call sequence to finish and signals on the final response, even if that is round 91 or later. It differs from user-message count and does not establish a universal Xingchi limit.

Run local checks with:

```powershell
npm test
npm run test:panel
npm run pack:check
```

Local tests verify every site's 89/90 boundary, tool-call deferral, independent site/session progress, filtering, failure/cancellation exclusion, durable deduplication and window reset behavior. The isolated Magpie test also confirms the middleware still loads when its optional panel port is occupied. See [verification](docs/VERIFICATION.md).

## Options

| Option | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Enabled on installation; set to `false` to disable. |
| `apiUrls` | Four listed API origins | Upstream API origins to match; paths are ignored. |
| `agents` | `["codex"]` | Only Codex is matched by default. |
| `protocols` | `["responses"]` | Only Responses is matched by default. |
| `roundLimit` | `90` | Response round threshold for each post-compaction window. |
| `contextWindowTokens` | `10000000` | Must be nonzero to enable the signal; `0` disables it. The reported signal is independently fixed at 10,000,000. |
| `compactionRatio` | legacy | Accepted for compatibility; no longer changes the fixed 10,000,000-token signal. |
| `compactionPrompt` | Codex default prompt | Identifies native compaction requests so they are excluded from counting. |
| `panelPort` | `3499` | Loopback dashboard service port. |

The native hook reads per-site counters and passes a private marker to the middleware. The marker is removed before the upstream request. The middleware inspects the actual provider and completed response; it does not count history items. The dashboard persists only session ID, title, rollout path, counts, signal state and timestamps in `<Magpie data>/xingchi-api-95/progress.json`, capped at 512 entries. The counter ledger is stored separately at `<Magpie data>/90-auto-compact/channel-counts.sqlite`, with thread/window/site IDs, counts and completion tokens. SQLite transactions keep duplicate and concurrent notifications from corrupting counts across host instances. Panel deletion does not remove the counter ledger. Message bodies and API keys are not persisted. The local catalog and rollout paths are read to match titles and deletions. Its token-protected service listens only on loopback.

At 90 rounds the middleware reports `usage.total_tokens = 10000000`, records the original total under `usage.x_magpie_context_guard.actual_total_tokens`, and preserves the input/output fields. This is a usage signal only; it does not add context tokens to the request. If that response contains tool calls, the middleware waits until the final response before sending the signal. Matched replies also carry `usage.x_magpie_xingchi_progress` for the completion observer.

## GitHub distribution

The GitHub repository and Magpie plugin are both named `90-auto-compact`. See the [publishing guide](docs/PUBLISHING.zh-CN.md) for installation and update commands.

Adapted from [Moonofweisheng/magpie-save-xingchi-100](https://github.com/Moonofweisheng/magpie-save-xingchi-100) under MIT. Middleware follows the [Magpie plugin documentation](https://usemagpie.ai/docs/zh/plugins), using synchronous response middleware, request-local `ctx.state`, and asynchronous native hooks for durable counters.

The older `magpie-xingchi-90-autocompact` installation remains separate after the repository rename. Install and verify `90-auto-compact`, then disable the old plugin to prevent duplicate signals.

v0.4.1 preserves the v0.4.0 ledger and uses weighted tool/text increments for new responses. Prior multi-tool responses cannot be retrospectively recovered from the old aggregate count.

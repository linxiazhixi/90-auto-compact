# Verification

Run from the repository root:

```sh
npm run check
npm run test:panel
npm run pack:check
python scripts/verify-magpie.py --binary <magpie-executable> --bun <bun-executable>
```

## Local checks

Node tests cover the four exact API origins, configuration, private marker removal, native request identity, 89/90 boundaries, tool-call deferral, real-provider fallback, error/blank output exclusion, dashboard token recovery, site filters and row actions.

Bun tests exercise the native request and response hooks together with the actual synchronous middleware and persistent SQLite counter. They verify A=50 → B=1…30 → A=51, all four sites, failed/cancelled attempts, blank output, duplicate delivery, independent windows/threads, restart recovery and concurrent commits from separate host instances. Panel tests cover catalog/trash synchronization, panel-only deletion, cleanup and occupied-port recovery.

## Isolated Magpie integration

The script packs and installs the plugin into a temporary isolated Magpie data directory, connects four localhost mock APIs, and invokes actual native hooks and gateway middleware. It checks:

- Real A=50 → B=1…30 → A=51 switching within one Codex thread/window.
- A failed/cancelled upstream request and a blank reply do not advance OmniAI.
- JSON and streaming response metadata; no signal at 89 and `usage.total_tokens = 10000000` at 90.
- Tool-call response at 90 defers the signal until the final successful response at 91.
- Native compaction exclusion and fresh-window reset; unrelated API origins skipped.
- No private request marker reaches the upstream API.
- Four independent dashboard rows, token authentication, unrelated-origin rejection, per-row deletion and reappearance at the next correct count, orphan cleanup and trash deletion.

Generated evidence stays under the ignored `evidence/` directory. The test uses only local mock upstreams and does not call the four real API services.

## Scope and migration

Each returned tool-call item contributes one round, and a text answer contributes another one: three tools followed by an answer is four rounds. The same combined output also contributes four. Explicit commentary does not add a final-answer round. Failed/cancelled API replies and explicit failed/cancelled/error call items do not count; duplicate delivery is deduplicated. This counts API-visible tool calls, not guaranteed client-side execution success.

Counters are stored separately from panel metadata in `<Magpie data>/90-auto-compact/channel-counts.sqlite`. A stable Codex thread and context-window ID are required. Existing v0.3 history-derived panel values cannot be separated reliably by provider and are not imported into this new ledger. Counting begins with requests observed by v0.4; the next successful response replaces the old panel value. No conversation bodies or API keys are stored.

Magpie delivers completion callbacks asynchronously on a best-effort basis. The native hook briefly waits for a preceding same-window callback before preparing a sequential request. SQLite commits preserve correct durable counts and duplicate handling across host instances; abrupt shutdown before a completion callback can lose that uncommitted observation. At the boundary the middleware sends a usage signal, not a direct `/compact` command or a confirmed compaction result. Codex decides when to compact according to its own settings.

Weighted tests cover all four sites, tool-only and combined output, JSON and streaming, duplicate call IDs, failed call items, three tools plus one answer, and 89 + 3 tools followed by a final answer. v0.4.1 preserves existing aggregate counts without retrospective reconstruction.

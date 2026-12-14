# Changelog

## 0.4.1

- Add each successful API tool-call item and one text answer separately: three calls plus one answer = four rounds.
- Keep per-site/window isolation, response deduplication, weighted atomic commits and final-response compaction deferral.
- Exclude explicit failed/cancelled tool items and commentary; document the client-side execution visibility limit.
- Preserve the existing ledger, applying weighted increments to new responses only.

## 0.4.0

- Replace full-history inference with persistent successful-request counters isolated by API site, Codex thread and context window. A=50 → B=1…30 → A=51.
- Exclude failures, cancellation, blank replies and duplicate completion notifications; count each successful tool/model request once.
- Add native-hook-to-middleware private markers, removed before upstream transmission; keep the 90-round / 10,000,000-token signal and tool-chain deferral.
- Persist counters separately from deletable panel rows with transactional SQLite concurrency and restart recovery. Legacy history-derived values do not seed the new ledger.
- Update the panel wording and add native-hook and isolated gateway regression coverage.

## 0.3.2

- Rename the GitHub repository to `90-auto-compact` and align public installation instructions.
- Replace personal local paths in current documentation with the GitHub install source.
- Set the visible context-window configuration default and examples to 10,000,000.
- Keep older release notes as historical records of their former defaults.

## 0.3.1

- Raise the client-visible compaction signal to 10,000,000 tokens for all four sites at the 90-round boundary.
- Keep saved capacity/ratio options compatible without letting them reduce the signal; preserve explicit disable behavior.
- Preserve actual input/output usage and totals already above the signal.

## 0.3.0

- Rename the package and plugin to `90-auto-compact`.
- Apply the 90-round guard to Xingchi, OmniAI, APIKey Casa and ChatflowsAI, with tool-call deferral on every site.
- Use `https://api.xingchiapi.com` without `/v1` in the defaults.
- Show all four API sites in the dashboard with site filters, counts and separate progress for each site/session pair.
- Keep legacy Xingchi progress data and panel cleanup/removal behavior compatible.

## 0.2.5

- Add cleanup beside Refresh for deleted and unmatched local session records.
- Add per-session panel-only deletion; a later successful Xingchi response restores the row with its current history count.
- Preserve records on session scan or save failure and keep the Codex conversation untouched.
- Add regression coverage for cleanup, removal, reappearance and dashboard controls.

## 0.2.4

- Automatically retry the dashboard port after overlapping plugin hosts release it.
- Renew the dashboard token after a host reload without losing search or scroll position.
- Add regression tests for port recovery, expired credentials and unrelated-origin rejection.

## 0.2.3

- Rename the package and Magpie plugin to `magpie-xingchi-90-autocompact`.


## 0.2.2

- Trigger the compaction signal at 90 assistant/tool history rounds.
- Defer the signal while a response contains tool calls so Codex can finish the active tool sequence first.
- Keep the middleware and completion observer loaded when the optional dashboard port is occupied.
- Add regression coverage for the round boundary and dashboard startup failure.

## 0.2.1

- Recognize desktop WebView2 `wails.localhost` origins when opening the local dashboard.
- Add entry-script regression tests for desktop, loopback, configured ports and remote service proxies.
- Replace the circular remote-window message with a specific missing-proxy explanation.

## 0.2.0

- Add a Xingchi session progress page and a Settings → Plugins panel.
- Display each matched local Codex session's latest completed history rounds, limit, signal status and response time.
- Synchronize removal using Codex's read-only session catalog, rollout files and Magpie session trash.
- Preserve archived sessions and retain existing rows with a warning when the catalog cannot be read.
- Persist only local display metadata, independent of the stateless compaction calculation.
- Add session-deletion regression tests, real Magpie completion-hook validation and sandboxed UI checks.

## 0.1.1

- Enable Xingchi protection by default with a 1,000,000-token context preset and a 950,001-token compaction signal.
- Use the same defaults when no Options object is supplied, while respecting an explicit disable or context override.
- Verify default enablement and capacity through the installed package in isolated Magpie.

## 0.1.0

- Add API-origin matching for `https://api.xingchiapi.com/v1` instead of model-name matching.
- Trigger Codex Responses native compaction at a configurable round count (95 by default).
- Derive the guard count from the current request's history so separate sessions never share counters.
- Normalize API origins with plain JavaScript compatible with Magpie's middleware runtime.
- Verify streaming and JSON signals against isolated Magpie 0.1.5655 and local upstreams.
- Keep the plugin disabled by default and scope it to Codex Responses.

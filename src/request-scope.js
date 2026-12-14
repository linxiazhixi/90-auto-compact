export const ROUND_MARKER = "__magpie_90_auto_compact";

function object(value) {
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function identity(value) {
  return typeof value === "string" && value.trim().length <= 1024 ? value.trim() : "";
}

export function requestScope(body, ctx = {}) {
  const client = object(body?.client_metadata);
  const compat = object(body?.metadata);
  const turn = object(client["x-codex-turn-metadata"] || compat["x-codex-turn-metadata"]);
  const kind = turn.request_kind || client.request_kind || compat.request_kind;
  if (kind && kind !== "turn") return null;
  const id = identity(turn.thread_id) || identity(client.thread_id) || identity(compat.thread_id) ||
    identity(body?.prompt_cache_key) || identity(ctx.session);
  const windowId = identity(client["x-codex-window-id"]) || identity(turn.window_id) ||
    identity(client.window_id) || identity(compat["x-codex-window-id"]) ||
    identity(compat.window_id) || identity(turn.context_window_id);
  if (!id || !windowId) return null;
  return { id, windowId };
}

export function hasModelOutput(response) {
  // Some compatible servers omit output. Such replies still count when they
  // explicitly complete, while an explicit empty/blank output does not.
  if (!Array.isArray(response?.output)) return true;
  return response.output.some(item => {
    if (typeof item?.type === "string" && item.type.endsWith("_call")) return true;
    if (item?.role !== "assistant") return false;
    if (typeof item.content === "string") return Boolean(item.content.trim());
    return Array.isArray(item.content) && item.content.some(part =>
      typeof part?.text === "string" && Boolean(part.text.trim()));
  });
}

export function responseRounds(response) {
  if (response?.status !== "completed" || response.error) return 0;
  if (!Array.isArray(response.output)) return 1;
  const calls = response.output.filter(item =>
    typeof item?.type === "string" && item.type.endsWith("_call"));
  const seen = new Set();
  let count = 0;
  for (const call of calls) {
    if (call.error || ["failed", "cancelled", "canceled", "incomplete"].includes(call.status)) continue;
    const id = call.call_id || call.id;
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    count++;
  }
  const answer = response.output.some(item => {
    if (item?.role !== "assistant" || item.phase === "commentary" ||
        item.error || ["failed", "cancelled", "canceled", "incomplete"].includes(item.status)) return false;
    if (typeof item.content === "string") return Boolean(item.content.trim());
    return Array.isArray(item.content) && item.content.some(part =>
      typeof part?.text === "string" && Boolean(part.text.trim()));
  });
  // Tool calls and the final text answer are additive: three calls plus one
  // answer contributes four. Explicit commentary is not a final answer.
  return count + (answer ? 1 : 0);
}

export function hasPendingToolCalls(response) {
  return Array.isArray(response?.output) && response.output.some(item =>
    typeof item?.type === "string" &&
    (item.type === "computer_call" || item.type.endsWith("_call")));
}

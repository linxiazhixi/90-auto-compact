import { apiSite, compacting, compactionSignalTokens, matchesApi, optionsOf } from "./policy.js";
import { ROUND_MARKER, responseRounds, hasPendingToolCalls } from "./request-scope.js";

export const events = ["response.completed"];

export function onRequest(body, ctx) {
  ctx.state ||= {};
  ctx.state.contextGuard = undefined;
  ctx.state.roundMarker = undefined;
  ctx.state.compacting = compacting(body, ctx, ctx.options);
  const marker = body?.[ROUND_MARKER];
  if (marker?.version === 2 && typeof marker.id === "string" && typeof marker.windowId === "string" &&
      typeof marker.token === "string" && marker.counts && typeof marker.counts === "object") {
    ctx.state.roundMarker = marker;
  }
  if (body && Object.prototype.hasOwnProperty.call(body, ROUND_MARKER)) {
    const clean = { ...body };
    delete clean[ROUND_MARKER];
    return clean;
  }
}

// onProvider is called for every fallback and exposes the actual upstream.
export function onProvider(body, ctx) {
  ctx.state.contextGuard = undefined;
  const options = optionsOf(ctx.options);
  if (ctx.state.compacting || !matchesApi(body, ctx, options) || compacting(body, ctx, options)) return;
  const marker = ctx.state.roundMarker;
  if (!marker) return;
  const siteId = apiSite(ctx.provider?.origin, options.apiUrls).id;
  const previous = marker.counts[siteId];
  if (!Number.isSafeInteger(previous) || previous < 0) return;
  ctx.state.contextGuard = {
    siteId, id: marker.id, windowId: marker.windowId, token: marker.token,
    requests: previous + 1, limit: options.roundLimit,
  };
}

function annotate(response, ctx) {
  const guard = ctx.state.contextGuard;
  const increment = responseRounds(response);
  if (!guard || increment < 1) return;
  const rounds = guard.requests - 1 + increment;
  const usage = response.usage || {};
  const signalTokens = compactionSignalTokens(ctx.options);
  const signalSent = Boolean(signalTokens && rounds >= guard.limit && !hasPendingToolCalls(response));
  const progress = {
    version: 2, siteId: guard.siteId, id: guard.id, windowId: guard.windowId, token: guard.token,
    rounds, increment, limit: guard.limit, signalSent,
  };
  const actualTotal = usage.total_tokens;
  const next = { ...response, usage: { ...usage, x_magpie_xingchi_progress: progress } };
  if (signalSent && typeof actualTotal === "number") {
    next.usage.total_tokens = Math.max(actualTotal, signalTokens);
    next.usage.x_magpie_context_guard = {
      reason: "configured_api_round_limit", requests: rounds,
      actual_total_tokens: actualTotal, compaction_signal_tokens: signalTokens,
    };
  }
  return next;
}

export function onEvent(event, ctx) {
  if (event.type !== "response.completed") return;
  const response = annotate(event.response, ctx);
  if (response) return { ...event, response };
}

export function onResponse(response, ctx) {
  if (ctx.status >= 200 && ctx.status < 300) return annotate(response, ctx);
}

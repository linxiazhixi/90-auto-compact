export const API_SITES = Object.freeze([
  Object.freeze({ id: "xingchi", label: "星驰", url: "https://api.xingchiapi.com" }),
  Object.freeze({ id: "omniai", label: "OmniAI", url: "https://sub.omniai.cc" }),
  Object.freeze({ id: "apikey-casa", label: "APIKey Casa", url: "https://apikey.casa" }),
  Object.freeze({ id: "chatflowsai", label: "ChatflowsAI", url: "https://ai.chatflowsai.com" }),
]);

export const COMPACTION_SIGNAL_TOKENS = 10_000_000;

export const DEFAULTS = Object.freeze({
  enabled: true,
  apiUrls: Object.freeze(API_SITES.map((site) => site.url)),
  agents: ["codex"],
  protocols: ["responses"],
  roundLimit: 90,
  contextWindowTokens: COMPACTION_SIGNAL_TOKENS,
  compactionRatio: 0.95,
  compactionPrompt: "You are performing a CONTEXT CHECKPOINT COMPACTION."
});

function strings(value, fallback) {
  if (!Array.isArray(value)) return fallback;
  return value.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim());
}

export function optionsOf(options = {}) {
  if (!options || typeof options !== "object" || Array.isArray(options)) options = {};
  const roundLimit = Number.isSafeInteger(options.roundLimit) && options.roundLimit > 0 && options.roundLimit <= 100000
    ? options.roundLimit
    : DEFAULTS.roundLimit;
  const apiUrls = strings(options.apiUrls, DEFAULTS.apiUrls);
  const contextWindowTokens = Number.isSafeInteger(options.contextWindowTokens) && options.contextWindowTokens > 0
    ? options.contextWindowTokens
    : options.contextWindowTokens === undefined ? DEFAULTS.contextWindowTokens : 0;
  const ratio = typeof options.compactionRatio === "number" && options.compactionRatio > 0 && options.compactionRatio < 1
    ? options.compactionRatio
    : DEFAULTS.compactionRatio;
  return {
    enabled: options.enabled === undefined ? DEFAULTS.enabled : options.enabled === true,
    apiUrls,
    agents: strings(options.agents, DEFAULTS.agents),
    protocols: strings(options.protocols, DEFAULTS.protocols),
    roundLimit,
    contextWindowTokens,
    compactionRatio: ratio,
    compactionPrompt: typeof options.compactionPrompt === "string" && options.compactionPrompt
      ? options.compactionPrompt
      : DEFAULTS.compactionPrompt
  };
}

export function apiOrigin(url) {
  if (typeof url !== "string" || !url.trim()) return "";
  // Magpie's middleware exposes plain JavaScript without a URL constructor.
  const match = /^(https?):\/\/(\[[0-9a-f:]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::([0-9]+))?(?:[/?#]|$)/i.exec(url.trim());
  if (!match) return "";
  const scheme = match[1].toLowerCase();
  const host = match[2].toLowerCase();
  const port = match[3] ? Number(match[3]) : (scheme === "https" ? 443 : 80);
  if (port < 1 || port > 65535) return "";
  const suffix = port === (scheme === "https" ? 443 : 80) ? "" : `:${port}`;
  return `${scheme}://${host}${suffix}`;
}

export function apiSite(url, apiUrls = DEFAULTS.apiUrls) {
  const origin = apiOrigin(url);
  if (!origin) return null;
  const index = apiUrls.findIndex((candidate) => apiOrigin(candidate) === origin);
  if (index < 0) return null;
  return API_SITES.find(site => apiOrigin(site.url) === origin) || API_SITES[index] || null;
}

export function matchesApi(body, ctx, rawOptions) {
  const options = optionsOf(rawOptions);
  if (!options.enabled || !options.contextWindowTokens) return false;
  if (!options.agents.includes(ctx.agent) || !options.protocols.includes(ctx.protocol)) return false;
  if (!body || typeof body !== "object") return false;
  return Boolean(apiSite(ctx.provider?.origin, options.apiUrls));
}

function textParts(content) {
  if (typeof content === "string") return [{ text: content }];
  return Array.isArray(content) ? content.filter((part) => part && typeof part.text === "string") : [];
}

export function compacting(body, ctx, rawOptions) {
  const options = optionsOf(rawOptions);
  if ((ctx.path || "").includes("/compact")) return true;
  const metadata = body.client_metadata || {};
  let turn = metadata["x-codex-turn-metadata"];
  if (typeof turn === "string") {
    try { turn = JSON.parse(turn); } catch { turn = null; }
  }
  if (turn?.request_kind === "compaction") return true;
  const items = Array.isArray(body.input) ? body.input : [];
  if (items.some((item) => item?.type === "compaction_trigger")) return true;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]?.role !== "user") continue;
    return textParts(items[i].content).some((part) => part.text.trimStart().startsWith(options.compactionPrompt));
  }
  return false;
}

export function compactionSignalTokens(rawOptions) {
  const options = optionsOf(rawOptions);
  if (!options.contextWindowTokens) return 0;
  // Keep legacy capacity and ratio settings readable, but do not let old
  // saved values lower the client-visible compaction signal.
  return COMPACTION_SIGNAL_TOKENS;
}

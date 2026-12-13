import { dashboardHost } from "./dashboard-host.js";
import { progressFromReply } from "./progress-store.js";
import { compacting, optionsOf } from "./policy.js";
import { ROUND_MARKER, requestScope } from "./request-scope.js";

export function createProgressHooks(getHost = dashboardHost) {
  const pending = new Map();
  let lastObservedAt = 0;

  return {
    async onRequest(body, ctx) {
      ctx.state ||= {};
      lastObservedAt = Math.max(Date.now(), lastObservedAt + 1);
      ctx.state.observedAt = lastObservedAt;
      const options = optionsOf(ctx.options);
      if (!options.enabled || !options.agents.includes(ctx.agent) || !options.protocols.includes(ctx.protocol) ||
          !body || compacting(body, ctx, options)) return;
      const scope = requestScope(body, ctx);
      if (!scope) return;
      const scopeKey = JSON.stringify([scope.id, scope.windowId]);
      // A completion notification is scheduled asynchronously after client EOF.
      // Briefly allow the prior callback to commit before preparing the next
      // request, while still allowing concurrent/cancelled requests to proceed.
      const previous = pending.get(scopeKey);
      if (previous) {
        let timer;
        await Promise.race([previous.done, new Promise(resolve => { timer = setTimeout(resolve, 150); })]);
        clearTimeout(timer);
      }
      if (ctx.signal?.aborted) return;
      const marker = await getHost().counter.prepare(scope);
      let finish;
      const done = new Promise(resolve => { finish = resolve; });
      pending.set(scopeKey, { done, finish, token: marker.token });
      ctx.state.roundScope = scopeKey;
      ctx.state.roundToken = marker.token;
      return { ...body, [ROUND_MARKER]: marker };
    },
    async onResponse(reply, ctx) {
      try {
        const progress = progressFromReply(reply, ctx);
        if (!progress || progress.version !== 2) return;
        // Request-private native hook state, rather than reply text, proves
        // that this completion belongs to this prepared request.
        if (progress.token !== ctx.state?.roundToken) return;
        const host = getHost();
        const committed = await host.counter.complete(progress);
        if (committed.duplicate) return;
        await host.store.record({ ...committed, observedAt: ctx.state.observedAt });
      } catch (error) {
        const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,60}$/.test(error.code)
          ? error.code : "COUNTER_WRITE_FAILED";
        console.warn(`[90-auto-compact] Completion could not be saved (${code}).`);
        throw error;
      } finally {
        const entry = pending.get(ctx.state?.roundScope);
        if (entry && entry.token === ctx.state?.roundToken) {
          pending.delete(ctx.state.roundScope);
          entry.finish();
        }
      }
    },
  };
}

const hooks = createProgressHooks();
export const onRequest = hooks.onRequest;
export const onResponse = hooks.onResponse;

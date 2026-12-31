/**
 * The request-count trigger.
 *
 * Token pressure is not the only way a session dies, and a turn count is not the
 * unit either. The 星驰 (xingchi) channel behind the aggregate gateway caps a
 * session by *model requests*: it answers `session_turn_limit_exceeded` once that
 * channel has served 100 of them, and the only way past it is a compaction or a
 * new session.
 *
 * The numbers come from a real stuck session (session-e6e09e51, 影视): every wall
 * landed at the same place, once per ~101 requests, while the *turn* counter was
 * still in single digits —
 *
 *     requests at the wall:  122  225  327  429  535  638  739
 *     turns at the wall:       4   13   21   26   36   41   43
 *
 * A single turn can run fifty steps, so counting turns says "2" while the channel
 * has already refused a hundred requests. This module counts `assistant/message`
 * events instead — one per completed model request, which is what the channel
 * bills — and resets on a successful `compaction/end` or on a channel switch.
 *
 * Both resets are observed, not assumed: in that same session each wall was
 * followed by a compaction and then ~100 more served requests, and a switch from
 * `glm-5.4/国际` to `glm-5.4/国内` cleared the wall in a different session.
 */

import { autoModelAllowed } from "./auto-models.js";

/** Bounds the Config schema and the settings form both use. */
export const CALL_LIMITS = { min: 10, max: 500 };

/**
 * How long a fire that did not reset the count is left alone.
 *
 * A failed summarizer run must not be retried on the next request: that would
 * spend one model call per step for a compaction that keeps failing. A successful
 * run clears this on the next check, because the count drops below the trigger.
 */
const RETRY_AFTER_MS = 10 * 60_000;

/**
 * Fold the number of assistant replies present in the model-visible surface,
 * together with the channel the last request was routed to.
 *
 * The upstream turn quota (星驰 100 model turns) counts the assistant replies
 * carried in the request input: a compaction lowers the count only by the
 * messages it shadows, while the verbatim retained tail keeps counting, and a
 * model/channel switch does not reset it. The plugin must use the same basis
 * so the panel number and the trigger line match what the upstream enforces.
 *
 * @param session - the live session; `snapshotEvents()` is the durable log.
 * @returns `{ calls, channel, ok }`; `ok: false` means the log could not be read
 *   at all, which the caller must treat as "unknown", not as "zero requests".
 */
export function foldCalls(session) {
  try {
    const surface = [];
    const assistantSeqs = new Set();
    let channel = "";
    let provider = "";
    let model = "";
    const events = session.snapshotEvents?.() ?? [];
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index];
      if (event?.type === "request/header") {
        const config = event.data?.header?.config;
        if (config?.provider && config.model) {
          channel = `${config.provider}/${config.model}`;
          provider = config.provider;
          model = config.model;
        }
        continue;
      }
      const seq = Number.isInteger(event?.seq) ? event.seq : index;
      const op = event?.surfaceOp;
      if (op !== undefined && op !== "append" && typeof op === "object" && op.op === "replace") {
        const start = surface.indexOf(op.startSeq);
        const end = surface.indexOf(op.endSeq);
        if (start !== -1 && end !== -1 && end >= start) surface.splice(start, end - start + 1, seq);
        else surface.push(seq);
        continue;
      }
      if (
        event?.type === "system/message"
        || event?.type === "developer/message"
        || event?.type === "user/message"
        || event?.type === "assistant/message"
        || event?.type === "tool/result"
      ) {
        surface.push(seq);
        if (event.type === "assistant/message") assistantSeqs.add(seq);
      }
    }
    let calls = 0;
    for (const seq of surface) if (assistantSeqs.has(seq)) calls += 1;
    return { calls, channel, provider, model, ok: true };
  } catch {
    return { calls: 0, channel: "", provider: "", model: "", ok: false };
  }
}

/**
 * Build the trigger.
 *
 * @param settings   - live settings accessor (`get()` returns the merged config).
 * @param controller - the compaction controller; `request()` is the same queue the
 *                     composer button and `/compact` use, so an injection coalesces
 *                     with a running turn instead of fighting it.
 * @param now        - clock, injectable for tests.
 */
export function createRequestTrigger({ settings, controller, now = () => Date.now() }) {
  /** session → { seq, calls, channel, ok }: skipped while the log is unchanged. */
  const memo = new WeakMap();
  /** sessionId → earliest time the next injection may run. */
  const retryAt = new Map();
  /** sessionId → last observed `job.cancelSeq`, so aborts release the cooldown. */
  const cancelSeen = new Map();
  /** sessionId → { calls, at }: what the last injection saw, for the panel. */
  const last = new Map();
  /** sessionId → the most recent verdict, so the panel can say why nothing fired. */
  const verdicts = new Map();

  const callsOf = (session) => {
    if (!session) return { calls: 0, channel: "", provider: "", model: "", ok: false };
    const seq = session.seq;
    const cached = memo.get(session);
    if (cached && seq !== undefined && cached.seq === seq) return cached;
    const folded = { seq, ...foldCalls(session) };
    memo.set(session, folded);
    return folded;
  };

  /** What the panel and `/compact-manager status` show, without firing anything. */
  const inspect = (session) => {
    const { calls, channel, provider, model, ok } = callsOf(session);
    const config = settings.get();
    const limit = config.callLimit;
    const allowed = autoModelAllowed(config, provider && model ? { provider, model } : undefined);
    return {
      calls,
      channel,
      ok,
      limit,
      remaining: Math.max(0, limit - calls),
      reached: ok && calls >= limit,
      allowed,
      provider,
      model
    };
  };

  /** The session's current model: routed selection first, last served header second. */
  const modelOf = (agent, info) => {
    try {
      const target = controller.current?.(agent);
      if (target?.provider && target.model) return { provider: target.provider, model: target.model };
    } catch {
      // Fall through to the last served request's channel below.
    }
    return info.provider && info.model ? { provider: info.provider, model: info.model } : undefined;
  };

  /**
   * Inject the compaction if this channel has served its request limit.
   *
   * Called on every idle transition. Returns a verdict rather than throwing so the
   * caller can log one line and the panel can show why nothing happened.
   */
  const maybe = (agent) => {
    const verdict = decide(agent);
    const id = agent?.session?.id;
    if (id) verdicts.set(String(id), { ...verdict, at: now() });
    return verdict;
  };

  const decide = (agent) => {
    const session = agent?.session;
    const id = session?.id;
    if (!id) return { fired: false, reason: "no-session", calls: 0, limit: 0 };

    const config = settings.get();
    if (!config.turnTrigger) return { fired: false, reason: "off", ...inspect(session) };

    const info = inspect(session);
    if (!info.ok) return { fired: false, reason: "unreadable", ...info };
    // Model filter gates automatic runs only. A filtered-out session keeps counting
    // its requests (so the panel still shows real usage) and never injects here.
    if (!autoModelAllowed(config, modelOf(agent, info))) {
      return { fired: false, reason: "model-filter", ...info, allowed: false };
    }

    // A compaction already queued or running, or one that failed, must not be
    // restarted from the next idle event.
    const job = controller.job?.(agent);
    // `pendingOfficial` is the official-summarizer leg queued by 1.0.9; a job
    // waiting on it is as busy as one waiting on the model or the fold.
    if (job?.pending || job?.pendingMechanical || job?.pendingOfficial || job?.pendingHybrid || job?.abort) {
      return { fired: false, reason: "busy", ...info };
    }
    // An aborted run never resets the channel's request count. Without this, a
    // cancelled compaction would leave the session sitting above `callLimit`
    // behind a 10-minute backoff it cannot clear on its own.
    const cancelSeq = job?.cancelSeq ?? 0;
    if (cancelSeen.get(id) !== cancelSeq) {
      cancelSeen.set(id, cancelSeq);
      retryAt.delete(id);
    }
    // `blocked` is only ever cleared by `request()` itself, so returning here
    // forever would deadlock the trigger after a single failed compaction — the
    // count stays above the line and nothing ever tries again. Back off instead:
    // one retry per RETRY_AFTER_MS, and `request()` clears the flag on the way in.
    if (job?.blocked && (retryAt.get(id) ?? 0) > now()) {
      return { fired: false, reason: "blocked", ...info };
    }

    // Below the line is the normal case, and it is also how a *successful*
    // compaction is observed: the fold reset the count, so the backoff it left
    // behind is cleared here instead of on a timer.
    if (!info.reached) {
      retryAt.delete(id);
      return { fired: false, reason: "below", ...info };
    }
    if ((retryAt.get(id) ?? 0) > now()) return { fired: false, reason: "backoff", ...info };

    try {
      // The trigger is an *automatic* compaction, so it follows the same engine
      // choice the automatic path would: `chooseFor` resolves the configured
      // engine (fold for ledger/auto-without-model, model otherwise). 1.0.9's
      // `request("configured")` forces the model path on its own, so the engine
      // has to be passed explicitly or `engine: ledger` would spend tokens here.
      // `"auto"` as the origin keeps this run out of the pane's 手动压缩 count.
      // Either way the run is queued, so it lands at the step boundary and never
      // mid-step.
      controller.request(id, "configured", controller.chooseFor?.(settings.get()), "request-auto", "auto");
    } catch (error) {
      retryAt.set(id, now() + RETRY_AFTER_MS);
      return { fired: false, reason: "error", error, ...info };
    }

    last.set(id, { calls: info.calls, at: now(), channel: info.channel });
    // Hold off until the count is seen to reset. A successful compaction clears
    // this on the next check; a failed one keeps it, which is the point.
    retryAt.set(id, now() + RETRY_AFTER_MS);
    return { fired: true, ...info };
  };

  return {
    maybe,
    inspect,
    callsOf,
    foldCalls,
    last: (id) => last.get(String(id ?? "")),
    verdict: (id) => verdicts.get(String(id ?? "")),
    /** Test seam: forget every per-session decision. */
    reset() {
      retryAt.clear();
      cancelSeen.clear();
      last.clear();
    }
  };
}

/**
 * dsh-compact-manager — Host half.
 *
 * One plugin, two compaction strategies, one settings page and one status
 * surface:
 *
 * - The model path: a dedicated compaction model that compacts on demand,
 *   rescues after the official engine fails a configurable number of times, and
 *   can replace the automatic path outright.
 * - The mechanical path: local shaping of oversized `tool_result` blocks before
 *   they are ever sent, plus a fold that rewrites old history into a card with no
 *   model call.
 *
 * Both wrap the same official engine. `Controller` owns all three engine entry
 * points and chooses a strategy per call, so there is exactly one wrapper here
 * and the two strategies cannot shadow each other.
 *
 * @module dsh-compact-manager
 */

import { SessionId } from "@deepseek-ai/dsh-session";
import z from "@deepseek-ai/schemastery";
import { Config, DEFAULTS, ENGINES, NS, PACKAGE, SERVICE, VERSION, settingsSchema } from "./config.js";
import { Controller } from "./controller.js";
import { CompactionRouteRegistry } from "./routes.js";
import { getService, hasEventAccessor } from "./ledger/ctx.js";
import { shapeCurrentTurnIngress } from "./ledger/ingress.js";
import { formatFoldNotice, formatTokenCount } from "./ledger/fold.js";
import { resolveVisionRoute } from "./ledger/vision.js";
import { SIZES, probeModel } from "./probe-model.js";
import { describeThreshold, resolveThreshold } from "./threshold.js";
import { createRequestTrigger } from "./turn-trigger.js";
import { TYPERT } from "./typert.js";
import { attachNative } from "./native.js";
import { hydrateFoldStats, resetFoldStats, setStatsSink } from "./ledger/hook.js";
import { createStatsWriter, readStats, removeStats, statsPath } from "./ledger/stats-file.js";

export const name = PACKAGE;
export const inject = [
  "agents",
  "llm",
  "tokenMeter",
  "settings",
  "sessionProjections",
  "webServer",
  "connection",
  "commands",
  "typert"
];

/**
 * Settings schema the browser form and the HTTP `/settings` route validate with.
 *
 * `Config` already declares every field; this plain-schema twin exists because
 * the save route coerces an arbitrary JSON body, and running it through a fresh
 * `z.object` gives the same defaults and bounds the Host uses without touching
 * the live Config instance.
 */
const SaveSchema = z.object({
  enabled: z.boolean().default(DEFAULTS.enabled),
  mode: z.union(["rescue", "direct"]).default(DEFAULTS.mode),
  provider: z.string().default(DEFAULTS.provider),
  model: z.string().default(DEFAULTS.model),
  reasoningEffort: z.string().default(DEFAULTS.reasoningEffort),
  fallbackProvider: z.string().default(DEFAULTS.fallbackProvider),
  fallbackModel: z.string().default(DEFAULTS.fallbackModel),
  fallbackReasoningEffort: z.string().default(DEFAULTS.fallbackReasoningEffort),
  rescueAfterFailures: z.number().min(1).max(5).default(DEFAULTS.rescueAfterFailures),
  thresholdOverride: z.boolean().default(DEFAULTS.thresholdOverride),
  thresholdRatio: z.number().min(0.1).max(0.95).default(DEFAULTS.thresholdRatio),
  headroomTokens: z.number().min(0).max(400000).default(DEFAULTS.headroomTokens),
  retainRatio: z.number().min(0.02).max(0.5).default(DEFAULTS.retainRatio),
  ingress: z.boolean().default(DEFAULTS.ingress),
  snapImages: z.boolean().default(DEFAULTS.snapImages),
  imagePixelBudget: z.number().min(200000).max(4000000).default(DEFAULTS.imagePixelBudget),
  minSnapTokens: z.number().min(200).max(200000).default(DEFAULTS.minSnapTokens),
  savingsRatio: z.number().min(0.05).max(1).default(DEFAULTS.savingsRatio),
  confirmFold: z.boolean().default(DEFAULTS.confirmFold),
  replaceDefault: z.boolean().default(DEFAULTS.replaceDefault),
  engine: z.union(ENGINES).default(DEFAULTS.engine),
  turnTrigger: z.boolean().default(DEFAULTS.turnTrigger),
  callLimit: z.number().min(10).max(500).default(DEFAULTS.callLimit),
  autoModelFilter: z.boolean().default(DEFAULTS.autoModelFilter),
  autoModels: z.array(z.object({ provider: z.string(), model: z.string() })).default(DEFAULTS.autoModels),
  foldRetainRatio: z.number().min(0).max(0.5).default(DEFAULTS.foldRetainRatio),
  summaryTimeoutSec: z.number().min(60).max(900).default(DEFAULTS.summaryTimeoutSec)
});

function json(res, status, value) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  res.end(JSON.stringify(value));
}

async function readBody(req) {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new Error("JSON required");
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) throw new Error("Request too large");
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid request");
  return data;
}

/** Read every field of a schemastery Config instance into a plain object. */
function readConfig(config) {
  const out = {};
  for (const key of Object.keys(DEFAULTS)) {
    const field = config?.[key];
    if (field && typeof field.get === "function") out[key] = field.get();
  }
  return out;
}

/**
 * Any live agent, for callers that need a routed model but have no session id.
 *
 * The threshold preview needs a context window, which only a routed model can
 * supply; with no session open there is still a sensible answer as long as one
 * agent exists, and answering beats refusing to render the page.
 */
function firstAgent(ctx) {
  try {
    for (const agent of ctx.agents.list?.() ?? []) return agent;
  } catch {
    // A service surface without list() is not an error worth failing the request.
  }
  return undefined;
}

/**
 * Decide whether an incoming route request may proceed.
 *
 * DSH 0.3.0 admits a request before dispatch and passes the admitted Peer as the
 * handler's third argument. Older DSH versions do not: their web server calls
 * the handler with `(req, res)` only, and the handler must check
 * `connection.requestRejection(req)` itself. Calling that method on 0.3.0 is not
 * merely unnecessary, it throws because the method was removed — and because the
 * throw escapes the handler the framework answers a bodyless 400.
 *
 * So trust `peer` when the host supplied it; otherwise fall back to the legacy
 * check when it exists; otherwise reject. The route is never left unauthenticated.
 *
 * @returns an HTTP status to refuse the request, or `undefined` to proceed.
 */
export function routeRejection(connection, req, peer) {
  if (peer !== undefined) return undefined;
  if (typeof connection?.requestRejection === "function") {
    try {
      return connection.requestRejection(req) ?? undefined;
    } catch {
      // A trust check that cannot answer must not let the request through.
      return 403;
    }
  }
  return 401;
}

/**
 * Parse `/compact-manager [ledger|saviour|auto|mechanical|status]`.
 *
 * Module-level rather than nested in `apply` so the accepted grammar is testable
 * without a full Host context. `mechanical` is accepted as an alias for `ledger`
 * because that is the label the second popup button uses, and users type what
 * they see.
 */
export function parseCommand(rawInput) {
  const text = String(rawInput ?? "").trim();
  if (!text) return { op: "fold", engine: "" };
  const parts = text.split(/\s+/);
  if (parts[0] === "status") return { op: "status", engine: "" };
  if (parts.length === 1 && (ENGINES.includes(parts[0]) || parts[0] === "mechanical")) {
    return { op: "fold", engine: parts[0] === "mechanical" ? "ledger" : parts[0] };
  }
  return { op: "error", text: "用法：/compact-manager ledger|saviour|hybrid|auto（mechanical 是 ledger 的别名），或 /compact-manager status" };
}

export function apply(ctx, config) {
  /** Settings facade shared by the controller, the routes and the command. */
  const settings = {
    get: () => settingsSchema(readConfig(config)),
    /**
     * Persist a whole settings object.
     *
     * `settings.update(ns, patch)` merges fields instead of replacing the
     * section, so every known key is sent on purpose: the page saves one value at
     * a time and a partial patch would leave a stale sibling in place.
     */
    replace: (value) => ctx.settings.update(NS, settingsSchema(value))
  };
  // `auto: false` tells the Host this plugin draws its own settings page in the
  // browser instead of letting the generic form take over. Guarded because a
  // stripped-down host (and the dsh-Go plugin checker's stub host) may not offer
  // the settings service at all; losing the opt-out is harmless there.
  if (typeof ctx.settings?.configure === "function") {
    ctx.effect(() => ctx.settings.configure({ auto: false }));
  }

  const routes = new CompactionRouteRegistry();
  ctx.provide("compactionRoutes", routes);
  ctx.effect(() => () => routes.close());

  const controller = new Controller(ctx, settings, routes);

  // ---------------------------------------------------------------------------
  // Request-count trigger
  // ---------------------------------------------------------------------------
  //
  // Token pressure is only one way a session ends, and a turn count is not the
  // unit the channel bills in. 星驰 answers `session_turn_limit_exceeded` after
  // 100 served model requests on that channel, and one turn can spend fifty of
  // them — a stuck session read "2 turns" while the channel was already refusing.
  // So the trigger counts requests (`assistant/message`), resets on a successful
  // compaction or a channel switch, and injects the same compaction the composer
  // button runs, one limit early.
  const requestTrigger = createRequestTrigger({ settings, controller });
  ctx.effect(() => ctx.on("agent/status", ({ agent, status }) => {
    // Idle is the only safe moment: the turn that just finished is complete, and
    // `controller.request` still queues if something else already holds the slot.
    if (status !== "idle" || !agent?.session) return;
    const verdict = requestTrigger.maybe(agent);
    if (verdict.fired) {
      ctx.logger?.info?.(`dsh-compact-manager: 该渠道已服务 ${verdict.calls} 次请求（触发线 ${verdict.limit}），已注入压缩`);
    } else if (verdict.reason === "error") {
      const message = verdict.error instanceof Error ? verdict.error.message : String(verdict.error);
      ctx.logger?.warn?.(`dsh-compact-manager: 请求次数触发注入失败，10 分钟后重试：${message}`);
    }
  }, { global: true }), "dsh-compact-manager: turn trigger");

  // `agent/status` only fires on a *status change*, and `maintenance` already
  // counts as idle — so a compaction never re-emits it, and a turn that never
  // reaches idle leaves the check untouched. Checking at pre-step too makes "the
  // next turn compacts" the hard guarantee: the request is queued before that
  // turn's first step, and the controller runs it at the step boundary.
  ctx.effect(() => ctx.on("agent/pre-step", (payload, next) => {
    // `agent/pre-step` is a waterfall: a handler that forgets `next()` replaces
    // the chain's result with `undefined`, and the engine then reads `.kind` off
    // it and fails the whole turn before the model is ever called.
    try {
      const agent = payload?.agent;
      if (agent?.session) requestTrigger.maybe(agent);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.logger?.warn?.("dsh-compact-manager: 请求次数触发检查失败：" + message);
    }
    return next();
  }, { global: true, prepend: true }), "dsh-compact-manager: request trigger (pre-step)");

  /** Ingress health, read by the diagnostics pane and `/compact-manager status`. */
  const health = {
    sessionApi: "",
    ingress: { ok: true, failures: 0, lastError: "", shaped: 0, snapped: 0, savedTokens: 0, at: 0 }
  };

  /**
   * Persist both counter blocks — the hook counters and the ingress block.
   *
   * They live in different modules because they are written on different paths
   * (folds vs request shaping), but they are one reading to the user, so they
   * share one file and one write. Splitting them across two files would let a
   * half-finished write show folds from this run next to ingress totals from the
   * last one.
   */
  const statsState = () => ({ ...controller.foldStats(), ingress: { ...health.ingress } });
  const statsWriter = createStatsWriter(statsState, {
    onError: (error) => ctx.logger?.warn?.(`dsh-compact-manager: stats write failed: ${error?.message ?? error}`)
  });

  // Load the previous run's totals before anything can record a new one, so the
  // first fold of this session adds to history instead of overwriting it.
  // Best-effort: a missing, unreadable or corrupt file leaves the counters at
  // zero, which is exactly what a first run looks like.
  void readStats({
    onError: (error) => ctx.logger?.warn?.(`dsh-compact-manager: stats read failed: ${error?.message ?? error}`)
  }).then((stored) => {
    if (!stored) return;
    const { ingress, ...hooks } = stored;
    hydrateFoldStats(hooks);
    if (ingress && typeof ingress === "object") {
      const live = health.ingress;
      // Same coercion rule as the hook counters: the file is user-reachable, so
      // only values of the expected type are adopted.
      if (typeof ingress.lastError === "string") live.lastError = ingress.lastError;
      if (typeof ingress.ok === "boolean") live.ok = ingress.ok;
      for (const key of ["failures", "shaped", "snapped", "savedTokens", "at"]) {
        const value = ingress[key];
        if (typeof value === "number" && Number.isFinite(value)) live[key] = Math.max(0, value);
      }
    }
    // `applied` is empty only when the file held no recognisable key; logging the
    // path either way is what makes "where did my history go?" answerable.
    ctx.logger?.info?.(`dsh-compact-manager: stats loaded from ${statsPath()}`);
  });
  // Every `note*` call now schedules a debounced write.
  //
  // The sink must be attached when this effect *runs*, so the body does the work
  // and returns the disposer. An extra `() =>` here would put the attachment
  // inside the disposer instead, leaving the sink null for the whole session —
  // counters would then never reach disk and a restart would silently reset them.
  ctx.effect(() => {
    const detach = setStatsSink(() => statsWriter.save());
    return () => {
      detach();
      // A final flush: the debounce window would otherwise lose the run the user
      // is about to restart into.
      void statsWriter.flush();
      statsWriter.dispose();
    };
  }, "dsh-compact-manager: stats persistence");
  const noteIngressFailure = (error) => {
    const message = error instanceof Error ? error.message : String(error);
    const ingress = health.ingress;
    ingress.ok = false;
    ingress.failures += 1;
    ingress.at = Date.now();
    if (ingress.lastError !== message) {
      ingress.lastError = message;
      ctx.logger?.warn?.("dsh-compact-manager: ingress shaping failed: " + message);
    }
  };

  async function visionRouteFor(agent, live, signal) {
    const routed = controller.current(agent);
    let inputModalities;
    if (routed?.provider && routed.model) {
      try {
        const info = await ctx.llm.resolveModelInfo(routed.provider, routed.model, signal);
        inputModalities = info?.inputModalities;
      } catch {
        inputModalities = undefined;
      }
    }
    return resolveVisionRoute({
      mainProvider: routed?.provider ?? "",
      mainModel: routed?.model ?? "",
      inputModalities,
      snapImages: live.snapImages
    });
  }

  /**
   * Shape oversized tool results from the step that just finished.
   *
   * Prepend on purpose: this runs before the request that would first carry those
   * results is assembled, which is the only point where rewriting them cannot
   * invalidate a provider-cached prefix.
   */
  ctx.effect(() => ctx.on("agent/pre-step", async (payload, next) => {
    const live = settings.get();
    const agent = payload?.agent;
    if (live.ingress && agent?.session) {
      health.sessionApi = hasEventAccessor(agent.session) ? "eventAt" : "events";
      try {
        const route = await visionRouteFor(agent, live, payload.signal);
        const report = await shapeCurrentTurnIngress(agent.session, ctx, {
          turn: payload.turn,
          step: payload.step,
          vision: route.ingressVision,
          model: route.mainModel,
          minSnapTokens: live.minSnapTokens,
          savingsRatio: live.savingsRatio,
          imagePixelBudget: live.imagePixelBudget
        });
        if (report.failed > 0) noteIngressFailure(new Error(report.error || "ingress append failed"));
        if (report.shaped > 0) {
          const ingress = health.ingress;
          ingress.ok = true;
          ingress.shaped += report.shaped;
          ingress.snapped += report.snapped;
          ingress.savedTokens += report.tokensSaved;
          ingress.at = Date.now();
        }
      } catch (error) {
        noteIngressFailure(error);
      }
    }
    return next();
  }, { prepend: true }), "dsh-compact-manager: ingress");

  /**
   * Health payload for the diagnostics tab.
   *
   * Every field is filled here rather than left to the renderer: a missing key
   * would throw during render, and React answers a render throw by unmounting the
   * whole settings dialog.
   *
   * The shape is grouped the way the pane renders it, because the flat list it
   * replaced put ingress shaping and compaction stats on the same rows and made
   * eight unrelated numbers look like one table.
   */
  function getHealth() {
    const hooks = controller.foldStats();
    return {
      version: VERSION,
      // Where the totals are stored, so "clear" and "where did it go?" both point
      // at a path the user can inspect instead of an unexplained number.
      statsFile: statsPath(),
      sessionApi: health.sessionApi || "unknown",
      config: settings.get(),
      ingress: { ...health.ingress },
      // Ingress shaping: rewrites oversized tool results before their first send.
      shaping: { ...health.ingress },
      // Both compaction strategies, so the pane cannot imply only one ever runs.
      compaction: {
        model: {
          compactions: hooks.modelCompactions,
          // Split by what started the run. Named `*Runs` rather than plain
          // `manual`/`auto` because `manual` already means "manual fold" in the
          // mechanical group two lines down, and one key meaning two things across
          // groups is how the pane starts reporting the wrong number.
          manualRuns: hooks.modelManual,
          autoRuns: hooks.modelAuto,
          failures: hooks.modelFailures,
          savedTokens: hooks.modelSavedTokens,
          lastBefore: hooks.lastModelBefore,
          lastAfter: hooks.lastModelAfter,
          // Which model produced the most recent summary. Reported from the committed
          // result rather than from settings, so a fallback run shows model 2 — the
          // whole point of having two configured models is knowing which one answered.
          last: {
            provider: hooks.lastModelProvider,
            model: hooks.lastModelId,
            reasoningEffort: hooks.lastModelEffort,
            at: hooks.lastModelAt,
            fellBack: hooks.lastModelFellBack,
            failedProvider: hooks.lastModelFailedProvider,
            failedModel: hooks.lastModelFailedId
          }
        },
        mechanical: {
          manual: hooks.mechanicalFolds,
          replaced: hooks.replacedFolds,
          live: hooks.live,
          // The last fold's span, so this group can show a "最近一次" row like the
          // model group does. A fold has no model identity, so only the numbers and
          // the time are reported.
          lastBefore: hooks.lastFoldBefore,
          lastAfter: hooks.lastFoldAfter,
          lastAt: hooks.lastFoldAt,
          // Tokens saved by folds alone. Reported separately from the ingress
          // total below so the pane can show one 共省 for the whole group without
          // pretending the two mechanisms are the same measurement.
          savedTokens: hooks.foldSavedTokens
        }
      },
      hook: {
        live: hooks.live,
        wrapped: hooks.mechanicalFolds + hooks.replacedFolds + hooks.modelCompactions,
        unsupported: 0,
        unsupportedEngines: [],
        mechanicalFolds: hooks.mechanicalFolds,
        replacedFolds: hooks.replacedFolds
      }
    };
  }

  // ---------------------------------------------------------------------------
  // `/compact-manager`
  // ---------------------------------------------------------------------------

  /** Parse `/compact-manager [ledger|saviour|auto|status]`. */
  function isManualCompactionError(error) {
    return Boolean(error && error.name === "ManualCompactionError" && typeof error.code === "string");
  }

  function expectedFailure(error) {
    switch (error.code) {
      case "busy":
        return { kind: "error", text: "压缩暂不可用：已有压缩在跑，或 agent 不在空闲状态。" };
      case "cancelled":
        return { kind: "error", text: "压缩已取消。" };
      case "changed":
        return { kind: "error", text: "准备压缩的历史在替换前变了，对话未改动。" };
      case "summary":
        return { kind: "error", text: "没有生成比原文更短的摘要，对话未改动。" };
      case "commit":
        return { kind: "error", text: "压缩没有干净地收尾，重试前先检查当前会话。" };
      case "persistence":
        return { kind: "error", text: "压缩完成了，但会话没能保存。" };
      default:
        return { kind: "error", text: "压缩失败：" + error.message };
    }
  }

  function formatStatus(agent) {
    const live = settings.get();
    const lines = [
      `compact-manager: engine=${live.engine} mode=${live.enabled ? live.mode : "off"}`
        + ` model=${live.provider ? live.provider + "/" + live.model : "none"}`
        + ` fallback=${live.fallbackProvider ? live.fallbackProvider + "/" + live.fallbackModel : "none"}`
        + ` rescue=${live.mode === "direct" ? "n/a" : live.rescueAfterFailures}`
        + ` ingress=${live.ingress ? "on" : "off"}`
        + ` replace=${live.replaceDefault ? "on" : "off"}`
        + ` snap=${live.snapImages ? "on" : "off"}`
        + ` confirm=${live.confirmFold ? "on" : "off"}`
        + ` autoModels=${live.autoModelFilter ? (live.autoModels.map((m) => m.provider + "/" + m.model).join(",") || "none") : "all"}`
    ];
    if (live.autoModelFilter) {
      const autoState = agent ? controller.state(agent.session.id).autoModel : undefined;
      lines.push(`  自动压缩模型名单: ${live.autoModels.map((m) => m.provider + "/" + m.model).join("、") || "（空，暂不自动压缩任何模型）"}`
        + (autoState?.current
          ? ` · 当前 ${autoState.current.provider}/${autoState.current.model} ${autoState.matched ? "匹配（会自动压缩）" : "未匹配（不自动压缩）"}`
          : ""));
    }
    if (agent) {
      try {
        const state = controller.state(agent.session.id);
        lines.push(`  context: ${state.job.phase}${state.job.message ? " · " + state.job.message : ""} · available=${state.available}`);
      } catch (error) {
        lines.push("  context: " + (error instanceof Error ? error.message : String(error)));
      }
      lines.push(`  engines hooked: ${controller.bindings.size} live`);
      // The turn trigger is invisible until it fires, and it is the one number the
      // upstream gateway bills against, so print the count next to its limit.
      const served = requestTrigger.inspect(agent.session);
      const where = !live.turnTrigger
        ? "请求次数触发关"
        : served.allowed === false
          ? "当前模型不在自动压缩名单内"
          : served.reached
            ? "已达触发线，等空闲注入压缩"
            : `${served.remaining} 次后注入压缩`;
      lines.push(`  requests: ${served.ok ? served.calls : "?"}/${served.limit} · ${where}`
        + (served.channel ? ` · 渠道 ${served.channel}` : ""));
    }
    // Both strategies, because a status line that only showed folds is what made
    // the model path look dormant in the pane.
    const counts = controller.foldStats();
    lines.push(`  runs: model=${counts.modelCompactions} (fail ${counts.modelFailures}, saved≈${formatTokenCount(counts.modelSavedTokens)} tok)`
      + ` · manual fold=${counts.mechanicalFolds} · replaced fold=${counts.replacedFolds}`);
    // The trigger is the one setting whose effect is invisible until it fires, so
    // the status line prints the resolved number rather than the three inputs.
    lines.push(`  trigger: ${live.thresholdOverride ? "override" : "official"}`
      + ` ratio=${(live.thresholdRatio * 100).toFixed(0)}% headroom=${live.headroomTokens} retain=${(live.retainRatio * 100).toFixed(0)}%`);
    const ingress = health.ingress;
    if (ingress.ok === false) lines.push(`  ingress FAILING (${ingress.failures}): ${ingress.lastError || "unknown error"}`);
    else if (!ingress.shaped) lines.push("  ingress idle: 还没有足够大的 tool_result");
    else lines.push(`  ingress ok: shaped ${ingress.shaped}${ingress.snapped ? " snapped " + ingress.snapped : ""}${ingress.savedTokens ? " saved≈" + ingress.savedTokens + " tok" : ""}`);
    return lines.join("\n");
  }

  /**
   * Run one compaction and turn the outcome into text.
   *
   * Shared by the `/compact-manager` command and the native (dsh-go) buttons: both
   * need the same engine choice, the same maintenance turn and the same summary
   * line, and a second copy would drift the moment either path gained a case.
   * Returns `{ kind, text }` rather than throwing for anything the user caused.
   *
   * @param engine  "ledger" for the mechanical fold, anything else for the model
   *                path — already resolved by `chooseFor`, so an override wins.
   */
  const runCompaction = async ({ agent, engine, signal: outer, commandId }) => {
    const live = settings.get();
    const chosen = controller.chooseFor(live, engine);
    // Both commands go through the same queue the popup buttons use, so an
    // argument changes only which engine runs — never when, or whether the run
    // coalesces with the turn that is already in flight.
    const mode = chosen === "ledger" ? "mechanical" : chosen === "hybrid" ? "hybrid" : "configured";
    try {
      const outcome = await controller.requestAndWait(agent.session.id, mode, engine === "ledger" || engine === "saviour" || engine === "hybrid" ? engine : undefined, commandId, outer);
      if (outcome.queued) {
        return {
          kind: "success",
          text: chosen === "ledger"
            ? "已排队：当前步骤结束后开始机械折页。"
            : chosen === "hybrid"
              ? "已排队：当前步骤结束后开始混合压缩。"
              : "已排队：当前步骤结束后开始压缩。"
        };
      }
      if (outcome.error) {
        if (isManualCompactionError(outcome.error)) return expectedFailure(outcome.error);
        if (outer?.aborted) return { kind: "error", text: "压缩已取消。" };
        throw outcome.error;
      }
      const result = outcome.result;
      if (result === null || result === undefined) {
        return { kind: "success", text: chosen === "ledger" ? "暂无可折页的历史。" : "暂无可压缩的历史。" };
      }
      if (chosen !== "ledger") {
        const items = Array.isArray(result.shadowedSeqs) ? result.shadowedSeqs.length : 0;
        const tokens = Number(result.shadowedTokenCount) || 0;
        return {
          kind: "success",
          text: `已压缩 ${items} 条历史（约 ${formatTokenCount(tokens)} tokens）· 引擎: ${chosen === "hybrid" ? "混合·" : ""}${result.model ? result.provider + "/" + result.model : "Saviour"}`,
          sourceEventSeq: result.summarySeq
        };
      }
      const notice = formatFoldNotice(result);
      return { kind: "success", text: notice, sourceEventSeq: result.summarySeq };
    } catch (error) {
      if (outer?.aborted) return { kind: "error", text: "压缩已取消。" };
      if (isManualCompactionError(error)) return expectedFailure(error);
      throw error;
    }
  };

  const active = new Set();
  const handler = (invocation) => {
    const operation = (async () => {
      const parsed = parseCommand(invocation.rawInput);
      if (parsed.op === "error") return { kind: "error", text: parsed.text };
      if (parsed.op === "status") return { kind: "success", text: formatStatus(invocation.agent) };
      return runCompaction({
        agent: invocation.agent,
        engine: parsed.engine,
        signal: invocation.signal,
        commandId: invocation.commandId
      });
    })();
    active.add(operation);
    const retire = () => { active.delete(operation); };
    operation.then(retire, retire);
    return operation;
  };

  ctx.effect(() => ctx.commands.register({
    name: "compact-manager",
    description: "选择本次压缩引擎：/compact-manager [ledger|saviour|hybrid|auto]，或 /compact-manager status。破坏性操作，优先用输入栏按钮确认。",
    input: { hint: "ledger | saviour | hybrid | auto | status" },
    handler
  }), "dsh-compact-manager: command");

  ctx.effect(() => () => Promise.allSettled(active), "dsh-compact-manager: drain");

  // dsh-go (Android native) has no slot inside its own context popup, so the two
  // manual buttons become one composer action that opens this plugin's panel —
  // see lib/native.js. Written as `ctx.inject(["dshGo"], …)` and not as a top-level
  // `inject: ["dshGo"]`: the latter would keep the whole plugin from starting on
  // any host without the bridge, including the desktop and web profiles.
  //
  // The callback receives a *scoped ctx*, not the service; `native.dshGo` is set on
  // it by the bridge, which is why the same name is destructured there.
  ctx.inject(["dshGo"], (native) => {
    attachNative(native.dshGo, { settings, controller, ctx, runCompaction, requestTrigger });
  });

  // ---------------------------------------------------------------------------
  // Remote service + HTTP
  // ---------------------------------------------------------------------------

  /** Remote face consumed by the pressure gauge and the diagnostics tab. */
  const service = {
    getState() {
      return { ...settings.get(), version: VERSION };
    },
    saveConfig(next) {
      return settings.replace(next).then(() => ({ ...settings.get(), version: VERSION }));
    },
    getHealth,
    getStatus(sessionId) {
      return { ...settings.get(), version: VERSION, text: formatStatus(sessionId ? ctx.agents.get(sessionId) : undefined) };
    },
    getPressure(sessionId) {
      const agent = sessionId ? ctx.agents.get(sessionId) : undefined;
      if (!agent) return Promise.resolve({ used: 0, window: 0, percent: 0, compactable: 0, rawTok: 0, fill: 0 });
      return controller.context(sessionId).then((context) => ({
        used: Number(context?.usedTokens) || 0,
        window: Number(context?.contextWindow) || 0,
        percent: context?.contextWindow ? Math.floor((context.usedTokens * 100) / context.contextWindow) : 0,
        compactable: 0,
        rawTok: 0,
        fill: context?.contextWindow ? Math.min(1, Math.max(0, context.usedTokens / context.contextWindow)) : 0
      }));
    }
  };
  service.typertRemote = { service, serviceKey: SERVICE, namespace: SERVICE };
  ctx.provide(SERVICE, service);
  ctx.typert.register(TYPERT);

  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: "/api/dsh-compact-manager/v1",
    // 0.3.0 defaults to `required`; spelling it out keeps the route protected
    // if that default ever changes. 0.2.x ignores the field and uses the
    // handler-level check in `routeRejection` instead.
    auth: "required",
    handler: async (req, res, peer) => {
      // Two different admission models are covered because the manifest still
      // claims 0.2.x as well as 0.3.x. On 0.3.0 the web server authenticates
      // before dispatch and hands us the admitted Peer; on 0.2.x it does not and
      // the route must ask `connection.requestRejection` itself. Checking the
      // wrong one either leaks the route (no check on old DSH) or crashes with a
      // bodyless 400 (calling the removed method on 0.3.0).
      const rejection = routeRejection(ctx.connection, req, peer);
      if (rejection) {
        json(res, rejection, { error: rejection === 401 ? "Unauthorized" : "Forbidden" });
        return;
      }
      if (req.headers["sec-fetch-site"] === "cross-site"
        || (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host)) {
        json(res, 403, { error: "Forbidden" });
        return;
      }
      try {
        const url = new URL(req.url, "http://localhost");
        if (req.method === "GET") {
          if (url.searchParams.get("models") === "1") {
            const results = await Promise.allSettled(ctx.llm.listProviders().map((provider) => ctx.llm.listModels(provider.id)));
            // `sizes` ships with the model list so the page cannot drift from the
            // lengths the probe actually supports.
            json(res, 200, {
              models: results.flatMap((result) => result.status === "fulfilled" ? result.value : []),
              sizes: SIZES
            });
            return;
          }
          if (url.searchParams.has("provider") && url.searchParams.has("model")) {
            const info = await ctx.llm.resolveModelInfo(url.searchParams.get("provider"), url.searchParams.get("model"));
            json(res, 200, {
              efforts: info.reasoning?.efforts ?? [],
              contextWindow: info.context?.contextWindow,
              defaultEffort: info.reasoning?.defaultEffort
            });
            return;
          }
          if (url.searchParams.get("health") === "1") {
            json(res, 200, getHealth());
            return;
          }
          // Threshold preview: the settings page renders the resolved trigger from
          // the same resolver the Host enforces with, instead of a display copy of
          // the formula that could drift away from the real decision.
          if (url.searchParams.get("threshold") === "1") {
            const id = url.searchParams.get("sessionId") ?? undefined;
            const agent = id ? ctx.agents.get(SessionId(id)) : undefined;
            const pending = {
              thresholdRatio: Number(url.searchParams.get("ratio") ?? settings.get().thresholdRatio),
              headroomTokens: Number(url.searchParams.get("headroom") ?? settings.get().headroomTokens),
              retainRatio: Number(url.searchParams.get("retain") ?? settings.get().retainRatio)
            };
            const live = settings.get();
            const probe = agent ?? firstAgent(ctx);
            const target = probe ? controller.current(probe) : undefined;
            let info;
            if (target?.provider && target.model) {
              try {
                info = await ctx.llm.resolveModelInfo(target.provider, target.model);
              } catch {
                info = undefined;
              }
            }
            const window = info?.context?.contextWindow
              ?? (Number(url.searchParams.get("window")) || 0);
            const header = probe?.session?.requestHeader?.();
            const reserved = header?.config?.maxTokens ?? info?.defaultMaxTokens ?? 0;
            const spec = resolveThreshold(window, reserved, {
              ...pending,
              // The form may be dirty while the saved config is not; the preview must
              // fall back to the saved values, not to the resolver's own defaults, or
              // an untouched field would preview a number nothing will use.
              thresholdRatio: Number.isFinite(pending.thresholdRatio) ? pending.thresholdRatio : live.thresholdRatio,
              headroomTokens: Number.isFinite(pending.headroomTokens) ? pending.headroomTokens : live.headroomTokens,
              retainRatio: Number.isFinite(pending.retainRatio) ? pending.retainRatio : live.retainRatio
            });
            json(res, 200, {
              spec,
              text: describeThreshold(spec),
              model: target ? { provider: target.provider, model: target.model } : null,
              reservedTokens: reserved
            });
            return;
          }
          if (url.searchParams.get("probe") === "1") {
            // Which of the two configured models to probe. `2` falls back to the
            // fallback fields; an unknown value is rejected rather than defaulted,
            // because a typo silently testing model 1 would look like a pass.
            const which = url.searchParams.get("model") ?? "1";
            if (which !== "1" && which !== "2") {
              json(res, 400, { error: "model must be 1 or 2" });
              return;
            }
            const live = settings.get();
            const target = which === "1"
              ? { provider: live.provider, model: live.model, ...(live.reasoningEffort ? { reasoningEffort: live.reasoningEffort } : {}) }
              : { provider: live.fallbackProvider, model: live.fallbackModel, ...(live.fallbackReasoningEffort ? { reasoningEffort: live.fallbackReasoningEffort } : {}) };
            const abort = new AbortController();
            // The browser can go away mid-probe; the request must not keep a model
            // call running against a page nobody is looking at.
            req.on?.("close", () => abort.abort(new Error("已取消。")));
            const result = await probeModel(ctx, {
              target,
              size: url.searchParams.get("size") ?? "tiny",
              signal: abort.signal
            });
            json(res, 200, result);
            return;
          }
          const id = url.searchParams.get("sessionId") ?? undefined;
          const liveAgent = id ? ctx.agents.get(SessionId(id)) : undefined;
          // Request-count progress for the right-sidebar panel: the same
          // `inspect()` the native panel and `/compact-manager status` read, so
          // the three surfaces cannot disagree about how close the wall is.
          // `verdict` carries why the last idle check did or did not fire.
          // `null` (not absent) when the session has no live agent: the panel
          // must tell "this session has no request yet" apart from "the Host
          // predates this field and needs an engine restart".
          const served = liveAgent?.session ? requestTrigger.inspect(liveAgent.session) : null;
          json(res, 200, {
            ...controller.state(id),
            engine: controller.chooseFor(settings.get()),
            health: getHealth(),
            context: await controller.context(id),
            served,
            ...(served ? { verdict: requestTrigger.verdict?.(id) } : {})
          });
          return;
        }
        if (req.method !== "POST") {
          json(res, 405, { error: "Method not allowed" });
          return;
        }
        const data = await readBody(req);
        if (data.action === "settings") {
          const value = SaveSchema(data.config);
          // The web page predates the turn trigger and does not render it, so a save
          // from there would send nothing for these two keys and the schema default
          // would overwrite whatever the phone panel set. Absent means untouched.
          const saved = settings.get();
          if (data.config?.turnTrigger === undefined) value.turnTrigger = saved.turnTrigger;
          if (data.config?.callLimit === undefined) value.callLimit = saved.callLimit;
          // Same absent-means-untouched rule for the model filter: an older client
          // or a partial caller must not silently reset the user's model list.
          if (data.config?.autoModelFilter === undefined) value.autoModelFilter = saved.autoModelFilter;
          if (data.config?.autoModels === undefined) value.autoModels = saved.autoModels;
          if (data.config?.foldRetainRatio === undefined) value.foldRetainRatio = saved.foldRetainRatio;
          if (data.config?.summaryTimeoutSec === undefined) value.summaryTimeoutSec = saved.summaryTimeoutSec;
          if ((value.provider === "") !== (value.model === "")) throw new Error("请选择完整的压缩模型。");
          // The fallback is optional, but never half-configured: a provider without a
          // model would resolve to an empty target at request time, after model 1 had
          // already spent its attempt.
          if ((value.fallbackProvider === "") !== (value.fallbackModel === "")) {
            throw new Error("请选择完整的备用模型，或两个都留空。");
          }
          if (value.provider) {
            const info = await ctx.llm.resolveModelInfo(value.provider, value.model);
            if (value.reasoningEffort && !info.reasoning?.efforts.some((effort) => effort.id === value.reasoningEffort)) {
              throw new Error("不支持这个 reasoning level。");
            }
          }
          if (value.fallbackProvider) {
            const info = await ctx.llm.resolveModelInfo(value.fallbackProvider, value.fallbackModel);
            if (value.fallbackReasoningEffort && !info.reasoning?.efforts.some((effort) => effort.id === value.fallbackReasoningEffort)) {
              throw new Error("备用模型不支持这个 reasoning level。");
            }
          }
          await settings.replace(value);
          json(res, 200, { ...controller.state(), config: settings.get() });
          return;
        }
        if (data.action === "stats/reset") {
          // Clear both halves together. The pane shows them as one reading, and a
          // reset that left `ingress.lastError` behind would keep the tab's error
          // badge lit after the user had cleared what produced it.
          resetFoldStats();
          Object.assign(health.ingress, {
            ok: true,
            failures: 0,
            lastError: "",
            shaped: 0,
            snapped: 0,
            savedTokens: 0,
            at: 0
          });
          // Delete the file rather than write zeros into it: a missing file is the
          // state a fresh install is in, so the next startup takes the same path
          // an empty history always takes instead of a separate "all zeros" case.
          await removeStats().catch((error) => {
            ctx.logger?.warn?.(`dsh-compact-manager: stats remove failed: ${error?.message ?? error}`);
          });
          json(res, 200, getHealth());
          return;
        }
        if (typeof data.sessionId !== "string" || !["configured", "current", "cancel", "mechanical", "hybrid", "override"].includes(String(data.action))) {
          throw new Error("Invalid action");
        }
        if (data.action === "override") {
          const raw = data.target && typeof data.target === "object" ? data.target : {};
          const target = {
            provider: typeof raw.provider === "string" ? raw.provider.trim() : "",
            model: typeof raw.model === "string" ? raw.model.trim() : "",
            ...(typeof raw.reasoningEffort === "string" && raw.reasoningEffort ? { reasoningEffort: raw.reasoningEffort } : {})
          };
          if (!target.provider || !target.model) throw new Error("请先选择本次要用的压缩模型。");
          json(res, 200, controller.request(data.sessionId, "override", undefined, undefined, "manual", target));
          return;
        }
        json(res, 200, controller.request(data.sessionId, data.action));
      } catch (error) {
        json(res, 400, { error: error instanceof Error ? error.message : String(error) });
      }
    }
  }), "dsh-compact-manager: http");

  ctx.logger?.info?.(`dsh-compact-manager v${VERSION} loaded`);
}

export { Config };
export default { apply, inject, name, Config };

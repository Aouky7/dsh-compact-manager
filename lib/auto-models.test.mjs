import test from "node:test";
import assert from "node:assert/strict";
import { autoModelAllowed, autoModelStatus, normalizeAutoModels } from "./auto-models.js";
import { Config, settingsSchema } from "./config.js";
import { createRequestTrigger } from "./turn-trigger.js";
import { Controller } from "./controller.js";

test("normalizeAutoModels trims, drops half pairs, dedupes and keeps slash-containing model ids", () => {
  const list = normalizeAutoModels([
    { provider: " y ", model: " kimi-k3.2-flash/国际 " },
    { provider: "y", model: "kimi-k3.2-flash/国际" },
    { provider: "openai", model: "gpt6.3a" },
    { provider: "", model: "x" },
    { provider: "openai", model: "" },
    null,
    "y/openai"
  ]);
  assert.deepEqual(list, [
    { provider: "y", model: "kimi-k3.2-flash/国际" },
    { provider: "openai", model: "gpt6.3a" }
  ]);
  assert.deepEqual(normalizeAutoModels(undefined), []);
});

test("autoModelAllowed matches exact provider+model only when filter is on", () => {
  const off = settingsSchema({});
  assert.equal(off.autoModelFilter, false);
  assert.deepEqual(off.autoModels, []);
  assert.equal(autoModelAllowed(off, { provider: "ds", model: "ds" }), true);

  const on = settingsSchema({ autoModelFilter: true, autoModels: [{ provider: "y", model: "gpt6.3a" }] });
  assert.equal(autoModelAllowed(on, { provider: "y", model: "gpt6.3a" }), true);
  assert.equal(autoModelAllowed(on, { provider: "ds", model: "ds" }), false);
  assert.equal(autoModelAllowed(on, { provider: "other", model: "gpt6.3a" }), false);
  assert.equal(autoModelAllowed(on, undefined), false);
  assert.equal(autoModelAllowed({ autoModelFilter: true, autoModels: [] }, { provider: "y", model: "gpt6.3a" }), false);

  const status = autoModelStatus(on, { provider: "ds", model: "ds" });
  assert.deepEqual(status.current, { provider: "ds", model: "ds" });
  assert.equal(status.matched, false);
  assert.equal(autoModelStatus(off, undefined).matched, true);
});

test("Config schema round-trips autoModelFilter and autoModels through volatile .get()", () => {
  const live = Config({});
  assert.equal(live.autoModelFilter.get(), false);
  assert.deepEqual(live.autoModels.get(), []);
  live.autoModelFilter[Object.getOwnPropertySymbols(live.autoModelFilter).find((s) => String(s).includes("volatile.write"))](true);
  assert.equal(live.autoModelFilter.get(), true);
});

function sessionWithCalls(provider, model, count) {
  const events = [{ type: "request/header", data: { header: { config: { provider, model } } } }];
  for (let i = 0; i < count; i += 1) events.push({ type: "assistant/message" });
  return {
    id: `${provider}-${model}`,
    seq: events.length,
    snapshotEvents: () => events
  };
}

test("request-count trigger fires only for matching models while still reporting counts", () => {
  const calls = [];
  const settings = {
    get: () => ({
      turnTrigger: true,
      callLimit: 90,
      engine: "ledger",
      autoModelFilter: true,
      autoModels: [{ provider: "y", model: "gpt6.3a" }]
    })
  };
  const controller = {
    job: () => ({}),
    chooseFor: () => "ledger",
    current: (agent) => agent.model,
    request: (...args) => calls.push(args)
  };
  const trigger = createRequestTrigger({ settings, controller });

  const gpt = { session: sessionWithCalls("y", "gpt6.3a", 95), model: { provider: "y", model: "gpt6.3a" } };
  const ds = { session: sessionWithCalls("ds", "deepseek-chat", 95), model: { provider: "ds", model: "deepseek-chat" } };

  const verdictDs = trigger.maybe(ds);
  assert.equal(verdictDs.fired, false);
  assert.equal(verdictDs.reason, "model-filter");
  assert.equal(verdictDs.allowed, false);
  assert.equal(trigger.inspect(ds.session).calls, 95, "counts keep folding for filtered-out channels");
  assert.equal(trigger.inspect(ds.session).allowed, false);
  assert.deepEqual(calls, []);

  const verdictGpt = trigger.maybe(gpt);
  assert.equal(verdictGpt.fired, true);
  assert.equal(trigger.inspect(gpt.session).allowed, true);
  assert.equal(calls.length, 1);
});

test("engine wrappers block all three automatic entries for non-matching models, never manual compactNow", async () => {
  const seen = [];
  const engine = {
    compactRegion: async () => { seen.push("region"); return { ok: "region" }; },
    compactIfNeeded: async () => { seen.push("ifNeeded"); return { ok: "ifNeeded" }; },
    compactPressure: async () => { seen.push("pressure"); return { ok: "pressure" }; },
    compactNow: async () => ({ official: true })
  };
  const originalFns = { region: engine.compactRegion, ifNeeded: engine.compactIfNeeded, pressure: engine.compactPressure, now: engine.compactNow };
  const fiberCtx = { get: (name) => (name === "compaction" ? engine : undefined) };
  const fiber = { uid: 1, entry: { options: { name: "@deepseek-ai/dsh-compaction-basic" } }, ctx: fiberCtx };
  const ctx = {
    registry: { values: () => [{ fibers: [fiber] }] },
    tokenMeter: { measure: () => ({ totalTokens: 0, surfaceTokens: 0, nodes: [] }) },
    sessionProjections: { stateOf: () => undefined },
    agents: { get: () => undefined },
    on: () => () => {},
    effect: (fn) => { fn(); return () => {}; }
  };
  let currentConfig = {
    enabled: true,
    mode: "rescue",
    engine: "ledger",
    thresholdOverride: false,
    autoModelFilter: true,
    autoModels: [{ provider: "y", model: "gpt6.3a" }],
    replaceDefault: false
  };
  const settings = { get: () => currentConfig };
  const controller = new Controller(ctx, settings, undefined);
  controller.pressure.refresh = async () => {};
  controller.measureSurface = () => ({ fixed: 0, tokens: 0, meter: ctx.tokenMeter });
  let rescued = 0;
  let manualFolds = 0;
  controller.rescue = async () => { rescued += 1; return { ok: "rescue" }; };
  controller.mechanical = async () => { manualFolds += 1; return { ok: "mechanical" }; };

  const gpt = {
    session: { id: "gpt", requestHeader: () => undefined, surface: { replaceGeneration: 0 } },
    options: { provider: "y", model: "gpt6.3a" },
    runMaintenance: (fn) => fn(new AbortController().signal)
  };
  const ds = {
    session: { id: "ds", requestHeader: () => undefined, surface: { replaceGeneration: 0 } },
    options: { provider: "ds", model: "ds" },
    runMaintenance: (fn) => fn(new AbortController().signal)
  };
  const signal = new AbortController().signal;

  assert.equal(await engine.compactIfNeeded(ds, "pressure", signal), null);
  assert.equal(await engine.compactRegion(1, 2, ds, signal), null);
  assert.equal(await engine.compactPressure(ds, {}, signal, true), null);
  assert.deepEqual(seen, [], "filtered-out ds session must not reach any original automatic engine method");

  await engine.compactIfNeeded(gpt, "pressure", signal);
  assert.deepEqual(seen, ["ifNeeded"]);
  assert.deepEqual(await engine.compactPressure(gpt, {}, signal, true), { ok: "pressure" });
  assert.deepEqual(seen, ["ifNeeded", "pressure"]);

  // Manual compactNow on ds must still run on both manual engine legs.
  const manual = await engine.compactNow(ds, signal, "cmd-1");
  assert.deepEqual(manual, { ok: "mechanical" });
  assert.equal(manualFolds, 1, "manual mechanical fold is unaffected by the model filter");
  currentConfig = { ...currentConfig, engine: "saviour" };
  const manualModel = await engine.compactNow(ds, signal, "cmd-2");
  assert.deepEqual(manualModel, { ok: "rescue" });
  assert.equal(rescued, 1, "manual model compaction is unaffected by the model filter");

  // Filter off restores all models.
  currentConfig = { ...currentConfig, autoModelFilter: false };
  await engine.compactIfNeeded(ds, "pressure", signal);
  assert.deepEqual(seen, ["ifNeeded", "pressure", "ifNeeded"]);

  controller.bindings.forEach((binding) => binding.restore());
  assert.equal(engine.compactIfNeeded, originalFns.ifNeeded);
  assert.equal(engine.compactRegion, originalFns.region);
  assert.equal(engine.compactPressure, originalFns.pressure);
  assert.equal(engine.compactNow, originalFns.now);
});

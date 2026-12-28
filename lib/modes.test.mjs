import test from "node:test";
import assert from "node:assert/strict";
import { Controller } from "./controller.js";

function stubController(config = {}) {
  const c = Object.create(Controller.prototype);
  c.jobs = new Map();
  c.bindings = new Map();
  c.settings = {
    get: () => ({ enabled: true, mode: "rescue", engine: "auto", provider: "global-p", model: "global-m", ...config })
  };
  const agent = {
    status: "running",
    session: { id: "s1", surface: { replaceGeneration: 0 }, requestHeader: () => undefined },
    options: { provider: "conv-p", model: "conv-m" }
  };
  c.ctx = { agents: { get: () => agent }, sessionProjections: { stateOf: () => undefined } };
  c.binding = () => ({});
  c.routes = undefined;
  return { controller: c, agent };
}

test("chooseFor honors hybrid engine ahead of replaceDefault and explicit overrides", () => {
  const { controller } = stubController();
  assert.equal(controller.chooseFor({ engine: "hybrid", replaceDefault: true }), "hybrid");
  assert.equal(controller.chooseFor({ engine: "auto", replaceDefault: true }), "ledger");
  assert.equal(controller.chooseFor({ engine: "auto", provider: "p", model: "m" }), "saviour");
  assert.equal(controller.chooseFor({ engine: "hybrid" }, "saviour"), "saviour");
});

test("temporary override model queues only for this run, skips official-first and never rewrites global config", () => {
  const { controller } = stubController({ mode: "rescue" });
  const cfgBefore = controller.settings.get();
  const state = controller.request("s1", "override", undefined, undefined, "manual", { provider: "tmp", model: "gpt-tmp" });
  assert.equal(state.job.phase, "queued");
  const job = controller.job({ session: { id: "s1" } });
  assert.deepEqual(job.pending, { provider: "tmp", model: "gpt-tmp" });
  assert.equal(job.pendingOfficial, false, "explicit per-run model must not run official summarizer first");
  assert.deepEqual(controller.settings.get(), cfgBefore, "global model settings untouched");
});

test("override mode rejects empty model target", () => {
  const { controller } = stubController();
  assert.throws(() => controller.request("s1", "override", undefined, undefined, "manual", { provider: "tmp", model: "" }), /请先选择本次要用的压缩模型/);
});

test("hybrid mode sets pendingHybrid, counts as busy on re-entry, and clears on cancel", () => {
  const { controller } = stubController();
  controller.request("s1", "hybrid");
  assert.equal(controller.job({ session: { id: "s1" } }).pendingHybrid, true);
  assert.throws(() => controller.request("s1", "configured"), /已有压缩任务/, "queued hybrid must block a second queue");
  controller.request("s1", "cancel");
  assert.equal(controller.job({ session: { id: "s1" } }).pendingHybrid, false);
});

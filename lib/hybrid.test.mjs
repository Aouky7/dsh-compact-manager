import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DSH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "dcm-hybrid-test-"));
process.on("exit", () => { try { fs.rmSync(process.env.DSH_HOME, { recursive: true, force: true }); } catch {} });

import { Controller } from "./controller.js";

const LIMITS = { thresholdChars: 2048, headChars: 1536, tailChars: 448 };

function makeSession() {
  const specs = [{ type: "system/message" }, { type: "user/message", text: "开始任务" }];
  for (let i = 0; i < 6; i += 1) {
    specs.push({ type: "assistant/message", toolId: `t${i}` });
    specs.push({ type: "tool/result", toolId: `t${i}`, text: `file-part-${i}-` + "x".repeat(6000) });
  }
  specs.push({ type: "assistant/message", text: "最近的分析结论" });
  specs.push({ type: "user/message", text: "继续修下一个点" });

  let nextSeq = 0;
  const all = [];
  const bySeq = new Map();
  const surfaceNodes = [];
  for (const spec of specs) {
    const seq = nextSeq++;
    let data;
    if (spec.type === "system/message") data = { content: [{ type: "text", text: "你是助手" }] };
    else if (spec.type === "user/message") data = { role: "user", content: [{ type: "text", text: spec.text }], source: { kind: "user" } };
    else if (spec.type === "assistant/message") data = { message: { role: "assistant", content: spec.toolId ? [{ type: "tool-call", id: spec.toolId, name: "read", arguments: "{}" }] : [{ type: "text", text: spec.text }], source: { provider: "p", model: "m" } } };
    else data = { toolCallId: spec.toolId, content: [{ type: "text", text: spec.text }] };
    const ev = { seq, type: spec.type, data };
    all.push(ev);
    bySeq.set(seq, ev);
    surfaceNodes.push(seq);
  }
  const session = {
    id: "hybrid-test-session",
    surface: { nodes: surfaceNodes, replaceGeneration: 0 },
    get seq() { return nextSeq; },
    eventAt(seq) { return bySeq.get(Number(seq)); },
    requestHeader() { return { tools: [], config: { provider: "p", model: "conv" } }; },
    snapshotEvents(from = 0) { return all.filter((e) => e.seq >= from); },
    deriveEventMessage(event) {
      if (event.type === "system/message") return { role: "system", content: event.data.content };
      if (event.type === "user/message") return { role: event.data.role, content: event.data.content, source: event.data.source };
      if (event.type === "assistant/message") return event.data.message;
      if (event.type === "tool/result") return { role: "tool", toolCallId: event.data.toolCallId, content: event.data.content };
      return null;
    },
    append(type, data, options = {}) {
      const event = { seq: nextSeq++, type, data };
      all.push(event);
      bySeq.set(event.seq, event);
      if (options.surfaceOp?.op === "replace") {
        const a = session.surface.nodes.indexOf(options.surfaceOp.startSeq);
        const b = session.surface.nodes.indexOf(options.surfaceOp.endSeq);
        session.surface.nodes.splice(a, b - a + 1, event.seq);
        session.surface.replaceGeneration += 1;
      }
      return event;
    }
  };
  return session;
}

function makeMeter() {
  const price = (m) => Math.max(5, Math.ceil(JSON.stringify(m.content ?? []).length / 4));
  return {
    estimateMessage: price,
    measure(session) {
      const nodes = session.surface.nodes.map((seq) => {
        const msg = session.deriveEventMessage(session.eventAt(seq));
        const t = msg ? price(msg) : 5;
        return { seq, tokens: t, heuristicTokens: t };
      });
      const surfaceTokens = nodes.reduce((s, n) => s + n.tokens, 0);
      return { nodes, surfaceTokens, totalTokens: surfaceTokens + 10 };
    }
  };
}

async function setup(config, compressImpl) {
  const meter = makeMeter();
  const engine = { compactRegion: async () => null, compactIfNeeded: async () => null };
  const fiberCtx = {
    get: (name) => name === "compaction" ? engine : name === "toolResultPruner" ? undefined : undefined,
    llm: { resolveModelInfo: async (p, m) => ({ provider: p, id: m, context: { contextWindow: 200000 }, defaultMaxTokens: 8192 }) }
  };
  const fiber = { uid: 1, entry: { options: { name: "@deepseek-ai/dsh-compaction-basic" } }, ctx: fiberCtx };
  const bindingCtx = {
    ...fiberCtx,
    tokenMeter: meter,
    sessions: { flush: async () => {} },
    get: fiberCtx.get,
    llm: { ...fiberCtx.llm, fileRequestText: () => "[file]" },
    waterfall: (_e, _p, fallback) => fallback()
  };
  const fullBinding = { engine, ctx: bindingCtx };
  const agentSession = makeSession();
  const agent = { session: agentSession, options: { provider: "p", model: "conv" }, status: "idle" };
  const ctx = {
    registry: { values: () => [{ fibers: [fiber] }] },
    tokenMeter: meter,
    sessionProjections: { stateOf: () => undefined },
    llm: bindingCtx.llm,
    on: () => () => {},
    effect: (fn) => { fn(); return () => {}; }
  };
  const controller = new Controller(ctx, { get: () => ({ engine: "hybrid", mode: "direct", enabled: true, foldRetainRatio: 0.2, ...config }) }, undefined);
  controller.binding = () => fullBinding;
  if (compressImpl) controller.compressFn = compressImpl;
  return { controller, agent, session: agentSession, binding: fullBinding };
}

test("hybrid() pre-shortens tool results, keeps retained tail and commits a real model summary", async () => {
  const inputs = [];
  const { controller, agent, session } = await setup(
    { provider: "gp", model: "global-model" },
    async (_ctx, input, _agent, opts) => {
      let maxBlock = 0; for (const m of input.messages) for (const b of m.content ?? []) if (b.type === "text") maxBlock = Math.max(maxBlock, b.text.length);
      inputs.push({ chars: JSON.stringify(input.messages).length, maxBlock, target: opts.target });
      return { summary: [{ type: "text", text: "混合摘要：已完成文件读取，准备修改。" }], provider: opts.target.provider, model: opts.target.model };
    }
  );
  const beforeNonSystem = session.surface.nodes.length - 1;
  const result = await controller.hybrid(agent, new AbortController().signal, "cmd-h", { idle: true, origin: "manual" });

  assert.equal(inputs.length, 1, "one summarizer call committed");
  assert.ok(inputs[0].maxBlock <= LIMITS.thresholdChars && inputs[0].chars < 20000, `tool results pre-shortened before model call (maxBlock=${inputs[0].maxBlock}, chars=${inputs[0].chars})`);
  assert.deepEqual(inputs[0].target, { provider: "gp", model: "global-model" });
  assert.ok(result.shadowedSeqs.length < beforeNonSystem, "recent tail retained outside folded span");
  assert.ok(session.surface.nodes.includes(0) && session.surface.nodes.includes(result.summarySeq + 1), "system head + checkpoint user/message node on surface");
  assert.ok(session.surface.nodes.some((seq) => seq > 0 && seq < result.startSeq), "original recent nodes kept verbatim after checkpoint");
  assert.equal(controller.job(agent).view.phase, "done");
});

test("hybrid() falls back to conversation model when global compression model is empty", async () => {
  let usedTarget;
  const { controller, agent } = await setup(
    { provider: "", model: "" },
    async (_ctx, _input, _agent, opts) => {
      usedTarget = opts.target;
      return { summary: [{ type: "text", text: "摘要" }], provider: opts.target.provider, model: opts.target.model };
    }
  );
  await controller.hybrid(agent, new AbortController().signal, undefined, { idle: true, origin: "auto" });
  assert.equal(usedTarget.provider, "p");
  assert.equal(usedTarget.model, "conv");
});

test("mechanical() honors foldRetainRatio instead of retaining zero tail", async () => {
  const { controller, agent, session } = await setup({ foldRetainRatio: 0.25, engine: "ledger" });
  const before = session.surface.nodes.length;
  const result = await controller.mechanical(agent, new AbortController().signal, undefined, { owner: null, replaced: false });
  assert.ok(result.shadowedSeqs.length < before - 2, "fold must leave a non-empty verbatim tail outside replaced span");
});

test("rescue() model path runs through upgraded 0.4 compactSurfaceRegion cleanly", async () => {
  const { controller, agent, binding } = await setup(
    { provider: "gp", model: "global-model" },
    async (_ctx, _input, _agent, opts) => ({ summary: [{ type: "text", text: "模型救援摘要" }], provider: opts.target.provider, model: opts.target.model })
  );
  const result = await controller.rescue(agent, binding, { provider: "gp", model: "global-model" }, new AbortController().signal, true, undefined, "cmd-r", undefined, "manual");
  const summaryEvent = agent.session.eventAt(result.summarySeq);
  assert.equal(summaryEvent.data.provider, "gp");
  assert.equal(summaryEvent.data.model, "global-model");
  assert.ok(controller.job(agent).view.afterTokens < controller.job(agent).view.beforeTokens);
});

test("hybrid() failure is counted in modelFailures consistently with rescue()", async () => {
  const { hookStats } = await import("./ledger/hook.js");
  const before = hookStats().modelFailures;
  const { controller, agent } = await setup(
    { provider: "gp", model: "global-model" },
    async () => { throw new Error("压缩输出未完整结束：max-tokens"); }
  );
  await assert.rejects(
    controller.hybrid(agent, new AbortController().signal, "cmd-fail", { idle: true, origin: "manual" }),
    (err) => { let e = err; while (e) { if (/max-tokens/.test(String(e.message))) return true; e = e.cause; } return false; }
  );
  assert.equal(hookStats().modelFailures - before, 1, "a failed hybrid attempt spent model requests and must be counted once");
});

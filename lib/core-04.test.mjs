import test from "node:test";
import assert from "node:assert/strict";
import { compactSurfaceRegion, SummaryTooLargeError, fallbackShorten } from "./compact-core.js";

/** Minimal surface-backed session faithful to the append + surfaceOp protocol. */
function makeSession(nodes) {
  const events = new Map();
  const all = [];
  let maxSeq = -1;
  for (const n of nodes) {
    const data = { ...n.data };
    if (n.type === "assistant/message" && !data.message) {
      data.message = n.message ?? { role: "assistant", content: [{ type: "text", text: "ok" }], source: { kind: "model" } };
    }
    const event = { seq: n.seq, type: n.type, data };
    events.set(n.seq, event);
    all.push(event);
    if (n.seq > maxSeq) maxSeq = n.seq;
  }
  const nextSeqStart = maxSeq + 1;
  let nextSeq = nextSeqStart;
  const session = {
    surface: { nodes: nodes.map((n) => n.seq), replaceGeneration: 0 },
    get seq() { return nextSeq; },
    eventAt(seq) { return events.get(Number(seq)); },
    requestHeader() { return { tools: [], config: { provider: "p", model: "m" } }; },
    snapshotEvents(from = 0) { return all.filter((e) => e.seq >= from); },
    deriveEventMessage(event) {
      if (event.type === "system/message") return { role: "system", content: event.data.content ?? [{ type: "text", text: "system" }] };
      if (event.type === "user/message") return { role: "user", content: event.data.content, source: event.data.source ?? { kind: "user" } };
      if (event.type === "assistant/message") return event.data.message;
      if (event.type === "tool/result") return { role: "tool", toolCallId: event.data.toolCallId ?? "t1", content: event.data.content };
      return null;
    },
    append(type, data, options = {}) {
      const event = { seq: nextSeq++, type, data };
      events.set(event.seq, event);
      all.push(event);
      if (options.surfaceOp?.op === "replace") {
        const startIdx = session.surface.nodes.indexOf(options.surfaceOp.startSeq);
        const endIdx = session.surface.nodes.indexOf(options.surfaceOp.endSeq);
        session.surface.nodes.splice(startIdx, endIdx - startIdx + 1, event.seq);
        session.surface.replaceGeneration += 1;
      }
      return event;
    }
  };
  return session;
}

function makeMeter() {
  const price = (m) => Math.ceil(JSON.stringify(m.content ?? []).length / 4);
  return {
    estimateMessage: price,
    measure(session) {
      const nodes = session.surface.nodes.map((seq) => {
        const m = session.deriveEventMessage(session.eventAt(seq));
        const tokens = m ? Math.max(20, price(m)) : 5;
        return { seq, tokens, heuristicTokens: tokens };
      });
      const surfaceTokens = nodes.reduce((s, n) => s + n.tokens, 0);
      return { nodes, surfaceTokens, totalTokens: surfaceTokens + 10 };
    }
  };
}

const LIMITS = { thresholdChars: 2048, headChars: 1536, tailChars: 448 };

test("0.4 initialCompaction shortens tool results before the very first model call and commits official markers", async () => {
  const longText = "A".repeat(6000);
  const session = makeSession([
    { seq: 0, type: "system/message" },
    { seq: 1, type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "请帮我排查" }] } },
    { seq: 2, type: "assistant/message", message: { role: "assistant", content: [{ type: "tool-call", id: "t1", name: "read", arguments: "{}" }], source: { kind: "model" } } },
    { seq: 3, type: "tool/result", data: { toolCallId: "t1", content: [{ type: "text", text: longText }] } },
    { seq: 4, type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "最新一条保留" }] } }
  ]);
  let sawChars = 0;
  const result = await compactSurfaceRegion({
    meter: makeMeter(),
    shorten: fallbackShorten,
    summarize: async (input) => {
      for (const m of input.messages) {
        for (const b of m.content ?? []) if (b.type === "text") sawChars = Math.max(sawChars, b.text.length);
      }
      return { summary: [{ type: "text", text: "摘要" }], provider: "p", model: "m" };
    },
    recover: () => false
  }, session, 1, 3, { session }, {
    owner: null,
    stability: "selected-span",
    initialCompaction: { toolResultLimits: LIMITS },
    toolResultLimits: LIMITS,
    quoteTokens: 0,
    maxSummaryOmissions: 3
  }, new AbortController().signal);

  assert.ok(sawChars <= LIMITS.thresholdChars, `tool result should be shortened before first call, saw ${sawChars}`);
  assert.equal(result.shadowedSeqs.length, 3);
  const tail = session.snapshotEvents(5).map((e) => e.type);
  assert.deepEqual(tail, ["compaction/start", "compaction/summary", "user/message", "compaction/end"]);
  assert.equal(session.surface.nodes.length, 3, "system head, new checkpoint and retained tail remain");
  assert.equal(session.surface.nodes[0], 0);
  assert.equal(session.surface.nodes[2], 4);
});

test("0.4 summarizeCompaction recovers from SummaryTooLargeError and commits smaller input on retry", async () => {
  const session = makeSession([
    { seq: 0, type: "system/message" },
    { seq: 1, type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "X".repeat(3000) }] } },
    { seq: 2, type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "Y".repeat(3000) }] } },
    { seq: 3, type: "user/message", data: { source: { kind: "user" }, content: [{ type: "text", text: "Z".repeat(3000) }] } }
  ]);
  let calls = 0;
  let firstLen = 0;
  let lastLen = 0;
  const result = await compactSurfaceRegion({
    meter: makeMeter(),
    shorten: fallbackShorten,
    summarize: async (input) => {
      calls += 1;
      const size = input.inputTokens ?? JSON.stringify(input).length;
      if (calls === 1) firstLen = size;
      lastLen = size;
      if (size > 1800) throw new SummaryTooLargeError("input too large", 1800);
      return { summary: [{ type: "text", text: "紧凑摘要" }], provider: "p", model: "m" };
    },
    recover: () => false
  }, session, 1, 3, { session }, {
    owner: null,
    stability: "selected-span",
    quoteTokens: 0,
    maxSummaryOmissions: 3,
    toolResultLimits: LIMITS
  }, new AbortController().signal);

  assert.ok(calls >= 2, "retried after SummaryTooLargeError");
  assert.ok(lastLen < firstLen, `retry input must shrink (${firstLen} -> ${lastLen})`);
  assert.ok(result.summarySeq > 0);
  const summaryEvent = session.eventAt(result.summarySeq);
  assert.ok(Array.isArray(summaryEvent.data.omittedSeqs) && summaryEvent.data.omittedSeqs.length >= 1, "omittedSeqs recorded in 0.4 format");
});

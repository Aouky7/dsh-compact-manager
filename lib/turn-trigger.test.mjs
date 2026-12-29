import test from "node:test";
import assert from "node:assert/strict";
import { createRequestTrigger, foldCalls } from "./turn-trigger.js";

const log = (events, id = "s1") => ({ id, seq: events.length, snapshotEvents: () => events });

/** One turn carrying `n` model requests — the shape a tool-heavy turn has. */
const step = (n) => Array.from({ length: n }, (_, i) => ({ type: "assistant/message", seq: i }));
const header = (model, provider = "custom-127-0-0-1") => ({
  type: "request/header",
  data: { header: { config: { provider, model } } }
});

function harness({ limit = 90, on = true } = {}) {
  const calls = [];
  const job = {};
  const controller = { job: () => job, request: (...args) => calls.push(args) };
  const settings = { get: () => ({ turnTrigger: on, callLimit: limit }) };
  let clock = 1_000;
  const trigger = createRequestTrigger({ settings, controller, now: () => clock });
  return { trigger, calls, job, settings, controller, tick: (ms) => { clock += ms; } };
}

test("counts model requests, not turns", () => {
  const events = [...step(30), { type: "turn/end" }, ...step(45), { type: "turn/end" }];
  assert.equal(foldCalls(log(events)).calls, 75);
});

test("a successful compaction resets the count, a failed one does not", () => {
  const base = step(40);
  assert.equal(foldCalls(log([...base, { type: "compaction/end", data: {} }])).calls, 0);
  assert.equal(foldCalls(log([...base, { type: "compaction/end", data: { error: "x" } }])).calls, 40);
});

test("switching channel resets the count", () => {
  const events = [header("gpt-6.1-sol/星驰"), ...step(60), header("glm-5.4/国内"), ...step(5)];
  const folded = foldCalls(log(events));
  assert.equal(folded.calls, 5);
  assert.equal(folded.channel, "custom-127-0-0-1/glm-5.4/国内");
});

test("an unreadable log is unknown, never zero", () => {
  const folded = foldCalls({ snapshotEvents() { throw new Error("no log"); } });
  assert.equal(folded.ok, false);
});

test("below the line nothing is injected", () => {
  const { trigger, calls } = harness();
  const verdict = trigger.maybe({ session: log(step(89)) });
  assert.equal(verdict.fired, false);
  assert.equal(verdict.reason, "below");
  assert.equal(verdict.remaining, 1);
  assert.deepEqual(calls, []);
});

test("at the line one compaction is injected through the button queue", () => {
  const { trigger, calls } = harness();
  const verdict = trigger.maybe({ session: log(step(90)) });
  assert.equal(verdict.fired, true);
  assert.equal(verdict.calls, 90);
  assert.deepEqual(calls, [["s1", "configured", undefined, "request-auto", "auto"]]);
});

test("the injected run follows the configured engine and counts as automatic", () => {
  const { trigger, calls, controller } = harness();
  controller.chooseFor = () => "ledger";
  assert.equal(trigger.maybe({ session: log(step(90)) }).fired, true);
  assert.deepEqual(calls, [["s1", "configured", "ledger", "request-auto", "auto"]]);
});

test("a stuck session that only ran two turns still reaches the line", () => {
  // The regression this unit change fixes: 122 served requests across 2 turns.
  const events = [...step(61), { type: "turn/end" }, ...step(61), { type: "turn/end" }];
  const { trigger } = harness();
  const verdict = trigger.maybe({ session: log(events) });
  assert.equal(verdict.fired, true);
  assert.equal(verdict.calls, 122);
});

test("the same count is not re-injected while the count stays put", () => {
  const { trigger, calls, tick } = harness();
  const s = log(step(90));
  assert.equal(trigger.maybe({ session: s }).fired, true);
  tick(1_000);
  assert.equal(trigger.maybe({ session: s }).reason, "backoff");
  assert.equal(calls.length, 1);
});

test("a successful compaction resets the count and clears the backoff", () => {
  const { trigger, calls, tick } = harness();
  trigger.maybe({ session: log(step(90)) });
  tick(1_000);
  const after = log([...step(90), { type: "compaction/end", data: {} }]);
  assert.equal(trigger.maybe({ session: after }).reason, "below");
  const refilled = log([...step(90), { type: "compaction/end", data: {} }, ...step(90)]);
  assert.equal(trigger.maybe({ session: refilled }).fired, true);
  assert.equal(calls.length, 2);
});

test("a blocked job keeps retrying instead of deadlocking", () => {
  // The bug this covers: `blocked` is only cleared by `request()`, so a trigger
  // that skips on `blocked` can never clear it — one failed compaction froze the
  // whole feature while the count stayed above the line.
  const { trigger, calls, job, tick } = harness();
  const s = log(step(95));
  assert.equal(trigger.maybe({ session: s }).fired, true);
  job.blocked = true;
  tick(1_000);
  assert.equal(trigger.maybe({ session: s }).reason, "blocked");
  tick(11 * 60_000);
  assert.equal(trigger.maybe({ session: s }).fired, true);
  assert.equal(calls.length, 2);
});

test("the last verdict is kept for the panel", () => {
  const { trigger } = harness();
  trigger.maybe({ session: log(step(10)) });
  assert.equal(trigger.verdict("s1").reason, "below");
  trigger.maybe({ session: log(step(95)) });
  assert.equal(trigger.verdict("s1").fired, true);
});

test("a failed run keeps the backoff instead of retrying every request", () => {
  const { trigger, calls, job, tick } = harness();
  const s = log(step(90));
  trigger.maybe({ session: s });
  job.blocked = true;
  tick(60_000);
  assert.equal(trigger.maybe({ session: s }).reason, "blocked");
  tick(60_000);
  assert.equal(trigger.maybe({ session: s }).reason, "blocked");
  assert.equal(calls.length, 1);
});

test("an in-flight compaction is left alone", () => {
  const { trigger, calls, job } = harness();
  job.abort = { abort() {} };
  assert.equal(trigger.maybe({ session: log(step(95)) }).reason, "busy");
  assert.equal(calls.length, 0);
});

test("a queued official-summarizer leg counts as busy", () => {
  const { trigger, calls, job } = harness();
  job.pendingOfficial = true;
  assert.equal(trigger.maybe({ session: log(step(95)) }).reason, "busy");
  assert.equal(calls.length, 0);
});

test("turning the trigger off stops it without touching the count", () => {
  const { trigger, calls } = harness({ on: false });
  const verdict = trigger.maybe({ session: log(step(120)) });
  assert.equal(verdict.fired, false);
  assert.equal(verdict.reason, "off");
  assert.equal(calls.length, 0);
});

test("a refused injection backs off instead of throwing", () => {
  const { trigger, controller } = harness();
  controller.request = () => { throw new Error("当前会话的官方 Compact 后端未就绪"); };
  const s = log(step(90));
  assert.equal(trigger.maybe({ session: s }).reason, "error");
  assert.equal(trigger.maybe({ session: s }).reason, "backoff");
});

test("a cancelled or interrupted compaction clears the 10-minute cooldown immediately", () => {
  const { trigger, calls, job } = harness();
  const s = log(step(91));
  assert.equal(trigger.maybe({ session: s }).fired, true);
  assert.equal(trigger.maybe({ session: s }).reason, "backoff");
  // Simulate controller recording an abort/cancel of the queued/running run.
  job.cancelSeq = (job.cancelSeq ?? 0) + 1;
  const again = trigger.maybe({ session: s });
  assert.equal(again.fired, true, "cancelled run must not stay behind the 10-minute backoff");
  assert.equal(calls.length, 2);
  // With no further cancel, the newly armed cooldown still applies.
  assert.equal(trigger.maybe({ session: s }).reason, "backoff");
  assert.equal(calls.length, 2);
});

test("a genuine model failure keeps the cooldown even across cancelSeq initialisation", () => {
  const { trigger, calls, job } = harness();
  job.cancelSeq = 0;
  const s = log(step(90));
  trigger.maybe({ session: s });
  job.blocked = true; // fail(job, error) sets blocked = true on real failures
  assert.equal(trigger.maybe({ session: s }).reason, "blocked");
  assert.equal(calls.length, 1);
});

test("the fold is memoised while the log is unchanged", () => {
  let reads = 0;
  const s = { id: "s1", seq: 1, snapshotEvents() { reads += 1; return step(90); } };
  const { trigger } = harness();
  trigger.inspect(s);
  trigger.inspect(s);
  assert.equal(reads, 1);
});

// `agent/pre-step` is a waterfall. A handler that forgets `next()` replaces the
// chain's result with `undefined`, and the engine then reads `.kind` off it and
// fails the turn in 0.1s without ever calling the model. That shipped once.
test("every agent/pre-step handler passes the waterfall along", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./index.js", import.meta.url), "utf8");
  const starts = [...source.matchAll(/ctx\.on\(\s*"agent\/pre-step"/g)].map((m) => m.index);
  assert.ok(starts.length >= 2, `expected the trigger and ingress handlers, found ${starts.length}`);
  for (const start of starts) {
    const window = source.slice(start, start + 3000);
    assert.match(window, /\bnext\s*\(/, `handler at offset ${start} never calls next()`);
  }
});

test("compaction survives a stream that ends without a finish chunk", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("./compact-core.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /assembler\.finish\.kind/, "assembler.finish is undefined when the stream ends early");
});

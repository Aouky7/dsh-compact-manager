import test from "node:test";
import assert from "node:assert/strict";
import { compress } from "./compact-core.js";
import { hookStats } from "./ledger/hook.js";

function makeCtx(streamImpl, windowTokens = 1048576) {
  return {
    llm: {
      resolveModelInfo: async (provider, model) => ({
        provider,
        id: model,
        context: { contextWindow: windowTokens },
        defaultMaxTokens: 131072,
        reasoning: { efforts: [{ id: "low" }, { id: "medium" }, { id: "high" }] }
      }),
      stream: streamImpl
    }
  };
}

function textStream(text, finishKind = "stop") {
  return (async function* () {
    if (text) {
      yield { type: "text-delta", index: 0, text };
      yield { type: "block-end", index: 0, block: { type: "text", text } };
    }
    yield { type: "finish", reason: { kind: finishKind } };
  })();
}

const smallInput = { messages: [{ role: "user", content: [{ type: "text", text: "执行了代码修改、阅读文件和单元测试，并记录了详细过程。".repeat(800) }] }] };
const targetHigh = { provider: "y", model: "glm-cap-unique", reasoningEffort: "high" };

test("high reasoning effort receives an output budget with reasoning headroom (not 8192)", async () => {
  const calls = [];
  const ctx = makeCtx((req) => {
    calls.push({ maxTokens: req.maxTokens, effort: req.reasoningEffort });
    return textStream("目标与进展检查点摘要。".repeat(100));
  });
  const result = await compress(ctx, smallInput, { session: { id: "s1" } }, {
    target: { ...targetHigh, model: targetHigh.model + "-r" }, signal: new AbortController().signal, progress: () => {}
  });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].maxTokens >= 24000, `high reasoning needs >8K output budget, got ${calls[0].maxTokens}`);
  assert.equal(result.provider, "y");
});

test("a max-tokens truncation retries once with relaxed effort / larger cap instead of failing immediately", async () => {
  const calls = [];
  let first = true;
  const ctx = makeCtx((req) => {
    calls.push({ maxTokens: req.maxTokens, effort: req.reasoningEffort });
    if (first) {
      first = false;
      return textStream("写了一半被截断", "max-tokens");
    }
    return textStream("自愈后完整生成的压缩摘要正文。".repeat(80));
  });
  const result = await compress(ctx, smallInput, { session: { id: "s2" } }, {
    target: { ...targetHigh, model: "glm-chunk-unique" }, signal: new AbortController().signal, progress: () => {}
  });
  assert.ok(result.summary[0].text.length > 20, "summary recovered after max-tokens retry");
  assert.equal(calls.length, 2, "exactly one self-healing retry before giving up on chunk");
  assert.ok(calls[1].maxTokens > calls[0].maxTokens, "retry requests a larger output cap");
  assert.equal(calls[1].effort, "low", "retry relaxes reasoning effort to low when model supports it");
});

test("persistent max-tokens falls back to splitting input and merging sub-chunks", async () => {
  const calls = [];
  // Truncate requests whose prompt is still very large, succeed on smaller pieces.
  const ctx = makeCtx((req) => {
    const len = req.messages[0].content[0].text.length;
    calls.push(len);
    if (len > 3500) return textStream("截断", "max-tokens");
    return textStream("子段要点：保留了关键事实与决定。".repeat(40));
  });
  const bigText = "步骤记录：读取并修改文件。".repeat(4000); // ~48KB text -> tokenEstimate > 40K
  const input = { messages: [{ role: "user", content: [{ type: "text", text: bigText }] }] };
  const result = await compress(ctx, input, { session: { id: "s3" } }, {
    target: { ...targetHigh, model: "glm-split-unique" }, signal: new AbortController().signal, chunkInputBudget: 20000, progress: () => {}
  });
  assert.ok(result.summary[0].text.includes("子段要点"), "split summaries merged into final checkpoint");
  assert.ok(calls.length >= 3, "split into multiple smaller model calls");
});

test("chunk input budget caps single-request input size on a 1M-context model", async () => {
  const prompts = [];
  const ctx = makeCtx((req) => {
    prompts.push(req.messages[0].content[0].text.length);
    return textStream("分块合并摘要要点。".repeat(60));
  });
  // 300k Chinese chars: well under old ~880K estimated budget -> old code sent ONE giant prompt.
  const input = { messages: [{ role: "user", content: [{ type: "text", text: "详细对话记录内容片段。".repeat(25000) }] }] };
  await compress(ctx, input, { session: { id: "s4" } }, {
    target: { ...targetHigh, model: "glm-chunk-unique" }, signal: new AbortController().signal, progress: () => {}
  });
  const maxPrompt = Math.max(...prompts);
  assert.ok(prompts.length > 2, `1M window must still split oversized chunks (calls=${prompts.length})`);
  assert.ok(maxPrompt < 400000, `no single million-character chunk (maxPromptChars=${maxPrompt})`);
});

test("Chinese summary of normal length is not falsely rejected by inflated tokenEstimate", async () => {
  // 5,800 mostly-CJK characters: real tokens ~3,900, well under hardLimit 8192;
  // old estimator (2 tokens/CJK char) counted ~11,600 and threw 摘要超出目标模型的可用空间.
  const chineseSummary = "已完成核心模块重构并补充测试，下一步检查兼容性。".repeat(200); // 5000 chars
  const ctx = makeCtx(() => textStream(chineseSummary));
  const result = await compress(ctx, smallInput, { session: { id: "s5" } }, {
    target: { provider: "y", model: "glm-cjk-unique", reasoningEffort: "low" },
    signal: new AbortController().signal,
    summaryBudget: 5000,
    maxSummaryTokens: 8192,
    progress: () => {}
  });
  assert.equal(result.summary[0].text, chineseSummary);
});

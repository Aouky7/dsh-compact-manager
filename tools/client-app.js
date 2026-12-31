/**
 * Conversation popup footer: one anchor, two manual buttons.
 *
 * The native context popup gets a footer holding both manual paths, so the fold
 * is not a separate control with its own placement and its own confirmation:
 *
 *   [ 手动模型压缩 ]      ← model path (existing behaviour, unchanged)
 *   [ 手动机械压缩 ]      ← local fold: no model, no tokens
 *
 * The native context ring keeps its pressure meter and its status animation, but
 * the long-press shortcut is gone: a 650 ms hold used to fire the model path from
 * a control whose whole job is showing the context breakdown, which is not a
 * gesture anyone could discover and it bypassed the fold's confirmation step.
 * The ring now only opens the panel, as it does natively.
 */

const PACKAGE = "dsh-compact-manager";
const ENDPOINT = "/api/dsh-compact-manager/v1";
/** How long an armed confirmation stays armed before it decays back to idle. */
const ARM_MS = 4000;

const h = React.createElement;

/** JSON helper over the plugin's own HTTP route. */
async function api(params = "", data, signal) {
  const response = await fetch(ENDPOINT + params, {
    credentials: "same-origin",
    signal,
    ...(data ? {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data)
    } : {})
  });
  const text = await response.text();
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`压缩服务暂未就绪（HTTP ${response.status}），请稍后重试。`);
  }
  if (!response.ok) throw new Error(value.error ?? `HTTP ${response.status}`);
  return value;
}

// ---------------------------------------------------------------------------
// Conversation popup
// ---------------------------------------------------------------------------

/**
 * Zero-layout anchor that scopes the native ring gesture, its status animation
 * and the popup footer. The ring, the meter and the footer are all owned by the
 * harness DOM, so this component keeps a portal target instead of rendering the
 * popup itself.
 */
function PopupBridge({ sessionId }) {
  const anchor = React.useRef(null);
  const [footer, setFooter] = React.useState(null);
  const [state, setState] = React.useState(undefined);
  const [error, setError] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const posting = React.useRef(false);
  const act = React.useRef(async () => {});
  const latest = React.useRef(undefined);
  const syncMeter = React.useRef(() => {});

  React.useEffect(() => {
    const abort = new AbortController();
    let timer;
    let revision = 0;
    let connectionError = "";
    setState(undefined);
    latest.current = undefined;
    setError("");
    setSending(false);
    posting.current = false;
    const update = (value) => {
      latest.current = value;
      setState(value);
      syncMeter.current();
    };
    act.current = async (action) => {
      if (posting.current || abort.signal.aborted) return;
      posting.current = true;
      revision++;
      setSending(true);
      setError("");
      syncMeter.current();
      try {
        const value = await api("", { action, sessionId }, abort.signal);
        // POST acknowledges a job without remeasuring context. Keep the last
        // same-session reading until GET replaces it, avoiding an 8M flash.
        if (!abort.signal.aborted) update({ ...value, context: value.context ?? latest.current?.context });
      } catch (error) {
        if (!abort.signal.aborted) setError(error instanceof Error ? error.message : String(error));
      } finally {
        if (!abort.signal.aborted) {
          posting.current = false;
          revision++;
          setSending(false);
          syncMeter.current();
        }
      }
    };
    const poll = async () => {
      const started = revision;
      try {
        const value = await api(`?sessionId=${encodeURIComponent(sessionId)}`, undefined, abort.signal);
        if (!abort.signal.aborted && started === revision && !posting.current) {
          update(value);
          const previous = connectionError;
          setError((current) => (current === previous ? "" : current));
          connectionError = "";
        }
      } catch (error) {
        if (!abort.signal.aborted) {
          connectionError = error instanceof Error ? error.message : String(error);
          setError(connectionError);
        }
      }
      if (!abort.signal.aborted) timer = setTimeout(poll, 1000);
    };
    void poll();
    return () => {
      abort.abort();
      clearTimeout(timer);
      act.current = async () => {};
    };
  }, [sessionId]);

  React.useEffect(() => {
    const root = anchor.current && contextRoot(anchor.current);
    if (!root) return;
    let owned = null;
    let observedPanel;
    const meter = new MeterBridge();
    let control;
    const observeOptions = {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["aria-expanded", "aria-label", "aria-describedby", "stroke-dasharray", "style"]
    };
    const sync = () => {
      const ring = contextRing(root);
      const panel = contextPanel(ring);
      if (panel !== observedPanel) {
        panelObserver.disconnect();
        observedPanel = panel;
        if (panel) panelObserver.observe(panel, observeOptions);
      }
      meter.apply(ring, latest.current?.context);
      if (control?.button !== ring) {
        control?.destroy();
        control = ring ? new RingControl(ring) : undefined;
      }
      control?.update(posting.current ? "sending" : latest.current?.job.phase ?? "idle");
      if (owned && owned.parentElement === panel) {
        // The optional breakdown can arrive after the portal footer. React
        // appends its new rows last; keep our action beneath those native rows.
        if (panel && panel.lastElementChild !== owned) panel.append(owned);
        return;
      }
      owned?.remove();
      owned = null;
      if (panel && !panel.querySelector("[data-compact-saviour]")) {
        owned = document.createElement("div");
        owned.dataset.compactSaviour = "footer";
        owned.className = "dsh-cs-footer";
        panel.append(owned);
      }
      setFooter(owned);
    };
    const observer = new MutationObserver(sync);
    const panelObserver = new MutationObserver(sync);
    const portals = new MutationObserver(sync);
    observer.observe(root, observeOptions);
    // Only direct body children, not the streaming transcript subtree.
    portals.observe(root.ownerDocument.body, { childList: true });
    syncMeter.current = sync;
    sync();
    return () => {
      syncMeter.current = () => {};
      observer.disconnect();
      portals.disconnect();
      panelObserver.disconnect();
      control?.destroy();
      meter.restore();
      owned?.remove();
    };
  }, [sessionId]);

  return h(React.Fragment, null,
    h("span", { ref: anchor, style: { display: "none" }, "aria-hidden": "true" }),
    footer ? react_dom.createPortal(
      h(CompactFooter, { state, sending, error, act: (action) => act.current(action) }),
      footer
    ) : null
  );
}

/**
 * The two manual buttons and the job status.
 *
 * Both buttons read the same `job` shape from the Host; they differ only in the
 * action they post and the copy they show, so one component renders both instead
 * of duplicating the progress/error/label logic.
 */
function CompactFooter({ state, sending, error, act }) {
  const job = state?.job;
  const active = job?.phase === "queued" || job?.phase === "running";
  const current = job?.current;
  const busy = sending || active;
  const running = !sending && job?.phase === "running";
  const stage = job?.message.includes("合并摘要") ? "merge" : "compress";
  const mechanical = typeof job?.message === "string" && job.message.includes("折页");
  const engine = state?.engine;
  // The rotating waiting copy narrates a model call. A fold is a local rewrite
  // with no stages to report, so cycling phrases over it would promise progress
  // that is not happening; it keeps the static label and the shimmer only.
  const animating = running && !mechanical;
  const label = sending
    ? "正在提交"
    : job?.phase === "queued"
      ? "等待当前步骤结束"
      : job?.phase === "running"
        ? mechanical
          ? "正在折页"
          : stage === "merge" ? "正在合并摘要" : "正在压缩"
        : "手动模型压缩";
  const progress = !sending && job?.phase === "running" && Number.isInteger(job.completed) && Number.isInteger(job.total)
    && job.total > 1 && job.completed >= 0 && job.completed <= job.total
    ? { done: job.completed, total: job.total }
    : null;
  const noModel = state && !state.config?.model;

  // The fold discards detail irreversibly, so it can require a second click. The
  // arming resets on its own: an armed button left alone must not stay primed for
  // a click the user has forgotten about.
  const [armed, setArmed] = React.useState(false);
  const confirmFold = state?.config?.confirmFold !== false;
  const armedAt = React.useRef(0);
  React.useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  // A new job (or a different session's state) disarms the pending confirmation.
  React.useEffect(() => { setArmed(false); }, [job?.phase]);
  const foldLabel = armed ? "再点一次确认折页" : busy && mechanical ? "正在折页" : "手动机械压缩";
  const onFold = () => {
    if (sending || active) return;
    if (confirmFold && !armed) {
      armedAt.current = Date.now();
      setArmed(true);
      return;
    }
    setArmed(false);
    void act("mechanical");
  };

  return h("div", { className: "dsh-cs-content", "data-phase": sending ? "sending" : job?.phase ?? "idle" },
    h("button", {
      className: "dsh-cs-button dsh-cs-primary dsh-cs-compact",
      type: "button",
      "aria-label": progress ? `${label} ${progress.done}/${progress.total}` : label,
      disabled: sending || !state?.available || active,
      "data-progress": progress ? "1" : undefined,
      onClick: () => void act("configured")
    },
      progress ? h("span", {
        className: "dsh-cs-bar",
        "aria-hidden": "true",
        style: { "--dsh-cs-fill": `${Math.round((progress.done / progress.total) * 100)}%` }
      }) : null,
      h("span", { className: "dsh-cs-button-status", "aria-hidden": "true" },
        animating ? h(WaitingCopy, { key: stage, stage }) : h("span", { className: "dsh-cs-label" }, label + (busy ? "…" : "")),
        progress ? h("span", { className: "dsh-cs-progress" }, ` ${progress.done}/${progress.total}`) : null
      ),
      h("span", { className: "dsh-cs-sr-status", role: "status", "aria-live": "polite", "aria-atomic": "true" },
        label + (progress ? ` ${progress.done}/${progress.total}` : ""))
    ),
    // Second manual action: local mechanical fold. It is deliberately available
    // even when no model is configured, because that is exactly the case where a
    // local fold is the only way to shrink history at all.
    h("button", {
      className: "dsh-cs-button dsh-cs-compact dsh-cs-ledger",
      type: "button",
      "aria-label": foldLabel,
      disabled: sending || active,
      "data-armed": armed ? "1" : undefined,
      // Marks this button as the job that is running, so the stylesheet can tint
      // it without also lighting up the model button.
      "data-fold": mechanical && job?.phase === "running" ? "1" : undefined,
      title: armed
        ? "再点一次把旧历史换成短卡，不可恢复"
        : "机械折页：把旧历史换成短卡，不调模型，不花 token" + (confirmFold ? "（需再点一次确认）" : ""),
      onClick: onFold
    },
      h("span", { className: "dsh-cs-button-status", "aria-hidden": "true" },
        h("span", { className: "dsh-cs-label" }, foldLabel)
      ),
      h("span", { className: "dsh-cs-sr-status", role: "status", "aria-live": "polite" }, foldLabel)
    ),
    armed ? h("div", { className: "dsh-cs-status", role: "status" }, "这会把旧历史换成短卡，不可恢复。再点一次确认。") : null,

    !busy && job?.message ? h("div", { className: "dsh-cs-status dsh-cs-job-status", role: "status" },
      h("span", null, job.message,
        job.phase === "done" && job.beforeTokens !== undefined && job.afterTokens !== undefined
          ? ` ${Math.round(job.beforeTokens / 1000)}K → ${Math.round(job.afterTokens / 1000)}K`
          : "")) : null,
    state?.context?.corrected ? h("div", { className: "dsh-cs-status" },
      state.context.reason === "invalid-usage"
        ? "已排除异常历史用量，当前按消息和工具估算。"
        : "已按新模型的上下文容量重新估算。") : null,
    error ? h("div", { className: "dsh-cs-error", role: "alert" }, error) : null,
    // The model button names the model path, so it never folds and this warning is
    // about the *official* fallback that takes over when no model is configured.
    // The old condition also required `engine !== "ledger"`, but `engine` is
    // `chooseFor`'s answer — already `ledger` in exactly the case that needed the
    // warning — so it could never render.
    state && noModel
      ? h("div", { className: "dsh-cs-status" }, engine === "ledger"
          ? "未选择压缩模型，且压缩引擎为「机械」：自动压缩会做本地折页。上面的「手动模型压缩」仍会走官方摘要器。"
          : "未选择压缩模型：「手动模型压缩」会走官方摘要器（用当前对话的模型）。官方失败后没有救援模型可接手，届时会提示你选择压缩模型。")
      : null,
    state && !state.available ? h("div", { className: "dsh-cs-status" }, "当前会话的 Compact 后端尚未就绪。") : null,
    job?.phase === "failed" ? h("div", { className: "dsh-cs-actions" },
      h("button", { className: "dsh-cs-button", disabled: sending, onClick: () => void act("configured") }, "重试压缩模型"),
      current ? h("button", { className: "dsh-cs-button", disabled: sending, onClick: () => void act("current") },
        `本次使用 ${current.model} · ${current.reasoningEffort || "默认推理"}`) : null
    ) : null,
    active || job?.phase === "failed"
      ? h("button", { className: "dsh-cs-button", disabled: sending, onClick: () => void act("cancel") }, "取消")
      : null
  );
}

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------

/**
 * The compaction mark: DeepSeek Harness's own `IconCompactOutline`.
 *
 * Taken verbatim from `@deepseek-ai/dsh-client-ui-primitives` (`lib/index.js`,
 * `IconCompactOutlineArtwork`) rather than redrawn. Using the official artwork
 * means the settings title cannot drift from the rest of the app when the icon
 * set is revised, and it needs no style judgement: the 16-unit canvas, the 1-px
 * regular stroke, `currentColor` and the 0.35-opacity backing ring are all the
 * package's own choices.
 *
 * Two things to know about this glyph:
 *
 * 1. It is a progress ring — a faint full circle plus a three-quarter arc — not a
 *    schematic of squeezing. That is what the official icon looks like, and it
 *    reads as "work in progress", which is what a compaction is.
 * 2. It carries no `fill` parameter. The previous hand-drawn mark filled itself
 *    from the bottom to show how far a fold had got; the official artwork has no
 *    such notch, so progress is shown by the component's own animation instead.
 */
function FoldBoltIcon(props) {
  // The settings nav hands its icon slot a `size` (16 there); every other caller
  // draws it at the title size, so 16 stays the default.
  const size = props?.size ?? 16;
  return h("svg", {
    viewBox: "0 0 16 16",
    width: size,
    height: size,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true"
  },
    h("path", {
      opacity: 0.35,
      d: "M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z"
    }),
    h("path", {
      d: "M8 1.5C8.85359 1.5 9.69883 1.66813 10.4874 1.99478C11.2761 2.32144 11.9926 2.80022 12.5962 3.40381C13.1998 4.00739 13.6786 4.72394 14.0052 5.51256C14.3319 6.30117 14.5 7.14641 14.5 8"
    })
  );
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** Structured-pair helpers for the model filter (model ids may contain `/`). */
const hasModelPair = (list, provider, model) =>
  (Array.isArray(list) ? list : []).some((item) => item?.provider === provider && item?.model === model);

/**
 * Shared model-filter picker for the right sidebar and the settings trigger tab.
 *
 * Chips show what is already selected (and stay removable even if a provider is
 * temporarily offline and missing from the catalog); the searchable checkbox
 * list below adds or removes catalog models without a single-select dropdown's
 * click-open-close dance.
 */
function ModelFilterBox({ models = [], selected = [], current = null, disabled = false, onChange }) {
  const [query, setQuery] = React.useState("");
  const [open, setOpen] = React.useState(true);
  const list = Array.isArray(selected) ? selected : [];
  const toggle = (provider, model) => {
    if (disabled || typeof onChange !== "function") return;
    onChange(hasModelPair(list, provider, model)
      ? list.filter((item) => !(item?.provider === provider && item.model === model))
      : [...list, { provider, model }]);
  };
  const q = query.trim().toLowerCase();
  const catalog = (Array.isArray(models) ? models : []).filter((m) => m && m.provider && m.id);
  const matched = q
    ? catalog.filter((m) => `${m.provider}/${m.id}`.toLowerCase().includes(q) || String(m.name || "").toLowerCase().includes(q))
    : catalog;
  const visible = matched.slice(0, 80);
  const currentKnown = Boolean(current?.provider && current.model);
  const currentListed = currentKnown && hasModelPair(list, current.provider, current.model);

  return h("div", { className: "dsh-cm-model-box" },
    currentKnown
      ? h("div", { className: "dsh-cm-model-current" },
          h("span", null, "当前会话模型："),
          h("b", null, current.provider + "/" + current.model),
          h("span", { className: "dsh-cm-model-tag", "data-ok": currentListed ? "1" : "0" },
            currentListed ? "会自动压缩" : "不会自动压缩"))
      : h("div", { className: "dsh-cm-model-current" },
          h("span", null, "当前会话还没路由过模型，从下方勾选要自动压缩的模型。")),

    h("div", { className: "dsh-cm-model-toolbar" },
      currentKnown && !currentListed
        ? h("button", {
            type: "button",
            className: "dsh-cm-model-btn",
            disabled,
            onClick: () => onChange([...list, { provider: current.provider, model: current.model }])
          }, "+ 加入当前模型")
        : null,
      h("button", {
        type: "button",
        className: "dsh-cm-model-btn",
        "aria-expanded": open ? "true" : "false",
        onClick: () => setOpen((value) => !value)
      }, open ? "收起模型列表" : `展开模型列表（已选 ${list.length}）`)),

    list.length
      ? h("div", { className: "dsh-cm-model-chips" },
          list.map((item) => h("span", {
            key: JSON.stringify([item.provider, item.model]),
            className: "dsh-cm-chip",
            title: item.provider + "/" + item.model
          },
            h("span", null, item.provider + "/" + item.model),
            h("button", {
              type: "button",
              "aria-label": "移除 " + item.provider + "/" + item.model,
              disabled,
              onClick: () => toggle(item.provider, item.model)
            }, "×"))))
      : h("p", { className: "dsh-cm-note", "data-tone": "warn" },
          "名单为空：筛选开启期间所有模型的自动压缩都会暂停，请加入当前模型或勾选模型。"),

    open
      ? h(React.Fragment, null,
          h("input", {
            type: "search",
            className: "dsh-cm-model-input",
            value: query,
            placeholder: "搜索模型名或渠道（如 gpt6.3a、ds）…",
            onChange: (event) => setQuery(event.target.value)
          }),
          h("div", { className: "dsh-cm-model-list", role: "group", "aria-label": "允许自动压缩的模型" },
            visible.length
              ? visible.map((item) => h("label", {
                  key: JSON.stringify([item.provider, item.id]),
                  className: "dsh-cm-model-item",
                  title: item.provider + "/" + item.id
                },
                  h("input", {
                    type: "checkbox",
                    checked: hasModelPair(list, item.provider, item.id),
                    disabled,
                    onChange: () => toggle(item.provider, item.id)
                  }),
                  h("span", { className: "dsh-cm-model-name" }, item.name || item.id),
                  h("span", { className: "dsh-cm-model-sub" }, item.provider + "/" + item.id)))
              : h("div", { className: "dsh-cm-model-empty" },
                  catalog.length ? "没有匹配的模型，换个关键词试试。" : "正在读取或暂无可用模型列表。"),
            matched.length > visible.length
              ? h("div", { className: "dsh-cm-model-empty" }, `还有 ${matched.length - visible.length} 个结果，输入关键词缩小范围。`)
              : null))
      : null
  );
}

/**
 * One page for both halves.
 *
 * Tabs rather than a single long form: the two subsystems are independent (a
 * user may care only about the model, or only about ingress shaping), and the
 * saviour page was already a single screen that people learned. Splitting by
 * subsystem keeps both recognisable instead of interleaving thirteen fields.
 */
function SettingsPanel() {
  // The trigger tab opens first: it is where the engine choice now lives, and that
  // choice decides which of the other tabs' settings can have any effect.
  const [tab, setTab] = React.useState("trigger");
  const [state, setState] = React.useState(undefined);
  const [models, setModels] = React.useState([]);
  const [efforts, setEfforts] = React.useState([]);
  const [fallbackEfforts, setFallbackEfforts] = React.useState([]);
  // Live-probe state. `probing` holds the model number currently running so the two
  // buttons can disable each other: two simultaneous probes on the same provider
  // would fight over the same rate limit and make both timings meaningless.
  const [probeSize, setProbeSize] = React.useState("tiny");
  const [sizes, setSizes] = React.useState([]);
  const [probing, setProbing] = React.useState("");
  const [probeResults, setProbeResults] = React.useState({});
  const [message, setMessage] = React.useState("");
  // Whether the status line reports a rejected write rather than an acknowledgement.
  const [messageFailed, setMessageFailed] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [health, setHealth] = React.useState(undefined);
  const [healthBusy, setHealthBusy] = React.useState(false);
  const [healthError, setHealthError] = React.useState("");
  // Clearing is irreversible and destroys history that took days to accumulate, so
  // it takes two clicks. The arming decays on its own for the same reason the fold
  // confirmation does: a primed button left alone must not fire on a later click.
  const [resetArmed, setResetArmed] = React.useState(false);
  const [resetBusy, setResetBusy] = React.useState(false);
  const resetTimer = React.useRef(undefined);
  React.useEffect(() => {
    if (!resetArmed) return;
    resetTimer.current = setTimeout(() => setResetArmed(false), ARM_MS);
    return () => clearTimeout(resetTimer.current);
  }, [resetArmed]);
  // Leaving the tab disarms: the confirmation belongs to the screen it was given on.
  React.useEffect(() => { setResetArmed(false); }, [tab]);
  const [preview, setPreview] = React.useState(undefined);
  const [previewBusy, setPreviewBusy] = React.useState(false);

  React.useEffect(() => {
    const abort = new AbortController();
    Promise.all([
      api("", undefined, abort.signal),
      api("?models=1", undefined, abort.signal)
    ]).then(([value, modelList]) => {
      if (abort.signal.aborted) return;
      setState(value);
      setModels(modelList.models ?? []);
      // The Host owns the length options; the page only renders them.
      setSizes(modelList.sizes ?? []);
    }).catch((error) => {
      if (!abort.signal.aborted) setMessage(error.message);
    });
    return () => abort.abort();
  }, []);

  const config = state?.config;

  React.useEffect(() => {
    const abort = new AbortController();
    setEfforts([]);
    if (config?.provider && config.model) {
      api(`?provider=${encodeURIComponent(config.provider)}&model=${encodeURIComponent(config.model)}`, undefined, abort.signal)
        .then((value) => { if (!abort.signal.aborted) setEfforts(value.efforts ?? []); })
        .catch((error) => { if (!abort.signal.aborted) setMessage(error.message); });
    }
    return () => abort.abort();
  }, [config?.provider, config?.model]);

  // Reasoning levels come per model. The fallback model can support a different set
  // than model 1, so its options are fetched separately rather than reused.
  React.useEffect(() => {
    const abort = new AbortController();
    setFallbackEfforts([]);
    if (config?.fallbackProvider && config?.fallbackModel) {
      api(`?provider=${encodeURIComponent(config.fallbackProvider)}&model=${encodeURIComponent(config.fallbackModel)}`, undefined, abort.signal)
        .then((value) => { if (!abort.signal.aborted) setFallbackEfforts(value.efforts ?? []); })
        .catch(() => { if (!abort.signal.aborted) setFallbackEfforts([]); });
    }
    return () => abort.abort();
  }, [config?.fallbackProvider, config?.fallbackModel]);

  // Every mutation goes through `patch`, which both updates the on-screen value and
  // queues the write. Keeping the two together is what makes autosave complete: a
  // control that forgot to call `queueSave` would look saved and silently not be.
  //
  // `patch` must be called with a *complete* value for whatever it changes. The Host
  // rejects half-configured model pairs, and with no Save button there is no moment
  // where "provider chosen, model not yet" could be a legitimate intermediate state —
  // so the pickers hand over provider + model + reasoning level in one call.
  //
  // `enabled` is pinned on here. The page no longer exposes it, so a config stored
  // while the old switch was off would otherwise keep the plugin out of the
  // automatic path forever — the engine choice would look applied but stay unread.
  const patch = (next) => {
    setState((value) => ({ ...value, config: { ...value.config, enabled: true, ...next } }));
    queueSave();
  };

  // --- autosave --------------------------------------------------------------
  // There is no Save button: every edit persists on its own. Four things make that
  // safe rather than sloppy:
  //
  // 1. The write is debounced. Dragging a number field or flipping three switches
  //    would otherwise fire one request per keystroke, and the Host's settings
  //    service would race its own writes. 250ms coalesces a burst and still feels
  //    immediate.
  // 2. The config is read from a ref at send time, not captured in the closure. A
  //    debounced callback closing over an old `config` would write a stale copy and
  //    silently revert whatever changed during the wait.
  // 3. Writes are serialized. The Host resolves model metadata on every save, so two
  //    overlapping requests can finish out of order and leave the older config stored.
  // 4. An edit that lands *during* a round trip must not be overwritten by that
  //    trip's response. `editSeq` is bumped by every patch; a response is only
  //    adopted when the sequence still matches the one it was sent for.
  const latest = React.useRef(undefined);
  latest.current = state?.config;
  const saveTimer = React.useRef(undefined);
  const inFlight = React.useRef(undefined);
  const editSeq = React.useRef(0);
  const noticeTimer = React.useRef(undefined);

  /** Replace the status line, and clear a success notice on its own after a moment. */
  const notice = (text, options = {}) => {
    if (noticeTimer.current !== undefined) clearTimeout(noticeTimer.current);
    noticeTimer.current = undefined;
    setMessage(text);
    setMessageFailed(false);
    if (options.fade) {
      noticeTimer.current = setTimeout(() => {
        noticeTimer.current = undefined;
        setMessage("");
      }, 2000);
    }
  };

  /**
   * Report a rejected write.
   *
   * This is the one state autosave can get wrong in a way a Save button could not:
   * the controls already show the new value, so without an error the user would
   * believe a rejected edit was stored. It stays on screen until the next edit
   * replaces it — no fade, because it is not an acknowledgement.
   */
  const warn = (text) => {
    if (noticeTimer.current !== undefined) clearTimeout(noticeTimer.current);
    noticeTimer.current = undefined;
    setMessage(text);
    setMessageFailed(true);
  };

  const persist = async () => {
    if (inFlight.current) await inFlight.current.catch(() => {});
    const config = latest.current;
    if (!config) return;
    const sentSeq = editSeq.current;
    setSaving(true);
    const run = (async () => {
      try {
        const value = await api("", { action: "settings", config });
        // Only adopt the Host's echo when nothing changed while it was in flight.
        // Adopting it unconditionally would revert a field the user edited during
        // the round trip — the exact race a Save button never had to face.
        if (editSeq.current === sentSeq) {
          setState((previous) => ({ ...previous, config: value.config }));
          notice("已自动保存", { fade: true });
        }
      } catch (error) {
        // A rejected value must stay visible: the Host refuses half-configured model
        // pairs, and silently keeping the old value would look like the edit worked.
        warn("未保存：" + (error instanceof Error ? error.message : String(error)));
      } finally {
        setSaving(false);
      }
    })();
    inFlight.current = run;
    try {
      await run;
    } finally {
      if (inFlight.current === run) inFlight.current = undefined;
    }
  };

  React.useEffect(() => () => {
    // An edit must not be dropped because the panel closed before the debounce fired.
    // This sends the request directly: the component is unmounting, so updating its
    // state would be pointless work.
    if (saveTimer.current !== undefined) clearTimeout(saveTimer.current);
    if (noticeTimer.current !== undefined) clearTimeout(noticeTimer.current);
    saveTimer.current = undefined;
    noticeTimer.current = undefined;
    const config = latest.current;
    if (config !== undefined) {
      void api("", { action: "settings", config }).catch(() => {});
    }
  }, []);

  /** Queue a write after the edits stop. */
  const queueSave = () => {
    editSeq.current += 1;
    if (noticeTimer.current !== undefined) {
      clearTimeout(noticeTimer.current);
      noticeTimer.current = undefined;
    }
    setMessage("保存中…");
    if (saveTimer.current !== undefined) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = undefined;
      void persist();
    }, 250);
  };

  const loadHealth = () => {
    setHealthBusy(true);
    return api("?health=1").then((value) => {
      setHealth(value);
      setHealthError("");
      setHealthBusy(false);
    }, (error) => {
      setHealth(undefined);
      setHealthError(error?.message || "读取失败");
      setHealthBusy(false);
    });
  };

  /**
   * Clear every stored counter, on disk and in memory.
   *
   * The Host answers with a fresh health payload, so the pane repaints from the
   * cleared state rather than from a local guess at what zero looks like. A
   * separate reload would be a second round trip that could disagree with the
   * first if a compaction happened in between.
   */
  const resetStats = () => {
    if (resetBusy) return;
    if (!resetArmed) {
      setResetArmed(true);
      return;
    }
    setResetArmed(false);
    setResetBusy(true);
    api("", { action: "stats/reset" }).then((value) => {
      setHealth(value);
      setHealthError("");
      setResetBusy(false);
      notice("记录已清除", { fade: true });
    }, (error) => {
      setResetBusy(false);
      setHealthError(error?.message || "清除失败");
    });
  };

  /**
   * Load the counters when the diagnostics tab opens.
   *
   * The pane used to require a click, which meant the numbers a user looked at
   * were whatever the previous visit had left behind — and after a restart that
   * was nothing at all. Loading on entry makes the reading always match the Host.
   *
   * Keyed on `tab` so it fires once per visit, not on every re-render: `health`
   * changes on each load and would otherwise loop. The busy flag guards the
   * switch-out-and-back case, where a request is still in flight.
   */
  React.useEffect(() => {
    if (tab !== "diag" || healthBusy) return;
    void loadHealth();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadHealth is recreated per render; `tab` is the trigger
  }, [tab]);

  /**
   * Send one real request through the selected model and record what happened.
   *
   * Results are keyed by model number so both stay on screen: comparing model 1
   * against model 2 is the reason to run them in the first place, and a single
   * shared result box would erase the first as soon as the second finished.
   *
   * The elapsed time is measured by the Host, not here, so it excludes this page's
   * own round trip and can be compared across browsers and refresh rates.
   */
  const runProbe = (which) => {
    if (probing) return;
    setProbing(which);
    setProbeResults((previous) => ({ ...previous, [which]: undefined }));
    const query = new URLSearchParams({ probe: "1", model: which, size: probeSize });
    return api("?" + query.toString()).then((value) => {
      setProbeResults((previous) => ({ ...previous, [which]: value }));
      setProbing("");
    }, (error) => {
      setProbeResults((previous) => ({
        ...previous,
        [which]: { ok: false, error: error?.message || "测试失败", ms: 0 }
      }));
      setProbing("");
    });
  };

  /**
   * Render the trigger the Host would actually enforce, from the Host's own
   * resolver.
   *
   * The page must not recompute the formula locally: `threshold = min(window ×
   * ratio, message budget − headroom)` looks trivial, but the inputs (which model
   * is routed, what it reserves for output) live on the Host. A local copy would
   * agree until the day either side changed, and then disagree silently — the
   * page would promise a trigger the engine never uses.
   */
  const loadPreview = () => {
    if (!config) return Promise.resolve();
    setPreviewBusy(true);
    const query = new URLSearchParams({
      threshold: "1",
      ratio: String(config.thresholdRatio ?? ""),
      headroom: String(config.headroomTokens ?? ""),
      retain: String(config.retainRatio ?? "")
    });
    return api("?" + query.toString()).then((value) => {
      setPreview(value);
      setPreviewBusy(false);
    }, (error) => {
      setPreview({ error: error?.message || "读取失败" });
      setPreviewBusy(false);
    });
  };

  // Refresh the preview whenever a trigger input changes, so the resolved number
  // tracks the form without a "compute" button the user could forget to press.
  React.useEffect(() => {
    if (!config) return;
    const abort = new AbortController();
    const timer = setTimeout(() => { if (!abort.signal.aborted) void loadPreview(); }, 250);
    return () => { abort.abort(); clearTimeout(timer); };
  }, [config?.thresholdRatio, config?.headroomTokens, config?.retainRatio, config?.thresholdOverride]);

  // Every hook above has run, so an early return is safe from here on. Before the
  // first fetch resolves there is no config, and rendering the form against
  // `undefined` throws on the first field read — which React answers by
  // unmounting the section, so the settings entry disappears with no message.
  if (!config) {
    return h("div", { className: "dsh-ledger-root" },
      h("div", { className: "dsh-ledger-title" },
        h("span", { className: "dsh-ledger-title-icon", "aria-hidden": "true" }, h(FoldBoltIcon)),
        h("h2", null, "压缩管理")),
      h("p", { className: "dsh-ledger-muted" }, message || "正在读取设置…")
    );
  }

  const selected = config?.model ? JSON.stringify([config.provider, config.model]) : "";
  const fallbackSelected = config?.fallbackModel
    ? JSON.stringify([config.fallbackProvider, config.fallbackModel])
    : "";

  const row = (icon, label, hint, control) => h("div", { className: "dsh-ledger-row" },
    h("div", { className: "dsh-ledger-row-head" },
      h("span", { className: "dsh-ledger-row-icon", "aria-hidden": "true" }, h(SettingIcon, { name: icon })),
      h("label", { className: "dsh-ledger-row-label" }, label),
      control
    ),
    hint ? h("p", { className: "dsh-ledger-hint" }, hint) : null
  );

  const toggle = (icon, label, hint, key) => row(icon, label, hint,
    h("input", {
      type: "checkbox",
      className: "dsh-ledger-check",
      checked: config[key] === true,
      onChange: (event) => patch({ [key]: event.target.checked })
    }));

  // `scale` is a unit, not a formatting hint: the config stores a ratio (0.8 for
  // 80%) while the field takes a percentage, so the write path divides and the
  // read path must multiply back. Showing the raw ratio is how 60 became 0.6.
  // `fallback` is already in display units, so it needs no conversion.
  const number = (icon, label, hint, key, options) => {
    const raw = Number(config?.[key]);
    const hasStored = config?.[key] !== null && config?.[key] !== undefined && Number.isFinite(raw);
    return h(NumberField, {
      icon, label, hint, options,
      value: hasStored ? (options.scale ? raw * options.scale : raw) : options.fallback,
      onCommit: (value) => patch({ [key]: options.scale ? value / options.scale : Math.round(value) })
    });
  };

  // Probe controls. Both are closures so they can read the live probe state; the
  // result renderer is shared so model 1 and model 2 always present identically.
  const probeButton = (which, label, subtitle) => h("button", {
    type: "button",
    className: "dsh-cs-button dsh-ledger-probe-btn",
    "data-running": probing === which ? "1" : undefined,
    disabled: probing !== "",
    title: subtitle,
    onClick: () => void runProbe(which)
  },
    probing === which
      ? h("span", null, "测试中…")
      : h("span", null, label, h("em", { className: "dsh-ledger-probe-sub" }, subtitle))
  );

  const probeResult = (which) => {
    const result = probeResults[which];
    if (!result) return null;
    const elapsed = formatMs(result.ms);
    return h("div", {
      className: "dsh-ledger-probe-result",
      "data-ok": result.ok ? "1" : "0"
    },
      h("div", { className: "dsh-ledger-probe-line" },
        h("span", { className: "dsh-ledger-probe-verdict" }, result.ok ? "通过" : "失败"),
        result.ok ? h("span", { className: "dsh-ledger-probe-ms" }, elapsed) : null,
        result.size ? h("span", { className: "dsh-ledger-probe-dim" }, "长度 " + result.size) : null
      ),
      result.ok
        ? h("div", { className: "dsh-ledger-probe-detail" },
            [
              result.inputTokens !== undefined ? `输入 ${result.inputTokens} tok` : null,
              result.outputTokens !== undefined ? `输出 ${result.outputTokens} tok` : null,
              result.chars ? `摘要 ${result.chars} 字符` : null,
              result.reasoningEffort ? `reasoning ${result.reasoningEffort}` : null
            ].filter(Boolean).join(" · ")
          )
        : h("div", { className: "dsh-ledger-probe-detail" },
            (result.phase ? `[${result.phase}] ` : "") + (result.error || "未知错误")
          ),
      result.ok && result.preview
        ? h("div", { className: "dsh-ledger-probe-preview" }, result.preview)
        : null
    );
  };

  const modelPane = h("div", { className: "dsh-ledger-tabpane" },
    // The engine choice moved to the trigger tab, where it decides whether the
    // threshold numbers are consulted at all. The old "启用自动压缩辅助" switch is
    // gone: it defaulted to on and only ever removed the "official summarizer alone"
    // state, which nothing else on this page could describe. `enabled` is pinned on
    // by `patch`, so a config stored with it off cannot keep the plugin out of the
    // automatic path.
    //
    // `压缩方式` governs the model engine and the manual 模型压缩 button. Hybrid's
    // automatic path always pre-trims locally and then calls the model.
    engineChoice(config) === "ledger"
      ? h("p", { className: "dsh-ledger-muted" },
          "自动压缩引擎选了「机械」：自动压缩由本地折页接管（不调模型）。下面的全局压缩模型仍会用于手动「模型压缩」和手动「混合压缩」。")
      : row("replace", "压缩方式",
          config?.mode === "direct"
            ? "直接使用全局压缩模型，失败后切兜底压缩模型，官方摘要器不参与。" + (engineChoice(config) === "hybrid" ? "（当前自动引擎为混合：自动压缩不走这条官方规则，混合路径直接用全局压缩模型摘要。）" : "")
            : `先由官方摘要器处理，连续失败 ${config?.rescueAfterFailures ?? 2} 次后交给全局压缩模型，再失败才切兜底压缩模型。` + (engineChoice(config) === "hybrid" ? "（当前自动引擎为混合：自动压缩固定走混合流程，此处作用于手动「模型压缩」。）" : ""),
          h("select", {
            className: "dsh-ledger-select",
            value: config?.mode ?? "rescue",
            onChange: (event) => patch({ mode: event.target.value })
          },
            h("option", { value: "rescue" }, "官方优先，失败后由全局模型接手"),
            h("option", { value: "direct" }, "直接使用全局压缩模型")
          )),
    // The rescue count belongs to `mode: rescue` only, so it sits directly under the
    // select that chooses it, and disappears with the select it depends on.
    engineChoice(config) !== "ledger" && config?.mode !== "direct"
      ? number("gauge", "救援前官方失败次数",
          `官方摘要器连续失败到这一次数，才交给全局压缩模型。手动「模型压缩」共用这个计数。每次失败都是一次完整请求，调到 1 可以少花一次。`,
          "rescueAfterFailures", { min: 1, max: 5, step: 1, suffix: "次", fallback: 2 })
      : null,
    row("model", "全局压缩模型",
      "你自由指定的全局默认压缩模型。混合压缩、模型引擎和侧边栏「默认」手动模型压缩都用它（未设置时混合压缩改用当前会话模型，模型引擎回落到本地折页）。超长历史自动分块。",
      h("select", {
        className: "dsh-ledger-select dsh-ledger-select-wide",
        value: selected,
          "aria-label": "全局压缩模型",
        onChange: (event) => {
          const [provider, model] = event.target.value ? JSON.parse(event.target.value) : ["", ""];
          patch({ provider, model, reasoningEffort: "" });
        }
      },
        h("option", { value: "" }, "请选择全局压缩模型"),
        models.map((model) => h("option", {
          key: JSON.stringify([model.provider, model.id]),
          value: JSON.stringify([model.provider, model.id])
        }, `${model.name} · ${model.provider}`))
      )),
    row("gauge", "全局压缩模型 · Reasoning level", null,
      h("select", {
        className: "dsh-ledger-select",
        value: config?.reasoningEffort ?? "",
          onChange: (event) => patch({ reasoningEffort: event.target.value })
      },
        h("option", { value: "" }, "模型默认"),
        efforts.map((effort) => h("option", { key: effort.id, value: effort.id }, effort.name))
      )),

    // --- fallback model ----------------------------------------------------
    // Model 2 exists because a summarizer can fail for reasons the plugin cannot
    // control (rate limit, truncated output, provider outage). Retrying the same
    // model would hit the same wall, so the second attempt needs a different one.
    row("replace", "兜底压缩模型（可选）",
      config?.fallbackModel
        ? `全局压缩模型失败后自动改用 ${config.fallbackProvider}/${config.fallbackModel}。`
        : "留空表示不启用：全局压缩模型失败就按失败处理，不会换模型重试。",
      h("select", {
        className: "dsh-ledger-select dsh-ledger-select-wide",
        value: fallbackSelected,
          "aria-label": "兜底压缩模型",
        onChange: (event) => {
          const [provider, model] = event.target.value ? JSON.parse(event.target.value) : ["", ""];
          patch({ fallbackProvider: provider, fallbackModel: model, fallbackReasoningEffort: "" });
        }
      },
        h("option", { value: "" }, "不启用兜底模型"),
        models.map((model) => h("option", {
          key: JSON.stringify([model.provider, model.id]),
          value: JSON.stringify([model.provider, model.id])
        }, `${model.name} · ${model.provider}`))
      )),
    config?.fallbackModel
      ? row("gauge", "兜底压缩模型 · Reasoning level", null,
          h("select", {
            className: "dsh-ledger-select",
            value: config?.fallbackReasoningEffort ?? "",
                  onChange: (event) => patch({ fallbackReasoningEffort: event.target.value })
          },
            h("option", { value: "" }, "模型默认"),
            fallbackEfforts.map((effort) => h("option", { key: effort.id, value: effort.id }, effort.name))
          ))
      : null,
    number("clock", "单次摘要超时时间",
      "单次调用压缩模型的最长等待时间（60~900 秒，默认 300 秒）。思考强度为 high 时模型可能花 1~3 分钟推理，原来写死 120 秒容易中途断流。",
      "summaryTimeoutSec", { min: 60, max: 900, step: 10, suffix: "秒", fallback: 300 }),

    // --- live probe --------------------------------------------------------
    // Resolving a model and listing its reasoning levels proves only that the
    // adapter knows about it. Whether it *answers* is a different question: credits,
    // revoked keys, rate limits, a model that rejects its own reasoning parameter,
    // or a summarizer that returns unusable prose all fail at request time. These
    // two buttons spend one real request to find out before a compaction needs it.
    h("div", { className: "dsh-ledger-probe" },
      h("div", { className: "dsh-ledger-probe-head" },
        h(SettingIcon, { name: "pulse", size: 13 }),
        h("span", { className: "dsh-ledger-probe-title" }, "连通性测试"),
        h("span", { className: "dsh-ledger-probe-note" }, "真实压缩请求；大档会花掉可观的 token")
      ),
      h("div", { className: "dsh-ledger-probe-controls" },
        h("label", { className: "dsh-ledger-probe-label" }, "测试长度"),
        h("select", {
          className: "dsh-ledger-select",
          value: probeSize,
          disabled: probing !== "",
          "aria-label": "测试长度",
          onChange: (event) => setProbeSize(event.target.value)
        },
          (sizes.length ? sizes : [{ id: "tiny", label: "极小（≈200 tok）" }]).map((size) =>
            h("option", { key: size.id, value: size.id }, size.label))
        )
      ),
      h("div", { className: "dsh-ledger-probe-buttons" },
        probeButton("1", "测试模型 1", config?.model ? `${config.provider}/${config.model}` : "未配置"),
        probeButton("2", "测试模型 2", config?.fallbackModel ? `${config.fallbackProvider}/${config.fallbackModel}` : "未配置")
      ),
      probeResult("1"),
      probeResult("2")
    ),
  );

  const ingressPane = h("div", { className: "dsh-ledger-tabpane" },
    toggle("ingress", "入境定形",
      "只裁当前回合紧邻上一步、还没发送的大 tool_result；已发送前缀逐字节不动。", "ingress"),
    toggle("image", "允许密图",
      "主模型 inputModalities 含 image，且图比原文更省时，才把头段渲染成点阵 PNG。", "snapImages"),
    number("gauge", "入境阈值", "超过这个量才摘录或贴图。", "minSnapTokens", { min: 200, max: 200000, step: 100, suffix: "tok", fallback: 3000 }),
    number("image", "传图像素预算",
      "必须与 llm-deepseek 的 imagePixelBudget 一致（默认 640000）。画大了会被请求管线缩小，细节就没了。",
      "imagePixelBudget", { min: 200000, max: 4000000, step: 10000, suffix: "px", fallback: 640000 }),
    number("percent", "密图节省", "摘录 + 估图 token ≤ 原文的这个比例，才贴 PNG。", "savingsRatio", { min: 5, max: 100, step: 1, suffix: "%", fallback: 85, scale: 100 }),
    // The confirm toggle belongs with the mechanical half: it guards the manual fold
    // button, which is a ledger feature, not a model one. It was on the model tab
    // only because the fold tab used to hold it.
    toggle("shield", "折页二次确认", "「手动机械压缩」要再点一次；关掉则单击立即折页。", "confirmFold"),
  );

  // The fold tab is gone: everything it held described the same two decisions the
  // model tab already makes. The confirm toggle moved next to the engine choice it
  // belongs to, and the command hint moved here.
  const diagPane = h("div", { className: "dsh-ledger-tabpane" },
    h("div", { className: "dsh-ledger-diag-head" },
      h("button", { type: "button", className: "dsh-ledger-btn", disabled: healthBusy, onClick: loadHealth },
        h(SettingIcon, { name: "pulse", size: 13 }), healthBusy ? "读取中…" : "刷新"),
      h("button", {
        type: "button",
        className: "dsh-ledger-btn",
        // Same second-click guard as the fold button: the totals are gone for good
        // once removed, and there is no undo to fall back on.
        "data-armed": resetArmed ? "1" : undefined,
        disabled: resetBusy,
        title: resetArmed
          ? "再点一次清空全部历史记录，不可恢复"
          : "清空所有累计记录，包括磁盘上的统计文件",
        onClick: resetStats
      },
        h(SettingIcon, { name: "trash", size: 13 }),
        resetBusy ? "清除中…" : resetArmed ? "再点一次确认清除" : "清除记录"),
      health ? h("span", { className: "dsh-ledger-ver" }, "v" + health.version) : null
    ),
    healthError ? h("div", { className: "dsh-ledger-note", "data-error": true }, healthError) : null,
    health ? h(DiagGroups, { health }) : h("p", { className: "dsh-ledger-muted" }, "点“刷新”读取 Host 端计数：入境整形、两种压缩策略各自的次数。"),
    health && health.ingress.lastError
      ? h("div", { className: "dsh-ledger-note", "data-error": true }, "最近错误：" + health.ingress.lastError)
      : null,
    // The fold-card sample used to sit here, left over from the fold tab that was
    // removed. It was reference material rather than a reading, so it went with
    // that tab: what remains on this tab is the live counters and the commands.
    h("p", { className: "dsh-ledger-muted" },
      "命令：/compact-manager ledger|saviour|auto → 立即用该引擎压缩一次；"
      + "/compact-manager status → 打印当前生效的触发点。"
      + "（mechanical 可作为 ledger 的别名）")
  );


  // ---------------------------------------------------------------------------
  // 自动压缩 tab: which engine runs it, and the numbers that decide when.
  // ---------------------------------------------------------------------------
  const triggerPane = h(TriggerPane, { config, patch, saving, preview, previewBusy, loadPreview, toggle, number, row, models });

  const panes = { model: modelPane, trigger: triggerPane, ingress: ingressPane, diag: diagPane };

  return h("div", { className: "dsh-ledger-root" },
    h("div", { className: "dsh-ledger-title" },
      h("span", { className: "dsh-ledger-title-icon", "aria-hidden": "true" }, h(FoldBoltIcon)),
      h("h2", null, "压缩管理"),
      health ? h("span", { className: "dsh-ledger-ver" }, "v" + health.version) : null
    ),
    h("p", { className: "dsh-ledger-muted" }, "独立模型压缩 + 本地机械折页。入境定形在工具结果进模型前定形，折页把旧历史换成短卡，两者都不改写已发送的前缀。"),
    h(TabBar, { tabs: [
      { id: "trigger", label: "自动压缩", icon: "gauge" },
      { id: "model", label: "模型", icon: "model" },
      { id: "ingress", label: "机械", icon: "ingress" },
      { id: "diag", label: "状态", icon: "pulse", badge: health && health.ingress.ok === false ? "!" : undefined }
    ], active: tab, onSelect: setTab }),
    panes[tab],
    message
      ? h("div", {
          className: "dsh-ledger-note",
          // A rejected write must not look like the "已自动保存" acknowledgement.
          "data-error": messageFailed ? true : undefined,
          role: "status"
        }, message)
      : null
  );
}

function TabBar({ tabs, active, onSelect }) {
  return h("div", { className: "dsh-ledger-tabs", role: "tablist" },
    tabs.map((tab) => h("button", {
      key: tab.id,
      type: "button",
      role: "tab",
      className: "dsh-ledger-tab",
      "data-active": tab.id === active ? "1" : undefined,
      "aria-selected": tab.id === active,
      onClick: () => onSelect(tab.id)
    },
      h(SettingIcon, { name: tab.icon, size: 14 }),
      h("span", null, tab.label),
      tab.badge ? h("span", { className: "dsh-ledger-tab-badge" }, tab.badge) : null
    ))
  );
}

/** Number field that keeps its own text while typing and commits on blur. */
function NumberField({ icon, label, hint, value, disabled, options, onCommit }) {
  const [text, setText] = React.useState(String(value));
  React.useEffect(() => { setText(String(value)); }, [value]);
  const commit = () => {
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) {
      setText(String(value));
      return;
    }
    onCommit(parsed);
  };
  return h("div", { className: "dsh-ledger-row" },
    h("div", { className: "dsh-ledger-row-head" },
      h("span", { className: "dsh-ledger-row-icon", "aria-hidden": "true" }, h(SettingIcon, { name: icon })),
      h("label", { className: "dsh-ledger-row-label" }, label),
      h("span", { className: "dsh-ledger-num" },
        h("input", {
          type: "number",
          className: "dsh-ledger-input",
          value: text,
          disabled,
          min: options.min,
          max: options.max,
          step: options.step,
          inputMode: "numeric",
          onChange: (event) => setText(event.target.value),
          onBlur: commit,
          onKeyDown: (event) => { if (event.key === "Enter") event.currentTarget.blur(); }
        }),
        options.suffix ? h("span", { className: "dsh-ledger-suffix" }, options.suffix) : null
      )
    ),
    hint ? h("p", { className: "dsh-ledger-hint" }, hint) : null
  );
}

/**
 * The two-strategy choice, as one control.
 *
 * `replaceDefault` and `engine` were separate rows that both answered "fold or
 * model?" — and `chooseFor` reads `replaceDefault` first, so with it on the engine
 * buttons were clickable but unread. One control now writes both fields together,
 * so the stored config cannot say two different things:
 *
 *   机械 → replaceDefault: true   engine: "auto"
 *   模型 → replaceDefault: false  engine: "saviour"
 *
 * `auto` stays reachable through the command line (`/compact-manager auto`) and as
 * the stored default for configs that never touched this row; it is not offered
 * as a button, because "auto" is a rule about the *other* settings, not a third
 * strategy. Neither branch depends on `ENGINES` order.
 */
const ENGINE_CHOICES = [
  ["ledger", "机械"],
  ["hybrid", "混合"],
  ["saviour", "模型"]
];

/** Which of the three buttons a config selects. */
function engineChoice(config) {
  if (config?.engine === "hybrid") return "hybrid";
  return config?.replaceDefault === true || config?.engine === "ledger" ? "ledger" : "saviour";
}

/** The patch for one choice; both fields move together. */
function enginePatch(choice) {
  if (choice === "ledger") return { replaceDefault: true, engine: "auto" };
  if (choice === "hybrid") return { replaceDefault: false, engine: "hybrid" };
  return { replaceDefault: false, engine: "saviour" };
}

function EngineChoice({ config, onPick }) {
  const active = engineChoice(config);
  return h("span", { className: "dsh-ledger-seg", role: "group", "aria-label": "压缩引擎" },
    ENGINE_CHOICES.map(([value, text]) => h("button", {
      key: value,
      type: "button",
      className: "dsh-ledger-seg-btn",
      "data-active": active === value ? "1" : undefined,
      "aria-pressed": active === value,
      disabled: active === value,
      onClick: () => onPick(enginePatch(value))
    }, text))
  );
}

/** The row this control renders. It is the only place that decides who does the
 *  automatic compaction; `压缩方式` below only refines the model branch. */
function engineRow(row, config, patch) {
  return row("replace", "压缩引擎",
    "决定自动压缩走哪条路：机械＝本地折页（0 token）；混合＝先本地裁掉大工具输出（0 token）再保留近期原文、用全局压缩模型摘要；模型＝由官方摘要器或全局压缩模型按「压缩方式」处理。手动压缩的三个按钮始终各自明确：模型压缩、混合压缩、机械折页。",
    h(EngineChoice, { config, onPick: patch }));
}

/**
 * The automatic-compaction trigger, with the resolved number on screen.
 *
 * Three settings decide when a compaction starts, and none of them is meaningful
 * alone — `0.8` means 80% on a million-token window and 25% on a 131K one, because
 * `headroomTokens` is absolute. So this pane does not just collect three numbers:
 * it shows the token count where compaction will actually fire, says which of the
 * two limits decided it, and explains what each field does in that context.
 *
 * The resolved value comes from the Host (`?threshold=1`) rather than from a local
 * copy of the formula, so what the page promises is what the engine enforces.
 */
function TriggerPane({ config, patch, saving, preview, previewBusy, loadPreview, toggle, number, row, models = [] }) {
  const spec = preview?.spec;
  const known = spec?.known === true;
  const cappedByHeadroom = spec?.cappedBy === "headroom";
  const windowTokens = spec?.contextWindow || 0;
  const percent = known ? spec.thresholdPercent : 0;

  // The bar fills to the trigger, and the retained tail is drawn on top of it: the
  // relationship that matters is retain < threshold, and it is invisible as two
  // separate percentages.
  const retainShare = known && percent > 0 ? Math.min(100, (spec.retainTokens / Math.max(1, spec.thresholdTokens)) * 100) : 0;

  return h("div", { className: "dsh-ledger-tabpane" },
    h("p", { className: "dsh-ledger-muted" },
      "引擎决定由谁压缩，下面的数值决定什么时候压缩。改动即时生效并自动保存，下面的结果同步重算。"),

    // The engine choice leads this tab: it decides whether the threshold numbers
    // below are even consulted (the mechanical fold schedules itself), so putting it
    // after them would state the numbers first and their precondition second.
    engineRow(row, config, patch),

    toggle("model", "限定模型自动压缩",
      "开启后只有名单内的模型会自动压缩（阈值、切换模型、溢出恢复与回复数触发都受约束）；其它模型的会话不自动压缩。手动压缩按钮与 /compact 始终可用。",
      "autoModelFilter"),

    config.autoModelFilter
      ? h(ModelFilterBox, {
          models,
          selected: config.autoModels || [],
          current: preview?.model || null,
          disabled: saving,
          onChange: (autoModels) => patch({ autoModels })
        })
      : null,

    toggle("pulse", "接管自动压缩阈值", 
      "开启：用本页的数值判断何时压缩（默认值与官方一致，所以不改也不会变）。关闭：完全沿用 compaction-basic 自带配置。",
      "thresholdOverride"),

    number("gauge", "触发线比例",
      "上下文用到窗口的这个比例就触发压缩。但 headroom 是绝对值，窗口较小时它会更早生效，实际触发点总以右侧算出的为准。",
      "thresholdRatio", { min: 10, max: 95, step: 1, suffix: "%", fallback: 80, scale: 100 }),

    number("percent", "预留空间 headroom",
      "必须空着不用的 token 数，留给系统提示词变动和下一轮增长。固定 65536 在 1M 窗口只占 6.5%，在 131K 窗口会占掉一半——小窗口提前压缩就是它造成的。",
      "headroomTokens", { min: 0, max: 400000, step: 1024, suffix: "tok", fallback: 65536 }),

    number("list", "保留原文 retain",
      "压缩后最近的这部分原文逐字保留，只压更早的。按消息预算（窗口 − 输出预留）算，不是按窗口。必须明显小于触发线，否则保留段会吞掉整个可压区域。",
      "retainRatio", { min: 2, max: 50, step: 1, suffix: "%", fallback: 16, scale: 100 }),

    number("percent", "折页 / 混合保留原文",
      "机械折页与混合压缩时逐字保留的最近原文比例（按当前上下文消息估算）。默认 8%，避免把刚聊的代码和结论全部折成卡片；填 0 表示尽量全折。",
      "foldRetainRatio", { min: 0, max: 50, step: 1, suffix: "%", fallback: 8, scale: 100 }),

    // This trigger exists because token pressure is not the only limit: an
    // upstream channel can refuse a session when the request input carries many
    // model replies (星驰: 100 turns), even while context tokens are small. The
    // plugin counts the same thing the upstream counts: assistant replies still
    // present in the surface (retained tail included; shadowed replies excluded).
    toggle("pulse", "按上下文回复数自动压缩",
      "上游按请求里携带的模型回复数限流时用（如星驰 100 轮）。这里与上游同口径：统计当前上下文中仍保留的模型回复；压缩只扣除被折叠的旧回复，保留的近期原文仍计入。",
      "turnTrigger"),

    number("gauge", "上下文回复数触发线",
      "当前上下文中的模型回复达到这个数就自动压缩。默认 90，比上游 100 轮的上限早 10 轮，留出摘要生成的时间。",
      "callLimit", { min: 10, max: 500, step: 1, suffix: "条", fallback: 90 }),

    h("div", { className: "dsh-ledger-result" },
      h("div", { className: "dsh-ledger-result-head" },
        h("span", { className: "dsh-ledger-result-title" },
          h(SettingIcon, { name: "pulse", size: 13 }), "算出的触发点"),
        previewBusy ? h("span", { className: "dsh-ledger-ver" }, "计算中…") : null
      ),

      preview?.error
        ? h("div", { className: "dsh-ledger-note", "data-error": true }, preview.error)
        : null,

      !config?.thresholdOverride && !preview?.error
        ? h("p", { className: "dsh-ledger-muted" },
            "接管开关已关闭，以下按本页数值试算；实际生效的是官方配置（默认 80% / 65536 / 16%）。")
        : null,

      known
        ? h("div", null,
            h("div", { className: "dsh-ledger-big" },
              h("span", { className: "dsh-ledger-big-num" }, formatTokens(spec.thresholdTokens)),
              h("span", { className: "dsh-ledger-big-unit" }, "tok"),
              h("span", { className: "dsh-ledger-big-pct" }, percent.toFixed(1) + "%")
            ),
            h("p", { className: "dsh-ledger-hint" },
              "窗口 " + formatTokens(windowTokens) + " tok · 输出预留 " + formatTokens(spec.reservedTokens)
              + " tok · 消息预算 " + formatTokens(spec.messageBudget) + " tok"),

            h("div", { className: "dsh-ledger-bar", title: `触发点 ${spec.thresholdTokens} tok` },
              h("div", { className: "dsh-ledger-bar-fill", style: { width: Math.min(100, percent) + "%" } },
                h("div", { className: "dsh-ledger-bar-retain", style: { width: retainShare + "%" } })
              )
            ),
            h("div", { className: "dsh-ledger-bar-legend" },
              h("span", null, h("i", { className: "dsh-ledger-swatch", "data-kind": "retain" }),
                "保留原文 " + formatTokens(spec.retainTokens) + " tok"),
              h("span", null, h("i", { className: "dsh-ledger-swatch", "data-kind": "foldable" }),
                "可压区域 " + formatTokens(Math.max(0, spec.thresholdTokens - spec.retainTokens)) + " tok")
            ),

            h("div", { className: "dsh-ledger-calc" },
              h("div", { className: "dsh-ledger-calc-row", "data-win": cappedByHeadroom ? undefined : "1" },
                h("code", null, "窗口 × " + (spec.thresholdRatio * 100).toFixed(0) + "%"),
                h("span", null, "= " + formatTokens(spec.byRatio) + " tok"),
                cappedByHeadroom ? null : h("em", null, "← 采用")
              ),
              h("div", { className: "dsh-ledger-calc-row", "data-win": cappedByHeadroom ? "1" : undefined },
                h("code", null, "消息预算 − headroom"),
                h("span", null, "= " + formatTokens(spec.byHeadroom) + " tok"),
                cappedByHeadroom ? h("em", null, "← 采用") : null
              ),
              h("div", { className: "dsh-ledger-calc-note" },
                cappedByHeadroom
                  ? "headroom 是绝对值，在这个窗口里它比触发线更紧，所以实际触发点被它压低到 "
                    + percent.toFixed(1) + "%。"
                  : "窗口足够大，headroom 让位于触发线比例，实际触发点就是 "
                    + (spec.thresholdRatio * 100).toFixed(0) + "%。")
            ),

            spec.retainClamped
              ? h("div", { className: "dsh-ledger-note", "data-error": true },
                  "保留比例 " + (spec.retainRatio * 100).toFixed(0) + "% 会让保留段达到或超过触发点，"
                  + "每次压缩都会找不到可安全压缩的区域。已自动下调为 " + formatTokens(spec.retainTokens) + " tok。")
              : null
          )
        : h("p", { className: "dsh-ledger-muted", "data-error": preview?.error ? undefined : true },
            preview?.error ? "" : spec?.reason === "no-window"
              ? "当前会话还没有路由过的模型，无法得到上下文窗口。先发一条消息，或先在别处选好模型。"
              : spec?.reason === "headroom-over-budget"
                ? "预留空间 " + formatTokens(spec.headroomTokens) + " 已吃满消息预算 " + formatTokens(spec.messageBudget) + " tok，永远不会压缩。请调小 headroom。"
                : spec?.reason === "reserved-over-window"
                  ? "输出预留 " + formatTokens(spec.reservedTokens) + " 已超过窗口 " + formatTokens(spec.contextWindow) + " tok。"
                  : "正在读取…"),

      preview?.model
        ? h("p", { className: "dsh-ledger-muted" }, "按当前模型计价：" + preview.model.provider + "/" + preview.model.model)
        : null
    ),

    h("p", { className: "dsh-ledger-muted" }, "命令：/compact-manager status 会打印当前生效的触发点。"),
  );
}


/**
 * Diagnostics, split the way the plugin actually works: the model path and the
 * non-model path.
 *
 * Every earlier attempt grouped by subsystem (ingress vs compaction) and ended up
 * mixing the two strategies inside one group, which left the pane unable to answer
 * the only question that matters — "did the model ever run, and how much did each
 * strategy save?". The two groups below are disjoint: nothing under 非模型压缩
 * spends tokens, nothing under 模型压缩 avoids spending them.
 *
 * Every cell carries a `title`. These numbers are cumulative and shared by every
 * session in the process, so a bare "0" that is really "no need yet" is
 * indistinguishable from "broken" without a hint.
 */
function DiagGroups({ health }) {
  const shaping = health.shaping ?? health.ingress ?? {};
  const model = health.compaction?.model ?? {};
  const mechanical = health.compaction?.mechanical ?? {};
  const lastRun = model.lastBefore || model.lastAfter
    ? `${formatTokens(model.lastBefore)} → ${formatTokens(model.lastAfter)} tok`
    : "尚未运行";

  // The model that answered the most recent run, plus when. Rendered as a full-width
  // row rather than a cell because a provider/model pair plus a timestamp does not fit
  // in a half-width column without truncation — and a truncated model name is exactly
  // the thing this row exists to show.
  const last = model.last ?? {};
  const lastModelLabel = last.provider && last.model
    ? `${last.provider}/${last.model}` + (last.reasoningEffort ? ` · ${last.reasoningEffort}` : "")
    : "尚未运行";
  const lastModelNote = last.at
    ? new Date(last.at).toLocaleString()
    : "";

  // The fold has no model to name, so its "最近一次" row shows the span and the
  // time. `lastFoldAt` is zero until the first fold of the process, which is a
  // different state from "folded, but the numbers were lost".
  const lastFold = mechanical.lastBefore || mechanical.lastAfter
    ? `${formatTokens(mechanical.lastBefore)} → ${formatTokens(mechanical.lastAfter)} tok`
    : "尚未运行";
  const lastFoldNote = mechanical.lastAt ? new Date(mechanical.lastAt).toLocaleString() : "";

  // The group holds two different ways of saving tokens locally — folding old
  // history into a short card, and reshaping oversized tool results — and 共省 is
  // read as the group's total. Summing them here is the honest number: reporting
  // only the shaping half made a fold that saved 67k sit beside "共省 0 tok".
  const mechanicalSaved = (Number(mechanical.savedTokens) || 0) + (Number(shaping.savedTokens) || 0);

  return h("div", { className: "dsh-ledger-diag-groups" },
    h("div", { className: "dsh-ledger-diag-group", "data-kind": "model" },
      h(DiagGroupHead, { title: "模型压缩", note: "调模型生成摘要，会花 token；官方摘要器也算在内" }),
      h("div", { className: "dsh-ledger-grid" },
        // The total ("压缩次数") was removed on request: it was the sum of the two
        // cells below, so it repeated information the split already carried.
        h(DiagCell, {
          label: "接管压缩",
          value: String(model.autoRuns ?? 0),
          title: "自动触发的模型压缩：上下文达到阈值，或官方引擎失败后由本插件接管。你没有点击，是它在自己跑。"
        }),
        h(DiagCell, {
          label: "手动压缩",
          value: String(model.manualRuns ?? 0),
          title: "你主动触发的模型压缩：输入栏「手动模型压缩」按钮，或 /compact-manager 命令。官方摘要器与压缩模型的运行都算在这里。"
        }),
        h(DiagCell, {
          label: "失败",
          value: String(model.failures ?? 0),
          bad: (model.failures ?? 0) > 0,
          title: "模型压缩真正报错的次数：官方摘要器失败与压缩模型失败都计入，因为它们都花掉了一次请求。用户主动取消不计入。"
        }),
        h(DiagCell, {
          label: "共省",
          value: formatTokens(model.savedTokens) + " tok",
          title: "累计省下的 token：每次压缩前后请求估算之差求和。"
        }),
        h(DiagCell, {
          label: "最近一次",
          value: lastRun,
          title: "最近一次成功的模型压缩：压缩前估算 → 压缩后估算。"
        })
      ),
      // Full-width: the model identity is the answer to "which one actually ran",
      // and a fallback needs to name both models, which does not fit half a row.
      h("div", { className: "dsh-ledger-last-model", "data-fellback": last.fellBack ? "1" : undefined },
        h("span", { className: "dsh-ledger-last-model-key" }, "上次用的模型"),
        h("span", { className: "dsh-ledger-last-model-val", title: lastModelLabel }, lastModelLabel),
        lastModelNote ? h("span", { className: "dsh-ledger-last-model-at" }, lastModelNote) : null,
        last.fellBack && last.failedModel
          ? h("span", { className: "dsh-ledger-last-model-note" },
              `模型 1（${last.failedProvider}/${last.failedModel}）失败，已用备用模型`)
          : null
      )
    ),
    h("div", { className: "dsh-ledger-diag-group", "data-kind": "mechanical" },
      h(DiagGroupHead, { title: "非模型压缩", note: "本地改写，不调模型、不花 token" }),
      h("div", { className: "dsh-ledger-grid" },
        // Cell order mirrors the model group on purpose: the two trigger counts
        // first, then 失败, then 共省, then 最近一次. Reading the two groups side by
        // side should compare the same positions, not two different layouts.
        h(DiagCell, {
          label: "手动折页",
          value: String(mechanical.manual ?? 0),
          title: "你点「手动机械压缩」的次数，或 /compact-manager ledger。把旧历史换成短卡。"
        }),
        h(DiagCell, {
          label: "接管折页",
          value: String(mechanical.replaced ?? 0),
          title: "「压缩引擎」选「机械」时，本该调模型的自动路径被改成折页的次数。大于 0 说明该设置在起作用。"
        }),
        h(DiagCell, {
          label: "失败",
          value: String(shaping.failures ?? 0),
          bad: (shaping.failures ?? 0) > 0,
          title: "入境改写被会话拒绝的次数（surface op 格式不符、append 失败等）。一次处理遇到第一个错误就停。"
        }),
        h(DiagCell, {
          label: "共省",
          value: formatTokens(mechanicalSaved) + " tok",
          title: "本组累计省下的估算 token：折页省量 + 入境定形省量。两者都是本地改写，不花 token。"
        }),
        h(DiagCell, {
          label: "最近一次折页",
          value: lastFold,
          title: "最近一次成功的机械折页：折页前估算 → 折页后估算。"
        }),
        // 已定形 / 状态 / 会话 API / 钩住引擎 were removed on request: they were
        // implementation health, not a reading of what the plugin saved. 贴图改写
        // stays as the one reshaping detail the saved-token total cannot convey.
        h(DiagCell, {
          label: "贴图改写",
          value: String(shaping.snapped ?? 0),
          title: "有多少个超大的工具结果被改写成了密排 PNG（省得比原文多才贴）。「允许密图」关闭时恒为 0。"
        })
      ),
      // Full-width row, mirroring 上次用的模型 in the model group: the fold has no
      // model to name, so this row carries the timestamp that group shows on the
      // right of its own last-run row.
      h("div", { className: "dsh-ledger-last-model" },
        h("span", { className: "dsh-ledger-last-model-key" }, "上次折页时间"),
        h("span", { className: "dsh-ledger-last-model-val", title: lastFoldNote || "尚未运行" }, lastFoldNote || "尚未运行")
      )
    )
  );
}


function DiagGroupHead({ title, note }) {
  return h("div", { className: "dsh-ledger-diag-group-head" },
    h("span", { className: "dsh-ledger-diag-group-title" }, title),
    note ? h("span", { className: "dsh-ledger-diag-group-note", title: note }, note) : null
  );
}

function DiagCell({ label, value, bad, title }) {
  return h("div", { className: "dsh-ledger-cell", "data-bad": bad ? "1" : undefined, title: title || undefined },
    h("span", { className: "dsh-ledger-cell-key" }, label),
    h("span", { className: "dsh-ledger-cell-val", title: title || String(value) }, value)
  );
}

function formatTokens(value) {
  const number = Number(value) || 0;
  if (number >= 1000) return (number / 1000).toFixed(number >= 10000 ? 0 : 1) + "k";
  return String(Math.round(number));
}

/**
 * Elapsed time, in the unit that reads best.
 *
 * Sub-second results are the common case for a small probe, and "0.4s" is far more
 * informative there than "400ms" is at ten seconds — so the unit follows the
 * magnitude rather than being fixed.
 */
function formatMs(value) {
  const ms = Math.max(0, Number(value) || 0);
  if (ms < 1000) return Math.round(ms) + " ms";
  if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 2 : 1) + " s";
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.round((ms % 60000) / 1000);
  return minutes + " 分 " + seconds + " 秒";
}


const ICON_PATHS = {
  ingress: ["M12 3v9", "m8 8 4 4 4-4", "M5 16v2a3 3 0 0 0 3 3h8a3 3 0 0 0 3-3v-2"],
  image: ["M4 5h16v14H4z", "m5 16 4-5 3 4 2-2 4 3"],
  gauge: ["M5 17a8 8 0 1 1 14 0", "m12 17 4-5"],
  percent: ["M7 7h.01M17 17h.01", "M17 7 7 17"],
  replace: ["M4 8h12l-3-3", "M20 16H8l3 3"],
  shield: ["M12 4l7 3v5c0 4-3 6.5-7 8-4-1.5-7-4-7-8V7z", "m9 12 2 2 4-4"],
  pulse: ["M3 12h4l2-5 3 10 2-5h7"],
  trash: ["M5 7h14", "M10 4h4", "M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12", "M10 11v6", "M14 11v6"],
  list: ["M4 7h16M4 12h16M4 17h10"],
  model: ["M12 3l7 4v10l-7 4-7-4V7z", "M12 12l7-4", "M12 12v9", "M12 12 5 8"],
  bolt: ["M13 2 4 14h7l-1 8 10-12h-7l1-8z"]
};

function SettingIcon({ name, size }) {
  const paths = ICON_PATHS[name] ?? ICON_PATHS.pulse;
  return h("svg", {
    viewBox: "0 0 24 24",
    width: size || 15,
    height: size || 15,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": "true"
  }, paths.map((d, index) => h("path", { key: index, d })));
}

/**
 * Error boundary for the settings page.
 *
 * Without one, a render-time throw unmounts the whole settings dialog — the user
 * sees a blank page and no explanation. Catching it here keeps the rest of the
 * dialog alive and prints the message, which is also the only way to read such a
 * failure back from a shipped desktop build.
 */
class SectionBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error, info) {
    console.error("[dsh-compact-manager] settings page crashed:", error, info);
  }
  render() {
    const error = this.state.error;
    if (error) {
      return h("div", { className: "dsh-ledger-root" },
        h("div", { className: "dsh-ledger-title" },
          h("span", { className: "dsh-ledger-title-icon", "aria-hidden": "true" }, h(FoldBoltIcon)),
          h("h2", null, "压缩管理")),
        h("p", { className: "dsh-ledger-muted" }, "这个页面渲染时出错了。下面的信息可以直接交给开发者。"),
        h("div", { className: "dsh-ledger-note", "data-error": true }, String(error?.message ?? error)),
        h("div", { className: "dsh-ledger-note" }, String(error?.stack ?? "")),
        h("button", { type: "button", className: "dsh-ledger-btn", onClick: () => this.setState({ error: null }) }, "重试")
      );
    }
    return this.props.children ?? null;
  }
}

// ---------------------------------------------------------------------------
// Settings nav glyph
// ---------------------------------------------------------------------------

/**
 * Why this exists: the settings nav paints its glyph from a fixed table keyed by
 * section id — `navIcon()` in `@deepseek-ai/dsh-client-ui-settings-general` knows
 * account / models / agent-presets / plugins / archived-sessions, and every other
 * id falls back to the settings gear. A slot registration cannot supply its own:
 * the entry carries an `icon` field, but `navIcon(row.id)` never reads it, so
 * passing one changes nothing.
 *
 * So the row is decorated after the fact, the technique dsh-skills-manager uses
 * for the same problem: match the nav button whose label is ours, mark it, and
 * let one owned stylesheet hide the host `svg` and paint the official compact
 * mark as a masked `::before`. Matching on the label (not on position) means the
 * decoration survives reordering and does not touch the other rows. Every marker
 * and the stylesheet are removed again when this fiber unloads, so disabling the
 * plugin restores the host gear exactly.
 */

/**
 * Whether a plugin-detail slot subject names this plugin.
 *
 * The slot is rendered on all three tiers of the plugin manager, and each hands
 * over a different subject shape:
 *
 * - `{ kind: "bundle", pkg }`  — a package's own page, the tier the desktop app
 *   opens for an installed plugin; identified by `pkg.name`.
 * - `{ kind: "row", pkg, row }` — one component row inside a package page, or a
 *   profile entry; identified by `row.moduleName`.
 * - `{ kind: "item", id }`      — an official plugin's card; identified by `id`.
 *
 * Anything else (an unknown shape, a Host that renames the fields) renders
 * nothing rather than throwing: a throw here unmounts the whole detail page.
 */
function ownsSubject(subject) {
  if (!subject || typeof subject !== "object") return false;
  if (subject.kind === "bundle") return subject.pkg?.name === PACKAGE;
  if (subject.kind === "row") return subject.row?.moduleName === PACKAGE;
  if (subject.kind === "item") return subject.id === PACKAGE;
  return false;
}

// ---------------------------------------------------------------------------
// Right-sidebar page
// ---------------------------------------------------------------------------

/** Sidebar tab type identity: unique across every registration, and the key the
 *  body and title register under. The kind is what `openTab` names. */
const SIDEBAR_ID = PACKAGE;
const SIDEBAR_KIND = "compact-manager";

/** Why the last idle check did not fire, in the same words the native panel uses. */
const VERDICT_TEXT = {
  busy: "压缩进行中",
  backoff: "刚注入过，等计数回落",
  blocked: "上次压缩失败，稍后重试",
  unreadable: "计数暂不可读",
  "model-filter": "当前模型不在自动压缩名单内",
  error: "注入失败，稍后重试"
};

/**
 * The compaction manager as a right-sidebar page.
 *
 * The settings page answers "what will happen"; this page answers "what is
 * happening now" without leaving the conversation: how full the context is
 * against its trigger line, how many requests the current channel has served
 * against its wall, and the two manual actions plus cancel. It reads the same
 * Host endpoints the footer and the settings page read (`?sessionId=`,
 * `?threshold=1`) and polls while mounted, so a compaction started from the
 * composer footer is reflected here within a second and the other way around.
 * It keeps no copy of its own config: a write adopts the Host echo.
 */
function SidebarPanel({ sessionId }) {
  const [state, setState] = React.useState(undefined);
  const [threshold, setThreshold] = React.useState(undefined);
  const [models, setModels] = React.useState([]);
  const modelsRequested = React.useRef(false);
  const [overrideKey, setOverrideKey] = React.useState("");
  const [filterBusy, setFilterBusy] = React.useState(false);
  const filterBusyRef = React.useRef(false);
  const [error, setError] = React.useState("");
  const [connError, setConnError] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [armed, setArmed] = React.useState(false);
  const posting = React.useRef(false);

  React.useEffect(() => {
    const abort = new AbortController();
    let timer;
    let revision = 0;
    setState(undefined);
    setThreshold(undefined);
    setError("");
    setConnError("");
    setSending(false);
    setArmed(false);
    setOverrideKey("");
    posting.current = false;
    const poll = async () => {
      const started = revision;
      try {
        const value = await api(`?sessionId=${encodeURIComponent(sessionId)}`, undefined, abort.signal);
        if (!abort.signal.aborted && started === revision && !posting.current) {
          setState(value);
          setConnError("");
        }
      } catch (cause) {
        if (!abort.signal.aborted) setConnError(cause instanceof Error ? cause.message : String(cause));
      }
      if (!abort.signal.aborted) timer = setTimeout(poll, 1200);
    };
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [sessionId]);

  // The trigger line is resolved by the Host from the session's current model,
  // so it is read rather than recomputed here. It only moves when the model or
  // the threshold settings change, hence the 15 s refresh rather than the 1 s
  // poll above.
  const config = state?.config;
  const thresholdKey = config
    ? [config.thresholdOverride, config.thresholdRatio, config.headroomTokens, config.retainRatio].join("|")
    : "";
  React.useEffect(() => {
    if (!thresholdKey) return;
    const abort = new AbortController();
    let timer;
    const load = async () => {
      try {
        const value = await api(`?threshold=1&sessionId=${encodeURIComponent(sessionId)}`, undefined, abort.signal);
        if (!abort.signal.aborted) setThreshold(value);
      } catch {
        // The card falls back to the raw context numbers; nothing to report.
      }
      if (!abort.signal.aborted) timer = setTimeout(load, 15000);
    };
    void load();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [sessionId, thresholdKey]);

  // Fetch the model catalog once per mount: used by both the model-filter list and
  // the per-run temporary model picker.
  React.useEffect(() => {
    if (modelsRequested.current) return;
    modelsRequested.current = true;
    const abort = new AbortController();
    api("?models=1", undefined, abort.signal)
      .then((value) => { if (!abort.signal.aborted) setModels(value.models ?? []); })
      .catch(() => { modelsRequested.current = false; });
    return () => abort.abort();
  }, []);

  // A fold is irreversible, so it takes a second click. The arming decays on its
  // own, and a new job disarms it, exactly like the footer's button.
  React.useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  React.useEffect(() => { setArmed(false); }, [state?.job?.phase]);

  const adopt = (value) => {
    setState((previous) => ({
      ...value,
      context: value.context ?? previous?.context,
      served: value.served ?? previous?.served,
      verdict: value.verdict ?? previous?.verdict,
      health: value.health ?? previous?.health
    }));
  };

  const act = async (action, extra = {}) => {
    if (posting.current) return;
    posting.current = true;
    setSending(true);
    setError("");
    try {
      adopt(await api("", { action, sessionId, ...extra }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      posting.current = false;
      setSending(false);
    }
  };

  // Writes the whole config the Host's schema validates, and adopts its echo.
  // A rejected write rolls the visible value back rather than leaving a switch
  // that looks on and is not.
  const saveConfig = async (patch) => {
    if (!config) return;
    const next = { ...config, enabled: true, ...patch };
    setState((previous) => (previous ? { ...previous, config: next } : previous));
    setError("");
    try {
      const value = await api("", { action: "settings", config: next });
      setState((previous) => (previous ? { ...previous, config: value.config ?? next } : previous));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setState((previous) => (previous ? { ...previous, config } : previous));
    }
  };

  // Serialize rapid checkbox/chip edits so two in-flight writes cannot race and
  // overwrite each other's model list.
  const updateFilter = async (patch) => {
    if (filterBusyRef.current) return;
    filterBusyRef.current = true;
    setFilterBusy(true);
    try {
      await saveConfig(patch);
    } finally {
      filterBusyRef.current = false;
      setFilterBusy(false);
    }
  };

  const job = state?.job;
  const active = job?.phase === "queued" || job?.phase === "running";
  const mechanical = typeof job?.message === "string" && job.message.includes("折页");
  const hybridRunning = typeof job?.message === "string" && job.message.includes("混合压缩");
  let overrideTarget = null;
  if (overrideKey) {
    try {
      const [provider, model] = JSON.parse(overrideKey);
      if (provider && model) overrideTarget = { provider, model };
    } catch {
      overrideTarget = null;
    }
  }
  const confirmFold = config?.confirmFold !== false;
  const onFold = () => {
    if (sending || active) return;
    if (confirmFold && !armed) {
      setArmed(true);
      return;
    }
    setArmed(false);
    void act("mechanical");
  };

  const context = state?.context;
  const used = Number(context?.usedTokens) || 0;
  const windowTokens = Number(context?.contextWindow) || 0;
  const percent = windowTokens > 0 ? (used / windowTokens) * 100 : 0;
  const spec = threshold?.spec;
  const known = spec?.known === true;
  const thresholdPercent = known ? spec.thresholdPercent : 0;
  const thresholdTokens = known ? spec.thresholdTokens : 0;
  const retainTokens = known ? spec.retainTokens : 0;
  const reached = known && percent >= thresholdPercent;

  const served = state?.served;
  const limit = served?.limit ?? config?.callLimit ?? 0;
  const calls = served?.calls ?? 0;
  const servedReached = served?.reached === true;
  const remaining = served?.remaining ?? Math.max(0, limit - calls);
  const servedPercent = limit > 0 ? Math.min(100, (calls / limit) * 100) : 0;
  const verdict = state?.verdict;
  const verdictText = verdict && !verdict.fired && VERDICT_TEXT[verdict.reason] ? VERDICT_TEXT[verdict.reason] : "";

  const health = state?.health;
  const modelStats = health?.compaction?.model ?? {};
  const mechStats = health?.compaction?.mechanical ?? {};
  const folds = (mechStats.manual ?? 0) + (mechStats.replaced ?? 0);
  const savedTokens = (modelStats.savedTokens ?? 0) + (mechStats.savedTokens ?? 0);
  const lastModel = modelStats.lastBefore || modelStats.lastAfter
    ? formatTokens(modelStats.lastBefore) + " → " + formatTokens(modelStats.lastAfter)
    : "";
  const lastFold = mechStats.lastBefore || mechStats.lastAfter
    ? formatTokens(mechStats.lastBefore) + " → " + formatTokens(mechStats.lastAfter)
    : "";

  const engine = state?.engine;
  const phase = sending ? "sending" : job?.phase ?? "idle";
  const primaryLabel = sending
    ? "正在提交…"
    : job?.phase === "queued"
      ? "等待当前步骤结束…"
      : job?.phase === "running"
        ? (mechanical ? "正在折页…" : "正在压缩…")
        : (overrideTarget ? "用所选模型压缩" : "模型压缩");
  const foldLabel = armed ? "再点一次确认" : active && mechanical ? "正在折页…" : "机械折页";

  return h("div", { className: "dsh-cm-side", "data-phase": phase },
    h("header", { className: "dsh-cm-head" },
      h("span", { className: "dsh-cm-mark", "aria-hidden": "true" }, h(FoldBoltIcon, { size: 18 })),
      h("div", { className: "dsh-cm-head-text" },
        h("h2", { className: "dsh-cm-head-title" }, "压缩管理"),
        h("p", { className: "dsh-cm-head-sub" }, "上下文与自动压缩")
      ),
      health ? h("span", { className: "dsh-cm-ver" }, "v" + health.version) : null
    ),

    connError ? h("div", { className: "dsh-cm-error", role: "alert" }, connError) : null,
    error ? h("div", { className: "dsh-cm-error", role: "alert" }, error) : null,
    state === undefined && !connError ? h("div", { className: "dsh-cm-loading" }, "读取中…") : null,

    // --- context occupancy, against the resolved trigger line ----------------
    h("section", { className: "dsh-cm-card" },
      h("div", { className: "dsh-cm-card-head" },
        h("span", { className: "dsh-cm-card-title" },
          h(SettingIcon, { name: "gauge", size: 13 }), "上下文占用"),
        windowTokens > 0 ? h("span", { className: "dsh-cm-pill" }, percent.toFixed(1) + "%") : null
      ),
      windowTokens > 0
        ? h(React.Fragment, null,
            h("div", { className: "dsh-cm-gauge" },
              h("span", { className: "dsh-cm-gauge-num" }, percent.toFixed(1), h("small", null, "%")),
              h("span", { className: "dsh-cm-gauge-sub" },
                formatTokens(used) + " / " + formatTokens(windowTokens) + " tok")
            ),
            h("div", { className: "dsh-cm-track", "data-tone": reached ? "over" : undefined },
              h("div", { className: "dsh-cm-track-fill", style: { width: Math.min(100, percent) + "%" } }),
              known
                ? h("div", {
                    className: "dsh-cm-track-mark",
                    style: { left: Math.min(100, thresholdPercent) + "%" },
                    title: "触发线 " + formatTokens(thresholdTokens) + " tok"
                  })
                : null
            ),
            h("div", { className: "dsh-cm-legend" },
              h("span", null, h("i", { className: "dsh-cm-swatch" }), "已用 " + formatTokens(used)),
              known
                ? h("span", null, h("i", { className: "dsh-cm-swatch", "data-kind": "threshold" }),
                    "触发线 " + formatTokens(thresholdTokens) + " · " + thresholdPercent.toFixed(1) + "%")
                : null,
              known
                ? h("span", null, h("i", { className: "dsh-cm-swatch", "data-kind": "retain" }),
                    "保留 " + formatTokens(retainTokens))
                : null
            ),
            reached
              ? h("p", { className: "dsh-cm-note", "data-tone": "warn" },
                  state?.autoModel?.filterOn && !state?.autoModel?.matched
                    ? "已到触发线，但当前模型不在自动压缩名单内，不会自动压缩。"
                    : "已到触发线：下一回合空闲时自动压缩。")
              : null,
            context?.corrected
              ? h("p", { className: "dsh-cm-note" },
                  context.reason === "invalid-usage"
                    ? "已排除异常历史用量，当前按消息和工具估算。"
                    : "已按新模型的上下文容量重新估算。")
              : null
          )
        : h("p", { className: "dsh-cm-note" },
            state === undefined ? "读取中…" : "当前会话还没有路由过的模型，先发一条消息。")
    ),

    // --- the automatic path: engine, and the request-count clock ------------
    h("section", { className: "dsh-cm-card" },
      h("div", { className: "dsh-cm-card-head" },
        h("span", { className: "dsh-cm-card-title" },
          h(SettingIcon, { name: "pulse", size: 13 }), "自动压缩"),
        config ? h(EngineChoice, { config, onPick: (patch) => void saveConfig(patch) }) : null
      ),
      config
        ? h(React.Fragment, null,
            h("p", { className: "dsh-cm-note" },
              engine === "ledger"
                ? "引擎为「机械」：自动压缩（阈值与回复数）都走本地折页，不调模型、不花 token，保留近期原文。"
                : engine === "hybrid"
                  ? "引擎为「混合」：自动压缩先本地裁掉超大工具结果（0 token），保留近期原文，再用压缩模型摘要。"
                  : "引擎为「模型」：自动压缩用全局压缩模型或官方摘要器生成摘要；官方失败后由兜底模型接手。"),
            h("div", { className: "dsh-cm-row" },
              h("span", { className: "dsh-cm-row-label" }, "限定模型自动压缩"),
              h("span", { className: "dsh-cm-switch-state", "aria-hidden": "true" },
                config.autoModelFilter ? "已开" : "已关"),
              h("button", {
                type: "button",
                role: "switch",
                className: "dsh-cm-switch",
                "aria-label": "限定模型自动压缩",
                "aria-checked": Boolean(config.autoModelFilter),
                "data-on": config.autoModelFilter ? "1" : undefined,
                disabled: filterBusy,
                onClick: () => void saveConfig({ autoModelFilter: !config.autoModelFilter })
              }, h("span", { className: "dsh-cm-switch-knob", "aria-hidden": "true" }))
            ),
            h("p", { className: "dsh-cm-note" },
              config.autoModelFilter
                ? "只有名单内的模型会自动压缩；其它模型的会话不自动压缩，手动压缩始终可用。"
                : "目前所有模型都会自动压缩；开启上方开关后，可只让指定渠道模型自动压缩。"),
            config.autoModelFilter
              ? h(ModelFilterBox, {
                  models,
                  selected: config.autoModels || [],
                  current: state?.autoModel?.current || null,
                  disabled: filterBusy,
                  onChange: (autoModels) => void updateFilter({ autoModels })
                })
              : null,
            h("div", { className: "dsh-cm-row" },
              h("span", { className: "dsh-cm-row-label" }, "按上下文回复数自动压缩"),
              h("span", { className: "dsh-cm-switch-state", "aria-hidden": "true" },
                config.turnTrigger ? "已开" : "已关"),
              h("button", {
                type: "button",
                role: "switch",
                className: "dsh-cm-switch",
                "aria-label": "按上下文回复数自动压缩",
                "aria-checked": Boolean(config.turnTrigger),
                "data-on": config.turnTrigger ? "1" : undefined,
                disabled: !config,
                onClick: () => void saveConfig({ turnTrigger: !config.turnTrigger })
              }, h("span", { className: "dsh-cm-switch-knob", "aria-hidden": "true" }))
            ),
            h("div", { className: "dsh-cm-served" },
              h("div", { className: "dsh-cm-served-head" },
                h("span", { className: "dsh-cm-served-title" }, "上下文内模型回复"),
                served
                  ? h("b", { className: "dsh-cm-served-num" }, calls + " / " + limit)
                  : h("b", { className: "dsh-cm-served-num" }, "触发线 " + limit + " 次"),
                served
                  ? h("span", {
                      className: "dsh-cm-served-rem",
                      "data-tone": served.allowed === false ? "warn" : undefined
                    }, served.allowed === false ? "本模型不自动压缩" : servedReached ? "已达触发线" : "还差 " + remaining + " 条")
                  : null
              ),
              served
                ? h("div", { className: "dsh-cm-track dsh-cm-track-slim", "data-tone": servedReached ? "warn" : undefined },
                    h("div", { className: "dsh-cm-track-fill", style: { width: servedPercent + "%" } }))
                : null,
              served?.channel ? h("p", { className: "dsh-cm-channel" }, "渠道 " + served.channel) : null,
              served && served.ok === false
                ? h("p", { className: "dsh-cm-note", "data-tone": "warn" }, "会话日志暂时读不到回复数。")
                : null,
              state === undefined
                ? h("p", { className: "dsh-cm-note" }, "读取中…")
                : state.served === null
                  ? h("p", { className: "dsh-cm-note" }, "当前会话还没有模型请求，先发一条消息。")
                  : !served
                    ? h("p", { className: "dsh-cm-note" }, "重启引擎后显示回复数进度。")
                    : null,
              verdictText
                ? h("p", { className: "dsh-cm-note", "data-tone": "warn" }, "上次检查：" + verdictText)
                : null
            )
          )
        : null
    ),

    // --- the manual path ------------------------------------------------------
    h("section", { className: "dsh-cm-card" },
      h("div", { className: "dsh-cm-card-head" },
        h("span", { className: "dsh-cm-card-title" },
          h(SettingIcon, { name: "bolt", size: 13 }), "手动压缩")
      ),
      h("div", { className: "dsh-cm-model-pick" },
        h("span", { className: "dsh-cm-row-label" }, "本次模型"),
        h("select", {
          className: "dsh-cm-select",
          value: overrideKey,
          "aria-label": "本次临时使用的压缩模型",
          disabled: sending || active,
          onChange: (event) => setOverrideKey(event.target.value)
        },
          h("option", { value: "" },
            config?.model ? `全局默认（${config.provider}/${config.model}）` : "全局默认（按压缩方式设置）"),
          models.map((m) => h("option", {
            key: JSON.stringify([m.provider, m.id]),
            value: JSON.stringify([m.provider, m.id])
          }, `${m.name || m.id} · ${m.provider}`))
        )
      ),
      h("div", { className: "dsh-cm-actions" },
        h("button", {
          type: "button",
          className: "dsh-cm-btn dsh-cm-btn-primary",
          disabled: sending || !state?.available || active,
          onClick: () => void (overrideTarget ? act("override", { target: overrideTarget }) : act("configured"))
        }, primaryLabel),
        h("button", {
          type: "button",
          className: "dsh-cm-btn",
          disabled: sending || !state?.available || active,
          title: "混合压缩：先本地裁大工具结果，保留近期原文，再用压缩模型摘要",
          onClick: () => void act("hybrid")
        }, active && hybridRunning ? "正在混合压缩…" : "混合压缩"),
        h("button", {
          type: "button",
          className: "dsh-cm-btn",
          "data-armed": armed ? "1" : undefined,
          disabled: sending || active,
          title: armed
            ? "再点一次把旧历史换成短卡，不可恢复"
            : "机械折页：把旧历史换成短卡，不调模型，不花 token"
              + (confirmFold ? "（需再点一次确认）" : ""),
          onClick: onFold
        }, foldLabel),
        active
          ? h("button", {
              type: "button",
              className: "dsh-cm-btn dsh-cm-btn-ghost",
              disabled: sending,
              onClick: () => void act("cancel")
            }, "取消")
          : null
      ),
      overrideTarget
        ? h("p", { className: "dsh-cm-note", "data-tone": "warn" },
            `本次临时使用 ${overrideTarget.provider}/${overrideTarget.model}（仅「用所选模型压缩」生效，不改全局默认）`)
        : null,
      armed
        ? h("p", { className: "dsh-cm-note", "data-tone": "warn" }, "这会把旧历史换成短卡，不可恢复。再点一次确认。")
        : null,
      job?.message
        ? h("p", { className: "dsh-cm-note" },
            job.message + (job.phase === "done" && job.beforeTokens !== undefined && job.afterTokens !== undefined
              ? " " + Math.round(job.beforeTokens / 1000) + "K → " + Math.round(job.afterTokens / 1000) + "K"
              : ""))
        : null,
      state && !state.available
        ? h("p", { className: "dsh-cm-note", "data-tone": "warn" }, "当前会话的 Compact 后端尚未就绪。")
        : null
    ),

    // --- what both paths have done so far ------------------------------------
    h("section", { className: "dsh-cm-card" },
      h("div", { className: "dsh-cm-card-head" },
        h("span", { className: "dsh-cm-card-title" },
          h(SettingIcon, { name: "list", size: 13 }), "累计")
      ),
      h("div", { className: "dsh-cm-stats" },
        h("div", { className: "dsh-cm-stat" },
          h("b", null, String(modelStats.compactions ?? 0)),
          h("span", null, "模型压缩")),
        h("div", { className: "dsh-cm-stat" },
          h("b", null, String(folds)),
          h("span", null, "折页")),
        h("div", { className: "dsh-cm-stat" },
          h("b", null, formatTokens(savedTokens)),
          h("span", null, "节省 tok"))
      ),
      lastModel ? h("p", { className: "dsh-cm-note" }, "最近一次模型压缩 " + lastModel + " tok") : null,
      lastFold ? h("p", { className: "dsh-cm-note" }, "最近一次折页 " + lastFold + " tok") : null
    ),

    h("p", { className: "dsh-cm-foot" }, "阈值、模型与诊断在 设置 → 压缩管理。")
  );
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

const inject = ["slots"];
const name = PACKAGE + "-client";

function apply(ctx) {
  // One owned <style> element, keyed by plugin so a reload replaces it instead of
  // stacking a second copy, and removed when this fiber unloads.
  ctx.effect(() => {
    const id = PACKAGE + "/style.css";
    let tag = document.querySelector("style[data-plugin-css=" + JSON.stringify(id) + "]");
    if (tag === null) {
      tag = document.createElement("style");
      tag.dataset.plugin = PACKAGE;
      tag.dataset.pluginCss = id;
      document.head.appendChild(tag);
    }
    tag.textContent = CSS;
    return () => { tag.remove(); };
  }, PACKAGE + ": css");

  ctx.slots.inject("conversation.input.right", () => ctx.slots.register({
    name: "conversation.input.right",
    id: "compact-manager-popup-anchor",
    order: 100,
    inject: (sessionId) => ({ sessionId })
  }, PopupBridge));

  // The settings pane owns the form. `label` is what the settings nav shows, and
  // `SectionBoundary` keeps a render-time throw from unmounting the whole dialog.
  ctx.slots.inject("settings.section", () => ctx.slots.register({
    name: "settings.section",
    id: "compact-manager",
    order: 18,
    label: () => "压缩管理"
  }, () => h(SectionBoundary, null, h(SettingsPanel))));

  // The icon beside that nav row. The shell renders
  // `renderSlot("settings.section.icon", { size: 16, active }, { only: row.id,
  // fallback: navIcon(row.id) })`, so an unregistered id falls back to the generic
  // gear. Registering here is what turns that gear into the compaction mark —
  // this used to be done by hiding the fallback with CSS and painting a pseudo
  // element, which left the gear visible because it sits in a wrapper span.
  // `{ only: id }` scopes it: the slot is rendered once per settings row.
  ctx.slots.inject("settings.section.icon", () => ctx.slots.register({
    name: "settings.section.icon",
    id: "compact-manager",
    order: 18
  }, (props) => h(FoldBoltIcon, { size: props?.size ?? 16 })));

  // The right-sidebar page. Composed as an optional dependency: a host without
  // the sidebar service keeps the composer footer and the settings page instead
  // of losing the whole client entry to a missing injection.
  //
  // Two-stage registration, the same path a built-in tab type takes: the static
  // type (identity, kind, guide card) and the keyed body slot. A page type names
  // no resource patterns — it is opened by kind from the sidebar's guide.
  ctx.inject(["sidebarRightTabs"], (scope) => {
    const disposers = [];
    const own = (dispose) => { if (typeof dispose === "function") disposers.push(dispose); };
    try {
      own(scope.sidebarRightTabs.register({
        id: SIDEBAR_ID,
        kind: SIDEBAR_KIND,
        title: () => "压缩管理",
        guide: [{
          id: SIDEBAR_ID,
          order: 40,
          title: () => "压缩管理",
          description: () => "上下文占用、自动触发与手动压缩",
          icon: FoldBoltIcon
        }]
      }));
      own(scope.slots.inject("sidebar.right.pane.tab", () => scope.slots.register({
        name: "sidebar.right.pane.tab",
        key: SIDEBAR_ID,
        inject: (sessionId) => ({ sessionId })
      }, (props) => h(SectionBoundary, null, h(SidebarPanel, props)))));
    } catch (error) {
      for (const dispose of disposers) {
        try { dispose(); } catch { /* the registration is already gone */ }
      }
      console.error("[dsh-compact-manager] sidebar page failed to register:", error);
      return undefined;
    }
    return () => {
      for (const dispose of disposers) {
        try { dispose(); } catch { /* the registration is already gone */ }
      }
    };
  });

  // The plugin detail page alternative, disabled: the same form used to render
  // inside the plugin's own detail page. Kept as a comment rather than deleted so
  // moving it back is one uncomment. `ownsSubject` below is kept for the same
  // reason — it is only needed by this registration.
  //
  // ctx.slots.inject("plugins.detail.section", () => ctx.slots.register({
  //   name: "plugins.detail.section",
  //   id: "compact-manager",
  //   order: 18
  // }, (props) => (ownsSubject(props?.subject) ? h(SectionBoundary, null, h(SettingsPanel)) : null)));
}

exports.PopupBridge = PopupBridge;
exports.CompactFooter = CompactFooter;
exports.SettingsPanel = SettingsPanel;
exports.SidebarPanel = SidebarPanel;
exports.DiagGroups = DiagGroups;
exports.DiagCell = DiagCell;
exports.TriggerPane = TriggerPane;
exports.FoldBoltIcon = FoldBoltIcon;
exports.apply = apply;
exports.inject = inject;
exports.name = name;

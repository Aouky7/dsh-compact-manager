/**
 * Stylesheet for the plugin.
 *
 * Two independent sheets are combined rather than one being rewritten into the
 * other's prefix. The vendored sheet is scoped under `.dsh-cs-` and is copied
 * verbatim (the ring/satellite animation depends on exact rules); the sheet below
 * is scoped under `.dsh-ledger-` and covers the popup footer rows and the
 * settings page.
 *
 * The prefixes already differ, so nothing had to be renamed — but the ledger half
 * gained a few rules the original did not need: the second popup button, the
 * select/wide input controls the page uses, and a tabpane that holds form
 * rows instead of a card list.
 */

export const LEDGER_CSS = [
  // --- second popup button (mechanical fold) --------------------------------
  // Sits directly under the model button, same width and rhythm, but visually
  // secondary: it is the cheaper action, not the default one.
  ".dsh-cs-ledger{color:var(--dsw-alias-label-secondary);background:transparent;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l4);gap:5px;display:inline-flex;align-items:center;justify-content:center}",
  ".dsh-cs-ledger:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover);filter:none}",
  ".dsh-cs-ledger .dsh-cs-button-status{justify-content:center}",
  // An armed confirmation has to read as different from the idle button, or the
  // second click looks like it was ignored.
  ".dsh-cs-ledger[data-armed='1']{color:var(--dsw-alias-state-warning-primary,#f59e0b);box-shadow:inset 0 0 0 1px currentColor;background:color-mix(in srgb,currentColor 8%,transparent)}",
  // The footer is a column of buttons; the second one must not stretch under the
  // status rows that follow it.
  ".dsh-cs-content>.dsh-cs-ledger{align-self:stretch}",
  // The vendored sheet animates every `.dsh-cs-compact` inside a running footer,
  // and the fold button carries that class too — so a model compaction used to
  // set the unused fold button shimmering as if it were the one working. The
  // shimmer belongs to whichever button is actually running: the model one, or
  // the fold button when the fold itself is the job.
  ".dsh-cs-ledger:before{animation:none!important;opacity:0!important}",
  ".dsh-cs-content [data-phase] .dsh-cs-ledger:before{animation:none!important;opacity:0!important}",
  // Nothing arrives while a fold runs, but the button is still the active one:
  // it gets a steady tint instead of a sweep that would imply unknown progress.
  ".dsh-cs-content[data-phase=running] .dsh-cs-ledger[data-fold='1']:before{opacity:1!important;animation:none!important;transform:none;background:color-mix(in srgb,currentColor 10%,transparent)}",

  // --- progress bar on the model button -------------------------------------
  // Sits on the button's own bottom edge, behind the label, so the count and the
  // bar read as one object. The shimmer sweep that runs while a job is active
  // stays above it. `--dsh-cs-fill` is set inline from the Host's completed/total,
  // which is the only progress number the checkpoints actually produce.
  ".dsh-cs-bar{pointer-events:none;position:absolute;left:0;right:0;bottom:0;height:2px;z-index:0;background:color-mix(in srgb,currentColor 14%,transparent)}",
  ".dsh-cs-bar:after{content:\"\";position:absolute;inset:0;width:var(--dsh-cs-fill,0%);background:currentColor;transition:width .35s ease-out}",
  // Without a bar the font weight jump to the count would shift the centred label;
  // tabular figures keep the two numbers from re-centring on every tick.
  ".dsh-cs-compact[data-progress='1'] .dsh-cs-progress{font-variant-numeric:tabular-nums}",

  // --- settings page --------------------------------------------------------
  ".dsh-ledger-root{box-sizing:border-box;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.45;max-width:640px;flex-direction:column;display:flex;gap:10px}",
  ".dsh-ledger-title{align-items:center;gap:8px;display:flex;margin:0}",
  ".dsh-ledger-title h2{margin:0;font-size:20px;line-height:28px}",
  ".dsh-ledger-title-icon{width:16px;height:16px;color:var(--dsw-alias-label-secondary);flex:none;display:inline-grid;place-items:center}",
  ".dsh-ledger-title-icon svg{width:16px;height:16px}",
  ".dsh-ledger-muted{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;margin:0}",
  ".dsh-ledger-tabs{align-items:center;gap:2px;display:inline-flex;padding:2px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 9%,transparent);margin:2px 0}",
  ".dsh-ledger-tab{align-items:center;gap:5px;border:none;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:12px;line-height:1;padding:5px 10px;border-radius:7px;display:inline-flex}",
  ".dsh-ledger-tab:hover{color:var(--dsw-alias-label-primary)}",
  ".dsh-ledger-tab[data-active='1']{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);box-shadow:0 0 0 .5px var(--dsw-alias-border-l2)}",
  ".dsh-ledger-tab-badge{color:var(--dsw-alias-label-caption);font-variant-numeric:tabular-nums}",
  ".dsh-ledger-tabpane{display:flex;flex-direction:column;gap:0;min-width:0}",
  ".dsh-ledger-row{flex-direction:column;gap:3px;padding:7px 0;display:flex;min-width:0}",
  ".dsh-ledger-row+.dsh-ledger-row{border-top:.5px solid var(--dsw-alias-border-l2)}",
  ".dsh-ledger-row-head{align-items:center;gap:8px;display:flex;min-height:24px;min-width:0}",
  ".dsh-ledger-row-label{min-width:0;color:var(--dsw-alias-label-primary);flex:1;font-size:12.5px;font-weight:500;line-height:1.4}",
  ".dsh-ledger-row-icon{flex:none;width:22px;height:22px;border-radius:6px;display:inline-grid;place-items:center;color:var(--dsw-alias-label-secondary);background:color-mix(in srgb,var(--dsw-alias-label-secondary) 10%,transparent)}",
  ".dsh-ledger-hint{color:var(--dsw-alias-label-tertiary);margin:0 0 0 30px;font-size:11.5px;line-height:1.45}",
  ".dsh-ledger-check{margin:0;accent-color:var(--dsw-alias-brand-primary);flex:none}",
  ".dsh-ledger-input{box-sizing:border-box;width:104px;max-width:100%;height:28px;border:.5px solid var(--dsw-alias-border-l4);border-radius:7px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;font-variant-numeric:tabular-nums;padding:0 9px}",
  ".dsh-ledger-input:focus-visible{border-color:var(--dsw-alias-brand-primary);outline:none}",
  ".dsh-ledger-input:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}",
  ".dsh-ledger-select{box-sizing:border-box;height:28px;max-width:190px;border:.5px solid var(--dsw-alias-border-l4);border-radius:7px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;padding:0 6px}",
  ".dsh-ledger-select-wide{max-width:280px}",
  ".dsh-ledger-select:focus-visible{border-color:var(--dsw-alias-brand-primary);outline:none}",
  ".dsh-ledger-num{align-items:center;gap:6px;display:inline-flex}",
  ".dsh-ledger-suffix{color:var(--dsw-alias-label-caption);font-size:11px;min-width:22px}",
  ".dsh-ledger-seg{align-items:center;gap:2px;display:inline-flex;padding:2px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 10%,transparent)}",
  ".dsh-ledger-seg-btn{border:none;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:11.5px;line-height:1;padding:5px 9px;border-radius:6px}",
  ".dsh-ledger-seg-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary)}",
  ".dsh-ledger-seg-btn[data-active='1']{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);box-shadow:0 0 0 .5px var(--dsw-alias-border-l2)}",
  ".dsh-ledger-seg-btn:disabled{opacity:.55;cursor:default}",
  ".dsh-ledger-note{margin-top:2px;color:var(--dsw-alias-label-tertiary);font-size:12px;white-space:pre-wrap}",
  ".dsh-ledger-note[data-error]{color:var(--dsw-alias-state-error-primary)}",
  ".dsh-ledger-save{align-self:flex-start;margin-top:10px}",
  ".dsh-ledger-btn{align-items:center;gap:5px;border:.5px solid var(--dsw-alias-border-l4);border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:12px;padding:4px 10px;display:inline-flex}",
  ".dsh-ledger-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}",
  ".dsh-ledger-btn:disabled{opacity:.55;cursor:default}",
  ".dsh-ledger-ver{color:var(--dsw-alias-label-caption);font-size:11px;font-variant-numeric:tabular-nums}",

  // --- trigger result -------------------------------------------------------
  ".dsh-ledger-result{border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-3) 60%,transparent);padding:8px 10px 10px;margin:10px 0 2px;display:flex;flex-direction:column;gap:4px}",
  ".dsh-ledger-result-head{align-items:center;gap:8px;display:flex;justify-content:space-between}",
  ".dsh-ledger-result-title{align-items:center;gap:5px;color:var(--dsw-alias-label-caption);font-size:11px;display:inline-flex}",
  ".dsh-ledger-big{align-items:baseline;gap:6px;display:flex;flex-wrap:baseline;padding:2px 0}",
  ".dsh-ledger-big-num{color:var(--dsw-alias-label-primary);font-size:22px;font-weight:600;font-variant-numeric:tabular-nums;line-height:1.2}",
  ".dsh-ledger-big-unit{color:var(--dsw-alias-label-caption);font-size:12px}",
  ".dsh-ledger-big-pct{color:var(--dsw-alias-label-secondary);font-size:13px;font-variant-numeric:tabular-nums;margin-left:auto}",
  ".dsh-ledger-bar{height:8px;border-radius:4px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 14%,transparent);overflow:hidden;margin:4px 0 2px}",
  ".dsh-ledger-bar-fill{height:100%;border-radius:4px;background:color-mix(in srgb,var(--dsw-alias-label-primary) 42%,transparent);display:flex;align-items:stretch;transition:width .18s ease}",
  ".dsh-ledger-bar-retain{height:100%;background:color-mix(in srgb,var(--dsw-alias-label-primary) 78%,transparent)}",
  ".dsh-ledger-bar-legend{align-items:center;gap:14px;color:var(--dsw-alias-label-caption);font-size:11px;display:flex;flex-wrap:wrap;padding:2px 0 4px}",
  ".dsh-ledger-bar-legend>span{align-items:center;gap:5px;display:inline-flex}",
  ".dsh-ledger-swatch{width:9px;height:9px;border-radius:2px;flex:none}",
  ".dsh-ledger-swatch[data-kind='retain']{background:color-mix(in srgb,var(--dsw-alias-label-primary) 78%,transparent)}",
  ".dsh-ledger-swatch[data-kind='foldable']{background:color-mix(in srgb,var(--dsw-alias-label-primary) 42%,transparent)}",
  ".dsh-ledger-calc{display:flex;flex-direction:column;gap:2px;padding:4px 0 2px;font-variant-numeric:tabular-nums}",
  ".dsh-ledger-calc-row{align-items:baseline;gap:8px;color:var(--dsw-alias-label-tertiary);font-size:11.5px;display:flex;flex-wrap:wrap;padding:2px 0}",
  ".dsh-ledger-calc-row code{color:var(--dsw-alias-label-caption);font-family:inherit;font-size:11.5px}",
  ".dsh-ledger-calc-row[data-win='1']{color:var(--dsw-alias-label-secondary)}",
  ".dsh-ledger-calc-row[data-win='1'] code{color:var(--dsw-alias-label-primary);font-weight:600}",
  ".dsh-ledger-calc-row em{margin-left:auto;color:var(--dsw-alias-label-primary);font-size:11px;font-style:normal}",
  ".dsh-ledger-calc-note{color:var(--dsw-alias-label-tertiary);font-size:11.5px;line-height:17px;padding:2px 0 0}",

  // --- connectivity probe ---------------------------------------------------
  ".dsh-ledger-probe{border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 10px 9px;margin:10px 0 2px;display:flex;flex-direction:column;gap:6px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-3) 45%,transparent)}",
  ".dsh-ledger-probe-head{align-items:center;gap:6px;display:flex;flex-wrap:wrap}",
  ".dsh-ledger-probe-title{color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600}",
  ".dsh-ledger-probe-note{color:var(--dsw-alias-label-caption);font-size:11px;margin-left:auto}",
  ".dsh-ledger-probe-controls{align-items:center;gap:6px;display:flex}",
  ".dsh-ledger-probe-label{color:var(--dsw-alias-label-caption);font-size:11px}",
  ".dsh-ledger-probe-buttons{display:flex;gap:6px;flex-wrap:wrap}",
  ".dsh-ledger-probe-btn{flex:1 1 140px;min-width:0;justify-content:center;align-items:center;display:inline-flex;gap:4px}",
  ".dsh-ledger-probe-btn[data-running='1']{opacity:.75}",
  ".dsh-ledger-probe-sub{color:var(--dsw-alias-label-caption);font-size:10.5px;font-style:normal;margin-left:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:9em;display:inline-block;vertical-align:bottom}",
  ".dsh-ledger-probe-result{border-radius:6px;padding:5px 8px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 6%,transparent);display:flex;flex-direction:column;gap:2px}",
  ".dsh-ledger-probe-result[data-ok='1']{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#2e9e5b) 10%,transparent)}",
  ".dsh-ledger-probe-result[data-ok='0']{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}",
  ".dsh-ledger-probe-line{align-items:baseline;gap:8px;display:flex;flex-wrap:wrap}",
  ".dsh-ledger-probe-verdict{font-size:11.5px;font-weight:600}",
  ".dsh-ledger-probe-result[data-ok='1'] .dsh-ledger-probe-verdict{color:var(--dsw-alias-state-success-primary,#2e9e5b)}",
  ".dsh-ledger-probe-result[data-ok='0'] .dsh-ledger-probe-verdict{color:var(--dsw-alias-state-error-primary)}",
  ".dsh-ledger-probe-ms{color:var(--dsw-alias-label-primary);font-size:12px;font-variant-numeric:tabular-nums;font-weight:600}",
  ".dsh-ledger-probe-dim{color:var(--dsw-alias-label-caption);font-size:11px;margin-left:auto}",
  ".dsh-ledger-probe-detail{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;word-break:break-word}",
  ".dsh-ledger-probe-preview{color:var(--dsw-alias-label-caption);font-size:10.5px;line-height:15px;white-space:pre-wrap;max-height:44px;overflow:hidden;border-left:2px solid color-mix(in srgb,var(--dsw-alias-label-caption) 30%,transparent);padding-left:6px;margin-top:1px}",

  // --- diagnostics ----------------------------------------------------------
  ".dsh-ledger-diag-head{align-items:center;gap:8px;display:flex;padding:6px 0 2px}",
  ".dsh-ledger-diag-groups{display:flex;flex-direction:column;gap:10px;margin:2px 0}",
  ".dsh-ledger-diag-group{display:flex;flex-direction:column;gap:2px;min-width:0}",
  ".dsh-ledger-diag-group-head{align-items:baseline;gap:8px;display:flex;flex-wrap:wrap;padding:2px 0 1px}",
  ".dsh-ledger-diag-group-title{color:var(--dsw-alias-label-primary);font-size:12px;font-weight:600}",
  ".dsh-ledger-diag-group-note{color:var(--dsw-alias-label-caption);font-size:11px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  ".dsh-ledger-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 8px;margin:4px 0 2px}",
  ".dsh-ledger-cell{align-items:baseline;gap:6px;border-radius:6px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 6%,transparent);padding:5px 8px;display:flex;min-width:0}",
  ".dsh-ledger-cell-key{color:var(--dsw-alias-label-caption);font-size:11px;flex:none}",
  ".dsh-ledger-cell-val{color:var(--dsw-alias-label-secondary);font-size:12px;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  ".dsh-ledger-cell[data-bad='1'] .dsh-ledger-cell-val{color:var(--dsw-alias-state-error-primary)}",
  ".dsh-ledger-last-model{align-items:baseline;gap:6px;border-radius:6px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 6%,transparent);padding:5px 8px;display:flex;flex-wrap:wrap;min-width:0;margin-top:2px}",
  ".dsh-ledger-last-model-key{color:var(--dsw-alias-label-caption);font-size:11px;flex:none}",
  ".dsh-ledger-last-model-val{color:var(--dsw-alias-label-secondary);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1 1 auto}",
  ".dsh-ledger-last-model-at{color:var(--dsw-alias-label-caption);font-size:10.5px;flex:none;font-variant-numeric:tabular-nums}",
  ".dsh-ledger-last-model-note{flex-basis:100%;color:var(--dsw-alias-state-warning-primary,#b07d1a);font-size:10.5px;line-height:15px}",
  ".dsh-ledger-last-model[data-fellback='1']{background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#b07d1a) 10%,transparent)}",

  // --- right-sidebar page ---------------------------------------------------
  // The pane owns its padding: the sidebar's tab body is a full-height flex
  // column with no inset of its own, so this root scrolls and breathes.
  ".dsh-cm-side{box-sizing:border-box;display:flex;flex-direction:column;gap:11px;height:100%;overflow-y:auto;padding:14px 14px 24px;color:var(--dsw-alias-label-primary);font-size:12.5px;line-height:1.45}",
  ".dsh-cm-head{display:flex;align-items:center;gap:9px;padding:1px 2px 2px}",
  ".dsh-cm-mark{flex:none;display:grid;place-items:center;width:30px;height:30px;border-radius:9px;color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent)}",
  ".dsh-cm-head-text{min-width:0;display:flex;flex-direction:column;gap:1px}",
  ".dsh-cm-head-title{margin:0;font-size:14px;font-weight:600;line-height:1.25}",
  ".dsh-cm-head-sub{margin:0;color:var(--dsw-alias-label-tertiary);font-size:11px}",
  ".dsh-cm-ver{margin-left:auto;flex:none;color:var(--dsw-alias-label-caption);font-size:10.5px;font-variant-numeric:tabular-nums}",
  ".dsh-cm-card{display:flex;flex-direction:column;gap:8px;padding:11px 12px;border:1px solid var(--dsw-alias-border-l4);border-radius:12px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 4%,transparent)}",
  ".dsh-cm-card-head{display:flex;align-items:center;gap:8px;min-height:22px}",
  ".dsh-cm-card-title{display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600}",
  ".dsh-cm-card-title svg{opacity:.8}",
  ".dsh-cm-pill{margin-left:auto;padding:1px 8px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 10%,transparent);color:var(--dsw-alias-label-secondary);font-size:11px;font-variant-numeric:tabular-nums}",
  ".dsh-cm-gauge{display:flex;align-items:baseline;gap:8px}",
  ".dsh-cm-gauge-num{font-size:27px;font-weight:650;line-height:1;letter-spacing:-.02em;font-variant-numeric:tabular-nums}",
  ".dsh-cm-gauge-num small{margin-left:1px;color:var(--dsw-alias-label-secondary);font-size:14px;font-weight:550}",
  ".dsh-cm-gauge-sub{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:11.5px;font-variant-numeric:tabular-nums}",
  ".dsh-cm-track{position:relative;height:8px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 12%,transparent);overflow:hidden}",
  ".dsh-cm-track-slim{height:6px}",
  ".dsh-cm-track-fill{position:absolute;top:0;bottom:0;left:0;border-radius:999px;background:var(--dsw-alias-brand-primary);opacity:.85;transition:width .35s ease-out}",
  ".dsh-cm-track[data-tone='over'] .dsh-cm-track-fill{background:var(--dsw-alias-state-error-primary,#d14343);opacity:.9}",
  ".dsh-cm-track[data-tone='warn'] .dsh-cm-track-fill{background:var(--dsw-alias-state-warning-primary,#c98a14);opacity:.9}",
  ".dsh-cm-track-mark{position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:var(--dsw-alias-label-primary);opacity:.42}",
  ".dsh-cm-legend{display:flex;flex-wrap:wrap;gap:3px 12px;color:var(--dsw-alias-label-tertiary);font-size:10.5px;font-variant-numeric:tabular-nums}",
  ".dsh-cm-legend span{display:inline-flex;align-items:center;gap:5px}",
  ".dsh-cm-swatch{display:inline-block;width:7px;height:7px;border-radius:2px;background:var(--dsw-alias-brand-primary);opacity:.85}",
  ".dsh-cm-swatch[data-kind='threshold']{background:transparent;box-shadow:inset 0 0 0 1px var(--dsw-alias-label-secondary);opacity:.7}",
  ".dsh-cm-swatch[data-kind='retain']{background:color-mix(in srgb,var(--dsw-alias-label-secondary) 40%,transparent)}",
  ".dsh-cm-note{margin:0;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1.5}",
  ".dsh-cm-note[data-tone='warn']{color:var(--dsw-alias-state-warning-primary,#b07d1a)}",
  ".dsh-cm-row{display:flex;align-items:center;gap:8px}",
  ".dsh-cm-row-label{color:var(--dsw-alias-label-secondary);font-size:11.5px}",
  ".dsh-cm-switch-state{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:11px;font-variant-numeric:tabular-nums}",
  // Same shape and token set as the harness Switch (ui-primitives/Switch.module.css):
  // the on track is the theme's brand colour (black in the light theme, white in
  // the dark one) and the thumb switches to label-primary-foreground so it stays
  // visible against it — a hard-coded white thumb vanished on the dark theme's
  // white on track.
  ".dsh-cm-switch{box-sizing:border-box;position:relative;flex:none;width:36px;height:20px;padding:2px;border:none;border-radius:999px;corner-shape:round;background:var(--dsw-alias-border-l3);cursor:pointer;transition:background .12s ease}",
  ".dsh-cm-switch[data-on='1']{background:var(--dsw-alias-brand-primary)}",
  ".dsh-cm-switch:disabled{opacity:.5;cursor:default}",
  ".dsh-cm-switch:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}",
  ".dsh-cm-switch-knob{display:block;width:16px;height:16px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-switch-thumb);transition:transform .12s ease,background .12s ease}",
  ".dsh-cm-switch[data-on='1'] .dsh-cm-switch-knob{background:var(--dsw-alias-label-primary-foreground);transform:translateX(16px)}",
  ".dsh-cm-served{display:flex;flex-direction:column;gap:5px}",
  ".dsh-cm-served-head{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap}",
  ".dsh-cm-served-title{color:var(--dsw-alias-label-secondary);font-size:11.5px}",
  ".dsh-cm-served-num{font-size:12.5px;font-weight:600;font-variant-numeric:tabular-nums}",
  ".dsh-cm-served-rem{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:11px;font-variant-numeric:tabular-nums}",
  ".dsh-cm-channel{margin:0;color:var(--dsw-alias-label-caption);font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  ".dsh-cm-actions{display:flex;gap:7px;flex-wrap:wrap}",
  ".dsh-cm-btn{flex:1 1 0;min-width:0;display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:7px 10px;border:1px solid var(--dsw-alias-border-l4);border-radius:9px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:12px;line-height:1.2;white-space:nowrap}",
  ".dsh-cm-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}",
  ".dsh-cm-btn:disabled{opacity:.5;cursor:default}",
  ".dsh-cm-btn-primary{border-color:transparent;background:var(--dsw-alias-brand-primary);color:#fff;font-weight:550}",
  ".dsh-cm-btn-primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-brand-primary) 88%,#000);color:#fff}",
  ".dsh-cm-btn[data-armed='1']{border-color:var(--dsw-alias-state-warning-primary,#c98a14);color:var(--dsw-alias-state-warning-primary,#b07d1a);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#c98a14) 9%,transparent)}",
  ".dsh-cm-btn-ghost{flex:0 0 auto}",
  ".dsh-cm-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px}",
  ".dsh-cm-stat{display:flex;flex-direction:column;gap:1px;padding:7px 8px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 7%,transparent);min-width:0}",
  ".dsh-cm-stat b{font-size:15px;font-weight:600;line-height:1.15;font-variant-numeric:tabular-nums}",
  ".dsh-cm-stat span{color:var(--dsw-alias-label-caption);font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
  ".dsh-cm-error{padding:7px 9px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#d14343) 10%,transparent);color:var(--dsw-alias-state-error-primary,#d14343);font-size:11.5px;line-height:1.45;word-break:break-word}",
  ".dsh-cm-loading{padding:18px 0;text-align:center;color:var(--dsw-alias-label-caption);font-size:11.5px}",
  ".dsh-cm-foot{margin:0;color:var(--dsw-alias-label-caption);font-size:10.5px;line-height:1.5}",
  // --- automatic-compaction model filter (sidebar + settings page) ----------
  ".dsh-cm-model-box{display:flex;flex-direction:column;gap:6px;margin:4px 0 6px;padding:8px;border:1px solid var(--dsw-alias-border-l4);border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 4%,transparent)}",
  ".dsh-cm-model-current{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;color:var(--dsw-alias-label-secondary)}",
  ".dsh-cm-model-current b{font-weight:550;color:var(--dsw-alias-label-primary);word-break:break-all}",
  ".dsh-cm-model-tag{flex:none;padding:1px 6px;border-radius:999px;font-size:10.5px;background:color-mix(in srgb,var(--dsw-alias-label-secondary) 10%,transparent);color:var(--dsw-alias-label-secondary)}",
  ".dsh-cm-model-tag[data-ok='1']{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#2e9e5b) 14%,transparent);color:var(--dsw-alias-state-success-primary,#2e9e5b)}",
  ".dsh-cm-model-tag[data-ok='0']{background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#b07d1a) 14%,transparent);color:var(--dsw-alias-state-warning-primary,#b07d1a)}",
  ".dsh-cm-model-toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px}",
  ".dsh-cm-model-btn{padding:4px 8px;border:1px solid var(--dsw-alias-border-l4);border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:1.2;cursor:pointer}",
  ".dsh-cm-model-btn:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}",
  ".dsh-cm-model-btn:disabled{opacity:.5;cursor:default}",
  ".dsh-cm-model-chips{display:flex;flex-wrap:wrap;gap:5px}",
  ".dsh-cm-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:2px 6px;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 11%,transparent);color:var(--dsw-alias-label-primary);font-size:10.5px;line-height:1.35;word-break:break-all}",
  ".dsh-cm-chip button{border:0;background:transparent;color:inherit;cursor:pointer;padding:0 1px;font-size:13px;line-height:1;opacity:.65}",
  ".dsh-cm-chip button:disabled{opacity:.35;cursor:default}",
  ".dsh-cm-model-input{width:100%;box-sizing:border-box;padding:5px 8px;border:1px solid var(--dsw-alias-border-l4);border-radius:7px;background:var(--dsw-alias-bg-primary,transparent);color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;outline:none}",
  ".dsh-cm-model-input:focus{border-color:var(--dsw-alias-brand-primary)}",
  ".dsh-cm-model-list{display:flex;flex-direction:column;gap:1px;max-height:200px;overflow-y:auto}",
  ".dsh-cm-model-item{display:flex;align-items:center;gap:7px;padding:5px 4px;border-radius:6px;cursor:pointer;font-size:11.5px;color:var(--dsw-alias-label-primary)}",
  ".dsh-cm-model-item:hover{background:var(--dsw-alias-interactive-bg-hover)}",
  ".dsh-cm-model-item input{flex:none;margin:0}",
  ".dsh-cm-model-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  ".dsh-cm-model-sub{margin-left:auto;min-width:0;max-width:58%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:10px}",
  ".dsh-cm-model-empty{padding:4px 2px;color:var(--dsw-alias-label-tertiary);font-size:11px}",
  ".dsh-cm-served-rem[data-tone='warn']{color:var(--dsw-alias-state-warning-primary,#b07d1a)}",
  ".dsh-cm-model-pick{display:flex;align-items:center;gap:8px}",
  ".dsh-cm-select{flex:1;min-width:0;max-width:100%;padding:5px 8px;border:1px solid var(--dsw-alias-border-l4);border-radius:8px;background:var(--dsw-alias-bg-primary,transparent);color:var(--dsw-alias-label-primary);font:inherit;font-size:11.5px;outline:none}"
].join("");

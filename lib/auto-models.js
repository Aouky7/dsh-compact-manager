/**
 * Automatic-compaction model filter.
 *
 * A model entry is a structured `{ provider, model }` pair rather than a joined
 * `"provider/model"` string: model ids on aggregate gateways routinely contain a
 * slash themselves (for example `kimi-k3.2-flash/国际`), so splitting on `/` can
 * lose the provider boundary. Comparisons always use the pair.
 */

/** Normalize an untyped stored array into deduplicated `{ provider, model }` pairs. */
export function normalizeAutoModels(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const provider = typeof item.provider === "string" ? item.provider.trim() : "";
    const model = typeof item.model === "string" ? item.model.trim() : "";
    if (!provider || !model) continue;
    const key = JSON.stringify([provider, model]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ provider, model });
    if (out.length >= 200) break;
  }
  return out;
}

/** Whether `target` (`{ provider, model }` or undefined) may auto-compact. */
export function autoModelAllowed(config, target) {
  if (config?.autoModelFilter !== true) return true;
  if (!target?.provider || !target.model) return false;
  return normalizeAutoModels(config.autoModels).some((entry) => entry.provider === target.provider && entry.model === target.model);
}

/**
 * Everything a panel needs to explain the filter for one session:
 * `filterOn` (the switch), `matched` (whether *this* session's current model is
 * allowed), `current` (`{ provider, model } | null`), and the selected `models`.
 */
export function autoModelStatus(config, target) {
  const models = normalizeAutoModels(config?.autoModels);
  const filterOn = config?.autoModelFilter === true;
  const current = target?.provider && target.model
    ? { provider: String(target.provider), model: String(target.model) }
    : null;
  const matched = !filterOn || Boolean(current && models.some((entry) => entry.provider === current.provider && entry.model === current.model));
  return { filterOn, matched, current, models };
}

/**
 * Pure helpers for Brain → Needs You and post-hire first work.
 * Kept in shared/ so the brief builder and Node tests share one definition.
 */

/**
 * Pickable Brain options for one objective — from Deliberation rows only.
 * Never invents candidates; empty when no founder_judgment_required record
 * with options exists for this objective.
 *
 * @param {string} objectiveId
 * @param {object[]} deliberations
 * @returns {{ id: string, label: string, target: string, why: string|null }[]}
 */
export function brainOptionsForObjective(objectiveId, deliberations = []) {
  if (!objectiveId) return [];
  const rows = (deliberations || []).filter((d) =>
    d
    && d.objective_id === objectiveId
    && d.decision === "founder_judgment_required"
    && Array.isArray(d.options)
    && d.options.length > 0);

  if (!rows.length) return [];

  rows.sort((a, b) =>
    Date.parse(b.created_date || b.updated_date || 0)
    - Date.parse(a.created_date || a.updated_date || 0));
  const latest = rows[0];

  return latest.options
    .map((o, i) => {
      const text = String(o?.option || "").trim();
      if (!text) return null;
      return {
        id: `brain:${objectiveId}:${i}`,
        label: text.length > 72 ? `${text.slice(0, 70)}…` : text,
        target: text.slice(0, 1000),
        why: o.why ? String(o.why).slice(0, 400) : null,
      };
    })
    .filter(Boolean);
}

/**
 * After hire: enqueue first machine work only when a worker is online.
 *
 * @param {{
 *   executorUri?: string|null,
 *   cloudDispatched?: boolean,
 *   connectionHealth?: object|null,
 * }} opts
 * @returns {{ action: "enqueue"|"connections"|"none", reason: string }}
 */
export function resolveHireFirstWork({
  executorUri = null,
  cloudDispatched = false,
  connectionHealth = null,
} = {}) {
  const exec = String(executorUri || "");
  const wantsMachine = exec.startsWith("cli://") || !cloudDispatched;
  if (!wantsMachine) {
    return { action: "none", reason: "cloud_dispatched" };
  }
  const w = connectionHealth?.workspace || null;
  if (!w?.cli_linked) {
    return { action: "connections", reason: "cli_unlinked" };
  }
  if (!w?.worker_online) {
    return { action: "connections", reason: "worker_offline" };
  }
  return { action: "enqueue", reason: "worker_online" };
}

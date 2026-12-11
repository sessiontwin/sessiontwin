/**
 * Pure helpers for Brain → Needs You and post-hire first work — the SPA's own
 * copy, run by src/pages/OS.runtime.jsx and src/pages/Formation.jsx.
 *
 * First-class SPA copy (2026-08-30, base44 cutover step 2). It retired the
 * re-export shim that pointed straight at `base44/shared/brain-judgment.js`.
 * This module has no dependencies of its own.
 *
 * It is NOT kept in sync with the base44 copy, and must not be "re-synced".
 * `base44/shared/brain-judgment.js` is the frozen base44 plane's copy (read by
 * base44/shared/os-brief.js, base44/shared/deferred-cli-first-work.js and
 * base44/functions/workspace/entry.js). This copy has since added, for the
 * Supabase plane only: the non-array `deliberations` guard, `serverFirstWork`
 * → `queued` (hire_agent's `first_work`), and `hireFirstWorkStart`.
 *
 * Graded here, not by memory of a sync promise: test/brain-judgment.test.js
 * runs the behaviours both copies share against both;
 * test/brain-judgment-spa-copy-is-live-and-honest.test.js and
 * supabase/test/a-hire-queues-its-first-work-once.test.mjs grade what only
 * this copy does.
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
  // `deliberations || []` only rejects null/undefined; a 200 shaped wrong
  // (`deliberations: {}` instead of `[]`) is a truthy non-array and threw
  // straight through `.filter` — the same defect class fixed in
  // `hiredEmployees` (src/lib/honest-display.js), same fix.
  const rows = (Array.isArray(deliberations) ? deliberations : []).filter((d) =>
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
 * After hire: enqueue first machine work only when a worker is online, and
 * never when the server already did.
 *
 * `hire_agent` queues the first work itself when a goal is present and the Mac
 * is online, and answers `first_work: { mission_id }`. Pass that answer as
 * `serverFirstWork`: a mission the server queued is `queued`, and the SPA must
 * not call `start_machine_mission` a second time — that made two running
 * missions and reserved two runs for one hire (measured 2026-09-29).
 *
 * `machineQueued` is the Base44 plane's way of saying the same thing
 * (`machine_queued`, or a cloud dispatch to a `cli://` executor). It is an
 * input here, not a check beside this call, so a hire is decided once
 * (debt S8).
 *
 * @param {{
 *   executorUri?: string|null,
 *   cloudDispatched?: boolean,
 *   connectionHealth?: object|null,
 *   serverFirstWork?: { mission_id?: string }|null,
 *   machineQueued?: boolean,
 * }} opts
 * @returns {{ action: "queued"|"enqueue"|"connections"|"none", reason: string }}
 */
export function resolveHireFirstWork({
  executorUri = null,
  cloudDispatched = false,
  connectionHealth = null,
  serverFirstWork = null,
  machineQueued = false,
} = {}) {
  if (serverFirstWork && typeof serverFirstWork === "object" && serverFirstWork.mission_id) {
    return { action: "queued", reason: "server_queued" };
  }
  if (machineQueued) {
    return { action: "queued", reason: "machine_queued" };
  }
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

/**
 * The `start_machine_mission` body the SPA sends for a hire's first work.
 *
 * It carries the key `hire_agent` writes on the first work it queues
 * (`hire:<agent id>:first`, supabase/functions/workspace/index.ts), so a start
 * that races or repeats the server's own enqueue lands on that mission and
 * hands its run reservation back instead of queueing a second one.
 *
 * @param {{ agentId: string, goal: string, repo?: string|null, executorUri?: string|null }} opts
 */
export function hireFirstWorkStart({ agentId, goal, repo = null, executorUri = null } = {}) {
  const exec = String(executorUri || "");
  return {
    agent_id: agentId,
    goal,
    repo: repo || null,
    executor: exec.startsWith("cli://") ? exec : undefined,
    dedupe_key: agentId ? `hire:${agentId}:first` : undefined,
  };
}

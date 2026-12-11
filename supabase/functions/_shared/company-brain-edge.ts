/**
 * Company Brain on Edge — order + record only.
 * Wired into workspace `advance` as a record; enqueue stays in index.ts.
 *
 * Port of the CAN/CANNOT in `base44/shared/company-brain.js` and the two
 * writes in `company-brain-tick.js`:
 *
 *   order   → sequence of open objective ids (removes nothing)
 *   record  → one decision + why + citations (inert)
 *
 * This module cannot create a mission, answer an approval, fetch, block an
 * objective, or invent a verifier pass. A Brain that could act would be a
 * worker and a governor at once (§19).
 */

import { MACHINE_QUEUE_KIND } from "./mission-kinds.ts";
import { FAILED_MISSION_STATUSES, OPEN_MISSION_STATUSES } from "./mission-status.ts";

/** Same tag as Base44 `COMPANY_BRAIN_SCHEMA`. */
export const COMPANY_BRAIN_SCHEMA = "sessiontwin.brain.v1";

/**
 * Closed vocabulary from `company-brain.js`. `proceed` is the only acting
 * word; the rest are forms of "not yet, and here is the cited reason".
 */
export const BRAIN_DECISIONS = Object.freeze({
  PROCEED: "proceed",
  NO_ACTION: "no_action_required",
  INSUFFICIENT_EVIDENCE: "insufficient_evidence",
  WAIT_EXTERNAL: "wait_external_dependency",
  FOUNDER_JUDGMENT: "founder_judgment_required",
});

export const BRAIN_DECISION_VALUES = Object.freeze(Object.values(BRAIN_DECISIONS));

/** Super Agent has nothing left to manage. DB uses `completed`; Base44 used `achieved`. */
export const OBJECTIVE_TERMINAL = Object.freeze(["achieved", "completed", "failed", "cancelled"]);

/* Work in flight and the failed set: the one definition in mission-status.ts,
 * which Super Agent observe reads too (debt E2). This file declared its own
 * copy of both, word for word, until 2026-09-29. Re-exported so importers of
 * this module keep their path. */
export { FAILED_MISSION_STATUSES, OPEN_MISSION_STATUSES };

/* This file declared its OWN `MACHINE_QUEUE_KIND = "machine_queue"` until
 * 2026-08-30 — a second, independent definition of the literal claim.ts already
 * owned, agreeing with it only by coincidence. Both now read the one in
 * mission-kinds.ts. Nothing about this module's behaviour changes; what changes
 * is that the two copies can no longer disagree. */
export { MACHINE_QUEUE_KIND };

/** Last N failed missions cited per open objective. Not a dump of history. */
export const BRAIN_FAILED_CITE_CAP = 2;

export type BrainEdgeObjective = {
  id?: unknown;
  status?: unknown;
};

export type BrainEdgeMission = {
  id?: unknown;
  kind?: unknown;
  status?: unknown;
  objective_id?: unknown;
};

export type BrainEdgeInput = {
  objectives?: BrainEdgeObjective[] | null;
  missions?: BrainEdgeMission[] | null;
};

/** Inert record. No `status` field — this layer does not grade work. */
export type BrainEdgeRecord = {
  order: string[];
  decision: string;
  why: string;
  citations: string[];
};

/** Durable row for `public.deliberations`. Empty options — proceed is silent. */
export type BrainDeliberationRow = {
  workspace_id: string;
  objective_id: string | null;
  decision: string;
  why: string;
  options: [];
  order_ids: string[];
  citations: string[];
  schema: string;
};

/**
 * Shape written on advance. Does not create a mission, close an objective,
 * or mint founder options. `proceed` / `no_action_required` stay silent.
 */
export function brainDeliberationRow(
  workspaceId: string,
  brain: BrainEdgeRecord,
): BrainDeliberationRow {
  const first = asId(brain?.order?.[0]);
  return {
    workspace_id: String(workspaceId || "").trim(),
    objective_id: first || null,
    decision: String(brain?.decision || BRAIN_DECISIONS.NO_ACTION),
    why: String(brain?.why || ""),
    options: [],
    order_ids: Array.isArray(brain?.order) ? brain.order.map(asId).filter(Boolean) : [],
    citations: Array.isArray(brain?.citations) ? brain.citations.map(String) : [],
    schema: COMPANY_BRAIN_SCHEMA,
  };
}

function asId(value: unknown): string {
  const id = String(value ?? "").trim();
  return id;
}

function isOpenObjective(row: BrainEdgeObjective | null | undefined): boolean {
  const id = asId(row?.id);
  if (!id) return false;
  return !OBJECTIVE_TERMINAL.includes(String(row?.status || ""));
}

function isMachineQueue(row: BrainEdgeMission | null | undefined): boolean {
  return String(row?.kind || "") === MACHINE_QUEUE_KIND;
}

/**
 * Smallest Deno-safe tick: given already-loaded rows, return an order and
 * a reasoning record. Sync, no I/O, no writes.
 */
export function tickCompanyBrainEdge(input: BrainEdgeInput = {}): BrainEdgeRecord {
  const objectives = Array.isArray(input?.objectives) ? input.objectives : [];
  const missions = Array.isArray(input?.missions) ? input.missions : [];

  const open = objectives.filter(isOpenObjective);
  const citations: string[] = [];

  if (!open.length) {
    return {
      order: [],
      decision: BRAIN_DECISIONS.NO_ACTION,
      why: "Honest skip — no open objectives, so the order is empty.",
      citations,
    };
  }

  const order = open.map((o) => asId(o.id));
  for (const id of order) citations.push(`objective:${id}`);

  const openSet = new Set(order);
  const queue = missions.filter((m) => isMachineQueue(m) && openSet.has(asId(m.objective_id)));

  const inFlight = queue.filter((m) =>
    OPEN_MISSION_STATUSES.includes(String(m.status || "")),
  );
  for (const m of inFlight) {
    const id = asId(m.id);
    if (id) citations.push(`mission:${id}`);
  }

  const failedByObjective = new Map<string, BrainEdgeMission[]>();
  for (const m of queue) {
    if (!FAILED_MISSION_STATUSES.includes(String(m.status || ""))) continue;
    const oid = asId(m.objective_id);
    if (!oid) continue;
    const list = failedByObjective.get(oid) || [];
    list.push(m);
    failedByObjective.set(oid, list);
  }
  for (const oid of order) {
    const fails = (failedByObjective.get(oid) || []).slice(-BRAIN_FAILED_CITE_CAP);
    for (const m of fails) {
      const id = asId(m.id);
      const cite = `mission:${id}`;
      if (id && !citations.includes(cite)) citations.push(cite);
    }
  }

  if (inFlight.length) {
    return {
      order,
      decision: BRAIN_DECISIONS.PROCEED,
      why: "Open objectives ordered. A machine_queue mission is already in flight — the Brain does not create another.",
      citations,
    };
  }

  const allExhausted = order.every((oid) => (failedByObjective.get(oid) || []).length >= 2);
  if (allExhausted) {
    return {
      order,
      decision: BRAIN_DECISIONS.FOUNDER_JUDGMENT,
      why: "Open objectives ordered. Each has exhausted safe retries — the Brain records that; it does not create a mission or close them.",
      citations,
    };
  }

  return {
    order,
    decision: BRAIN_DECISIONS.PROCEED,
    why: "Open objective(s) ordered. The Brain records the order only — it does not create a mission.",
    citations,
  };
}

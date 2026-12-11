/**
 * Brain → Needs You options on Edge.
 *
 * Thin port of `base44/shared/brain-judgment.js`. THE-COMPANY.md §17 §38:
 * one Judgment queue; options come from Deliberation / Approval rows only.
 * Never invent bottlenecks, never mint 18 department cards, never treat a
 * silent defer (`proceed` / `no_action_required` / wait / insufficient
 * evidence) as a founder decision.
 *
 * Pure: already-loaded rows in → options out. No I/O. Workspace may import
 * later; this module is law even while unwired.
 */
import { charLength, sliceChars } from "./char-length.ts";

/** Same acting word as `company-brain-edge` / Base44 `BRAIN_DECISIONS`. */
export const FOUNDER_JUDGMENT_REQUIRED = "founder_judgment_required";

/**
 * Brain recorded a reason and did not ask. These are not Needs You items
 * and they do not grow pickable options — even if a row carried candidates.
 */
export const SILENT_DEFER_DECISIONS = Object.freeze([
  "proceed",
  "no_action_required",
  "wait_external_dependency",
  "insufficient_evidence",
  "defer",
]);

export type BrainOption = {
  id: string;
  label: string;
  target: string;
  why: string | null;
};

export type DeliberationRow = {
  objective_id?: unknown;
  decision?: unknown;
  options?: unknown;
  created_date?: unknown;
  updated_date?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
};

export type ApprovalRow = {
  options?: unknown;
};

export type HireFirstWorkInput = {
  executorUri?: string | null;
  cloudDispatched?: boolean;
  connectionHealth?: { workspace?: { cli_linked?: unknown; worker_online?: unknown } } | null;
};

export type HireFirstWork = {
  action: "enqueue" | "connections" | "none";
  reason: string;
};

function rowTime(row: DeliberationRow): number {
  return Date.parse(
    String(
      row.created_date
      || row.updated_date
      || row.created_at
      || row.updated_at
      || 0,
    ),
  );
}

export function isSilentDeferDecision(decision: unknown): boolean {
  return SILENT_DEFER_DECISIONS.includes(String(decision || ""));
}

export function isFounderJudgmentDecision(decision: unknown): boolean {
  return String(decision || "") === FOUNDER_JUDGMENT_REQUIRED;
}

/**
 * Pickable Brain options for one objective — from Deliberation rows only.
 * Never invents candidates; empty when no founder_judgment_required record
 * with options exists for this objective.
 */
export function brainOptionsForObjective(
  objectiveId: string,
  deliberations: DeliberationRow[] | null | undefined = [],
): BrainOption[] {
  if (!objectiveId) return [];
  const rows = (deliberations || []).filter((d): d is DeliberationRow & { options: unknown[] } =>
    d
    && d.objective_id === objectiveId
    && isFounderJudgmentDecision(d.decision)
    && !isSilentDeferDecision(d.decision)
    && Array.isArray(d.options)
    && d.options.length > 0);

  if (!rows.length) return [];

  rows.sort((a, b) => rowTime(b) - rowTime(a));
  const latest = rows[0];

  return latest.options
    .map((o: unknown, i: number) => {
      const rec = o && typeof o === "object" ? o as { option?: unknown; why?: unknown } : null;
      const text = String(rec?.option || "").trim();
      if (!text) return null;
      return {
        id: `brain:${objectiveId}:${i}`,
        label: charLength(text) > 72 ? `${sliceChars(text, 70)}…` : text,
        target: sliceChars(text, 1000),
        why: rec?.why ? sliceChars(String(rec.why), 400) : null,
      };
    })
    .filter((x): x is BrainOption => Boolean(x));
}

/**
 * Approval answers written on the row. Empty when the row named none —
 * never invents approve/deny.
 */
export function optionsFromApprovalRow(
  approval: ApprovalRow | null | undefined,
): string[] {
  if (!approval || !Array.isArray(approval.options)) return [];
  return approval.options
    .map((o) => String(o ?? "").trim())
    .filter(Boolean);
}

/**
 * Ride Brain options onto existing Judgment items. Never pushes a new card.
 * Items without an objective_id, or without a founder_judgment_required
 * deliberation, are returned unchanged.
 */
export function rideBrainOptionsOnItems(
  items: Array<Record<string, unknown>> | null | undefined,
  deliberations: DeliberationRow[] | null | undefined = [],
): Array<Record<string, unknown>> {
  const list = Array.isArray(items) ? items : [];
  return list.map((item) => {
    const objectiveId = String(item.objective_id || "");
    if (!objectiveId) return item;
    const brain_options = brainOptionsForObjective(objectiveId, deliberations || []);
    if (!brain_options.length) return item;
    return {
      ...item,
      brain_options,
      pattern: "brain_direction",
      cta: "pick_target",
    };
  });
}

/**
 * After hire: enqueue first machine work only when a worker is online.
 * Port of Base44 `resolveHireFirstWork`.
 */
export function resolveHireFirstWork({
  executorUri = null,
  cloudDispatched = false,
  connectionHealth = null,
}: HireFirstWorkInput = {}): HireFirstWork {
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

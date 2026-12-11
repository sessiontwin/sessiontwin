/**
 * Policy on Edge — constraints only. Never a permission.
 *
 * Closed kinds match `base44/shared/policy.js` and `os-brief-edge.ts`
 * POLICY_KIND_DESCRIBE. A policy can make the company ask more often, never less.
 */

import { normalizeRepoFullName, repoNameKey } from "./os-snapshot.ts";
import { sliceChars } from "./char-length.ts";

export const POLICY_SCHEMA = "sessiontwin.policy.v1";

export const POLICY_KINDS = Object.freeze({
  ask_before_department: {
    label: "Ask me before any work in a department",
    describe: (p: Record<string, unknown>) =>
      `Ask before starting work in ${p.department_id || "a department"}`,
    needs: ["department_id"] as const,
  },
  ask_before_repo: {
    label: "Ask me before any work on a repository",
    describe: (p: Record<string, unknown>) =>
      `Ask before starting work on ${p.repo || "a repository"}`,
    needs: ["repo"] as const,
  },
  cap_attempts: {
    label: "Ask me when one objective has been retried too often",
    describe: (p: Record<string, unknown>) =>
      `Ask after ${p.max_attempts} attempt(s) on a single step`,
    needs: ["max_attempts"] as const,
  },
  require_target: {
    label: "Never start an objective with no definition of success",
    describe: () => "Refuse to start an objective that states no target",
    needs: [] as const,
  },
});

export const POLICY_KIND_NAMES = Object.freeze(Object.keys(POLICY_KINDS));

export function isMissingPoliciesRelation(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "").toLowerCase();
  return (
    code === "42P01"
    || code === "PGRST205"
    || msg.includes("schema cache")
    || msg.includes("could not find the table")
    || (msg.includes("policies") && msg.includes("does not exist"))
  );
}

/**
 * HOW MANY ACTIVE RULES ANY READER SEES BEFORE IT MAY HOLD OR START WORK.
 *
 * `create_policy` has no cap, so a reader that sees a prefix of their rules can
 * start work past the one it did not see. `advance` read 60 unordered until
 * audit F242 and then 500 ordered; the start doors (`policyGateForStart`) and
 * `schedules_due` kept `.limit(60)` unordered, so behind 60 older rules them
 * `ask_before_repo` was never read at six doors (register W1). One cap, one
 * read, for every reader.
 */
export const ACTIVE_RULES_CAP = 500;

/**
 * Their active rules, or why they cannot be used. Three outcomes, never a
 * quiet fourth:
 *
 *   rows       — the WHOLE active rule set (ordered oldest first, read cap + 1
 *                so a full window is measured, not assumed). A plane whose
 *                policies migration was never pushed has no rules: `[]`.
 *   truncated  — more than `cap` active rules. A rule set read in part is not
 *                "no rule", so the caller starts nothing (`policies_truncated`).
 *   unread     — the read failed. A rule that could not be read is exactly the
 *                rule that would have held this, so the caller starts nothing
 *                (`policies_read_failed`).
 */
export type ActiveRulesRead =
  | { rows: Array<Record<string, unknown>>; truncated: false; unread: null }
  | { rows: null; truncated: true; unread: null }
  | { rows: null; truncated: false; unread: { message?: string; code?: string } };

export async function readActiveRules(
  // deno-lint-ignore no-explicit-any
  sr: { from: (table: string) => any },
  workspaceId: string,
  cap: number = ACTIVE_RULES_CAP,
): Promise<ActiveRulesRead> {
  const { data, error } = await sr
    .from("policies")
    .select("*")
    .eq("workspace_id", workspaceId)
    .eq("status", "active")
    .order("created_at", { ascending: true })
    .limit(cap + 1);
  if (error) {
    if (isMissingPoliciesRelation(error)) return { rows: [], truncated: false, unread: null };
    return { rows: null, truncated: false, unread: error };
  }
  const rows = (data || []) as Array<Record<string, unknown>>;
  if (rows.length > cap) return { rows: null, truncated: true, unread: null };
  return { rows, truncated: false, unread: null };
}

function text(value: unknown, max = 200): string {
  return sliceChars(String(value || "").trim(), max);
}

export type PolicyOk = {
  ok: true;
  policy: {
    schema: typeof POLICY_SCHEMA;
    kind: string;
    params: Record<string, unknown>;
    note: string | null;
    status: "active";
  };
};
export type PolicyRefuse = { ok: false; error: string };
export type PolicyShape = PolicyOk | PolicyRefuse;

export function normalizePolicy(input: Record<string, unknown> | null | undefined): PolicyShape {
  const kind = text(input?.kind, 40);
  if (!POLICY_KIND_NAMES.includes(kind)) {
    return {
      ok: false,
      error: `Unknown policy: ${kind || "(none)"}. Choose one of: ${POLICY_KIND_NAMES.join(", ")}.`,
    };
  }
  const spec = POLICY_KINDS[kind as keyof typeof POLICY_KINDS];
  const params: Record<string, unknown> = {};
  const bag = (input?.params && typeof input.params === "object" && !Array.isArray(input.params))
    ? input.params as Record<string, unknown>
    : {};

  for (const need of spec.needs) {
    if (need === "max_attempts") {
      const n = Number(bag.max_attempts);
      if (!Number.isInteger(n) || n < 1 || n > 20) {
        return { ok: false, error: "Attempts must be a whole number between 1 and 20." };
      }
      params.max_attempts = n;
      continue;
    }
    const value = text(bag[need]);
    if (!value) return { ok: false, error: `This policy needs a ${need.replace(/_id$/, "")}.` };
    /* A repo is stored as the owner/name it names — a GitHub URL or a
     * trailing .git is the same repository — and a name that is no repository
     * is refused here, rather than accepted and described back to them as a
     * constraint that can never match. */
    if (need === "repo") {
      const repo = normalizeRepoFullName(value);
      if (!repo) return { ok: false, error: `"${value}" is not a repository — write it as owner/name.` };
      params.repo = repo;
      continue;
    }
    params[need] = value;
  }

  return {
    ok: true,
    policy: {
      schema: POLICY_SCHEMA,
      kind,
      params,
      note: text(input?.note, 400) || null,
      status: "active",
    },
  };
}

export function describePolicy(policy: { kind?: unknown; params?: unknown } | null | undefined): string {
  const spec = POLICY_KINDS[String(policy?.kind || "") as keyof typeof POLICY_KINDS];
  if (!spec) return `Unknown policy (${policy?.kind || "none"})`;
  const params = policy?.params && typeof policy.params === "object" && !Array.isArray(policy.params)
    ? policy.params as Record<string, unknown>
    : {};
  return spec.describe(params);
}

export type PolicyHold = {
  hold: boolean;
  reason: string | null;
  question: string | null;
  policy_id: string | null;
};

/**
 * Every verdict is hold-and-ask, or say nothing. No "proceed without asking".
 */
export function applyPolicies(
  policies: Array<Record<string, unknown>> | null | undefined,
  context: {
    objective?: Record<string, unknown> | null;
    step?: { order?: unknown; attempts?: unknown } | null;
    repo?: string | null;
  } = {},
): PolicyHold {
  const none: PolicyHold = { hold: false, reason: null, question: null, policy_id: null };
  const { objective, step = null, repo = null } = context;
  const rows = (Array.isArray(policies) ? policies : []).filter(
    (p) => p && p.status !== "retired" && POLICY_KIND_NAMES.includes(String(p.kind || "")),
  );
  if (!rows.length || !objective) return none;

  const held = (p: Record<string, unknown>, question: string): PolicyHold => ({
    hold: true,
    reason: "policy",
    question: p.note ? `${question}\n\nYour note on this policy: ${p.note}` : question,
    policy_id: p.id != null ? String(p.id) : null,
  });

  for (const p of rows) {
    const params = (p.params && typeof p.params === "object" && !Array.isArray(p.params))
      ? p.params as Record<string, unknown>
      : {};

    if (p.kind === "require_target" && !String(objective.target || "").trim()) {
      return held(
        p,
        `Your policy refuses an objective with no definition of success. `
          + `"${sliceChars(String(objective.statement || ""), 120)}" states none. What would make it done?`,
      );
    }

    if (
      p.kind === "ask_before_department"
      && params.department_id
      && String(objective.department_id || "") === String(params.department_id)
    ) {
      return held(
        p,
        `Your policy asks you before any work in ${params.department_id}. `
          + `Start "${sliceChars(String(objective.statement || ""), 120)}"?`,
      );
    }

    /* One repository is one name whatever its case or spelling (os-snapshot
     * `repoNameKey`, the key register and claim already match on). A policy
     * stored before normalizePolicy normalized it still matches. */
    if (
      p.kind === "ask_before_repo" && params.repo && repo
      && repoNameKey(repo) !== null && repoNameKey(repo) === repoNameKey(params.repo)
    ) {
      return held(
        p,
        `Your policy asks you before any work on ${params.repo}. `
          + `Start "${sliceChars(String(objective.statement || ""), 120)}" there?`,
      );
    }

    if (p.kind === "cap_attempts" && step && Number(step.attempts) >= Number(params.max_attempts)) {
      return held(
        p,
        `Step ${step.order} has been attempted ${step.attempts} time(s) and your policy caps it at `
          + `${params.max_attempts}. Try again, or stop this objective?`,
      );
    }
  }

  return none;
}

/**
 * DEPARTMENT SUBSCRIPTIONS — the decision half, pure.
 *
 * A subscription turns a Twin delta into ONE QUESTION for the founder. It
 * never turns one into work. Everything in this file is a pure function over
 * rows the caller already loaded, so the whole propose/admit decision can be
 * executed by a test and read.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE TWO GATES, AND WHY BOTH ARE HERE RATHER THAN AT THE WIRE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * 1. ONLY `product_changed` MAY PROPOSE (`SUBSCRIBABLE_DELTAS`). The table
 *    accepts all six delta words so that a subscription row can be WRITTEN for
 *    a future case without a migration, but only one of them can cause a
 *    question today. The other five have no measured case behind them, and a
 *    subscription that fires on `approval_answered` would ask a question about
 *    an answer to a question — the loop nobody wants and nobody asked for.
 *
 * 2. ONLY A DEPARTMENT WITH A MECHANICAL GRADER MAY BE PROPOSED TO
 *    (`GRADED_DEPARTMENTS`). Proposing work to a department whose output
 *    nothing can grade produces a mission that can only ever close
 *    UNVERIFIED — which is not a failure of the worker, it is a promise the
 *    company cannot keep. `docs/DEPARTMENT-DELIVERABLES.md` calls most of that
 *    spec TARGET rather than WIRED, and this constant is where the difference
 *    is enforced instead of assumed.
 *
 * `GRADED_DEPARTMENTS` is TRANSCRIBED from `src/lib/department-standard.js`'s
 * `KNOWN_DEPARTMENTS`, because Deno Edge cannot import from `src/`. That is
 * the same shape — and the same hazard — as `isolation-assert.ts`'s
 * `TENANT_TABLES`, and it gets the same defence: `supabase/test/
 * department-subscriptions.test.mjs` READS that client module and asserts the
 * two lists are equal, naming any department in one and not the other. A copy
 * nothing compares is drift waiting to happen; a copy something compares is a
 * bridge between two runtimes that cannot import each other.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ADMISSION: WHY `answered === true` IS NOT ENOUGH
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `admissionFor` requires THREE things, and dropping any one of them breaks
 * §19 (a worker must never become the governor):
 *
 *   · `answered === true`  — the user has answered.
 *   · `answered_by === "human"` — THE USER has answered. `answer/index.ts` writes
 *     that word only for `auth.mode === "user_jwt"`; a CLI or service token
 *     answering writes `null`, deliberately, because no word in that column
 *     means "a machine credential". Admitting on `answered` alone would let
 *     any machine holding a workspace token approve the company's own
 *     follow-up work — the exact shape §19 forbids, reachable with one token.
 *   · `answer` is an APPROVING word — not merely "not empty". A `deny` is an
 *     answer too, and an admission gate that only checked for the presence of
 *     an answer would treat a refusal as consent.
 *
 * And `objective_id === null`, which is how "not admitted yet" is stored
 * without a fourth table: `advance` writes the objective's id back onto the
 * approval after creating it, so the second tick to read the same answered row
 * sees a link and does nothing. The column already exists and the write makes
 * every follow-up objective able to name the question that authorised it.
 */
import { isTwinDeltaKind, type TwinDelta } from "./twin-fold.ts";
import { sliceChars } from "./char-length.ts";

/** The one delta that may cause a question today. See gate 1. */
export const SUBSCRIBABLE_DELTAS = Object.freeze(["product_changed"] as const);

/**
 * Departments whose output a mechanical grader can judge. Transcribed from
 * `src/lib/department-standard.js` KNOWN_DEPARTMENTS; the equality is
 * asserted by a test, never assumed. See the header.
 */
export const GRADED_DEPARTMENTS = Object.freeze(["analytics", "ceo", "content", "cs", "design", "finance", "founder-brand", "growth", "legal", "marketing", "operations", "people", "product", "research", "sales"] as const);

/**
 * The largest goal_template, in UTF-8 BYTES, a subscription may be created
 * with. The card `advance` raises carries the rendered goal inside
 * `approvals.proposal`, and `approvals_proposal_bounded` caps that jsonb at
 * 8192 bytes; a goal bounded only in characters (4000) was accepted in Hebrew
 * or CJK and then failed that CHECK on every propose (F33). 6000 leaves room
 * for a 200-character title in any script, the verifier name, the ids and the
 * delta. A `{{placeholder}}` repeated many times can still expand past it;
 * that is not bounded here.
 */
export const GOAL_TEMPLATE_MAX_BYTES = 6000;

/** Answers that admit. Everything else — including `deny` — does not. */
export const APPROVING_ANSWERS = Object.freeze(["approve", "approved", "yes"] as const);

/** Prefix of every pattern this mechanism writes, so a reader can tell one of
 *  its cards from an escalation at a glance and a query can find them all. */
export const SUBSCRIPTION_PATTERN_PREFIX = "twin-subscription";

/** `raised_by` on the approval. Not "super-agent": this is a different
 *  mechanism and conflating them would make the two indistinguishable in the
 *  one place a founder looks to see who is asking their things. */
export const SUBSCRIPTION_RAISED_BY = "twin-subscription";

export type SubscriptionRow = {
  id?: unknown;
  on_delta?: unknown;
  department_id?: unknown;
  status?: unknown;
  title_template?: unknown;
  goal_template?: unknown;
  done_when?: unknown;
};

export type SubscriptionProposal = {
  subscription_id: string;
  department_id: string;
  on_delta: string;
  /** Stable across ticks — derived from the delta, never from the clock. */
  pattern: string;
  question: string;
  title: string;
  goal: string;
  done_when: string | null;
  delta: TwinDelta;
};

export type SubscriptionRefusal = {
  subscription_id: string;
  reason:
    | "delta_not_subscribable"
    | "department_has_no_grader"
    | "subscription_not_active"
    | "subscription_malformed";
  why: string;
};

function str(v: unknown, max = 4000): string {
  const s = String(v ?? "").trim();
  return s.length > max ? sliceChars(s, max) : s;
}

export function isSubscribableDelta(kind: unknown): boolean {
  return (SUBSCRIBABLE_DELTAS as readonly string[]).includes(String(kind ?? ""));
}

export function isGradedDepartment(departmentId: unknown): boolean {
  return (GRADED_DEPARTMENTS as readonly string[]).includes(String(departmentId ?? ""));
}

export function isApprovingAnswer(answer: unknown): boolean {
  return (APPROVING_ANSWERS as readonly string[]).includes(
    String(answer ?? "").trim().toLowerCase(),
  );
}

/**
 * The approval pattern for one (subscription, delta) pair.
 *
 * DERIVED, never generated: subject id and department only. That is what makes
 * it stable across ticks, which is what makes `hasOpenApproval` able to dedupe
 * it — a pattern carrying a timestamp would produce one new card every five
 * minutes for ever, which is the flood `open-approval.ts` was written after.
 */
export function subscriptionApprovalPattern(
  departmentId: unknown,
  delta: { kind: unknown; subject_id: unknown },
): string {
  return [
    SUBSCRIPTION_PATTERN_PREFIX,
    str(delta?.kind, 40),
    str(departmentId, 40),
    str(delta?.subject_id, 80),
  ].join(":");
}

/**
 * Substitute MEASURED facts into a founder-written template. The whole
 * substitution vocabulary is four tokens, all of them ids or a repo name, all
 * of them from the delta. Nothing a model produced can reach a goal this way,
 * because nothing a model produced is in a delta.
 *
 * An unknown token is left ALONE rather than replaced with an empty string: a
 * goal reading "write about {{mision_id}}" is visibly wrong and gets fixed,
 * while one reading "write about " is invisibly wrong and gets executed.
 */
export function renderTemplate(template: unknown, delta: TwinDelta | null): string {
  const facts: Record<string, unknown> = {
    subject_id: delta?.subject_id ?? "",
    mission_id: delta?.facts?.mission_id ?? "",
    repo: delta?.facts?.repo ?? "",
    department_id: delta?.facts?.department_id ?? "",
  };
  return str(template).replace(/\{\{(\w+)\}\}/g, (whole, key: string) => {
    const v = facts[key];
    return v === undefined || v === null || v === "" ? whole : String(v);
  });
}

/**
 * Turn deltas plus active subscriptions into proposals and named refusals.
 *
 * Returns BOTH. A subscription that cannot fire is not silently skipped —
 * `refusals` names it and why, so a founder who wrote a row for a department
 * with no grader finds out from the response instead of from six weeks of
 * nothing happening.
 */
export function matchSubscriptions(
  deltas: TwinDelta[] | null | undefined,
  subscriptions: SubscriptionRow[] | null | undefined,
): { proposals: SubscriptionProposal[]; refusals: SubscriptionRefusal[] } {
  const proposals: SubscriptionProposal[] = [];
  const refusals: SubscriptionRefusal[] = [];
  const list = Array.isArray(deltas) ? deltas : [];
  const subs = Array.isArray(subscriptions) ? subscriptions : [];

  for (const sub of subs) {
    const subId = str(sub?.id, 80);
    const dept = str(sub?.department_id, 40);
    const onDelta = str(sub?.on_delta, 40);

    if (!subId || !dept || !onDelta || !str(sub?.goal_template) || !str(sub?.title_template, 200)) {
      refusals.push({
        subscription_id: subId,
        reason: "subscription_malformed",
        why: "a subscription needs an id, a department, a delta, a title template and a goal template",
      });
      continue;
    }
    if (str(sub?.status, 20) !== "active") {
      refusals.push({
        subscription_id: subId,
        reason: "subscription_not_active",
        why: `status is ${str(sub?.status, 20) || "unset"}`,
      });
      continue;
    }
    if (!isTwinDeltaKind(onDelta) || !isSubscribableDelta(onDelta)) {
      refusals.push({
        subscription_id: subId,
        reason: "delta_not_subscribable",
        why: `${onDelta} is not one of ${SUBSCRIBABLE_DELTAS.join(", ")} — it can be stored but cannot cause a question today`,
      });
      continue;
    }
    if (!isGradedDepartment(dept)) {
      refusals.push({
        subscription_id: subId,
        reason: "department_has_no_grader",
        why: `${dept} has no mechanical grader, so a mission proposed to it could only ever close UNVERIFIED`,
      });
      continue;
    }

    for (const delta of list) {
      if (String(delta?.kind) !== onDelta) continue;
      const subject = str(delta?.subject_id, 80);
      if (!subject) continue;
      const title = renderTemplate(sub.title_template, delta);
      const goal = renderTemplate(sub.goal_template, delta);
      proposals.push({
        subscription_id: subId,
        department_id: dept,
        on_delta: onDelta,
        pattern: subscriptionApprovalPattern(dept, delta),
        question: `${title} — approve to create this objective for ${dept}?`,
        title,
        goal,
        done_when: str(sub?.done_when, 400) || null,
        delta,
      });
    }
  }

  /* Total order, for the same reason `diffTwin` sorts its output: the number
   * of cards raised in one tick is capped downstream, and which ones make the
   * cut must not depend on which branch of a loop ran first. */
  proposals.sort((a, b) =>
    a.pattern < b.pattern ? -1 : a.pattern > b.pattern ? 1 : 0
  );
  return { proposals, refusals };
}

export type Admission = {
  approval_id: string;
  department_id: string;
  /** Recovered from the pattern, so the objective can cite what caused it. */
  subject_id: string;
  delta_kind: string;
};

export type AdmissionRefusal = {
  approval_id: string;
  reason: "not_answered" | "not_human" | "not_approving" | "already_admitted" | "not_a_subscription";
  why: string;
};

/**
 * Should this answered approval create an objective? Pure over ONE row.
 *
 * Every branch returns a named refusal rather than a bare false. An admission
 * gate that answers "no" without saying which of five reasons is a gate nobody
 * can debug, and this one sits directly on the path between a founder's click
 * and a machine starting work.
 */
export function admissionFor(
  approval: Record<string, unknown> | null | undefined,
): { ok: true; admission: Admission } | { ok: false; refusal: AdmissionRefusal } {
  const approvalId = str(approval?.id, 80);
  const pattern = str(approval?.pattern, 200);

  if (!pattern.startsWith(`${SUBSCRIPTION_PATTERN_PREFIX}:`)) {
    return {
      ok: false,
      refusal: { approval_id: approvalId, reason: "not_a_subscription", why: "pattern is not a subscription pattern" },
    };
  }
  if (approval?.answered !== true) {
    return {
      ok: false,
      refusal: { approval_id: approvalId, reason: "not_answered", why: "still open" },
    };
  }
  if (str(approval?.answered_by, 20) !== "human") {
    return {
      ok: false,
      refusal: {
        approval_id: approvalId,
        reason: "not_human",
        why: "answered_by is not 'human' — a machine credential may not approve the company's own follow-up work (§19)",
      },
    };
  }
  if (!isApprovingAnswer(approval?.answer)) {
    return {
      ok: false,
      refusal: {
        approval_id: approvalId,
        reason: "not_approving",
        why: `answer '${str(approval?.answer, 40)}' is not one of ${APPROVING_ANSWERS.join(", ")}`,
      },
    };
  }
  if (str(approval?.objective_id, 80)) {
    return {
      ok: false,
      refusal: { approval_id: approvalId, reason: "already_admitted", why: "this approval already created an objective" },
    };
  }

  /* `twin-subscription:<delta>:<department>:<subject>` — split with a limit so
   * a subject id containing a colon cannot shift the department one field to
   * the left. Ids here are uuids today; relying on that would be a check that
   * ceases to exist the day one is not. */
  const parts = pattern.split(":");
  return {
    ok: true,
    admission: {
      approval_id: approvalId,
      delta_kind: parts[1] || "",
      department_id: parts[2] || "",
      subject_id: parts.slice(3).join(":"),
    },
  };
}

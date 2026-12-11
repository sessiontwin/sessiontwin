/**
 * IS THERE ALREADY AN OPEN QUESTION LIKE THIS ONE?
 *
 * Three cron-driven paths ask it before raising an escalation, and all three
 * asked it the same wrong way:
 *
 *     const { data } = await sr.from("approvals").select("id")
 *       .eq("workspace_id", …).eq("question"|"pattern", …)
 *       .eq("answered", false)
 *       .maybeSingle();
 *     if (!data) insert(…)
 *
 * Two things are wrong and they compound.
 *
 * `maybeSingle()` is not an existence check. postgrest-js turns a read that
 * matches MORE THAN ONE row into `{ data: null, error: PGRST116 }` — so the
 * guard reads two open duplicates as "nothing open" and inserts a third. There
 * is no unique index on `approvals(workspace_id, pattern)` or `(question)`, and
 * nothing in the product ever deletes or dismisses an approval, so the state is
 * ABSORBING: once two rows for one key exist, the guard is dead for that key for
 * ever and every tick adds another. A clock firing every five minutes makes that
 * 288 identical, unanswerable cards a day, growing.
 *
 * And `error` was destructured away. A read that FAILED is not a read that found
 * nothing. Treating it as "nothing open" is what turns one bad minute into a
 * permanent duplicate.
 *
 * Needs You is the one queue this product stakes its promise on — exactly one
 * queue carries the things that require the founder, and everything in it is
 * real. A guard that fails open is the thing that empties that sentence.
 *
 * `.limit(1)` and a length, so "many" reads as "yes" rather than as an error.
 * An unreadable answer is UNKNOWN and the caller SKIPS this tick rather than
 * inserting — the next tick asks again, so a transient failure costs one delayed
 * question instead of a permanent flood.
 *
 * STILL OPEN, and deliberately not done here: there is no unique index behind
 * this. Two ticks in the same instant can still create a second row once. What
 * this ends is the absorbing state where it never recovers. A partial unique
 * index would need the two Social callers to carry a `pattern` first — they
 * dedupe on the question text today — and that is a change to what they write,
 * not to what they read.
 *
 * A QUESTION KEY COUNTS ONLY A CARD THE USER CAN SEE (audit F235, 2026-09-29).
 * `create_approval` lets a machine token write any question as
 * `kind: "operational"`, which Needs You hides as not founder-blocking. The
 * two Social questions are deterministic, so one hidden card with the
 * reconnect text answered "already asked" on every tick and their warning never
 * came. A question-keyed read now counts only `FOUNDER_BLOCKING_APPROVAL_KINDS`
 * (`kind` is NOT NULL with a CHECK, so that is the whole visible set). A
 * pattern key is left as it was: `create_approval` cannot set a pattern.
 */
import { FOUNDER_BLOCKING_APPROVAL_KINDS } from "./judgment.ts";

export type ApprovalKey = { pattern: string; answeredSince?: string } | { question: string };

export type OpenApprovalAnswer = {
  /** True when an open one exists — or when we could not tell (see `measured`). */
  open: boolean;
  /** False when the read failed. The caller must not insert on an unmeasured answer. */
  measured: boolean;
  /** Present when the read failed, for the caller's own failure record. */
  why?: string;
};

export async function hasOpenApproval(
  sr: { from: (t: string) => any },
  workspaceId: string,
  key: ApprovalKey,
): Promise<OpenApprovalAnswer> {
  const column = "pattern" in key ? "pattern" : "question";
  const value = "pattern" in key ? key.pattern : key.question;
  /* `answeredSince`: a card the user ANSWERED at or after this instant counts as
   * the question already asked — so a caller whose answer the plane does not
   * carry out does not re-raise it on the very next tick. */
  const since = "pattern" in key ? key.answeredSince : undefined;
  let q = sr
    .from("approvals")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq(column, value);
  if (column === "question") q = q.in("kind", [...FOUNDER_BLOCKING_APPROVAL_KINDS]);
  const { data, error } = await (since
    ? q.or(`answered.eq.false,answered_at.gte.${since}`)
    : q.eq("answered", false))
    .limit(1);
  if (error) {
    // UNKNOWN. Not "nothing open" — that reading is the defect.
    return { open: true, measured: false, why: String(error.message || error) };
  }
  return { open: Array.isArray(data) && data.length > 0, measured: true };
}

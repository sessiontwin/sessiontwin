/**
 * A READ THAT FAILED IS NOT AN EMPTY COMPANY.
 *
 * `const { data } = await sr.from(...)` discards `error`. A failed SELECT and
 * an empty table then produce the identical value — `null`, coerced by
 * `data || []` into an empty collection — and the handler answers 200 ok:true
 * with a confident, measured-looking zero, or 404 "not found in this
 * workspace" about a row that is sitting in the table the whole time.
 *
 * `docs/open/DECISIONS-2026-09-06.md` #2 triaged the population in
 * `workspace/index.ts`: 81 sites, 15 of them founder-visible fiction — "a
 * false number, list or headline" shown exactly when the control plane is
 * already degraded. The first sweep fixed fifteen by hand and left the
 * pattern intact, so the next editor could type it straight back in.
 *
 * THIS MODULE IS THE SHAPE THAT CANNOT BE TYPED BACK IN.
 *
 * `rows` / `row` are `null` — never `[]`, never a silent absence — on the
 * failure arm, and the return type is a UNION rather than a pair of
 * independently-nullable fields. That is the load-bearing detail, and it is
 * the same one `loadActiveRepositories` in `workspace/index.ts` already
 * carries: `.rows.length` does not compile until the caller has narrowed the
 * error away, so there is no `|| []` left to write. The default IS the
 * defect; a type that refuses the default is what keeps it out.
 *
 * WHAT THIS DOES NOT CLAIM. No TypeScript type can force a caller to BRANCH.
 * A caller may still write `if (!r.row) return 404` and collapse "failed" into
 * "absent". What this module guarantees is narrower and checkable:
 *
 *   · a failed read never yields an empty collection — `rows` is `null`, so
 *     `.length`, `.map` and `.filter` are unavailable rather than answering 0;
 *   · the fault survives to the caller, so the refusal can say WHICH read
 *     failed — by its `reason`; the database's own message goes to the log;
 *   · every refusal built here carries a machine-readable `reason`, which is
 *     what `every-refusal-this-plane-can-emit-is-named-somewhere` enumerates.
 *
 * The remaining discipline — branch on `.error` BEFORE looking at the data —
 * is graded by
 * `supabase/test/a-discarded-read-error-cannot-become-an-empty-company.test.mjs`,
 * which counts the sites that still discard and holds a ceiling that may only
 * fall.
 */

import { INTERNAL_ERROR_CODE, logInternalError } from "./client-error.ts";

/**
 * What a postgrest (or storage) failure looks like at the only level this
 * plane cares about. Every field optional: the two clients do not agree on
 * which of them is always present, and a refusal must not itself depend on a
 * field that may be missing.
 */
export type ReadFault = {
  message?: string;
  code?: string;
  details?: string;
  hint?: string;
};

/**
 * A list read. `rows: null` means the read FAILED — UNKNOWN, never "no rows".
 * `rows: []` is a fact: the table really had nothing for this tenant.
 */
export type RowsRead<T> =
  | { rows: T[]; error: null }
  | { rows: null; error: ReadFault };

/**
 * A single-row read. Three outcomes, and the first two must never merge:
 *
 *   { row: null, error: <fault> }  the read failed — say so, 500
 *   { row: null, error: null }     the row is genuinely not there — 404
 *   { row: <row>, error: null }    found
 */
export type RowRead<T> =
  | { row: T | null; error: null }
  | { row: null; error: ReadFault };

/** The awaited shape of a postgrest builder, a storage call, or an rpc. */
type ReadResult<D> = { data: D | null; error: ReadFault | null };

/**
 * Await a list query and hand back a union whose failure arm has no list in
 * it. The parameter is deliberately untyped: every caller here is a
 * PostgrestFilterBuilder whose generic argument differs per table, and a
 * narrower signature would push each call site into a cast — which is the
 * discard defect wearing a different coat.
 */
export async function readRows<T = Record<string, unknown>>(
  // deno-lint-ignore no-explicit-any
  query: any,
): Promise<RowsRead<T>> {
  const res = (await query) as ReadResult<T[]>;
  if (res && res.error) return { rows: null, error: res.error };
  const data = res ? res.data : null;
  return { rows: (data || []) as T[], error: null };
}

/**
 * Await a `.maybeSingle()` / `.single()` query. `row: null` with `error: null`
 * is the honest "there is no such row"; `row: null` with an error is "we do
 * not know", and the caller owes the founder a different sentence.
 */
export async function readRow<T = Record<string, unknown>>(
  // deno-lint-ignore no-explicit-any
  query: any,
): Promise<RowRead<T>> {
  const res = (await query) as ReadResult<T>;
  if (res && res.error) return { row: null, error: res.error };
  const data = res ? res.data : null;
  return { row: (data === undefined ? null : data) as T | null, error: null };
}

/**
 * The body a failed read must answer with. It is NOT an empty list and NOT a
 * "not found": `reason` is the machine-readable code the caller branches on,
 * `error` is the sentence the founder reads, and `code: "internal_error"`
 * says the server failed, exactly as `internalError` says it everywhere else.
 *
 * THE DATABASE'S WORDS GO TO THE LOG, NEVER THE BODY (register E1). `detail`
 * carried `fault.message` — a relation, a column, a constraint — to every
 * caller of these refusals, browser, member and machine token alike, at 57
 * workspace sites, while every other failure on the plane had already moved to
 * `internalError`'s rule: a code for the caller, the detail for the log. The
 * source guards could not see it (the spelling was `fault && fault.message`),
 * so it is graded by behaviour: a marker in the fault must reach the log and
 * not the body.
 *
 * `detail: null` stays as a key rather than being omitted, because the SPA's
 * Unknown state is driven by an explicit null (`use-workspace-health.js`,
 * `readRepoAction`) and an absent key there reads as "nothing was wrong".
 * A refusal with no fault (the caller already logged it, or nothing on the
 * server failed) carries no code and writes no log line, as `internalError`.
 *
 * THE ARGUMENT IS AN OBJECT, AND THAT IS NOT A STYLE CHOICE.
 * `every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs` enumerates
 * every refusal code this plane can hand a caller by scanning for the literal
 * `reason: "…"`. A positional `readRefusal("agent_read_failed", …)` is
 * invisible to it, so every refusal built through this helper would have
 * silently left the ratchet — a helper that made refusals tidier and
 * un-graded. Named fields keep them enumerable.
 */
export function readRefusal(
  refusal: { reason: string; fault?: ReadFault | null; sentence: string },
): { error: string; reason: string; detail: null; code?: typeof INTERNAL_ERROR_CODE } {
  const fault = refusal.fault;
  if (!fault) return { error: refusal.sentence, reason: refusal.reason, detail: null };
  logInternalError(refusal.reason, fault);
  return { error: refusal.sentence, reason: refusal.reason, detail: null, code: INTERNAL_ERROR_CODE };
}

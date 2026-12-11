/**
 * WHICH WORKSPACES AN EMAIL CAN REACH — the membership rule, in one place.
 *
 * Its own module, and not because auth.ts was crowded: auth.ts imports
 * supabase-js over https, so nothing outside Deno can load it, and the rule
 * therefore had no test that could RUN it. It had exactly the kind of defect a
 * running test catches and a source-text assertion does not — one caller asked
 * half of it.
 *
 * `sr` is duck-typed on purpose: it is the service client in production and a
 * two-question fake in the test, and this module cares only that `.from(...)`
 * answers `.select().eq().contains().order().limit()`.
 */
export type WorkspaceRow = Record<string, unknown>;

/**
 * WHAT `sr` MUST STRUCTURALLY PROVIDE — kept as prose, not as a type, on purpose.
 *
 *   from(table).select(cols).eq(col, val) | .contains(col, vals)
 *
 * This was a `Queryable` type, and the parameter below was
 * `Queryable | { from: (t: string) => any }`. The second member already accepted
 * everything the first did, so the union was redundant — and checking a real
 * `SupabaseClient` against BOTH arms is what produced
 *
 *   TS2589: Type instantiation is excessively deep and possibly infinite
 *
 * at `_shared/auth.ts:42`. Every edge function imports `auth.ts`, so that one
 * line meant NOTHING in this deployment type-checked, and nothing anywhere ran
 * `deno check` to notice. Removing the redundant arm clears it.
 *
 * The looser signature is not a loss of safety that was being enjoyed: the union
 * was already satisfiable by the `any` arm, so the strict shape was never
 * enforcing anything on a real caller. It documented an intent, and it still
 * does — here, where a redundant union cannot cost a whole deployment its type
 * check.
 */

/**
 * A FAILED LOOKUP IS NOT "THE USER HAS NO COMPANY" (C4, 2026-09-27).
 *
 * Both reads below discarded their `error`. A failed SELECT then answered
 * `[]`, and `[]` is the one answer every caller treats as "this person owns
 * nothing": `resolveAuth` built the `_pending_ensure` placeholder, `list`
 * returned `workspaces: []` (every SPA boot path sends that to /onboarding —
 * an empty company, shown exactly while the database is degraded), and
 * `ensure` went on to mint a SECOND company for a founder who already has one.
 *
 * So a failed read now THROWS this, and never returns a list. A thrown error
 * cannot be coerced with `|| []`; each caller has to decide what "we could
 * not look" means, and every caller in this plane answers it with a refusal
 * the SPA shows (`reason: "workspace_read_failed"`), never with an empty
 * company. `_shared/deletion.ts` already asked these two questions with their
 * errors kept for the same reason; this is the same rule for landing a session.
 */
export class WorkspaceLookupFailed extends Error {
  readonly fault: { message?: string; code?: string };
  constructor(fault: { message?: string; code?: string } | null | undefined) {
    const f = fault || {};
    super(`workspace lookup failed: ${String(f.message || f.code || "read failed")}`);
    this.name = "WorkspaceLookupFailed";
    this.fault = { message: f.message, code: f.code };
  }
}

/**
 * EVERY WORKSPACE THIS EMAIL CAN REACH — the rule, asked once.
 *
 * Two questions, because there are two ways to belong: you own the row, or your
 * address is in `member_emails`. Written as ONE function because half of it was
 * asked by accident and nobody the founder invited could reach the product: the
 * `get | list | ensure` branch re-queried with `.eq("owner_email", email)` and
 * only that, so `list` returned `workspaces: []` for a member — and `list` is
 * what every boot path in the SPA keys off. The user signed in successfully and
 * bounced between /os and /onboarding for ever, told by the form that them
 * company already existed.
 *
 * Deduped by id: the owner is normally in `member_emails` too, and a company
 * listed twice would be a second company as far as any caller can tell.
 */
export async function workspacesForEmail(
  sr: { from: (table: string) => any },
  email: string,
): Promise<WorkspaceRow[]> {
  const needle = String(email || "").trim().toLowerCase();
  if (!needle) return [];
  const { data: owned, error: ownedErr } = await sr
    .from("workspaces")
    .select("*")
    .eq("owner_email", needle)
    .order("created_at", { ascending: true })
    .limit(20);
  if (ownedErr) throw new WorkspaceLookupFailed(ownedErr);
  // Member match (array contains) — PostgREST cs operator.
  const { data: membered, error: memberedErr } = await sr
    .from("workspaces")
    .select("*")
    .contains("member_emails", [needle])
    .order("created_at", { ascending: true })
    .limit(20);
  if (memberedErr) throw new WorkspaceLookupFailed(memberedErr);
  const byId = new Map<string, WorkspaceRow>();
  for (const row of [...(owned || []), ...(membered || [])]) {
    const id = row?.id != null ? String(row.id) : "";
    if (id && !byId.has(id)) byId.set(id, row);
  }
  return [...byId.values()];
}


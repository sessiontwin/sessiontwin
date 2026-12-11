/**
 * Tenant isolation — fail closed. Missing workspace_id is empty, never "all rows."
 *
 * Edge handlers still apply `.eq("workspace_id", …)` at the query. These helpers
 * model that contract for tests (two workspaces, no live second company).
 *
 * Every table here is RLS deny-all and the Edge holds the service role, so
 * that query filter IS the boundary — there is no database backstop under it.
 * What watches the filters is `supabase/test/lib/tenant-boundary-scan.mjs`.
 */

/**
 * EVERY table in `supabase/migrations/` that has a `workspace_id` column.
 *
 * This list is TRANSCRIBED here because Deno Edge cannot read the migrations
 * directory at runtime, and it is DERIVED in the test plane:
 * `supabase/test/lib/tenant-boundary-scan.mjs#deriveTenantTables()` reads the
 * migrations and `tenant-boundary-matrix.test.mjs` asserts this array equals
 * what it found, naming any table that is here and not in the schema or in the
 * schema and not here. So a new tenant table cannot arrive unwatched: the day
 * its migration lands, that assertion says its name.
 *
 * It was six names until 2026-09-06 — missions, verdicts, objectives,
 * policies, mission_steps, deliberations — and the other twenty-four tenant
 * tables were in no isolation enumeration at all.
 *
 * Later on 2026-09-06 it became thirty-three: `twin_snapshots`,
 * `department_subscriptions` and `model_lane_calls` landed with the Twin fold.
 * That was not a courtesy — `tenant-boundary-matrix.test.mjs` derives the list
 * from the migrations and asserts equality, so a tenant table whose migration
 * lands without a line here turns that suite red by name. The coupling is the
 * point: it is what makes "a new tenant table cannot arrive unwatched" a
 * mechanism rather than a habit.
 *
 * `workspaces` is NOT here. It is the tenant root: it carries an `id`, not a
 * `workspace_id`, and is scoped by identity rather than by filter.
 */
export const TENANT_TABLES = [
  "agents",
  "approvals",
  "case_drafts",
  "case_messages",
  "checkout_redemptions",
  "company_maps",
  "connections",
  "customer_cases",
  "deliberations",
  "department_subscriptions",
  "employee_chat_messages",
  "employee_definitions",
  "employee_skills",
  "environments",
  "fleet_streams",
  "founder_rulings",
  "github_oauth_states",
  "idempotency_keys",
  "license_activations",
  "mission_outcomes",
  "mission_steps",
  "missions",
  "model_lane_calls",
  "objectives",
  "opportunities",
  "policies",
  "push_subscriptions",
  "repositories",
  "sales_batches",
  "sales_drafts",
  "sales_leads",
  "sales_offers",
  "scheduled_instructions",
  "seat_sync_leases",
  "service_tokens",
  "session_learnings",
  "skill_carries",
  "skills",
  "social_account",
  "social_media",
  "social_post",
  "social_publish_attempt",
  "social_slot",
  "stripe_events",
  "twin_snapshots",
  "verdicts",
] as const;

/**
 * TENANT TABLES WHOSE ROWS SURVIVE THE COMPANY, orphaned rather than removed.
 *
 * `20260917140000` made these two `on delete set null`: what is spent is a
 * fact about the PAYMENT, and a receipt that vanishes lets one payment be
 * spent again by deleting the workspace and re-creating it. They are still
 * tenant tables — every query against them carries its tenant predicate — but
 * the root delete leaves the row and cuts its link.
 *
 * Named here because `delete_workspace` counts rows before and after, and an
 * after-count of zero means two different things for these two tables than
 * for every other: not "removed", but "kept, with no company on it". Reporting
 * the first when the second is true is how a founder reads "Deleted. Every
 * tenant table is empty" over a row that is still there (found by review,
 * 2026-09-17).
 */
export const ORPHANED_NOT_REMOVED_TABLES = Object.freeze([
  "checkout_redemptions",
  "license_activations",
]) as readonly string[];

export type TenantTable = (typeof TENANT_TABLES)[number];

export type IsolationOk = { ok: true; workspaceId: string };
export type IsolationDeny = {
  ok: false;
  error: string;
  reason: "missing_workspace_id" | "cross_workspace";
  status: 400 | 403;
};
export type IsolationResult = IsolationOk | IsolationDeny;

export function requireWorkspaceId(workspaceId: unknown): IsolationResult {
  const id = String(workspaceId ?? "").trim();
  if (!id) {
    return {
      ok: false,
      error: "workspace_id required",
      reason: "missing_workspace_id",
      status: 400,
    };
  }
  return { ok: true, workspaceId: id };
}

/**
 * Token workspace wins. A body workspace_id that disagrees is 403, not a switch.
 */
export function rejectCrossWorkspaceBody(
  tokenWorkspaceId: unknown,
  bodyWorkspaceId: unknown,
): IsolationResult {
  const token = requireWorkspaceId(tokenWorkspaceId);
  if (!token.ok) return token;
  const body = bodyWorkspaceId == null ? "" : String(bodyWorkspaceId).trim();
  if (body && body !== token.workspaceId) {
    return {
      ok: false,
      error: "workspace_id does not match token",
      reason: "cross_workspace",
      status: 403,
    };
  }
  return token;
}

/**
 * Apply equality filters. If `workspace_id` is present and empty → [].
 * If `workspace_id` is omitted, other filters still run (that is the leak
 * a dropped `.eq("workspace_id")` would produce). Tests assert production
 * source never omits it.
 */
export function selectTenant<T extends Record<string, unknown>>(
  rows: T[],
  filters: Record<string, unknown>,
): T[] {
  if (Object.prototype.hasOwnProperty.call(filters, "workspace_id")) {
    const ws = String(filters.workspace_id ?? "").trim();
    if (!ws) return [];
  }
  return rows.filter((row) => {
    for (const [key, value] of Object.entries(filters)) {
      if (String(row[key] ?? "") !== String(value ?? "")) return false;
    }
    return true;
  });
}

/** OS-brief / verify read path: no workspace_id → no rows. */
export function scopedRows<T extends Record<string, unknown>>(
  rows: T[] | null | undefined,
  workspaceId: unknown,
): T[] {
  const gate = requireWorkspaceId(workspaceId);
  if (!gate.ok) return [];
  return selectTenant(rows || [], { workspace_id: gate.workspaceId });
}

export function rowBelongsToWorkspace(
  row: Record<string, unknown> | null | undefined,
  workspaceId: unknown,
): boolean {
  const gate = requireWorkspaceId(workspaceId);
  if (!gate.ok || !row) return false;
  return String(row.workspace_id ?? "") === gate.workspaceId;
}

/**
 * Social Super Agent — who the hire is, before any post exists.
 *
 * docs/SOCIAL-SUPER-AGENT.md §2 · §11 (S0). Model C still holds: ONE `Agent`
 * row, no `SuperAgent` species table. What Social adds is that the hire is the
 * lead by construction — the founder is not asked "as lead?" and is never told
 * to promote a specialist later. Everywhere else `outcome_owner` stays an
 * explicit founder act (docs/SUPER-AGENT-MODEL.md), which is why this module
 * forces the flag for exactly one department id and reads it for the rest.
 *
 * Pure: no Supabase client, no fetch. The edge handler supplies the rows.
 */

export const SOCIAL_DEPARTMENT_ID = "social";

/**
 * A cloud capability, like Gmail — NOT `cli://claude-code` on the founder's
 * Mac. Social must be hireable by a company that has never linked a machine
 * and owns no repository, so the Social runtime cannot be a CLI executor.
 */
export const SOCIAL_PUBLISHER_EXECUTOR = "social://publisher";

/** Founder-facing title. "Social Super Agent" is the product name, not a species. */
export const SOCIAL_ROLE_TITLE = "Social Super Agent";

/** §4: publish runs on a standing schedule approval, not a per-post yes. */
export const SOCIAL_AUTONOMY_LEVEL = "scheduled_publish";

/** @param departmentId department the hire lands in */
export function isSocialDepartment(departmentId: unknown): boolean {
  return String(departmentId || "").trim() === SOCIAL_DEPARTMENT_ID;
}

/**
 * Executor for a hire that named none.
 *
 * The plane-wide default is `cli://claude-code`, which for Social would claim
 * the founder's Mac publishes to LinkedIn. It does not.
 */
export function defaultExecutorForDepartment(
  departmentId: unknown,
  fallback = "cli://claude-code",
): string {
  return isSocialDepartment(departmentId) ? SOCIAL_PUBLISHER_EXECUTOR : fallback;
}

export type LeadFields = {
  outcome_owner: boolean;
  leads_department_id: string | null;
};

/**
 * Normalize founder intent into the two durable columns.
 *
 * Mirrors `base44/shared/outcome-ownership.js` `normalizeLeadFields` — same
 * truthy vocabulary, same invariant (`outcome_owner: false` ⇒ null department)
 * — and adds the Social rule on top. Kept as its own module rather than
 * imported across planes because the Base44 file is `.js` under a different
 * runtime; the shared behaviour is pinned by test instead of by import.
 */
export function normalizeLeadFields(hire: Record<string, unknown> = {}): LeadFields {
  const department_id = String(hire.department_id || "").trim() || null;
  if (!department_id) return { outcome_owner: false, leads_department_id: null };
  if (isSocialDepartment(department_id)) {
    // §2: "Do not show the 'as lead?' checkbox for this role — they are the
    // lead." A client that sends outcome_owner:false for Social is out of date,
    // not expressing founder intent, so the department wins over the payload.
    return { outcome_owner: true, leads_department_id: SOCIAL_DEPARTMENT_ID };
  }
  const raw = hire.outcome_owner;
  const wantsLead = raw === true || raw === "true" || raw === 1 || raw === "1" || raw === "yes";
  if (!wantsLead) return { outcome_owner: false, leads_department_id: null };
  return { outcome_owner: true, leads_department_id: department_id };
}

/** Is this row a ready (or legacy) hire that can hold the lead seat? */
export function isReadyLeadCandidate(agent: Record<string, unknown> | null): boolean {
  if (!agent?.id) return false;
  if (String(agent.status || "active") === "archived") return false;
  const phase = String(agent.hire_phase || "ready");
  return phase === "ready";
}

/**
 * The ready lead already holding `departmentId`, or null. Never invents a row.
 *
 * @param agents rows for ONE workspace — the caller scopes the query
 */
export function existingDepartmentLead(
  agents: Record<string, unknown>[] | null | undefined,
  departmentId: unknown,
  excludeAgentId: string | null = null,
): Record<string, unknown> | null {
  const dept = String(departmentId || "").trim();
  if (!dept) return null;
  return (agents || []).find((a) =>
    isReadyLeadCandidate(a)
    && a.outcome_owner === true
    && String(a.leads_department_id || "").trim() === dept
    && a.id !== excludeAgentId
  ) || null;
}

/**
 * The refusal a second lead gets — named person, named way out.
 *
 * §21: a refusal the founder cannot investigate is a dead end. The user is told who
 * holds the seat, so "fire them or hire this one as a specialist" is a decision
 * the user can make from the sentence alone.
 */
export function refuseSecondLead(
  existing: Record<string, unknown> | null,
  departmentId: unknown,
): { error: string; reason: string; blocked: Record<string, unknown> } | null {
  if (!existing) return null;
  const dept = String(departmentId || "").trim();
  const who = String(existing.display_name || "Someone").trim() || "Someone";
  return {
    error:
      `${who} already leads ${dept}. One lead per department — archive them first,`
      + ` or hire this person into another department.`,
    reason: "department_lead_taken",
    blocked: {
      missing: "free lead seat",
      department_id: dept,
      held_by_agent_id: String(existing.id || ""),
      held_by: who,
      do: "Archive the current lead, or pick another department",
    },
  };
}

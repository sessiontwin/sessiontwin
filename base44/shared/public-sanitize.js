/**
 * Client-facing sanitizers — never return claim tokens, credential hashes, or Stripe IDs.
 */

/** Workspace for browser/CLI clients. */
export function publicWorkspace(ws) {
  if (!ws) return null;
  const {
    cli_token_hash: _hash,
    stripe_customer_id: _sc,
    stripe_subscription_id: _ss,
    device_pair_secret_hash: _dph,
    device_pair_id: _dpi,
    device_pair_expires_at: _dpe,
    device_pair_status: _dps,
    employee_chat: _employeeChat,
    ...safe
  } = ws;
  return {
    ...safe,
    cli_linked: Boolean(ws.cli_token_hash),
    cli_token_prefix: ws.cli_token_prefix || null,
    device_pair_pending: Boolean(
      ws.device_pair_id
      && ws.device_pair_secret_hash
      && String(ws.device_pair_status || "") === "pending",
    ),
  };
}

/**
 * Mission for clients — never return lease_holder.
 * For machine_queue, durable lease_holder is a digest (not the raw claim_token),
 * but product APIs still strip it. Expose lease_active for Starting/Working UI.
 */
export function publicMission(mission) {
  if (!mission) return null;
  const { lease_holder: _lh, ...safe } = mission;
  return {
    ...safe,
    lease_active: Boolean(mission.lease_holder && mission.leased_at),
    leased_at: mission.leased_at || null,
  };
}

/**
 * Objective for clients — and for the Super Agent, which reads exactly what the
 * founder's dashboard reads.
 *
 * `progress` is the count of steps that reached `verified`, and `verified` is
 * only ever set from an independent Verdict or a verified runtime snapshot. It
 * is deliberately NOT a percentage: a percentage invites a plan that has not run
 * to look like 0% of something in motion, and §38 forbids fabricated progress.
 * `steps_total` beside it makes "0 of 3" the honest statement it is.
 */
export function publicObjective(o, planRow = null) {
  if (!o) return null;
  /* The plan is a separate row and may genuinely not have been read. `null` for
   * the counts then means UNKNOWN, which is the honest word — `0 of 0` would be
   * a claim that the objective has no work, and that claim would be invented.
   *
   * The same rule binds `mission_ids` and `plan_revisions`: an empty ARRAY is a
   * claim ("this plan created nothing", "this plan was never revised") and a
   * plan nobody read cannot make it. Every plan-derived field below is therefore
   * `known ? <the fact> : null` — one rule, applied without exception, so no
   * reader has to remember which of them lies. */
  const known = Boolean(planRow) && Array.isArray(planRow.steps);
  const plan = known ? planRow.steps : [];
  return {
    id: o.id,
    workspace_id: o.workspace_id,
    department_id: o.department_id || null,
    statement: o.statement,
    target: o.target || null,
    horizon: o.horizon || null,
    status: o.status || "planning",
    blocked_reason: o.blocked_reason || null,
    owner_super_agent: o.owner_super_agent || null,
    owner_agent_id: o.owner_agent_id || null,
    source: o.source || "founder",
    customer_case_id: o.customer_case_id || null,
    created_by: o.created_by || null,
    created_date: o.created_date || null,
    closed_at: o.closed_at || null,
    plan_id: o.plan_id || null,
    plan: known
      ? plan.map((s) => ({
        order: s.order,
        title: s.title || null,
        goal: s.goal,
        status: s.status,
        // The same three fields publicPlan carries, and for the reasons Plan.json
        // gives for storing them: `done_when` is what "Verified" was measured
        // against, `backlog_id` makes the founder's document and this plan name
        // the same work, and `depends_on` is why a later step waited. Dropping
        // them here meant the dashboard — which reads THIS payload, not the plan
        // — was the one surface that could not answer any of the three.
        done_when: s.done_when || null,
        backlog_id: s.backlog_id || null,
        depends_on: Array.isArray(s.depends_on) ? s.depends_on : [],
        mission_id: s.mission_id || null,
        agent_id: s.agent_id || null,
        environment_id: s.environment_id || null,
        attempts: Number(s.attempts) || 0,
        reassignments: Number(s.reassignments) || 0,
        last_error: s.last_error || null,
      }))
      : null,
    plan_revision: known ? Number(planRow.revision) || 0 : null,
    /* WHY the plan changed, not just how often. `plan_revision: 3` alone tells
     * the founder their manager changed its mind three times and refuses to say
     * what about — the one record the user cannot rebuild from missions. Same window
     * as publicPlan (newest last, last 40), because two answers to "what
     * changed" would be two answers. */
    plan_revisions: known
      ? (Array.isArray(planRow.revisions) ? planRow.revisions.slice(-40) : [])
      : null,
    steps_total: known ? plan.length : null,
    steps_verified: known ? plan.filter((s) => s.status === "verified").length : null,
    mission_ids: known
      ? (Array.isArray(planRow.mission_ids) ? planRow.mission_ids : [])
      : null,
    evidence: Array.isArray(o.evidence) ? o.evidence : [],
    outcome_summary: o.outcome_summary || null,
    escalation_approval_id: o.escalation_approval_id || null,
    last_tick_at: o.last_tick_at || null,
    tick_count: Number(o.tick_count) || 0,
  };
}

/**
 * Plan for clients. Its revision history is the record of the Super Agent
 * changing its mind, which is the one thing a founder cannot reconstruct from
 * missions alone — so it is exposed, newest last, rather than summarised.
 */
export function publicPlan(p) {
  if (!p) return null;
  const steps = Array.isArray(p.steps) ? p.steps : [];
  return {
    id: p.id,
    workspace_id: p.workspace_id,
    objective_id: p.objective_id,
    owner_super_agent: p.owner_super_agent || null,
    revision: Number(p.revision) || 0,
    steps: steps.map((s) => ({
      order: s.order,
      title: s.title || null,
      goal: s.goal,
      status: s.status,
      done_when: s.done_when || null,
      // Which self-build backlog entry this step is, and what it waited for.
      // Null for a step the founder typed directly — absent is absent, not "".
      backlog_id: s.backlog_id || null,
      depends_on: Array.isArray(s.depends_on) ? s.depends_on : [],
      mission_id: s.mission_id || null,
      agent_id: s.agent_id || null,
      environment_id: s.environment_id || null,
      attempts: Number(s.attempts) || 0,
      reassignments: Number(s.reassignments) || 0,
      last_error: s.last_error || null,
    })),
    steps_total: steps.length,
    steps_verified: steps.filter((s) => s.status === "verified").length,
    mission_ids: Array.isArray(p.mission_ids) ? p.mission_ids : [],
    revisions: Array.isArray(p.revisions) ? p.revisions.slice(-40) : [],
    last_tick_at: p.last_tick_at || null,
  };
}

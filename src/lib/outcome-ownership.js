/**
 * Model C — outcome ownership on hired Agents.
 *
 * docs/SUPER-AGENT-MODEL.md: one hireable person type; Super Agent is a role.
 * This module resolves lead fields and binds Objectives to people without
 * inventing Agents or granting the Super Agent tick any hire authority.
 *
 * First-class SPA copy (2026-08-30, base44 cutover step 2). This module has
 * no dependencies of its own, so nothing else needed to move with it. The
 * `base44/shared/outcome-ownership.js` copy still exists and is still the one
 * every other current importer (base44/functions/workspace/entry.js,
 * base44/shared/hire-agent.js, base44/shared/dev-client equivalents) reads —
 * this file is not yet referenced by them. Keep the two in sync until every
 * importer is repointed here and the base44 copy can be removed.
 */

/**
 * A LIST, OR AN EMPTY ONE — never a crash on the shape.
 *
 * `(x || [])` is false only for a FALSY x. A 200 that answers `{}` where an
 * array was promised is truthy, so `.filter` / `.find` / `.some` threw a
 * TypeError and took the caller down with it. Measured across six readers in
 * this library on 2026-09-18; three of them were reached through one malformed
 * field, because `hiredEmployees`, `staffing` and `caseAssignee` share it.
 *
 * Degrading to "not staffed" is the honest answer to a malformed answer. A
 * thrown TypeError is not — it is the same failure the display layer exists to
 * turn into a sentence, arriving somewhere nothing can turn it into one.
 */
function asList(value) {
  return Array.isArray(value) ? value : [];
}


/**
 * Normalize founder/Formation lead intent into durable Agent fields.
 * outcome_owner false ⇒ leads_department_id null (invariant).
 *
 * @param {object} hire validated hire data (must include department_id)
 * @returns {{ outcome_owner: boolean, leads_department_id: string|null }}
 */
export function normalizeLeadFields(hire = {}) {
  const department_id = String(hire.department_id || "").trim() || null;
  const wantsLead = hire.outcome_owner === true
    || hire.outcome_owner === "true"
    || hire.outcome_owner === 1
    || hire.outcome_owner === "1"
    || hire.outcome_owner === "yes";
  if (!wantsLead || !department_id) {
    return { outcome_owner: false, leads_department_id: null };
  }
  return { outcome_owner: true, leads_department_id: department_id };
}

/**
 * Is this Agent row a ready (or legacy) hire that can lead / be selected?
 * @param {object} agent
 */
export function isReadyLeadCandidate(agent) {
  if (!agent?.id) return false;
  if (agent.status === "archived") return false;
  if (agent.hire_phase && agent.hire_phase !== "ready") return false;
  return true;
}

/**
 * Ready Agent that leads department D, or null.
 * Never invents a row. If two somehow exist, picks the oldest hired_at / id.
 *
 * @param {object[]} agents
 * @param {string|null|undefined} departmentId
 * @returns {object|null}
 */
export function findDepartmentLead(agents, departmentId) {
  const dept = String(departmentId || "").trim();
  if (!dept) return null;
  const leads = asList(agents)
    .filter((a) => isReadyLeadCandidate(a)
      && a.outcome_owner === true
      && String(a.leads_department_id || "").trim() === dept)
    .sort((a, b) => {
      const ta = new Date(a.hired_at || a.created_date || 0).getTime();
      const tb = new Date(b.hired_at || b.created_date || 0).getTime();
      if (ta !== tb) return ta - tb;
      return String(a.id).localeCompare(String(b.id));
    });
  return leads[0] || null;
}

/**
 * Stamp owner_agent_id for an Objective create payload.
 * Keep owner_super_agent (URI) for tick routing.
 *
 * @param {object[]} agents
 * @param {string|null|undefined} departmentId
 * @returns {string|null}
 */
export function resolveOwnerAgentId(agents, departmentId) {
  return findDepartmentLead(agents, departmentId)?.id || null;
}

/**
 * Another ready lead already owns this department (excluding self).
 *
 * @param {object[]} agents
 * @param {string} departmentId
 * @param {string|null} [excludeAgentId]
 * @returns {object|null} the conflicting lead, if any
 */
export function existingDepartmentLead(agents, departmentId, excludeAgentId = null) {
  const dept = String(departmentId || "").trim();
  if (!dept) return null;
  return asList(agents).find((a) => isReadyLeadCandidate(a)
    && a.outcome_owner === true
    && String(a.leads_department_id || "").trim() === dept
    && a.id !== excludeAgentId) || null;
}

/**
 * Resolve lead person for Super Agents UI from objectives + team cards / agents.
 *
 * @param {object[]} objectives publicObjective rows for one manager URI
 * @param {object[]} team snapshot.team cards (hired: true, agent_id)
 * @returns {{ agent_id: string, display_name: string, role_title: string|null }|null}
 */
export function leadPersonFromObjectives(objectives, team) {
  const rows = Array.isArray(objectives) ? objectives : [];
  const counts = new Map();
  for (const o of rows) {
    const id = String(o?.owner_agent_id || "").trim();
    if (!id) continue;
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  if (!counts.size) return null;
  let bestId = null;
  let bestN = 0;
  for (const [id, n] of counts) {
    if (n > bestN || (n === bestN && String(id) < String(bestId || ""))) {
      bestId = id;
      bestN = n;
    }
  }
  // Never invent a person: owner_agent_id without a hired team card is unresolved.
  const card = asList(team).find((e) => e?.hired === true && e.agent_id === bestId);
  if (!card) return null;
  return {
    agent_id: bestId,
    display_name: card.name || card.display_name || bestId,
    role_title: card.role || card.role_title || null,
  };
}

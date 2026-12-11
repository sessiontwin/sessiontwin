/**
 * Company OS download of sessiontwin.evidence.v1.
 *
 * Session G's exporter is the bundle. This file is the product door: a founder
 * in /os can get the same JSON a script would write, with the same honesty
 * rule. It is not an "enterprise audit export". Isolation is not LIVE.
 */
import { canReadMission } from "./access.js";
import {
  EVIDENCE_CLAIMS,
  exportEvidence,
} from "./evidence-export.js";

export { EVIDENCE_CLAIMS };

const STEP_CAP = 5000;
const IDENTITY_CAP = 500;
const CHECKPOINT_CAP = 100;
const MISSION_CAP = 80;

/**
 * Unauthenticated → 401. Other tenant / non-member → 404 (same as a stranger).
 * Permission (`audit:read`) is a separate iam() check in the handler.
 *
 * @param {{ user?: { email?: string } | null, workspace?: object | null, isMember?: boolean }} args
 * @returns {{ ok: true, status: 200 } | { ok: false, status: number, error: string }}
 */
export function evidenceExportAccess({ user, workspace, isMember } = {}) {
  if (!user?.email) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  if (!workspace || !isMember) {
    return { ok: false, status: 404, error: "workspace not found" };
  }
  return { ok: true, status: 200 };
}

/**
 * A bundle that would claim isolation LIVE / enterprise security / tamper-proof
 * is refused even if the log is honest. Same rule as verifyEvidence.
 *
 * @param {object} bundle
 * @returns {{ ok: true } | { ok: false, status: 400, error: string }}
 */
export function refuseOverclaimingBundle(bundle) {
  const claims = bundle?.claims || {};
  if (claims.isolation_live === true || claims.enterprise_security === true || claims.tamper_proof === true) {
    return {
      ok: false,
      status: 400,
      error: "bundle overclaims (LIVE isolation / enterprise security / tamper-proof)",
    };
  }
  const revoke = String(claims.revoke ?? "").toLowerCase();
  if (/\binstant\b|\bimmediately?\b/.test(revoke) && !/\beventual\b/.test(revoke)) {
    return {
      ok: false,
      status: 400,
      error: "bundle overclaims instant revoke (revoke is eventual under Base44 LWW)",
    };
  }
  if (claims.d4_6 != null && claims.d4_6 !== "BLOCKED-ON-PLATFORM") {
    return {
      ok: false,
      status: 400,
      error: "bundle overclaims D4.6 (BLOCKED-ON-PLATFORM on Base44)",
    };
  }
  if (claims.soft_cas === true || claims.soft_cas === "hard" || claims.soft_cas === "CAS") {
    return {
      ok: false,
      status: 400,
      error: "bundle overclaims Soft-CAS as hard/real CAS",
    };
  }
  return { ok: true };
}

function publicIdentities(rows) {
  return (Array.isArray(rows) ? rows : []).map((i) => ({
    fingerprint: i.fingerprint,
    public_jwk: i.public_jwk,
  })).filter((i) => i.fingerprint && i.public_jwk);
}

function publicCheckpoints(rows) {
  return (Array.isArray(rows) ? rows : []).map((c) => ({
    mission_id: c.mission_id,
    size: c.size,
    root: c.root,
    ...(c.note ? { note: c.note } : {}),
  }));
}

/**
 * Load one mission's ledger in this workspace and export it.
 * seq is per-mission — pooling every mission would fabricate gaps.
 *
 * A mission_id that is not readable in this workspace is 404, the same answer
 * a stranger gets. It does not confirm that another tenant's mission exists.
 *
 * @param {any} sr service-role client
 * @param {{ workspace: object, email: string, missionId?: string | null }} args
 */
export async function assembleWorkspaceEvidence(sr, { workspace, email, missionId = null } = {}) {
  const missions = await sr.entities.Mission.filter(
    { workspace_id: workspace.id },
    "-created_date",
    MISSION_CAP,
  ).catch(() => []);
  const readable = (Array.isArray(missions) ? missions : [])
    .filter((m) => canReadMission(m, email, workspace));

  let mission = null;
  const wanted = missionId != null && String(missionId).trim() ? String(missionId).trim() : null;
  if (wanted) {
    mission = readable.find((m) => m.id === wanted) || null;
    if (!mission) {
      return { ok: false, status: 404, error: "workspace not found" };
    }
  } else {
    mission = readable[0] || null;
  }

  if (!mission) {
    const bundle = await exportEvidence([], [], []);
    const over = refuseOverclaimingBundle(bundle);
    if (!over.ok) return over;
    return {
      ok: true,
      bundle,
      workspace_id: workspace.id,
      mission_id: null,
      does_not_prove: [...EVIDENCE_CLAIMS.does_not_prove],
    };
  }

  const [steps, identities, checkpoints] = await Promise.all([
    sr.entities.Step.filter({ mission_id: mission.id }, "seq", STEP_CAP),
    sr.entities.Identity.list("-created_date", IDENTITY_CAP),
    sr.entities.Checkpoint.filter({ mission_id: mission.id }, "-size", CHECKPOINT_CAP),
  ]);

  const bundle = await exportEvidence(
    Array.isArray(steps) ? steps : [],
    publicIdentities(identities),
    publicCheckpoints(checkpoints),
  );
  const over = refuseOverclaimingBundle(bundle);
  if (!over.ok) return over;

  return {
    ok: true,
    bundle,
    workspace_id: workspace.id,
    mission_id: mission.id,
    does_not_prove: [...EVIDENCE_CLAIMS.does_not_prove],
  };
}

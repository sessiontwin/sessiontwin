/**
 * The verdict on one mission's ledger.
 *
 * Per mission, never global. `seq` is assigned per mission, so pooling every
 * mission's steps into one array makes the sequence look full of holes and the
 * Merkle root meaningless — the audit would report fabricated tampering on a
 * perfectly clean ledger the moment a second mission existed. A headline feature
 * that goes red on correct data is worse than not having it.
 *
 * All the reasoning is in `shared/audit.js`; this file only fetches. The browser
 * calls the same `auditLedger()` on rows it fetched itself, so a judge never has
 * to take the backend's word for the backend. If the two ever disagree, the
 * disagreement is the finding.
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import { auditLedger } from "./shared/audit.js";
import { canReadMission, can, sessionPrincipal } from "./shared/access.js";

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user?.email) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const sr = base44.asServiceRole;
    const { mission_id, prove_seq = null } = await req.json().catch(() => ({}));

    if (!mission_id) {
      return Response.json({ error: "mission_id is required — a ledger is audited per mission" }, { status: 400 });
    }

    const mission = await sr.entities.Mission.get(mission_id).catch(() => null);
    const workspace = mission?.workspace_id
      ? await sr.entities.Workspace.get(mission.workspace_id).catch(() => null)
      : null;
    if (mission?.workspace_id && !workspace && user.role !== "admin") {
      return Response.json({ error: "mission not found" }, { status: 404 });
    }
    // This is the per-mission ledger, so the gate is mission:read (IAM §3
    // "List / read missions"), not the tenant-wide audit:read row. Public
    // exhibits stay open — the role gate applies to workspace-scoped reads.
    const roleGateOk = mission?.is_public
      || !workspace
      || can(sessionPrincipal(user, workspace), "mission:read", { workspace, resource: mission });
    const allowed = user.role === "admin"
      || (canReadMission(mission, user.email, workspace) && roleGateOk);
    if (!mission || !allowed) {
      return Response.json({ error: "mission not found" }, { status: 404 });
    }

    const [steps, identities, checkpoints] = await Promise.all([
      sr.entities.Step.filter({ mission_id }, "seq", 5000),
      sr.entities.Identity.list("-created_date", 500),
      sr.entities.Checkpoint.filter({ mission_id }, "-size", 100),
    ]);

    const verdict = await auditLedger(steps, identities, checkpoints, { proveSeq: prove_seq });
    return Response.json({ mission_id, ...verdict });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});

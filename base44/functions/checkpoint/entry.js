/**
 * The witness. Runs nightly and writes down what the tree looked like.
 *
 * A checkpoint is the only defence against a rewrite. Signatures catch someone
 * editing a row; the sequence catches someone deleting one; neither catches an
 * attacker who rewrites the whole history and re-signs it under a key they
 * control. Only a root that somebody already wrote down can contradict that.
 *
 * There is a real limitation here and it belongs in the code rather than in a
 * footnote: this checkpoint is stored in the same database as the steps, so a
 * service-role write can rewrite both. That makes it a defence against a
 * compromised *worker*, not a compromised *backend*. The honest fix is to
 * publish the root somewhere the backend does not control — `WITNESS_WEBHOOK`
 * posts it out if set, and the browser keeps the last root it saw regardless.
 *
 * Gated by internalAuthorized (fail closed unless INTERNAL_SECRET/CRON_SECRET).
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import { root } from "./shared/merkle.js";
import { stepLeaf } from "./shared/steps.js";
import { internalAuthorized } from "./shared/internal.js";

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    const req_body = await req.json().catch(() => ({}));

    // The witness walks every mission in the system, so it reads across all
    // tenants by design. That is exactly why an arbitrary signed-in user must
    // not be able to trigger it: only the nightly cron (internal secret) or an
    // operator (admin) may.
    if (!internalAuthorized(req, req_body) && user?.role !== "admin") {
      return Response.json({ error: "forbidden" }, { status: 403 });
    }

    const sr = base44.asServiceRole;

    const missions = await sr.entities.Mission.list("-created_date", 200);
    const written = [];

    for (const m of missions) {
      const steps = await sr.entities.Step.filter({ mission_id: m.id }, "seq", 5000);
      if (steps.length === 0) continue;

      const [latest] = await sr.entities.Checkpoint.filter({ mission_id: m.id }, "-size", 1);
      if (latest && latest.size === steps.length) continue;   // nothing new to witness

      const leaves = [];
      for (const s of steps) leaves.push(await stepLeaf(s));
      const treeRoot = await root(leaves);

      await sr.entities.Checkpoint.create({
        mission_id: m.id,
        owner_email: m.owner_email,
        workspace_member_emails: m.workspace_member_emails ?? null,
        workspace_id: m.workspace_id || null,
        acl_epoch: m.acl_epoch != null ? Number(m.acl_epoch) : null,
        size: steps.length,
        root: treeRoot,
        note: "nightly witness",
      });

      // Published outside the backend's own storage where possible. A root only
      // the backend holds is a root the backend can revise.
      const hook = Deno.env.get("WITNESS_WEBHOOK");
      if (hook) {
        await fetch(hook, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mission_id: m.id, size: steps.length, root: treeRoot, at: new Date().toISOString() }),
        }).catch(() => {});
      }

      written.push({ mission_id: m.id, size: steps.length, root: treeRoot });
    }

    return Response.json({ ok: true, checkpoints: written });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});

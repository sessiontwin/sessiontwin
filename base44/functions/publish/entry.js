/**
 * Mark one real mission as a public exhibit.
 *
 * The landing page used to replay a script. A visitor watched something that
 * had happened to somebody, once, and could verify none of it — which is the
 * same failure this product exists to name, committed by the product's own
 * front door.
 *
 * So instead the page shows a mission that actually ran, with its real steps,
 * real signatures and real Merkle root, and the ledger page audits it live.
 * Admin only: making a mission world-readable is a disclosure, and disclosure
 * is not something a mission's own runtime should be able to decide.
 */
import { createClientFromRequest } from "npm:@base44/sdk";

const PUBLISHABLE = ["Step", "Verdict", "Contract", "Checkpoint", "Approval"];

/**
 * Who a published row says it belongs to.
 *
 * Publishing made every row of the exhibit world-readable, and `owner_email`
 * rode along — so an unauthenticated `curl` of the entities API returned the
 * operator's personal address, on every step, to anyone who asked. Nothing in
 * the read rules was wrong: `data.is_public` is supposed to open these rows.
 * The defect is that the row carried an identifier it never needed to carry
 * once it was public, and row-level rules cannot withhold a single field.
 *
 * So the field is redacted at the moment of disclosure rather than defended
 * after it. Three things make this safe rather than clever:
 *
 *   it is not signed     `stepMessage` and `stepLeaf` both exclude
 *                        `owner_email` — deliberately, and it is written down
 *                        at shared/steps.js. Rewriting it cannot invalidate a
 *                        signature or move a Merkle root, so the audit a
 *                        visitor runs is bit-for-bit the audit they ran before.
 *   access is unaffected the read rule is an $or, and `data.is_public: true`
 *                        already grants everyone — including the owner — read
 *                        on exactly these rows. The admin branch covers the
 *                        operator on every entity if the row is ever demoted.
 *   it is one-way        which is the honest shape for a disclosure. You
 *                        cannot un-publish an address a stranger already read,
 *                        so the code does not pretend the original is
 *                        recoverable. The cost is real and small: the Mission
 *                        `delete` rule matches on `owner_email`, so a
 *                        published mission can no longer be deleted by its
 *                        owner — which is what tamper/entry.js already says
 *                        the exhibit should be.
 */
const EXHIBIT_OWNER = "exhibit@sessiontwin.ai";

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
    if (user.role !== "admin") {
      return Response.json({ error: "publishing a mission is an admin action" }, { status: 403 });
    }

    const { mission_id, is_public = true } = await req.json();
    if (!mission_id) return Response.json({ error: "mission_id is required" }, { status: 400 });

    const sr = base44.asServiceRole;
    const mission = await sr.entities.Mission.get(mission_id).catch(() => null);
    if (!mission) return Response.json({ error: "no such mission" }, { status: 404 });

    // Anything already published is unpublished first, so there is exactly one
    // exhibit. Two would mean the landing page silently picks one, and which
    // one it picked would be invisible.
    // Demote everything that is not this exhibit — driven by the child rows.
    //
    // Two bugs lived here. The first cleared `is_public` on the Mission only, so
    // the Step, Verdict and Contract rows of every mission ever exhibited stayed
    // world-readable forever; those entities are read-gated on `data.is_public`,
    // so an unauthenticated request could still pull the whole ledger of a
    // mission that had stopped being the exhibit months earlier.
    //
    // The obvious fix — walk the previously-public Missions and clear their
    // children — did not work either, and the reason is worth keeping: by then
    // those Missions already had `is_public: false` from the first bug, so the
    // query that was supposed to find them returned nothing and the orphaned
    // rows stayed exposed. A sweep that starts from the parent cannot see a
    // child the parent has already disowned.
    //
    // So it starts from the rows that are actually exposed.
    if (is_public) {
      for (const name of PUBLISHABLE) {
        const stale = await sr.entities[name].filter({ is_public: true }, "created_date", 5000);
        for (const r of stale) {
          if (r.mission_id !== mission_id) await sr.entities[name].update(r.id, { is_public: false });
        }
      }
      for (const m of await sr.entities.Mission.filter({ is_public: true }, "-created_date", 50)) {
        if (m.id !== mission_id) await sr.entities.Mission.update(m.id, { is_public: false });
      }
    }

    // Redaction rides with the disclosure, in the same write. Two separate
    // writes would leave a window in which the rows are public and still carry
    // the address, and a window is all a scraper needs.
    //
    // The disclosure itself is one-way — a stranger who read the address cannot
    // be made to un-read it. But the *real owner's access* is not the disclosure,
    // and permanently overwriting owner_email would orphan the owner from their
    // own mission the moment it is demoted. So the true owner is parked in
    // `original_owner_email` at publish and restored at unpublish. Reinstating an
    // access path the owner always had is not the same as retracting a leak.
    //
    // `answered_by_email` rides the same rule. An Approval now records WHICH
    // human answered, because Company Memory has to be able to say whose
    // precedent it is (§22) — and that is a second personal address on a row
    // that Approval is in PUBLISHABLE, so publishing it would disclose the
    // teammate who tapped Approve along with the owner. It is redacted and
    // parked exactly like `owner_email`, and only on rows that carry it: Step,
    // Verdict, Contract and Checkpoint have no such field and must not grow one
    // from a publish.
    const patchFor = (row) => {
      const answerer = row.original_answered_by_email ?? row.answered_by_email ?? null;
      if (is_public) {
        const original = row.original_owner_email ?? row.owner_email;
        const patch = { is_public: true, owner_email: EXHIBIT_OWNER, original_owner_email: original };
        if (answerer) {
          patch.original_answered_by_email = answerer;
          patch.answered_by_email = EXHIBIT_OWNER;
        }
        return patch;
      }
      const patch = { is_public: false, owner_email: row.original_owner_email ?? row.owner_email };
      if (row.original_answered_by_email) patch.answered_by_email = row.original_answered_by_email;
      return patch;
    };

    const counts = {};
    for (const name of PUBLISHABLE) {
      const rows = await sr.entities[name].filter({ mission_id }, "created_date", 5000);
      for (const r of rows) await sr.entities[name].update(r.id, patchFor(r));
      counts[name] = rows.length;
    }
    await sr.entities.Mission.update(mission_id, patchFor(mission));

    return Response.json({ ok: true, mission_id, is_public, published: counts });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});

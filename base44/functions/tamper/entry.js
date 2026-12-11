/**
 * The attacker. This function exists to be used against the app it is part of.
 *
 * Every write below is one a user cannot perform: `Step` declares
 * `update: false` and `delete: false`, so row-level security refuses both. This
 * function reaches for `asServiceRole`, which bypasses row-level and
 * field-level rules entirely — the most privileged write the platform offers.
 *
 * That is the honest threat model. "Nobody can edit the table" is a claim about
 * permissions, and permissions have an override. The ledger's guarantee has to
 * survive the override or it is not a guarantee, so the demo hands the attacker
 * the override and shows the record refusing anyway:
 *
 *   edit   → row rewritten in place, signature carried forward. The key catches
 *            it: the backend never held the private half and cannot re-sign.
 *   delete → row removed. The sequence catches it; the tree alone cannot,
 *            because a shorter tree is still a valid tree.
 *   forge  → row rewritten AND re-signed under a key the attacker registers, so
 *            every signature verifies. Only a checkpoint someone already wrote
 *            down catches this one.
 *
 * `wipe` is not an attack, it is the demo's reset.
 */
import { createClientFromRequest } from "npm:@base44/sdk";

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

    // Admin only. This used to accept any signed-in visitor, which meant a
    // stranger could corrupt or wipe any mission in the app — including the one
    // on the front page. That is not a hypothetical: an automated audit of this
    // project called this endpoint 136 times and destroyed the live exhibit,
    // because nothing here said no.
    //
    // The demo's value was never that anyone can attack the ledger. It is that
    // the attack is *caught*. The ledger page makes that point client-side on
    // generated data, with no backend at all.
    if (user.role !== "admin") {
      return Response.json({ error: "tampering is an admin action" }, { status: 403 });
    }

    const { mode, mission_id, seq, field = "title", value = "quietly-changed", signer, signature } = await req.json();

    // The published exhibit is off limits to every mode, including admin's.
    // A destroyed exhibit is a blank front page, and the person most likely to
    // destroy it is whoever is demonstrating that it can be destroyed.
    const [exhibit] = await base44.asServiceRole.entities.Mission.filter({ is_public: true }, "-created_date", 1);
    if (exhibit && mission_id === exhibit.id) {
      return Response.json(
        { error: "this mission is the published exhibit — tamper with a different one", mission_id },
        { status: 409 },
      );
    }

    // `wipe` used to accept no target and delete everything it could reach.
    if (mode === "wipe" && !mission_id) {
      return Response.json({ error: "wipe must name the mission it is wiping" }, { status: 400 });
    }

    // `field` used to default to "action", which is not on the Step schema and
    // is not covered by the signature — so the demo's headline attack edited
    // nothing the verifier looks at and produced a clean audit. Only fields the
    // signature actually covers are worth attacking.
    const SIGNED_FIELDS = ["title", "detail", "kind", "state", "payload"];
    if (mode !== "wipe" && !SIGNED_FIELDS.includes(field)) {
      return Response.json({ error: `${field} is not covered by the signature — attacking it proves nothing. Try one of ${SIGNED_FIELDS.join(", ")}.` }, { status: 400 });
    }
    if (mode !== "wipe" && (mission_id === undefined || seq === undefined)) {
      // Without both, `filter({seq: undefined})` drops the term and quietly
      // targets the first step of an arbitrary mission.
      return Response.json({ error: "mission_id and seq are both required" }, { status: 400 });
    }

    if (mode === "wipe") {
      const events = await base44.asServiceRole.entities.Step.filter({ mission_id }, "seq", 5000);
      const checkpoints = await base44.asServiceRole.entities.Checkpoint.filter({ mission_id }, "-size", 500);
      for (const e of events) await base44.asServiceRole.entities.Step.delete(e.id);
      for (const c of checkpoints) await base44.asServiceRole.entities.Checkpoint.delete(c.id);
      return Response.json({ ok: true, mode, removed: events.length + checkpoints.length });
    }

    const [target] = await base44.asServiceRole.entities.Step.filter({ mission_id, seq }, "seq", 1);
    if (!target) return Response.json({ error: `no event at seq ${seq}` }, { status: 404 });

    if (mode === "delete") {
      await base44.asServiceRole.entities.Step.delete(target.id);
      return Response.json({ ok: true, mode, seq, was: target[field] });
    }

    if (mode === "edit") {
      // The signature field is left exactly as it was. That is not an oversight
      // in the attack — it is the attack's ceiling.
      await base44.asServiceRole.entities.Step.update(target.id, { [field]: value });
      return Response.json({ ok: true, mode, seq, field, was: target[field], now: value });
    }

    if (mode === "forge") {
      // A thorough attacker re-signs. Given a key it controls and can register,
      // every per-event signature check will pass after this.
      if (!signer || !signature) {
        return Response.json({ error: "forge needs a signer fingerprint and a fresh signature" }, { status: 400 });
      }
      await base44.asServiceRole.entities.Step.update(target.id, { [field]: value, signer, signature });
      return Response.json({ ok: true, mode, seq, field, was: target[field], now: value, resigned_by: signer });
    }

    return Response.json({ error: `unknown mode ${mode}` }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});

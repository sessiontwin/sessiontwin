/**
 * You tap Approve. Two things happen, and the second one is the product.
 *
 * The mission unblocks — and the answer becomes precedent. Next time a question
 * of the same shape comes up, the Twin can answer it for you, and cite the
 * decisions it learned from. The number this product is judged on is not how
 * well it asks; it is how quickly it stops needing to.
 *
 * Approvals cannot be edited directly — `Approval` declares `update: false` —
 * so every answer runs through here, and every answer lands in the ledger.
 * There is no path where a decision gets made and no record of it exists.
 */
import { createClientFromRequest } from "npm:@base44/sdk";
import { appendStep } from "./shared/steps.js";
import { runtimeIdentity } from "./shared/identity.js";
import { precedent, patternOf, patternLabel, loadWorkspaceApprovalHistory } from "./shared/twin.js";
import { canMutateMission, can, sessionPrincipal } from "./shared/access.js";
import {
  resumeFounderChainAfterPayment,
  refuseFounderChainAfterPaymentDeny,
} from "./shared/founder-orchestrator.js";

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });

    const { approval_id, answer } = await req.json();
    if (!approval_id || !answer) return Response.json({ error: "approval_id and answer are both required" }, { status: 400 });

    const sr = base44.asServiceRole;
    const approval = await sr.entities.Approval.get(approval_id).catch(() => null);
    if (!approval) return Response.json({ error: "no such approval" }, { status: 404 });

    // Being signed in is not the same as being on this mission's workspace.
    // Everything below runs as the service role, which bypasses row-level rules
    // entirely — so the ownership check has to happen here or not at all, and
    // without it any signed-in user could answer anyone else's approval. A
    // teammate in the same workspace is allowed to answer: the whole point of a
    // shared workspace is that a decision does not have to wait for one person.
    const mission = await sr.entities.Mission.get(approval.mission_id).catch(() => null);
    const workspace = mission?.workspace_id
      ? await sr.entities.Workspace.get(mission.workspace_id).catch(() => null)
      : null;
    // Fail closed: if the mission is workspace-scoped but Workspace cannot be loaded,
    // do not fall back to stale denormalized ACLs alone.
    if (mission?.workspace_id && !workspace && user.role !== "admin") {
      return Response.json({ error: "this approval was not asked of you" }, { status: 403 });
    }
    // Live workspace membership + mission ACL (stale denormalized alone is not enough),
    // AND the caller's tenant role must carry mission:answer (IAM §3). The role
    // check only ever narrows: an auditor on the ACL still cannot answer.
    const allowed = user.role === "admin" || (
      canMutateMission(mission, user.email, workspace)
      && (!workspace || can(sessionPrincipal(user, workspace), "mission:answer", {
        workspace,
        resource: mission,
      }))
    );
    if (!mission || !allowed) {
      return Response.json({ error: "this approval was not asked of you" }, { status: 403 });
    }
    if (approval.answered) return Response.json({ error: "already answered", answer: approval.answer }, { status: 409 });

    // A real choice was offered — honour it. An answer outside the options is
    // either a typo or a client bug, and recording it would teach the Twin a
    // decision nobody actually offered.
    if (Array.isArray(approval.options) && approval.options.length && !approval.options.includes(String(answer))) {
      return Response.json({ error: `answer must be one of: ${approval.options.join(", ")}`, options: approval.options }, { status: 400 });
    }

    const identity = await runtimeIdentity();

    // CAS-style: refuse if another answer landed between read and write.
    const latest = await sr.entities.Approval.get(approval_id).catch(() => null);
    if (!latest || latest.answered) {
      return Response.json({ error: "already answered", answer: latest?.answer }, { status: 409 });
    }

    // `answered_by_email` is written here and nowhere else. The row already
    // said a human decided; it never said which human, and this answer becomes
    // a precedent the company acts on later (§22 — memory must retain
    // provenance). In a shared workspace the answerer is often not the
    // mission's `owner_email`, so without this field the Memory screen either
    // says UNKNOWN or names the wrong person. It says the caller the
    // authorisation above just checked — no other value is defensible.
    await sr.entities.Approval.update(approval_id, {
      answered: true,
      answer: String(answer).slice(0, 200),
      answered_by: "human",
      answered_by_email: user.email,
      answered_at: new Date().toISOString(),
    });
    const after = await sr.entities.Approval.get(approval_id).catch(() => null);
    if (after && after.answered_by === "human" && after.answer !== String(answer).slice(0, 200)) {
      // Lost a concurrent write — do not resume chain on a conflicting decision.
      return Response.json({ error: "already answered", answer: after.answer }, { status: 409 });
    }

    await appendStep(sr, {
      mission_id: approval.mission_id,
      owner_email: mission.owner_email,
      kind: "approval",
      title: `You answered: ${answer}`,
      detail: approval.question,
      payload: { approval_id, answer, by: "human" },
    }, identity);

    if (approval.kind === "payment" && String(answer) === "approve") {
      await resumeFounderChainAfterPayment(sr, approval.mission_id, identity, appendStep);
    } else if (approval.kind === "payment" && String(answer) === "deny") {
      await refuseFounderChainAfterPaymentDeny(sr, approval.mission_id, identity, appendStep);
    } else if (approval.kind === "judgment") {
      // A Super Agent's escalation is a question about an OBJECTIVE, and the
      // mission it names is the evidence, not the subject. Reopening that
      // mission here would be this function overruling the manager that owns it
      // — and it would be a fiction besides: the escalations that reach a
      // founder are exactly the ones about a mission that already failed, or
      // already closed, or whose worker vanished. None of those is `running`.
      //
      // So the answer is recorded and nothing else moves. `super-agent-tick`
      // reads it on the next tick and carries it out, which keeps the manager
      // the single writer of its own plan.
    } else {
      // Operational approvals: back into the queue and release the claim.
      await sr.entities.Mission.update(approval.mission_id, {
        status: "running",
        leased_at: null,
        lease_holder: null,
      });
    }

    // What the Twin now knows, computed rather than incremented — so it cannot
    // drift from the answers it claims to be built on.
    const history = await loadWorkspaceApprovalHistory(sr, mission);
    const learned = precedent(approval.question, history);

    return Response.json({
      ok: true,
      mission_id: approval.mission_id,
      twin: {
        // `pattern` is the matching key, for anything that matches. `label` is
        // the same generalisation written for the person reading the Runtime
        // screen, which rendered the key — tokens, lowercased acronyms and all.
        pattern: patternOf(approval.question),
        label: patternLabel(approval.question),
        will_answer_next_time: learned.confident,
        would_answer: learned.answer,
        agreed: learned.agreed,
        opposed: learned.opposed,
        reason: learned.reason,
      },
    });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});

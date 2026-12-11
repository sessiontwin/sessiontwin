/**
 * answer — founder approve/deny CAS on approvals.
 * Compatible with src/lib/os-api.js approveDecision → invoke("answer", …).
 *
 * WHO MAY ANSWER (2026-09-17, docs/open/DECISIONS-2026-09-06.md #8).
 *
 * Raising a Needs You item was always owner-only (`create_approval` gates on
 * requireOwnerMutation). ANSWERING one was member-wide: `grep -n requireOwner
 * answer/index.ts` returned nothing, `allowed` was owner ∪ member_emails ∪
 * cli_token ∪ service_token, and the row was written `answered_by: "human"`
 * with the member's email — which `twin-edge.ts:precedent` then folded into
 * the pattern the Twin offers to auto-answer from. A teammate's judgement
 * accumulating into the founder's model, three answers at a time.
 *
 *   · user_jwt       the OWNER only. A member still READS Needs You (`os`)
 *                    and is refused here with the plane's `owner_only` shape.
 *   · service_token  only with `mission:answer` — a scope the owner minted
 *                    onto that token on purpose (requireScope, fail-closed).
 *   · cli_token      refused by principal. morning reads answers through
 *                    `list_approvals` and never gives one (decision-bridge.js
 *                    mirrors LOCAL decisions up as questions; the answer
 *                    travels the other way). The scope check above cannot do
 *                    this — `mission:answer` stays on the CLI's fixed set for
 *                    verify and report `learnings` — so the mode is named.
 *
 * Nothing on this plane auto-answers: twin-edge.ts writes no answer
 * ("This module does not write an auto-answer"), and the only other reader of
 * `answered_by` (department-subscriptions.ts:304) admits a follow-up solely
 * on `answered_by === "human"`, which only a browser owner can now write.
 * There was no Twin path to preserve; there is one fewer path to their model.
 *
 * THE PAYMENT CARD, and the flood it started. When a free workspace exhausts
 * its runs, `advance` writes a `kind: "payment"` approval with pattern
 * BILLING_EXHAUSTED_PATTERN asking "Raise the limit …?". This handler acted
 * only on `kind === "operational" && mission_id`, so Approve flipped
 * `answered = true` and changed nothing — and `advance`'s dedupe read
 * (`.eq("answered", false)`) then wrote a fresh identical card on the next
 * tick. The only button on the money refusal could not succeed, and pressing
 * it started a duplicate every five minutes.
 *
 * What this door can honestly do about it: NOTHING that raises a limit. The
 * cap is lifted by paying for the company plan (`_shared/plan-limits.ts`
 * UNLIMITED_RUN_PLANS; billing `create_checkout`), which is an owner action
 * on another handler with a Stripe session behind it — not something an
 * approval row may trigger. So the answer is RECORDED (it is the founder's
 * acknowledgement, and `advance` no longer asks again this period — see its
 * dedupe read), the response says in the same breath that no limit moved
 * (`limit_raised: false`), and it names the one door that does: Settings →
 * Plan, billing `create_checkout`. Actionable, and not fiction (§38).
 */
import { resolveAuth, json, corsPreflight } from "../_shared/auth.ts";
import { requireScope, isWorkspaceOwner, isWorkerCredential } from "../_shared/iam.ts";
import { BILLING_EXHAUSTED_PATTERN, validateApprovalAnswer } from "../_shared/judgment.ts";
import { twinAfterAnswer } from "../_shared/twin-edge.ts";
import { ADVANCE_BLOCKED_PATTERN_PREFIX, STOP_THIS_OUTCOME } from "../_shared/advance-blocked-judgment.ts";
import { logged } from "../_shared/log.ts";
import { readJsonBody } from "../_shared/request-body.ts";
/* A server failure names no table: the client gets a code and a sentence,
 * the function log gets the database's own words. See `_shared/client-error.ts`. */
import { internalError, logInternalError } from "../_shared/client-error.ts";
import { sliceChars } from "../_shared/char-length.ts";

/* The sentences a partial failure after the answer was recorded carries —
 * written here, never the database's. The detail goes to the function log. */
const LEASE_RELEASE_FAILED = "the mission's lease could not be released; the detail was written to the function log";
const PLAN_OBJECTIVE_UNREADABLE = "the objective could not be read; the detail was written to the function log";
const PLAN_DECISION_FAILED = "the plan decision could not be written; the detail was written to the function log";
/* How many of their answered approvals the Twin report folds — newest first. */
const TWIN_HISTORY_CAP = 80;
const OBJECTIVE_STOP_FAILED = "the outcome could not be stopped; the detail was written to the function log";
const ANSWER_UNREADABLE = "the winning answer could not be read; the detail was written to the function log";
const TWIN_HISTORY_UNREADABLE = "their answer history could not be read, so the Twin's report is withheld; the detail was written to the function log";
const LEASE_NOT_RUNNING = "the mission is no longer running (it was stopped or has finished), so it was left as it is";
/* The only mission statuses an approve may hand back to a machine. A stopped
 * or finished mission is never moved by an answer (audit F11). */
const RELEASABLE_MISSION_STATUSES = ["running", "awaiting_approval"];
/* `workspace/index.ts` OPEN_OBJECTIVE_STATUSES — the statuses `cancel_objective`
 * guards its update with, and the same four the plan adoption below reads. */
const STOPPABLE_OBJECTIVE_STATUSES = ["open", "planning", "executing", "blocked"];

Deno.serve(logged("answer", async (req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const read = await readJsonBody(req);
  if (!read.ok) return read.response;
  const body = read.body;

  const auth = await resolveAuth(req);
  /* Signed in, but their company could not be looked up (C4): a degraded
   * plane, not "who are you". Its own status and reason, so the SPA shows the
   * outage instead of an empty company or a sign-in wall. */
  if (auth.mode === "none" && auth.status) return json({ error: auth.error, reason: auth.reason }, auth.status);
  if (auth.mode === "none") return json({ error: auth.error || "Unauthorized" }, 401);
  const { sr, workspace, email } = auth;

  const scope = requireScope(auth, "mission:answer");
  if (!scope.ok) return json({ error: scope.error, reason: scope.reason }, scope.status);

  /* By principal, before the body is read: the scope above is on the CLI
   * token's fixed set for verify and learnings, so it cannot refuse it here. */
  if (auth.mode === "cli_token") {
    return json({
      error: "the workspace CLI token cannot answer an approval — a worker reads answers (list_approvals) and never gives one",
      reason: "cli_token_cannot_answer",
      do: "Answer from Company OS as the owner, or mint a service token carrying mission:answer if a machine must answer",
    }, 403);
  }
  /* The hosted worker's token is the same worker on another host
   * (`service_tokens.purpose = 'hosted_worker'`, _shared/hosted-worker-token.ts).
   * It is a service_token BY MODE and carries the Mac's scopes, so the line
   * above let it through: measured 2026-10-12, it approved a high-risk
   * operational card and released the mission's lease. A worker on a
   * server answering its own gated work is the one thing this door exists to
   * stop, so it is refused by principal like the Mac (iam.ts,
   * isWorkerCredential). A purpose-less `stsa_` token the owner minted with
   * `mission:answer` is not a worker credential and is unaffected. */
  if (isWorkerCredential(auth)) {
    return json({
      error: "a hosted worker's token cannot answer an approval — a worker reads answers (list_approvals) and never gives one",
      reason: "hosted_worker_cannot_answer",
      do: "Answer from Company OS as the owner",
    }, 403);
  }

  try {
    const workspaceId = String(workspace?.id || "");
    if (!workspaceId) return json({ error: "workspace required" }, 400);

    /* The LIVE row, before the approval is even looked up — the same rule
     * iam.ts states for its own gate ("pass the live workspace row, not a
     * stale auth snapshot"), and the same order every owner-only door in
     * workspace/index.ts keeps: the principal is decided before the body is
     * validated, so a member is told 403 and never 404/400. */
    const { data: ws, error: wsErr } = await sr.from("workspaces").select("*").eq("id", workspaceId).maybeSingle();
    if (wsErr) return json(internalError("answer.workspace_read", wsErr, "workspace could not be read"), 500);
    if (!ws) return json({ error: "workspace not found" }, 404);

    if (auth.mode === "user_jwt" && !isWorkspaceOwner(ws, email)) {
      return json({
        error: "owner only — members cannot answer an approval",
        reason: "owner_only",
        do: "Needs You is the founder's to decide; a member reads it in Company OS and does not answer it",
      }, 403);
    }

    const approvalId = String(body.approval_id || "").trim();
    const answerRaw = sliceChars(String(body.answer || "").trim(), 200);
    if (!approvalId || !answerRaw) {
      return json({ error: "approval_id and answer are both required" }, 400);
    }

    const { data: approval, error: loadErr } = await sr
      .from("approvals")
      .select("*")
      .eq("id", approvalId)
      .eq("workspace_id", workspaceId)
      .maybeSingle();
    if (loadErr) return json(internalError("answer.approval_read", loadErr, "approval could not be read"), 500);
    if (!approval) return json({ error: "no such approval" }, 404);

    /* A plan proposal is theirs alone to decide (founder's ruling 2026-09-23).
     * Refused BEFORE the approval is written: an answer from a machine used to
     * flip the approval answered while the plan stayed undecided, and advance
     * then held the objective for ever behind a card Needs You no longer
     * showed (review 2026-09-24, reproduced on the local plane). */
    if (String(approval.pattern || "") === "plan_proposal" && auth.mode !== "user_jwt") {
      return json({
        error: "a proposed plan is answered by the founder, not by a machine",
        reason: "plan_needs_founder",
        do: "Approve or deny the plan in Needs You",
      }, 403);
    }

    const check = validateApprovalAnswer(approval, answerRaw);
    if (!check.ok) {
      return json(
        { error: check.error, ...(check.answer !== undefined ? { answer: check.answer } : {}), ...(check.options ? { options: check.options } : {}) },
        check.status,
      );
    }

    const now = new Date().toISOString();
    /* WHO ANSWERED IS DERIVED FROM THE PRINCIPAL, NEVER ASSUMED (§38).
     *
     * `answered_by: "human"` used to be a literal, and `answered_by_email` the
     * `email` field — which `resolveAuth` sets to `ws.owner_email` for BOTH
     * machine modes (auth.ts:70 for cli_token, :90 for service_token). So any
     * worker token in the field that answered an approval wrote the FOUNDER
     * into the one column that separates their judgement from the machine's, and
     * two readers consume that word as ground truth: `twin-edge.ts:precedent`
     * folds `answered_by === "human"` rows into the pattern it offers to
     * auto-answer from next time (and this handler feeds it the row it just
     * wrote, below), and `os-brief-edge.ts` renders `answered_by_email` as
     * `decided_by` with the field name attached. The user would have been shown them
     * own address as the decider of something the user never saw.
     *
     * `approvals_answered_by_check` (20260813020000) is a closed vocabulary —
     * null, 'human', 'twin' or 'policy' — and none of those words means "a
     * machine credential". `null` is this column's UNKNOWN, and it is the only
     * value here that asserts nothing false: not a human, and not a claim about
     * which non-human it was. Both readers already treat a non-"human" row as
     * not-their-judgement, so a machine answer stops teaching the Twin and stops
     * appearing as their decision. Naming the machine properly needs a fourth
     * CHECK value by migration; whether a machine may answer AT ALL is a
     * separate question this file does not settle (see `list_approvals` in
     * workspace/index.ts, which says a worker reads answers, never gives them).
     */
    const byHuman = auth.mode === "user_jwt";
    // CAS: only flip unanswered → answered.
    const { data: updated, error: updErr } = await sr
      .from("approvals")
      .update({
        answered: true,
        answer: answerRaw,
        answered_by: byHuman ? "human" : null,
        answered_by_email: byHuman ? email : null,
        answered_at: now,
        updated_at: now,
      })
      .eq("id", approvalId)
      .eq("workspace_id", workspaceId)
      .eq("answered", false)
      .select("*")
      .maybeSingle();

    if (updErr) return json(internalError("answer.approval_write", updErr, "the answer could not be recorded"), 500);
    if (!updated) {
      /* The 409 stands either way — the conditional update proved someone
       * answered first. What the re-read adds is WHICH answer; unreadable, it
       * is null with the reason, never an absent key that reads as "none". */
      const { data: latest, error: latestErr } = await sr.from("approvals").select("*")
        .eq("id", approvalId).eq("workspace_id", workspaceId).maybeSingle();
      if (latestErr) {
        logInternalError("answer.answer_reread", latestErr);
        return json({ error: "already answered", answer: null, answer_read_error: ANSWER_UNREADABLE }, 409);
      }
      return json({ error: "already answered", answer: latest?.answer }, 409);
    }

    /* Operational: release lease so machine can continue (MVP — no
     * payment/judgment resume).
     *
     * THE ERROR IS READ. Postgrest resolves its failures rather than throwing
     * (`shouldThrowOnError = false` in the pinned @supabase/postgrest-js
     * 1.19.2), so discarding it here meant a release that did not happen still
     * answered `ok: true`: the founder is told their decision went through, the
     * mission stays leased, and the worker waits for a lease that was never
     * given back. `null` below is NOT ATTEMPTED — this approval was not an
     * operational one, carried no mission, or was not approved — and is not
     * the same fact as a release that failed.
     *
     * ONLY AN APPROVE RELEASES, AND ONLY A MISSION STILL RUNNING (audit F11).
     * This used to release on ANY answer and write `status: "running"` with
     * no guard: a deny dropped the live worker's lease, and answering the
     * still-open approval of a mission the user had STOPPED set it back to
     * running and unleased, so the next claim ran work the user had stopped and
     * denied. A conditional update that matches no row is reported as not
     * released, with the reason. */
    let leaseReleased: boolean | null = null;
    let leaseReleaseError: string | null = null;
    if (updated.kind === "operational" && updated.mission_id && updated.answer === "approve") {
      const { data: released, error: relErr } = await sr.from("missions").update({
        status: "running",
        leased_at: null,
        lease_holder: null,
        updated_at: now,
      }).eq("id", updated.mission_id).eq("workspace_id", workspaceId)
        .in("status", RELEASABLE_MISSION_STATUSES)
        .select("id");
      leaseReleased = !relErr && (released || []).length > 0;
      if (relErr) {
        logInternalError("answer.lease_release", relErr);
        leaseReleaseError = LEASE_RELEASE_FAILED;
      } else if (!leaseReleased) {
        leaseReleaseError = LEASE_NOT_RUNNING;
      }
    }

    /* An unreadable history is not "no precedent": folded as `[]` it told them
     * `agreed: 0` and "still learning" about a pattern the user may have answered
     * the same way ten times. The answer above is already recorded; only the
     * Twin's report is withheld, and the response says why. */
    /* NEWEST FIRST, CAP + 1, AND THE ROW JUST WRITTEN (audit F245). An
     * unordered `.limit(80)` folded an arbitrary slice once the user had more than
     * 80 answers — three old approves, and neither their newer deny nor this
     * answer — and told them "never otherwise". Now the newest answers are
     * read, this one is always among them, and a cut read is said to be cut.
     * `nullsFirst: false` is not decoration: a bare descending order is
     * PostgreSQL's NULLS FIRST, which reads every answer with no
     * `answered_at` as their newest and cannot use
     * `approvals_workspace_answered_idx (workspace_id, answered_at desc nulls
     * last)` for the sort (migration 20260918091000). */
    const { data: history, error: historyErr } = await sr
      .from("approvals")
      .select("id, question, answer, answered, answered_by, kind, risk")
      .eq("workspace_id", workspaceId)
      .eq("answered", true)
      .order("answered_at", { ascending: false, nullsFirst: false })
      .limit(TWIN_HISTORY_CAP + 1);
    const historyCut = (history || []).length > TWIN_HISTORY_CAP;
    const recent = (history || []).slice(0, TWIN_HISTORY_CAP)
      .filter((row: Record<string, unknown>) => String(row.id) !== String(updated.id))
      .reverse();
    const twin = historyErr ? null : twinAfterAnswer(updated, [...recent, updated], { historyCut });
    if (historyErr) logInternalError("answer.twin_history_read", historyErr);
    const twinReadError = historyErr ? TWIN_HISTORY_UNREADABLE : null;

    /* THE RUNS-EXHAUSTED PAYMENT CARD — see the header. Recorded above like
     * any answer; here the response says what that did NOT do and where the
     * thing the user asked for actually lives. `limit_raised` is measured off this
     * handler's own writes (it made none to the plan), never assumed. */
    /* A PLAN THE MAC PROPOSED BECOMES THE PLAN ONLY HERE, AND ONLY BY THEM.
     *
     * workspace/index.ts `propose_plan` stores the worker's steps as
     * `objectives.proposed_plan` and raises this approval; nothing else ever
     * copies them into `plan`. Approved by a human: `plan` = the proposal, and
     * advance runs its steps in order. Denied: recorded, `plan` stays empty,
     * and the objective advances as one mission as before. A non-human answer
     * decides nothing about their plan. `null` is NOT ATTEMPTED. */
    let planAdopted: boolean | null = null;
    let planAdoptError: string | null = null;
    if (String(updated.pattern || "") === "plan_proposal" && updated.objective_id
        && updated.answered_by === "human") {
      const approved = updated.answer === "approve";
      const { data: objRows, error: objErr } = await sr.from("objectives")
        .select("id, proposed_plan")
        .eq("id", updated.objective_id).eq("workspace_id", workspaceId)
        .in("status", ["open", "planning", "executing", "blocked"])
        .is("plan", null).is("plan_decision", null)
        .limit(1);
      const target = (objRows || [])[0] || null;
      if (objErr) {
        planAdopted = false;
        logInternalError("answer.plan_objective_read", objErr);
        planAdoptError = PLAN_OBJECTIVE_UNREADABLE;
      } else if (!target || !Array.isArray(target.proposed_plan)) {
        planAdopted = false;
        planAdoptError = "the objective has no pending proposal (it was decided, has a plan, or is no longer open)";
      } else {
        const { data: done, error: decErr } = await sr.from("objectives")
          .update({
            ...(approved ? { plan: target.proposed_plan } : {}),
            plan_decision: approved ? "approved" : "declined",
            plan_decided_at: now,
            updated_at: now,
          })
          .eq("id", target.id).eq("workspace_id", workspaceId)
          .is("plan", null).is("plan_decision", null)
          .select("id");
        planAdopted = !decErr && (done || []).length === 1 ? approved : false;
        if (decErr) {
          logInternalError("answer.plan_decision_write", decErr);
          planAdoptError = PLAN_DECISION_FAILED;
        }
      }
    }

    /* "STOP THIS OUTCOME" ON A CARD `advance` RAISED FOR A BLOCKED OBJECTIVE.
     *
     * Every such card offers it, and nothing read it: the answer was recorded,
     * the objective stayed open, and the next tick asked the same question
     * again. Their stop is carried out here with the same guarded update
     * `cancel_objective` runs — a tick that closed the objective first wins,
     * and this reports `false` rather than overwriting a real outcome. Only
     * their answer stops anything. `null` is NOT ATTEMPTED: not this card, not
     * this option, or not them. */
    let objectiveStopped: boolean | null = null;
    let objectiveStopError: string | null = null;
    if (String(updated.pattern || "").startsWith(ADVANCE_BLOCKED_PATTERN_PREFIX)
        && updated.objective_id && updated.answer === STOP_THIS_OUTCOME
        && updated.answered_by === "human") {
      const { data: stopped, error: stopErr } = await sr.from("objectives")
        .update({ status: "cancelled", outcome_summary: `Cancelled by ${email}.`, updated_at: now })
        .eq("id", updated.objective_id).eq("workspace_id", workspaceId)
        .in("status", STOPPABLE_OBJECTIVE_STATUSES)
        .select("id");
      objectiveStopped = !stopErr && (stopped || []).length === 1;
      if (stopErr) {
        logInternalError("answer.objective_stop", stopErr);
        objectiveStopError = OBJECTIVE_STOP_FAILED;
      }
    }

    const billingCard = String(updated.kind || "") === "payment"
      && String(updated.pattern || "") === BILLING_EXHAUSTED_PATTERN;
    const billing = !billingCard ? null : {
      limit_raised: false,
      plan: String(ws.plan || ""),
      next: updated.answer === "approve"
        ? {
          function: "billing",
          action: "create_checkout",
          /* `function`/`action` route a client; `do` is read by the founder
           * (os-ui.js answerDidNotDo puts it in the toast), so it names the
           * page the user can open, never the function behind it. */
          do: "Nothing here raises a run limit. Subscribe from Settings → Plan; "
            + "the company starts new work again on its next tick once the plan changes.",
        }
        : {
          do: "Left stopped. The company starts no new work until the plan changes or the period resets, "
            + "and it will not ask this again this period.",
        },
    };

    return json({
      ok: true,
      platform: "supabase",
      approval_id: updated.id,
      mission_id: updated.mission_id || null,
      answer: updated.answer,
      ...(billing ? { billing } : {}),
      /* Read back from the row, not from `byHuman` — the caller is told what
       * the ledger actually holds. `null` is UNKNOWN: answered, but not by a
       * principal this column has a word for. */
      answered_by: updated.answered_by ?? null,
      answered_by_email: updated.answered_by_email ?? null,
      /* What the answer actually set in motion. `null` is NOT ATTEMPTED. */
      lease_released: leaseReleased,
      plan_adopted: planAdopted,
      objective_stopped: objectiveStopped,
      ...(planAdoptError ? { plan_adopt_error: planAdoptError } : {}),
      ...(objectiveStopError ? { objective_stop_error: objectiveStopError } : {}),
      ...(leaseReleaseError ? { lease_release_error: leaseReleaseError } : {}),
      twin: twin
        ? {
          will_answer_next_time: twin.will_answer_next_time,
          reason: twin.reason,
          pattern: twin.pattern,
          confident: twin.confident,
          agreed: twin.agreed,
          opposed: twin.opposed,
          examples: twin.examples,
        }
        : null,
      ...(twinReadError ? { twin_read_error: twinReadError } : {}),
    });
  } catch (e) {
    return json(internalError("answer", e), 500);
  }
}));

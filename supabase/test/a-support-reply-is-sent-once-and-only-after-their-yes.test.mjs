/**
 * A SUPPORT REPLY IS SENT ONCE, AND ONLY AFTER THEM YES.
 *
 * Stage 1 of docs/loop/COMPANY-OS-PLAN.md, the server half: a customer
 * writes, a case opens, the support employee drafts a reply, a check that is
 * not the drafter reads it, the founder approves it in Needs You, the reply
 * leaves through the connector once, and the case closes with a verdict the
 * rows decide. Another company reaches none of it.
 *
 * Every assertion below is on the STATUS AND BODY the deployed `workspace` and
 * `answer` handlers returned (or, in the staged parts, the module's own
 * functions), the rows they left on the supabase-fake, and the fake
 * connector's outbox (`fake.sent`), driven through
 * `test/harness/supabase-plane/support-cases-probe.mjs`. The one source read is
 * the last describe, which lists the module's refusal reasons so that each is
 * named here and each must have been produced by the walk.
 *
 * THE PANEL'S WORDS. Every scenario passes case_list's `latest_draft` through
 * `replyStageFor` from src/lib/support-cases-api.js — the function the shipped
 * Cases door renders with — and asserts the stage it would show. A draft
 * status or approval state the panel cannot read honestly fails here.
 *
 * THE CONTRACT (the #141 ruling, 2026-10-11): a case verdict is PASS, FAIL or
 * UNVERIFIED and nothing else; them no moves a draft to `denied`; a machine's
 * answer or a question that is gone leaves the draft `awaiting_approval`,
 * reported `unknown`, refused at send; a close waits only for an unanswered
 * question or a send in flight; `{ ok: false }` from the connector is
 * `send_failed` and may be retried; a throw is `send_outcome_unknown` and is
 * never retried.
 *
 * RED BEFORE GREEN. On sessiontwin main (2bbdc08) the five actions answer
 * `unknown action: case_intake` (400) and the module does not exist, so the
 * first assertion that reads an intake count fails, and the module-import
 * assertion fails.
 *
 * DENO ABSENT. The first test fails with NOT_MEASURED rather than skipping,
 * the convention of the probe-driven files beside it: a suite that skipped
 * here would read green on a machine where no handler ran.
 *
 * WHAT A PASS HERE DOES NOT SAY. The connector is a recorder; no inbox exists
 * on the other end, so delivery is NOT_MEASURED (and the case verdict says
 * so). The check a draft passes is the probe's STAND-IN, installed through
 * `installReplyCheck`; the real honesty check is its own lane, so what it
 * catches is NOT_MEASURED here. RLS, real concurrency and the support migration's partial unique
 * indexes are not simulated by the fake; the two sends "at once" interleave
 * on one event loop, and the close/send crossings are STAGED. The probe and
 * these assertions were written by the same lane that wrote the handlers:
 * PASS (participant-executed).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(ROOT, "test", "harness", "supabase-plane", "support-cases-probe.mjs");
const EDGE = join(ROOT, "supabase", "functions", "_shared", "support-cases-edge.ts");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 300_000,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (err?.code === "ENOENT") denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never a pass
}

describe("the probe ran", () => {
  it("deno is installed and the probe printed a result — otherwise NOT_MEASURED", () => {
    assert.ok(denoAvailable, "NOT_MEASURED: deno is not installed, so no handler was called and this file proved nothing");
    assert.ok(r && r.loop, "NOT_MEASURED: the probe printed no result");
  });

  it("the support module loaded", () => {
    assert.equal(r.moduleImported, true, `support-cases-edge.ts did not load: ${JSON.stringify(r.faults)}`);
  });
});

describe("a customer writes, and one case opens", () => {
  it("a connector pull opens exactly one case, with its inbound message", () => {
    assert.equal(r.loop.intake.first.status, 200, JSON.stringify(r.loop.intake.first));
    assert.equal(r.loop.intake.first.opened, 1);
    assert.equal(r.loop.intake.inboundMessages, 1);
  });

  it("a re-pull of the same inbox opens nothing new", () => {
    assert.equal(r.loop.intake.again.status, 200, JSON.stringify(r.loop.intake.again));
    assert.equal(r.loop.intake.again.opened, 0);
    assert.equal(r.loop.intake.again.alreadyOpen, 1);
    assert.equal(r.loop.intake.casesInA, 1, "a re-pull wrote a second case row");
  });

  it("the panel shows the new case open, with no reply yet", () => {
    assert.deepEqual(r.loop.panelBeforeDraft, {
      status: 200, caseStatus: "open", verdict: null, draftStatus: null, approvalState: null, stage: "none",
    });
  });
});

describe("the support employee drafts, and the check is not the drafter", () => {
  it("the template draft PASSes and exactly one question reaches Needs You", () => {
    assert.equal(r.loop.draft.status, 200, JSON.stringify(r.loop.draft));
    assert.equal(r.loop.draft.checkVerdict, "PASS");
    assert.equal(r.loop.draft.draftSource, "template");
    assert.equal(r.loop.draft.draftedBy, r.loop.agentId, "the draft does not name the support employee who drafted it");
    assert.equal(r.loop.draft.draftStatus, "awaiting_approval");
    assert.equal(r.loop.draft.approvalsAfter, 1);
    assert.ok(r.loop.draft.draftApprovalId, "the draft carries no approval_id");
  });

  it("the question is theirs to decide, unique to this draft, and carries the exact body", () => {
    const card = r.loop.draft.card;
    assert.ok(card, "no approvals row");
    assert.equal(card.kind, "judgment");
    assert.equal(card.risk, "high");
    assert.deepEqual(card.options, ["approve", "deny"]);
    assert.equal(card.raised_by, "support:case_draft");
    assert.match(card.pattern, /^case_reply:[0-9a-f-]{36}$/);
    assert.equal(card.proposal.kind, "case_reply");
    assert.equal(card.proposal.body_sha256, r.loop.draft.draftSha);
    assert.equal(card.pattern, `case_reply:${card.proposal.draft_id}`);
    assert.ok(card.question.startsWith("Send this reply to casey@customer.example (case "), card.question);
    assert.ok(card.question.endsWith(`)?\n\n${r.loop.draft.draftBody}`), "the question does not end with the exact body");
    assert.ok(card.questionLength <= 1000);
  });

  it("the question is in Needs You (os judgment items), and the panel says it waits for them", () => {
    assert.equal(r.loop.needsYou.status, 200);
    assert.equal(r.loop.needsYou.itemsRead, true);
    assert.equal(r.loop.needsYou.hasThisApproval, true);
    assert.equal(r.loop.panelPending.draftStatus, "awaiting_approval");
    assert.equal(r.loop.panelPending.approvalState, "pending");
    assert.equal(r.loop.panelPending.stage, "waiting-for-you-in-needs-you");
  });

  it("while their question is unanswered, no second draft and no close", () => {
    assert.equal(r.loop.redraftWhilePending.status, 409);
    assert.equal(r.loop.redraftWhilePending.reason, "draft_pending");
    assert.equal(r.loop.closeWhilePending.status, 409);
    assert.equal(r.loop.closeWhilePending.reason, "draft_pending");
  });

  it("a planted dishonest reply is refused 422, asks their nothing, and the panel says refused", () => {
    assert.equal(r.loop.planted.intake.status, 200);
    assert.equal(r.loop.planted.status, 422, JSON.stringify(r.loop.planted));
    assert.equal(r.loop.planted.reason, "draft_refused_by_check");
    assert.equal(r.loop.planted.checkVerdict, "FAIL");
    assert.ok(r.loop.planted.rules.includes("H1"), "the promise was not named");
    assert.equal(r.loop.planted.draftStatus, "refused");
    assert.equal(r.loop.planted.newApprovals, 0);
    assert.equal(r.loop.planted.panel.stage, "refused-by-check");
  });
});

describe("nothing is sent before them yes", () => {
  it("a send before the user answers is 409 approval_pending: outbox 0, outbound rows 0, connector never called", () => {
    assert.equal(r.loop.sendBeforeAnswer.status, 409);
    assert.equal(r.loop.sendBeforeAnswer.reason, "approval_pending");
    assert.equal(r.loop.sendBeforeAnswer.sent, 0);
    assert.equal(r.loop.sendBeforeAnswer.outbound, 0);
    assert.equal(r.loop.sendBeforeAnswer.attempts, 0, "the connector was called at all");
  });

  it("a member of their company cannot write: intake, draft, send and close are 403 owner_only", () => {
    for (const action of ["case_intake", "case_draft", "case_send_approved", "case_close"]) {
      const m = r.loop.notHer.member[action];
      assert.equal(m.status, 403, `${action}: ${JSON.stringify(m)}`);
      assert.equal(m.reason, "owner_only", action);
    }
  });

  it("their own service token cannot write: each is 403 browser_owner_required", () => {
    for (const action of ["case_intake", "case_draft", "case_send_approved", "case_close"]) {
      const t = r.loop.notHer.serviceToken[action];
      assert.equal(t.status, 403, `${action}: ${JSON.stringify(t)}`);
      assert.equal(t.reason, "browser_owner_required", action);
    }
    assert.equal(r.loop.notHer.sent, 0);
    assert.equal(r.loop.notHer.casesWritten, 0);
    assert.equal(r.loop.notHer.caseStillOpen, "open");
    assert.equal(r.loop.notHer.draftStatus, "awaiting_approval");
  });

  it("a member may read the cases; a machine reads them only with case:read", () => {
    assert.equal(r.loop.notHer.memberList.status, 200);
    assert.equal(r.loop.notHer.tokenList.status, 200);
    assert.equal(r.loop.notHer.tokenWithoutCaseRead.status, 403);
    assert.equal(r.loop.notHer.tokenWithoutCaseRead.reason, "scope_not_granted");
  });

  it("with the question answered deny, the send is 403 and nothing goes out", () => {
    const d = r.afterNo.denied;
    assert.equal(d.draft.status, 200);
    assert.equal(d.answer.status, 200);
    assert.equal(d.send.status, 403);
    assert.equal(d.send.reason, "approval_denied");
    assert.equal(r.afterNo.sentToRefused, 0);
  });

  it("a yes that is not theirs is 403 approval_not_human, and a body changed after them yes is 409", () => {
    assert.equal(r.notHerYes.twin.status, 403);
    assert.equal(r.notHerYes.twin.reason, "approval_not_human");
    assert.equal(r.notHerYes.bodyChanged.status, 409);
    assert.equal(r.notHerYes.bodyChanged.reason, "body_changed");
    assert.equal(r.notHerYes.sent, 0);
    assert.equal(r.notHerYes.attempts, 0);
  });

  it("with no connector installed the send is 503 connector_not_configured, and the draft still waits", () => {
    assert.equal(r.noConnector.draft.status, 200);
    assert.equal(r.noConnector.answer.status, 200);
    assert.equal(r.noConnector.send.status, 503);
    assert.equal(r.noConnector.send.reason, "connector_not_configured");
    assert.equal(r.noConnector.send.sent, false);
    assert.equal(r.noConnector.draftStatusAfter, "awaiting_approval");
    assert.equal(r.noConnector.pull.status, 503);
    assert.deepEqual(r.noConnector.pull.opened, []);
  });
});

describe("after them yes, exactly one send", () => {
  it("the user answers approve through the answer handler, as a human, and the panel offers Send", () => {
    assert.equal(r.loop.answered.status, 200);
    assert.equal(r.loop.answered.answeredBy, "human");
    assert.equal(r.loop.panelApproved.approvalState, "approved");
    assert.equal(r.loop.panelApproved.stage, "approved-ready-to-send");
  });

  it("the send is 200 and the outbox holds one message, to the customer, with the approved body", () => {
    assert.equal(r.loop.send.first.status, 200, JSON.stringify(r.loop.send.first));
    assert.equal(r.loop.send.first.sent, true);
    assert.equal(r.loop.send.sentAfterFirst, 1);
    assert.equal(r.loop.send.sentMessage.to, "casey@customer.example");
    assert.equal(r.loop.send.sentMessage.bodyMatches, true);
    assert.equal(r.loop.send.outbound, 1);
    assert.equal(r.loop.send.draftStatus, "sent");
  });

  it("a retry is already_sent, sent:false, and the outbox still holds one", () => {
    assert.equal(r.loop.send.retry.status, 200);
    assert.equal(r.loop.send.retry.already_sent, true);
    assert.equal(r.loop.send.retry.sent, false);
    assert.equal(r.loop.send.sentAfterRetry, 1);
    assert.equal(r.loop.finalSent, 1);
  });

  it("two sends at once and a retry: one message leaves, the other reads sending, the retry reads sent", () => {
    const c = r.concurrent;
    assert.equal(c.sentBeforeYes, 0);
    const sentTrue = c.answers.filter((a) => a.sent === true);
    assert.equal(sentTrue.length, 1, JSON.stringify(c.answers));
    const other = c.answers.find((a) => a.sent !== true);
    assert.ok(
      other.already_sent === true || (other.status === 409 && other.reason === "send_outcome_unknown"),
      `the losing send must read sent or sending: ${JSON.stringify(other)}`,
    );
    assert.equal(c.retry.already_sent, true);
    assert.equal(c.retry.sent, false);
    assert.equal(c.sent, 1);
    assert.equal(c.attempts, 1, "the connector was called twice for one reply");
    assert.equal(c.outbound, 1);
    assert.equal(c.panel.stage, "sent");
  });

  it("{ ok: false } from the connector is 502 send_failed, sends nothing, and may be sent again once", () => {
    const s = r.sendFailed;
    assert.equal(s.failed.status, 502);
    assert.equal(s.failed.reason, "send_failed");
    assert.equal(s.statusAfterFail, "send_failed");
    assert.equal(s.panel.stage, "send-failed");
    assert.equal(s.failedThenResent.failed.reason, "send_failed");
    assert.equal(s.failedThenResent.resent.status, 200);
    assert.equal(s.failedThenResent.resent.sent, true);
    assert.equal(s.failedThenResent.resentAgain.already_sent, true);
    assert.equal(s.failedThenResent.resentAgain.sent, false);
    assert.equal(s.sent, 1);
    assert.equal(s.attempts, 3);
  });

  it("the case list shows the sent draft, approved, and the outbound message on the timeline", () => {
    assert.equal(r.loop.listA.status, 200);
    assert.equal(r.loop.listA.latestStatus, "sent");
    assert.equal(r.loop.listA.approvalState, "approved");
    assert.equal(r.loop.listA.stage, "sent");
    assert.deepEqual(r.loop.listA.timeline, ["inbound", "outbound"]);
    assert.equal(r.loop.listA.truncated, false);
  });
});

describe("the case closes with a verdict the rows decide: PASS, FAIL or UNVERIFIED", () => {
  it("close gives PASS, and says delivery is NOT_MEASURED", () => {
    assert.equal(r.loop.close.first.status, 200, JSON.stringify(r.loop.close.first));
    assert.equal(r.loop.close.first.verdict, "PASS");
    assert.match(r.loop.close.first.verdictReason, /NOT_MEASURED/);
    assert.equal(r.loop.close.row.status, "closed");
    assert.equal(r.loop.close.row.closed_by_email, "founder@a-co.example");
    assert.equal(r.loop.close.row.closed_at, true);
    assert.equal(r.loop.close.panel.caseStatus, "closed");
    assert.equal(r.loop.close.panel.verdict, "PASS");
    assert.equal(r.loop.close.panel.stage, "sent");
  });

  it("a second close is 409 already_closed; a send or a draft on the closed case is 409 case_closed", () => {
    assert.equal(r.loop.close.again.status, 409);
    assert.equal(r.loop.close.again.reason, "already_closed");
    assert.equal(r.loop.close.sendAfterClose.status, 409);
    assert.equal(r.loop.close.sendAfterClose.reason, "case_closed");
    assert.equal(r.loop.close.sendAfterClose.sent, false);
    assert.equal(r.loop.close.draftOnClosed.status, 409);
    assert.equal(r.loop.close.draftOnClosed.reason, "case_closed");
    assert.equal(r.loop.close.sent, 1);
  });

  it("a case whose only reply was refused closes FAIL, and a case never drafted closes FAIL, each saying why", () => {
    assert.equal(r.loop.closeRefused.verdict, "FAIL");
    assert.match(r.loop.closeRefused.verdictReason, /check refused/);
    assert.equal(r.loop.closeEmpty.verdict, "FAIL");
    assert.match(r.loop.closeEmpty.verdictReason, /No reply was drafted/);
  });

  it("a case whose send the connector refused closes FAIL", () => {
    assert.equal(r.sendFailed.close.status, 200);
    assert.equal(r.sendFailed.close.verdict, "FAIL");
    assert.match(r.sendFailed.close.verdictReason, /refused to send/);
  });

  it("the verdict function: rows that disagree, or a send in doubt, are UNVERIFIED — never PASS", () => {
    const v = r.verdicts;
    assert.equal(v.sentWithoutOutbound.verdict, "UNVERIFIED");
    assert.equal(v.outboundWithoutSent.verdict, "UNVERIFIED");
    assert.equal(v.freshSending.verdict, "UNVERIFIED");
    assert.equal(v.passBesideUnknown.verdict, "UNVERIFIED", "one acknowledged reply beside a send in doubt is not a PASS");
    assert.equal(v.sentAndOutbound.verdict, "PASS");
  });

  it("the verdict function: every other state is FAIL, and the reason names which", () => {
    const v = r.verdicts;
    const expect = {
      none: /No reply was drafted/,
      refused: /check refused/,
      denied: /You said no/,
      sendFailed: /refused to send it \(mailbox full\)/,
      approvedUnsent: /You approved the last reply on this case, and it was never sent/,
      notHuman: /something other than you/,
      approvalMissing: /gone from Needs You/,
    };
    for (const [k, re] of Object.entries(expect)) {
      assert.equal(v[k].verdict, "FAIL", k);
      assert.match(v[k].reason, re, k);
    }
  });

  it("no verdict anywhere in the walk is a word outside PASS / FAIL / UNVERIFIED", () => {
    const words = new Set();
    JSON.stringify(r, (k, val) => { if (k === "verdict" && val !== null) words.add(val); return val; });
    for (const w of words) assert.ok(["PASS", "FAIL", "UNVERIFIED"].includes(w), `verdict word ${w}`);
  });
});

describe("after them no, the user drafts again; a machine's yes or a lost question is FAIL, never sent", () => {
  it("the user denies: the panel says denied, the row is denied, and the user drafts again, approves, and exactly that one is sent", () => {
    const d = r.afterNo.denied;
    assert.equal(d.panel.stage, "denied");
    assert.equal(d.panel.approvalState, "denied");
    assert.equal(d.panel.draftStatus, "denied", "case_list wrote them no and still showed the old status");
    assert.equal(d.statusAfterList, "denied", "case_list read them no and did not write it down");
    assert.equal(d.redraft.status, 200, `redraft after them no: ${JSON.stringify(d.redraft)}`);
    assert.equal(d.redraft.checkVerdict, "PASS");
    assert.equal(d.newApprovals, 1, "the new draft must put exactly one new question to them");
    assert.equal(d.deniedStatus, "denied");
    assert.equal(d.yes.status, 200);
    assert.equal(d.sendRedraft.status, 200, JSON.stringify(d.sendRedraft));
    assert.equal(d.sendRedraft.sent, true);
    assert.equal(r.afterNo.sentToRedraft, 1);
    assert.equal(d.close.status, 200);
    assert.equal(d.close.verdict, "PASS");
  });

  it("the denied draft is never sent, before or after the case moved on", () => {
    assert.equal(r.afterNo.denied.resendDenied.status, 403, JSON.stringify(r.afterNo.denied.resendDenied));
    assert.equal(r.afterNo.denied.resendDenied.reason, "approval_denied");
    assert.equal(r.afterNo.sentToRefused, 0);
  });

  it("the user denies and closes: the close writes them no, and the case is FAIL", () => {
    const c = r.afterNo.deniedThenClosed;
    assert.equal(c.draftStatusBeforeClose, "awaiting_approval");
    assert.equal(c.close.status, 200, `close after them no: ${JSON.stringify(c.close)}`);
    assert.equal(c.close.verdict, "FAIL");
    assert.match(c.close.verdictReason, /You said no/);
    assert.equal(c.draftStatus, "denied");
    assert.equal(c.panel.stage, "denied");
    assert.equal(c.panel.verdict, "FAIL");
  });

  it("the user denies and drafts: the draft writes them no and goes ahead", () => {
    const c = r.afterNo.deniedThenRedrafted;
    assert.equal(c.redraft.status, 200, JSON.stringify(c.redraft));
    assert.equal(c.oldStatus, "denied");
  });

  it("a machine's yes: written as no one's, never rewritten as theirs, refused at send, the draft stays awaiting_approval and reads unknown", () => {
    const m = r.afterNo.machineYes;
    assert.equal(m.answer.status, 200, `the service token answered: ${JSON.stringify(m.answer)}`);
    assert.equal(m.answeredBy, null, "a machine's answer must not be written as a human's");
    assert.notEqual(m.herLateAnswer.status, 200, "the question was already answered; their later yes cannot rewrite it");
    assert.equal(m.send.status, 403);
    assert.equal(m.send.reason, "approval_not_human");
    assert.equal(m.redraft.status, 409);
    assert.equal(m.redraft.reason, "approval_not_human");
    assert.equal(m.panel.draftStatus, "awaiting_approval");
    assert.equal(m.panel.approvalState, "unknown");
    assert.equal(m.panel.stage, "waiting-for-you-in-needs-you");
    assert.equal(m.close.status, 200, JSON.stringify(m.close));
    assert.equal(m.close.verdict, "FAIL");
    assert.match(m.close.verdictReason, /something other than you/);
    assert.equal(m.oldStatus, "awaiting_approval");
  });

  it("a machine's no is not theirs either: the draft stays awaiting_approval, reads unknown, is never sent, and closes FAIL", () => {
    const m = r.afterNo.machineNo;
    assert.equal(m.answer.status, 200, JSON.stringify(m.answer));
    assert.equal(m.panel.draftStatus, "awaiting_approval");
    assert.equal(m.panel.approvalState, "unknown");
    assert.equal(m.panel.stage, "waiting-for-you-in-needs-you");
    assert.equal(m.send.status, 403);
    assert.equal(m.send.reason, "approval_not_human");
    assert.equal(m.redraft.status, 409);
    assert.equal(m.redraft.reason, "approval_not_human");
    assert.equal(m.close.verdict, "FAIL");
    assert.match(m.close.verdictReason, /something other than you/);
    assert.equal(m.oldStatus, "awaiting_approval", "a machine's deny was written as theirs");
  });

  it("a question that is gone: 409 approval_missing at send and at draft, reads unknown, closes FAIL", () => {
    const g = r.afterNo.approvalGone;
    assert.equal(g.panel.approvalState, "unknown");
    assert.equal(g.panel.stage, "waiting-for-you-in-needs-you");
    assert.equal(g.send.status, 409);
    assert.equal(g.send.reason, "approval_missing");
    assert.equal(g.redraft.status, 409);
    assert.equal(g.redraft.reason, "approval_missing");
    assert.equal(g.close.status, 200, JSON.stringify(g.close));
    assert.equal(g.close.verdict, "FAIL");
    assert.match(g.close.verdictReason, /gone from Needs You/);
    assert.equal(g.oldStatus, "awaiting_approval");
    assert.equal(r.faults.sendNoApprovalId.reason, "approval_missing");
    assert.equal(r.faults.closeNoApprovalId.verdict, "FAIL");
  });

  it("a connector that throws: send_outcome_unknown, never retried or drafted over, and the case closes UNVERIFIED", () => {
    const t = r.afterNo.thrown;
    assert.equal(t.send.status, 502);
    assert.equal(t.send.reason, "send_outcome_unknown");
    assert.equal(t.statusAfter, "sending", "a reply that may have gone out must not read as unsent");
    assert.equal(t.sendErrorRecorded, true, "the unknown outcome must be written on the draft");
    assert.equal(t.resend.status, 409);
    assert.equal(t.resend.reason, "send_outcome_unknown");
    assert.equal(t.redraft.status, 409);
    assert.equal(t.redraft.reason, "send_outcome_unknown");
    assert.equal(t.panel.stage, "sending-outcome-unknown");
    assert.equal(t.close.status, 200, `close after a lost send: ${JSON.stringify(t.close)}`);
    assert.equal(t.close.verdict, "UNVERIFIED");
    assert.match(String(t.close.verdictReason), /UNVERIFIED/);
  });

  it("a send in flight holds the case and its draft; one long past its window closes UNVERIFIED", () => {
    const f = r.afterNo.inFlight;
    assert.equal(f.close.status, 409);
    assert.equal(f.close.reason, "draft_pending");
    assert.equal(f.draft.status, 409);
    assert.equal(f.draft.reason, "draft_pending");
    assert.equal(f.send.status, 409);
    assert.equal(f.send.reason, "send_outcome_unknown");
    assert.equal(f.staleClose.status, 200, JSON.stringify(f.staleClose));
    assert.equal(f.staleClose.verdict, "UNVERIFIED");
  });

  it("nothing in this walk was sent but the one reply the user approved", () => {
    assert.equal(r.afterNo.sent, 1);
  });

  it("an approved reply with no connector: no second draft, the case closes FAIL, the draft stays as it is, and a connector that arrives later sends nothing", () => {
    const a = r.approvedNoConnector;
    assert.equal(a.send.status, 503);
    assert.equal(a.send.reason, "connector_not_configured");
    assert.equal(a.redraft.status, 409);
    assert.equal(a.redraft.reason, "draft_pending");
    assert.equal(a.close.status, 200, `close with an approved, unsent reply: ${JSON.stringify(a.close)}`);
    assert.equal(a.close.verdict, "FAIL");
    assert.match(String(a.close.verdictReason), /approved/i);
    assert.equal(a.statusAfterClose, "awaiting_approval");
    assert.equal(a.panel.caseStatus, "closed");
    assert.equal(a.panel.stage, "approved-ready-to-send");
    assert.equal(a.lateSend.status, 409);
    assert.equal(a.lateSend.reason, "case_closed");
    assert.equal(a.lateSend.sent, false);
    assert.equal(a.lateSent, 0);
    assert.equal(a.lateAttempts, 0);
  });
});

describe("another company reaches none of it", () => {
  it("B's owner gets 404 on draft, send and close for A's ids, and nothing is sent", () => {
    for (const k of ["draft", "send", "close"]) {
      assert.equal(r.loop.strangerB[k].status, 404, `${k}: ${JSON.stringify(r.loop.strangerB[k])}`);
      assert.equal(r.loop.strangerB[k].error, "no such case");
      assert.equal(r.loop.strangerB[k].reason, "case_not_found");
    }
    assert.equal(r.loop.strangerB.sent, 0);
    assert.equal(r.loop.strangerB.caseStillOpen, "open");
  });

  it("B's case_list never contains A's ids, and B's one-case read of A's id is 404", () => {
    assert.equal(r.loop.listB.status, 200);
    assert.equal(r.loop.listB.count, 0);
    assert.equal(r.loop.listB.namesAnAId, false);
    assert.equal(r.loop.oneCaseB.status, 404);
    assert.equal(r.loop.oneCaseB.reason, "case_not_found");
  });

  it("B was left no rows", () => {
    assert.deepEqual(r.loop.bWorkspaceRows, { cases: 0, drafts: 0 });
  });
});

describe("a close and a send that cross do not pass each other", () => {
  it("a close that lands between the send's claim and its send: nothing is sent, and the claim is put back", () => {
    const s = r.crossed.sendUnderClose;
    assert.equal(s.staged, true, "the race was not staged — nothing was tested");
    assert.equal(s.status, 409, JSON.stringify(s));
    assert.equal(s.reason, "case_closed");
    assert.equal(s.sent, false);
    assert.equal(s.outbox, 0);
    assert.equal(s.attempts, 0, "the connector was called on a closed case");
    assert.equal(s.draftStatus, "awaiting_approval");
  });

  it("a send that claims between the close's write and its re-read: the case is left open, with no verdict", () => {
    const c = r.crossed.closeUnderSend;
    assert.equal(c.staged, true, "the race was not staged — nothing was tested");
    assert.equal(c.status, 409, JSON.stringify(c));
    assert.equal(c.reason, "draft_pending");
    assert.equal(c.caseStatus, "open");
    assert.equal(c.verdict, null);
    assert.equal(c.closedAt, null);
  });
});

describe("a read or write that fails is refused by name, and is never read as none", () => {
  it("draft and close both answer 500 case_drafts_read_failed, ask their nothing, and leave the case open", () => {
    const u = r.unreadable;
    assert.equal(u.draft.status, 500, JSON.stringify(u.draft));
    assert.equal(u.draft.reason, "case_drafts_read_failed");
    assert.equal(u.close.status, 500, JSON.stringify(u.close));
    assert.equal(u.close.reason, "case_drafts_read_failed");
    assert.equal(u.newApprovals, 0);
    assert.equal(u.caseStatus, "open");
  });

  it("each staged fault answers its own reason", () => {
    const f = r.faults;
    const expect = {
      listCasesRead: [500, "cases_read_failed"],
      listNotDeployed: [503, "cases_not_deployed"],
      listMessagesRead: [500, "case_messages_read_failed"],
      listDraftsRead: [500, "case_drafts_read_failed"],
      listMessagesOverCap: [500, "case_messages_over_cap"],
      listDraftsOverCap: [500, "case_drafts_over_cap"],
      caseRead: [500, "case_read_failed"],
      openFailed: [500, "case_open_failed"],
      agentsRead: [500, "agents_read_failed"],
      inboundRead: [500, "case_messages_read_failed"],
      approvalCreate: [500, "approval_create_failed"],
      draftWrite: [500, "case_draft_write_failed"],
      approvalReadOnDraft: [500, "approval_read_failed"],
      approvalReadOnSend: [500, "approval_read_failed"],
      draftReadOnSend: [500, "case_draft_read_failed"],
      denyWriteOnDraft: [500, "case_draft_write_failed"],
      denyWriteOnClose: [500, "case_draft_write_failed"],
      claimFailed: [500, "case_draft_claim_failed"],
      closeFailed: [500, "case_close_failed"],
      closeDraftsOverCap: [500, "case_drafts_over_cap"],
      closeOutboundRead: [500, "case_messages_read_failed"],
      closeOutboundOverCap: [500, "case_messages_over_cap"],
      unknownSource: [400, "unknown_source"],
      invalidCase: [400, "invalid_case"],
      invalidBody: [400, "invalid_body"],
      invalidNote: [400, "invalid_note"],
      draftNotFound: [404, "draft_not_found"],
      caseNotFound: [404, "case_not_found"],
      tooLongToAsk: [422, "reply_too_long_to_ask"],
      notSendable: [409, "draft_not_sendable"],
      sendRefusedDraft: [409, "draft_refused_by_check"],
      sendNoApprovalId: [409, "approval_missing"],
      noSupportEmployee: [409, "no_support_employee"],
      inboxThrows: [502, "connector_read_failed"],
      inboxRefuses: [502, "connector_read_failed"],
    };
    for (const [k, [status, reason]] of Object.entries(expect)) {
      assert.deepEqual(f[k], { status, reason }, k);
    }
  });

  it("a failed write leaves nothing half-done: no orphan question, them no is not lost, the case stays open", () => {
    assert.equal(r.faults.orphanApprovals, 0, "a question whose draft was never stored stayed in Needs You");
    assert.equal(r.faults.statusAfterFailedDenyWrite, "awaiting_approval");
    assert.equal(r.faults.readyStillOpen, "open");
  });
});

/*
 * THE CHECK COMES THROUGH ONE DOOR. The reply honesty check is its own lane
 * and is not on main, so the module never imports it (BACKLOG #145: landing
 * this lane must not land a check that failed its own verification). The probe
 * installs a stand-in; what the real check catches is NOT_MEASURED here.
 */
describe("a draft needs an installed check, and a check that does not answer refuses the draft", () => {
  const door = () => r.checkDoor;

  it("nothing installed: 503 reply_check_not_installed, their own text included", () => {
    for (const k of ["notInstalled", "notInstalledWithHerText"]) {
      assert.equal(door()[k].status, 503, `${k}: ${JSON.stringify(door()[k])}`);
      assert.equal(door()[k].reason, "reply_check_not_installed", k);
      assert.equal(door()[k].draft, null, k);
    }
  });

  it("a check or template that throws, or answers in a shape the module cannot read: 500 reply_check_failed", () => {
    for (const k of ["checkThrows", "templateThrows", "templateNotText", "verdictUnknownWord", "findingsMissing", "passWithFinding", "answerNull"]) {
      assert.equal(door()[k].status, 500, `${k}: ${JSON.stringify(door()[k])}`);
      assert.equal(door()[k].reason, "reply_check_failed", k);
      assert.equal(door()[k].draft, null, k);
    }
  });

  it("none of those stored a draft, asked their anything, sent anything or closed the case", () => {
    assert.equal(door().draftRows, 0);
    assert.equal(door().questions, 0);
    assert.equal(door().sent, 0);
    assert.equal(door().caseStatus, "open");
  });

  it("an UNVERIFIED answer is refused like a FAIL: a refused row, no question", () => {
    assert.equal(door().unverified.status, 422, JSON.stringify(door().unverified));
    assert.equal(door().unverified.reason, "draft_refused_by_check");
    assert.equal(door().unverified.draft.status, "refused");
    assert.equal(door().unverified.check.verdict, "UNVERIFIED");
    assert.equal(door().draftRowsAfterUnverified, 1);
    assert.equal(door().questionsAfterUnverified, 0);
  });

  it("installing something that is not a check throws a TypeError and keeps the one installed", () => {
    assert.deepEqual(door().badInstallsThrew, [true, true, true, true, true]);
    assert.equal(door().stillInstalled, true);
  });

  it("with a check back, the same case drafts and asks their once", () => {
    assert.equal(door().withCheck.status, 200, JSON.stringify(door().withCheck));
    assert.equal(door().withCheck.checkVerdict, "PASS");
    assert.equal(door().withCheck.questions, 1);
  });
});

describe("a connector answer that is neither { ok: true } nor { ok: false } is an unknown outcome", () => {
  for (const k of ["null", "undefined", "noOk", "okString"]) {
    it(`${k}: 502 send_outcome_unknown, stays sending with the outcome written, never retried, closes UNVERIFIED`, () => {
      const o = r.oddSendAnswer[k];
      assert.equal(o.first.status, 502, JSON.stringify(o.first));
      assert.equal(o.first.reason, "send_outcome_unknown");
      assert.equal(o.statusAfter, "sending");
      assert.equal(o.sendErrorRecorded, true);
      assert.equal(o.again.reason, "send_outcome_unknown", JSON.stringify(o.again));
      assert.equal(o.calls, 1, "the connector was called again");
      assert.equal(o.outbound, 0);
      assert.equal(o.panel.stage, "sending-outcome-unknown");
      assert.equal(o.close.status, 200, JSON.stringify(o.close));
      assert.equal(o.close.verdict, "UNVERIFIED");
    });
  }
});

/*
 * EVERY REFUSAL THE MODULE CAN EMIT, NAMED HERE AND PRODUCED BY THE WALK.
 * The plane's refusal ratchet (every-refusal-this-plane-can-emit-is-named-
 * somewhere.test.mjs) sees a code written `reason: "…"`, and every refusal in
 * support-cases-edge.ts is written that way. This list is the second half: a
 * reason added to the module and not to this list fails the first test, and a
 * reason on this list the probe never produced fails the second.
 */
const MODULE_REASONS = [
  "agents_read_failed",
  "already_closed",
  "approval_create_failed",
  "approval_denied",
  "approval_missing",
  "approval_not_human",
  "approval_pending",
  "approval_read_failed",
  "body_changed",
  "case_close_failed",
  "case_closed",
  "case_draft_claim_failed",
  "case_draft_read_failed",
  "case_draft_write_failed",
  "case_drafts_over_cap",
  "case_drafts_read_failed",
  "case_messages_over_cap",
  "case_messages_read_failed",
  "case_not_found",
  "case_open_failed",
  "case_read_failed",
  "cases_not_deployed",
  "cases_read_failed",
  "connector_not_configured",
  "connector_read_failed",
  "draft_not_found",
  "draft_not_sendable",
  "draft_pending",
  "draft_refused_by_check",
  "invalid_body",
  "invalid_case",
  "invalid_note",
  "no_support_employee",
  "reply_check_failed",
  "reply_check_not_installed",
  "reply_too_long_to_ask",
  "send_failed",
  "send_outcome_unknown",
  "unknown_source",
];

describe("every refusal reason in the module is named here and was produced", () => {
  const source = (() => {
    try { return blankComments(readFileSync(EDGE, "utf8")); } catch { return ""; }
  })();
  const inSource = [...new Set([...source.matchAll(/\breason:\s*"([a-z][a-z0-9_]+)"/g)].map((m) => m[1]))].sort();

  it("the module's reasons are exactly this list", () => {
    assert.ok(inSource.length > 20, `only ${inSource.length} reasons found in ${EDGE} — the scan is broken or the module is missing`);
    assert.deepEqual(inSource, [...MODULE_REASONS].sort());
  });

  it("the walk produced every one of them, and the handler's own gate", () => {
    const seen = new Set(r.seenReasons);
    const missing = MODULE_REASONS.filter((x) => !seen.has(x));
    assert.deepEqual(missing, [], `refusals no scenario produced: ${missing.join(", ")}`);
    for (const gate of ["browser_owner_required", "owner_only", "scope_not_granted"]) {
      assert.ok(seen.has(gate), gate);
    }
  });

  it("no word the #141 ruling retired is written by the module", () => {
    for (const word of ["INCONCLUSIVE", "ABANDONED", "withdrawn"]) {
      assert.equal(readFileSync(EDGE, "utf8").includes(word), false, `${word} is in support-cases-edge.ts`);
    }
  });
});

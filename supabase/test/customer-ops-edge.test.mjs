/**
 * S7 CX CODE — Customer Ops Edge law.
 *
 * Case ≠ mission. Send-mail refused unless Judgment approved.
 * Missing Gmail table/OAuth → omit or 503, never `[]` that looks like empty inbox.
 *
 * Mutation: treat a case id as a mission id, or send without approval → red.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "functions/_shared/customer-ops-edge.ts");
const cx = await import(pathToFileURL(SRC).href);
const src = readFileSync(SRC, "utf8");

const CASE = { id: "case-1", linked_mission_ids: [] };
const MISSION = { id: "mission-1" };

describe("case is never a mission", () => {
  it("asMissionId refuses a case id", () => {
    const out = cx.asMissionId("case-1", { cases: [CASE], missions: [MISSION] });
    assert.equal(out.ok, false);
    assert.equal(out.kind, cx.KIND_CASE);
    assert.equal(out.error, cx.CASE_NOT_MISSION);
    assert.equal(out.case_id, "case-1");
    assert.equal(out.status, 400);
  });

  it("asMissionId accepts a real mission id", () => {
    const out = cx.asMissionId("mission-1", { cases: [CASE], missions: [MISSION] });
    assert.equal(out.ok, true);
    assert.equal(out.mission.id, "mission-1");
  });

  it("linkCaseToMission refuses when ids are the same", () => {
    const out = cx.linkCaseToMission({ id: "same" }, { id: "same" });
    assert.equal(out.ok, false);
    assert.equal(out.error, cx.CASE_NOT_MISSION);
  });

  it("linkCaseToMission keeps identities distinct and never stores the case id as a mission", () => {
    const out = cx.linkCaseToMission(
      { id: "case-1", linked_mission_ids: ["case-1"] },
      { id: "mission-1" },
    );
    assert.equal(out.ok, true);
    assert.equal(out.case_id, "case-1");
    assert.equal(out.mission_id, "mission-1");
    assert.deepEqual(out.linked_mission_ids, ["mission-1"]);
    assert.equal(out.linked_mission_ids.includes("case-1"), false);
    assert.notEqual(out.case_id, out.mission_id);
  });

  it("source names the law", () => {
    assert.match(src, /Case ≠ mission|a case is not a mission/);
    assert.match(src, /KIND_CASE/);
    assert.match(src, /KIND_MISSION/);
    assert.doesNotMatch(src, /gmail_access_token|refresh_token|ya29\./);
  });
});

describe("send-mail is refused unless Judgment approved", () => {
  const caseReplyApprove = {
    id: "appr-1",
    answered: true,
    answer: "approve",
    case_id: "case-1",
    kind: cx.KIND_CASE_REPLY,
  };

  it("refuses with no Judgment", () => {
    const out = cx.gateSendMail({ caseId: "case-1" });
    assert.equal(out.ok, false);
    assert.equal(out.status, 403);
    assert.equal(out.reason, "judgment_required");
    assert.equal(out.error, cx.SEND_REQUIRES_JUDGMENT);
  });

  it("refuses unanswered and deny", () => {
    const unanswered = cx.gateSendMail({
      caseId: "case-1",
      judgment: { ...caseReplyApprove, answered: false, answer: null },
    });
    assert.equal(unanswered.ok, false);
    assert.equal(unanswered.reason, "judgment_required");

    const deny = cx.gateSendMail({
      caseId: "case-1",
      judgment: { ...caseReplyApprove, answer: "deny" },
    });
    assert.equal(deny.ok, false);
    assert.equal(deny.reason, "judgment_required");
  });

  it("a mission Judgment is not a case send approval", () => {
    const out = cx.gateSendMail({
      caseId: "case-1",
      judgment: {
        id: "appr-m",
        answered: true,
        answer: "approve",
        mission_id: "mission-1",
        kind: cx.KIND_MISSION,
      },
    });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "mission_approval_is_not_send");
    assert.equal(out.error, cx.MISSION_JUDGMENT_IS_NOT_SEND);
  });

  it("refuses when Judgment.mission_id is the case id", () => {
    const out = cx.gateSendMail({
      caseId: "case-1",
      judgment: {
        answered: true,
        answer: "approve",
        mission_id: "case-1",
        case_id: "case-1",
      },
    });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "case_is_not_mission");
    assert.equal(out.error, cx.CASE_NOT_MISSION);
  });

  it("approves only after Judgment approve on this case", () => {
    const out = cx.gateSendMail({ caseId: "case-1", judgment: caseReplyApprove });
    assert.equal(out.ok, true);
    assert.equal(out.case_id, "case-1");
    assert.equal(out.judgment_id, "appr-1");
  });

  it("source has no send transport and no invented OAuth", () => {
    assert.match(src, /send-mail is refused unless Judgment approved/);
    assert.doesNotMatch(src, /\bfetch\s*\(/);
    assert.doesNotMatch(src, /gmailSendMessage/);
    assert.doesNotMatch(src, /accessToken/);
  });
});

describe("missing Gmail table/OAuth → omit or 503, never empty inbox", () => {
  it("isMissingGmailRelation matches PostgREST absence", () => {
    assert.equal(cx.isMissingGmailRelation({ code: "42P01" }), true);
    assert.equal(cx.isMissingGmailRelation({ code: "PGRST205" }), true);
    assert.equal(cx.isMissingGmailRelation({
      message: "Could not find the table 'public.gmail_connections' in the schema cache",
    }), true);
    assert.equal(cx.isMissingGmailRelation({ message: "ok" }), false);
  });

  it("missing table is 503 omit — not messages: []", () => {
    const out = cx.gmailInboxScan({
      error: { code: "42P01" },
      messages: [],
    });
    assert.equal(out.omitted, true);
    assert.equal(out.status, 503);
    assert.equal(out.reason, "not_on_tip");
    assert.equal("messages" in out, false);
    assert.notEqual(out.messages, []);
  });

  it("OAuth not on Edge ignores a caller-supplied empty array", () => {
    const out = cx.gmailInboxScan({
      onTip: false,
      oauthConfigured: false,
      messages: [],
    });
    assert.equal(out.omitted, true);
    assert.equal(out.status, 503);
    assert.equal(out.reason, "not_on_tip");
    assert.equal(Array.isArray(out.messages), false);
  });

  it("on tip but not configured is 503 Not configured, not []", () => {
    const out = cx.gmailInboxScan({
      onTip: true,
      oauthConfigured: false,
      messages: [],
    });
    assert.equal(out.omitted, true);
    assert.equal(out.status, 503);
    assert.equal(out.reason, "not_configured");
    assert.equal("messages" in out, false);
  });

  it("only a real configured scan may return []", () => {
    const empty = cx.gmailInboxScan({
      onTip: true,
      oauthConfigured: true,
      messages: [],
    });
    assert.equal(empty.omitted, false);
    assert.deepEqual(empty.messages, []);

    const some = cx.gmailInboxScan({
      onTip: true,
      oauthConfigured: true,
      messages: [{ id: "m1" }],
    });
    assert.equal(some.omitted, false);
    assert.equal(some.messages.length, 1);
  });
});

describe("Edge workspace refuses CX send on tip", () => {
  it("named CX actions exist and never send mail", () => {
    const ws = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
    assert.match(ws, /action === "send_case_reply"/);
    assert.match(ws, /action === "approve_case_reply"/);
    assert.match(ws, /action === "sync_gmail_cases"/);
    assert.match(ws, /action === "close_case"/);
    assert.match(ws, /action === "spawn_case_mission"/);
    assert.match(ws, /gateSendMail/);
    assert.match(ws, /No mail is sent/);
    assert.match(ws, /Gmail OAuth \+ CX cases are not on Supabase tip yet/);
    assert.doesNotMatch(ws, /gmail_access_token|refresh_token|ya29\./);
  });
});

describe("OS payload omits cases when they were not loaded", () => {
  it("missing customer_cases table → omitted, no cases: []", () => {
    const out = cx.customerOpsForOs({
      casesError: { code: "PGRST205", message: "Could not find the table 'public.customer_cases'" },
      cases: [],
    });
    assert.equal(out.omitted, true);
    assert.equal(out.reason, "not_on_tip");
    assert.equal("customer_ops" in out, false);
  });

  it("omitted cases key is not an empty inbox", () => {
    const out = cx.customerOpsForOs({});
    assert.equal(out.omitted, true);
    assert.equal(out.reason, "cases_omitted");
    assert.equal(out.customer_ops, undefined);
  });

  it("an actually loaded empty list is a real empty, not omit", () => {
    const out = cx.customerOpsForOs({ cases: [] });
    assert.equal(out.omitted, false);
    assert.deepEqual(out.customer_ops.cases, []);
  });
});

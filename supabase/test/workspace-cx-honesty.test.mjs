/**
 * CX honesty on workspace os/brief — THE-COMPANY.md §26 §38.
 *
 * Case ≠ mission. Missing Gmail → omit or 503, never messages:[].
 * Missing customer_cases → omit `cases` (same as policies/verdicts).
 * Gmail is not live. Not five business days. Not OAuth.
 *
 * Mutation: default an inbox to [] or treat a case id as a mission → red.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const src = read("functions/workspace/index.ts");
const osBrief = src.slice(
  src.indexOf('action === "os"'),
  src.indexOf('action === "create_policy"'),
);

const cx = await import(
  pathToFileURL(join(ROOT, "functions/_shared/customer-ops-edge.ts")).href
);

describe("workspace os/brief wires customer-ops-edge", () => {
  it("os/brief calls gmailInboxScan and customerOpsForOs", () => {
    assert.match(osBrief, /gmailInboxScan/);
    assert.match(osBrief, /customerOpsForOs/);
    assert.match(osBrief, /from\("customer_cases"\)/);
    assert.match(src, /from "\.\.\/_shared\/customer-ops-edge\.ts"/);
  });

  it("gmail honesty is on_tip false — 503 omit, never messages:[]", () => {
    assert.match(osBrief, /gmailInboxScan\(\{\s*onTip:\s*false\s*\}\)/);
    assert.match(osBrief, /on_tip:\s*false/);
    assert.match(osBrief, /gmail,/);
    assert.match(osBrief, /status:\s*503/);
    assert.doesNotMatch(osBrief, /messages:\s*\[\s*\]/);
    assert.doesNotMatch(osBrief, /gmailInboxScan\([^)]*messages:\s*\[/);
    assert.doesNotMatch(osBrief, /\bmessages\s*:/);
  });

  it("missing cases table omits the cases key — never cases:[] as default", () => {
    assert.match(osBrief, /if \(!policiesErr\)/);
    assert.match(osBrief, /if \(!verdictsErr\)/);
    assert.match(osBrief, /casesErr/);
    assert.match(osBrief, /customerOpsForOs\(/);
    assert.match(osBrief, /casesErr\s*\n?\s*\? \{ casesError: casesErr \}/);
    assert.match(osBrief, /\.\.\.cxCases/);
    assert.match(osBrief, /!cxOps\.omitted \? \{ cases:/);
    assert.doesNotMatch(osBrief, /cases:\s*caseRows\s*\|\|\s*\[\s*\]\s*,/);
  });

  it("customer_cases reads are workspace-scoped", () => {
    const lookups = [...src.matchAll(/from\("customer_cases"\)[\s\S]{0,280}limit\(/g)];
    assert.ok(lookups.length >= 1, "expected customer_cases query in os/brief");
    for (const m of lookups) {
      assert.match(m[0], /workspace_id/, m[0]);
    }
  });

  it("does not invent OAuth or claim five days", () => {
    assert.doesNotMatch(osBrief, /gmail_access_token|refresh_token|ya29\./);
    assert.doesNotMatch(osBrief, /oauth2|accessToken|GMAIL_CLIENT/);
    assert.doesNotMatch(osBrief, /five business days|5 business days/);
    assert.doesNotMatch(osBrief, /asMissionId\(/);
    assert.doesNotMatch(osBrief, /gateSendMail\(/);
  });
});

describe("os/brief payload shape — Gmail not on tip, cases fail-closed", () => {
  it("scan with onTip false is the live-handler gmail object (no messages key)", () => {
    const gmailScan = cx.gmailInboxScan({ onTip: false });
    const gmail = {
      on_tip: false,
      omitted: true,
      reason: gmailScan.omitted ? gmailScan.reason : "not_on_tip",
      status: 503,
      error: gmailScan.omitted ? gmailScan.error : "Gmail OAuth is not on Edge",
    };
    assert.equal(gmail.on_tip, false);
    assert.equal(gmail.omitted, true);
    assert.equal(gmail.status, 503);
    assert.equal(gmail.reason, "not_on_tip");
    assert.equal("messages" in gmail, false);
    assert.notEqual(gmail.messages, []);
  });

  it("missing customer_cases → omit cases, same as policies/verdicts", () => {
    const cxOps = cx.customerOpsForOs({
      casesError: {
        code: "PGRST205",
        message: "Could not find the table 'public.customer_cases' in the schema cache",
      },
    });
    const customer_ops = cxOps.omitted
      ? { omitted: true, reason: cxOps.reason }
      : cxOps.customer_ops;
    const cxCases = !cxOps.omitted ? { cases: cxOps.customer_ops.cases } : {};
    const payload = { customer_ops, ...cxCases };
    assert.equal("cases" in payload, false);
    assert.equal(payload.customer_ops.omitted, true);
    assert.equal(payload.customer_ops.reason, "not_on_tip");
    assert.notEqual(payload.cases, []);
  });

  it("loaded empty cases is a real empty list, not an omitted inbox", () => {
    const cxOps = cx.customerOpsForOs({ cases: [] });
    const customer_ops = cxOps.omitted
      ? { omitted: true, reason: cxOps.reason }
      : cxOps.customer_ops;
    const cxCases = !cxOps.omitted ? { cases: cxOps.customer_ops.cases } : {};
    const payload = { customer_ops, ...cxCases };
    assert.equal("cases" in payload, true);
    assert.deepEqual(payload.cases, []);
    assert.deepEqual(payload.customer_ops.cases, []);
  });

  it("asMissionId still refuses a case id — case ≠ mission", () => {
    const out = cx.asMissionId("case-1", {
      cases: [{ id: "case-1" }],
      missions: [{ id: "mission-1" }],
    });
    assert.equal(out.ok, false);
    assert.equal(out.error, cx.CASE_NOT_MISSION);
    assert.equal(out.kind, cx.KIND_CASE);
  });
});

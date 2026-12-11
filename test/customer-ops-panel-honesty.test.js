/**
 * S7 CX CODE — CustomerOpsPanel honesty on Supabase tip.
 *
 * Omitted `cases` is not an empty inbox. Gmail OAuth not on Edge is
 * Not on tip / Not configured — never an invented Inbox scan.
 *
 * Mutation: treat omitted payload as "No open cases", or light Sync Gmail
 * on supabase without Gmail-on-tip → this file goes red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PANEL = join(root, "src/components/CustomerOpsPanel.jsx");
const OS = join(root, "src/pages/OS.runtime.jsx");

function codeOnly(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

function loadHonesty() {
  const src = readFileSync(PANEL, "utf8");
  const start = src.indexOf("export function customerOpsHonesty");
  const end = src.indexOf("const RESOLUTION_DOT");
  assert.ok(start >= 0 && end > start, "customerOpsHonesty missing from CustomerOpsPanel");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  const fn = new Function(`${slice}\nreturn { customerOpsHonesty };`);
  return fn();
}

const panelSrc = readFileSync(PANEL, "utf8");
const osSrc = readFileSync(OS, "utf8");
const panelCode = codeOnly(panelSrc);
const { customerOpsHonesty } = loadHonesty();

describe("customerOpsHonesty — omitted payload is not an empty inbox", () => {
  it("undefined department on supabase is Not on tip, no inbox, no sync", () => {
    const out = customerOpsHonesty({
      department: undefined,
      platform: "supabase",
    });
    assert.equal(out.deferred, true);
    assert.equal(out.reason, "cases_omitted");
    assert.equal(out.label, "Not on tip");
    assert.equal(out.showInbox, false);
    assert.equal(out.showSync, false);
  });

  it("department without a cases key is omitted, never an empty inbox", () => {
    const out = customerOpsHonesty({
      department: { stats: { open: 0 }, team: [] },
      platform: "supabase",
    });
    assert.equal(out.deferred, true);
    assert.equal(out.showInbox, false);
    assert.equal(out.showSync, false);
    assert.notEqual(out.label, "No open cases");
  });

  it("cases: [] on supabase without Gmail-on-tip still defers — no invented inbox", () => {
    const out = customerOpsHonesty({
      department: { cases: [] },
      platform: "supabase",
      gmailOnTip: false,
      gmailConfigured: false,
    });
    assert.equal(out.deferred, true);
    assert.equal(out.label, "Not on tip");
    assert.equal(out.showSync, false);
  });

  it("Gmail on tip but not configured is Not configured", () => {
    const out = customerOpsHonesty({
      department: { cases: [] },
      platform: "supabase",
      gmailOnTip: true,
      gmailConfigured: false,
    });
    assert.equal(out.deferred, true);
    assert.equal(out.label, "Not configured");
    assert.equal(out.showSync, false);
  });

  it("Base44 with a real cases array may show inbox and sync", () => {
    const out = customerOpsHonesty({
      department: { cases: [] },
      platform: "base44",
    });
    assert.equal(out.deferred, false);
    assert.equal(out.showInbox, true);
    assert.equal(out.showSync, true);
  });
});

describe("CustomerOpsPanel source — no invented Inbox scan", () => {
  it("deferred door says Not on tip / Not configured, not No open cases", () => {
    assert.match(panelSrc, /customerOpsHonesty/);
    assert.match(panelSrc, /Not on tip/);
    assert.match(panelSrc, /Not configured/);
    assert.match(panelSrc, /No inbox scan/);
    const deferredBlock = panelSrc.slice(
      panelSrc.indexOf("if (deferred || honesty.deferred)"),
      panelSrc.indexOf("if (!department)"),
    );
    assert.match(deferredBlock, /Not on tip/);
    assert.doesNotMatch(deferredBlock, /No open cases/);
    assert.doesNotMatch(deferredBlock, /Sync Gmail/);
  });

  it("Sync Gmail is gated on honesty.showSync", () => {
    assert.match(panelCode, /onSyncGmail && honesty\.showSync/);
  });

  it("omitted payload cannot reach the open-cases list", () => {
    assert.match(panelSrc, /honesty\.deferred/);
    assert.match(panelSrc, /cases_omitted/);
  });
});

describe("OS.runtime Cases door — supabase does not invent inbox", () => {
  it("uses customerOpsHonesty and does not hardcode an inbox scan on supabase", () => {
    assert.match(osSrc, /customerOpsHonesty/);
    assert.match(osSrc, /cxHonesty\.showSync \? handleSyncGmail : null/);
    assert.match(osSrc, /cxHonesty\.deferred/);
    assert.match(osSrc, /Not on tip|cxHonesty\.label/);
    assert.match(osSrc, /No inbox scan/);
    assert.doesNotMatch(
      osSrc,
      /onSyncGmail=\{client\?\.platform === "supabase" \? null : handleSyncGmail\}/,
    );
  });

  it("does not rewrite hire, brief, advance, or chat doors in this lane", () => {
    assert.match(osSrc, /HirePanel/);
    assert.match(osSrc, /DailyBriefView/);
    assert.match(osSrc, /EmployeeChatView/);
  });
});

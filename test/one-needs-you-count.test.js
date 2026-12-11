/**
 * THE-COMPANY.md §15 / §17 — one Needs You count, from Judgment, nowhere else.
 *
 * The founder sees one number of what needs them. A second "approvals" /
 * "decisions" / "alerts" tally that can disagree is how the header said 0
 * while Overview said 3. Routine running work is not a red badge.
 *
 * Mutation: two disagreeing badge sources on the write-lane surfaces → red.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { needsYouCount } from "../src/lib/os-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

const HEADER = read("src/components/ShellHeader.jsx");
const OS = read("src/pages/OS.runtime.jsx");
const OVERVIEW = read("src/components/os/views/OverviewView.jsx");
const PRESENTATION = read("src/lib/os-presentation.js");

const SURFACES = [
  ["ShellHeader", HEADER],
  ["OS.runtime", OS],
  ["Overview", OVERVIEW],
];

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("needsYouCount is the one source", () => {
  it("reads items.length and ignores a competing stamp or field", () => {
    assert.equal(needsYouCount({ count: 3, items: [{}, {}, {}] }), 3);
    assert.equal(needsYouCount({ count: 0, items: [] }), 0);
    assert.equal(needsYouCount({ count: 9, items: [] }), 0, "empty queue with a stamped 9 is 0");
    assert.equal(
      needsYouCount({ count: 4, items: [{}], awaiting_you: 4 }),
      1,
      "items.length wins over count and awaiting_you",
    );
    assert.equal(needsYouCount({ count: 3, awaiting_you: 0 }), null);
    assert.equal(needsYouCount({ count: 0, awaiting_you: 7 }), null);
    assert.equal(needsYouCount({ count: 3, awaiting_approvals: 1, alerts: 9 }), null);
  });

  it("missing queue is unknown, not an all-clear", () => {
    assert.equal(needsYouCount(null), null);
    assert.equal(needsYouCount(undefined), null);
    assert.equal(needsYouCount({}), null);
  });

  it("items.length is the queue — a stamp without items is unknown", () => {
    assert.equal(needsYouCount({ items: [{}, {}, {}] }), 3);
    assert.equal(needsYouCount({ items: [] }), 0);
  });
});

describe("header, OS tabs, and Overview all call that one source", () => {
  it("each write-lane surface imports and calls needsYouCount", () => {
    assert.match(PRESENTATION, /export function needsYouCount/);
    for (const [name, src] of SURFACES) {
      assert.match(src, /needsYouCount/, `${name} does not call needsYouCount`);
    }
  });

  it("OS pendingCount is needsYouCount — not awaiting_you with a zero fallback", () => {
    assert.match(OS, /pendingCount\s*=\s*needsYouCount\(/);
    assert.doesNotMatch(
      stripComments(OS),
      /pendingCount\s*=\s*snapshot\?\.brief\?\.stats\?\.awaiting_you/,
      "OS still prefers awaiting_you over Judgment",
    );
    assert.doesNotMatch(
      stripComments(OS),
      /awaiting_you[\s\S]{0,120}\?\?\s*0/,
      "OS still fabricates an all-clear with ?? 0",
    );
  });

  it("Overview attention is needsYouCount, not items.length labelled decisions", () => {
    assert.match(OVERVIEW, /needsYouCount\(/);
    assert.doesNotMatch(
      OVERVIEW,
      /className="l">decisions</,
      "Overview still prints a competing 'decisions' counter",
    );
    assert.doesNotMatch(
      OVERVIEW,
      /\{items\.length\}/,
      "Overview still counts items.length as the founder-attention number",
    );
  });

  it("the phone wedge still names the door Needs You, and still counts", () => {
    // Was `.mobile-tabs`, a hand-written bar CSS hid at every width. The row
    // that actually renders below 1100px is `.doors-m`, and it maps the same
    // NAV_GROUPS — so the label is the group's, and the badge must ride it or
    // a founder on a phone cannot see the one number this file exists for.
    const doorsM = OS.slice(OS.indexOf('className="doors-m"'));
    assert.match(doorsM.slice(0, 900), /\{g\.primary\.label\}/);
    assert.match(doorsM.slice(0, 900), /g\.primary\.badge && pendingCount > 0/);
    const nav = OS.slice(OS.indexOf("const NAV_GROUPS"), OS.indexOf("const VALID_SECTIONS"));
    assert.match(nav, /id: "decisions", label: "Needs You", badge: true/);
  });
});

describe("mutation: two disagreeing badges → red", () => {
  const RIVAL = /awaiting_you|awaiting_approvals|approvalCount|alertsCount/;

  it("no write-lane surface derives a second founder-attention number", () => {
    for (const [name, src] of SURFACES) {
      assert.doesNotMatch(
        stripComments(src),
        RIVAL,
        `${name} still derives a second count that can disagree with Judgment`,
      );
    }
  });

  it("every red badge on OS is pendingCount, and pendingCount has one assignment", () => {
    const assignments = OS.match(/const pendingCount\s*=/g) || [];
    assert.equal(assignments.length, 1, "OS assigns pendingCount more than once");
    const badges = [...OS.matchAll(/className="badge">\{([^}]+)\}/g)].map((m) => m[1].trim());
    assert.ok(badges.length >= 2, "OS must badge the nav and the phone tab");
    for (const expr of badges) {
      assert.equal(
        expr,
        "pendingCount",
        `OS badge {${expr}} is not pendingCount — two numbers can disagree`,
      );
    }
  });

  it("ShellHeader badges needsYou from needsYouCount, and only when it is > 0", () => {
    assert.match(HEADER, /const needsYou = needsYouCount\(judgment\)/);
    assert.match(HEADER, /needsYou > 0/);
    assert.match(HEADER, /className="badge">\{needsYou\}/);
    assert.doesNotMatch(HEADER, /needsYou:\s*0|Needs You:\s*\{0\}/);
  });
});

describe("progressive disclosure: running work is not a red badge", () => {
  it("orgRunning never feeds a .badge", () => {
    assert.doesNotMatch(OS, /orgRunning[\s\S]{0,240}className="badge"/);
    // The positive control used to be the literal `orgRunning ? "Running" : "Idle"`.
    // That ternary is gone: the header now also refuses to say "Running" when the
    // Mac is offline (see the-header-cannot-say-running-while-the-mac-is-offline).
    // The control is restated against the code that replaced it — orgRunning still
    // resolves to a quiet .health label, never a badge. The doesNotMatch above is
    // untouched, and this stays a positive assertion, not a deletion.
    assert.match(OS, /: orgRunning\s*\n?\s*\? \{ label: "Running", tone: "ok"/);
    assert.match(OS, /className="health"[\s\S]{0,300}\{health\.label\}/);
  });

  it("the Needs You pill is gated on pendingCount > 0 — zero is not a badge", () => {
    // Every place a badge can render must gate on the count, so an empty
    // queue draws nothing rather than a confident "0". The three places are
    // the kids row, the bar's doors, and the phone doors — the last of which
    // used to be `id === "decisions" && pendingCount > 0` on a hand-written
    // tab bar; it is `g.primary.badge && pendingCount > 0` now, on the row
    // that actually renders.
    assert.match(OS, /it\.badge && pendingCount > 0/);
    const badges = [...OS.matchAll(/g\.primary\.badge && pendingCount > 0/g)];
    assert.equal(badges.length, 2, "the bar's doors and the phone doors both gate the badge");
    assert.doesNotMatch(
      OS,
      /\{pendingCount\}<\/i>\s*\)\s*\}\s*(?!.*pendingCount > 0)/s,
      "no badge may render outside a pendingCount > 0 gate",
    );
  });
});

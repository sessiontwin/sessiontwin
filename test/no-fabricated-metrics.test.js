/**
 * THE-COMPANY.md §38 — the guard that stops the NEXT fabrication.
 *
 * Every finding in this wave had the same shape: a literal typed into a view
 * because the real value was not available yet. This test reads the product
 * source and fails when a new one appears. It is deliberately blunt — if it
 * blocks something honest, the fix is to make the number's SOURCE visible in
 * the payload, not to widen the allowlist.
 *
 * It scans code only: comments are stripped first, so a comment may cite a
 * removed fabrication (and cannot hide a live one).
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");
/** The producers. Every §38 finding in this wave was born in one of these. */
const PRODUCERS = join(ROOT, "base44", "shared");

/**
 * Files exempt from the scan, each with the reason it is not product state.
 * Adding to this list is a product decision, not a lint fix.
 */
const NOT_PRODUCT_STATE = new Map([
  // A marketing page transcribed from the pre-runtime design, whose own copy
  // says which parts are illustrations. It renders no workspace data.
  ["pages/landingHtml.js", "static marketing page — renders no workspace state"],
  // Local Vite preview only; import.meta.env.DEV is false after `vite build`.
  ["lib/dev-client.js", "dev-only fake snapshot, never in a production build"],
  ["lib/dev-state.js", "dev-only fake state, never in a production build"],
  /* INSTRUCTION TEXT, NOT WORKSPACE STATE. Every body in this catalogue is
   * written to a CUSTOMER's repository at `.claude/skills/<slug>/` and read by
   * THEIR coding agent. The four literals this scan caught are worked examples
   * inside teaching prose — "About $200 a month" is not an estimate, it is a
   * feeling, which teaches a finance employee about pricing discipline; two
   * more illustrate a vendor comparison. None is our price, none is rendered
   * to a user, none describes a workspace.
   *
   * The rule this file guards is unweakened and still applies to every module
   * that renders: prices come from the billing API, headcounts from Agent rows.
   * This module renders nothing.
   *
   * Recorded because the header above is right that adding here is a product
   * decision: the session that wrote the catalogue declined to exempt its own
   * output and declined to spell the numbers out in words to slip past the
   * regex, which is gaming a check rather than tripping one. The founder ruled
   * on 2026-09-05. */
  ["lib/department-templates.js", "instruction text shipped to a customer's repository — renders no workspace state"],
]);

/**
 * Blocks exempt from the scan inside a file that is otherwise scanned, each
 * with the reason the block is not product state. Like NOT_PRODUCT_STATE above,
 * adding here is a product decision, not a lint fix — and narrower: only the
 * lines from `opens` to the first `closes` after it are skipped. Every other
 * line of the file is scanned as before, and a block this test cannot find, or
 * that never closes, is a refusal (scanSource throws), never an exemption of
 * the rest of the file (stwin CLAUDE.md rule 11).
 */
const NOT_PRODUCT_STATE_BLOCKS = new Map([
  /* DISCLOSURE TEXT, NOT WORKSPACE STATE. `NOT_MEASURED` is the department
   * grader's own list of what it does NOT check, attached to every result so
   * a PASS cannot be read as covering it. The three literals this scan caught
   * ("ARR is $14m", "churn runs at 3%", `$1M`) are worked examples of document
   * text the grader reads or declines to read. None is a price, none is a
   * measurement, none describes a workspace.
   *
   * The file is pinned byte for byte to morning's lib/department/
   * department-grade.js (test/the-department-grader-morning-runs-is-this-one
   * .test.js), so the examples were not reworded to slip past the regex —
   * that would be gaming the check, and would break the copy. The rest of the
   * file is scanned; a number added outside this block still fails here.
   * Ruled 2026-10-25 (CTO ruling R1), the same way the founder ruled on
   * lib/department-templates.js on 2026-09-05. */
  ["lib/department-grade.js", {
    opens: "export const NOT_MEASURED = Object.freeze([",
    closes: "]);",
    why: "the grader's NOT_MEASURED disclosure — examples of document text, renders no workspace state",
  }],
]);

/** The 0-based line indexes of `rel`'s exempt block, or an empty set. Throws when the block is registered but cannot be found. */
function exemptLines(rel, lines) {
  const block = NOT_PRODUCT_STATE_BLOCKS.get(rel);
  if (!block) return new Set();
  const opens = lines.indexOf(block.opens);
  if (opens < 0 || lines.indexOf(block.opens, opens + 1) >= 0) {
    throw new Error(`src/${rel}: NOT_PRODUCT_STATE_BLOCKS names its block by the line ${JSON.stringify(block.opens)}, and there is no line, or more than one, exactly like it — fix the entry, do not widen it`);
  }
  const closes = lines.indexOf(block.closes, opens + 1);
  if (closes < 0) throw new Error(`src/${rel}: the exempt block opened at line ${opens + 1} never closes with ${JSON.stringify(block.closes)} — refusing to exempt the rest of the file`);
  const out = new Set();
  for (let i = opens; i <= closes; i++) out.add(i);
  return out;
}

function productFiles(dir = SRC, out = [], base = SRC) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      productFiles(full, out, base);
    } else if (/\.(jsx|js)$/.test(entry)) {
      const rel = relative(base, full).split(sep).join("/");
      if (!NOT_PRODUCT_STATE.has(rel)) out.push({ rel, full });
    }
  }
  return out;
}

/**
 * Remove comments so citations do not trip the scan and cannot hide code.
 *
 * A block comment collapses to its own newlines rather than to nothing, so the
 * line numbers this test reports are the line numbers in the file. A finding
 * you cannot navigate to is a finding nobody fixes.
 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/([^:'"`\\])\/\/[^\n"'`]*$/gm, "$1");
}

/**
 * Rules. Each returns the offending fragment, or null.
 * `line` has already had comments stripped.
 */
const RULES = [
  {
    id: "hardcoded-percentage",
    why: "A percentage typed into a view has no source. Derive it, or say Not measured.",
    test(line) {
      // Template literals interpolate a real value — `${pct}%` is fine.
      if (/\$\{/.test(line)) return null;
      // CSS lengths are layout, not measurements.
      // No leading \b: camelCase identifiers like `fullWidth` are CSS too.
      if (/(width|height|top|left|right|bottom|margin|padding|transform|translate|inset|flex|gap|fontSize|lineHeight|calc|gradient|background|opacity|scale|stroke|offset)\b/i.test(line)) return null;
      const m = line.match(/["'>\s]\d{1,3}\s*%/);
      return m ? m[0].trim() : null;
    },
  },
  {
    id: "status-to-number-lookup",
    why: "Mapping a status string straight to a number is the fabrication in shared/os-brief.js missionConfidence. A status is not a measurement.",
    test(line) {
      // `Math.min(92, …)` is the same table wearing a clamp — the number is
      // still keyed off a status string, so the clamp is matched too.
      const m = line.match(
        /\b(status|state|kind|health)\s*===?\s*["'][a-z_]+["']\s*\)?\s*(\?|return)\s*(Math\.(min|max)\(\s*)?-?\d+(\.\d+)?\b/i,
      );
      return m ? m[0] : null;
    },
  },
  {
    id: "hardcoded-price",
    why: "Prices come from the billing API (`price_label`). A price typed into a view outlives the price.",
    test(line) {
      const m = line.match(/\$\s?\d[\d,.]*\s*(K|M|\/mo|\/month|\/yr)?/);
      return m ? m[0] : null;
    },
  },
  {
    id: "fake-filesystem-path",
    why: "A path the workspace was never told is not the founder's path. Use an unmistakable <your-repo-path> placeholder, and never put one on the clipboard.",
    test(line) {
      const m = line.match(/["'`][^"'`]*\/path\/to\/[^"'`]*["'`]|\/path\/to\/\S+/);
      return m ? m[0] : null;
    },
  },
  {
    id: "invented-headcount",
    why: "A department count or headcount must be derived from Agent rows, not written into a caption.",
    test(line) {
      const m = line.match(/\b\d{1,4}\s+(departments?|employees?|agents?|teammates?|people)\b/i);
      return m ? m[0] : null;
    },
  },
  {
    id: "placeholder-fallback",
    why: "Filler text ships the filler, whether it arrives as a `||` fallback or as the default a variable starts life with. Render nothing instead.",
    test(line) {
      // `||` fallback, a default assignment, or a bare return. Deliberately
      // NOT a `:` (an object key named after an entity — `Mission: "Mission"` —
      // is a map, not a sentence anyone reads) and NOT a comparison
      // (`entityName === "Mission"` asks a question; it renders nothing).
      const m = line.match(
        /(\|\|\s*|(?<![=!<>])=\s*|return\s+)["'](Mission|No action needed|Review summary and merge if applicable)["']/,
      );
      return m ? m[0] : null;
    },
  },
];

/**
 * Known-good exceptions: "file:rule" → why the literal is honest.
 *
 * EMPTY ON PURPOSE. If a rule fires, the first question is whether the number
 * has a source the founder can follow — not whether this list can grow.
 */
const ACCEPTED = new Map([]);

/** One file's findings. `rel` is its path under src/, `source` its text. */
function scanSource(rel, source) {
  const findings = [];
  // The block is found in the source as written (comments and all), and
  // block comments collapse to their own newlines, so the indexes agree.
  const exempt = exemptLines(rel, String(source).split("\n"));
  const lines = stripComments(source).split("\n");
  lines.forEach((line, i) => {
    if (exempt.has(i)) return;
    for (const rule of RULES) {
      const hit = rule.test(line);
      if (hit && !ACCEPTED.has(`${rel}:${rule.id}`)) {
        findings.push({ rel, line: i + 1, rule: rule.id, hit, why: rule.why });
      }
    }
  });
  return findings;
}

function scan() {
  const findings = [];
  for (const { rel, full } of productFiles()) findings.push(...scanSource(rel, readFileSync(full, "utf8")));
  return findings;
}

describe("§38 no fabricated metric reaches a rendered surface", () => {
  it("scans a non-trivial amount of product source", () => {
    const files = productFiles();
    assert.ok(files.length > 20, `expected the product source, found ${files.length} files`);
    assert.ok(files.some((f) => f.rel === "components/os/views/MissionsView.jsx"));
    assert.ok(files.some((f) => f.rel === "pages/Dashboard.jsx"));
  });

  it("finds no hardcoded metric-looking literal in src/", () => {
    const findings = scan();
    const report = findings
      .map((f) => `  src/${f.rel}:${f.line}  [${f.rule}]  ${f.hit}\n      ${f.why}`)
      .join("\n");
    assert.equal(
      findings.length,
      0,
      `§38 No Fiction — ${findings.length} fabricated-looking literal(s):\n${report}\n`,
    );
  });

  it("the rules actually fire — each catches its own fabrication", () => {
    const samples = {
      "hardcoded-percentage": '<strong>98%</strong>',
      "status-to-number-lookup": 'if (m.status === "refused") return 72;',
      "hardcoded-price": 'Upgrade to Pro · $29/mo',
      "fake-filesystem-path": 'const t = "install.sh /path/to/linked/repo";',
      "invented-headcount": '18 departments · AI employees · HQ canvas',
      "placeholder-fallback": 'impact: m.summary || "Mission",',
    };
    for (const rule of RULES) {
      const sample = samples[rule.id];
      assert.ok(sample, `no sample for rule ${rule.id}`);
      assert.ok(rule.test(sample), `rule ${rule.id} failed to catch: ${sample}`);
    }
  });

  it("the rules do not fire on honest code", () => {
    const honest = [
      'style={{ width: "100%" }}',
      'const barWidth = `${pct}%`;',
      '<i style={{ width: usage.barWidth }} />',
      '{confidence.measured ? confidence.text : NOT_MEASURED}',
      'if (m.status === "refused") return "blocked";',
      '<code>bash scripts/install-morning-watch-launchd.sh &lt;your-repo-path&gt;</code>',
      'const LAUNCHD_CMD = "bash scripts/install-morning-watch-launchd.sh <your-repo-path>";',
      'const LAUNCHD_CMD = "morning watch install";',
      '{`cd <your-repo-path>\\nmorning companion`}',
      '{`${team.length} employees`}',
      'realText(m.impact, m.recommendation)',
      // Asking whether something IS a Mission is not rendering the word.
      'if (entityName === "Mission") {',
      'if (queue !== "machine_queue" && queue !== "Mission") return null;',
      // A map from entity name to entity name.
      '      Mission: "Mission",',
    ];
    for (const line of honest) {
      for (const rule of RULES) {
        assert.equal(rule.test(line), null, `rule ${rule.id} false-positived on: ${line}`);
      }
    }
  });

  /* The one block exempt inside a scanned file (NOT_PRODUCT_STATE_BLOCKS):
   * the observable is which lines are reported. A price planted directly
   * after the block, and one directly before it, are reported at their own
   * line numbers; the same price planted inside the block is not; and the
   * file itself is still scanned (not exempt whole). */
  it("department-grade.js is exempt only inside its NOT_MEASURED block — a number one line outside it still fails", () => {
    const rel = "lib/department-grade.js";
    assert.ok(productFiles().some((f) => f.rel === rel), `${rel} must still be scanned — only its NOT_MEASURED block is exempt, never the file`);
    const real = readFileSync(join(SRC, rel), "utf8").split("\n");
    const opens = real.indexOf("export const NOT_MEASURED = Object.freeze([");
    assert.ok(opens >= 0, `harness failure: ${rel} has no NOT_MEASURED block to plant around`);
    const closes = real.indexOf("]);", opens);
    assert.ok(closes > opens, `harness failure: ${rel}'s NOT_MEASURED block has no closing line`);
    const PLANT = 'const PLANTED = "Pro · $29/mo";';
    const planted = [
      ...real.slice(0, opens), PLANT,             // directly before the block
      ...real.slice(opens, opens + 1), `  "${"inside: $29/mo"}",`, // inside the block
      ...real.slice(opens + 1, closes + 1), PLANT, // directly after the block
      ...real.slice(closes + 1),
    ];
    const before = opens + 1;          // 1-based line of the first plant
    const inside = opens + 3;
    const after = closes + 4;
    const lines = scanSource(rel, planted.join("\n")).map((f) => `${f.line}:${f.rule}`);
    assert.ok(lines.includes(`${before}:hardcoded-price`), `a price one line BEFORE the block was not reported (got ${lines.join(", ") || "nothing"})`);
    assert.ok(lines.includes(`${after}:hardcoded-price`), `a price one line AFTER the block was not reported (got ${lines.join(", ") || "nothing"})`);
    assert.ok(!lines.some((l) => l.startsWith(`${inside}:`)), `the block's own text was reported: ${lines.join(", ")}`);
    assert.deepEqual(scanSource(rel, real.join("\n")), [], `${rel} as it stands has a finding outside its exempt block`);
  });

  it("an exempt block that cannot be found, or never closes, is a refusal — never an exemption of the rest of the file", () => {
    const rel = "lib/department-grade.js";
    const real = readFileSync(join(SRC, rel), "utf8");
    const unclosed = real.split("\n").filter((l) => l !== "]);").join("\n");
    assert.throws(() => scanSource(rel, unclosed), /department-grade\.js.*never closes/);
    const gone = real.replace("export const NOT_MEASURED = Object.freeze([", "export const RENAMED = Object.freeze([");
    assert.throws(() => scanSource(rel, gone), /department-grade\.js.*no line/);
  });

  it("comment stripping does not let code hide", () => {
    const hidden = stripComments('const x = 1; // ok\nconst y = "98%";');
    assert.ok(RULES.find((r) => r.id === "hardcoded-percentage").test(hidden.split("\n")[1]));
  });
});

/**
 * The same guard, one layer earlier.
 *
 * Closing a fabrication at the display layer stops the founder seeing it; it
 * does not stop the payload carrying it, and every other consumer — the MCP
 * server, the morning brief, the email — reads the same payload without a UI
 * gate in front of it. So the rules that matter most are enforced where the
 * number is BORN.
 *
 * Only the two rules that describe an invented measurement run here. A shared
 * module legitimately holds prices, paths and counts; it must not hold a table
 * that turns a status string into a percentage, or a `||` fallback to filler.
 */
describe("§38 the producers do not invent the number in the first place", () => {
  const PRODUCER_RULES = RULES.filter(
    (r) => r.id === "status-to-number-lookup" || r.id === "placeholder-fallback",
  );

  function scanProducers() {
    const findings = [];
    for (const { rel, full } of productFiles(PRODUCERS, [], PRODUCERS)) {
      const lines = stripComments(readFileSync(full, "utf8")).split("\n");
      lines.forEach((line, i) => {
        for (const rule of PRODUCER_RULES) {
          const hit = rule.test(line);
          if (hit) findings.push({ rel, line: i + 1, rule: rule.id, hit, why: rule.why });
        }
      });
    }
    return findings;
  }

  it("scans the real shared layer, including the files that produced these findings", () => {
    const files = productFiles(PRODUCERS, [], PRODUCERS).map((f) => f.rel);
    assert.ok(files.length > 20, `expected the shared layer, found ${files.length} files`);
    for (const named of ["os-brief.js", "customer-ops.js", "departments.js", "hire-agent.js"]) {
      assert.ok(files.includes(named), `${named} must be scanned`);
    }
  });

  it("finds no status→number table and no filler fallback in base44/shared", () => {
    const findings = scanProducers();
    const report = findings
      .map((f) => `  base44/shared/${f.rel}:${f.line}  [${f.rule}]  ${f.hit}\n      ${f.why}`)
      .join("\n");
    assert.equal(
      findings.length,
      0,
      `§38 No Fiction — ${findings.length} fabricated value(s) at the producer:\n${report}\n`,
    );
  });

  it("and it would still catch the exact lines this wave removed", () => {
    const removed = [
      'if (mission.status === "refused") return 72;',
      'if (mission.status === "running") return 78;',
      'if (mission.status === "failed") return Math.min(92, n > 0 ? 58 : 38);',
      'impact: m.summary?.slice(0, 120) || m.repo || m.source || "Mission",',
      'let recommendation = "No action needed";',
    ];
    for (const line of removed) {
      assert.ok(
        PRODUCER_RULES.some((r) => r.test(line)),
        `the guard would not have caught: ${line}`,
      );
    }
  });
});

/**
 * The payload contract, asserted on the real producers rather than on a sample.
 *
 * `measuredPercent` renders a percentage only when the payload NAMES its
 * source. These tests hold the other end of that contract: a producer that
 * sends a number must send its source, and a producer with nothing to measure
 * must send neither.
 */
describe("§38 every number the OS payload carries names its source", () => {
  const NOW = new Date().toISOString();
  // One executor each, so a card maps to exactly one mission.
  const missions = [
    { id: "m1", executor: "cli://claude-code", status: "running", goal: "Fix the rounding", created_date: NOW, cursor: 4 },
    { id: "m2", executor: "cli://cursor", status: "completed", goal: "Ship the migration", created_date: NOW, closed_at: NOW },
    { id: "m3", executor: "cli://codex", status: "failed", goal: "Upgrade deps", created_date: NOW },
  ];

  it("a mission card sends a percentage only beside a *_source", async () => {
    const { buildMissionControl } = await import("../base44/shared/os-brief.js");
    for (const card of buildMissionControl(missions, {}, [], [])) {
      for (const field of ["progress", "confidence"]) {
        assert.ok(`${field}_source` in card, `${field}_source missing on ${card.mission_id}`);
        if (card[field] != null) {
          assert.equal(typeof card[`${field}_source`], "string", `${field} with no source`);
          assert.ok(card[`${field}_source`].trim().length > 0);
        } else {
          assert.equal(card[`${field}_source`], null);
        }
        assert.equal(`${field}_derived` in card, false, "a flag is not a source");
      }
    }
  });

  it("impact and recommendation are null rather than filler", async () => {
    const { buildMissionControl } = await import("../base44/shared/os-brief.js");
    const bare = [{ id: "m9", executor: "cli://claude-code", status: "completed", goal: "G", created_date: NOW }];
    const [card] = buildMissionControl(bare, {}, [], []);
    // No summary, no repo, no source → nothing to say about impact.
    assert.equal(card.impact, null);
    // A completed mission is not advice.
    assert.equal(card.recommendation, null);
    assert.equal(card.recommendation_source, null);
  });

  it("a team card sends no confidence at all without a verdict or a precedent", async () => {
    const { buildTeamView } = await import("../base44/shared/os-brief.js");
    for (const card of buildTeamView(missions, [], {}, [])) {
      assert.equal(card.confidence, null, card.executor_id);
      assert.equal(card.confidence_source, null);
      /* WAS: `assert.match(card.health_source, /^mission_status:/)` — which
       * held while `health` was a status→adjective lookup ("Strong" for a
       * `running` row nobody held a lease on, "Excellent" for a completion no
       * verifier signed). A source names where a value came from; it cannot
       * make an unmeasured compliment into a measurement. Nothing on a Mission
       * row measures health, so the card sends neither — the same contract this
       * describe block holds `confidence` to. */
      assert.equal(card.health, null, card.executor_id);
      assert.equal(card.health_source, null, card.executor_id);
      assert.equal("health_derived" in card, false, "a flag is not a source");
    }
    const withVerdict = buildTeamView(missions, [], {}, [{ mission_id: "m2", passed: true }]);
    const proved = withVerdict.find((c) => c.mission_id === "m2");
    assert.equal(proved.confidence, 100);
    assert.equal(proved.confidence_source, "verdict");
  });

  it("a whole OS snapshot with zero hires reports no staff anywhere", async () => {
    const { buildOSSnapshot } = await import("../base44/shared/os-brief.js");
    const snapshot = buildOSSnapshot({
      workspace: { id: "ws-1", owner_email: "alice@example.com" },
      missions: [],
      approvals: [],
      customerCases: [{
        id: "c1", case_number: "CS-1", customer_email: "d@x.test", subject: "Invoice",
        status: "open", channel: "email", assigned_role: "billing_specialist",
        last_message_at: NOW,
      }],
      agents: [],
    });
    assert.deepEqual(snapshot.customer_ops.team, []);
    assert.equal(snapshot.customer_ops.staffed, false);
    assert.equal(snapshot.customer_ops.headcount, 0);
    assert.equal(snapshot.customer_ops.cases[0].assigned_name, null);
    assert.equal(snapshot.customer_ops.role_catalogue.length, 7);
    // The department rollup must not report health for a department that has
    // done nothing — no data is not perfect health.
    const cs = snapshot.departments.departments.find((d) => d.id === "cs");
    assert.ok(cs, "the cs department must exist in the rollup");
    if (cs.health) assert.equal(cs.health_source, cs.health.source);
  });
});

/**
 * Daily Brief — one number, one source. Pinned here so a fabrication cannot
 * return through the §38 scan that already covers every other view.
 */
describe("§38 Daily Brief one number — Needs You / PASS", () => {
  it("Daily Brief Needs You is items.length; PASS is not minted from completed", () => {
    const brief = readFileSync(
      join(SRC, "components", "os", "views", "DailyBriefView.jsx"),
      "utf8",
    );
    const code = stripComments(brief);
    assert.match(code, /items\.length/, "Needs You must count the Judgment queue");
    assert.doesNotMatch(code, /stats\.awaiting_you/, "awaiting_you is a second number");
    assert.doesNotMatch(code, /needsYou\s*=\s*\d+/);
    assert.doesNotMatch(
      code,
      /status\s*===?\s*["']completed["'][\s\S]{0,160}["']PASS["']/,
      "PASS from completed is worker self-grade",
    );
    assert.match(code, /verdict_source/, "PASS copy must name a grader");
  });
});

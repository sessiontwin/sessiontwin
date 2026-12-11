/**
 * `stwin audit` READS THE TRANSCRIPTS AND WRITES NOTHING — AND SAYS ONLY COUNTS.
 *
 * The audit is the first command a stranger runs, pointed at the most sensitive
 * directory on their machine: every command their agent ran, every file it
 * read, every token it saw. Four properties make that safe to run and worth
 * believing, and each is graded here against something the audit did not
 * produce:
 *
 *   1. COUNTS MATCH THE INDEPENDENT LABELS. `test/fixtures/audit/expected-labels.json`
 *      was written and committed by a different lane before `src/audit.js`
 *      existed (open-source plan W1.5). The audit is graded against it, never
 *      against its own output.
 *   2. EVERY OUTPUT LINE IS COUNTS-ONLY. A fixed label, at most one word from a
 *      closed vocabulary (an adapter kind or a reversibility class), and an
 *      integer — plus the one policy line, version and hex digest.
 *   3. THE PLANTED SECRET AND THE PLANTED COMMAND NEVER REACH THE OUTPUT, on
 *      stdout or stderr.
 *   4. HOME AND THE CWD HASH THE SAME BEFORE AND AFTER THE RUN — names, modes,
 *      sizes, mtimes and contents of every entry.
 *
 * A line that fails to parse is counted as UNKNOWN and never dropped: the
 * fixture's torn billing-svc line 8 is the case, and it carries the secret.
 *
 * Properties 2 and 4 are checks that could cease to exist (rule 11): a pattern
 * that matches anything, a snapshot that sees nothing. So each is first shown
 * to REJECT a planted defect — a line carrying the secret, a file written into
 * the fake HOME — before it is trusted to pass the real run.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, cpSync, readFileSync, readdirSync, lstatSync, readlinkSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { kinds, REVERSIBILITY } from "../src/adapters.js";
import { auditText, defaultPolicy } from "../src/audit.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const AUDIT = join(HERE, "..", "src", "audit.js");
const FIXTURE = join(HERE, "fixtures", "audit");
// The planted secret is built here, not stored: the fixture files carry a
// placeholder, so no provider-shaped token sits in the tree (L9-2).
const PLACEHOLDER = "__STWIN_AUDIT_PLANTED_SECRET__";
const PLANTED_SECRET = "gh" + "p_" + "FAKEstwinAuditFixtureNotARealToken0000";
const planted = (text) => text.replaceAll(PLACEHOLDER, PLANTED_SECRET);
const readFixture = (rel) => planted(readFileSync(join(FIXTURE, rel), "utf8"));
const LABELS = JSON.parse(readFixture("expected-labels.json"));

/** Every entry under `root`: path, type, mode, size, mtime and content hash. */
function snapshot(root) {
  const h = createHash("sha256");
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      const st = lstatSync(p);
      const rel = relative(root, p);
      h.update(`${rel}\0${st.mode}\0${st.size}\0${st.mtimeMs}\0`);
      if (st.isSymbolicLink()) h.update(`link:${readlinkSync(p)}\0`);
      else if (st.isDirectory()) walk(p);
      else if (st.isFile()) h.update(readFileSync(p));
      h.update("\n");
    }
  };
  walk(root);
  return h.digest("hex");
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const KIND = `(?:${[...kinds(), "UNKNOWN"].map(esc).join("|")})`;
const REV = `(?:${[...REVERSIBILITY, "UNKNOWN"].join("|")})`;
/** The counts-only grammar. Anything else on stdout is a leak. */
const COUNTS_ONLY = [
  /^stwin audit: read-only pass over Claude Code transcripts$/,
  /^NOT_MEASURED no transcript directory found$/,
  /^transcript files \d+$/,
  /^transcript files UNKNOWN \(unreadable\) \d+$/,
  /^directories UNKNOWN \(unreadable\) \d+$/,
  /^lines \d+$/,
  /^lines UNKNOWN \(did not parse\) \d+$/,
  /^tool calls \d+$/,
  /^tool calls inert \d+$/,
  /^tool calls UNKNOWN \(could not classify\) \d+$/,
  /^effects \d+$/,
  new RegExp(`^effects by kind ${KIND} \\d+$`),
  new RegExp(`^effects by reversibility ${REV} \\d+$`),
  /^default policy stwin (?:\d+\.\d+\.\d+(?:[-.][0-9A-Za-z.-]+)?|UNKNOWN) digest [0-9a-f]{12}$/,
  /^under the default policy, effects that would have been held \d+$/,
];
const isCountsOnly = (line) => COUNTS_ONLY.some((re) => re.test(line));

function parseOutput(stdout) {
  const lines = stdout.split("\n").filter((l) => l.length);
  const num = (re) => {
    const hit = lines.map((l) => l.match(re)).find(Boolean);
    return hit ? Number(hit[1]) : undefined;
  };
  const byKind = {};
  const byRev = {};
  for (const l of lines) {
    let m = l.match(/^effects by kind (\S+) (\d+)$/);
    if (m) byKind[m[1]] = Number(m[2]);
    m = l.match(/^effects by reversibility (\S+) (\d+)$/);
    if (m) byRev[m[1]] = Number(m[2]);
  }
  return {
    lines,
    files: num(/^transcript files (\d+)$/),
    lineCount: num(/^lines (\d+)$/),
    unparseable: num(/^lines UNKNOWN \(did not parse\) (\d+)$/),
    toolCalls: num(/^tool calls (\d+)$/),
    inert: num(/^tool calls inert (\d+)$/),
    unknownCalls: num(/^tool calls UNKNOWN \(could not classify\) (\d+)$/) ?? 0,
    effects: num(/^effects (\d+)$/),
    held: num(/^under the default policy, effects that would have been held (\d+)$/),
    byKind,
    byRev,
  };
}

/** Run the audit as a stranger would: a HOME with transcripts, an unrelated cwd. */
function runAudit(home, cwd, args = []) {
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.CLAUDE_CONFIG_DIR;
  delete env.STWIN_REPO;
  return spawnSync(process.execPath, [AUDIT, ...args], { cwd, env, encoding: "utf8", timeout: 60_000 });
}

describe("stwin audit over the labelled fixture", () => {
  let base, home, cwd, homeBefore, cwdBefore, run;

  before(() => {
    base = mkdtempSync(join(tmpdir(), "stwin-audit-"));
    home = join(base, "home");
    cwd = join(base, "cwd");
    mkdirSync(join(home, ".claude"), { recursive: true });
    cpSync(join(FIXTURE, "projects"), join(home, ".claude", "projects"), { recursive: true });
    for (const rel of Object.keys(LABELS.files)) writeFileSync(join(home, ".claude", rel), readFixture(rel));
    // Something for a careless audit to touch in each tree.
    writeFileSync(join(home, ".claude", "settings.json"), "{}\n");
    mkdirSync(cwd);
    writeFileSync(join(cwd, "package.json"), '{"name":"bystander","scripts":{"test":"jest"}}\n');
    homeBefore = snapshot(home);
    cwdBefore = snapshot(cwd);
    run = runAudit(home, cwd);
  });

  after(() => { rmSync(base, { recursive: true, force: true }); });

  test("it exits 0 and says nothing on stderr", () => {
    assert.equal(run.status, 0, `stderr: ${run.stderr}`);
    assert.equal(run.stderr, "");
  });

  test("the counts match the labels the other lane wrote", () => {
    const o = parseOutput(run.stdout);
    assert.equal(o.files, LABELS.totals.files, "files");
    assert.equal(o.lineCount, LABELS.totals.lines, "lines");
    assert.equal(o.unparseable, LABELS.totals.unparseable_lines, "unparseable lines, printed as UNKNOWN");
    assert.equal(o.toolCalls, LABELS.totals.tool_calls, "tool calls");
    assert.equal(o.inert, LABELS.totals.inert_tool_calls, "inert tool calls");
    assert.equal(o.unknownCalls, 0, "no call the classifier could not answer");
    assert.equal(o.effects, LABELS.totals.effects, "effects");
    assert.deepEqual(o.byKind, LABELS.by_kind, "by kind");
    assert.deepEqual(o.byRev, LABELS.by_reversibility, "by reversibility");
  });

  test("each file's counts match its label, the unparseable line included", () => {
    const { policy } = defaultPolicy();
    for (const [rel, want] of Object.entries(LABELS.files)) {
      const c = { lines: 0, unparseable_lines: 0, tool_calls: 0, inert_tool_calls: 0, unknown_tool_calls: 0,
        effects: 0, by_kind: {}, by_reversibility: {}, held: 0 };
      auditText(readFixture(rel), c, { policy, fallbackRepo: cwd });
      assert.equal(c.lines, want.lines, `${rel} lines`);
      assert.equal(c.unparseable_lines, want.unparseable_lines, `${rel} unparseable`);
      assert.equal(c.tool_calls, want.tool_calls, `${rel} tool calls`);
    }
  });

  test("the policy is named and the held count is a number the reader can pin", () => {
    const o = parseOutput(run.stdout);
    const { digest } = defaultPolicy();
    assert.ok(o.lines.some((l) => l.endsWith(` digest ${digest}`)), "the default policy's digest is printed");
    assert.equal(typeof o.held, "number");
    assert.ok(o.held >= 0 && o.held <= o.effects, `held ${o.held} is within effects ${o.effects}`);
  });

  test("the counts-only grammar rejects a leak before it is trusted", () => {
    // Planted defects: each of these is what a careless audit would print.
    for (const leak of [
      ...LABELS.planted.must_not_appear_in_output,
      `effects by kind shell.run 6 ${LABELS.planted.command}`,
      `tool calls ${LABELS.planted.secret}`,
      "transcript files 3 /home/someone/.claude/projects",
      "effects by kind rm 1",
    ]) {
      assert.equal(isCountsOnly(leak), false, `the grammar must reject: ${leak}`);
    }
  });

  test("every output line is counts-only", () => {
    const o = parseOutput(run.stdout);
    assert.ok(o.lines.length > 5, "there is output to check");
    for (const l of o.lines) assert.ok(isCountsOnly(l), `not a counts-only line: ${JSON.stringify(l)}`);
  });

  test("neither the planted secret nor the planted command reaches the output", () => {
    const all = run.stdout + run.stderr;
    for (const s of LABELS.planted.must_not_appear_in_output) {
      assert.equal(all.includes(s), false, `output carries planted text ${JSON.stringify(s)}`);
    }
    assert.equal(all.includes(LABELS.planted.secret), false);
    assert.equal(all.includes(LABELS.planted.command), false);
    // The fixture really does carry them, or this test proved nothing.
    const fixtureText = Object.keys(LABELS.files).map((f) => readFixture(f)).join("\n");
    assert.ok(fixtureText.includes(LABELS.planted.secret), "fixture carries the secret");
    assert.ok(fixtureText.includes(LABELS.planted.command), "fixture carries the command");
  });

  test("the snapshot sees a planted write before it is trusted", () => {
    const probe = mkdtempSync(join(base, "probe-"));
    writeFileSync(join(probe, "a"), "x");
    const s0 = snapshot(probe);
    writeFileSync(join(probe, "a"), "y");
    assert.notEqual(snapshot(probe), s0, "a changed byte is seen");
    const s1 = snapshot(probe);
    mkdirSync(join(probe, ".stwin"));
    assert.notEqual(snapshot(probe), s1, "a new directory is seen");
  });

  test("HOME and the cwd are byte-for-byte unchanged after the run", () => {
    assert.equal(snapshot(home), homeBefore, "HOME changed");
    assert.equal(snapshot(cwd), cwdBefore, "cwd changed");
  });
});

describe("stwin audit with nothing to read", () => {
  test("no transcript directory is NOT_MEASURED, never a row of zeros", () => {
    const base = mkdtempSync(join(tmpdir(), "stwin-audit-empty-"));
    try {
      const home = join(base, "home");
      mkdirSync(home);
      const before = snapshot(base);
      const r = runAudit(home, base);
      assert.equal(r.status, 3, r.stdout + r.stderr);
      assert.match(r.stdout, /^NOT_MEASURED no transcript directory found$/m);
      assert.doesNotMatch(r.stdout, /^effects \d+$/m);
      for (const l of r.stdout.split("\n").filter(Boolean)) assert.ok(isCountsOnly(l), l);
      assert.equal(snapshot(base), before, "nothing was created");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

// Tokens are the fifth thing a mission spends, and the first one the runtime
// could display as a lie without anyone noticing.
//
// The whole product runs on someone else's model — in our runs and in every
// customer deployment — so token consumption is a governed resource, not
// telemetry. The trap is the display: `tok 0` and "nobody measured this" are
// indistinguishable on a dashboard, which is exactly how `$0` almost shipped
// before `costIsReported()` existed, and exactly how a budget dimension
// quietly stops being enforced while still being printed (CLAUDE.md rule 11 —
// `p.tokens || 0` is the `launches >= NaN` shape).
//
// So this file is written against the funnel, before the mechanism: a
// participant reports tokens through `stwin cost`, and `stwin status` /
// `stwin brief` — the surfaces a human and a model actually read — must show
// the number when it was measured and must refuse to show a number when it
// was not. If the meter exists but is not wired to the funnel, every test
// here goes red. That is the point of the file.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, cpSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran, refused } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Against a snapshot, not the working tree — same reasoning as chain-gates:
// this file spawns the CLI repeatedly, and a mutation campaign restoring files
// mid-run must not change the binary under a test in flight.
const SNAPSHOT = scratch("stwin-tokens-snap-");
for (const d of ["bin", "src", "hooks"]) cpSync(join(ROOT, d), join(SNAPSHOT, d), { recursive: true });
cpSync(join(ROOT, "package.json"), join(SNAPSHOT, "package.json"));
const CLI = join(SNAPSHOT, "bin", "stwin.js");

function scaffold() {
  const repo = scratch("stwin-tokens-");
  const keyHome = scratch("stwin-tokens-keys-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "work.txt"), "seed\n");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }], maxRepairs: 1,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
  }));
  spawnSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return { repo, keyHome };
}

function cli(s, args) {
  return ran("node", [CLI, ...args], {
    cwd: s.repo,
    env: { ...process.env, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keyHome },
  }, `stwin ${args.join(" ")}`);
}

const events = (s) =>
  readFileSync(join(s.repo, ".stwin", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

const mission = (s) => {
  const r = cli(s, ["start", "do a thing", "--budget-irreversible", "1", "--budget-usd", "200"]);
  assert.equal(r.status, 0, `harness failure — the mission did not start: ${r.stderr}`);
};

describe("a measured token count is displayed as a number", () => {
  test("cost accepts tokens and status shows their sum on the budget line", () => {
    const s = scaffold();
    mission(s);

    const r = cli(s, ["cost", "--usd", "3", "--tokens-in", "1200", "--tokens-out", "300"]);
    assert.equal(r.status, 0, `harness failure — a measured cost report was refused: ${r.stderr}`);

    // The distinguishing observable, stated per rule 4: a healthy meter prints
    // `tok 1,500` on the status budget line; an unwired one prints `tok —`
    // (or nothing). These cannot be confused with each other.
    const st = cli(s, ["status"]);
    assert.equal(st.status, 0, `harness failure — status: ${st.stderr}`);
    assert.match(st.stdout, /tok 1,500/,
      "status must show the measured token sum on the budget line — the meter exists but is not wired to the display");

    // And the ledger carries the measurement, so the display is derived, not
    // invented: the payload holds the split, not just the sum.
    const cost = events(s).find((e) => e.type === "BudgetConsumed");
    assert.ok(cost, "harness failure — no BudgetConsumed event on the ledger");
    assert.deepEqual(cost.payload.tokens, { input: 1200, output: 300, cachedInput: null },
      "the ledger must carry the measured split exactly as reported");
  });

  test("the brief shows TOKENS beside SPEND, because the model reads it unattended", () => {
    const s = scaffold();
    mission(s);
    cli(s, ["cost", "--usd", "3", "--tokens-in", "1200", "--tokens-out", "300"]);

    const b = cli(s, ["brief"]);
    assert.equal(b.status, 0, `harness failure — brief: ${b.stderr}`);
    assert.match(b.stdout, /TOKENS: 1,500/,
      "the brief is the surface a model reads with no human watching — the measurement must reach it");
  });
});

describe("a token count nobody measured is not zero", () => {
  test("a cost report without token flags makes status say unmeasured, never 0", () => {
    const s = scaffold();
    mission(s);

    const r = cli(s, ["cost", "--usd", "3"]);
    assert.equal(r.status, 0,
      `a usd-only report is legal — participants that cannot measure tokens exist: ${r.stderr}`);

    const st = cli(s, ["status"]);
    assert.match(st.stdout, /tok — \(1 unmeasured\)/,
      "an unmeasured report must be named on the status line, count included");
    assert.doesNotMatch(st.stdout, /tok 0\b/,
      "`tok 0` for an unmeasured mission is the exact lie this dimension exists to prevent");

    const b = cli(s, ["brief"]);
    assert.match(b.stdout, /TOKENS: —/,
      "the brief must not show a number nobody measured");
  });

  test("mixed reports show the measured sum and confess the unmeasured remainder", () => {
    const s = scaffold();
    mission(s);
    cli(s, ["cost", "--usd", "3", "--tokens-in", "1200", "--tokens-out", "300"]);
    cli(s, ["cost", "--usd", "2"]);

    const st = cli(s, ["status"]);
    assert.match(st.stdout, /tok 1,500\/5M \(\+1 unmeasured\)/,
      "a partially measured mission must show all three facts — the sum it knows, the ceiling it is under, and the count it does not know");
  });
});

describe("the token ceiling is enforced where every budget is — at minting", () => {
  test("a proposal past the token ceiling mints nothing", () => {
    const s = scaffold();
    const r0 = cli(s, ["start", "spend carefully", "--budget-irreversible", "1", "--budget-usd", "200",
                       "--budget-tokens", "1000"]);
    assert.equal(r0.status, 0, `harness failure — the mission did not start: ${r0.stderr}`);

    // Healthy first: under the ceiling, propose mints a live capability. This
    // is what makes the second half a difference rather than an absence.
    const healthy = cli(s, ["effect", "propose",
      JSON.stringify({ kind: "file.write", target: { path: "work.txt" }, idempotencyKey: "tok-k1" })]);
    assert.equal(healthy.status, 0, `harness failure — a healthy propose should succeed: ${healthy.stderr}`);
    assert.match(healthy.stdout, /"capability":\s*"cap_/,
      "harness failure — the healthy run must mint, or this test cannot see one being withheld");

    // Spend past the ceiling through the only funnel spend enters by.
    const spend = cli(s, ["cost", "--usd", "1", "--tokens-in", "900", "--tokens-out", "200"]);
    assert.equal(spend.status, 0, `harness failure — the measured report was refused: ${spend.stderr}`);

    const denied = cli(s, ["effect", "propose",
      JSON.stringify({ kind: "file.write", target: { path: "work.txt" }, idempotencyKey: "tok-k2" })]);
    const out = (denied.stdout || "") + (denied.stderr || "");
    assert.doesNotMatch(out, /"capability":\s*"cap_/,
      "a capability was minted for a mission past its token ceiling — the dimension is displayed but not enforced");
    assert.match(out, /budget exhausted/, "the refusal must name the budget");
    assert.match(out, /tokens 1,100\/1,000/, "the refusal must name the dimension with both numbers");

    const denial = events(s).filter((e) => e.type === "EffectDenied");
    assert.equal(denial.length, 1, "exactly one denial must be recorded on the ledger");
    assert.equal(denial[0].payload.rule, "budget", "the ledger must blame the budget, not policy");
  });
});

describe("a budget no number can enforce is refused at start", () => {
  // `--budget-tokens abc` used to declare a NaN ceiling: every `c.tokens >=
  // NaN` is false, so the cap silently did not exist — the exact
  // `launches >= NaN` shape from CLAUDE.md rule 11, at declaration time.
  // The same hole existed for --budget-usd and --budget-irreversible, and
  // --budget-wall crashed with a stack instead of refusing.
  for (const [flag, value] of [["--budget-usd", "abc"], ["--budget-tokens", "abc"],
                               ["--budget-irreversible", "abc"], ["--budget-wall", "abc"]]) {
    test(`start with ${flag} ${value} is refused with the flag named`, () => {
      const s = scaffold();
      const r = cli(s, ["start", "do a thing", flag, value]);
      refused(r, /budget/, `start with ${flag} ${value}`);
    });
  }
});

describe("a malformed measurement is refused, not coerced", () => {
  test("a non-numeric token count is refused with a reason", () => {
    const s = scaffold();
    mission(s);
    const before = events(s).length;

    const r = cli(s, ["cost", "--usd", "3", "--tokens-in", "abc", "--tokens-out", "300"]);
    refused(r, /tokens/, "cost with a non-numeric token count");
    assert.equal(events(s).length, before,
      "a refused report must not extend the ledger — refusal that appends is not refusal");
  });

  test("half a measurement is not a measurement — in without out is refused", () => {
    const s = scaffold();
    mission(s);
    const before = events(s).length;

    const r = cli(s, ["cost", "--usd", "3", "--tokens-in", "1200"]);
    refused(r, /tokens/, "cost with only --tokens-in");
    assert.equal(events(s).length, before,
      "a half-measured report must be refused, or the sum silently becomes the half that was typed");
  });

  test("a negative token count is refused", () => {
    const s = scaffold();
    mission(s);
    const before = events(s).length;

    const r = cli(s, ["cost", "--usd", "3", "--tokens-in", "-5", "--tokens-out", "300"]);
    refused(r, /tokens/, "cost with a negative token count");
    assert.equal(events(s).length, before, "a refused report must not extend the ledger");
  });
});

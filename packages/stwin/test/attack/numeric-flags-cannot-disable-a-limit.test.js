// 20-r — a numeric flag with no value did not fail, it removed the limit.
//
//     bin/stwin.js:781-783
//       stallMs:     Number(flag("stall-ms",     600000)),
//       maxLaunches: Number(flag("max-launches", 12)),
//       pollMs:      Number(flag("poll-ms",      120)),
//
// `flag()` returns `argv[i + 1]`, which is `undefined` when the flag is the last
// argument. `Number(undefined)` is `NaN`, and **every** comparison against NaN
// is `false`:
//
//     launches >= NaN            -> false   the launch cap never fires
//     Date.now() - last > NaN    -> false   a stalled participant is never killed
//
// The limit does not fail loudly. It ceases to exist. Measured, with a nominal
// cap of 12 and a six-second wall-clock budget:
//
//     launches recorded in ledger: 13
//     'launch cap reached' in ledger: 0
//     stop reason: ABANDONED — budget exhausted     (after exactly 6s)
//
// So it is not non-terminating, which is how it was first recorded. It is
// bounded only by the *wall-clock budget* — eight hours by default — and every
// other guarantee that depends on the cap is gone for that window. This is the
// mirror image of `20-q`, which crashed loudly on the identical shape and was
// therefore found and fixed within the hour.
//
// ── THREE-CASE OBSERVABLE ────────────────────────────────────────────────────
//
// The value is LEDGER STATE, never the exit code (R10) — an exit code cannot
// tell these apart, because the defect exits 7 (ABANDONED on budget) and a
// crash exits 1 and the healthy refusal exits 1 too:
//
//     (number of `launch` decisions in the ledger,
//      is there a `launch cap reached` decision,
//      does stderr name the offending flag and say why,
//      stack trace)
//
//   defect   (13,  no,  no,  no)     -> the cap was absent; budget stopped it
//   crash    (0,   no,  no,  YES)
//   healthy  (0,   no,  yes, no)     -> refused before anything launched
//
// And the positive control below is the load-bearing half: with a real value the
// cap must still *fire*, observable as exactly N launches plus the
// `launch cap reached` decision. A fix that refused every value would satisfy
// every negative case above while removing the limit just as thoroughly.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/**
 * A mission whose participant exits 0 having done nothing, so the supervisor
 * relaunches it forever unless a limit stops it. That is the condition under
 * which a missing cap is observable at all.
 */
function scaffold() {
  const repo = mkdtempSync(join(tmpdir(), "stwin-numflag-"));
  const keys = mkdtempSync(join(tmpdir(), "stwin-numflag-keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");

  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3,
  }));
  writeFileSync(join(repo, "stwin.policy.json"),
    JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
  writeFileSync(join(repo, "turn.js"), "process.exit(0)\n");
  g("add", "-A"); g("commit", "-q", "-m", "init");

  const env = scrubbedStwinEnv();
  env.STWIN_REPO = repo;
  env.STWIN_KEY_HOME = keys;

  const m = {
    repo, env,
    run: (...extra) => ran("node",
      [CLI, "run", "--failover", "script", "--script", join(repo, "turn.js"), ...extra],
      { cwd: repo, encoding: "utf8", env, timeout: 120000, stdio: ["ignore", "pipe", "pipe"] }, "stwin run"),
    events: () => readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
      .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };
  // A short wall clock so the *other* bound cannot make this test slow, and so
  // the defect's real terminator is visible rather than hypothetical.
  must("node", [CLI, "start", "g", "--budget-wall", "20s"], { cwd: repo, env, stdio: "ignore" },
    { what: "stwin start" });

  m.launches = () => m.events().filter((e) => e.type === "SupervisorDecision" && e.payload.action === "launch").length;
  m.capFired = () => m.events().some((e) => e.type === "SupervisorDecision"
    && /launch cap reached/.test(e.payload.reason || ""));
  return m;
}

describe("a numeric flag cannot silently remove the limit it names", () => {
  test("`--max-launches` with no value is refused before anything is launched", () => {
    const m = scaffold();
    try {
      const r = m.run("--max-launches");
      const out = (r.stdout || "") + (r.stderr || "");

      // ── the state observable ──
      assert.equal(m.launches(), 0,
        `a run with an unparseable cap launched ${m.launches()} participants; ` +
        "the cap was NaN, so `launches >= NaN` was false and it never fired");

      // ── and it said why, rather than crashing ──
      assert.doesNotMatch(out, /TypeError|ReferenceError|\n\s+at /,
        `this is a crash, not a refusal:\n${out.slice(0, 600)}`);
      assert.match(out, /--max-launches/, "the refusal must name the flag it refused");
      assert.notEqual(r.status, 0, "corroboration only — the state above is the evidence");
    } finally { m.cleanup(); }
  });

  test("`--stall-ms` with no value is refused too — the same shape, the same harm", () => {
    const m = scaffold();
    try {
      const r = m.run("--stall-ms");
      const out = (r.stdout || "") + (r.stderr || "");

      assert.equal(m.launches(), 0, "a run with an unparseable stall timeout launched anyway");
      assert.doesNotMatch(out, /TypeError|ReferenceError|\n\s+at /, `this is a crash:\n${out.slice(0, 600)}`);
      assert.match(out, /--stall-ms/, "the refusal must name the flag it refused");
    } finally { m.cleanup(); }
  });

  test("a non-numeric value is refused as well as a missing one", () => {
    const m = scaffold();
    try {
      const r = m.run("--max-launches", "twelve");
      assert.equal(m.launches(), 0, "`twelve` is NaN and removed the cap just as an absent value did");
      assert.match((r.stdout || "") + (r.stderr || ""), /--max-launches/);
    } finally { m.cleanup(); }
  });

  test("zero and negative caps are refused, not treated as unlimited", () => {
    const m = scaffold();
    try {
      const r = m.run("--max-launches", "-1");
      assert.equal(m.launches(), 0, "a negative cap must not run");
      assert.match((r.stdout || "") + (r.stderr || ""), /--max-launches/);
    } finally { m.cleanup(); }
  });

  // ── The load-bearing half ────────────────────────────────────────────────
  //
  // Every test above is satisfied by a runtime that refuses to run at all. This
  // is the one that says the limit still *works*, and its observable is the
  // ledger: exactly N launches, and the cap's own decision recorded.
  test("a real cap still fires, and fires at the number it was given", () => {
    const m = scaffold();
    try {
      // `--inert-limit 99` keeps THIS test about the launch cap. The scaffold's
      // participant exits 0 having done nothing, which is now also the inert
      // condition (an attempt that declares no effect and moves no HEAD cannot
      // change the next verdict — src/supervise.js), and that rule would stop
      // the run at 2 before the cap could fire. Two stoppers, one fixture: the
      // one under test has to be the one that fires, or this becomes a test that
      // passes for a reason it did not name.
      m.run("--max-launches", "3", "--poll-ms", "20", "--inert-limit", "99");

      assert.equal(m.launches(), 3,
        `the cap must stop the run at exactly 3 launches, got ${m.launches()}`);
      assert.equal(m.capFired(), true,
        "the ledger must record that the launch cap is what stopped the mission, " +
        "distinguishable from an unrelated ABANDONED");
    } finally { m.cleanup(); }
  });

  test("a real stall timeout is still accepted", () => {
    const m = scaffold();
    try {
      m.run("--max-launches", "2", "--stall-ms", "5000", "--poll-ms", "20");
      assert.equal(m.launches(), 2, "a valid --stall-ms must not prevent the run");
    } finally { m.cleanup(); }
  });
});

describe("the wait bound is operable, like every other bound", () => {
  // `--max-wait-ms` did not exist. `--stall-ms`, `--max-launches`,
  // `--futile-limit`, `--inert-limit` and `--poll-ms` all did — so the ONE bound
  // deciding how long an unattended mission sits idle waiting for a human was
  // the only one an operator could not set. Found by watching a live mission
  // print `waiting up to 3600s` with the work already committed and verified.
  test("a valid --max-wait-ms is accepted and the run still bounds itself", () => {
    const m = scaffold();
    try {
      m.run("--max-launches", "2", "--max-wait-ms", "1000", "--poll-ms", "20", "--inert-limit", "99");
      assert.equal(m.launches(), 2, "a valid --max-wait-ms must not prevent the run");
    } finally { m.cleanup(); }
  });

  test("and it refuses the values that would delete the bound rather than fail it", () => {
    // Same family, same R11 shape: `Date.now() < until` with a NaN bound is
    // false forever, which does not shorten the wait — it removes it.
    for (const bad of ["", "soon", "-1", "1e", "3_000"]) {
      const m = scaffold();
      try {
        const r = m.run("--max-wait-ms", bad, "--max-launches", "2", "--poll-ms", "20");
        const out = r.stdout + r.stderr;
        assert.match(out, /max-wait-ms/,
          `--max-wait-ms ${JSON.stringify(bad)} must be refused by name, got:\n${out.slice(0, 300)}`);
        assert.equal(m.launches(), 0, "a refused flag must stop the run before it launches anything");
      } finally { m.cleanup(); }
    }
  });
});

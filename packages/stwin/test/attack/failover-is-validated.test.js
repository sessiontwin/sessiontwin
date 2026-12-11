// D0.1 — an unknown `--failover` name was silently coerced to the script adapter.
//
//     bin/stwin.js:644
//       failover: (flag("failover", s0.participant || "script")).split(","),
//
// The name was taken verbatim and never checked against the adapters that exist.
// `ParticipantRegistry.order()` filters the preferred list against the known ids
// (src/participant.js:110) — so an unknown name is not rejected, it is *dropped*,
// and the remaining declaration order begins with `script`. The script adapter
// with no `--script` runs `node` with an empty argument, which at EOF on stdin
// exits 0. Exit 0 folds as a clean handover rather than a crash, and the mission
// reports COMPLETE · VERIFIED having run nothing:
//
//     $ stwin run --failover claude-opus-4-5
//       ▶ launch                 attempt 1 · script
//       · participant-finished   exit 0 · script
//       ✓ COMPLETE — verified, 1 participant launch(es)
//
// Two triggers, both reproduced. A typo in a model name is the obvious one. The
// worse one needs no typo at all: `stwin start` records `--as` defaulting to
// `claude-opus-5` (bin/stwin.js:157), which is *also* not a registered adapter,
// so the README quickstart — `stwin start` then a bare `stwin run` — takes the
// same path. That is recorded separately as `1-e`.
//
// ── The three-case observable ─────────────────────────────────────────────────
//
// The value asserted on is the tuple
//
//     (exit code, does stderr name the unknown id AND list the valid ones,
//      does the output carry a stack trace, was a supervisor launch recorded)
//
//   defect   (pre-fix, and on revert):  (0,   no,  no,  YES — launched as `script`)
//   crash    (a throw on the same path): (≠0,  no,  YES, no)
//   healthy  (post-fix):                 (1,   yes, no,  no)
//
// All three differ in at least two components, so no one of them can be mistaken
// for another. The launch observable is what separates "refused before doing
// anything" from "coerced and ran the wrong participant": a coerced run appends
// `SupervisorDecision{action:"launch"}` to the ledger, a refusal appends nothing.
// The stack-trace check is what separates a refusal from a crash — the defect
// this repository has now written into its own guards twice (V1, and 20-p's
// first version).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ParticipantRegistry } from "../../src/participant.js";
import { spawnSync } from "node:child_process";
import { must, ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/** Every adapter id that ships in the default registry. */
const KNOWN = ["script", "claude-code", "codex", "gemini-cli"];

/**
 * A repository with a mission already started.
 *
 * The outcome is false at second zero and stays false: a contract already true
 * when the mission starts is refused by `start` itself (D0.3), so it cannot be
 * used to reach the state this file is about. That is fine here — the guard
 * under test refuses *before* the supervisor runs, so the contract never gets
 * evaluated on this path. `launches()` is what proves it, not the verdict.
 */
function scaffold({ as = null } = {}) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-failover-"));
  const keys = mkdtempSync(join(tmpdir(), "stwin-failover-keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");

  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "tests", run: "test -f done.txt", expect: { exit: 0 } }], maxRepairs: 1,
  }));
  writeFileSync(join(repo, "stwin.policy.json"),
    JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
  g("add", "-A"); g("commit", "-q", "-m", "init");

  // Strip every ambient STWIN_* rather than inheriting it: N5 is the landmine
  // where an inherited STWIN_REPO reaches an `rm -rf`, and an inherited
  // STWIN_KEY_HOME would mint into the operator's real key store (N6).
  const env = scrubbedStwinEnv();
  env.STWIN_REPO = repo;
  env.STWIN_KEY_HOME = keys;

  const m = {
    repo, env,
    cli: (...args) => ran("node", [CLI, ...args],
      { cwd: repo, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }, `stwin ${args.join(" ")}`),
    events: () => (existsSync(join(repo, ".stwin", "events.jsonl"))
      ? readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
        .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : []),
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };

  const startArgs = ["start", "eliminate deprecated datetime.utcnow() across the codebase"];
  if (as) startArgs.push("--as", as);
  must("node", [CLI, ...startArgs], { cwd: repo, env, stdio: "ignore" }, { what: "stwin start" });
  return m;
}

const launches = (m) =>
  m.events().filter((e) => e.type === "SupervisorDecision" && e.payload.action === "launch");
const completions = (m) => m.events().filter((e) => e.type === "MissionCompleted");

/**
 * A refusal names what it refused and why, and is not a crash.
 *
 * `assert.notEqual(r.status, 0)` alone is not evidence of a refusal anywhere in
 * this suite — a TypeError also exits nonzero. This is the `refusedWith()` shape
 * FINDINGS.md names as the standard after 20-p's first guard was defeated by
 * exactly that confusion.
 */
function refusedWith(r, patterns, what) {
  const out = (r.stdout || "") + (r.stderr || "");
  assert.doesNotMatch(out, /TypeError|ReferenceError|Cannot read properties|\n\s+at /,
    `${what}: this is a crash, not a refusal:\n${out.slice(0, 700)}`);
  assert.notEqual(r.status, 0, `${what}: expected a refusal, got exit 0\n${out.slice(0, 500)}`);
  for (const p of patterns) {
    assert.match(out, p, `${what}: the refusal must say why — missing ${p}\n${out.slice(0, 500)}`);
  }
}

describe("an unknown --failover name is refused, not coerced to the script adapter", () => {
  test("the typo case: a model name that is not wired refuses and launches nothing", () => {
    const m = scaffold({ as: "script" });
    try {
      const r = m.cli("run", "--failover", "claude-opus-4-5");

      refusedWith(r, [/claude-opus-4-5/, /script/, /claude-code/, /codex/, /gemini-cli/],
        "run with an unwired model name");

      // The component that separates "refused" from "coerced and ran `script`".
      // Before the fix this was 1, and the participant on it was `script`.
      assert.deepEqual(launches(m), [],
        "a participant was launched for a name the operator never asked for");
      assert.deepEqual(completions(m), [],
        "the mission reported COMPLETE having run nothing the operator asked for");
    } finally { m.cleanup(); }
  });

  test("one unknown name in a list of known ones still refuses — it fails closed", () => {
    const m = scaffold({ as: "script" });
    try {
      const r = m.cli("run", "--failover", "codex,not-a-real-adapter");

      refusedWith(r, [/not-a-real-adapter/], "run with one bad name among good ones");
      assert.deepEqual(launches(m), [],
        "an unknown name anywhere in the failover list must stop the run, not be skipped");
    } finally { m.cleanup(); }
  });

  test("the refusal names every valid adapter, so the operator can correct the typo", () => {
    const m = scaffold({ as: "script" });
    try {
      const out = ((r) => (r.stdout || "") + (r.stderr || ""))(m.cli("run", "--failover", "gpt-5"));
      for (const id of KNOWN) {
        assert.match(out, new RegExp(id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
          `the refusal must list ${id} — an operator who cannot see the valid names cannot fix the typo`);
      }
    } finally { m.cleanup(); }
  });

  // The other side. Refusing everything would satisfy every test above while
  // making the runtime impossible to run at all, which is worse than the defect.
  test("a known adapter is still accepted and still reaches the supervisor", () => {
    const m = scaffold({ as: "script" });
    try {
      const script = join(m.repo, "turn.js");
      writeFileSync(script, "process.exit(0)\n");
      m.cli("run", "--failover", "script", "--script", script);

      assert.equal(launches(m).length > 0, true,
        "a valid failover name must still launch — the guard must reject unknown names, not all names");
      assert.equal(launches(m)[0].payload.participant, "script",
        "and it must launch the adapter that was actually asked for");
    } finally { m.cleanup(); }
  });

  test("`--failover` naming the same adapter the mission started with is accepted", () => {
    const m = scaffold({ as: "codex" });
    try {
      const r = m.cli("run", "--failover", "codex");
      const out = (r.stdout || "") + (r.stderr || "");
      assert.doesNotMatch(out, /unknown participant/,
        `codex is a registered adapter and must not be refused as unknown:\n${out.slice(0, 400)}`);
    } finally { m.cleanup(); }
  });
});

// ── 1-e: the default path, which needs no typo ───────────────────────────────
//
// `stwin run` with no `--failover` defaults the list to the mission's recorded
// participant, and refuses when that name is not a registered adapter. That
// refusal is the whole point of this file: before it, the README quickstart
// coerced to `script` and reported COMPLETE · VERIFIED in six seconds over work
// no model had done.
//
// RE-ANCHORED 2026-09-18. `stwin start` used to DEFAULT the recorded
// participant to `claude-opus-5`, a model name that is not an adapter id — so
// the refusal below fired on the founder's own path with no typo at all, and
// `stwin run` was unusable without `--failover`. Measured end to end on a
// scratch repository: init → start → run → "✗ unknown participant
// claude-opus-5". Every harness here passes `--failover` explicitly, which is
// why nobody had executed the default.
//
// The default is now `claude-code`, an adapter that exists. The property this
// test exists for is unchanged and is asserted below with an EXPLICIT
// non-adapter name; the test beneath it pins the default itself, so the two
// halves cannot drift back together.

describe("the mission's own recorded participant is validated too", () => {
  test("a bare `stwin run` on a mission whose participant is not an adapter refuses", () => {
    const m = scaffold({ as: "claude-opus-5" });      // a model name, not an adapter
    try {
      const started = m.events().filter((e) => e.type === "LeaseAcquired");
      assert.equal(started[0].payload.participant, "claude-opus-5",
        "harness failure — the explicit `--as` did not reach the ledger");

      const r = m.cli("run");

      refusedWith(r, [/claude-opus-5/], "bare run on a mission with an unwired participant");
      assert.deepEqual(launches(m), [],
        "the README quickstart coerced to `script` and reported COMPLETE · VERIFIED in six seconds");
      assert.deepEqual(completions(m), [], "and it must not complete");
    } finally { m.cleanup(); }
  });

  test("and the DEFAULT participant is an adapter that exists, so the founder's own path can run", () => {
    /* The other half of the same defect: a refusal that is right, reached by a
     * default that is wrong. Read from the registry rather than compared to a
     * literal, so renaming the adapter moves both at once or fails here. */
    const m = scaffold();                              // no --as at all
    try {
      const started = m.events().filter((e) => e.type === "LeaseAcquired");
      const recorded = started[0].payload.participant;
      const known = ParticipantRegistry.load(m.repo).ids();
      assert.ok(known.includes(recorded),
        `stwin start records "${recorded}" as the participant, and no adapter serves it — `
        + `\`stwin run\` refuses the founder's own path. Known: ${known.join(", ")}`);
      assert.notEqual(recorded, "script",
        "the default must not be the demo's scripted participant — that is the coercion this file exists to refuse");
    } finally { m.cleanup(); }
  });
});

// ── 20-q — the flag that was a stack trace ───────────────────────────────────
//
// `--failover` as the last argument read `argv[i + 1]` as `undefined` and called
// `.split(",")` on it:
//
//     TypeError: Cannot read properties of undefined (reading 'split')
//         at Object.cmdRun [as run] (bin/stwin.js:644:62)
//
// It was fixed in `48e1549` alongside D0.1, because the new validation had to
// handle the value at all in order to check it — and then **nothing guarded it**.
// The E0 sweep found the fix present and the guard absent, which is this
// repository's signature defect: a correct mechanism nothing is connected to.
//
// THREE-CASE OBSERVABLE. The value is the tuple
//     (exit code, does stderr name the missing value and show usage,
//      does the output carry a stack trace, was a supervisor launch recorded)
//
//   defect   (pre-fix):  (1, no,  YES — TypeError + `at`, no)
//   ran anyway:          (0, no,  no,  launched)
//   healthy:             (1, yes, no,  no)
//
// The defect here *is* a crash, so the stack-trace check is not belt-and-braces
// — it is the only thing separating the fixed case from the broken one. A bare
// `notEqual(status, 0)` passes on both.

describe("a flag given without a value is refused, not a stack trace", () => {
  test("`--failover` as the last argument names the missing value", () => {
    const m = scaffold({ as: "script" });
    try {
      const r = m.cli("run", "--failover");

      refusedWith(r, [/--failover needs a value/, /usage: stwin run --failover/],
        "run with --failover and no value");
      assert.deepEqual(launches(m), [],
        "a flag with no value must stop the run before anything is launched");
      assert.deepEqual(completions(m), []);
    } finally { m.cleanup(); }
  });

  test("the refusal still lists the valid participants, so it is actionable", () => {
    const m = scaffold({ as: "script" });
    try {
      const r = m.cli("run", "--failover");
      const out = (r.stdout || "") + (r.stderr || "");
      for (const id of KNOWN) {
        assert.match(out, new RegExp(id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
          `the refusal must list ${id} — an operator who cannot see the valid names cannot fix the invocation`);
      }
    } finally { m.cleanup(); }
  });
});

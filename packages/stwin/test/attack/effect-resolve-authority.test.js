// Finding 8-a — a capability was only checked when it was offered.
//
// `stwin effect resolve <id>` read:
//
//     const token = i >= 0 ? argv[i + 1] : process.env.STWIN_CAPABILITY;
//     if (token) { …verify it… }
//     else if (ef.status !== "STARTED") die(…)
//
// so presenting no capability at all skipped verification entirely and any
// STARTED effect could be given an outcome by anybody. The comment above that
// block says an outcome may only be recorded by whoever held the authorisation —
// which was true of the branch that ran when a token was supplied, and of nothing
// else. Withholding the credential was the way past the check.
//
// Decomposed from finding 8-a, which bundled two defects:
//   8-a-i  — resolve requires no capability when none is offered  (this file)
//   8-a-ii — a settled effect can be resolved again, rewriting its outcome
//
// Both are reproducible on their own, so both are guarded on their own.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, cpSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran, refused } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// A snapshot, not the working tree — see N2 in FINDINGS.md.
const SNAPSHOT = scratch("stwin-resolve-snap-");
for (const d of ["bin", "src", "hooks"]) cpSync(join(ROOT, d), join(SNAPSHOT, d), { recursive: true });
cpSync(join(ROOT, "package.json"), join(SNAPSHOT, "package.json"));  // "type":"module" — Node 18 does not guess
const CLI = join(SNAPSHOT, "bin", "stwin.js");

function scaffold() {
  const repo = scratch("stwin-resolve-");
  const keyHome = scratch("stwin-resolve-keys-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "work.txt"), "seed\n");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    // `run: "true"` here was a contract already satisfied at second zero, which
    // `stwin start` now refuses (D0.3). This scaffold only needs a mission to
    // exist, so the outcome is one that is simply false and stays false.
    outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }], maxRepairs: 1,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
  }));
  spawnSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return { repo, keyHome, cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keyHome, { recursive: true, force: true }); } };
}

/** Run the CLI, insisting it started and exited rather than dying on a signal.
 *  The assertions here are about exit codes and about events on disk, so a CLI
 *  that never ran must not be able to look like a CLI that refused. */
function cli(s, args, extraEnv = {}) {
  return ran("node", [CLI, ...args], {
    cwd: s.repo,
    env: { ...process.env, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keyHome, ...extraEnv },
  }, `stwin ${args.slice(0, 2).join(" ")}`);
}

const events = (s) =>
  readFileSync(join(s.repo, ".stwin", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

/** Every recorded outcome for one effect, in ledger order. This is the count that
 *  separates "refused" from "recorded": a refusal leaves it empty, and the defect
 *  left it holding an outcome nobody was authorised to record. */
const resolutionsOf = (s, id) =>
  events(s).filter((e) => e.type === "EffectResolved" && e.payload.id === id).map((e) => e.payload.outcome);

/** Start a mission and get one effect into STARTED, returning its id and the real
 *  capability the runtime minted for it. */
function startedEffect(s, key = "k1") {
  const r0 = cli(s, ["start", "do a thing"]);
  assert.equal(r0.status, 0, `harness failure — the mission did not start: ${r0.stderr}`);
  const r = cli(s, ["effect", "propose",
    JSON.stringify({ kind: "file.write", target: { path: "work.txt" }, idempotencyKey: key })]);
  assert.equal(r.status, 0, `harness failure — propose should be allowed by this policy: ${r.stderr}`);
  const { id, capability } = JSON.parse(r.stdout);
  assert.ok(id && capability, `harness failure — propose printed no id/capability: ${r.stdout}`);
  return { id, capability };
}

describe("an outcome may only be recorded by whoever held the authorisation", () => {
  test("resolve with no capability at all is refused", () => {
    const s = scaffold();
    try {
      const { id } = startedEffect(s);

      // No --capability, and no STWIN_CAPABILITY in the environment. This is the
      // whole exploit: the check was inside `if (token)`.
      const r = cli(s, ["effect", "resolve", id], { STWIN_CAPABILITY: "" });

      // Both halves are needed and neither is enough. A crash inside `resolve`
      // also exits nonzero and also records nothing, so the empty resolution set
      // does not separate "refused" from "fell over" — only the named reason
      // does. Before this, healthy and crashed were the same observable here.
      refused(r, /cannot be resolved without the capability/, "an unauthenticated resolve");
      assert.deepEqual(resolutionsOf(s, id), [],
        "an outcome was recorded for an effect by a caller that presented no capability");
    } finally { s.cleanup(); }
  });

  test("resolve with the real capability still works", () => {
    const s = scaffold();
    try {
      const { id, capability } = startedEffect(s);

      // The other side of the same coin. Without this, the test above passes just
      // as well if `resolve` were broken for everybody — which is the shape of
      // vacuous guard this repository has shipped three times.
      const r = cli(s, ["effect", "resolve", id, "--capability", capability]);

      assert.equal(r.status, 0, `the authorised path must still resolve: ${r.stderr}`);
      assert.deepEqual(resolutionsOf(s, id), ["COMMITTED"],
        "the authorised resolve must record exactly one outcome");
    } finally { s.cleanup(); }
  });

  test("a forged capability is refused, and the refusal is in the ledger", () => {
    const s = scaffold();
    try {
      const { id } = startedEffect(s);

      const r = cli(s, ["effect", "resolve", id, "--capability", `cap_local.${id}.9999999999999.` + "0".repeat(32)]);

      assert.notEqual(r.status, 0, "a capability with a bad signature must be refused");
      assert.deepEqual(resolutionsOf(s, id), [], "a forged capability recorded an outcome");
      // The README's claim is that every refusal names the guard that refused it,
      // in the ledger, forever. A refusal that leaves no trace is not auditable.
      assert.ok(events(s).some((e) => e.type === "CapabilityRejected" && e.payload.id === id),
        "the refusal left no CapabilityRejected in the ledger");
    } finally { s.cleanup(); }
  });

  test("a settled effect cannot be resolved again", () => {
    const s = scaffold();
    try {
      const { id, capability } = startedEffect(s);

      const first = cli(s, ["effect", "resolve", id, "--capability", capability]);
      assert.equal(first.status, 0, `harness failure — the first resolve must succeed: ${first.stderr}`);
      assert.deepEqual(resolutionsOf(s, id), ["COMMITTED"],
        "harness failure — the first resolve must record COMMITTED for this test to mean anything");

      // The effect landed. Now change the world so the probe would read
      // differently, and present the same still-valid capability again. The
      // capability check passes — it is the same token, for the same effect — and
      // nothing else stopped a second outcome being appended.
      unlinkSync(join(s.repo, "work.txt"));
      const second = cli(s, ["effect", "resolve", id, "--capability", capability]);

      // `["COMMITTED"]` is also what a crash leaves behind, so on its own it
      // could not tell the fix from a `resolve` that threw before appending.
      refused(second, /is already COMMITTED/, "a second resolve of a settled effect");
      assert.deepEqual(resolutionsOf(s, id), ["COMMITTED"],
        "a settled effect was resolved again — the ledger now holds two outcomes for one effect");
    } finally { s.cleanup(); }
  });

  test("an effect that landed cannot be rewritten to FAILED", () => {
    const s = scaffold();
    try {
      const { id, capability } = startedEffect(s);
      cli(s, ["effect", "resolve", id, "--capability", capability]);

      // The same attack, stated as the thing that matters: what the runtime
      // *believes* afterwards. `src/state.js:111` sets `ef.status = p.outcome`
      // unconditionally, so the last EffectResolved wins and an effect that
      // genuinely committed is remembered as having failed. The hash chain does
      // not help: this is a legitimate append that lies.
      unlinkSync(join(s.repo, "work.txt"));
      cli(s, ["effect", "resolve", id, "--capability", capability]);

      const st = cli(s, ["status"]);
      assert.equal(st.status, 0, `harness failure — status: ${st.stderr}`);
      assert.match(st.stdout, /1 committed/,
        `the runtime forgot that a committed effect committed:\n${st.stdout}`);
    } finally { s.cleanup(); }
  });

  test("the environment variable is honoured, so the flag is not the only way in", () => {
    const s = scaffold();
    try {
      const { id, capability } = startedEffect(s);

      // `STWIN_CAPABILITY` is the documented alternative to the flag. If the fix
      // had required the flag specifically, this would be a refusal — and the
      // supervised path that uses the variable would have quietly stopped
      // resolving anything.
      const r = cli(s, ["effect", "resolve", id], { STWIN_CAPABILITY: capability });

      assert.equal(r.status, 0, `the capability may be presented by environment: ${r.stderr}`);
      assert.deepEqual(resolutionsOf(s, id), ["COMMITTED"]);
    } finally { s.cleanup(); }
  });
});

// G0.3 — `stwin verify` printed a claim about a check it had not run.
//
//     bin/stwin.js (before the fix)
//       if (r.note) console.log(r.note);
//       else console.log(`verified on a clean checkout by ${asWho} — not by ${s.participant}`);
//
// `verify()` refuses executor-verifies-self only when the contract opts in —
// `contract.independence === "required"` (src/verify.js:153). On a contract that
// omits the key there is no `note`, so the `else` branch ran and announced
// independence regardless. With the participant on record as `script`:
//
//     $ stwin verify --as script
//       verified on a clean checkout by script — not by script      exit 0
//
// An assertion of non-identity between two identical strings, printed for a check
// that never executed. This is the R11 shape in its reporting half: the reader
// cannot distinguish "checked, and the verifier was independent" from "never
// checked". A claim that survives the removal of its check is not a claim.
//
// `stwin init` writes `independence: "required"` (src/init.js:103), so the
// documented onboarding path lands in the refusal and never saw this. The exposed
// surface is a hand-written contract that omits the key — which the CLI accepts.
//
// ── THREE-CASE OBSERVABLE ────────────────────────────────────────────────────
//
// The value is the claim string on stdout, never the exit code (R10): case A and
// case C both exit 5 here, because the contract is false at HEAD in both. The
// exit code cannot tell them apart; the sentence can.
//
//     (does stdout claim "— not by <executor>",
//      does stdout say independence was not checked,
//      is the verdict refused outright)
//
//   A  verifier ≠ executor, no independence key   -> (YES, no,  no)   claim is true
//   B  verifier = executor, independence required -> (no,  no,  YES)  refused upstream
//   C  verifier = executor, no independence key   -> (no,  YES, no)   the defect's case
//
//   defect at C: (YES, no, no) — identical to A, on a run where nothing was checked.
//
// Case A is the load-bearing positive control. A "fix" that simply deleted the
// sentence would satisfy C and B and silently drop the true claim at A.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must } from "../helpers/spawn.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

const POLICY = { rules: [], defaults: { unclassified: "REQUIRE_APPROVAL" } };

/** A mission whose contract is false at HEAD, with independence opt-in controlled. */
function mission(independence) {
  const dir = mkdtempSync(join(tmpdir(), "stwin-g03-"));
  const contract = {
    version: 1,
    constraints: [],
    invariants: [],
    // False at HEAD: nothing has created done.txt. Keeps `stwin start` from
    // refusing the mission as already-satisfied (D0.3).
    outcomes: [{ id: "ok", run: "test -f done.txt" }],
    maxRepairs: 3,
    ...(independence ? { independence: "required" } : {}),
  };
  writeFileSync(join(dir, "contract.json"), JSON.stringify(contract));
  writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify(POLICY));

  const git = (...a) => must("git", a, { cwd: dir }, { what: `git ${a[0]}` });
  git("init", "-q", ".");
  git("config", "user.email", "t@t.t");
  git("config", "user.name", "t");
  git("add", "-A");
  git("commit", "-qm", "init");

  must("node", [CLI, "start", "a real goal", "--as", "script"], { cwd: dir },
       { what: "stwin start" });
  return dir;
}

/** `stwin verify` exits 5 on a failing contract; that is expected, not a harness fault. */
function verifyAs(dir, who) {
  const r = spawnSync("node", [CLI, "verify", "--as", who], { cwd: dir, encoding: "utf8" });
  assert.equal(r.error, undefined, `harness failure — stwin verify did not start: ${r.error?.message}`);
  assert.ok(r.status === 0 || r.status === 5,
    `harness failure, not a product failure — stwin verify exited ${r.status}\n${(r.stderr || "").slice(0, 500)}`);
  // Strip ANSI so the assertions are about the sentence, not the colouring (R9).
  return ((r.stdout || "") + (r.stderr || "")).replace(/\[[0-9;]*m/g, "");
}

describe("stwin verify may not claim an independence it did not check", () => {
  test("A — verifier is not the executor: the claim is made, and it is true", () => {
    const dir = mission(false);
    try {
      const out = verifyAs(dir, "someone-else");
      assert.match(out, /not by script/,
        "the true independence claim must survive — a fix that deletes the sentence " +
        "satisfies every negative case while dropping the real one");
      assert.doesNotMatch(out, /independence was not checked/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("B — verifier is the executor and the contract requires independence: refused", () => {
    const dir = mission(true);
    try {
      const out = verifyAs(dir, "script");
      assert.match(out, /may not grade its own work/,
        "an opted-in contract must still refuse upstream, in verify() itself");
      assert.doesNotMatch(out, /not by script/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("C — verifier is the executor and nothing required independence: says so, claims nothing", () => {
    const dir = mission(false);
    try {
      const out = verifyAs(dir, "script");
      assert.doesNotMatch(out, /not by script/,
        "this is the defect: 'by script — not by script' asserts non-identity " +
        "between two identical strings, for a check that never ran");
      assert.match(out, /independence was not checked/,
        "the reader must be able to tell an unchecked run from an independent one");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// Finding 20-p — `stwin preauth revoke` reported success without revoking anything.
//
//     if (argv[0] === "revoke") {
//       log.append("PreauthorizationRevoked", { id: argv[1] }, "human");
//       return console.log(`  ${C.yellow("revoked")} ${argv[1]}\n`);
//     }
//
// No validation of any kind, on the one command whose entire job is to withdraw
// authority. Two harms, both reproduced:
//
//   (a) with no id at all it appends `PreauthorizationRevoked {}` attributed to
//       **human** — the actor that means "a person decided this" — prints
//       "revoked undefined", and exits 0. A human-attributed event with an empty
//       payload is a forged decision with no subject.
//
//   (b) with a typo'd id it prints `revoked env_TYPO_NOT_A_REAL_ID` and exits 0,
//       while `stwin preauth list` still shows the real envelope as **live**:
//
//         revoked env_TYPO_NOT_A_REAL_ID
//         env_807bf3b2  live  {"kind":{"eq":"deploy"}}  0/∞ used
//
//       The operator has been told they withdrew a pre-authorisation they did not
//       withdraw, and the envelope keeps authorising effects overnight. That is the
//       authority defect: the failure is silent and the report is green.
//
// The distinguishing observable throughout is what `preauth list` says about the
// envelope afterwards — `live` or `revoked` — paired with the exit code, so
// "refused" can never be confused with "succeeded but did nothing".

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, ran } from "../helpers/spawn.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/** A mission with one live envelope covering `deploy`. */
function withEnvelope() {
  const repo = mkdtempSync(join(tmpdir(), "stwin-revoke-"));
  const keys = mkdtempSync(join(tmpdir(), "stwin-revoke-keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    // `run: "true"` here was a contract already satisfied at second zero, which
    // `stwin start` now refuses (D0.3). This scaffold only needs a mission to
    // exist, so the outcome is one that is simply false and stays false.
    outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }], maxRepairs: 1,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = { ...process.env, STWIN_REPO: repo, STWIN_KEY_HOME: keys };
  const m = {
    repo, env,
    cli: (...args) => ran("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env }, `stwin ${args.join(" ")}`),
    events: () => readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
      .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)),
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };
  must("node", [CLI, "start", "ship it"], { cwd: repo, env }, { what: "stwin start" });
  const r = must("node", [CLI, "preauth", "--covers", '{"kind":{"eq":"deploy"}}', "--ttl", "8h"],
                 { cwd: repo, env }, { what: "stwin preauth" });
  m.id = (r.stdout.match(/env_[0-9a-f]+/) || [])[0];
  assert.ok(m.id, `harness failure — no envelope id in: ${r.stdout}`);
  return m;
}

const revocations = (m) => m.events().filter((e) => e.type === "PreauthorizationRevoked");

/** A nonzero exit is not evidence of a refusal.
 *
 *  The first version of this file asserted only `status !== 0`. Disabling the
 *  envelope-existence check left the suite green: `env` became undefined, the next
 *  line threw `TypeError: Cannot read properties of undefined`, the CLI exited 1,
 *  and "crashed with a stack trace" was indistinguishable from "refused". That is
 *  this repository's signature defect — a guard that passes for a reason unrelated
 *  to what it guards — written into a guard for it.
 *
 *  A refusal names its reason and does not carry a stack trace.
 */
function refusedWith(r, pattern, what) {
  const out = (r.stdout || "") + (r.stderr || "");
  assert.doesNotMatch(out, /TypeError|ReferenceError|Cannot read properties|\n\s+at /,
    `${what}: this is a crash, not a refusal:\n${out.slice(0, 700)}`);
  assert.notEqual(r.status, 0, `${what}: expected a refusal, got exit 0\n${out.slice(0, 400)}`);
  assert.match(out, pattern, `${what}: the refusal must say why\n${out.slice(0, 400)}`);
}

describe("revoke either withdraws the authority or says it did not", () => {
  test("revoke with no id is refused, and writes no human-attributed event", () => {
    const m = withEnvelope();
    try {
      const r = m.cli("preauth", "revoke");

      refusedWith(r, /usage: stwin preauth revoke/, "revoke with no id");
      assert.deepEqual(revocations(m).map((e) => e.payload), [],
        "an empty-payload PreauthorizationRevoked was attributed to a human who named nothing");
      assert.doesNotMatch(r.stdout, /revoked undefined/,
        "and it must not claim to have revoked `undefined`");
    } finally { m.cleanup(); }
  });

  test("revoking an id that does not exist is refused, not reported as done", () => {
    const m = withEnvelope();
    try {
      const r = m.cli("preauth", "revoke", "env_TYPO_NOT_A_REAL_ID");

      refusedWith(r, /no envelope env_TYPO_NOT_A_REAL_ID/, "revoke of an id that does not exist");
      assert.deepEqual(revocations(m).map((e) => e.payload.id), [],
        "a revocation was recorded for an envelope that does not exist");

      // The observable that states the harm: the real envelope's own status.
      const list = m.cli("preauth", "list");
      assert.equal(list.status, 0, `harness failure — preauth list: ${list.stderr}`);
      assert.match(list.stdout, new RegExp(`${m.id}\\s+\\S*live`),
        "harness failure — the envelope should still be live here; that is the point of the test");
    } finally { m.cleanup(); }
  });

  test("revoking a real id does revoke it", () => {
    // The other side. Refusing everything would satisfy both tests above while
    // making the envelope impossible to withdraw at all — which is worse than the
    // defect, because the operator's only remedy would be gone.
    const m = withEnvelope();
    try {
      const r = m.cli("preauth", "revoke", m.id);
      assert.equal(r.status, 0, `a real envelope must be revocable: ${r.stderr}`);
      assert.deepEqual(revocations(m).map((e) => e.payload.id), [m.id],
        "exactly one revocation, naming the envelope");
      assert.equal(revocations(m)[0].actor, "human",
        "and it is a human decision, recorded as one");

      const list = m.cli("preauth", "list");
      assert.match(list.stdout, new RegExp(`${m.id}\\s+\\S*revoked`),
        `the envelope must read revoked afterwards:\n${list.stdout}`);
    } finally { m.cleanup(); }
  });

  test("revoking twice does not record a second human decision", () => {
    const m = withEnvelope();
    try {
      m.cli("preauth", "revoke", m.id);
      const again = m.cli("preauth", "revoke", m.id);

      // Either outcome is defensible for the exit code; what must not happen is a
      // second human-attributed decision for something already decided.
      assert.equal(revocations(m).length, 1,
        "a second PreauthorizationRevoked was recorded for an envelope already revoked");
      assert.match(again.stdout + again.stderr, /already/i,
        "and the operator must be told it was already revoked, not told it happened again");
    } finally { m.cleanup(); }
  });
});

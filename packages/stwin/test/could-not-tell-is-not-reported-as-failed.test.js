// "I COULD NOT TELL" WAS PRINTED AS "VERIFICATION FAILED".
//
// Found by the 2026-11-13 QA audit (follow-up to QA-30, FIXES.md) and
// reproduced here on 2026-11-16 at the CLI: a mission whose only check ran out
// of its time budget recorded
//
//     VerificationVerdict   { verdict: "INCONCLUSIVE", detail: "timed out after 1s: sleep 5 …" }
//
// on the ledger — correctly — and then `stwin run` printed, and wrote into the
// abandon decision,
//
//     · verdict-refused        verification failed, and no repair headroom
//     ✗ ABANDONED — verification failed, and no repair headroom
//
// `attemptCompletion()` (src/supervise.js) built its reason from two arms: a
// PASS refused by a guard, and everything else, which it called "verification
// failed". INCONCLUSIVE fell into the second. That is the one sentence this
// runtime must never say wrongly: "I could not tell" is not "it failed", and a
// reader at 7am told their work failed goes and debugs correct code (CLAUDE.md,
// "The uncomfortable part": the runtime's first self-governed mission was
// INCONCLUSIVE on a timeout, and the work was right).
//
// The defect lives in the words the supervisor hands the CLI, so the guard is
// at the CLI: a real `stwin run`, a real verifier, a real timeout.
//
// DISTINGUISHING OBSERVABLE (rule 4): the `verdict-refused` line `stwin run`
// prints and the abandon decision's `reason` on the ledger. Broken: "verification
// failed". Fixed: names INCONCLUSIVE and the check's own reason ("timed out").
// The control (rule 13) is a check that genuinely fails — it must still read
// "verification failed", so deleting the word everywhere cannot pass this file.
// A run that never reached the verifier is a HARNESS FAILURE, asserted from the
// ledger's own VerificationVerdict, never inferred from absent text (rule 5).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, ran } from "./helpers/spawn.js";
import { scrubbedStwinEnv } from "./helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

/** A mission whose single check is `outcome`, no repair headroom, and a
 *  participant that hands back at once — so the first verification decides. */
function missionWith(outcome, prefix) {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  const keys = mkdtempSync(join(tmpdir(), prefix + "keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [], outcomes: [outcome],
    independence: "required", maxRepairs: 0,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [],
  }));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const participant = join(keys, "hands-back.js");
  writeFileSync(participant, "process.exit(0);\n");

  const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: keys });
  const opts = { cwd: repo, encoding: "utf8", env };
  must("node", [CLI, "start", "a mission decided by its first verification"], opts, { what: "stwin start" });
  const r = ran("node", [CLI, "run", "--failover", "script", "--script", participant, "--stall-ms", "10000"],
    opts, "stwin run");
  const events = existsSync(join(repo, ".stwin", "events.jsonl"))
    ? readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];
  rmSync(repo, { recursive: true, force: true });
  rmSync(keys, { recursive: true, force: true });
  return { out: plain(r.stdout + r.stderr), events };
}

function verdictOf(m, expected) {
  const v = m.events.find((e) => e.type === "VerificationVerdict");
  assert.ok(v, `HARNESS FAILURE — the run never reached the verifier, so nothing was measured:\n${m.out}`);
  assert.equal(v.payload.verdict, expected,
    `HARNESS FAILURE — the fixture was meant to verify ${expected} and verified ${v.payload.verdict}:\n` +
    JSON.stringify(v.payload.results));
  const refused = m.out.split("\n").find((l) => /verdict-refused/.test(l));
  assert.ok(refused, `HARNESS FAILURE — stwin run printed no verdict-refused line:\n${m.out}`);
  const abandon = m.events.find((e) => e.type === "SupervisorDecision" && e.payload?.action === "verdict-refused");
  assert.ok(abandon, "HARNESS FAILURE — no verdict-refused decision on the ledger");
  return { refused, reason: abandon.payload.reason };
}

describe("an INCONCLUSIVE verdict is never reported as a failure", () => {
  test("a check that ran out of time reads inconclusive, with its reason, on screen and on the ledger", () => {
    const m = missionWith({ id: "slow", run: "sleep 5", expect: { exit: 0 }, timeout_ms: 1000 }, "stwin-could-not-tell-");
    const { refused, reason } = verdictOf(m, "INCONCLUSIVE");
    for (const [where, said] of [["stwin run printed", refused], ["the ledger's decision says", reason]]) {
      assert.doesNotMatch(said, /verification failed/,
        `${where} "${said.trim()}" for an INCONCLUSIVE verdict — "could not tell" reported as "it failed"`);
      assert.match(said, /inconclusive/i, `${where} "${said.trim()}" without saying the verdict was inconclusive`);
    }
    assert.match(reason, /timed out/, `the reason does not name why the verifier could not tell: ${reason}`);
  });

  test("CONTROL: a check that ran and did not hold still reads verification failed", () => {
    const m = missionWith({ id: "red", run: "false", expect: { exit: 0 } }, "stwin-really-failed-");
    const { refused, reason } = verdictOf(m, "FAIL");
    assert.match(refused, /verification failed/, `a FAIL verdict printed "${refused.trim()}"`);
    assert.match(reason, /verification failed/, `a FAIL verdict was recorded as "${reason}"`);
    assert.doesNotMatch(reason, /inconclusive/i, `a FAIL verdict was called inconclusive: ${reason}`);
  });
});

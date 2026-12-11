/**
 * ONE TRANSIENT GIT FAILURE ENDED THE NIGHT WITH NO VERDICT AT ALL.
 *
 * `attemptCompletion()` called `verify()` with no guard. `contractAlreadyMet()`,
 * fifty lines above it, wraps its own `verify()` in try/catch — the asymmetry
 * was the whole defect. `bin/stwin.js` re-throws, so a torn worktree, a
 * `commondir` that cannot be read, or ENOSPC mid-checkout left the mission
 * sitting in VERIFYING with NO VerificationVerdict and NO CompletionRejected.
 *
 * PASS, FAIL, INCONCLUSIVE and ABANDONED are this runtime's whole vocabulary. A
 * stack trace is not in it, and a mission with no verdict is the one outcome the
 * morning report cannot say anything true about.
 *
 * NOT HYPOTHETICAL, AND NOT RARE. `git worktree` leakage is measured: 47 stale
 * `stwin-verify-*` registrations in TMPDIR made `accept.sh` fail with exactly
 * `failed to read …/commondir`, and 17 more appeared during the next run — one
 * per killed verification, never cleaned.
 *
 * The throw becomes an INCONCLUSIVE verdict and then takes the ORDINARY path:
 * appended, refused for COMPLETED by the same guard as any other non-PASS,
 * recorded as CompletionRejected, eligible for the same repair ladder. What
 * makes reusing that path safe is the property tested last: INCONCLUSIVE is
 * never promoted to PASS.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { must } from "../helpers/spawn.js";
import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { Supervisor } from "../../src/supervise.js";
import { ParticipantRegistry } from "../../src/participant.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONTRACT = {
  outcomes: [{ id: "work-exists", run: "grep -q done work.txt" }],
  invariants: [],
  maxRepairs: 2,
};
const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] };

const made = [];
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

/** A mission parked in VERIFYING, one call away from a verdict. */
function verifying() {
  const repo = mkdtempSync(join(tmpdir(), "stwin-noverdict-"));
  made.push(repo);
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]]) {
    must("git", a, { cwd: repo, stdio: "ignore" });
  }
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_NOVERDICT", goal: "produce work.txt",
    contract: CONTRACT, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "script", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "script" });
  transition(log, "PLANNED", "EXECUTING", ctx());
  transition(log, "EXECUTING", "VERIFYING", ctx());

  const sup = new Supervisor({
    log, repo, registry: new ParticipantRegistry([{ id: "script", command: "node", args: ["-e", ""], brief: "env" }]),
    failover: ["script"], pollMs: 25, stallMs: 2000, maxLaunches: 2, maxWaitMs: 200, stdio: "ignore",
  });
  return { repo, log, sup };
}

/** Break git the way a leaked worktree registration breaks it. */
function breakGit(repo) {
  // `verify()` takes a detached worktree at HEAD. A `.git` that cannot be read
  // is the same class of failure as the measured `commondir` one, and it does
  // not depend on this machine's TMPDIR happening to be dirty.
  rmSync(join(repo, ".git"), { recursive: true, force: true });
}

const events = (log) => log.read().map((e) => e.type);

describe("a verifier that could not run still owes a verdict", () => {
  test("THE DEFECT: attemptCompletion no longer throws out of the supervisor", () => {
    const { repo, sup } = verifying();
    breakGit(repo);
    let out;
    assert.doesNotThrow(() => { out = sup.attemptCompletion(); },
      "one transient git failure still ends the night with a stack trace");
    assert.equal(out.done, false);
  });

  test("and a VerificationVerdict reaches the ledger", () => {
    const { repo, log, sup } = verifying();
    breakGit(repo);
    sup.attemptCompletion();
    assert.ok(events(log).includes("VerificationVerdict"),
      "the mission sits in VERIFYING with no verdict — the morning report has nothing true to say");
  });

  test("the verdict is INCONCLUSIVE, and says the verifier could not run", () => {
    const { repo, log, sup } = verifying();
    breakGit(repo);
    sup.attemptCompletion();
    const v = log.read().filter((e) => e.type === "VerificationVerdict").pop();
    assert.equal(v.payload.verdict, "INCONCLUSIVE");
    assert.match(JSON.stringify(v.payload), /could not run/);
  });

  test("`uncommitted` is null, not absent — could-not-measure is not predates-the-field", () => {
    const { repo, log, sup } = verifying();
    breakGit(repo);
    sup.attemptCompletion();
    const v = log.read().filter((e) => e.type === "VerificationVerdict").pop();
    assert.ok("uncommitted" in v.payload);
    assert.equal(v.payload.uncommitted, null);
  });

  test("CompletionRejected is recorded too — the refusal is not silent", () => {
    const { repo, log, sup } = verifying();
    breakGit(repo);
    sup.attemptCompletion();
    assert.ok(events(log).includes("CompletionRejected"));
  });
});

describe("and it is NOT promoted", () => {
  test("the mission does not complete", () => {
    const { repo, log, sup } = verifying();
    breakGit(repo);
    const out = sup.attemptCompletion();
    assert.equal(out.done, false, "a verifier that could not run completed the mission");
    assert.ok(!events(log).includes("MissionCompleted"),
      "MissionCompleted was appended for a verdict nobody could compute");
  });

  test("no PASS anywhere in what was written", () => {
    const { repo, log, sup } = verifying();
    breakGit(repo);
    sup.attemptCompletion();
    const v = log.read().filter((e) => e.type === "VerificationVerdict").pop();
    assert.notEqual(v.payload.verdict, "PASS");
  });
});

describe("a healthy repository is untouched by any of this", () => {
  test("verification still runs and still refuses work that is not done", () => {
    const { log, sup } = verifying();   // no breakGit: work.txt does not exist
    const out = sup.attemptCompletion();
    assert.equal(out.done, false);
    const v = log.read().filter((e) => e.type === "VerificationVerdict").pop();
    assert.ok(v, "a healthy repo produced no verdict at all");
    assert.notEqual(v.payload.verdict, "INCONCLUSIVE",
      "an ordinary failing contract is now reported as a broken verifier");
    assert.match(JSON.stringify(v.payload), /work-exists/);
  });
});

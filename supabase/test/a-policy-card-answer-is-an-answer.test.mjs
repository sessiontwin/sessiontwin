/**
 * THEIR ANSWER TO A POLICY CARD IS AN ANSWER.
 *
 * The measured defect (F60, 2026-09-29). A policy the user wrote in /os — "ask me
 * before any work in engineering" — held every enqueue and raised a card:
 * `Start "…"?`, approve or deny. `applyPolicies` is stateless on purpose (no
 * policy may ever make the company ask less), and the only thing the advance
 * tick checked before raising the card was whether an OPEN one existed. So:
 *
 *   · the user approved → the next tick held again, raised a second identical
 *     card, and started nothing. For ever.
 *   · the user denied   → exactly the same.
 *
 * Reproduced through the real `workspace/index.ts` and `answer/index.ts`:
 * tick 1 one card and no mission; the user approves; tick 2 two cards and no
 * mission. The probe beside this suite counts the rows the tick wrote.
 *
 * What the fix must keep, and this suite asserts:
 *   · one approve starts the one enqueue the user was asked about — the next
 *     enqueue (a retry) is asked about again, so no answer waives the rule;
 *   · a deny is not re-asked, and starts nothing;
 *   · an approve that is not theirs (a machine answer) releases nothing;
 *   · an approve of one rule's card is not an answer to any other rule that
 *     holds the same enqueue — each rule raises its own card (review of
 *     3325c0b: a department approve let a retry past their attempt cap).
 *
 * BEHAVIOUR only, never the source text.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const PROBE = join(
  REPO_ROOT,
  "test",
  "harness",
  "supabase-plane",
  "workspace-handler-policy-answer-probe.mjs",
);

/* Computed at module top level, never inside describe(): on Node 22 a throw
 * inside a describe body prints `not ok` and still exits 0. */
let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 180_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message))) {
    denoAvailable = false;
  } else {
    // A throw inside the probe is a HARNESS defect, not "the tick is correct".
    throw err;
  }
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    assert.ok(r, "the probe printed nothing");
  });

  it("CONTROL — with no policy, the same world starts a mission on the first tick", () => {
    assert.equal(r.control.tick1.status, 200);
    assert.equal(r.control.tick1.missions, 1, JSON.stringify(r.control));
    assert.equal(r.control.tick1.cards, 0);
  });

  it("CONTROL — with the policy, tick 1 asks once and starts nothing", () => {
    for (const s of ["approve", "deny", "machine"]) {
      assert.equal(r[s].tick1.cards, 1, `${s}: ${JSON.stringify(r[s].tick1)}`);
      assert.equal(r[s].tick1.missions, 0, `${s}: ${JSON.stringify(r[s].tick1)}`);
      assert.deepEqual(r[s].tick1.escalated, ["policy"]);
    }
    assert.equal(r.approve.answer.answered_by, "human");
    assert.equal(r.deny.answer.answered_by, "human");
  });
});

describe("their approve starts the work the user was asked about", () => {
  it("the next tick starts the mission and raises no second card", () => {
    assert.equal(r.approve.tick2.missions, 1, `no mission after their approve: ${JSON.stringify(r.approve.tick2)}`);
    assert.equal(r.approve.tick2.cards, 1, `asked again after their approve: ${JSON.stringify(r.approve.tick2)}`);
    assert.equal(r.approve.tick2.open, 0);
  });

  it("one approve is not a waiver — the retry after a failure is asked about again", () => {
    assert.equal(r.approve.tick3.missions, 1, `a retry started under the rule unasked: ${JSON.stringify(r.approve.tick3)}`);
    assert.equal(r.approve.tick3.open, 1, `the retry was not asked about: ${JSON.stringify(r.approve.tick3)}`);
    assert.deepEqual(r.approve.tick3.escalated, ["policy"]);
    assert.notEqual(r.approve.secondPattern, r.approve.firstPattern,
      "the retry's card shares the first card's key, so them first approve would answer it");
  });
});

describe("their deny is not asked again", () => {
  it("no mission, and no second card, on the ticks after the user said no", () => {
    for (const t of ["tick2", "tick3"]) {
      assert.equal(r.deny[t].missions, 0, `${t}: ${JSON.stringify(r.deny[t])}`);
      assert.equal(r.deny[t].cards, 1, `${t} asked again after their deny: ${JSON.stringify(r.deny[t])}`);
      assert.equal(r.deny[t].open, 0);
      assert.ok(r.deny[t].skipped.length === 1, `${t} does not say why it waits: ${JSON.stringify(r.deny[t])}`);
    }
  });
});

describe("an answer that is not theirs releases nothing", () => {
  it("a machine approve starts no mission, and the user is asked themselves", () => {
    assert.equal(r.machine.tick2.missions, 0, `a machine answer released their policy: ${JSON.stringify(r.machine.tick2)}`);
    assert.equal(r.machine.tick2.open, 1, JSON.stringify(r.machine.tick2));
  });
});

/* TWO RULES (review of 3325c0b). applyPolicies names only the FIRST rule
 * that holds, so an approve keyed to that rule alone let the enqueue through
 * every OTHER rule that held it too — a rule the user was never asked about. Them
 * answer to one rule is an answer to that rule only: each rule that holds
 * the enqueue raises its own card, one at a time, before anything starts. */
describe("their approve of one rule is not an answer to another", () => {
  it("department + repo: approving the department card raises the repo card, and starts nothing", () => {
    const t = r.twoRepo;
    assert.equal(t.tick1.missions, 0, JSON.stringify(t.tick1));
    assert.equal(t.firstRule, "ask_before_department");
    assert.equal(t.answer1.answered_by, "human");
    assert.equal(t.tick2.missions, 0, `the repo rule was never asked: ${JSON.stringify(t.tick2)}`);
    assert.equal(t.tick2.open, 1, `the repo rule raised no card: ${JSON.stringify(t.tick2)}`);
    assert.deepEqual(t.tick2.escalated, ["policy"]);
    assert.equal(t.secondRule, "ask_before_repo");
  });

  it("department + repo: once the user has approved both, the work starts and nothing is asked again", () => {
    const t = r.twoRepo;
    assert.equal(t.answer2?.answered_by, "human", JSON.stringify(t));
    assert.equal(t.tick3.missions, 1, `no mission after both approves: ${JSON.stringify(t.tick3)}`);
    assert.equal(t.tick3.open, 0, JSON.stringify(t.tick3));
    assert.equal(t.tick3.cards, 2, JSON.stringify(t.tick3));
    assert.equal(t.tick4.missions, 1, JSON.stringify(t.tick4));
    assert.equal(t.tick4.cards, 2, `asked again after both approves: ${JSON.stringify(t.tick4)}`);
  });

  it("department + cap_attempts: a department approve on the retry does not pass their cap", () => {
    const t = r.twoCap;
    assert.equal(t.tick2.missions, 1, JSON.stringify(t.tick2));
    assert.equal(t.retryFirstRule, "ask_before_department", JSON.stringify(t));
    assert.equal(t.tick4.missions, 1, `a retry went past their cap unasked: ${JSON.stringify(t.tick4)}`);
    assert.equal(t.tick4.open, 1, `the cap raised no card: ${JSON.stringify(t.tick4)}`);
    assert.equal(t.retrySecondRule, "cap_attempts");
  });

  it("department + cap_attempts: their approve of the cap card starts the retry", () => {
    const t = r.twoCap;
    assert.equal(t.answer4?.answered_by, "human", JSON.stringify(t));
    assert.equal(t.tick5.missions, 2, JSON.stringify(t.tick5));
    assert.equal(t.tick5.open, 0, JSON.stringify(t.tick5));
  });

  it("department approved, repo denied: nothing starts and neither rule is asked again", () => {
    const t = r.twoDeny;
    assert.equal(t.tick2.missions, 0, JSON.stringify(t.tick2));
    assert.equal(t.answer2?.answered_by, "human", JSON.stringify(t));
    for (const k of ["tick3", "tick4"]) {
      assert.equal(t[k].missions, 0, `${k}: ${JSON.stringify(t[k])}`);
      assert.equal(t[k].cards, 2, `${k} asked again after their deny: ${JSON.stringify(t[k])}`);
      assert.equal(t[k].open, 0, `${k}: ${JSON.stringify(t[k])}`);
      assert.equal(t[k].skipped.length, 1, `${k} does not say why it waits: ${JSON.stringify(t[k])}`);
    }
  });
});

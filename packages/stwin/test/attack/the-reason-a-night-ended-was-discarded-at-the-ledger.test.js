/**
 * EIGHT CALL SITES COMPUTED WHY THE NIGHT ENDED. THE LEDGER RECORDED NONE OF THEM.
 *
 * Every abandon path in `supervise.js` ends the same way:
 *
 *     transition(this.log, phase, "ABANDONED", this.ctx({ reason: why }), "supervisor")
 *
 * `ctx()` folds that `why` into the guard context, `check()` reads the context,
 * and then `transition` appends `{from, to, guards, by}` — and drops it. The
 * reason was computed correctly, carried correctly, and deleted at the one
 * boundary that makes a fact durable.
 *
 * AND THE GUARD ON THAT VERY TRANSITION IS `(c) => Boolean(c.reason)`. The
 * runtime already refused to abandon a mission that could not say why; it is the
 * single condition it checks. Then it wrote the event without the sentence it
 * had just insisted on. The demand and the record disagreed, and the record is
 * the half a person reads in the morning.
 *
 * FOUND BY RUNNING THE THING, NOT BY READING IT. A rehearsal on a scratch repo
 * abandoned a mission whose contract VERIFIED PASS, and the report printed
 * `ABANDONED` with no cause. The ledger held `SupervisorDecision
 * action=verdict-refused reason="refused by work-happened, and no repair
 * headroom"` — a perfectly good sentence that `lastAbandonReason` could not see,
 * because it matched only `action === "abandon"`. A previous fix had made the
 * report print the cause; it printed the causes that happened to be labelled.
 *
 * So the report was right about the nights it could explain and silent about the
 * rest, which is the worse failure: silence reads as "nothing to say" rather
 * than "I did not look". A night that ends unexplained cannot be triaged in the
 * morning, and R0.1 needs ten of them in a row.
 *
 * FIXED AT THE BOUNDARY, NOT AT THE CALLERS. The comment above `transition`'s
 * own GuardViolation append already states this repository's rule — patching a
 * list of callers is its recurring defect class — and it applies to itself here.
 * One append carries the reason, so every present and future transition that
 * bothers to compute one keeps it.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { transition } from "../../src/lifecycle.js";
import { fold } from "../../src/state.js";
import { lastAbandonReason } from "../../src/report-snapshot.js";
import { Log } from "../../src/log.js";

const made = [];
function ledger() {
  const dir = mkdtempSync(join(tmpdir(), "stwin-why-"));
  made.push(dir);
  return { log: new Log(dir), dir };
}

/** The guard `*→ABANDONED` asks for: a human decision, or an exhausted budget. */
const abandonCtx = (extra = {}) => ({
  state: { humanDecision: true, phase: "VERIFYING" },
  frontier: [],
  ...extra,
});

describe("THE DEFECT — the reason never reached the event", () => {
  test("a transition carrying a reason records it", () => {
    const { log } = ledger();
    transition(log, "VERIFYING", "ABANDONED", abandonCtx({ reason: "refused by work-happened" }), "supervisor");

    const ev = log.read().filter((e) => e.type === "MissionPhaseChanged").pop();
    assert.equal(
      ev.payload.reason,
      "refused by work-happened",
      "the reason was computed, passed in, and dropped by the append",
    );
  });

  test("and a transition with no reason does not invent one", () => {
    /* Not an abandon: `*→ABANDONED` is guarded on `Boolean(c.reason)`, so a
     * reasonless abandon cannot be reached at all. Most moves carry no reason
     * and must stay clean — an empty `reason` field on every phase change would
     * make the report's own check meaningless. */
    const { log } = ledger();
    transition(log, "EXECUTING", "VERIFYING", { state: { effects: new Map() }, frontier: [] }, "supervisor");
    const ev = log.read().filter((e) => e.type === "MissionPhaseChanged").pop();
    assert.equal(ev.payload.to, "VERIFYING");
    assert.ok(!("reason" in ev.payload), "a move with nothing to say must say nothing");
  });

  test("an empty or whitespace reason is not a reason", () => {
    const { log } = ledger();
    transition(log, "EXECUTING", "VERIFYING", { state: { effects: new Map() }, frontier: [], reason: "   " }, "supervisor");
    const ev = log.read().filter((e) => e.type === "MissionPhaseChanged").pop();
    assert.ok(!("reason" in ev.payload));
  });

  test("a non-string reason is not smuggled into the ledger as an object", () => {
    const { log } = ledger();
    transition(log, "VERIFYING", "ABANDONED", abandonCtx({ reason: { code: 7 } }), "supervisor");
    const ev = log.read().filter((e) => e.type === "MissionPhaseChanged").pop();
    assert.ok(typeof ev.payload.reason !== "object" || ev.payload.reason === null);
  });
});

describe("the fold keeps it, so a replayed ledger still knows", () => {
  test("state carries the reason of the last phase change", () => {
    const { log } = ledger();
    transition(log, "VERIFYING", "ABANDONED", abandonCtx({ reason: "budget exhausted" }), "supervisor");
    const s = fold(log.read());
    assert.equal(s.phase, "ABANDONED");
    assert.equal(s.phaseReason, "budget exhausted");
  });
});

describe("THE SILENCE IT CAUSED — an abandon nobody labelled 'abandon'", () => {
  /* The rehearsal's exact shape: the terminal decision was `verdict-refused`,
   * so the old scan found nothing and the morning report said only ABANDONED. */
  test("the reason is found even when no decision is labelled abandon", () => {
    const s = {
      phase: "ABANDONED",
      phaseReason: "refused by work-happened, and no repair headroom",
      supervisorDecisions: [
        { action: "launch", reason: "first turn" },
        { action: "verdict-refused", reason: "refused by work-happened, and no repair headroom" },
      ],
    };
    assert.equal(
      lastAbandonReason(s),
      "refused by work-happened, and no repair headroom",
      "a night ended with a reason in the ledger and the report could not see it",
    );
  });

  test("an old ledger with no phaseReason still reports through the decision", () => {
    // Ledgers written before this fix have no `reason` on the phase change.
    const s = {
      phase: "ABANDONED",
      supervisorDecisions: [{ action: "abandon", reason: "launch cap reached (3)" }],
    };
    assert.equal(lastAbandonReason(s), "launch cap reached (3)");
  });

  test("and a legacy ledger whose terminal decision was NOT labelled abandon is now readable too", () => {
    const s = {
      phase: "ABANDONED",
      supervisorDecisions: [{ action: "verdict-refused", reason: "no repair headroom" }],
    };
    assert.equal(lastAbandonReason(s), "no repair headroom");
  });

  test("nothing to say is still null, not a fabricated cause", () => {
    assert.equal(lastAbandonReason({ phase: "ABANDONED", supervisorDecisions: [] }), null);
  });
});

describe("PREMISE — the runtime demanded the reason it was discarding", () => {
  test("the guard on *→ABANDONED is that a reason exists", () => {
    const src = readFileSync(new URL("../../src/lifecycle.js", import.meta.url), "utf8");
    assert.match(src, /"abandon-reason-given":\s*\(c\)\s*=>\s*Boolean\(c\.reason\)/);
    // Renamed 2026-09-18: it was `human-decision-or-budget-exhausted` and it reads
    // neither. The check is unchanged; the name now states what it does, so the
    // ledger stops asserting a human decision that never happened.
    // Over the CODE, not the prose. `lifecycle.js` explains the rename in a
    // comment that necessarily quotes the old name, and an assertion that reads
    // a comment as code would force the next person to delete the explanation
    // to keep the suite green — the same trap that made a refusal code "tested"
    // because it appeared in a sentence about it.
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.match(code, /"abandon-reason-given"/, "harness: the stripper removed the code too");
    assert.doesNotMatch(code, /"human-decision-or-budget-exhausted"/,
      "the guard is named for two facts it does not check, and the ledger writes that name down as true");
  });

  test("supervise.js passes a reason into each ABANDONED transition", () => {
    const src = readFileSync(new URL("../../src/supervise.js", import.meta.url), "utf8");
    const calls = src.match(/transition\(\s*this\.log,[\s\S]{0,120}?"ABANDONED"[\s\S]{0,80}?\)/g) || [];
    assert.ok(calls.length >= 6, `expected the abandon paths, found ${calls.length}`);
    for (const c of calls) {
      assert.match(c, /reason:/, `an abandon path with no reason to record:\n${c}`);
    }
  });
});

process.on("exit", () => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

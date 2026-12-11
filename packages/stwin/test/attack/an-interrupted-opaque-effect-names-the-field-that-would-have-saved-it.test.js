// A QUARANTINE THAT DOES NOT SAY WHAT WOULD HAVE ANSWERED IT COSTS A NIGHT.
//
// E3 (`spec/decisions/E3.json`) is the only decision class that INTERRUPTS
// rather than queues: an UNKNOWN effect quarantines the mission and raises
// exactly one interrupt, "carrying the precise question". `reconcile()`
// (src/recover.js:44) builds that question as
//
//     `Did this land? The runtime cannot tell: ${r.evidence}`
//
// and the evidence comes from the adapter's own `note`. The verdict has never
// been in doubt — an opaque `shell.run` is IRREVERSIBLE with no probe, UNKNOWN
// is the honest answer, and quarantining on it is the product. What was in doubt
// was what the human woken at 04:00 could DO about it.
//
// MEASURED, 2026-08-30, a real mission of 726 events: killed mid-`npm test`,
// the effect resolved UNKNOWN, the mission quarantined, and the verdict was
// RIGHT. The sentence was "no probe available for this effect kind", which reads
// as a missing RUNTIME CAPABILITY — so a night went into looking for the gap in
// `src/effects.js`, when the truth is that `shell.run` has carried a readback
// channel since it was written and the proposal named neither half of it
// (src/effects.js:372-390).
//
// ── THE LAYER, AND WHY IT IS THIS ONE (rule 6) ──────────────────────────────
//
// `test/attack/a-pure-effect-is-not-unresolvable.test.js:48` already pins
// `probe()`'s own answer: an opaque effect resolves UNKNOWN and its evidence
// matches `/no probe/`. That is the OUTCOME half, and it survives every rewrite
// of the sentence — "no probe available for this effect kind" matches `/no
// probe/` exactly as well as today's text does. So the regression that cost the
// night is invisible one layer down.
//
// This file is at the layer the human reads: what `reconcile()` puts in
// `MissionQuarantined.question`, which is what `stwin status` shows and what the
// interrupt carries. The distinguishing observable is not the outcome and not
// the phase — both are the same in the healthy and the regressed build — it is
// whether the question contains the two field names.
//
// ── THREE-CASE OBSERVABLE ───────────────────────────────────────────────────
//
// The value is `(halted, phase, does the question name verifyFile and
// verifyWith, does a shell.run that DOES name one still resolve)`:
//
//   regressed  (true, QUARANTINED, NO,  yes)   the 2026-08-30 build: right
//                                              verdict, unactionable reason
//   healthy    (true, QUARANTINED, yes, yes)
//   over-tight (true, QUARANTINED, yes, NO )   quarantining every shell.run,
//                                              including the resolvable ones,
//                                              satisfies every assertion above
//
// The fourth column is why the last test in this file exists. A `note` rewritten
// to name both fields and a probe that stopped working would pass everything
// else here.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";

import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { reconcile } from "../../src/recover.js";
import { classify } from "../../src/adapters.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// The ledger HMAC key store, redirected into this file's own scratch tree.
// `node --test` runs each test FILE in its own process, so this is contained
// here and never reaches the operator's ~/.stwin (rule 8: delete only what you
// created — and write only there too).
process.env.STWIN_KEY_HOME = scratch("stwin-quarantine-keys-");

/**
 * A mission that died with one `shell.run` outstanding.
 *
 * `EffectStarted` and no `EffectResolved` is the whole of the crash: the fold
 * leaves the effect `STARTED`, which is the ambiguity set `reconcile()` probes.
 */
function crashedOn(target, probeSpec) {
  const repo = scratch("stwin-quarantine-");
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", { id: "m1", goal: "g", contract: { outcomes: [] }, policy: {} });
  log.append("EffectProposed", { id: "e1", kind: "shell.run", target, probe: probeSpec });
  log.append("EffectStarted", { id: "e1" });
  return { repo, log };
}

describe("an interrupted opaque effect halts, and says what would have answered it", () => {
  test("THE PROPERTY: the quarantine question names target.verifyFile and target.verifyWith", () => {
    // A command with no readback of either kind — exactly what the mission of
    // 2026-08-30 proposed, and exactly what most callers write first.
    const { repo, log } = crashedOn({ command: "npm test" }, undefined);

    const r = reconcile(log, repo);

    // The verdict half. Asserted because a question is only worth grading if the
    // mission actually stopped: if `halted` were false these would be the words
    // on a mission that carried on.
    assert.equal(r.halted, true,
      "an unresolvable IRREVERSIBLE effect did not halt the mission — the premise of every "
      + "assertion below is gone, and the runtime is now guessing about a command it cannot read back");
    assert.equal(fold(log.read()).phase, "QUARANTINED",
      "recovery reported halted and left the mission in some other phase");
    assert.equal(r.quarantine.kind, "shell.run");

    const q = String(r.quarantine.question);

    // THE PROPERTY. Two separate assertions on purpose: naming only the inert
    // channel would leave the reader unable to bind a contract outcome, and
    // naming only the executable one sends every caller to the field that has to
    // be a name rather than a command.
    assert.ok(
      q.includes("verifyFile"),
      "the quarantine question does not name `target.verifyFile`, the INERT readback channel —\n"
      + `  question: ${q}\n`
      + "  This is the sentence a human is woken with. Without a field name in it, it reads as a\n"
      + "  missing runtime capability, which is how a night went into src/effects.js looking for a\n"
      + "  gap that was not there. README.md:472 already tells the reader which half to name; the\n"
      + "  refusal has to say it at the moment it refuses.",
    );
    assert.ok(
      q.includes("verifyWith"),
      "the quarantine question does not name `target.verifyWith`, the channel that binds one of\n"
      + `  the contract's own outcomes — question: ${q}`,
    );
  });

  test("THE PROPERTY: the question still carries the effect's own target, not only the advice", () => {
    // A reason that names the fields and forgets WHICH command is unresolved is
    // the same defect facing the other way. `quarantine.target` is the effect's,
    // and the human needs both halves to act.
    const { repo, log } = crashedOn({ command: "npm run deploy:prod" }, undefined);
    const r = reconcile(log, repo);
    assert.deepEqual(r.quarantine.target, { command: "npm run deploy:prod" },
      "the quarantine records advice about a command it no longer names");
    assert.equal(r.quarantine.effect, "e1");
  });

  test("over-tight control: a shell.run that DOES name a readback resolves without quarantining", () => {
    // Without this, "quarantine every shell.run and print both field names"
    // passes this whole file while making the readback channel useless — and the
    // readback channel is the thing the question is advertising.
    //
    // Through `classify()`, because that is how production builds the probe from
    // the adapter table; hand-writing the probe spec here would skip the branch
    // under test.
    const repo = scratch("stwin-quarantine-ok-");
    writeFileSync(join(repo, "built.txt"), "ok\n");
    const e = classify({ id: "e1", kind: "shell.run", target: { command: "make", verifyFile: "built.txt" } },
                       { repo });
    assert.ok(e.probe, "premise gone: classify() no longer derives a probe from target.verifyFile");

    const log = new Log(join(repo, ".stwin"));
    log.append("MissionCreated", { id: "m1", goal: "g", contract: { outcomes: [] }, policy: {} });
    log.append("EffectProposed", { id: "e1", kind: "shell.run", target: e.target, probe: e.probe });
    log.append("EffectStarted", { id: "e1" });

    const r = reconcile(log, repo);
    assert.equal(r.halted, false,
      `a shell.run carrying target.verifyFile was quarantined anyway: ${JSON.stringify(r.quarantine)}`);
    assert.equal(r.steps[0].outcome, "COMMITTED",
      "the file the command was supposed to produce is there, so the probe must say COMMITTED");
  });

  test("the two field names the refusal gives are the two the README documents", () => {
    // Rule 9 — prose is code. The refusal is only actionable if the name in it
    // leads somewhere, and the README's troubleshooting section is where it
    // leads. Meaning, not formatting: this asks whether both names appear in the
    // paragraph about making an opaque shell.run resolvable, not how it is
    // wrapped.
    const readme = readFileSync(join(ROOT, "README.md"), "utf8");
    const para = readme.slice(readme.indexOf("To make one resolvable"));
    assert.ok(para.length > 0, "README.md no longer explains how to make an opaque effect resolvable");
    for (const field of ["verifyFile", "verifyWith"]) {
      assert.ok(para.slice(0, 800).includes(field),
        `README.md stopped naming target.${field}, so the field the quarantine question sends the `
        + "reader to is no longer documented where they will look for it");
    }
  });
});

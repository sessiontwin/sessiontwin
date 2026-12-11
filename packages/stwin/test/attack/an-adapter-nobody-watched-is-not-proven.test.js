// The whole product argument for a second vendor rests on one word.
//
// A governance layer that only governs Claude Code is a feature of Claude Code.
// A governance layer that governs an independent vendor is a category. So the
// `cursor` adapter is the most load-bearing honest sentence in this repository:
// it says `unproven`, and the moment that stops being true-by-evidence the
// product is claiming a category it has not earned.
//
// It was a hand-edited constant. MEASURED before this file existed: deleting
// the `unproven:` line from the `cursor` adapter left the suite at 1771/1771,
// exit 0. One keystroke turned a vendor nobody had watched into a proven one,
// and nothing in 1771 tests had an opinion.
//
// That is the same defect three other lanes found the same day — a status field
// standing in for the thing it describes. `governed()` does not ask an adapter
// whether it is governed; it looks for the settings file. This asks the same
// question the same way: not "does the adapter say it is proven" but "is there
// a recorded run, and does the ledger it cites still back it up".
//
// Written from the attacker's side, because the interesting case is not the
// honest edit. `.stwin/observed/<id>.json` and `participants.json` both live in
// the tree the supervised participant edits.
//
// UPDATE 2026-08-11: the run happened. `observed/cursor.json` now exists and
// validates, so the property below runs its PROVEN branch. The tests that matter
// most are therefore the ones asserting what does NOT clear the marker.
//
// UPDATE 2026-08-11, later: the proof now rests on the LEDGER'S HASH CHAIN.
//
// The fixtures in this file used to be the argument for why it had to. They
// were two lines of hand-typed JSON — `{"seq":1,"type":"ParticipantLaunchResult"
// ,…}` — with no `prev` and no `hash`, and they cleared the marker, because
// `provenBy` scanned for event *types* and never once looked at whether
// anything had minted them. The fixture and the forgery were the same artefact.
// They are now minted by `Log` itself, so what the suite proves the verifier
// accepts is exactly what the writer produces; and the old hand-written shape
// has been kept, as a test that it is REFUSED.
//
// What that does and does not buy is stated at its true size on
// `observationPath` in src/participant.js: the chain is unkeyed and its minting
// code ships here, so this raises forgery from typing JSON to running code. It
// is not unforgeable and nothing in-tree can make it so.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, mkdirSync, existsSync, cpSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";
import { droppedFromPublicTree } from "../helpers/public-tree.js";
import {
  DEFAULT_ADAPTERS, ParticipantRegistry, available, governed,
  provenBy, unprovenReason, observationPath, verifyObservedChain,
} from "../../src/participant.js";
import { Log, GENESIS } from "../../src/log.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const cursorAdapter = () => DEFAULT_ADAPTERS.find((a) => a.id === "cursor");

const ledgerFile = (repo) => join(repo, ".stwin", "events.jsonl");
const linesOf = (repo) => readFileSync(ledgerFile(repo), "utf8").trim().split("\n");
const headOf = (repo) => JSON.parse(linesOf(repo).pop()).hash;

/**
 * A repo carrying a ledger that genuinely records a launch and a governed
 * effect — the shape a REAL observed run would leave behind.
 *
 * Minted through `Log`, the actual writer, and not by assembling the fields by
 * hand. A fixture that hand-rolls the chain proves the verifier agrees with the
 * test author; only the real writer proves it agrees with the ledger. `home` is
 * pointed inside the scratch repo so the HMAC key file lands there rather than
 * in the operator's `~/.stwin/keys`.
 */
function repoWithLedger(prefix, { participant = "cursor", effectId = "ef_1", withLaunch = true, withEffect = true, idempotencyKey } = {}) {
  const repo = scratch(prefix);
  const home = join(repo, ".home");
  mkdirSync(home, { recursive: true });
  const log = new Log(join(repo, ".stwin"), { home });
  log.append("MissionCreated", { id: "mi_TEST", goal: "probe" }, "human");
  if (withLaunch) {
    log.append("ParticipantLaunchResult", { participant, reason: "exit", exitCode: 0, moved: true, inert: false, durationMs: 1234 });
  }
  // `idempotencyKey: "hook:…"` is the real thing hooks/lib.mjs mints, and the
  // only marker distinguishing an effect the HOOK produced from one anything
  // else pushed through `stwin effect propose`.
  if (withEffect) {
    log.append("EffectProposed", { id: effectId, kind: "file.write", idempotencyKey: idempotencyKey ?? `hook:write:app.py:${effectId}` });
  }
  return repo;
}

function observe(repo, patch = {}) {
  const a = cursorAdapter();
  const o = {
    adapter: a.id, command: a.command, args: a.args, governance: a.governance,
    ledger: ".stwin/events.jsonl", effects: ["ef_1"],
    // The artefact commits to the chain it cites. Absent, it is refused — see
    // "an artefact that does not commit to its ledger" below.
    chainHead: existsSync(ledgerFile(repo)) ? headOf(repo) : GENESIS,
    observedAt: "2026-08-11T00:00:00.000Z", ...patch,
  };
  mkdirSync(dirname(observationPath(repo, o.adapter)), { recursive: true });
  writeFileSync(observationPath(repo, o.adapter), JSON.stringify(o));
  return o;
}

describe("an adapter nobody watched is not proven", () => {
  // ── THE PROPERTY ───────────────────────────────────────────────────────────
  // This is the test that goes red if someone deletes the marker. It does not
  // ask the adapter about itself — that would be circular, because deleting the
  // claim would also delete the thing being checked. It asks the FILESYSTEM
  // whether an observation was ever recorded, and only then reads the adapter.
  test("the cursor adapter cannot stop saying `unproven` without a recorded run", () => {
    const a = cursorAdapter();
    assert.ok(a, "the cursor adapter is missing — the second vendor vanished");
    const artefact = observationPath(REPO, "cursor");

    if (!existsSync(artefact)) {
      assert.equal(typeof a.unproven, "string",
        `the cursor adapter dropped its \`unproven\` marker while no observation exists at ${artefact}`);
      assert.ok(a.unproven.length > 0, "`unproven` is present but says nothing");
      assert.match(a.description, /UNPROVEN/,
        "the description no longer warns, so `stwin` would advertise cursor as an ordinary participant");
      // Mutation: claiming proven in the advertised sentence without an
      // artefact must go red. "reports unproven again" used to let
      // "Observed running governed" through.
      assert.doesNotMatch(a.description, /Observed running/i,
        "the advertised description claims a run this checkout does not carry");
      assert.doesNotMatch(a.description, /\bLIVE-PROVEN\b/,
        "the advertised description wrote LIVE-PROVEN without observation");
      assert.doesNotMatch(a.description, /Runs on Cursor/i,
        "the advertised description says Runs on Cursor without observation");
      assert.doesNotMatch(a.description, /\bis proven\b/i,
        "the advertised description claims proven without observation");
      const reg = new ParticipantRegistry(DEFAULT_ADAPTERS, { repo: REPO });
      assert.ok(reg.get("cursor").unproven,
        "a registry pointed at this checkout cleared unproven with no artefact");
    } else {
      // Somebody got the run — 2026-08-11, they did. Then the artefact must
      // actually hold up. This branch is what stops "proven" resting on a file
      // that says so without a ledger behind it, and it is now the live branch,
      // so it is the one carrying the weight.
      const p = provenBy({ ...a, unproven: "probe" }, REPO);
      if (p.proven) {
        assert.equal(unprovenReason(a, REPO), null,
          "the evidence validates but the adapter still reports itself unproven");
      } else {
        // Launch surface drifted (2026-08-14: `--sandbox disabled` so an
        // ALLOWed git commit can touch the real repo). The file stays; it
        // no longer binds. Claiming proven on a mismatched observation is
        // the defect this test exists to catch.
        assert.match(String(p.why || ""), /args|sandbox|observed/,
          `observation exists but does not validate and the reason is silent: ${p.why}`);
        assert.ok(unprovenReason(a, REPO),
          "drifted args must report the adapter unproven");
      }
      // The claim string must survive as the FALLBACK even once proven —
      // deleting it would make the adapter unable to go back to `unproven` if
      // the evidence were ever removed.
      assert.equal(typeof a.unproven, "string",
        "the fallback claim was deleted, so losing the evidence would silently read as proven");
    }

    // True in BOTH branches: §38 — a parser written against a schema nobody has
    // seen reports invented numbers. `--output-format stream-json` exists, and
    // the observed run still declared no `result`, so tokens and cost are
    // recorded as unmeasured rather than as zero.
    // Advertised copy is the until-clause in BOTH branches. Present-tense
    // "Observed running" / "Runs on Cursor" / LIVE-PROVEN in the description
    // is the half-claim: evidence lives in observed/, not in this string.
    assert.match(a.description, /UNPROVEN/);
    assert.doesNotMatch(a.description, /Observed running/i);
    assert.doesNotMatch(a.description, /\bLIVE-PROVEN\b/);
    assert.doesNotMatch(a.description, /Runs on Cursor/i);

    assert.equal(a.result, undefined, "a result parser was declared for output nobody has parsed");
    assert.equal(a.resume, undefined, "a resume flag was declared for a chat id the runtime can never learn");
  });

  test("an effect the hook did not mint does not prove the hook ran", () => {
    // The narrowest and most important distinction in this file. `stwin effect
    // propose` can be called by anything — including the participant itself, and
    // including a human. An `EffectProposed` in the ledger therefore proves an
    // effect was RECORDED, not that Cursor read `.cursor/hooks.json`. Only the
    // `hook:` idempotency prefix, which hooks/lib.mjs alone mints, says which.
    // Genuinely chained, and still not proof: the chain says these bytes were
    // minted by the ledger, never that a HOOK produced them.
    const repo = repoWithLedger("stwin-obs-notahook-", { idempotencyKey: "cli:manual:deadbeef" });
    observe(repo);
    const p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "an effect nobody's hook produced proved the hook was honoured");
    assert.match(p.why, /hook-minted/, p.why);
  });

  test("this machine's answer today, recorded either way", () => {
    // Recorded rather than asserted-away. If this ever starts failing it is
    // because the founder installed the CLI, which is the good outcome — and
    // the fix is to get the run, not to loosen the test.
    const a = cursorAdapter();
    const av = available(a);
    if (!av.ok) {
      assert.match(av.reason, /cursor-agent is not on PATH/,
        `the refusal changed shape: ${av.reason}`);
      assert.ok(a.unproven, "an adapter whose binary is absent cannot be proven");
    }
    // Whatever the binary situation, governance is not optional.
    assert.equal(governed(a, scratch("stwin-cursor-nogov-")).ok, false,
      "cursor was cleared to launch into a repo with no .cursor/hooks.json");
  });

  // ── WHAT DOES NOT CLEAR IT ────────────────────────────────────────────────
  test("an observation nobody's ledger corroborates does not clear it", () => {
    // The optimism case, and the one the artefact-in-the-participant's-tree
    // makes cheap: write the file that says you were watched.
    const repo = scratch("stwin-obs-bare-");
    observe(repo);                                   // no events.jsonl at all
    const p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "a hand-written observation with no ledger proved a vendor");
    assert.match(p.why, /ledger that no longer exists|names a ledger/, p.why);
    assert.match(unprovenReason(cursorAdapter(), repo), /REFUSED/,
      "a refused observation must be louder than an absent one, not quieter");
  });

  test("a launch nothing governed is not a governed launch", () => {
    // The 2026-08-01 failure, asked as a question about evidence: the process
    // ran, and the ledger has no Effect* in it. That proves the binary starts.
    // It does not prove Cursor read `.cursor/hooks.json`, which is the only
    // claim that matters.
    const repo = repoWithLedger("stwin-obs-noeffect-", { withEffect: false });
    observe(repo);
    const p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "a launch with no governed effect proved the hook was honoured");
    assert.match(p.why, /EffectProposed/, p.why);
  });

  test("a ledger with an effect but no launch of THIS participant does not count", () => {
    const repo = repoWithLedger("stwin-obs-otherpart-", { participant: "claude-code" });
    observe(repo);
    const p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "Claude's launch vouched for Cursor");
    assert.match(p.why, /ParticipantLaunchResult/, p.why);
  });

  test("a proof does not outlive the command line it proved", () => {
    // The stale-evidence case. `--force` / `--yolo` are exactly the flags the
    // adapter's own note refuses; adding them after the run that vouched for the
    // adapter would inherit that run's blessing.
    const repo = repoWithLedger("stwin-obs-stale-");
    observe(repo, { args: ["-p", "${BRIEF}", "--force"] });
    const p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "an observation of a different command line still proved this one");
    assert.match(p.why, /args/, p.why);

    // Same for the binary, and for the governance it ran under.
    observe(repo, { command: "cursor" });
    assert.equal(provenBy(cursorAdapter(), repo).proven, false, "an observation of the IDE launcher proved the agent CLI");
    observe(repo, { governance: null });
    assert.equal(provenBy(cursorAdapter(), repo).proven, false, "a run observed ungoverned proved a governed adapter");
    observe(repo, { adapter: "claude-code" });
    assert.equal(provenBy(cursorAdapter(), repo).proven, false, "another participant's observation was accepted");
  });

  test("the ledger it names may not point out of the repository", () => {
    const repo = repoWithLedger("stwin-obs-escape-");
    observe(repo, { ledger: "../../../etc/hosts" });
    const p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "an observation walked out of the repo to find its evidence");
    assert.match(p.why, /outside the repository/, p.why);
  });

  test("a malformed observation is refused, not crashed on", () => {
    // It is a file in the tree the participant edits. Every shape it can take
    // is an answer, never an exception — the `participants.json` lesson.
    const repo = repoWithLedger("stwin-obs-junk-");
    mkdirSync(dirname(observationPath(repo, "cursor")), { recursive: true });
    for (const body of ["{oops", "null", '"a string"', "[]", '{"adapter":"cursor"}']) {
      writeFileSync(observationPath(repo, "cursor"), body);
      const p = provenBy(cursorAdapter(), repo);
      assert.equal(p.proven, false, `observation ${body} proved the adapter`);
      assert.ok(p.why, "a refusal with no reason");
    }
  });

  test("participants.json cannot disarm the marker", () => {
    // Same provenance as the `governance: null` disarm the registry already
    // closes. `{"id":"cursor","unproven":null}` is the supervised process
    // editing the field that says nobody has watched it work.
    const repo = scratch("stwin-obs-disarm-");
    writeFileSync(join(repo, "participants.json"),
      JSON.stringify({ participants: [{ id: "cursor", unproven: null }] }));
    const got = ParticipantRegistry.load(repo).get("cursor");
    assert.ok(got.unproven, "participants.json cleared the unproven marker from inside the participant's own tree");
  });

  // ── THE CHAIN ─────────────────────────────────────────────────────────────
  // The flaw the previous lane wrote down instead of papering over: `observed/`
  // and the ledger copy both sit in the tree a participant edits, so an agent
  // writing both could declare itself proven. These are the tests that make the
  // second file cost more than a text editor.

  test("a hand-written ledger that merely looks like one proves nothing", () => {
    // VERBATIM the fixture this suite used until today — plausible `{seq, type,
    // payload}` records, no `prev`, no `hash`. It cleared the marker. It is the
    // cheapest forgery there is and it is now the first thing refused.
    const repo = repoWithLedger("stwin-obs-handwritten-");
    writeFileSync(ledgerFile(repo),
      JSON.stringify({ seq: 1, type: "ParticipantLaunchResult", payload: { participant: "cursor", reason: "exit", exitCode: 0 } }) + "\n" +
      JSON.stringify({ seq: 2, type: "EffectProposed", payload: { id: "ef_1", kind: "file.write", idempotencyKey: "hook:write:app.py:deadbeef" } }) + "\n");
    observe(repo, { chainHead: GENESIS });
    const p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "a ledger nothing minted proved a governed vendor");
    assert.match(p.why, /nothing minted it/, p.why);
  });

  test("editing one field of a genuine ledger breaks it", () => {
    // The realistic attack, and the one the chain is actually good for: not
    // fabricating 52 events, but changing an exit code, or adding a `hook:`
    // prefix to an effect that never went through a hook.
    const repo = repoWithLedger("stwin-obs-tampered-");
    const head = headOf(repo);
    const lines = linesOf(repo);
    const e = JSON.parse(lines[1]);
    e.payload.exitCode = 1;
    lines[1] = JSON.stringify(e);
    writeFileSync(ledgerFile(repo), lines.join("\n") + "\n");
    observe(repo, { chainHead: head });
    const p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "a rewritten payload survived verification");
    assert.match(p.why, /payload tampered/, p.why);
  });

  test("corroboration must be found INSIDE the chain, not beside it", () => {
    // The ordering bug this is written against: verify the chain, then scan the
    // raw file separately, and one appended unchained line carries the proof
    // past both checks — the chain because it stopped before the line, the scan
    // because it never asked whether the line was chained.
    const repo = repoWithLedger("stwin-obs-appended-", { withEffect: false });
    const head = headOf(repo);
    writeFileSync(ledgerFile(repo), readFileSync(ledgerFile(repo), "utf8") +
      JSON.stringify({ seq: 3, type: "EffectProposed", payload: { id: "ef_1", idempotencyKey: "hook:write:app.py:forged" } }) + "\n");
    observe(repo, { chainHead: head });
    const p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "an unchained line appended to a real chain was read as evidence");
  });

  test("a record cannot be removed from the middle", () => {
    const repo = repoWithLedger("stwin-obs-deleted-");
    const head = headOf(repo);
    const lines = linesOf(repo);
    lines.splice(1, 1);                       // delete the launch record
    writeFileSync(ledgerFile(repo), lines.join("\n") + "\n");
    observe(repo, { chainHead: head });
    assert.equal(provenBy(cursorAdapter(), repo).proven, false,
      "deleting an inconvenient event left a chain that still verified");
  });

  test("an artefact that does not commit to its ledger is refused", () => {
    const repo = repoWithLedger("stwin-obs-nohead-");
    observe(repo, { chainHead: undefined });
    let p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "an artefact naming no chain head still vouched for a ledger");
    assert.match(p.why, /chainHead/, p.why);

    observe(repo, { chainHead: "f".repeat(64) });
    p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "an artefact whose head disagrees with the chain was believed");
    assert.match(p.why, /disagree/, p.why);
  });

  test("a different genuine ledger cannot inherit an artefact's pin", () => {
    // Both chains are real. The pin is what stops one mission's evidence
    // vouching for another's artefact — chain validity alone cannot.
    const a = repoWithLedger("stwin-obs-swapA-");
    const b = repoWithLedger("stwin-obs-swapB-");
    observe(a);
    cpSync(ledgerFile(b), ledgerFile(a));
    assert.equal(provenBy(cursorAdapter(), a).proven, false,
      "a ledger from another mission inherited this artefact's blessing");
  });

  test("an empty ledger is not a chain of length zero", () => {
    // §38, at the one place it is easy to get backwards: `GENESIS` is a
    // perfectly valid head for an empty file, so "verified" and "evidence" have
    // to be different questions.
    const repo = repoWithLedger("stwin-obs-emptychain-");
    observe(repo);
    writeFileSync(ledgerFile(repo), "");
    const p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "an empty file verified as a chain and proved a vendor");
    assert.match(p.why, /empty/, p.why);
  });

  test("the artefact may not claim more than the chain records", () => {
    // The `*_source` defect: a field a reader takes for evidence and the code
    // reads not at all. `launch` and `missionId` were exactly that shape.
    const repo = repoWithLedger("stwin-obs-launchlie-");
    observe(repo, { launch: { exitCode: 0, moved: true, inert: false, durationMs: 1234 } });
    assert.equal(provenBy(cursorAdapter(), repo).proven, true,
      "a launch block agreeing with the chain was refused — the check is too tight to be useful");

    observe(repo, { launch: { exitCode: 0, moved: true, inert: false, durationMs: 99999 } });
    let p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "an artefact overstated the run and nothing compared it to the ledger");
    assert.match(p.why, /durationMs/, p.why);

    observe(repo, { launch: { exitCode: 0, moved: false, inert: false, durationMs: 1234 } });
    assert.equal(provenBy(cursorAdapter(), repo).proven, false,
      "an artefact claiming the participant did not move was accepted over a chain saying it did");

    observe(repo, { missionId: "mi_SOMETHINGELSE" });
    p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, false, "an artefact named a mission its own ledger is not of");
    assert.match(p.why, /mission/, p.why);
  });

  test("the chain verifier fails closed on every shape a file can take", () => {
    // It reads bytes out of the tree a participant edits. Every input is a
    // verdict, never an exception — the `participants.json` lesson, applied to
    // the one function whose `throw` would reach `provenBy` uncaught.
    for (const body of ["", "   ", "{oops", "null\n", "[]\n", '"a string"\n', "{}\n",
                        '{"seq":1,"type":"X","payload":{}}\n',
                        '{"seq":1,"prev":"","hash":"","type":"X","payload":{}}\n']) {
      const v = verifyObservedChain(body);
      assert.equal(v.ok, false, `verifyObservedChain accepted ${JSON.stringify(body)}`);
      assert.ok(v.reason, `a refusal with no reason for ${JSON.stringify(body)}`);
    }
    assert.equal(verifyObservedChain(undefined).ok, false, "undefined verified as a chain");
    assert.equal(verifyObservedChain(null).ok, false, "null verified as a chain");

    // And it agrees with the writer: what `Log` produces, this accepts. A
    // verifier that refuses everything is not a verifier.
    const repo = repoWithLedger("stwin-obs-verifier-");
    const v = verifyObservedChain(readFileSync(ledgerFile(repo), "utf8"));
    assert.equal(v.ok, true, `the real Log's output failed chain verification: ${v.reason}`);
    assert.equal(v.events.length, 3, "the verifier lost events the writer wrote");
    assert.equal(v.head, headOf(repo), "the verifier disagrees with the ledger about its own head");
  });

  test("the REAL committed evidence is a chain, not a copy somebody typed", (t) => {
    // The point of the whole exercise. If this goes red, the 2026-08-11 Cursor
    // run must be REPEATED — the artefact cannot be repaired by editing, which
    // is exactly the property being bought.
    const artefact = observationPath(REPO, "cursor");
    // The public tree drops the Cursor record (D6, W2.4): say so, rather than
    // passing on evidence nobody read.
    const notMeasured = droppedFromPublicTree("observed/cursor.json", REPO);
    if (notMeasured) return t.skip(notMeasured);
    if (!existsSync(artefact)) return;                    // covered by the property test
    const o = JSON.parse(readFileSync(artefact, "utf8"));
    const v = verifyObservedChain(readFileSync(join(REPO, o.ledger), "utf8"));
    assert.equal(v.ok, true, `the committed Cursor evidence is not a valid chain: ${v.reason}`);
    assert.equal(v.head, o.chainHead, "the committed artefact does not commit to its own ledger");
    assert.ok(v.events.length >= 2, "the committed chain is too short to carry a launch and an effect");
  });

  // ── AND IT DISCRIMINATES ──────────────────────────────────────────────────
  // A check that refuses everything is not a check. This is the negative
  // control living in the suite: a complete, ledger-backed observation DOES
  // clear the marker, so the mechanism has a reachable true branch and the day
  // the founder gets the run, the flip is evidence and not an edit.
  test("a complete observation the ledger backs up does clear it", () => {
    const repo = repoWithLedger("stwin-obs-good-");
    observe(repo);
    const p = provenBy(cursorAdapter(), repo);
    assert.equal(p.proven, true, `a genuine observed run failed to prove the adapter: ${p.why}`);
    assert.equal(unprovenReason(cursorAdapter(), repo), null,
      "a corroborated run left the adapter still calling itself unproven");

    // And the registry — which is what the supervisor reads, and therefore what
    // reaches the ledger — reflects it without supervise.js knowing any of this.
    const reg = new ParticipantRegistry(DEFAULT_ADAPTERS, { repo });
    assert.equal(reg.get("cursor").unproven, null,
      "the registry did not derive the marker from the evidence");
    // …and the default, repo-less registry still fails closed.
    assert.ok(new ParticipantRegistry().get("cursor").unproven,
      "a registry with nowhere to check assumed proven");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// The discipline applies to EVERY governed adapter, not to the one it was
// written about.
//
// This file was written while `cursor` was the adapter being argued over, and
// every test above names `cursorAdapter()`. The asymmetry that produced was
// found on 2026-08-22: `claude-code`, the flagship path and the one the
// product's central claim rests on, was exempt. `provenBy` passed it — but for
// the wrong reason, and its own words said so: *"the adapter makes no unproven
// claim."* It was proven by silence. Nothing checked that an observation
// existed, so the claim could live as a sentence in a markdown file whose
// mission id, commit and head appeared nowhere else in the tree.
//
// A discipline that polices one adapter is not a discipline, it is a grudge
// against one adapter. This holds every adapter that declares `governance` to
// the same evidence: an observation file, naming a ledger, whose hash chain
// still verifies from genesis.
// ─────────────────────────────────────────────────────────────────────────────
describe("every governed adapter is watched, not just the one this file was written about", () => {
  const governed = () => DEFAULT_ADAPTERS.filter((a) => a.governance && !a.unproven);

  test("there is at least one, or this test has stopped testing", () => {
    assert.ok(governed().length > 0,
      "no adapter declares governance without also declaring itself unproven — "
      + "if that is deliberate, this test must be rewritten rather than left passing on an empty set");
  });

  for (const adapter of DEFAULT_ADAPTERS.filter((a) => a.governance && !a.unproven)) {
    test(`${adapter.id} carries an observation whose chain verifies`, () => {
      const obs = observationPath(REPO, adapter.id);
      assert.ok(existsSync(obs),
        `${adapter.id} declares governance and claims no exemption, but ${obs} does not exist. `
        + `Either observe a live run and write the artefact, or add an \`unproven\` reason — `
        + `what it may not do is be proven by nobody having asked.`);

      const body = JSON.parse(readFileSync(obs, "utf8"));
      assert.equal(body.adapter, adapter.id, `${obs} describes ${body.adapter}, not ${adapter.id}`);
      assert.equal(body.command, adapter.command,
        `${obs} observed \`${body.command}\`; the adapter runs \`${adapter.command}\``);

      const ledger = resolve(dirname(obs), body.ledger.replace(/^observed\//, ""));
      assert.ok(existsSync(ledger), `${obs} names a ledger that is not there: ${body.ledger}`);
      const chain = verifyObservedChain(readFileSync(ledger, "utf8"));
      assert.equal(chain.ok, true,
        `the ledger behind ${adapter.id}'s observation does not verify: ${chain.reason}`);
      assert.equal(chain.head, body.chainHead,
        `${obs} records head ${String(body.chainHead).slice(0, 16)}… and the ledger ends at ${String(chain.head).slice(0, 16)}…`);
    });
  }
});

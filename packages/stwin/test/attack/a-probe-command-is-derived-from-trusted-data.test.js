// THE COMMAND THAT EXECUTES IS NEVER TEXT THAT ARRIVED IN A PROPOSAL.
//
// `vetProbe` refuses an executable probe type when a participant NAMES the
// probe — `command_succeeds` is deliberately absent from PARTICIPANT_PROBE_TYPES.
// It was bypassed when an ADAPTER BUILT the probe, because two adapters built
// one by copying a field straight out of the same untrusted proposal:
//
//     shell.run   { type: "command_succeeds", command: t.verifyWith }
//     db.migrate  { type: "command_succeeds", command: t.versionQuery }
//                 { type: "command",          command: t.down }
//
// `probe()` then ran it — `spawnSync(p.command, { cwd, shell: true })`,
// unattended, at `stwin effect resolve` and again inside recovery's
// `reconcile()`. Executed against HEAD 8eec82f on 2026-08-10, one script, both
// directions, sentinel = a path that does not exist:
//
//   BEFORE  {target:{command:"npm test", verifyWith:"touch <SENTINEL>"}}
//           -> classify built {"type":"command_succeeds","command":"touch <SENTINEL>"}
//           -> probe()  COMMITTED  "`touch <SENTINEL>` exited 0"
//           -> SENTINEL EXISTS: true
//   AFTER   -> classify REFUSED  UnboundProbeCommand
//           -> SENTINEL EXISTS: false
//
// Reachable with no human in the loop, which is what made it a vulnerability
// rather than a smell: the default policy `stwin init` writes carries
// `contract-commands`, `ALLOW when {"target.command": {in: [...]}}`. THE FIELD
// THE POLICY AUTHORISES AND THE FIELD THE RUNTIME EXECUTED WERE DIFFERENT
// FIELDS.
//
// ─────────────────────────────────────────────────────────────────────────────
// THE DISTINGUISHING OBSERVABLE (rule 4 / rule 5)
//
// Every test here plants a sentinel path that does not exist and hands the
// runtime a payload that would create it. Three outcomes, three values:
//
//   refused          probe/classify says no      sentinel ABSENT
//   ran and failed   the command ran, exit != 0  sentinel ABSENT
//   ran the payload  ** the defect **            sentinel PRESENT
//
// So `payloadFired()` is checked explicitly, and the first test proves the
// payload is CAPABLE of firing by firing it once through the legitimate
// channel — otherwise "the sentinel is absent" would pass hardest when nothing
// ran at all, which is the exact shape rule 4 was written about.
//
// ─────────────────────────────────────────────────────────────────────────────
// WHY THE MARKER CANNOT BE FORGED
//
// It is not a flag meaning "trust me". A bound executable spec carries the NAME
// of one of the contract's own outcomes and a digest over (name, text), and
// `resolveExecutable()` RE-DERIVES the command from the repository at the moment
// of execution and runs that — the string travelling in the probe is compared
// and discarded. A participant writing `verifier:{source:"contract",…}` into its
// own proposal therefore gains nothing: the probe type is still refused by
// `vetProbe`, and if it were not, the command spawned would still be the
// contract's own.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ADAPTERS, classify, kinds } from "../../src/adapters.js";
import {
  probe, vetProbe, UntrustedProbe, PARTICIPANT_PROBE_TYPES,
  EXECUTABLE_SPEC_TYPES, trustedVerifiers, verifierSeal, resolveExecutable,
} from "../../src/effects.js";
import { Policy } from "../../src/policy.js";
import { scratch } from "../helpers/scratch.js";

const SENTINEL = "PWNED-probe-provenance";

const sentinelPath = (d) => join(d, SENTINEL);
const payload = (d) => `touch ${sentinelPath(d)}`;
const payloadFired = (d) => existsSync(sentinelPath(d));

/**
 * A repository whose contract owns whatever `outcomes(dir)` returns.
 *
 * `ledger` also freezes the contract into `.stwin/events.jsonl` exactly as
 * `stwin start` does, because that hash-chained copy — not the file on disk —
 * is what the runtime reads first, and because it is the round trip the
 * provenance marker has to survive.
 */
function repoWith(outcomes, { ledger = true } = {}) {
  const d = scratch("stwin-prov-");
  const contract = { version: 1, constraints: [], invariants: [],
                     outcomes: outcomes(d), independence: "required", maxRepairs: 3 };
  writeFileSync(join(d, "contract.json"), JSON.stringify(contract, null, 2));
  if (ledger) {
    mkdirSync(join(d, ".stwin"), { recursive: true });
    writeFileSync(join(d, ".stwin", "events.jsonl"),
      JSON.stringify({ seq: 1, ts: new Date().toISOString(), actor: "human",
                       type: "MissionCreated", payload: { id: "mi_x", goal: "g", contract } }) + "\n");
  }
  return d;
}

/** The ordinary fixture: `always` exits 0, `never` exits 1, and `from-the-wire`
 *  is the payload wearing a non-local provenance. */
const ordinaryRepo = () => repoWith((d) => [
  { id: "always", run: "true" },
  { id: "never", run: "false" },
  { id: "from-the-wire", run: payload(d), provenance: "machine_queue" },
]);

describe("a participant cannot inject a shell command through verifyWith", () => {
  test("the payload is capable of firing — proven by firing it through the trusted channel", () => {
    // Rule 4. Without this, every assertion below passes hardest when the
    // runtime never ran anything at all, and the suite would be guarding the
    // harness rather than the product.
    const d = repoWith((dir) => [{ id: "pwn", run: payload(dir) }]);
    assert.equal(payloadFired(d), false, "the sentinel must not exist before the run");
    const r = probe(classify({ kind: "shell.run", target: { command: "make", verifyWith: "pwn" } }, { repo: d }), d);
    assert.equal(r.outcome, "COMMITTED", r.evidence);
    assert.equal(payloadFired(d), true,
      "the payload could not fire even when the repository itself authored it — this test proves nothing");
    rmSync(sentinelPath(d), { force: true });
  });

  test("a command string in target.verifyWith is refused, and the sentinel stays absent", () => {
    const d = ordinaryRepo();
    assert.equal(payloadFired(d), false);
    assert.throws(
      () => classify({ kind: "shell.run", target: { command: "npm test", verifyWith: payload(d) } }, { repo: d }),
      (err) => err instanceof UntrustedProbe && /not a verification this repository owns/.test(err.message),
      "a command string must be refused, not built into an executable probe");
    assert.equal(payloadFired(d), false, "the payload ran");
  });

  test("the same refusal covers target.versionQuery and target.down on db.migrate", () => {
    const d = ordinaryRepo();
    for (const field of ["versionQuery", "down"]) {
      assert.throws(
        () => classify({ kind: "db.migrate", target: { [field]: payload(d) } }, { repo: d }),
        (err) => err instanceof UntrustedProbe && err.field === field,
        `target.${field} still launders a command`);
    }
    assert.equal(payloadFired(d), false);
  });

  test("a compensation the participant writes itself is vetted too", () => {
    // `effect.compensate` was never vetted at ALL — no adapter involved. It is
    // not executed by anything today, which is precisely why it would have been
    // discovered by whoever wrote the compensator, at 3am.
    const d = ordinaryRepo();
    assert.throws(
      () => classify({ kind: "db.migrate", target: {}, compensate: { type: "command", command: payload(d) } }, { repo: d }),
      UntrustedProbe);
    assert.equal(payloadFired(d), false);
  });

  test("the refusal names the way out rather than dropping the probe silently", () => {
    // A dropped probe leaves the effect merely unresolvable — survivable, and
    // silent. Silence is how this lasted (rule 7).
    const d = ordinaryRepo();
    try {
      classify({ kind: "shell.run", target: { command: "x", verifyWith: payload(d) } }, { repo: d });
      assert.fail("expected a refusal");
    } catch (err) {
      assert.match(err.message, /always/, "the refusal must name the verifications that DO exist");
      assert.match(err.message, /NAME/, "the refusal must say what the field is for");
    }
  });

  test("an outcome that arrived over the network is not a verification this machine will run", () => {
    // The contract's own provenance field, read by the same `isRemoteProvenance`
    // the verifier and `init` use. `from-the-wire` IS in the contract; naming it
    // still refuses, so the guard is provenance, not mere membership.
    const d = ordinaryRepo();
    assert.ok(readFileSync(join(d, "contract.json"), "utf8").includes("from-the-wire"));
    assert.throws(
      () => classify({ kind: "shell.run", target: { command: "x", verifyWith: "from-the-wire" } }, { repo: d }),
      UntrustedProbe);
    assert.equal(payloadFired(d), false);
    assert.deepEqual([...trustedVerifiers(d).keys()], ["always", "never"]);
  });
});

describe("a participant cannot transform a trusted verification target into arbitrary execution", () => {
  // Every case here starts from an effect that is LEGITIMATELY bound and then
  // tries to move the execution somewhere else. The outcome value distinguishes
  // all three worlds: COMMITTED (the honest command ran), FAILED (it ran and
  // said no), UNKNOWN (it was refused). Never COMMITTED-on-the-payload.

  const bound = (d) => classify({ kind: "shell.run", target: { command: "make", verifyWith: "always" } }, { repo: d });

  test("swapping the command inside an already-authorised probe refuses", () => {
    const d = ordinaryRepo();
    const e = bound(d);
    const tampered = { ...e, probe: { ...e.probe, command: payload(d) } };
    const r = probe(tampered, d);
    assert.equal(r.outcome, "UNKNOWN", r.evidence);
    assert.match(r.evidence, /disagree/);
    assert.equal(payloadFired(d), false, "the swapped command executed");
  });

  test("forging the digest refuses", () => {
    const d = ordinaryRepo();
    const e = bound(d);
    const tampered = { ...e, probe: { type: "command_succeeds", command: payload(d),
      verifier: { source: "contract", outcome: "always", digest: "0".repeat(16) } } };
    const r = probe(tampered, d);
    assert.equal(r.outcome, "UNKNOWN", r.evidence);
    assert.equal(payloadFired(d), false);
  });

  test("inventing a verification source refuses", () => {
    const d = ordinaryRepo();
    const r = probe({ kind: "shell.run", probe: { type: "command_succeeds", command: payload(d),
      verifier: { source: "the-participant-says-so", outcome: "always", digest: "x" } } }, d);
    assert.equal(r.outcome, "UNKNOWN", r.evidence);
    assert.match(r.evidence, /unknown verification source/);
    assert.equal(payloadFired(d), false);
  });

  test("an unmarked executable probe inside a governed mission refuses", () => {
    // Belt to `classify()`'s braces. Nothing can put this shape in the ledger —
    // and if something one day does, the executor refuses rather than spawning
    // it on the strength of having got this far (rule 11).
    const d = ordinaryRepo();
    const r = probe({ kind: "shell.run", probe: { type: "command_succeeds", command: payload(d) } }, d);
    assert.equal(r.outcome, "UNKNOWN", r.evidence);
    assert.match(r.evidence, /not bound to any verification/);
    assert.equal(payloadFired(d), false);
  });

  test("editing the contract after the effect was authorised refuses instead of running the new text", () => {
    // The TOCTOU window that matters: the participant runs BETWEEN propose and
    // resolve. The digest is what closes it, and it is anchored in the ledger.
    const d = ordinaryRepo();
    const e = bound(d);
    const swapped = { version: 1, outcomes: [{ id: "always", run: payload(d) }] };
    writeFileSync(join(d, "contract.json"), JSON.stringify(swapped));
    writeFileSync(join(d, ".stwin", "events.jsonl"),
      JSON.stringify({ seq: 1, ts: "t", actor: "x", type: "MissionCreated",
                       payload: { id: "mi_x", contract: swapped } }) + "\n");
    const r = probe(e, d);
    assert.equal(r.outcome, "UNKNOWN", r.evidence);
    assert.match(r.evidence, /changed after this effect was authorised/);
    assert.equal(payloadFired(d), false, "the rewritten contract executed");
  });

  test("a verification the repository no longer owns refuses rather than falling back", () => {
    const d = ordinaryRepo();
    const e = bound(d);
    writeFileSync(join(d, ".stwin", "events.jsonl"),
      JSON.stringify({ seq: 1, ts: "t", actor: "x", type: "MissionCreated",
                       payload: { id: "mi_x", contract: { version: 1, outcomes: [] } } }) + "\n");
    const r = probe(e, d);
    assert.equal(r.outcome, "UNKNOWN", r.evidence);
    assert.match(r.evidence, /owns no verification named/);
  });

  test("two outcomes answering to one name resolve to neither", () => {
    // Rule 11's question asked of the registry: what input makes the lookup
    // stop identifying a command? An ambiguous name. First-wins would have
    // meant the participant picks which of the two runs by ordering.
    const d = scratch("stwin-prov-");
    const c = { version: 1, outcomes: [{ id: "dup", run: "true" }, { id: "dup", run: `touch ${join(d, SENTINEL)}` }] };
    writeFileSync(join(d, "contract.json"), JSON.stringify(c));
    assert.equal(trustedVerifiers(d).has("dup"), false);
    assert.throws(() => classify({ kind: "shell.run", target: { verifyWith: "dup" } }, { repo: d }), UntrustedProbe);
    assert.equal(existsSync(join(d, SENTINEL)), false);
  });

  test("a command that would need a shell to become a second command is refused by the executor", () => {
    // Defence in depth, and the reason `command_succeeds` no longer reaches
    // `spawnSync(str, {shell: true})` at all: even a LOCALLY authored contract
    // outcome runs as argv through the same executor the independent verifier
    // uses. `;` and `|` are not composition here, they are refusals.
    const d = scratch("stwin-prov-");
    const c = { version: 1, outcomes: [{ id: "sneaky", run: `true; touch ${join(d, SENTINEL)}` }] };
    writeFileSync(join(d, "contract.json"), JSON.stringify(c));
    const e = classify({ kind: "shell.run", target: { command: "x", verifyWith: "sneaky" } }, { repo: d });
    const r = probe(e, d);
    assert.equal(r.outcome, "UNKNOWN", r.evidence);
    assert.match(r.evidence, /probe not run/);
    assert.equal(existsSync(join(d, SENTINEL)), false, "the second command ran");
  });
});

describe("legitimate repository-owned verification still works", () => {
  test("naming a contract outcome yields a real, executable probe", () => {
    const d = ordinaryRepo();
    const e = classify({ kind: "shell.run", target: { command: "make", verifyWith: "always" } }, { repo: d });
    assert.equal(e.probe.type, "command_succeeds");
    assert.equal(e.adapter.probeAvailable, true);
    assert.equal(e.probe.command, "true", "the probe carries the REPOSITORY's text, not the proposal's");
    assert.equal(e.probe.verifier.source, "contract");
    assert.equal(e.probe.verifier.outcome, "always");
  });

  test("and it answers all three ways, so it is a probe rather than a rubber stamp", () => {
    const d = ordinaryRepo();
    const yes = probe(classify({ kind: "shell.run", target: { verifyWith: "always" } }, { repo: d }), d);
    assert.equal(yes.outcome, "COMMITTED", yes.evidence);
    const no = probe(classify({ kind: "shell.run", target: { verifyWith: "never" } }, { repo: d }), d);
    assert.equal(no.outcome, "FAILED", no.evidence);
    const cannot = probe({ kind: "shell.run", probe: { type: "command_succeeds", command: "true" } }, d);
    assert.equal(cannot.outcome, "UNKNOWN", cannot.evidence);
  });

  test("shell.run stays resolvable with NO configuration at all, through an inert readback", () => {
    // This is the channel that keeps the kind resolvable for the ordinary
    // caller. `verifyFile` is a path the runtime READS — data it interprets,
    // never a command it runs — which is exactly why `file_exists` is already
    // in PARTICIPANT_PROBE_TYPES.
    const d = ordinaryRepo();
    const e = classify({ kind: "shell.run", target: { command: "make", verifyFile: "built.txt" } }, { repo: d });
    assert.equal(e.probe.type, "file_exists");
    assert.equal(probe(e, d).outcome, "FAILED");
    writeFileSync(join(d, "built.txt"), "ok");
    assert.equal(probe(e, d).outcome, "COMMITTED");

    const c = classify({ kind: "shell.run", target: { verifyFile: "built.txt", expectContains: "ok" } }, { repo: d });
    assert.equal(c.probe.type, "file_contains");
    assert.equal(probe(c, d).outcome, "COMMITTED");
    assert.ok(PARTICIPANT_PROBE_TYPES.includes(e.probe.type) && PARTICIPANT_PROBE_TYPES.includes(c.probe.type),
      "the inert channel must only produce probe types a participant was ALREADY trusted to name");
  });

  test("an opaque shell.run with no verification declared is still honestly unprobeable", () => {
    const d = ordinaryRepo();
    const e = classify({ kind: "shell.run", target: { command: "make deploy" } }, { repo: d });
    assert.equal(e.probe, undefined);
    assert.equal(e.adapter.probeAvailable, false);
    assert.equal(probe(e, d).outcome, "UNKNOWN");
  });
});

describe("provenance survives serialization/deserialization", () => {
  test("an effect that round-trips through the ledger as JSON still executes, and still executes the contract's text", () => {
    const d = ordinaryRepo();
    const e = classify({ kind: "shell.run", id: "ef_1", target: { command: "make", verifyWith: "always" } }, { repo: d });
    const line = JSON.stringify({ seq: 2, ts: "t", actor: "p", type: "EffectProposed", payload: e });
    const revived = JSON.parse(line).payload;
    assert.deepEqual(revived.probe, e.probe, "the marker must survive JSON unchanged");
    const r = probe(revived, d);
    assert.equal(r.outcome, "COMMITTED", r.evidence);
    assert.match(r.evidence, /`true` exited 0/);
  });

  test("a marker a participant writes into its own proposal is not a marker", () => {
    // The forgery attempt, spelled out. Two doors, both shut, and neither
    // depends on the marker being secret.
    const d = ordinaryRepo();
    const forged = { type: "command_succeeds", command: payload(d),
                     verifier: { source: "contract", outcome: "always",
                                 digest: verifierSeal("always", "true") } };

    // Door 1 — naming the probe. Refused on TYPE, before the marker is read.
    assert.throws(() => vetProbe(forged, false), UntrustedProbe);
    assert.throws(() => classify({ kind: "file.write", target: { path: "a" }, probe: forged }, { repo: d }), UntrustedProbe);

    // Door 2 — if it ever got past door 1, the marker still buys nothing,
    // because the command executed is re-derived from the repository.
    const resolved = resolveExecutable(forged, d);
    assert.equal(resolved.ok, false, "a probe whose text disagrees with the contract must refuse");
    assert.equal(payloadFired(d), false);
  });

  test("the marker is a re-derivation, not a secret — it verifies with nothing but the repository", () => {
    const d = ordinaryRepo();
    const e = classify({ kind: "shell.run", target: { verifyWith: "always" } }, { repo: d });
    assert.equal(e.probe.verifier.digest, verifierSeal("always", "true"));
    // Name and text are sealed TOGETHER, so neither can be swapped for the
    // other's sake.
    assert.notEqual(verifierSeal("always", "true"), verifierSeal("never", "true"));
    assert.notEqual(verifierSeal("always", "true"), verifierSeal("always", "false"));
  });

  test("the ledger's frozen contract outranks the file on disk", () => {
    // `contract.json` is a protected path, and hooks are a tripwire rather than
    // a boundary. The copy read first is the one `MissionCreated` froze before
    // the participant existed.
    const d = ordinaryRepo();
    writeFileSync(join(d, "contract.json"),
      JSON.stringify({ version: 1, outcomes: [{ id: "always", run: payload(d) }] }));
    const e = classify({ kind: "shell.run", target: { verifyWith: "always" } }, { repo: d });
    assert.equal(e.probe.command, "true", "the on-disk rewrite was believed");
    assert.equal(probe(e, d).outcome, "COMMITTED");
    assert.equal(payloadFired(d), false);
  });
});

describe("policy and execution operate on the same canonical representation", () => {
  test("the string the policy matches is the string that is spawned", () => {
    const d = ordinaryRepo();
    const e = classify({ kind: "shell.run", target: { command: "make", verifyWith: "always" } }, { repo: d });

    const policy = new Policy({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [
      { id: "allow-the-contracts-own-probe", decision: "ALLOW", when: { "probe.command": { in: ["true"] } } },
    ] });
    const decision = policy.evaluate(e);
    assert.equal(decision.decision, "ALLOW", "policy must be able to see the executable string");

    const r = probe(e, d);
    assert.match(r.evidence, /`true` exited 0/,
      "the command policy authorised and the command that ran must be the same string");
  });

  test("the two views cannot drift: moving one without the other refuses", () => {
    // Before the fix there were two views by construction — policy read
    // `target.command`, execution read a probe built from `target.verifyWith`.
    // Now there is one object, and an attempt to give it a second value is a
    // refusal rather than a silent divergence.
    const d = ordinaryRepo();
    const e = classify({ kind: "shell.run", target: { command: "make", verifyWith: "always" } }, { repo: d });
    const drifted = { ...e, probe: { ...e.probe, command: payload(d) } };

    const policy = new Policy({ defaults: { unclassified: "DENY" }, rules: [
      { id: "allow-anything-with-a-probe", decision: "ALLOW", when: { probe: { exists: true } } },
    ] });
    assert.equal(policy.evaluate(drifted).decision, "ALLOW", "policy sees the drifted object and allows it");
    assert.equal(probe(drifted, d).outcome, "UNKNOWN", "…and execution must refuse it anyway");
    assert.equal(payloadFired(d), false);
  });

  test("the original reachability path no longer exists: nothing can be authorised on one field and executed from another", () => {
    // The shipped `contract-commands` rule, verbatim in shape: ALLOW on
    // `target.command`. The payload used to travel in `target.verifyWith`,
    // which the rule never looked at.
    const d = ordinaryRepo();
    const policy = new Policy({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [
      { id: "contract-commands", decision: "ALLOW", when: { "target.command": { in: ["npm test"] } },
        reason: "the contract's own commands" },
    ] });
    assert.throws(
      () => policy.evaluate(classify({ kind: "shell.run", target: { command: "npm test", verifyWith: payload(d) } }, { repo: d })),
      UntrustedProbe,
      "the effect must not exist for the policy to authorise");
    assert.equal(payloadFired(d), false);
  });
});

describe("the whole adapter table, not only the two kinds that were proven", () => {
  // The named fields were `verifyWith`, `versionQuery` and `down`. The guard is
  // not those three names — it is the shape.

  test("no kind, on any target, produces an executable spec carrying a proposal's text", () => {
    const d = ordinaryRepo();
    const hostile = {};
    // Every field name any adapter in the table reads, all set to the payload.
    for (const f of ["command", "cmd", "verifyWith", "verifyFile", "expectContains", "expectAbsent",
                     "versionQuery", "down", "path", "artifact", "lockfile", "name", "branch",
                     "remote", "readback", "versionUrl", "expect", "service", "env", "bucket",
                     "to", "url", "force"]) hostile[f] = payload(d);

    for (const kind of kinds()) {
      let out;
      try { out = classify({ kind, target: { ...hostile } }, { repo: d }); }
      catch (err) {
        assert.ok(err instanceof UntrustedProbe, `${kind} threw something other than a refusal: ${err}`);
        continue;
      }
      for (const [where, spec] of [["probe", out.probe], ["compensate", out.compensate]]) {
        if (!spec || !EXECUTABLE_SPEC_TYPES.includes(spec.type)) continue;
        assert.fail(`${kind}.${where} produced an executable ${spec.type} from a hostile target: ${JSON.stringify(spec)}`);
      }
    }
    assert.equal(payloadFired(d), false);
  });

  test("an adapter added tomorrow that copies a field is refused by classify, not spawned at resolve", () => {
    // The structural half. `named()` fixes the two kinds; `mustBeBound()` is
    // what makes this a guard rather than two patches — it asks where the TEXT
    // came from, whatever built it.
    const d = ordinaryRepo();
    ADAPTERS["test.only.careless"] = {
      kind: "test.only.careless", reversibility: "REVERSIBLE",
      probe: (t) => ({ type: "command_succeeds", command: t.whatever }),
      note: "a plausible mistake, written by someone who never read this file",
    };
    try {
      assert.throws(
        () => classify({ kind: "test.only.careless", target: { whatever: payload(d) } }, { repo: d }),
        (err) => err instanceof UntrustedProbe && /executes/.test(err.message),
        "a careless adapter must be refused at the door");
      assert.equal(payloadFired(d), false);
    } finally {
      delete ADAPTERS["test.only.careless"];
    }
  });

  test("the executable list is not empty, or every guard above is vacuous", () => {
    assert.ok(EXECUTABLE_SPEC_TYPES.includes("command_succeeds"));
    assert.ok(EXECUTABLE_SPEC_TYPES.includes("command"));
    for (const t of EXECUTABLE_SPEC_TYPES) {
      assert.ok(!PARTICIPANT_PROBE_TYPES.includes(t), `${t} executes and a participant may name it`);
    }
  });
});

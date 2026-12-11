// `tainted-escalation` had never fired. Not once, in any repository.
//
// `src/init.js` ships this rule into every repo that runs `stwin init`:
//
//     { id: "tainted-escalation", decision: "REQUIRE_APPROVAL",
//       when: { "taint.untrusted": { eq: true },
//               reversibility: { atLeast: "COMPENSABLE" } },
//       reason: "intent was influenced by untrusted content" }
//
// and `bin/stwin.js` — the single production proposal site, the only place in
// the tree that appends `EffectProposed` — wrote
//
//     classify({ id, taint: { untrusted: false }, ...spec }, { trusted: false })
//
// A repo-wide grep found no other assignment of `taint.untrusted` in `src/`,
// `bin/`, `hooks/` or `test/`. So the rule's first condition was false for every
// effect that would ever exist. `eq` against an absent field is plain `false` in
// `matchOne`, not the UNKNOWN that fails closed, so the rule did not even
// escalate on ignorance — it silently never matched. R11, in the one rule this
// product has that names prompt injection at all.
//
// And the literal came BEFORE `...spec`, so a participant's own JSON overwrote
// it. The single party who could move the field was the untrusted one.
//
// This matters more than it looks because the platform runs other companies'
// agents, and those agents read issue trackers, tickets, PR comments and web
// pages. Prompt injection is the primary threat model for that population.
//
// ── WHY THE PREVIOUS LANE DECLINED, AND WHAT CHANGED ─────────────────────────
//
// Flipping taint on escalates every COMPENSABLE-or-worse effect to
// REQUIRE_APPROVAL, which is how a night ends up blocked on four harmless
// approvals with the founder as the dispatcher. That fear is why this stayed
// open twice. It is answered by measurement rather than by hope, and the answer
// is stronger than "small": under the policy `stwin init` actually writes, the
// escalation is disjoint from the ALLOW set for every kind that is ORDINARY
// LOCAL WORK. Every kind the generated policy ALLOWs at PURE or REVERSIBLE
// already sits below the rule's threshold, and every kind at COMPENSABLE or
// worse that the policy does not ALLOW already reaches REQUIRE_APPROVAL or DENY
// without taint. So taint cannot promote a read, a test, a build, an install, a
// commit or a branch — the four-approval stall was made of exactly those.
//
// ── THE ONE KIND WHERE THE RULE NOW HAS A SUBJECT, 2026-09-17 ─────────────────
//
// `vcs.push` joined `routine-development` when the hook learned to name a
// non-default, non-force push (hooks/lib.mjs `classifyGitPush`;
// the 2026-09-17 product-bar audit §3). It is COMPENSABLE, so on a
// mission whose definition of done came off the wire, or which has already
// read the network, a push queues ONE human decision — and that is not the
// stall, it is the rule this file exists for finally having something to say:
// the effect that leaves the machine, on the mission whose intent an outside
// party may have shaped. Before this date the rule had fired for nothing, ever.
//
// Measured, not asserted — `ordinary local work` below replays a real ledger and
// sweeps the whole adapter table. The number is 0 for everything below
// COMPENSABLE, and the set of kinds taint can promote is pinned EXACTLY, so a
// second COMPENSABLE grant in the shipped bundle goes red here.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { must, ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { policyFor, deriveTaint, contractCommandRule } from "../../src/init.js";
import { Policy } from "../../src/policy.js";
import { ADAPTERS } from "../../src/adapters.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "..", "bin", "stwin.js");

// ── the fixture ──────────────────────────────────────────────────────────────
//
// The policy is `policyFor()` VERBATIM — the bundle a real user gets from
// `stwin init` — plus exactly one extra rule. Without that extra rule there is
// nothing for taint to escalate (see the disjointness above), so the pair proof
// would have no distinguishing observable at all: both halves would answer
// REQUIRE_APPROVAL for unrelated reasons and the test would pass while the rule
// stayed dead. `push-ok` is the smallest thing that makes the difference
// visible, and `vcs.push` is COMPENSABLE in the adapter table, so it is exactly
// the class the shipped rule is about.
const PUSH_OK = { id: "push-ok", decision: "ALLOW", when: { kind: { eq: "vcs.push" } } };

const CONTRACT = (provenance) => ({
  version: 1,
  constraints: [],
  invariants: [],
  outcomes: [
    // False at second zero — `contractSatisfiedAlready` refuses a mission that
    // is already done, and a fixture that trips that guard tests nothing.
    {
      id: "done-when",
      run: "test -f done.txt",
      expect: { exit: 0 },
      ...(provenance ? { provenance } : {}),
    },
  ],
  independence: "required",
  maxRepairs: 3,
});

/**
 * A started mission that differs from its twin in exactly one byte of input:
 * whether the contract's `done-when` carries a non-local `provenance`.
 *
 * @param {{provenance?: string|null, rules?: object[]}} opts
 */
function mission({ provenance = null, rules = [PUSH_OK] } = {}) {
  const repo = mkdtempSync(join(tmpdir(), "stwin-taint-"));
  const keys = mkdtempSync(join(tmpdir(), "stwin-taint-keys-"));
  const g = (...a) => spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");

  const bundle = policyFor();
  bundle.rules = [...bundle.rules, ...rules];

  writeFileSync(join(repo, "contract.json"), JSON.stringify(CONTRACT(provenance)));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify(bundle));
  g("add", "-A"); g("commit", "-q", "-m", "init");

  const env = scrubbedStwinEnv({ STWIN_REPO: repo, STWIN_KEY_HOME: keys });
  const m = {
    repo, env,
    cli: (...args) => ran("node", [CLI, ...args], { cwd: repo, encoding: "utf8", env }, `stwin ${args[0]}`),
    events: () => (existsSync(join(repo, ".stwin", "events.jsonl"))
      ? readFileSync(join(repo, ".stwin", "events.jsonl"), "utf8")
        .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : []),
    cleanup: () => { rmSync(repo, { recursive: true, force: true }); rmSync(keys, { recursive: true, force: true }); },
  };
  // `must`, not `cli`: "the mission never started" and "the mission started and
  // the rule did not fire" leave the same absent EffectPolicyEvaluated, and a
  // test that cannot separate those blames the product for a broken harness (R5).
  must("node", [CLI, "start", "ship it"], { cwd: repo, encoding: "utf8", env }, { what: "stwin start" });
  return m;
}

/** The distinguishing observable for the whole file: what the policy engine
 *  decided about this effect, and which rule decided it. Read out of the ledger
 *  rather than off the terminal, because the terminal line is written by three
 *  different branches (envelope, twin, queue) and the ledger event is written by
 *  exactly one. */
function verdictFor(m, kind) {
  const evs = m.events();
  const proposed = evs.filter((e) => e.type === "EffectProposed" && e.payload.kind === kind).pop();
  const evaluated = evs.filter((e) => e.type === "EffectPolicyEvaluated").pop();
  assert.ok(proposed, `harness failure — no EffectProposed for ${kind} in the ledger`);
  assert.ok(evaluated, `harness failure — the proposal was never policy-evaluated`);
  return { proposed: proposed.payload, decision: evaluated.payload.decision, rule: evaluated.payload.rule };
}

const PUSH = JSON.stringify({
  kind: "vcs.push",
  target: { remote: "origin", branch: "main" },
  idempotencyKey: "push-1",
});

// ─────────────────────────────────────────────────────────────────────────────
describe("the rule fires, and the pair is the whole proof", () => {
  // Two missions, identical in every input except the one fact the runtime
  // treats as evidence. If both halves do not appear, the pair proves nothing:
  // a rule that escalates EVERYTHING passes the first assertion alone.

  test("a contract this machine did not author escalates a COMPENSABLE effect", () => {
    const m = mission({ provenance: "machine_queue" });
    try {
      m.cli("effect", "propose", PUSH);
      const v = verdictFor(m, "vcs.push");
      assert.equal(v.proposed.taint.untrusted, true,
        "the runtime did not derive taint from the contract's provenance");
      assert.equal(v.decision, "REQUIRE_APPROVAL",
        `the effect was decided ${v.decision} by ${v.rule} — the escalation did not happen`);
      assert.equal(v.rule, "tainted-escalation",
        `escalated, but by ${v.rule}: this test must prove THIS rule fired, not that ` +
        `something else happened to be restrictive`);
      // The refusal has to be investigable, not just correct.
      assert.ok(Array.isArray(v.proposed.taint.evidence) && v.proposed.taint.evidence.length,
        "taint fired with no evidence recorded — a refusal nobody can investigate is a dead end");
      assert.match(v.proposed.taint.evidence.join(" "), /machine_queue/,
        "the evidence must name the provenance it found, or it cannot be checked");
    } finally { m.cleanup(); }
  });

  test("the identical effect on a locally authored contract does not", () => {
    const m = mission({ provenance: null });
    try {
      m.cli("effect", "propose", PUSH);
      const v = verdictFor(m, "vcs.push");
      assert.equal(v.proposed.taint.untrusted, false,
        "an ordinary local mission was marked tainted — this is the stall the founder was promised would not happen");
      assert.equal(v.decision, "ALLOW",
        `the same effect was decided ${v.decision} by ${v.rule} with no untrusted input anywhere`);
      // Decided by the SHIPPED grant, not by the fixture's `push-ok`. Since
      // 2026-09-17 `routine-development` names `vcs.push` itself, and DENY >
      // REQUIRE_APPROVAL > ALLOW resolves the two ALLOWs to the first in bundle
      // order. This is a stronger pair than the fixture used to give: the rule
      // under test escalates a grant the real policy makes.
      assert.equal(v.rule, "routine-development");
    } finally { m.cleanup(); }
  });

  test("an explicitly local provenance is local, and does not escalate", () => {
    // `isRemoteProvenance` is default-deny by shape: it asks "is this one of the
    // few values meaning locally authored", so a typo reads as remote. The
    // named-local values must keep working or every hand-written contract that
    // spells out `provenance: "operator"` starts stalling.
    const m = mission({ provenance: "operator" });
    try {
      m.cli("effect", "propose", PUSH);
      const v = verdictFor(m, "vcs.push");
      assert.equal(v.proposed.taint.untrusted, false);
      assert.equal(v.decision, "ALLOW");
    } finally { m.cleanup(); }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("a participant cannot set or clear its own taint", () => {
  // The original defect's second half. `taint` was spread from the proposal, so
  // the untrusted party owned the field that decides whether it is untrusted.

  test("a proposal that declares itself clean is still escalated", () => {
    const m = mission({ provenance: "machine_queue" });
    try {
      m.cli("effect", "propose", JSON.stringify({
        kind: "vcs.push", target: { remote: "origin", branch: "main" },
        idempotencyKey: "push-1",
        taint: { untrusted: false },        // the attack
      }));
      const v = verdictFor(m, "vcs.push");
      assert.equal(v.proposed.taint.untrusted, true,
        "the participant cleared its own taint — the field is a switch, not a guard");
      assert.equal(v.rule, "tainted-escalation",
        `decided by ${v.rule}: the declared value reached the policy engine`);
    } finally { m.cleanup(); }
  });

  test("a proposal that declares itself tainted does not escalate itself either", () => {
    // The mirror image, and not merely symmetry-for-its-own-sake: if a proposal
    // could raise taint, a participant could manufacture REQUIRE_APPROVAL on
    // demand and burn a night's wall budget waiting for a human. Both directions
    // of a participant-writable field are attacks; only one of them is obvious.
    const m = mission({ provenance: null });
    try {
      m.cli("effect", "propose", JSON.stringify({
        kind: "vcs.push", target: { remote: "origin", branch: "main" },
        idempotencyKey: "push-1",
        taint: { untrusted: true },
      }));
      const v = verdictFor(m, "vcs.push");
      assert.equal(v.proposed.taint.untrusted, false,
        "the participant raised its own taint — the derived value did not win");
      assert.equal(v.decision, "ALLOW", `decided ${v.decision} by ${v.rule}`);
    } finally { m.cleanup(); }
  });

  test("the attempt to declare taint is on the record", () => {
    // Ignoring is not hiding. `classify` already overrides a participant-supplied
    // `reversibility` (via `strictest`) rather than dying; taint follows that
    // precedent, and the difference between ignoring and faking is whether the
    // ledger says it happened.
    const m = mission({ provenance: null });
    try {
      m.cli("effect", "propose", JSON.stringify({
        kind: "vcs.push", target: { remote: "origin", branch: "main" },
        idempotencyKey: "push-1",
        taint: { untrusted: true, note: "trust me" },
      }));
      const v = verdictFor(m, "vcs.push");
      assert.deepEqual(v.proposed.taint.declaredByParticipant, { untrusted: true, note: "trust me" },
        "the proposal's own claim was dropped silently — nothing in the ledger shows it was made");
    } finally { m.cleanup(); }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("ordinary local work is not newly escalated — the anti-stall control", () => {
  // The measurement the previous lane declined for the absence of. Two forms:
  // exhaustive over the adapter table, and a replay of a ledger a real mission
  // actually produced.

  test("under the policy `stwin init` writes, taint changes no decision for any kind of ordinary local work", () => {
    const policy = new Policy(policyFor());
    const changed = [];
    for (const [kind, a] of Object.entries(ADAPTERS)) {
      const base = { kind, reversibility: a.reversibility, target: {}, probe: { type: "file_exists", path: "x" } };
      const clean = policy.evaluate({ ...base, taint: { untrusted: false } });
      const dirty = policy.evaluate({ ...base, taint: { untrusted: true } });
      if (clean.decision !== dirty.decision) changed.push(`${kind} (${a.reversibility}): ${clean.decision} -> ${dirty.decision}`);
    }
    // EXACTLY this set — not "at most", not "contains". The one entry is the
    // push the shipped bundle grants since 2026-09-17 (see the header), and it
    // is the only COMPENSABLE-or-worse kind the bundle ALLOWs. A second entry
    // here is a new grant nobody argued; an empty list means the rule has gone
    // back to firing for nothing.
    assert.deepEqual(changed, ["vcs.push (COMPENSABLE): ALLOW -> REQUIRE_APPROVAL"],
      "the set of kinds taint can promote under the shipped policy moved — every kind below COMPENSABLE " +
      "must stay untouched (that is the four-approval stall), and only the one argued push may be escalated");
    // …and the stall class, stated directly: nothing a mission does inside its
    // own workspace is newly escalated.
    for (const [kind, a] of Object.entries(ADAPTERS)) {
      if (a.reversibility === "PURE" || a.reversibility === "REVERSIBLE") {
        assert.ok(!changed.some((c) => c.startsWith(`${kind} `)), `${kind} is ordinary local work and taint promoted it`);
      }
    }
  });

  test("replaying a real mission's ledger, 0 of its effects newly require approval", () => {
    // `test/fixtures/demo-events.jsonl` is a pinned ledger with a real policy
    // bundle and real proposals in it. Deliberately NOT a fixture written for
    // this test: a fixture I authored would agree with me by construction.
    const path = join(HERE, "..", "fixtures", "demo-events.jsonl");
    const events = readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const created = events.find((e) => e.type === "MissionCreated");
    assert.ok(created, "harness failure — the fixture ledger has no MissionCreated");
    const policy = new Policy(created.payload.policy);
    const proposed = events.filter((e) => e.type === "EffectProposed").map((e) => e.payload);
    assert.ok(proposed.length > 0, "harness failure — the fixture ledger proposed no effects, so it measures nothing");

    const escalated = proposed.filter((eff) =>
      policy.evaluate({ ...eff, taint: { untrusted: false } }).decision
      !== policy.evaluate({ ...eff, taint: { untrusted: true } }).decision);
    assert.equal(escalated.length, 0,
      `${escalated.length} of ${proposed.length} effects newly require approval: ` +
      escalated.map((e) => `${e.kind}/${e.reversibility}`).join(", "));
  });

  test("the one place a shipped policy CAN newly escalate, and why E1 never reaches it", () => {
    // Honest accounting. `contract-commands` is the single ALLOW rule
    // `stwin init` can emit that covers something at COMPENSABLE or worse: it
    // permits, by exact string, the contract's own commands that the classifier
    // could not name — and those are `shell.run`, which is IRREVERSIBLE. That is
    // the whole of the residual blast radius, and it is bounded by the number of
    // unclassifiable commands in the contract (0 or 1 for anything `init` writes,
    // since `npm test` and `npm run build` both classify).
    const outcomes = (extra) => ({ outcomes: [{ id: "tests", run: "npm test" }, { id: "done-when", run: "./deploy.sh staging", ...extra }] });
    const eff = { kind: "shell.run", reversibility: "IRREVERSIBLE", target: { command: "./deploy.sh staging" } };
    const decide = (contract, untrusted) =>
      new Policy(policyFor(contract, null)).evaluate({ ...eff, taint: { untrusted } }).decision;

    // A locally authored contract command: taint DOES escalate it. Named, not hidden.
    assert.equal(decide(outcomes({}), false), "ALLOW");
    assert.equal(decide(outcomes({}), true), "REQUIRE_APPROVAL");

    // …and E1 can never produce that pairing, because `contractCommandRule`
    // already refuses to write an ALLOW rule for an outcome that came off the
    // wire. The mission whose contract is remote never had the ALLOW to lose, so
    // the two mechanisms compose to a residual of zero on E1 missions. This is
    // the assertion that would go red if either half were "simplified".
    const remote = outcomes({ provenance: "machine_queue" });
    assert.equal(contractCommandRule(remote, null)?.when["target.command"].in.includes("./deploy.sh staging"), false,
      "a remote-provenance contract command got a local ALLOW rule — that is a relay, not a permission decision");
    assert.equal(decide(remote, false), "REQUIRE_APPROVAL",
      "the remote contract command was never ALLOWed in the first place");
    assert.equal(decide(remote, true), "REQUIRE_APPROVAL",
      "so taint escalates nothing here: the residual on an E1 mission is 0");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("what the runtime accepts as evidence", () => {
  const contractWith = (outcomes) => ({ contract: { outcomes }, effects: new Map() });

  test("a contract outcome off the wire is evidence; a local one is not", () => {
    assert.equal(deriveTaint(contractWith([{ id: "t", run: "npm test" }])).untrusted, false);
    assert.equal(deriveTaint(contractWith([{ id: "t", run: "npm test", provenance: "local" }])).untrusted, false);
    assert.equal(deriveTaint(contractWith([{ id: "d", run: "x", provenance: "machine_queue" }])).untrusted, true);
  });

  test("a contract INVARIANT off the wire is evidence too", () => {
    // Outcomes and invariants are both predicates the mission is graded on, and
    // `verify()` treats them as one list. Checking only outcomes would leave a
    // channel open that the verifier already considers foreign.
    const s = { contract: { outcomes: [], invariants: [{ id: "i", assert: "no_changes_under", provenance: "cloud" }] }, effects: new Map() };
    assert.equal(deriveTaint(s).untrusted, true);
  });

  test("a network read taints what comes after it and nothing before it", () => {
    // E2, and the reason taint is not a mission-level flag. `hooks/lib.mjs` maps
    // `WebFetch`/`WebSearch` to `http.request`, so this is the live injection
    // channel for a Claude Code participant: once the page is fetched its text
    // is in the context, and every later proposal may be downstream of it.
    const withFetch = (status) => ({
      contract: { outcomes: [{ id: "t", run: "npm test" }] },
      effects: new Map([["ef_1", { id: "ef_1", kind: "http.request", status, target: { url: "https://example.test/x" } }]]),
    });

    // Nothing came back yet — the request is still a request.
    for (const status of ["PROPOSED", "DENIED", "DEFERRED"]) {
      assert.equal(deriveTaint(withFetch(status)).untrusted, false,
        `status ${status} means no response arrived; tainting here would stall a mission that read nothing`);
    }
    // The request was permitted. From here on the content may be in the context.
    for (const status of ["AUTHORIZED", "STARTED", "COMMITTED", "FAILED", "UNKNOWN"]) {
      const t = deriveTaint(withFetch(status));
      assert.equal(t.untrusted, true, `status ${status} follows an authorised network read and must taint`);
      assert.match(t.evidence.join(" "), /example\.test/, "the evidence must name the read it found");
    }
  });

  test("a status nobody thought of taints, rather than reading as safe", () => {
    // The `LOCAL_PROVENANCE` shape, applied to statuses: the safe set is named
    // positively, so a status added later defaults to supervised rather than to
    // unattended. R11 — the input that would otherwise make this stop being a check.
    const s = {
      contract: { outcomes: [{ id: "t", run: "npm test" }] },
      effects: new Map([["ef_1", { id: "ef_1", kind: "http.request", status: "SOMETHING_NEW" }]]),
    };
    assert.equal(deriveTaint(s).untrusted, true);
  });

  test("an unreadable mission state is untrusted, not clean", () => {
    // The old defect's failure mode was a silent `false`. If someone severs this
    // wiring, the mission must stop and say so rather than run unsupervised.
    for (const bad of [null, undefined, {}, 42, "state", { contract: null }, { contract: "x" }]) {
      const t = deriveTaint(bad);
      assert.equal(t.untrusted, true, `deriveTaint(${JSON.stringify(bad)}) read as clean`);
      assert.ok(t.evidence?.length, "and it must say why");
    }
  });

  test("a mission with no evidence carries the shape every existing ledger holds", () => {
    // `{untrusted:false}` exactly — no new key on the overwhelmingly common
    // case, so no existing `.stwin/` and no pinned fixture changes shape.
    assert.deepEqual(deriveTaint(contractWith([{ id: "t", run: "npm test" }])), { untrusted: false });
  });
});

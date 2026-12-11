// The second finding of the first live mission (2026-08-01).
//
// The participant started cleanly every time, exited 0 every time, and moved the
// ledger every time (lease, comprehension gate) — so `futile`, which asks "did
// it fail to start?", reset on every pass. Twelve launches produced twelve
// identical diagnoses against an unchanged HEAD, and the mission ended on
// `launch cap reached (12)`, a verdict that describes the counter rather than
// the situation. Against a metered API the other ten are billed.
//
// The distinguishing observable was there the whole time and nothing read it:
// verification runs `git worktree add --detach <dir> HEAD` (src/verify.js:14),
// so an attempt that declared no effect and moved no commit cannot change the
// next verdict. Not "probably won't" — CANNOT: same HEAD, same contract, same
// verifier.
//
// The guard is written at the supervisor layer because that is where the defect
// lived. A unit test over `wasInert()` alone would have passed while the loop
// still ran twelve times (rule 6), so both layers are covered here.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";
import { must } from "../helpers/spawn.js";

import { Log } from "../../src/log.js";
import { fold } from "../../src/state.js";
import { Supervisor } from "../../src/supervise.js";
import { ParticipantRegistry } from "../../src/participant.js";
import { transition } from "../../src/lifecycle.js";
import { declareBudget } from "../../src/budget.js";
import { queue } from "../../src/decisions.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const CONTRACT = {
  outcomes: [{ id: "work-exists", run: "grep -q done work.txt" }],
  invariants: [],
  maxRepairs: 8,   // deliberately generous: the repair cap must not be what stops these runs
};
const POLICY = { defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [
  { id: "routine", decision: "ALLOW", when: { kind: { in: ["file.write"] } } },
]};

/** A real git repo in EXECUTING, supervised by a participant script we choose. */
function scaffold(body, { prefix = "stwin-inert-", contract = CONTRACT } = {}) {
  const repo = scratch(prefix);
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "seed.txt"), "seed\n");
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  const script = join(repo, "participant.mjs");
  writeFileSync(script, body);

  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const log = new Log(join(repo, ".stwin"));
  log.append("MissionCreated", {
    id: "mi_INERT", goal: "make work.txt say done",
    contract, policy: POLICY, budget: declareBudget({ usd: 50, wallClock: "1h" }),
  });
  const ctx = () => ({ state: fold(log.read()), frontier: [{ kind: "seed", id: "x", detail: "" }] });
  transition(log, "DRAFT", "PLANNED", ctx());
  log.append("LeaseAcquired", { participant: "script", fencingToken: 1 });
  log.append("ComprehensionGatePassed", { participant: "script" });
  transition(log, "PLANNED", "EXECUTING", ctx());

  const registry = new ParticipantRegistry([
    { id: "script", command: "node", args: [script], brief: "env", env: { STWIN_KEY_HOME: join(repo, ".keys") } },
  ]);
  return { repo, log, registry };
}

const sup = (s, over = {}) => new Supervisor({
  log: s.log, repo: s.repo, registry: s.registry, failover: ["script"],
  pollMs: 25, stallMs: 4000, maxLaunches: 12, maxWaitMs: 400, stdio: "ignore", ...over,
});

// Exits 0, writes to the working tree, never commits, never declares an effect.
// This is the live mission's participant, reduced to its essential behaviour.
const ANALYSER = `
import { writeFileSync } from "node:fs";
writeFileSync(process.env.STWIN_REPO + "/config.py", "# fix " + Date.now() + "\\n");
process.exit(0);
`;


/** A mission whose participant proposes, writes and resolves a real effect via
 *  the CLI — so `work-happened` is satisfied and the only thing that can block
 *  completion is an unanswered decision. Mirrors test/supervise.test.js. */
function fixtureMission(prefix, mode = "needs-approval", contract = CONTRACT, decisionMs = 0) {
  const s = scaffold("process.exit(0)\n", { prefix, contract });
  const STWIN_BIN = join(HERE, "..", "..", "bin", "stwin.js");
  s.registry = new ParticipantRegistry([
    { id: "script", command: "node", args: [join(HERE, "..", "fixtures", "participant.js")], brief: "env",
      env: { STWIN_BIN, STWIN_FIXTURE_MODE: mode, STWIN_KEY_HOME: join(s.repo, ".keys"),
             ...(decisionMs ? { STWIN_DECISION_MS: String(decisionMs) } : {}) } },
  ]);
  return s;
}

describe("an attempt that changed nothing is not repeated to the launch cap", () => {
  test("two inert attempts abandon the mission — not twelve", async () => {
    const s = scaffold(ANALYSER);
    const out = await sup(s).run();

    assert.equal(out.phase, "ABANDONED");
    // EXACTLY the limit, not "at most one more than it". `<= 3` was a launch of
    // slack, and an adversarial reviewer spent it: flipping `inert >= inertLimit`
    // to `inert > inertLimit` bought a third attempt with the suite still green.
    // The product's value is 2; the test must say 2.
    assert.equal(out.launches, 2,
      `an inert participant must stop at the inert limit (2), took ${out.launches} launches`);
    assert.match(out.reason, /without declaring an effect|moving HEAD/,
      `the verdict must name what was wrong, not just the counter — got: ${out.reason}`);
  });

  test("the ledger says why, so the morning does not have to guess", async () => {
    const s = scaffold(ANALYSER);
    await sup(s).run();
    const abandon = s.log.read().filter((e) => e.type === "SupervisorDecision" && e.payload?.action === "abandon");
    assert.equal(abandon.length, 1, "exactly one abandon decision");
    assert.match(abandon[0].payload.reason, /verifier grades HEAD/,
      "the reason must state the mechanism, so the next reader does not re-derive it");
    assert.ok(!/launch cap/.test(abandon[0].payload.reason),
      "`launch cap reached` describes the counter, which is what made the live night's verdict useless");
  });

  test("a participant that records its own work is NOT called inert, even having committed nothing", async () => {
    // Found by mutation, not by design: deleting the authorship half of
    // `wasInert` left every test in this file and in
    // a-participant-that-cannot-start-is-not-relaunched.test.js green. The
    // existing control there exits 1, so the clean-exit exclusion rescues it and
    // the actor check was doing its work unwatched — a mechanism with no guard,
    // which is this repository's entire thesis, committed by the agent adding
    // the guard. This is the case only authorship can decide: exits 0, commits
    // nothing, and is unmistakably working.
    // CORRECTED after an adversarial review: this test used to use
    // `AssumptionRecorded`, which enshrined the bypass above as a requirement.
    // Annotations are excluded now, so the honest property is narrower and more
    // defensible — an event type this rule has never heard of must not be
    // silently read as inactivity. Unknown participant activity fails toward
    // continuing the mission, never toward abandoning it.
    const LOG = JSON.stringify(join(HERE, "..", "..", "src", "log.js"));
    const s = scaffold(`
      import { Log } from ${LOG};
      const log = new Log(process.env.STWIN_REPO + "/.stwin");
      log.append("BudgetConsumed", { usd: 1, note: "tokens " + Date.now() }, "script");
      process.exit(0);
    `);
    const out = await sup(s, { maxLaunches: 4 }).run();
    const inertAbandon = s.log.read().find((e) => e.type === "SupervisorDecision" &&
      e.payload?.action === "abandon" && /without declaring an effect/.test(e.payload?.reason || ""));
    assert.equal(inertAbandon, undefined,
      `a participant-authored event that is not a known annotation must count as acting (phase ${out.phase})`);
    assert.ok(out.launches > 2,
      `it must be retried past the inert limit, got ${out.launches} launches`);
  });

  test("repeating the same annotation every launch is spinning, not working", async () => {
    // The bypass an adversarial reviewer drove through the FIRST version of this
    // rule: write no file, make no commit, propose no effect, but run
    // `stwin record assumption` each launch. Measured then: twelve launches and
    // `launch cap reached` — the live night restored through the guard built to
    // stop it.
    //
    // This guard was claimed as closed in a previous session's write-up and was
    // NOT actually in this file. Found by listing the tests rather than trusting
    // the note — which is the same defect class as everything else here.
    const LOG = JSON.stringify(join(HERE, "..", "..", "src", "log.js"));
    for (const kind of ["AssumptionRecorded", "DecisionRecorded", "ApproachRuledOut", "ConstraintRecorded"]) {
      const s = scaffold(`
        import { Log } from ${LOG};
        const log = new Log(process.env.STWIN_REPO + "/.stwin");
        log.append(${JSON.stringify(kind)}, { text: "the same note every time" }, "script");
        process.exit(0);
      `, { prefix: `stwin-same-${kind}-` });
      const out = await sup(s).run();
      // At most THREE, and the third is not slack. The first launch's note is
      // genuinely new — the agent said something it had not said before, and the
      // runtime cannot know yet that it will only ever say that. Launches 2 and
      // 3 are the repetitions, and two of those is the limit. The bypass is
      // bounded at 3 where it used to run to the cap of 12; paying one launch
      // for "let it speak once" is the correct trade.
      //
      // `DecisionRecorded` and `ApproachRuledOut` stop even sooner (1), because
      // they also fold into the repair engine's own strategy-diversity state.
      // That is a second mechanism arriving at the same answer, so the bound is
      // asserted rather than an exact count — pinning 3 here would be pinning
      // which guard happened to fire first.
      assert.ok(out.launches <= 3,
        `${kind}: repeating one note must stop at the first repetition — got ${out.launches} launches`);
      assert.equal(out.phase, "ABANDONED");
    }
  });

  test("a participant recording NEW reasoning each launch is not abandoned", async () => {
    // The mirror image, and the failure that DESTROYS work rather than wasting
    // launches: a participant narrowing a hard problem, recording real decisions
    // and not yet ready to commit, was abandoned after two launches because
    // annotations were excluded by CATEGORY. Novelty is the discriminator a
    // category list could never be — thinking and spinning emit the same kinds.
    const LOG = JSON.stringify(join(HERE, "..", "..", "src", "log.js"));
    const s = scaffold(`
      import { Log } from ${LOG};
      const log = new Log(process.env.STWIN_REPO + "/.stwin");
      const n = log.read().filter((e) => e.type === "DecisionRecorded").length;
      log.append("DecisionRecorded", { choice: "approach " + n, rationale: "narrowing " + n }, "script");
      process.exit(0);
    `, { prefix: "stwin-planning-" });
    const out = await sup(s, { maxLaunches: 4 }).run();
    const inertAbandon = s.log.read().find((e) => e.type === "SupervisorDecision" &&
      e.payload?.action === "abandon" && /without declaring an effect/.test(e.payload?.reason || ""));
    assert.equal(inertAbandon, undefined,
      `a participant recording new reasoning every launch is working, not inert (phase ${out.phase})`);
    assert.ok(out.launches > 2, `it must keep earning attempts, got ${out.launches}`);
  });

  test("a participant that commits work the contract does not yet accept is NOT inert", async () => {
    // The case that actually matters, and the one an adversarial reviewer proved
    // was uncovered: the old "a participant that commits" test committed the file
    // that SATISFIES the contract, so the mission completed on launch 2 and the
    // inert counter never mattered. Deleting the entire HEAD-moved half of
    // `wasInert` left it green. A participant making real, committed, insufficient
    // progress is the one this must never abandon.
    const s = scaffold(`
      import { writeFileSync } from "node:fs";
      import { execFileSync } from "node:child_process";
      const repo = process.env.STWIN_REPO;
      const g = (a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
      writeFileSync(repo + "/progress-" + Date.now() + ".txt", "real but insufficient\\n");
      g(["add", "-A"]); g(["commit", "-q", "-m", "partial progress"]);
      process.exit(0);
    `, { prefix: "stwin-partial-" });
    const out = await sup(s, { maxLaunches: 4 }).run();
    const inertAbandon = s.log.read().find((e) => e.type === "SupervisorDecision" &&
      e.payload?.action === "abandon" && /without declaring an effect/.test(e.payload?.reason || ""));
    assert.equal(inertAbandon, undefined,
      "a commit moves what the verifier grades; abandoning that is abandoning real work");
    assert.ok(out.launches > 2,
      `committed progress must keep earning attempts, got ${out.launches} launches`);
  });

  test("a participant that commits is NOT called inert — the guard discriminates", async () => {
    // Moves HEAD, declares nothing. The next verdict genuinely can differ, so
    // abandoning here would be the regression this test exists to catch.
    const s = scaffold(`
      import { writeFileSync } from "node:fs";
      import { execFileSync } from "node:child_process";
      const repo = process.env.STWIN_REPO;
      const g = (a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
      writeFileSync(repo + "/work.txt", "done\\n");
      g(["add", "-A"]); g(["commit", "-q", "-m", "work"]);
      process.exit(0);
    `);
    const out = await sup(s).run();
    const abandon = s.log.read().filter((e) => e.type === "SupervisorDecision" && e.payload?.action === "abandon");
    assert.ok(!abandon.some((e) => /without declaring an effect/.test(e.payload.reason || "")),
      `a commit moves what the verifier grades; it must never be classified inert (phase ${out.phase})`);
  });
});

describe("the inert measurement cannot silently stop being a measurement", () => {
  test("a failed git read is not a clean one — AU10", () => {
    // If HEAD cannot be read, "unchanged" is unknown, and unknown must not
    // abandon a mission. The dangerous direction is the one that reads a failed
    // measurement as evidence.
    const s = scaffold(ANALYSER);
    const sv = sup(s);
    sv.repo = join(s.repo, "no-such-directory");
    // The third argument is REQUIRED and was omitted in the first version of
    // this test. Without it `clean` is false, `wasInert` returns at its first
    // line, and the null-measurement check below is never reached — the
    // assertions passed while guarding nothing. An independent auditor found it
    // by deleting the null check and watching the suite stay green. Rule 4: name
    // the observable, then make sure the test can actually reach it.
    const CLEAN = { reason: "exit", code: 0, signal: null, moved: false };
    // `wasInert` compares the TREE — an empty commit moves HEAD and leaves the
    // tree alone — so treeRev is the measurement that gates.
    //
    // A companion `headRev()` used to be asserted here too. It had ZERO
    // production call sites: nothing computed it, nothing gated on it, and this
    // assertion was the only thing keeping it alive — a change-detector on dead
    // code wearing the shape of a guard (audit item A3). Both it and the
    // assertion are gone.
    assert.equal(sv.treeRev(), null, "an unreadable TREE must be null, never a string");
    assert.equal(sv.wasInert(0, null, CLEAN), false, "a null measurement must never be reported as inert");
    assert.equal(sv.wasInert(0, "abc123", CLEAN), false, "an unreadable HEAD-after must never be reported as inert");

    // The inversion an adversarial reviewer landed with the suite green:
    // `catch { return true }`. A ledger that cannot be read is a mission the
    // runtime knows nothing about, and "I could not look" must never resolve to
    // "nothing happened, abandon it".
    const sv2 = sup(s);
    sv2.treeRev = () => "same";
    // An explicit stub, not `{ ...sv2.log, read }`. The spread copied OWN
    // properties of a class instance, so it worked only because the Supervisor
    // constructor happens to make `append` an own property — and it silently
    // dropped every prototype method. Three `sup(s)` calls also share ONE `Log`,
    // so each construction re-wrapped the previous one's `append`. Neither has
    // been observed to fail; both are the shape that makes a failure
    // unexplainable when it does (audit item A4). `wasInert` reads the ledger
    // and nothing else, so the stub says exactly that.
    sv2.log = { read: () => { throw new Error("ledger unreadable"); } };
    assert.equal(sv2.wasInert(0, "same", CLEAN), false,
      "a throwing ledger read must not be classified inert");

    // And the exit-code half of `clean`: dropping `code === 0` made a participant
    // that exited 1 inert, which is the futile path's business, not this one.
    const sv3 = sup(s);
    sv3.treeRev = () => "same";
    sv3.log = { read: () => [] };
    assert.equal(sv3.wasInert(0, "same", { reason: "exit", code: 1, signal: null }), false,
      "a nonzero exit is not an inert attempt — futile owns that case");
    assert.equal(sv3.wasInert(0, "same", { reason: "exit", code: 0, signal: null }), true,
      "the guard must still discriminate: a clean no-op IS inert");
  });

  test("the limit refuses a value that would delete it rather than fail it — R11", () => {
    const s = scaffold(ANALYSER);
    for (const bad of [NaN, 0, -1, "2", 1.5, null]) {
      assert.throws(() => sup(s, { inertLimit: bad }), /inertLimit/,
        `inertLimit ${String(bad)} must be refused: \`inert >= NaN\` is false forever, which removes the cap instead of failing it`);
    }
  });

  test("wasInert is wired to the loop, not merely defined", async () => {
    // The repository's own defect class: a correct mechanism nothing calls.
    // Sever the call and this goes red; the unit tests above would not.
    const s = scaffold(ANALYSER);
    const sv = sup(s);
    let asked = 0;
    const real = sv.wasInert.bind(sv);
    sv.wasInert = (...a) => { asked++; return real(...a); };
    await sv.run();
    assert.ok(asked >= 1, "the supervisor must ask whether an attempt changed anything, on every attempt");
  });
});

describe("the brief states what the participant is graded on", () => {
  test("it says verification runs on committed HEAD, and that uncommitted work does not count", async () => {
    // Three of the live mission's twelve attempts were spent discovering this by
    // inference, and the participant reported it back as a finding. One sentence
    // in the only document it is guaranteed to read is cheaper than a quarter of
    // a night.
    const { compileBrief } = await import("../../src/brief.js");
    const s = scaffold(ANALYSER);
    const brief = compileBrief(s.log.read());
    const flat = brief.replace(/\s+/g, " ");
    assert.match(flat, /clean checkout of committed HEAD/i);
    assert.match(flat, /Uncommitted work does not exist to it/i);
    assert.match(flat, /commit, or it did not happen/i);
  });

  test("it tells the participant the hook declares effects for it", async () => {
    // Observed live (~/stwin-live-4): the participant ran `stwin effect propose`
    // and `stwin effect resolve` by hand for effects the hook had ALREADY
    // declared. Each manual call is an unclassifiable shell command, so each
    // queued a decision a human owed — and a mission cannot complete while a
    // human owes it an answer. The agent was blocking its own mission by being
    // conscientious, and had no way to know unless the brief said so.
    const { compileBrief } = await import("../../src/brief.js");
    const s = scaffold(ANALYSER);
    const flat = compileBrief(s.log.read()).replace(/\s+/g, " ");
    assert.match(flat, /Effects are declared FOR you/i);
    assert.match(flat, /Do NOT run `stwin effect propose`/i);
    assert.match(flat, /queues a decision a human must answer/i);
  });

  test("and the brief the participant ACTUALLY RECEIVES says it — not just the compiler", () => {
    // The repository's own defect class, inside the guard added against it.
    // The test above pins `compileBrief`; an adversarial reviewer stripped the
    // sentence in `writeBrief()` — the function that produces the file the
    // participant reads — and the whole suite stayed green. A correct compiler
    // whose output is edited on the way out is exactly "correct code that
    // nothing calls", one layer along.
    const s = scaffold(ANALYSER);
    const sv = sup(s);
    const { path, text } = sv.writeBrief();
    const onDisk = readFileSync(path, "utf8").replace(/\s+/g, " ");
    assert.match(onDisk, /clean checkout of committed HEAD/i,
      "the brief written to .stwin/brief.md must carry the grading basis");
    assert.match(onDisk, /commit, or it did not happen/i);
    assert.equal(text.replace(/\s+/g, " "), onDisk,
      "what launch() is handed and what is written to disk must be the same document");
  });
});

describe("a passing mission is not thrown away over an unanswered question", () => {
  // Live run 6 reached contract PASS with the fix committed, and ABANDONED:
  // two effects sat deferred behind decisions nobody answered, so
  // `all-effects-resolved` refused and the repair cap ran out. Both were
  // proposals the classifier had conservatively gated — the tool calls were
  // blocked, so neither effect ever touched the world. The mission died owing
  // answers to questions about things that never happened.
  //
  // The fix is a dominance argument: at its deadline each decision resolves to
  // its declared default anyway, so abandoning gives the human the SAME answer
  // AND destroys the work.

  test("an unanswered decision settles at its default rather than abandon a PASS", async () => {
    const s = fixtureMission("stwin-settle-");

    const out = await sup(s, { maxLaunches: 4 }).run();
    assert.equal(out.phase, "COMPLETED",
      `a passing contract must not be discarded over an unanswered question (got ${out.phase}: ${out.reason || ""})`);

    const settled = s.log.read().find((e) => e.type === "DecisionResolved" && e.payload?.id?.length);
    assert.ok(settled, "the decision must be resolved, not left dangling");
    assert.equal(settled.payload.choice, "deny", "it must get its DECLARED default, not a friendlier answer");
    assert.equal(settled.payload.author, "default");
    // The PRINCIPLE this has always guarded: the ledger must say the decision
    // was settled ahead of its deadline, and why. `no answer by <deadline>`
    // would be a false statement, and that is what makes this assertion
    // load-bearing rather than cosmetic.
    //
    // The specific clause changed on 2026-08-05. There are now two call sites
    // for one mechanism (`settleOpenQuestionsEarly`), and this fixture reaches
    // the EARLIER one: the contract already passes when `settleDecisions()` is
    // about to sleep for an hour, so the mission never travels down the repair
    // ladder to the abandonment backstop this test originally described. The
    // reason clause is therefore "already satisfied", not "would otherwise have
    // been abandoned" — both are true of their own site, and asserting the
    // shared prefix plus a reason keeps the guard while allowing either.
    assert.match(settled.payload.rationale, /settled at the declared default because .+; no answer had been given/,
      "the ledger must say it was settled early and why — `no answer by <deadline>` would be false");
  });

  test("the early settle is recorded as a supervisor decision, not done silently", async () => {
    const s = fixtureMission("stwin-settle2-");
    await sup(s, { maxLaunches: 4 }).run();
    const d = s.log.read().find((e) => e.type === "SupervisorDecision" && e.payload?.action === "settle-early");
    assert.ok(d, "a mission that resolves questions on the human's behalf must say so out loud");
    assert.match(d.payload.reason, /declared default/);
  });

  test("a FAILING contract still abandons — the settle never rescues unfinished work", async () => {
    // The narrowness IS the safety. This mission has a pending decision AND
    // reaches the same branch, but its contract cannot pass — so nothing may be
    // settled on the human's behalf and nothing may complete.
    //
    // The first version of this test used a participant that abandoned earlier
    // for an unrelated reason, so it never reached the branch: removing the
    // `verdict === "PASS"` condition left it green. Caught by mutation.
    const impossible = {
      outcomes: [
        { id: "work-exists", run: "grep -q done work.txt" },
        { id: "impossible", run: "test -f a-file-that-is-never-created.txt" },
      ],
      invariants: [], maxRepairs: 8,
    };
    // A deadline far enough out that the ordinary settle path leaves the
    // decision genuinely pending when completion is attempted — otherwise the
    // branch under test is never reached and this proves nothing.
    const s = fixtureMission("stwin-settle-fail-", "needs-approval", impossible, 3600_000);
    const out = await sup(s, { maxLaunches: 3 }).run();

    assert.notEqual(out.phase, "COMPLETED",
      "a mission whose contract never passed must not complete because a question was settled");
    const early = s.log.read().find((e) => e.type === "SupervisorDecision" && e.payload?.action === "settle-early");
    assert.equal(early, undefined,
      "questions must not be answered on the human's behalf to tidy up a mission that failed anyway");
  });
});

describe("waiting for a human may not outlive the mission's own budget", () => {
  // `npm run product-check` P3, 2026-08-02: eight effects proposed, six
  // resolved, the contract satisfiable — and the run ABANDONED with exit 7
  // having never adjudicated. `maxWaitMs` defaults to an hour; the mission's
  // wall-clock budget was shorter. It did not get an answer, it died of budget
  // exhaustion sitting still.
  //
  // THREE-CASE OBSERVABLE — the value is `remainingWallClockMs()`, which feeds
  // the `min()` that bounds the wait:
  //   healthy   budget 30m, 10m spent      -> 20m   (a real ceiling)
  //   exhausted budget 30m, 40m spent      -> 0     (wait not at all)
  //   crashed   budget/startedAt unreadable -> Infinity (NOT 0 — unknown must
  //             never masquerade as "no time left", which would look identical
  //             to a decision nobody was given time to answer)
  // Crashed and exhausted are different values, so this is not vacuous.

  const remaining = (budget, startedAt) => {
    const sup = Object.create(Supervisor.prototype);
    sup.state = () => ({ budget, startedAt });
    return sup.remainingWallClockMs();
  };
  const agoISO = (ms) => new Date(Date.now() - ms).toISOString();

  test("a live budget yields the time actually left", () => {
    const left = remaining({ wallClockMs: 1_800_000 }, agoISO(600_000));
    assert.ok(left > 1_100_000 && left <= 1_200_000,
      `30m budget with 10m spent must leave ~20m, got ${Math.round(left / 1000)}s`);
  });

  test("an exhausted budget yields zero, so the supervisor stops waiting", () => {
    assert.equal(remaining({ wallClockMs: 1_800_000 }, agoISO(2_400_000)), 0);
  });

  test("an unreadable budget yields Infinity, never zero — AU10", () => {
    // The dangerous direction: a failed measurement read as "no time left"
    // would silently stop every wait and default every human's question.
    for (const [budget, started] of [
      [{}, agoISO(1000)],
      [{ wallClockMs: undefined }, agoISO(1000)],
      [{ wallClockMs: 1_800_000 }, null],
      [{ wallClockMs: 1_800_000 }, "not-a-date"],
      [null, agoISO(1000)],
    ]) {
      assert.equal(remaining(budget, started), Infinity,
        `unknown budget must not read as exhausted: ${JSON.stringify(budget)} / ${started}`);
    }
  });

  test("the wait is actually bounded by it — wiring, not definition", () => {
    // The repository's defect class: a correct value nothing gates on. Sever
    // the call and this goes red; the three unit tests above would not.
    const src = readFileSync(join(HERE, "..", "..", "src", "supervise.js"), "utf8");
    const call = src.indexOf("this.remainingWallClockMs()");
    assert.ok(call >= 0, "settleDecisions must CALL it — defining it is not using it");
    const window = src.slice(Math.max(0, call - 400), call);
    assert.match(window, /Math\.min\(/,
      "it must be one of the bounds on the wait, not computed and discarded");
    assert.match(window, /maxWaitMs/,
      "it must sit alongside the operator's cap in the same min()");
  });
});

describe("an empty commit is not work", () => {
  // An adversarial reviewer's surviving false negative: `git commit
  // --allow-empty -m x` each launch moved HEAD, so `wasInert` called the attempt
  // productive and the run spent every launch up to the cap.
  //
  // The discriminator, measured:
  //   empty commit  HEAD changed=YES   TREE changed=no
  //   real  commit  HEAD changed=YES   TREE changed=YES
  //
  // The verifier grades the working tree of a checkout, so what can change a
  // verdict is the TREE, not the commit id. Comparing commit ids answered a
  // question nobody asked.
  //
  // THREE-CASE OBSERVABLE — the value is `treeRev()`:
  //   healthy   a real commit        -> a DIFFERENT tree hash
  //   empty     --allow-empty        -> the SAME tree hash  ** the defect **
  //   crashed   git unreadable       -> null (never a hash, never equal)

  test("treeRev distinguishes an empty commit from a real one", () => {
    const s = scaffold("process.exit(0)\n", { prefix: "stwin-tree-" });
    const sv = sup(s);
    const g = (a) => must("git", a, { cwd: s.repo, stdio: "ignore" });

    const t0 = sv.treeRev();
    assert.ok(t0, "a real repo must yield a tree hash");

    g(["commit", "-q", "--allow-empty", "-m", "empty"]);
    assert.equal(sv.treeRev(), t0, "an empty commit changes nothing the verifier can see");

    writeFileSync(join(s.repo, "real.txt"), "content\n");
    g(["add", "-A"]); g(["commit", "-q", "-m", "real"]);
    assert.notEqual(sv.treeRev(), t0, "a real commit must change the tree");
  });

  test("an unreadable repo yields null, never a hash — AU10", () => {
    const s = scaffold("process.exit(0)\n", { prefix: "stwin-tree-bad-" });
    const sv = sup(s);
    sv.repo = join(s.repo, "no-such-dir");
    assert.equal(sv.treeRev(), null,
      "a failed measurement must not return a value that could compare equal");
  });

  test("a participant that only makes empty commits is abandoned, not retried to the cap", async () => {
    const s = scaffold(`
      import { execFileSync } from "node:child_process";
      const repo = process.env.STWIN_REPO;
      execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "nothing " + Date.now()],
                   { cwd: repo, stdio: "ignore" });
      process.exit(0);
    `, { prefix: "stwin-empty-" });
    const out = await sup(s, { maxLaunches: 8 }).run();
    assert.equal(out.phase, "ABANDONED");
    assert.ok(out.launches <= 3,
      `empty commits are not progress; took ${out.launches} launches`);
    assert.match(out.reason, /without declaring an effect|moving HEAD/);
  });

  test("but a participant making REAL commits still earns its attempts", async () => {
    // The positive half. Without it, "call everything inert" would pass.
    const s = scaffold(`
      import { writeFileSync } from "node:fs";
      import { execFileSync } from "node:child_process";
      const repo = process.env.STWIN_REPO;
      writeFileSync(repo + "/p-" + Date.now() + ".txt", "real\\n");
      const g = (a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
      g(["add", "-A"]); g(["commit", "-q", "-m", "real work"]);
      process.exit(0);
    `, { prefix: "stwin-realc-" });
    const out = await sup(s, { maxLaunches: 4 }).run();
    const inertAbandon = s.log.read().find((e) => e.type === "SupervisorDecision" &&
      e.payload?.action === "abandon" && /without declaring an effect/.test(e.payload?.reason || ""));
    assert.equal(inertAbandon, undefined, "a real commit changes the tree and must never be inert");
    assert.ok(out.launches > 2, `got ${out.launches} launches`);
  });
});

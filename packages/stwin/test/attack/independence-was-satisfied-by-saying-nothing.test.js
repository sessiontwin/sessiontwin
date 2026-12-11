/**
 * `independence: "required"` WAS SATISFIED BY NOT SAYING WHO EXECUTED.
 *
 * The check was one line: `executor && verifier && executor === verifier`.
 * `independence: "required"` is the strongest word this contract vocabulary has —
 * the actor may not grade its own work — and every one of these returned PASS,
 * measured before the fix:
 *
 *     Agent    vs agent     PASS   (=== is case-sensitive)
 *     "agent " vs agent     PASS   (=== does not trim)
 *     <absent> vs agent     PASS   (`executor &&` short-circuits)
 *     ""       vs agent     PASS   (same)
 *     <absent> vs <absent>  PASS   (same)
 *
 * Not INCONCLUSIVE. PASS. The easiest way to defeat "you may not grade your own
 * work" was to decline to say who you were — and the names are supplied by the
 * caller, so declining costs nothing.
 *
 * `stwin verify --as <name>` is a caller-supplied string on the command line.
 * That is the whole attack.
 *
 * WHAT IS NOT CLAIMED HERE: that identity is now an OS fact. It is not. The
 * executor's uid is not available at this seam, so `process.getuid()` would
 * record only who verified and could never be compared against anything —
 * a field nothing can fail on. Threading the participant's launch uid through
 * the ledger is a real change and is queued as its own. What this closes is the
 * string being compared as bytes, and absence being read as innocence.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { verify } from "../../src/verify.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONTRACT = { independence: "required", outcomes: [] };

const made = [];
/* A REAL git repo with a commit.
 *
 * The refusal cases never reach git — that is the point of a refusal — but the
 * cases that must still be ALLOWED go on to take a detached worktree at HEAD,
 * and an empty directory makes them throw "not a git repository". A bare
 * mkdtemp would have made the three most important assertions in this file
 * (the ones proving this is not a lock with no key) fail for a reason that has
 * nothing to do with independence. */
function repo() {
  const d = mkdtempSync(join(tmpdir(), "stwin-indep-"));
  made.push(d);
  execFileSync("git", ["init", "-q"], { cwd: d });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: d });
  execFileSync("git", ["config", "user.name", "t"], { cwd: d });
  writeFileSync(join(d, "a.txt"), "work\n");
  execFileSync("git", ["add", "-A"], { cwd: d });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: d });
  return d;
}
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

const refused = (r) => String(r.note || "").startsWith("refused:");

describe("THE ATTACK — a name is a string the caller chooses", () => {
  for (const [name, who] of [
    ["the same name twice", { executor: "agent", verifier: "agent" }],
    ["a capital letter", { executor: "Agent", verifier: "agent" }],
    ["a trailing space", { executor: "agent ", verifier: "agent" }],
    ["a leading space", { executor: " agent", verifier: "agent" }],
    ["doubled inner whitespace", { executor: "the  agent", verifier: "the agent" }],
    ["a newline", { executor: "agent\n", verifier: "agent" }],
    ["shouting", { executor: "AGENT", verifier: "agent" }],
  ]) {
    test(`${name} is the same actor and is refused`, () => {
      const r = verify(CONTRACT, repo(), who);
      assert.ok(refused(r), `${name}: the actor graded its own work and got ${r.verdict}`);
      assert.equal(r.verdict, "INCONCLUSIVE");
    });
  }
});

describe("THE WORSE HALF — silence used to be innocence", () => {
  for (const [name, who] of [
    ["no executor at all", { verifier: "agent" }],
    ["an empty executor", { executor: "", verifier: "agent" }],
    ["a whitespace executor", { executor: "   ", verifier: "agent" }],
    ["no verifier", { executor: "agent" }],
    ["neither named", {}],
  ]) {
    test(`${name} cannot become PASS`, () => {
      const r = verify(CONTRACT, repo(), who);
      assert.notEqual(
        r.verdict, "PASS",
        `${name}: a contract requiring independence PASSED without knowing who ran the work`,
      );
      assert.equal(r.verdict, "INCONCLUSIVE");
      assert.match(r.results[0].detail, /is not named/);
    });
  }

  test("and the refusal says WHICH side it could not name", () => {
    assert.match(verify(CONTRACT, repo(), { verifier: "v" }).note, /executor unnamed/);
    assert.match(verify(CONTRACT, repo(), { executor: "e" }).note, /verifier unnamed/);
  });
});

describe("what must still be allowed, or this is a lock with no key", () => {
  test("two genuinely different actors PASS", () => {
    const r = verify(CONTRACT, repo(), { executor: "agent", verifier: "independent-verifier" });
    assert.ok(!refused(r), `two different actors were refused: ${r.note}`);
  });

  test("the start-check has no executor because there is none yet, and says so", () => {
    // `contractSatisfiedAlready` evaluates the contract at second zero. A STATED
    // absence is evidence; an omission is not, and that is the whole distinction.
    const r = verify(CONTRACT, repo(), { verifier: "start-check", preflight: true });
    assert.ok(!refused(r), "the already-satisfied check at `stwin start` was broken by this rule");
  });

  test("a contract that does not require independence is untouched", () => {
    const r = verify({ outcomes: [] }, repo(), { executor: "agent", verifier: "agent" });
    assert.ok(!refused(r), "a contract that never asked for independence was refused anyway");
  });
});

/**
 * THE EXEMPTION IS ANCHORED ON A PROPERTY, NOT ON A SPELLING.
 *
 * `preflight: true` is the one flag in this codebase that turns the independence
 * rule off. Every other caller of `verify()` is refused when it cannot name the
 * executor; the caller that declares `preflight` is not, because at second zero
 * there IS no executor. So the flag is an exemption, and an exemption is only as
 * narrow as the guard that pins where it lives.
 *
 * This used to be pinned by `indexOf` on the exact source text of the assignment
 * in `contractSatisfiedAlready` — left-hand side, callee and first two arguments
 * included. `stwin start`'s preflight is being routed through the verifier
 * registry (`decideSync("code.contract.v1", …)`, the way `stwin verify` and
 * `stwin complete` already were), which moves that text and would have turned
 * this guard red on a property that did not change at all. A guard that goes red
 * for a spelling teaches the next reader to edit the guard, which is the habit
 * that ends with the guard deleted.
 *
 * So the anchor below reads the two shapes together — the literal `verify(…)`
 * call and the routed `decideSync("code.contract.v1", …)` — and asserts the
 * things that are true in BOTH:
 *
 *   1. exactly one site in the whole CLI + supervisor declares the flag;
 *   2. that site is *inside a contract-verifying call*, so the flag demonstrably
 *      reaches `verify()` rather than sitting in the file unattached;
 *   3. that call names `verifier: "start-check"`, the caller the exemption is for;
 *   4. and it is reached from `contractSatisfiedAlready`, the `stwin start`
 *      preflight — the one moment in a mission's life at which no executor exists.
 *
 * 1 alone is not enough and that is not an opinion: "weakening 2 — the flag is
 * MOVED" below keeps the count at exactly one and hands the exemption to
 * `stwin complete`, where it would let the executor grade its own work. A guard
 * that only counts stays green through that. Deletion is rare; weakening is what
 * happens.
 *
 * PROSE CANNOT BE THE ANCHOR. Comments are stripped before anything is searched,
 * so a comment that quotes any string in this guard is invisible to it — which
 * matters because the note above `contractSatisfiedAlready` in bin/stwin.js
 * describes this flag by name, and an earlier draft of that note nearly turned
 * this test red by *explaining itself too well*. "a comment quoting every anchor
 * cannot turn this guard red" below is that hazard, made into an assertion.
 */
describe("the one caller that may omit an executor is the one that should", () => {
  /* Comment-stripped BEFORE any search. Counting the raw text found two sites
   * and reported a second exemption that does not exist — a guard that reads
   * prose as code fails on the documentation written to make it understandable. */
  const codeOf = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

  /** Every `name(...)` call and where it starts, by counting brackets rather
   *  than by regex: `[^)]*` cannot cross the `)` in `log.read()`, and a regex
   *  that matches nothing is a guard that checked nothing. Same discipline as
   *  `callsTo` in test/wiring.test.js. */
  function callsTo(src, name) {
    const out = [];
    for (let i = src.indexOf(name + "("); i !== -1; i = src.indexOf(name + "(", i + 1)) {
      if (/[\w$.]/.test(src[i - 1] || "")) continue;  // `verifyCapability(`, `this.verify(`
      let depth = 0;
      for (let j = i + name.length; j < src.length; j++) {
        if (src[j] === "(") depth++;
        else if (src[j] === ")" && --depth === 0) { out.push({ at: i, text: src.slice(i, j + 1) }); break; }
      }
    }
    return out;
  }

  /** Every top-level `function NAME(…) { … }`, with its offsets, by brace depth. */
  function allFunctionSpans(src) {
    const spans = [];
    const re = /function\s+(\w+)\s*\([^)]*\)\s*\{/g;
    let m;
    while ((m = re.exec(src))) {
      const start = m.index + m[0].length - 1;
      let depth = 0, end = -1;
      for (let j = start; j < src.length; j++) {
        if (src[j] === "{") depth++;
        else if (src[j] === "}" && --depth === 0) { end = j; break; }
      }
      if (end !== -1) spans.push({ name: m[1], start, end, body: src.slice(start, end + 1) });
    }
    return spans;
  }

  /** BOTH shapes a contract-verifying call takes in bin/stwin.js: the direct
   *  `verify(contract, repo, {…})` and the routed
   *  `decideSync("code.contract.v1", {…})`. Reading them together is what lets
   *  this guard stay green on both sides of the routing instead of
   *  manufacturing a red window in the middle of it. */
  const contractVerifyingCalls = (src) => [
    ...callsTo(src, "verify"),
    ...callsTo(src, "decideSync").filter((c) => /code\.contract\.v1/.test(c.text)),
  ];

  /**
   * The whole guard, as one function, so the real check against bin/stwin.js
   * and the "does this still catch the weakening" fixtures below run the
   * IDENTICAL logic — never two copies that drift and quietly stop meaning the
   * same thing. The fixtures are synthetic on purpose: bin/stwin.js belongs to
   * `fleet-and-cli-hand`, not to this file, and the post-routing shape does not
   * exist there yet.
   */
  function assertPreflightExemptionIsTheStartCheck(binRaw, superviseRaw) {
    const bin = codeOf(binRaw);
    const sup = codeOf(superviseRaw);

    // 1 — still exactly one exemption anywhere. It exempts a caller from the
    // independence rule, so a second one is a second way to grade your own work.
    const sites = [...(bin + "\n" + sup).matchAll(/preflight:\s*true/g)];
    assert.equal(
      sites.length, 1,
      `${sites.length} call sites declare preflight. It exempts a caller from the independence `
      + "rule, so a second one is a second way to grade your own work.",
    );

    // 2 — and it is attached to a call that actually reaches `verify()`. A flag
    // built into a variable first (`const opts = { preflight: true }`) is not
    // refused because it is wrong; it is refused because this guard can no
    // longer see WHICH verifier it lands on, and an exemption nobody can trace
    // is one nobody is checking. If the CLI legitimately grows that shape, this
    // guard must be taught to follow it — not relaxed.
    const bearing = contractVerifyingCalls(bin).filter((c) => /preflight:\s*true/.test(c.text));
    assert.equal(
      bearing.length, 1,
      "the preflight exemption is not inside any contract-verifying call in bin/stwin.js — expected "
      + "exactly one `verify(…)` or `decideSync(\"code.contract.v1\", …)` carrying it, found "
      + `${bearing.length}. The flag turns the independence rule off; it has to be visibly on the call `
      + "that gets the exemption.",
    );

    // 3 — on the caller the exemption is FOR. This is the assertion that a
    // moved flag fails: the count above does not change when the exemption is
    // handed to `stwin complete`, and `stwin complete` grades a participant's
    // own work.
    assert.match(
      bearing[0].text, /verifier:\s*"start-check"/,
      "the preflight exemption is on a contract-verifying call that is NOT the start-check: "
      + bearing[0].text.slice(0, 160).replace(/\s+/g, " "),
    );

    // 4 — and that call lives in the `stwin start` preflight, the one moment at
    // which there is genuinely no executor to name.
    const spans = allFunctionSpans(bin);
    const enclosing = spans
      .filter((s) => s.start <= bearing[0].at && bearing[0].at <= s.end)
      .sort((a, b) => (a.end - a.start) - (b.end - b.start))[0];
    assert.ok(
      enclosing,
      "the preflight exemption is not inside any named function in bin/stwin.js — it can no longer be "
      + "attributed to a caller, so it can no longer be said to belong to the start-check",
    );
    const preflightFn = spans.find((s) => s.name === "contractSatisfiedAlready");
    assert.ok(
      preflightFn,
      "no function named `contractSatisfiedAlready` in bin/stwin.js — the `stwin start` preflight is "
      + "identified by name here, and this guard must be updated if it was renamed",
    );
    const reached = enclosing.name === "contractSatisfiedAlready"
      || new RegExp(`\\b${enclosing.name}\\s*\\(`).test(preflightFn.body);
    assert.ok(
      reached,
      `the preflight exemption sits in \`${enclosing.name}\`, which the \`stwin start\` preflight `
      + "does not call — the one caller allowed to omit an executor is no longer the one that has none",
    );
  }

  test("only the start-check declares preflight, before or after the routing", () => {
    assertPreflightExemptionIsTheStartCheck(
      readFileSync(join(ROOT, "bin", "stwin.js"), "utf8"),
      readFileSync(join(ROOT, "src", "supervise.js"), "utf8"),
    );
  });

  test("the real source survives the crossing, not only a miniature of it", () => {
    /* The fixtures below are hand-written, and a hand-written fixture proves
     * the guard against the shape its author imagined. This one runs the guard
     * against bin/stwin.js as it will actually read once `stwin start`'s
     * preflight is routed — the real file, with the one line rewritten in
     * memory. Nothing is written to bin/stwin.js, which is not this file's to
     * edit.
     *
     * It reads the file's CURRENT shape first and does the right thing either
     * way, because the alternative is a test that goes red on the very commit
     * it exists to make safe — the exact failure this whole rewrite is undoing. */
    const raw = readFileSync(join(ROOT, "bin", "stwin.js"), "utf8");
    const supervise = readFileSync(join(ROOT, "src", "supervise.js"), "utf8");
    const code = codeOf(raw);

    const stillDirect = /verify\(\s*contract\s*,\s*repo\s*,[^)]*preflight:\s*true/.test(code);
    if (stillDirect) {
      const call = contractVerifyingCalls(code).find((c) => /preflight:\s*true/.test(c.text));
      const routed = raw.replace(
        call.text,
        'decideSync("code.contract.v1", { contract: contract, repo: repo, '
        + 'verifier: "start-check", baseRev: baseRev, preflight: true }).result',
      );
      assert.notEqual(routed, raw, "the in-memory routing changed nothing — the call text was not found");
      assert.doesNotThrow(
        () => assertPreflightExemptionIsTheStartCheck(routed, supervise),
        "routing the real bin/stwin.js preflight through the registry turns this guard red — which is "
        + "the red window the rewrite above exists to prevent",
      );
    } else {
      // The crossing has happened. The guard's own test above already covers
      // the post-routing shape; what is asserted here is that the direct
      // `verify()` call did not merely vanish, taking the exemption with it.
      const call = contractVerifyingCalls(code).find((c) => /preflight:\s*true/.test(c.text));
      assert.ok(call, "the preflight exemption is gone from bin/stwin.js altogether");
      assert.match(call.text, /decideSync\(\s*"code\.contract\.v1"/,
        "the preflight is no longer a direct verify() call, but it is not a registry call either");
    }
  });

  // ── the guard, proved against both shapes and against the weakenings ──────
  //
  // Synthetic source, not bin/stwin.js, which is not this file's to edit. Each
  // fixture is a faithful miniature of one of the two shapes, and each weakening
  // is ONE line changed.

  const PRE_ROUTING = `
    function contractSatisfiedAlready(contract, repo, baseRev) {
      let r;
      r = verify(contract, repo, { verifier: "start-check", baseRev: baseRev, preflight: true });
      return { satisfied: r.verdict === "PASS", passing: [] };
    }
    function cmdVerify(argv) {
      const d = decideSync("code.contract.v1", {
        contract: s.contract, repo: REPO, executor: s.participant, verifier: asWho, baseRev: s.baseRev,
      });
    }
    function cmdComplete() {
      const d = decideSync("code.contract.v1", {
        contract: s.contract, repo: REPO, executor: s.participant, verifier: "independent-verifier", baseRev: s.baseRev,
      });
    }
  `;

  const POST_ROUTING = `
    function contractSatisfiedAlready(contract, repo, baseRev) {
      const d = decideSync("code.contract.v1", {
        contract: contract, repo: repo, verifier: "start-check", baseRev: baseRev, preflight: true,
      });
      const r = d.result ?? refusedVerdict(d, "start-check");
      return { satisfied: r.verdict === "PASS", passing: [] };
    }
    function cmdVerify(argv) {
      const d = decideSync("code.contract.v1", {
        contract: s.contract, repo: REPO, executor: s.participant, verifier: asWho, baseRev: s.baseRev,
      });
    }
    function cmdComplete() {
      const d = decideSync("code.contract.v1", {
        contract: s.contract, repo: REPO, executor: s.participant, verifier: "independent-verifier", baseRev: s.baseRev,
      });
    }
  `;

  const NO_SUPERVISOR_PREFLIGHT = "export class Supervisor { verificationOf(s) { return decideSync(\"code.contract.v1\", {}); } }";

  test("sanity: both shapes pass unmutated — the guard is not accidentally always red", () => {
    assert.doesNotThrow(
      () => assertPreflightExemptionIsTheStartCheck(PRE_ROUTING, NO_SUPERVISOR_PREFLIGHT),
      "the pre-routing shape must pass, or the guard above is not the guard these weakenings prove",
    );
    assert.doesNotThrow(
      () => assertPreflightExemptionIsTheStartCheck(POST_ROUTING, NO_SUPERVISOR_PREFLIGHT),
      "the post-routing shape must pass, or routing `stwin start`'s preflight through the registry "
      + "turns this guard red on a property that did not change",
    );
  });

  test("a comment quoting every anchor cannot turn this guard red", () => {
    /* The hazard that has broken four text-scanning guards in this repository
     * in one day: the prose written to explain a guard is found by the guard.
     * `fleet-and-cli-hand` caught its own draft doing it — a handoff comment
     * that quoted the old `indexOf` anchor would have been found BEFORE the
     * real call site. Comments are stripped first here, so the most hostile
     * comment that can be written is inert. */
    const hostile = POST_ROUTING.replace(
      "function cmdComplete() {",
      `// preflight: true   verifier: "start-check"
       /* decideSync("code.contract.v1", { verifier: "start-check", preflight: true }) — described,
        * not called: the routed preflight, explained in the words it is written in. */
       function cmdComplete() {`,
    );
    assert.notEqual(hostile, POST_ROUTING, "this fixture's target string was not found");
    assert.doesNotThrow(
      () => assertPreflightExemptionIsTheStartCheck(hostile, NO_SUPERVISOR_PREFLIGHT),
      "a comment describing the exemption was read as a second exemption — the guard is scanning prose again",
    );
  });

  test("weakening 1 — a SECOND exemption appears, and is caught", () => {
    const mutated = POST_ROUTING.replace(
      'verifier: "independent-verifier", baseRev: s.baseRev,',
      'verifier: "independent-verifier", baseRev: s.baseRev, preflight: true,',
    );
    assert.notEqual(mutated, POST_ROUTING, "this mutation's target string was not found in the fixture");
    assert.throws(
      () => assertPreflightExemptionIsTheStartCheck(mutated, NO_SUPERVISOR_PREFLIGHT),
      /call sites declare preflight/,
      "a second caller exempted from the independence rule is a second way to grade your own work",
    );
  });

  test("weakening 2 — the exemption is MOVED, the count never changes, and it is still caught", () => {
    // The one that matters. `stwin complete` verifies a participant's finished
    // work; handing IT the exemption means an unnamed executor stops being
    // refused at the exact command where the executor is the thing in question.
    // The file still contains exactly one `preflight: true`, so a guard graded
    // on the count alone reports green through this — which is what the guard
    // this one replaced would have done had the flag been moved rather than
    // copied. Deletion is rare; weakening is what happens.
    const mutated = POST_ROUTING
      .replace('verifier: "start-check", baseRev: baseRev, preflight: true,', 'verifier: "start-check", baseRev: baseRev,')
      .replace('verifier: "independent-verifier", baseRev: s.baseRev,', 'verifier: "independent-verifier", baseRev: s.baseRev, preflight: true,');
    assert.notEqual(mutated, POST_ROUTING, "this mutation's target string was not found in the fixture");
    assert.equal(
      [...codeOf(mutated).matchAll(/preflight:\s*true/g)].length, 1,
      "the point of this mutation is that the COUNT is unchanged; if it is not 1, it proves something easier",
    );
    assert.throws(
      () => assertPreflightExemptionIsTheStartCheck(mutated, NO_SUPERVISOR_PREFLIGHT),
      /NOT the start-check/,
      "the independence exemption was handed to `stwin complete` and the count stayed at one",
    );
  });

  test("weakening 3 — the exemption detaches from the call and is no longer traceable", () => {
    const mutated = PRE_ROUTING.replace(
      'r = verify(contract, repo, { verifier: "start-check", baseRev: baseRev, preflight: true });',
      'const opts = { verifier: "start-check", baseRev: baseRev, preflight: true };\n      r = verify(contract, repo, opts);',
    );
    assert.notEqual(mutated, PRE_ROUTING, "this mutation's target string was not found in the fixture");
    assert.throws(
      () => assertPreflightExemptionIsTheStartCheck(mutated, NO_SUPERVISOR_PREFLIGHT),
      /not inside any contract-verifying call/,
      "an exemption assembled somewhere else and handed in as a variable can be re-pointed at any call "
      + "without this file noticing; the guard must refuse the shape rather than guess at it",
    );
  });

  test("weakening 4 — the exemption leaves the start preflight for another function", () => {
    const mutated = POST_ROUTING
      .replace('verifier: "start-check", baseRev: baseRev, preflight: true,', 'verifier: "start-check", baseRev: baseRev,')
      .replace('verifier: asWho, baseRev: s.baseRev,', 'verifier: "start-check", baseRev: s.baseRev, preflight: true,');
    assert.notEqual(mutated, POST_ROUTING, "this mutation's target string was not found in the fixture");
    assert.throws(
      () => assertPreflightExemptionIsTheStartCheck(mutated, NO_SUPERVISOR_PREFLIGHT),
      /does not call/,
      "`stwin verify` calling itself the start-check is exactly the disguise a mid-mission caller would "
      + "wear to get the exemption; the name alone must not buy it",
    );
  });

  test("weakening 5 — the exemption moves to the supervisor, out of the CLI's sight", () => {
    const mutated = POST_ROUTING.replace('verifier: "start-check", baseRev: baseRev, preflight: true,', 'verifier: "start-check", baseRev: baseRev,');
    const supervisor = 'export class Supervisor { verificationOf(s) { return decideSync("code.contract.v1", { verifier: "supervisor", preflight: true }); } }';
    assert.notEqual(mutated, POST_ROUTING, "this mutation's target string was not found in the fixture");
    assert.throws(
      () => assertPreflightExemptionIsTheStartCheck(mutated, supervisor),
      /not inside any contract-verifying call in bin\/stwin\.js/,
      "the count across both files is still one, so only the per-site check sees this: the supervisor "
      + "verifies mid-mission, when there IS an executor, and must never be exempt from naming it",
    );
  });
});

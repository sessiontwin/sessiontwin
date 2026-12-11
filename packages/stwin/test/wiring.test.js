// Call-site guards.
//
// Both defects below were found by an 86-character prompt that grepped call
// sites, after a far longer one reported "all ten fixes verified". Neither is a
// logic bug: each is a correct function that nothing hands the right argument,
// which no unit test can see because the unit is correct.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { Supervisor } from "../src/supervise.js";
import { Log } from "../src/log.js";
import { fold } from "../src/state.js";
import { scratch } from "./helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = readFileSync(join(ROOT, "bin", "stwin.js"), "utf8");

// The arguments of every `name(...)` call, by counting brackets rather than by
// regex.
//
// This used to be `src.match(/twinDecide\([^)]*\{[^}]*\}/gs) || []`, and
// `[^)]*` cannot cross the `)` in `log.read()` — so it matched 0 of the 1 call
// sites in bin/stwin.js, the loop body never ran, and `|| []` turned "matched
// nothing" into "checked everything". Dropping `secret:` from the CLI's
// twinDecide call left the suite green under a test named for that exact case.
// A guard that reports success when it finds nothing is worse than no guard,
// so every caller below also asserts how many call sites it expected to find.
//
// Module scope, not nested in a describe(): both the real test against
// bin/stwin.js and the synthetic "does this catch the weakening" fixtures
// further down the file need to call these, and a `function` declared inside
// one describe()'s callback is not visible from a sibling describe().
function callsTo(src, name) {
  const out = [];
  for (let i = src.indexOf(name + "("); i !== -1; i = src.indexOf(name + "(", i + 1)) {
    let depth = 0;
    for (let j = i + name.length; j < src.length; j++) {
      if (src[j] === "(") depth++;
      else if (src[j] === ")" && --depth === 0) { out.push(src.slice(i, j + 1)); break; }
    }
  }
  return out;
}

const source = (f) => readFileSync(join(ROOT, f), "utf8");

/**
 * Both shapes a contract-verifying call can take in bin/stwin.js: the
 * pre-routing literal `verify(contract, repo, {...})`, or the post-routing
 * `decideSync("code.contract.v1", {...})` — src/supervise.js's own callers
 * made exactly this switch (see `verificationOf()` there), and bin/stwin.js's
 * three remaining sites are routing the same way, one at a time. A test
 * built on only one shape goes red the moment a site crosses from one to
 * the other; this reads both, together, so the guard survives the crossing
 * instead of manufacturing a red window for it.
 */
function contractVerifyingCallsIn(src) {
  return [
    ...callsTo(src, "verify").filter((c) => /contract/.test(c)),
    ...callsTo(src, "decideSync").filter((c) => /code\.contract\.v1/.test(c)),
  ];
}

/**
 * Every top-level `function NAME(...) { ... }` declaration in `src`,
 * matched by brace-depth rather than by a language parser — the same
 * discipline `callsTo` above applies to parens. Good enough for
 * bin/stwin.js's flat function declarations; not a general-purpose JS
 * parser and not meant to be one.
 */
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
    if (end !== -1) spans.push({ name: m[1], body: src.slice(start, end + 1) });
  }
  return spans;
}

/**
 * Does one command's own function body reach a contract-verifying call —
 * either spelled out directly in its own body, or by calling (by name, one
 * level of indirection only) some other function in the same file whose
 * body makes that call directly? The one level mirrors the only collapse
 * this codebase has actually made — src/supervise.js's two callers of one
 * shared `verificationOf()` — never a chain of two-or-more hops.
 *
 * Returns the calls found (so the caller can check baseRev on them), or
 * `null` if this command's body reaches none: deleted outright, or routed
 * to a helper it no longer calls.
 */
function reachesContractCheck(spans, body) {
  const own = contractVerifyingCallsIn(body);
  if (own.length > 0) return own;
  for (const span of spans) {
    if (span.body === body) continue;
    if (!new RegExp(`\\b${span.name}\\s*\\(`).test(body)) continue;
    const inner = contractVerifyingCallsIn(span.body);
    if (inner.length > 0) return inner;
  }
  return null;
}

/**
 * The whole widened guard, as one function so the real test against
 * bin/stwin.js and the synthetic "does this catch the weakening" tests
 * further down this file run the IDENTICAL logic — never two copies that
 * could drift apart.
 *
 * Accepts BOTH the pre-routing shape (each of the three named commands
 * spells out its own `verify()` call) and the post-routing shape (some or
 * all of them call one shared helper that spells out
 * `decideSync("code.contract.v1", ...)` once) — and any point in between,
 * since fleet-and-cli-hand may route one site at a time. What it refuses,
 * in every shape: any of the three named commands reaching zero
 * contract-verifying calls, and any contract-verifying call found — direct
 * or via the helper — that omits `baseRev:`.
 */
function assertContractCallSitesAreSound(src) {
  const spans = allFunctionSpans(src);
  const commands = {
    "stwin start's preflight (contractSatisfiedAlready)": "contractSatisfiedAlready",
    "stwin verify (cmdVerify)": "cmdVerify",
    "stwin complete (cmdComplete)": "cmdComplete",
  };
  for (const [label, name] of Object.entries(commands)) {
    const span = spans.find((s) => s.name === name);
    assert.ok(span, `could not find a function named ${name} in this source — ${label} is identified by ` +
      "function name, and this guard must be updated if it was renamed");
    const calls = reachesContractCheck(spans, span.body);
    assert.ok(calls, `${label} does not reach any contract-verifying call, directly or through a shared ` +
      "helper — deleted outright, or a caller that stopped calling the helper it used to route through");
    for (const call of calls) {
      assert.match(call, /baseRev:/,
        `a contract-verifying call reached from ${label} omits baseRev: ${call.slice(0, 110)}`);
    }
  }

  // A sanity bound, not the precise check above: the whole file should
  // hold between 1 (fully collapsed into one shared helper, src/supervise.js's
  // shape) and 3 (each command still spells out its own) distinct
  // contract-verifying calls. Outside that range is not a shape this guard
  // has ever seen, and is worth a human's eyes before it is trusted.
  const total = contractVerifyingCallsIn(src).length;
  assert.ok(total >= 1 && total <= 3,
    `expected between 1 and 3 contract-verifying calls in bin/stwin.js, found ${total} — the per-command ` +
    "check above already ran; this is an additional, cruder alarm");
}

describe("the supervised path carries the capability secret", () => {
  test("Supervisor is never constructed without one", () => {
    // Without it, recall() fails every seal check, and the Twin is silently
    // mission-local again — inert in the one path the product exists for.
    const ctor = CLI.slice(CLI.indexOf("new Supervisor({"), CLI.indexOf("new Supervisor({") + 700);
    assert.match(ctor, /secret:\s*missionSecret\(\)/,
      "`stwin run` must pass the mission secret or cross-mission precedent is unreadable");
  });

  test("a Supervisor with no secret cannot read precedent at all", () => {
    const s = new Supervisor({ log: { read: () => [], head: () => null, append: () => {} }, repo: "/tmp" });
    assert.equal(s.secret, null, "the default is null — which is why the call site must be checked");
  });

  test("every twinDecide call site passes both repo and secret", () => {
    let found = 0;
    for (const f of ["bin/stwin.js", "src/supervise.js"]) {
      for (const call of callsTo(source(f), "twinDecide")) {
        found++;
        assert.match(call, /repo:/, `a twinDecide call site in ${f} omits repo: ${call.slice(0, 90)}`);
        assert.match(call, /secret:/, `a twinDecide call site in ${f} omits secret: ${call.slice(0, 90)}`);
      }
    }
    assert.equal(found, 2, "expected one twinDecide call site in each of bin/stwin.js and src/supervise.js — if this changed, the guard must change with it");
  });

  test("every verify call site passes baseRev", () => {
    // Without it `no_changes_under` returns INCONCLUSIVE, so the protected-paths
    // invariant silently stops running in `stwin verify`, `stwin complete` and
    // `stwin run`. That fix replaced an unconditional `return PASS`, and severing
    // all three call sites left the suite green: the repair was guarded as a unit
    // and not at its wiring, which is the same defect one commit later.
    //
    // UPDATED 2026-08-31: the supervisor's two contract-verifying callers used
    // to each spell out their own `verify(...)` call with its own `baseRev:` —
    // that asymmetry was itself a defect this file documents above `verificationOf`
    // (`attemptCompletion()` wrapped its `verify()` in try/catch, `contractAlreadyMet()`
    // did not). `runtime-core-hand` collapsed both into one method,
    // `Supervisor.verificationOf(s)`, which is the ONLY place in src/supervise.js
    // that calls `decideSync("code.contract.v1", ...)`. So the five
    // contract-verifying sites are no longer five identical-shaped `verify(...)`
    // calls — they are three literal `verify(...)` calls in bin/stwin.js plus two
    // CALLERS of one shared, already-guarded `verificationOf()`. Checking `baseRev:`
    // on the text of `this.verificationOf(s)` would find nothing to match, because
    // the argument moved inside the shared method — so this test checks it there,
    // and separately pins that both known callers still route through it rather
    // than reintroducing their own `verify()`/`decideSync()` call.
    // WIDENED 2026-08-31: `fleet-and-cli-hand` is routing these three
    // bin/stwin.js call sites through the registry the same way
    // src/supervise.js's two already did — one site at a time. Routing even
    // one turned the strict "exactly three literal verify() calls" count that
    // used to live here into 2 !== 3, which would have forced a red tree
    // between two green commits. `assertContractCallSitesAreSound` (defined
    // above `source`) reads both the pre- and post-routing shapes together
    // and follows one level of helper indirection, so it stays green through
    // every point in that routing, before and after. What it does not
    // relax: every one of the three named commands must still reach a call,
    // and every call reached must still carry baseRev. See "the widened
    // guard still refuses the weakening" below for the proof, run against
    // synthetic source rather than bin/stwin.js, which is not this worker's
    // territory to edit.
    assertContractCallSitesAreSound(source("bin/stwin.js"));

    // The two remaining sites: contractAlreadyMet() and attemptCompletion(),
    // src/supervise.js — both now grade the contract by calling `this.verificationOf(s)`,
    // never `verify(` or `decideSync(` directly. If either regresses to spelling
    // out its own call again, this loop below (the `decideSync("code.contract.v1"` scan)
    // would find a second one, or `verificationOf` calls would no longer appear at
    // both sites — either way this assertion goes red.
    const supervise = source("src/supervise.js");
    const verificationOfCallers = (supervise.match(/this\.verificationOf\(/g) || []).length;
    assert.equal(verificationOfCallers, 2,
      "expected exactly two callers of Supervisor.verificationOf() — contractAlreadyMet() and " +
      "attemptCompletion() — the supervisor's two contract-verifying sites; if a third caller or a " +
      "direct verify()/decideSync() call appears instead, this guard must be revisited");

    const decideSyncCalls = callsTo(supervise, "decideSync").filter((c) => /code\.contract\.v1/.test(c));
    assert.equal(decideSyncCalls.length, 1,
      "expected exactly one decideSync(\"code.contract.v1\", ...) call in src/supervise.js, inside " +
      "verificationOf() — a second one would mean a caller bypassed the shared, already-guarded method");
    assert.match(decideSyncCalls[0], /baseRev:/,
      `the sole decideSync("code.contract.v1", ...) call in src/supervise.js omits baseRev: ${decideSyncCalls[0].slice(0, 140)}`);
  });

  test("every contract-verifying call site is accounted for on toolchainBaseline", () => {
    // `toolchainBaseline` is `baseRev`'s exact failure mode, one wave later:
    // `src/verify.js:2059` and `:2125` both open with `if (toolchainBaseline)`,
    // so a call site that omits it does not error — vectors A (a `node` shim in
    // a fresh PATH dir) and B (an in-place rewrite with mtime restored) simply
    // stop existing for whatever `verify()` call that site made. Unlike
    // `baseRev`, the honest state today is NOT "all five pass it" — it is "one
    // of five does", and this test's job is to make every site's status a
    // pinned, named fact rather than something a reader has to go find. An
    // omission that is not written down here is indistinguishable from an
    // omission nobody has looked at yet.
    //
    // MEASURED 2026-08-31 (Wave C, docs/EXECUTION-WAVES.md): of the five
    // contract-verifying sites, exactly one passes it — src/supervise.js's
    // `verificationOf()`, the shared method the test above already pins to
    // `this.verificationOf(` at its two callers. The other four are named
    // below, each with why it is or is not exempt; none of the four omissions
    // is this worker's to fix — src/ and bin/ are runtime-core-hand's and
    // fleet-and-cli-hand's territory.
    // Reads both the verify() and decideSync() shapes (see
    // `contractVerifyingCallsIn` above) so this test does not go red for the
    // same reason the baseRev test above no longer does. It still requires
    // exactly three DISTINCT call texts — i.e. still un-collapsed, each
    // command spelling out its own call — because the per-site toolchainBaseline
    // tracking below reads each site's own call text to tell it apart from
    // the other two. If the three ever collapse behind one shared helper
    // (src/supervise.js's shape), that collapse alone will turn this
    // assertion red: not a bug in the collapse, but a sign that this test's
    // per-site tracking must be rewritten around the one shared call instead
    // — see the widened guard above for why the collapse itself must not be
    // what breaks the OTHER test.
    const calls = contractVerifyingCallsIn(source("bin/stwin.js"));
    assert.equal(calls.length, 3,
      "expected the same three contract-verifying call sites as the baseRev test above, each still spelled " +
      "out on its own rather than collapsed behind one shared helper; if that changed, that test already " +
      "failed and this one must be re-read before it is re-trusted");

    // Identified by their `verifier:` argument, not by position — position is
    // an accident of file order and would silently re-label a site if a
    // command were reordered.
    const preflight = calls.find((c) => /verifier:\s*"start-check"/.test(c));
    const verifyCmd = calls.find((c) => /verifier:\s*asWho/.test(c));
    const completeCmd = calls.find((c) => /verifier:\s*"independent-verifier"/.test(c));
    assert.ok(preflight && verifyCmd && completeCmd,
      "the three bin/stwin.js call sites must still be identifiable by their `verifier:` argument — " +
      `start-check, asWho (stwin verify), independent-verifier (stwin complete); found: ${calls.map((c) => c.slice(0, 60)).join(" | ")}`);

    // EXEMPT, by name and reason: `stwin start`'s D0.3 preflight check
    // (bin/stwin.js:555) runs before any participant has ever launched — see
    // the comment at bin/stwin.js:533. No tool has had a chance to be planted
    // by a mission that has not started, so there is nothing yet for a
    // toolchain baseline to protect against at this one call site. Arguably
    // defensible, not proven safe forever: if `start-check` is ever reached
    // after a participant could plausibly have run (e.g. re-entrant preflight
    // on a resumed mission), this exemption must be revisited.
    assert.doesNotMatch(preflight, /toolchainBaseline:/,
      "bin/stwin.js's start-check preflight now passes toolchainBaseline — update the comment above this " +
      "assertion from an exemption to a pin, the way baseRev is pinned");

    // NOT exempt — measured gaps. `stwin verify` and `stwin complete` are the
    // two CLI commands that grade a live mission's own contract, the exact
    // command class the 2026-08-25 escape rode in on, and neither passes a
    // toolchain baseline at all. A `node` shim planted in a fresh PATH dir or
    // an in-place rewrite with mtime restored is invisible to both. Pinned as
    // a known-red fact rather than left silent, so a reader sees the gap by
    // name; when either is wired, this assertion is the one line that must
    // flip, on purpose, with the fix that changed it.
    assert.doesNotMatch(verifyCmd, /toolchainBaseline:/,
      "`stwin verify` (bin/stwin.js:1121) now passes toolchainBaseline — this is GAP 1 closing; flip this " +
      "assertion to assert.match and update the comment above it");
    assert.doesNotMatch(completeCmd, /toolchainBaseline:/,
      "`stwin complete` (bin/stwin.js:1181) now passes toolchainBaseline — this is GAP 1 closing; flip this " +
      "assertion to assert.match and update the comment above it");

    // The one site that DOES pass it: src/supervise.js's verificationOf(),
    // already isolated by the baseRev test above as the sole
    // decideSync("code.contract.v1", ...) call in that file.
    const supervise = source("src/supervise.js");
    const superviseCall = callsTo(supervise, "decideSync").filter((c) => /code\.contract\.v1/.test(c))[0];
    assert.ok(superviseCall, "expected the sole decideSync(\"code.contract.v1\", ...) call in src/supervise.js " +
      "to still exist — the baseRev test above already requires exactly one");
    assert.match(superviseCall, /toolchainBaseline:\s*this\.toolchainBaseline/,
      "src/supervise.js's verificationOf() must pass its captured toolchainBaseline, or the Supervisor's own " +
      "contract check — the ONLY one of the five sites this test currently trusts — loses the guard too");

    // AND the field it passes must still be captured once, in the
    // constructor — not recomputed at the call site. Recomputing it there is
    // its own defect (docs/EXECUTION-WAVES.md, Wave C, GAP 2): a toolchain
    // scan taken at verification time, rather than at mission start, sees
    // whatever was planted in between as the new normal. This does not close
    // GAP 2 — the constructor itself is rebuilt fresh on every `stwin run`/
    // `stwin resume`, which is the deeper problem and is not visible to a
    // wiring test at all (see test/supervise.test.js's "a toolchain baseline
    // captured in one process protects nothing in the next" for the guard
    // that reaches it) — but it does pin the one property a text scan CAN
    // see: this call site must keep reading the field the constructor set,
    // not recompute it.
    assert.match(supervise, /this\.toolchainBaseline\s*=\s*shadowingBinaries\(\)/,
      "src/supervise.js's constructor no longer captures `this.toolchainBaseline = shadowingBinaries()` — " +
      "if it was moved, verificationOf()'s reference to `this.toolchainBaseline` above is now reading nothing");

    // NOT exempt — a measured gap, and the one the finding calls out by name:
    // `parentContract()` (src/fleet/parse-streams.js:257) is a `run`
    // predicate, "exactly the class these guards protect" — a fleet parent
    // contract graded through a planted shim is the same escape, on the fleet
    // path instead of the mission path.
    const coordinator = source("src/fleet/coordinator.js");
    const coordinatorCalls = callsTo(coordinator, "decideSync").filter((c) => /code\.contract\.v1/.test(c));
    assert.equal(coordinatorCalls.length, 1,
      "expected exactly one decideSync(\"code.contract.v1\", ...) call in src/fleet/coordinator.js — " +
      "parentVerification(); a second one, or none, means this guard's premise moved and must be re-read");
    assert.doesNotMatch(coordinatorCalls[0], /toolchainBaseline:/,
      "src/fleet/coordinator.js's parentVerification() (around :394) now passes toolchainBaseline — this is " +
      "GAP 1 closing on the fleet path; flip this assertion to assert.match and update the comment above it");
  });

  test("the precedent write path carries the mission secret", () => {
    // `recall()` refuses unsealed entries, so a `remember()` that loses the
    // secret writes precedent that can never be read back — the write-side twin
    // of the read-side fix, which had no guard at all.
    const calls = callsTo(source("bin/stwin.js"), "remember");
    assert.equal(calls.length, 1, "one place writes precedent; if that changed, this guard must change with it");
    assert.match(calls[0], /missionSecret\(\)/,
      "stwin decide must seal the precedent it records, or the Twin can never read it back");
  });

  test("both twin reporting commands read precedent with the secret", () => {
    const calls = callsTo(source("bin/stwin.js"), "preferences");
    assert.ok(calls.length >= 2, `expected at least two preferences() call sites, found ${calls.length}`);
    for (const call of calls) {
      assert.match(call, /missionSecret\(\)/,
        `a preferences() call site omits the secret, so it reports "the Twin has learned nothing yet" while sealed precedent sits on disk: ${call.slice(0, 90)}`);
    }
  });
});

describe("the widened contract-call-site guard still refuses the weakening", () => {
  // A guard that accepts both the pre- and post-routing shapes is easy to
  // widen into one that accepts anything. Proof that it does not: three
  // one-line weakenings, one per shape named in the task this file was
  // updated for, each applied to a synthetic fixture rather than to
  // bin/stwin.js — which is `fleet-and-cli-hand`'s territory, not this
  // worker's, and does not exist in the post-routing shape yet anyway. The
  // fixtures are built by hand, in memory, and run through the SAME
  // `assertContractCallSitesAreSound` the real test above runs — never a
  // second copy of the check that could drift from the first and quietly
  // stop meaning the same thing.

  const PRE_ROUTING = `
    function contractSatisfiedAlready(contract, repo, baseRev) {
      r = verify(contract, repo, { verifier: "start-check", baseRev: baseRev, preflight: true });
    }
    function cmdVerify(argv) {
      const r = verify(s.contract, REPO, { executor: s.participant, verifier: asWho, baseRev: s.baseRev });
    }
    function cmdComplete() {
      const r = verify(s.contract, REPO, { executor: s.participant, verifier: "independent-verifier", baseRev: s.baseRev });
    }
  `;

  const POST_ROUTING = `
    function verifyContractSite(contract, repo, opts) {
      const d = decideSync("code.contract.v1", { contract, repo, verifier: opts.verifier, baseRev: opts.baseRev });
      return d;
    }
    function contractSatisfiedAlready(contract, repo, baseRev) {
      r = verifyContractSite(contract, repo, { verifier: "start-check", baseRev: baseRev });
    }
    function cmdVerify(argv) {
      const r = verifyContractSite(s.contract, REPO, { verifier: asWho, baseRev: s.baseRev });
    }
    function cmdComplete() {
      const r = verifyContractSite(s.contract, REPO, { verifier: "independent-verifier", baseRev: s.baseRev });
    }
  `;

  test("sanity: both fixtures pass unmutated — the guard is not accidentally always red", () => {
    assert.doesNotThrow(() => assertContractCallSitesAreSound(PRE_ROUTING),
      "the pre-routing fixture should pass; if it does not, the guard above is not the guard this test proves");
    assert.doesNotThrow(() => assertContractCallSitesAreSound(POST_ROUTING),
      "the post-routing fixture should pass; if it does not, the guard above cannot possibly accept the " +
      "real post-routing shape either");
  });

  test("weakening 1 — dropping baseRev from the routed decideSync call goes red", () => {
    const mutated = POST_ROUTING.replace("baseRev: opts.baseRev });", "});");
    assert.notEqual(mutated, POST_ROUTING, "this mutation's target string was not found in the fixture");
    assert.throws(() => assertContractCallSitesAreSound(mutated), /omits baseRev/,
      "a decideSync(\"code.contract.v1\", ...) call missing baseRev must fail the widened guard exactly as " +
      "a bare verify() call missing it always did — routing must not be a way to lose the property this " +
      "guard exists to protect");
  });

  test("weakening 2 — bypassing the shared helper in one caller goes red", () => {
    const mutated = POST_ROUTING.replace(
      'const r = verifyContractSite(s.contract, REPO, { verifier: "independent-verifier", baseRev: s.baseRev });',
      "const r = { verdict: \"PASS\", results: [] }; // bypassed the helper",
    );
    assert.notEqual(mutated, POST_ROUTING, "this mutation's target string was not found in the fixture");
    assert.throws(() => assertContractCallSitesAreSound(mutated), /does not reach any contract-verifying call/,
      "`stwin complete` silently no longer calling the shared helper must be caught even though the other " +
      "two commands still do — a guard graded only on the total count of decideSync calls in the file " +
      "would miss exactly this, because the file-wide total does not change");
  });

  test("weakening 3 — deleting a verify() site without routing it goes red", () => {
    const mutated = PRE_ROUTING.replace(
      'const r = verify(s.contract, REPO, { executor: s.participant, verifier: "independent-verifier", baseRev: s.baseRev });',
      "",
    );
    assert.notEqual(mutated, PRE_ROUTING, "this mutation's target string was not found in the fixture");
    assert.throws(() => assertContractCallSitesAreSound(mutated), /does not reach any contract-verifying call/,
      "the pre-routing shape must be held to the same standard as the post-routing one — a site that " +
      "vanishes with nothing put in its place must not be indistinguishable from a site that was legitimately " +
      "moved behind the registry");
  });
});

describe("every test file is actually run, locally and in CI", () => {
  // A test directory nothing globs is worse than no test at all: it is a guard
  // that reports green because it never ran. `test/attack/` was added after this
  // file, and neither `npm test` nor CI would have found it.

  /** `test/*.test.js` → a regex over repo-relative paths. */
  const globToRe = (g) => new RegExp("^" + g.replace(/[.]/g, "\\.").replace(/\*/g, "[^/]*") + "$");

  // Quoted OR bare. The patterns used to be quoted, which meant `node` expanded
  // them itself — and `node --test` only learned to expand globs in v22, so
  // `npm test` could not run at all on the Node 18 and 20 that package.json
  // still promises to support. Unquoting hands expansion to the shell, which
  // every version has. This matcher previously required the quotes, so removing
  // them emptied `npmGlobs` and the guard reported every test file orphaned —
  // it was pinning the spelling rather than the meaning (R9).
  const globsIn = (s) => [...s.matchAll(/"?((?:[^"\s]*\/)?[^"\s]*\.test\.js)"?/g)].map((m) => m[1]);

  const npmGlobs = globsIn(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.test);
  const ciGlobs = globsIn(
    readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")
      .split("\n").find((l) => l.includes("node --test")) || "",
  );

  test("no shell script uses a mktemp template GNU coreutils rejects", () => {
    // `mktemp -t stwin-demo` is BSD-only. GNU requires X's and fails with "too
    // few X's in template", which left DEMO_LOG empty in demo/run.sh — so the
    // participant's output was redirected to nothing, the participant never
    // started, and no effect ever went in flight. `bash test/chaos.sh 10` failed
    // 10 out of 10 on Linux and passed on every macOS machine, and the cause was
    // one missing suffix in a temp filename.
    //
    // Every one of the product's own falsification commands runs through that
    // line. On the platform most users are on, none of them worked.
    const offenders = [];
    for (const dir of ["demo", "test"]) {
      for (const f of readdirSync(join(ROOT, dir))) {
        if (!f.endsWith(".sh")) continue;
        const body = readFileSync(join(ROOT, dir, f), "utf8");
        for (const line of body.split("\n")) {
          if (line.trimStart().startsWith("#")) continue;
          const m = line.match(/mktemp\s+(?:-d\s+)?-t\s+(\S+)/);
          if (m && !/XXX/.test(m[1])) offenders.push(`${dir}/${f}: ${m[0]}`);
        }
      }
    }
    assert.deepEqual(offenders, [],
      `mktemp -t without X's fails on GNU coreutils, silently yielding an empty path:\n  ${offenders.join("\n  ")}`);
  });

  test("a test that snapshots the CLI also snapshots package.json", () => {
    // Eight test files copy bin/ and src/ into a temp directory and run the CLI
    // from there. None of them copied package.json, which is what declares
    // `"type": "module"` — so the snapshot's CLI had no ESM scope. Node 20.19+
    // and 22 detect module syntax and guess right, so this passed on every
    // machine anyone ran it on. Node 18 does not guess, and all eight files died
    // with `SyntaxError: Cannot use import statement outside a module` on the
    // version package.json itself promises to support.
    //
    // The defect was invisible for the life of the project because CI had never
    // run. This is the guard that makes it visible without one.
    const offenders = [];
    for (const f of readdirSync(join(ROOT, "test", "attack"))) {
      if (!f.endsWith(".test.js")) continue;
      const body = readFileSync(join(ROOT, "test", "attack", f), "utf8");
      const snapshots = /for \(const d of \[[^\]]*"bin"[^\]]*\]\) cpSync/.test(body);
      if (snapshots && !/cpSync\(join\(\w+, "package\.json"\)/.test(body)) offenders.push(f);
    }
    assert.deepEqual(offenders, [],
      `these files snapshot bin/ without package.json, so the copied CLI has no "type":"module" and cannot run on Node 18: ${offenders.join(", ")}`);
  });

  test("a test that snapshots the CLI also snapshots hooks/", () => {
    // The same defect as package.json above, one directory over, and it fired
    // for real: `src/init.js` began importing `classifyShell` from
    // `hooks/lib.mjs` — so that the policy it writes is judged by the same
    // vocabulary that judges the participant at run time — and seven snapshot
    // files went red at once with ERR_MODULE_NOT_FOUND. Twenty-two failing
    // subtests, none of them about the thing that changed.
    //
    // `src/hooks.js` has re-exported from `hooks/lib.mjs` for a long time; what
    // was new is that the CLI's import graph now *reaches* it. So the boundary
    // is not "src must not import hooks" — the product genuinely needs that
    // file. It is that a snapshot of the CLI which omits it is not a snapshot
    // of the CLI.
    //
    // Guarded rather than merely fixed, because the next dependency added to
    // that graph would otherwise fail the same way and cost the same hour.
    const offenders = [];
    for (const f of readdirSync(join(ROOT, "test", "attack"))) {
      if (!f.endsWith(".test.js")) continue;
      const body = readFileSync(join(ROOT, "test", "attack", f), "utf8");
      const snapshot = /for \(const d of \[([^\]]*"bin"[^\]]*)\]\) cpSync/.exec(body);
      if (snapshot && !/"hooks"/.test(snapshot[1])) offenders.push(f);
    }
    assert.deepEqual(offenders, [],
      "these files snapshot bin/ and src/ without hooks/, and src/init.js imports hooks/lib.mjs — " +
      `the copied CLI cannot start: ${offenders.join(", ")}`);
  });

  test("the patterns parsed out of both files are not empty", () => {
    // Without this, a matcher that stops matching turns every assertion below
    // into a statement about an empty list. `orphans` would be every file — loud
    // — but `CI runs exactly what npm test runs` compares two empty arrays and
    // passes, which is the check-that-ceased-to-exist shape (R11).
    assert.ok(npmGlobs.length > 0, "no test pattern parsed out of package.json scripts.test");
    assert.ok(ciGlobs.length > 0, "no test pattern parsed out of the ci.yml `node --test` line");
  });

  /** Every *.test.js under test/, repo-relative. */
  function testFiles(dir = join(ROOT, "test"), prefix = "test") {
    const out = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) out.push(...testFiles(join(dir, e.name), `${prefix}/${e.name}`));
      else if (e.name.endsWith(".test.js")) out.push(`${prefix}/${e.name}`);
    }
    return out;
  }

  test("no test file exists that npm test does not run", () => {
    const res = npmGlobs.map(globToRe);
    const orphans = testFiles().filter((f) => !res.some((re) => re.test(f)));
    assert.deepEqual(orphans, [],
      `these test files are never executed by \`npm test\` (${npmGlobs.join(" ")}) — a guard that does not run is not a guard`);
  });

  test("CI runs exactly what npm test runs", () => {
    assert.deepEqual([...ciGlobs].sort(), [...npmGlobs].sort(),
      "package.json and .github/workflows/ci.yml disagree about which tests exist; the one that runs fewer is the one that matters");
  });

  test("the adversary's directory is among them", () => {
    assert.ok(npmGlobs.some((g) => g.startsWith("test/attack/")),
      "test/attack/ holds the tests written from the attacker's side; dropping it from the glob silently disarms them");
  });
});

describe("baseRev survives the fold, or the morning report is empty", () => {
  test("a mission records the revision it started from", () => {
    const log = new Log(scratch("stwin-wire-"));
    log.append("MissionCreated", { id: "m1", goal: "g", contract: { outcomes: [] }, policy: {}, baseRev: "abc123" });
    assert.equal(fold(log.read()).baseRev, "abc123",
      "without baseRev the review triage has nothing to diff against and silently reports nothing");
  });

  test("the report's triage is driven by it, so losing it is not cosmetic", () => {
    assert.match(CLI, /triage\(REPO, s\.baseRev/,
      "if this call site changes, the guard above must change with it");
  });
});

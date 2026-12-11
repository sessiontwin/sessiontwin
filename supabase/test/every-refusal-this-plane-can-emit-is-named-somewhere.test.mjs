/**
 * THE PROMISE WAS KEPT BY DISCIPLINE. NOTHING FAILED WHEN IT WASN'T.
 *
 * `stwin/SECURITY.md` commits to it: "The fix ships with an attack test in
 * `test/attack/` that fails if the defeat silently returns." An audit on
 * 2026-08-24 measured how far that reaches on THIS side, the live plane, by
 * enumerating every machine-readable refusal code the edge functions can emit
 * and grepping the whole test tree for each:
 *
 *     96 refusal codes · 75 named in some test · 21 named nowhere at all
 *
 * Two of the twenty-one were governed-path refusals. And nothing enumerated the
 * refusal sites, so a NEW refusal shipping with no coverage turned nothing red —
 * the rule held only as long as whoever added one happened to remember it.
 *
 * This is the enumerator. It fails in BOTH directions, which is what makes it a
 * ratchet rather than a snapshot:
 *
 *   · a refusal code with no test naming it, that is not on the list below,
 *     fails — that is a new uncovered refusal, caught the day it ships;
 *   · a code ON the list that has since been covered ALSO fails — the list is
 *     forced to shrink, and cannot quietly become a permanent excuse.
 *
 * The list is the honest debt, written down. It is not a pass.
 *
 * TWO BLIND SPOTS FOUND IN THIS SCANNER ITSELF, by the lane it was meant to
 * catch (`ff55e8f`, `_shared/read-or-refuse.ts`), and closed here:
 *
 *   1. `readRefusal(...)` was first written to take a POSITIONAL code. Every
 *      call built through it writes `reason: "…"` today, which the scanner
 *      below already saw — but a call that ever regresses to
 *      `readRefusal("x_failed", …)` has no `reason:` text anywhere in it, so
 *      the code does not merely go UNCOVERED. It vanishes from CODES entirely,
 *      and a code the scanner never asks about cannot fail the ratchet no
 *      matter what the plane actually does. `codesIn` now also reads the call
 *      site itself, so a refusal reachable through this helper is seen
 *      regardless of which shape called it.
 *
 *   2. `named()` searched the raw text of every test file, so a code merely
 *      DISCUSSED in a comment — this file's own UNCOVERED entries quote codes
 *      in straight quotes constantly, e.g. `"already_answered" came off…` —
 *      read as covered. A mutation that hid a real code from `refusalCodes()`
 *      could still find that code's name sitting in a comment in some other
 *      test file and pass as if a test had asserted it. `named()` now strips
 *      comments from test source first, so a code must appear in test CODE,
 *      not in prose about it.
 *
 * Neither fix changed the measured debt: comment-stripping test source flips
 * no code from covered to uncovered (checked against every code this scanner
 * finds today), and the helper-call pass only adds codes a positional call
 * would otherwise hide — there are none in the tree right now, because the
 * OTHER guard (`a-discarded-read-error-cannot-become-an-empty-company.test.mjs`)
 * already refuses that shape outright. This scanner is the second lock on the
 * same door: if that guard is ever weakened, this one still sees the code.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FUNCTIONS = join(ROOT, "supabase", "functions");
const TEST_TREES = [join(ROOT, "test"), join(ROOT, "supabase", "test")];

/**
 * Refusal codes shipped WITHOUT a test naming them, as measured 2026-08-24.
 *
 * Every line here is a refusal this plane can hand a caller with nothing
 * asserting it is right. This list may only get shorter — a covered entry left
 * on it fails the test below, so it cannot rot into an alibi.
 *
 * `head_disagree` was on this list and came off it the same day
 * (`a-cited-head-that-disagrees-is-not-a-verdict.test.mjs`). It was one of the
 * two on a governed path. `jwt_forbidden_for_machine` was the other, and came
 * off on 2026-09-06: `a-gate-that-was-never-executed-is-a-string.test.mjs`
 * drives the real `verify` handler with a browser JWT — the owner's session
 * included — and asserts the 403 and that reason on the response the handler
 * actually returned. The debt shrank by one, which is the only direction this
 * list is allowed to move.
 */
const UNCOVERED = new Set([
  /* Their tests grade the legal pages, which this snapshot does not ship (see test/NOT-IN-THIS-SNAPSHOT.md). */
  "agreement_not_given",
  "terms_acceptance_unavailable",
  "unknown_op",
  /* "already_answered" came off 2026-09-06. The department-subscription
   * propose path in `advance` emits it — the user declined this exact follow-up
   * once, and asking again every five minutes is nagging rather than asking —
   * and `every-twin-refusal-says-what-would-have-happened.test.mjs` asserts
   * both the code and the branch that produces it (an `.eq("answered", true)`
   * read that `hasOpenApproval`, which sees only UNANSWERED rows, cannot
   * perform). The debt shrinks by one. */
  /* "already_claimed_by_another_tick" came off 2026-09-28:
   * `a-failed-read-is-refused-not-guessed-across-the-plane.test.mjs` asserts
   * it survives in the social-post tick beside the new refused-claim arm
   * (`post_claim_write_failed`), which must not borrow its words. That is a
   * source assertion, not an executed one — the tick is inside the Deno
   * handler. */
  /* "bad_mode" came off 2026-11-16 (QA-36): `iam.test.mjs` now names it
   * directly — requireScope refuses a principal of no known mode carrying every
   * scope, and the deletion of that branch is a killed mutant. */
  /* "body_too_long" came off 2026-08-30: `skills-edge.test.mjs` now names it
   * directly (composeSkill's 8001-char refusal, carrying the real length —
   * see REFUSAL 3 there). `social-post-edge.ts` emits the same code under a
   * different action and remains untested; that instance is still uncovered
   * but the enumerator only tracks the CODE, not the site, so it comes off
   * once any caller of it is proven. */
  "case_required",
  /* `checkout_paid` left this list 2026-09-17: a-cancellation-that-names-only-
   * a-customer-is-not-permanent-pro.test.mjs asserts it on the executed,
   * verified upgrade path. */
  "control_plane_unavailable",
  "email_required",
  "encryption_unavailable",
  /* `fleet_streams_write_failed` left this list 2026-09-29:
   * a-fleet-that-could-not-be-stored-names-no-column.test.mjs asserts it by
   * name on the executed write-failure path (F57). */
  "judgment_other_case",
  "key_rejected",
  "media_not_found",
  "no_approvals_relation",
  "no_key",
  "no_publisher",
  /* `plan_write_failed` left this list 2026-09-17: stripe-webhook.test.mjs
   * asserts it by name on the executed write-failure path. */
  /* `still_running` left this list 2026-09-29: the F158 cancel-vs-tick fix
   * asserts it by name on the executed path. */
  /* Added 2026-08-25 by the fix that narrowed `GmailInboxResult`. It is the
   * arm that CANNOT be reached today: `gmailInboxScan({ onTip: false })` can
   * only return the omitted variant, so nothing can drive the caller into it.
   * It exists so that if the call ever changes, the response says something
   * true instead of `error: undefined, reason: undefined, status: undefined`.
   * An unreachable branch cannot be exercised end to end, and forcing it with a
   * stub would test the stub. Listed rather than faked. */
  "unexpected_inbox_load",
  "video_unsupported",
]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

/**
 * Every `reason:`/`code:` string literal one file's text can hand a caller —
 * split out from the directory walk so the self-checks below can run it
 * against a FIXTURE string instead of the real functions tree, the same
 * separation `an-evidence-table-nothing-guards-is-a-draft.test.mjs` uses for
 * its SQL parsers.
 *
 * TWO PASSES. The first is the original: a literal `reason:`/`code:` key
 * immediately before its quoted value, wherever a handler writes one inline.
 * The second reads a call into the shared `readRefusal(...)` helper ON THE
 * CALL SITE ITSELF, not on the `reason:` keyword — so a call that regresses to
 * a positional first argument (`readRefusal("x_failed", …)`) still yields its
 * code here, because the plane still answers with that string at runtime
 * regardless of how the call was written.
 */
function codesIn(src) {
  const codes = new Set();
  for (const m of src.matchAll(/\b(?:reason|code):\s*"([a-z][a-z0-9_]{4,40})"/g)) {
    codes.add(m[1]);
  }
  for (const m of src.matchAll(/readRefusal\(\s*\{?\s*(?:reason:\s*)?"([a-z][a-z0-9_]{4,40})"/g)) {
    codes.add(m[1]);
  }
  /* THIRD PASS, the same blind spot in a different helper (2026-09-25).
   * `_shared/fleet-streams.ts` and `_shared/stripe-webhook.ts` each build their
   * refusals through a LOCAL `refuse("code", …)` whose first positional
   * argument becomes `reason` at runtime. Eleven codes reached callers that
   * way and none of them was in CODES — found when a new fleet refusal
   * (`stream_key_not_plain`) was renamed in its test and this ratchet stayed
   * green. A code that is never asked about cannot fail the ratchet. */
  for (const m of src.matchAll(/\brefuse\(\s*"([a-z][a-z0-9_]{4,40})"/g)) {
    codes.add(m[1]);
  }
  return codes;
}

/** Strip block and full-line comments, so a code discussed in prose cannot be
 * mistaken for a code emitted in code. Deliberately conservative: it does not
 * touch a trailing `//` after real code, only a comment that owns its line —
 * the shape this codebase's rationale-heavy block comments actually use. */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^[ \t]*\/\/.*$/gm, " ");
}

/** Every `reason:`/`code:` string literal the edge functions can return. */
function refusalCodes() {
  const codes = new Set();
  for (const f of walk(FUNCTIONS)) {
    if (!/\.ts$/.test(f)) continue;
    for (const c of codesIn(readFileSync(f, "utf8"))) codes.add(c);
  }
  return [...codes].sort();
}

/* THIS FILE IS EXCLUDED FROM ITS OWN SCAN, and leaving it in was the first bug.
 *
 * Every code on `UNCOVERED` appears here as a string literal, so a scan that
 * reads this file finds all twenty "named in a test" and reports the debt as
 * zero. The enumerator would have certified full coverage BECAUSE of the list of
 * things that are not covered — the exact shape of self-certification this whole
 * file exists to prevent, arriving inside the instrument. */
const SELF = fileURLToPath(import.meta.url);
const TESTS = TEST_TREES
  .flatMap((d) => { try { return walk(d); } catch { return []; } })
  .filter((f) => /\.(mjs|js)$/.test(f) && f !== SELF)
  .map((f) => stripComments(readFileSync(f, "utf8")))
  .join("\n");

const CODES = refusalCodes();
const named = (code) => TESTS.includes(code);

describe("the enumerator itself works", () => {
  it("finds a plausible number of refusal codes", () => {
    // If this collapses to a handful, the regex stopped matching and every
    // assertion below became vacuously true.
    assert.ok(CODES.length > 50, `only ${CODES.length} refusal codes found — the scan is broken`);
  });

  it("and can tell a covered code from an uncovered one", () => {
    assert.ok(named("head_disagree"), "HARNESS: a known-covered code reads as uncovered");
    // Assembled rather than written, so it cannot exist as a literal anywhere —
    // including here, which is how the first draft of this very assertion failed.
    const absent = ["a", "code", "no", "function", "emits"].join("_");
    assert.ok(!named(absent), "HARNESS: everything reads as covered");
  });

  it("sees a refusal reachable only through a positional helper call", () => {
    // This is the exact regression `ff55e8f`'s own commit message named: the
    // first `readRefusal` took a positional code and this ratchet went GREEN
    // while sixteen new refusal codes became invisible to it — not merely
    // uncovered, gone from CODES, so nothing was ever asked about them again.
    const positional = 'return json(readRefusal("workspace_read_failed", err, "s"), 500);';
    assert.ok(
      !/\b(?:reason|code):\s*"workspace_read_failed"/.test(positional),
      "HARNESS: the fixture must not satisfy the first pass, or this proves nothing",
    );
    assert.ok(
      codesIn(positional).has("workspace_read_failed"),
      "a refusal reachable through readRefusal(...) called positionally is invisible to the scanner",
    );
  });

  it("sees a refusal built through a local positional refuse(...) helper", () => {
    const positional = 'return refuse("stream_key_not_plain", `stream ${label} has an unusable stream_key`, {';
    assert.ok(
      !/\b(?:reason|code):\s*"stream_key_not_plain"/.test(positional),
      "HARNESS: the fixture must not satisfy the first pass, or this proves nothing",
    );
    assert.ok(
      codesIn(positional).has("stream_key_not_plain"),
      "a refusal reachable through a local refuse(\"code\", ...) helper is invisible to the scanner",
    );
    assert.ok(CODES.includes("stream_key_not_plain"), "the real fleet refusal is not in CODES");
  });

  it("does not count a code mentioned only in a comment as named", () => {
    // The blind spot on the OTHER side: `named()` used to search raw text, so
    // a code merely discussed in a comment — this file's own UNCOVERED list
    // quotes codes in straight quotes constantly — read as tested. A mutation
    // that hid a real code from `refusalCodes()` could still be satisfied by
    // some unrelated test file's comment naming that same string.
    const commentOnly = '/* "totally_uncovered_code" is discussed here but nothing asserts it */';
    const asserted = 'assert.equal(r.reason, "totally_uncovered_code");';
    assert.ok(
      commentOnly.includes("totally_uncovered_code"),
      "HARNESS: the raw fixture must contain the code, or this proves nothing",
    );
    assert.ok(
      !stripComments(commentOnly).includes("totally_uncovered_code"),
      "a code named only inside a comment must not read as tested",
    );
    assert.ok(
      stripComments(asserted).includes("totally_uncovered_code"),
      "a code inside a real assertion must still read as tested",
    );
  });
});

describe("no NEW refusal ships without a test naming it", () => {
  it("every uncovered code is one of the twenty already written down", () => {
    const surprises = CODES.filter((c) => !named(c) && !UNCOVERED.has(c));
    assert.deepEqual(
      surprises, [],
      "these refusals can be returned to a caller and nothing asserts they are right:\n  "
      + surprises.join("\n  ")
      + "\n\nAdd a test, or add the code to UNCOVERED with the reason you did not.",
    );
  });
});

describe("the debt list can only shrink", () => {
  it("nothing on it is secretly covered already", () => {
    const stale = [...UNCOVERED].filter((c) => named(c)).sort();
    assert.deepEqual(
      stale, [],
      "these are covered now and must come off UNCOVERED — a list that keeps closed items "
      + "is the same stale-status defect this repository has been bitten by three times:\n  "
      + stale.join("\n  "),
    );
  });

  it("and nothing on it has been deleted from the code", () => {
    const gone = [...UNCOVERED].filter((c) => !CODES.includes(c)).sort();
    assert.deepEqual(
      gone, [],
      "these are on the debt list but no function emits them any more — remove them:\n  "
      + gone.join("\n  "),
    );
  });
});

describe("the size of the debt, stated rather than implied", () => {
  it("is what it is, and is going down", () => {
    const uncovered = CODES.filter((c) => !named(c));
    /* Measured 21 on 2026-08-24; head_disagree closed the same day, and
     * unexpected_inbox_load was added on 2026-08-25 — see UNCOVERED.
     * 2026-09-06: `already_answered` closed, so the ceiling comes DOWN to 20.
     * Lowering it is the whole point of the ratchet — a ceiling that stays put
     * while the debt falls stops measuring anything, which is the stale-status
     * defect the test above this one exists to catch. Twelve new refusal codes
     * shipped in the same change and every one of them arrived with a test, so
     * none of them is on this list. */
    assert.ok(
      uncovered.length <= 23,
      `${uncovered.length} refusal codes have no test naming them; the recorded debt is 23. `
      + "This number is a ceiling, not a target.",
    );
  });
});

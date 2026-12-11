/**
 * THE TENTH ACTION — two refusal codes, named here.
 *
 * `report?action=learnings` (commit 3dd7352) closed the dead hop: until
 * 2026-08-30 `morning/lib/session-learnings.js` extracted typed learnings out
 * of every finished session on the founder's own machine, through their own
 * `claude`, on their tokens, and `cloudLearnings` posted them into a 501
 * `action not implemented` that "logged and dropped" them, silently, every
 * run. `edge-hand` built the handler and the pure module beneath it
 * (`_shared/session-learnings.ts`) and deliberately left two new refusal
 * codes off `UNCOVERED` in
 * `every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs` — putting
 * its own codes on the debt list would be self-certification. That left the
 * enumerator red at 22 against a ceiling of 21. This file is the honest
 * close: it names `standing_not_asserted` and `digest_not_sha256` in real
 * assertions, not in a list of things nobody tested.
 *
 * Three properties matter more than the rest, because each encodes a law
 * this handler exists to keep:
 *
 *   1. `asserted` is an ALLOW-LIST OF ONE. `standing: "verified"` must be
 *      refused exactly like `"evidenced"` — a deny-list on `evidenced` alone
 *      would admit `verified` and still read like a guard. The constant is
 *      WRITTEN into the row, never read from the payload.
 *   2. `digest_not_sha256` is a PRIVACY guard. `digestForRepo()` in the same
 *      morning module returns the session TEXT — up to ~100KB of transcript
 *      — where `run.js:845` returns its sha256. The refusal must carry the
 *      LENGTH and never the value; echoing it back would be the same mistake
 *      one hop later.
 *   3. A duplicate retry is a SUCCESS, never a 409. `isSessionLearningDuplicate`
 *      must be true for `23505` and the retry index's own message, and FALSE
 *      for `23503` (a foreign-key violation) and `PGRST205` (a missing
 *      relation) — neither is a duplicate and must not be swallowed as one.
 *
 * Nothing here touches the network or the database. The pure helpers in
 * `_shared/session-learnings.ts` are exercised for real, the same way
 * `iam.test.mjs` imports `_shared/iam.ts` directly; the Edge handler is
 * asserted on its own statements, in the style of `bounded-claims.test.mjs`
 * beside it.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, ".."); // sessiontwin/supabase
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const sl = await import(
  pathToFileURL(join(ROOT, "functions/_shared/session-learnings.ts")).href
);
const {
  MAX_LEARNINGS_PER_SESSION,
  MAX_STATEMENT_CHARS,
  MIN_STATEMENT_CHARS,
  SESSION_BELIEF_STANDING,
  SESSION_LEARNING_KINDS,
  claimedForeignStanding,
  isMissingSessionLearningsRelation,
  isSessionLearningDuplicate,
  normalizeSessionDigest,
  normalizeTool,
  statementCharLength,
  validateSessionLearnings,
} = sl;

/** Comments may cite a rule; only code can break one. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const REPORT_SRC = read("functions/report/index.ts");
const REPORT_CODE = stripComments(REPORT_SRC);

const LEARNINGS_BLOCK = (() => {
  /* `action === "learnings"` alone is NOT unique — it also appears earlier as
   * a ternary guard picking the required scope (`needed = ... : action ===
   * "learnings" ? "mission:answer" : ...`). The branch itself must be found
   * by its `if (` prefix or this slice silently grabs the wrong, much
   * earlier, span of the file. */
  const at = REPORT_CODE.indexOf('if (action === "learnings") {');
  const next = REPORT_CODE.indexOf("action not implemented", at);
  assert.ok(at > 0 && next > at, "the learnings branch is not where this file expects it");
  const block = REPORT_CODE.slice(at, next);
  assert.ok(block.length < 6000, `HARNESS: sliced ${block.length} chars — this is not just the learnings branch`);
  return block;
})();

/** A statement long enough to pass the floor, short enough for the ceiling. */
const ok20 = "x".repeat(MIN_STATEMENT_CHARS);
const validLearning = (over = {}) => ({ kind: "learning", statement: ok20, ...over });

/* ═══════════════════ 1. ASSERTED — an allow-list of one ═══════════════════ */

describe("standing is an allow-list of one, and it refuses rather than coerces", () => {
  it("asserted is admitted, in any case and around whitespace", () => {
    for (const v of ["asserted", "ASSERTED", "Asserted", "  asserted  ", "AsSeRtEd"]) {
      assert.equal(claimedForeignStanding({ standing: v }), null, v);
    }
  });

  it("evidenced is refused by name — the constant it tries to launder", () => {
    const hit = claimedForeignStanding({ standing: "evidenced" });
    assert.ok(hit);
    assert.equal(hit.claimed, "evidenced");
    assert.equal(hit.where, "payload");
  });

  it("verified is ALSO refused — a deny-list on evidenced alone would have admitted it", () => {
    /* This is the one that matters: `!== "evidenced"` reads like a guard and
     * is not one, because it lets "verified", "proven", "confirmed" straight
     * through. An allow-list of one refuses every word except its own. */
    for (const word of ["verified", "proven", "confirmed", "VERIFIED"]) {
      const hit = claimedForeignStanding({ standing: word });
      assert.ok(hit, `${word} must be refused — a deny-list would have admitted it`);
      assert.equal(hit.claimed, word.trim());
    }
  });

  it("absent standing claims nothing", () => {
    assert.equal(claimedForeignStanding({}), null);
    assert.equal(claimedForeignStanding({ standing: null }), null);
    assert.equal(claimedForeignStanding({ standing: undefined }), null);
  });

  it("scans both body.standing and every body.learnings[i].standing, and where names the site", () => {
    assert.deepEqual(
      claimedForeignStanding({ learnings: [{ standing: "evidenced" }] }),
      { claimed: "evidenced", where: "learnings[0]" },
    );
    assert.deepEqual(
      claimedForeignStanding({
        standing: "asserted",
        learnings: [{ standing: "asserted" }, { standing: "asserted" }, { standing: "verified" }],
      }),
      { claimed: "verified", where: "learnings[2]" },
    );
    /* A foreign top-level claim is found before any item is even inspected. */
    assert.equal(
      claimedForeignStanding({ standing: "evidenced", learnings: [{ standing: "asserted" }] }).where,
      "payload",
    );
    /* A clean batch with no standing field anywhere claims nothing. */
    assert.equal(
      claimedForeignStanding({ learnings: [{ kind: "learning" }, { kind: "failure" }] }),
      null,
    );
  });

  it("the constant is WRITTEN, never read from the payload", () => {
    /* Even a row whose caller smuggled `standing: "evidenced"` past this
     * function comes out `asserted` — validateSessionLearnings never reads
     * item.standing at all. This is the defense the header promises: forcing
     * the constant is a second, independent guard behind the refusal above. */
    const { rows } = validateSessionLearnings(
      [{ kind: "learning", statement: ok20, standing: "evidenced" }],
      { workspace_id: "ws-1", mission_id: "m-1" },
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].standing, SESSION_BELIEF_STANDING);
    assert.equal(SESSION_BELIEF_STANDING, "asserted");
  });

  it("report/index.ts refuses standing_not_asserted before a single row is read, 400, naming the word tried", () => {
    const at = LEARNINGS_BLOCK.indexOf("const foreign = claimedForeignStanding(body);");
    const missionsAt = LEARNINGS_BLOCK.indexOf('.from("missions")');
    assert.ok(at > 0 && missionsAt > at, "the standing check must run before the mission row is fetched");
    const block = LEARNINGS_BLOCK.slice(at, at + 500);
    assert.match(block, /reason: "standing_not_asserted"/);
    assert.match(block, /claimed: foreign\.claimed/, "the refusal must echo the word actually tried, not a fixed string");
    assert.match(block, /where: foreign\.where/);
    assert.match(block, /accepted: \[SESSION_BELIEF_STANDING\]/);
    assert.match(block, /stored: 0/);
    assert.match(block, /}, 400\);/);
  });
});

/* ═══════════════════ 2. digest — a privacy guard, not a format check ═══════════════════ */

describe("digest is a privacy guard, not a format check", () => {
  it("a 100,000-char value is refused; the refusal carries the length and NEVER the value", () => {
    const canary = "leak-canary-" + "a".repeat(99_988); // total length 100,000
    assert.equal(canary.length, 100_000);
    const out = normalizeSessionDigest(canary);
    assert.equal(out.ok, false);
    assert.equal(out.length, 100_000);
    /* THE ASSERTION THAT MATTERS MOST: nothing in the result carries the
     * transcript. A future author who adds `value: raw` to this result — or
     * to the JSON the handler returns from it — must go red here. */
    assert.deepEqual(Object.keys(out).sort(), ["length", "ok"]);
    const serialised = JSON.stringify(out);
    assert.doesNotMatch(serialised, /leak-canary/, "the digest value leaked into the refusal");
  });

  it("64 lowercase hex is accepted, case-folded", () => {
    const mixed = "AB".repeat(32);
    const out = normalizeSessionDigest(mixed);
    assert.equal(out.ok, true);
    assert.equal(out.value, mixed.toLowerCase());
    assert.match(out.value, /^[0-9a-f]{64}$/);
  });

  it("64 characters of ordinary text is refused too — this is not merely a length check", () => {
    /* digestForRepo() returns session TEXT, and 100KB of transcript happens
     * to often carry plausible-looking prose at exactly some length. The
     * guard must refuse non-hex content at the RIGHT length, not just the
     * wrong one, or a 64-character slice of a transcript would sail through
     * as though it were a hash. Built to exactly 64 chars by construction,
     * not by counting a hand-typed sentence. */
    const prose = "the session ran and reached a conclusion worth recording here!";
    const notHex = (prose + "x".repeat(64)).slice(0, 64);
    assert.equal(notHex.length, 64);
    assert.doesNotMatch(notHex, /^[0-9a-f]{64}$/, "HARNESS: fixture accidentally looks like hex");
    const out = normalizeSessionDigest(notHex);
    assert.equal(out.ok, false);
    assert.equal(out.length, 64);
  });

  it("purely hex content at the WRONG length is refused too — the guard is not length-blind", () => {
    /* Distinct from the two tests above: this content is 100% [0-9a-f], so a
     * regex that dropped the {64} bound (checking hex content but not length)
     * would wave every one of these through. A transcript can easily contain
     * a long run of hex-looking characters; length is what tells 64 real hex
     * digits apart from ten thousand of them. */
    for (const n of [1, 63, 65, 128, 100_000]) {
      const allHex = "a".repeat(n);
      const out = normalizeSessionDigest(allHex);
      assert.equal(out.ok, false, `${n} hex chars must be refused — only exactly 64 is a sha256`);
    }
  });

  it("absent digest is fine — there is nothing to refuse", () => {
    for (const v of [undefined, null, "", "   "]) {
      const out = normalizeSessionDigest(v);
      assert.equal(out.ok, true, JSON.stringify(v));
      assert.equal(out.value, null);
    }
  });

  it("report/index.ts's digest_not_sha256 refusal names the length and never the raw payload value", () => {
    const at = LEARNINGS_BLOCK.indexOf("if (!digest.ok) {");
    assert.ok(at > 0, "the digest refusal branch was not found");
    const close = LEARNINGS_BLOCK.indexOf("}\n", at);
    const block = LEARNINGS_BLOCK.slice(at, close + 1);
    assert.match(block, /reason: "digest_not_sha256"/);
    assert.match(block, /received_length: digest\.length/);
    assert.match(block, /}, 400\);/);
    /* THE ASSERTION THAT MATTERS MOST, one hop further out than the unit
     * test above: the handler's own refusal object must never carry
     * `body.digest` or `digest.value` — either would put the transcript back
     * in a response body the moment someone "helpfully" echoes the input. */
    assert.doesNotMatch(block, /body\.digest/, "the refusal must never echo the raw payload value");
    assert.doesNotMatch(block, /digest\.value/, "the refusal must never echo the normalised value either");
  });
});

/* ═══════════════════ statement length is code points, not UTF-16 units ═══════════════════ */

describe("statement length is counted in code points, matching Postgres char_length", () => {
  it("ten astral emoji are .length === 20 in JS and 10 code points — statementCharLength agrees with Postgres", () => {
    const tenEmoji = "\u{1F600}".repeat(10); // 😀 × 10
    assert.equal(tenEmoji.length, 20, "HARNESS: JS UTF-16 length changed under us");
    assert.equal(statementCharLength(tenEmoji), 10, "a code-point count must read 10, not 20");
  });

  it("19 plain characters are short, 20 are the floor, 600 are the ceiling, 601 are long", () => {
    const at = (n) => "x".repeat(n);
    assert.equal(statementCharLength(at(19)), 19);
    assert.equal(statementCharLength(at(20)), MIN_STATEMENT_CHARS);
    assert.equal(statementCharLength(at(600)), MAX_STATEMENT_CHARS);
    assert.equal(statementCharLength(at(601)), 601);

    const outcome = (n) => validateSessionLearnings(
      [{ kind: "learning", statement: at(n) }],
      { workspace_id: "ws-1", mission_id: "m-1" },
    );
    assert.equal(outcome(19).rows.length, 0, "19 must be rejected as too short");
    assert.equal(outcome(19).rejected[0].why, "statement too short");
    assert.equal(outcome(20).rows.length, 1, "20 must be accepted");
    assert.equal(outcome(600).rows.length, 1, "600 must be accepted");
    assert.equal(outcome(601).rows.length, 0, "601 must be rejected as too long");
    assert.equal(outcome(601).rejected[0].why, "statement too long");
  });

  it("a statement of twenty emoji is at the floor by code points, not double the ceiling by .length", () => {
    /* 20 emoji is 40 UTF-16 units — comfortably over MAX_STATEMENT_CHARS (600)
     * only if you never counted code points wrong; the real trap is the
     * OPPOSITE direction this repo's own comment names: a naive .length would
     * make a genuinely-at-floor statement read as though it were twice as
     * long, and a genuinely-too-short one could read as though it passed. */
    const twentyEmoji = "\u{1F600}".repeat(20);
    assert.equal(twentyEmoji.length, 40);
    assert.equal(statementCharLength(twentyEmoji), 20);
    const { rows, rejected } = validateSessionLearnings(
      [{ kind: "learning", statement: twentyEmoji }],
      { workspace_id: "ws-1", mission_id: "m-1" },
    );
    assert.equal(rows.length, 1, "20 code points must be accepted even though .length reads 40");
    assert.equal(rejected.length, 0);
  });
});

/* ═══════════════════ the closed kind vocabulary, and the cap ═══════════════════ */

describe("the closed kind vocabulary is exactly three, and an unknown kind is a per-item rejection", () => {
  it("the vocabulary is exactly failure | learning | assumption", () => {
    assert.deepEqual([...SESSION_LEARNING_KINDS], ["failure", "learning", "assumption"]);
  });

  it("an unknown kind rejects only that item — not the whole batch", () => {
    const { rows, rejected } = validateSessionLearnings(
      [
        { kind: "learning", statement: "the first statement is valid and long enough to pass" },
        { kind: "nonsense", statement: "the second statement is valid and long enough to pass" },
        { kind: "assumption", statement: "the third statement is valid and long enough to pass" },
      ],
      { workspace_id: "ws-1", mission_id: "m-1" },
    );
    assert.equal(rows.length, 2, "the two valid kinds must land even though the batch has a bad one");
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].kind, "nonsense");
    assert.equal(rejected[0].why, "kind not allowed from a session");
  });

  it("the database CHECK backs the same three, case-sensitive, exact", () => {
    /* The module lowercases before comparing (session-learnings.ts's own
     * comment: "Lowercased here, not in the database"). The CHECK is the
     * layer that actually refuses a differently-cased word rather than
     * silently interpreting it — a database that guesses what "Failure"
     * meant is a database that guesses. */
    const migration = read(
      "migrations/20260830103000_a_learning_the_founder_paid_for_has_somewhere_to_land.sql",
    );
    assert.match(migration, /check \(kind in \('failure', 'learning', 'assumption'\)\)/);
    assert.match(migration, /check \(standing = 'asserted'\)/);
    assert.match(migration, /check \(char_length\(statement\) between 20 and 600\)/);
  });
});

describe("the per-session cap is 3, and the fourth item is rejected, not silently dropped", () => {
  it("MAX_LEARNINGS_PER_SESSION is 3", () => {
    assert.equal(MAX_LEARNINGS_PER_SESSION, 3);
  });

  it("a fourth distinct valid learning is rejected as over the cap", () => {
    const { rows, rejected } = validateSessionLearnings(
      [
        validLearning({ statement: "statement number one is unique and long enough to pass the floor" }),
        validLearning({ statement: "statement number two is unique and long enough to pass the floor" }),
        validLearning({ statement: "statement number three is unique and long enough to pass floor" }),
        validLearning({ statement: "statement number four is unique and long enough to pass the floor" }),
      ],
      { workspace_id: "ws-1", mission_id: "m-1" },
    );
    assert.equal(rows.length, 3);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].why, "over the per-session cap");
  });
});

/* ═══════════════════ 3. a duplicate retry is success, never a 409 ═══════════════════ */

describe("a duplicate retry is a success, never a 409", () => {
  it("23505 and the retry index's own message are duplicates", () => {
    assert.equal(isSessionLearningDuplicate({ code: "23505" }), true);
    assert.equal(
      isSessionLearningDuplicate({ message: 'duplicate key value violates unique constraint "session_learnings_retry_uidx"' }),
      true,
    );
  });

  it("23503 (foreign-key violation) and PGRST205 (missing relation) are NOT duplicates", () => {
    /* Swallowing either as a duplicate would silently drop a real write
     * failure — flushPendingCloud would believe the retry landed when it
     * never did, and the founder would never see it failed. */
    assert.equal(isSessionLearningDuplicate({ code: "23503" }), false);
    assert.equal(isSessionLearningDuplicate({ code: "PGRST205" }), false);
    assert.equal(isSessionLearningDuplicate(null), false);
    assert.equal(isSessionLearningDuplicate(undefined), false);
    assert.equal(isSessionLearningDuplicate({}), false);
  });

  it("report/index.ts reads the conflict as duplicates: n rather than fighting it with a 409", () => {
    /* The learnings branch DOES use 409 elsewhere — for a claim_token that no
     * longer holds the lease, an unrelated refusal. The pin here is narrower
     * and load-bearing: the line that recognises a duplicate insert must
     * increment a counter and move on, never return any status at all. */
    const at = LEARNINGS_BLOCK.indexOf("isSessionLearningDuplicate(insErr)");
    assert.ok(at > 0);
    const line = LEARNINGS_BLOCK.slice(at, at + 80);
    assert.match(line, /duplicates \+= 1/);
    assert.doesNotMatch(line, /return json|\breturn\b.*\d{3}/, "a duplicate must never itself return a refusal");
  });
});

/* ═══════════════════ the missing-relation path is 200, not a nightly 500 ═══════════════════ */

describe("a table not yet deployed is a 200 saying so, not a 500 every night", () => {
  it("42P01, PGRST205, schema-cache and 'could not find the table' are all a missing relation", () => {
    assert.equal(isMissingSessionLearningsRelation({ code: "42P01" }), true);
    assert.equal(isMissingSessionLearningsRelation({ code: "PGRST205" }), true);
    assert.equal(isMissingSessionLearningsRelation({ message: "schema cache is stale" }), true);
    assert.equal(isMissingSessionLearningsRelation({ message: "Could not find the table 'session_learnings'" }), true);
    assert.equal(
      isMissingSessionLearningsRelation({ message: "relation session_learnings does not exist" }),
      true,
    );
  });

  it("a duplicate is not a missing relation, and vice versa — they must not be swallowed as one another", () => {
    assert.equal(isMissingSessionLearningsRelation({ code: "23505" }), false);
    assert.equal(isMissingSessionLearningsRelation(null), false);
  });

  it("report/index.ts answers 200 {stored: 0, reason: '...not deployed...'} — never a 500 — when the table is missing", () => {
    const at = LEARNINGS_BLOCK.indexOf("isMissingSessionLearningsRelation(insErr)) {");
    assert.ok(at > 0);
    const openReturn = LEARNINGS_BLOCK.indexOf("return json({", at);
    /* The FIRST bare `});` after this point closes the ok:true object below —
     * the sibling 500 branch a few lines later ends `}, 500);`, a different
     * string, so it cannot be mistaken for this one. */
    const closeReturn = LEARNINGS_BLOCK.indexOf("});", openReturn);
    assert.ok(openReturn > at && closeReturn > openReturn);
    const block = LEARNINGS_BLOCK.slice(openReturn, closeReturn + 3);
    assert.match(block, /ok: true/, "the missing table must not read as an error");
    assert.match(block, /reason: "session_learnings is not deployed on this project/);
    /* No status code argument at all means json()'s default — 200. A 500 (or
     * any explicit status) here would turn "the migration has not shipped
     * yet" into a nightly alarm the founder reads as "the cloud is broken". */
    assert.match(block, /}\);$/, "the ok:true object must close with a bare }); — no status argument");
    assert.doesNotMatch(block, /,\s*(4|5)\d\d\);/, "the missing-relation branch must not pass an error status");
  });
});

/* ═══════════════════ tool: the one field taken from the caller ═══════════════════ */

describe("tool is the one provenance field taken from the caller, bounded and never blank", () => {
  it("blank is refused to NULL — a blank is a fake value wearing a real one's clothes", () => {
    assert.equal(normalizeTool(""), null);
    assert.equal(normalizeTool("   "), null);
    assert.equal(normalizeTool(undefined), null);
  });

  it("is sliced at the column's 60", () => {
    const long = "cli://" + "x".repeat(100);
    assert.equal(normalizeTool(long).length, 60);
  });
});

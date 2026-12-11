/**
 * `String.prototype.length` counts UTF-16 code units. Postgres `char_length`
 * counts characters. They agree only inside the Basic Multilingual Plane —
 * every emoji, every musical symbol, most of CJK Extension B costs two code
 * units in JavaScript and one character in Postgres. Nine call sites compared
 * `.length` to a `char_length(...)` CHECK; `f748faf` moved all nine onto
 * `_shared/char-length.ts`.
 *
 * The upper bounds failed SAFE (over-refusing) and still lied to the
 * customer. `scheduled-instructions.ts`'s lower bound FAILED OPEN: five
 * astral characters cleared `goal.length < 8` and were then refused by
 * Postgres with a raw 23514 the founder read as "the cloud is broken".
 *
 * THIS FILE DELIBERATELY DOES NOT REUSE char-length.ts's OWN ALGORITHM AS ITS
 * ORACLE. `charLength` counts with `Array.from` (code-point iteration over a
 * JS string). This file counts with UTF-8 LEAD BYTES — every byte where
 * `(b & 0xC0) !== 0x80` — which is what `pg_mbstrlen` does for `char_length`
 * on a UTF8 database. Two algorithms, two representations (UTF-16 string vs.
 * UTF-8 byte stream); they cannot agree by coincidence, only because they are
 * both counting the same thing: characters.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const charLengthMod = await import(pathToFileURL(join(ROOT, "functions/_shared/char-length.ts")).href);
const { charLength, overCharLimit, underCharLimit } = charLengthMod;

const scheduled = await import(pathToFileURL(join(ROOT, "functions/_shared/scheduled-instructions.ts")).href);
const { composeScheduleRow } = scheduled;

const skillsEdge = await import(pathToFileURL(join(ROOT, "functions/_shared/skills-edge.ts")).href);
const { composeSkill, MAX_SKILL_BODY_CHARS } = skillsEdge;

const sessionLearnings = await import(pathToFileURL(join(ROOT, "functions/_shared/session-learnings.ts")).href);
const { statementCharLength } = sessionLearnings;

const SESSION_LEARNINGS_SRC = read("functions/_shared/session-learnings.ts");
const SCHEDULE_MIGRATION = read(
  "migrations/20260829170000_a_standing_instruction_is_a_row_not_a_founder_at_the_keyboard.sql",
);
const SKILLS_MIGRATION = read("migrations/20260827100000_skills.sql");

/**
 * THE INDEPENDENT INSTRUMENT. Not `char-length.ts`'s `Array.from`. Encodes to
 * UTF-8 (as `TextEncoder` does, by spec, always) and counts lead bytes — a
 * byte is a lead byte when its top two bits are not `10` — which is exactly
 * what `pg_mbstrlen` does to compute `char_length` on a UTF8-encoded value.
 */
function leadByteCharLength(s) {
  const bytes = new TextEncoder().encode(s);
  let n = 0;
  for (const b of bytes) {
    if ((b & 0xc0) !== 0x80) n += 1;
  }
  return n;
}

describe("two independent instruments over two representations agree", () => {
  const battery = [
    ["empty string", ""],
    ["ascii", "hello, founder"],
    ["hebrew (BMP, 2 bytes/char)", "שלום עולם"],
    ["cjk (BMP, 3 bytes/char)", "你好世界"],
    ["astral emoji (surrogate pair, 4 bytes/char)", "😀🚀🎉"],
    ["mixed ascii + astral", "hi 😀 there 🚀"],
    // `.slice()` on an unlucky boundary produces a lone surrogate — half a
    // pair. Both instruments must still agree on the malformed case, not only
    // the well-formed one.
    ["lone high surrogate", "\ud83d"],
    ["lone low surrogate", "\udc00"],
    ["lone high surrogate via slice", "😀".slice(0, 1)],
    ["lone low surrogate via slice", "😀".slice(1, 2)],
    ["lone surrogate inside a longer string", "abc\ud83dxyz"],
  ];

  for (const [label, s] of battery) {
    it(`${label}: charLength === leadByteCharLength`, () => {
      assert.equal(charLength(s), leadByteCharLength(s), `disagreement on ${JSON.stringify(s)}`);
    });

    it(`${label}: s.length >= charLength(s) — the inequality the short-circuit rests on`, () => {
      assert.ok(s.length >= charLength(s),
        `HARNESS: .length (${s.length}) < charLength (${charLength(s)}) for ${JSON.stringify(s)} — the short-circuit in overCharLimit/underCharLimit is unsound`);
    });
  }
});

describe("scheduled-instructions.ts — the lower bound that FAILED OPEN", () => {
  it("the migration's goal bound is char_length between 8 and 500", () => {
    assert.match(SCHEDULE_MIGRATION, /goal text not null check \(char_length\(goal\) between 8 and 500\)/);
  });

  it("the killer input: five astral characters clear the old `.length < 8` guard", () => {
    const goal = "😀".repeat(5);
    // THE FIXTURE IS THE KILLER INPUT, asserted before asserting the outcome:
    // if this were false the case below would not exercise the bug at all.
    assert.equal(goal.length, 10, "HARNESS: expected .length to read 10 (5 astral chars x 2 code units)");
    assert.ok(goal.length >= 8, "HARNESS: the old buggy check (`goal.length < 8`) would have ACCEPTED this input");
    assert.equal(charLength(goal), 5, "HARNESS: expected the true character count to be 5");
    assert.ok(charLength(goal) < 8, "HARNESS: 5 characters is under the database's floor of 8");

    const r = composeScheduleRow({ goal, hour: 9, minute: 0, timezone: "UTC" });
    assert.equal(r.ok, false, "a goal Postgres would refuse with 23514 must be refused here first");
    assert.equal(r.reason, "goal_too_short");
  });

  it("ASCII is untouched at the goal floor — 8 in, 7 out", () => {
    const ok = composeScheduleRow({ goal: "a".repeat(8), hour: 9, minute: 0, timezone: "UTC" });
    assert.equal(ok.ok, true);
    const short = composeScheduleRow({ goal: "a".repeat(7), hour: 9, minute: 0, timezone: "UTC" });
    assert.equal(short.ok, false);
    assert.equal(short.reason, "goal_too_short");
  });

  it("underCharLimit/overCharLimit are the predicates actually wired in (not a re-derived .length check)", () => {
    const src = read("functions/_shared/scheduled-instructions.ts");
    assert.match(src, /underCharLimit\(goal, 8\)/);
    assert.match(src, /overCharLimit\(goal, 500\)/);
    assert.doesNotMatch(src, /goal\.length\s*[<>]/, "a hand-written .length comparison on goal has crept back in");
  });
});

describe("skills-edge.ts — the upper bound that failed safe and still lied", () => {
  function validFields(overrides = {}) {
    return {
      slug: "helpful-skill",
      title: "A short title",
      trigger: "When the founder asks for X.",
      body: "Do the thing, step by step.",
      ...overrides,
    };
  }

  it("MAX_SKILL_BODY_CHARS is the migration's char_length(body) between 1 and 8000", () => {
    assert.match(SKILLS_MIGRATION, /check \(char_length\(body\) between 1 and 8000\)/);
    assert.equal(MAX_SKILL_BODY_CHARS, 8000);
  });

  it("4001 astral characters are ACCEPTED — the database would have taken them", () => {
    const body = "😀".repeat(4001);
    assert.equal(body.length, 8002, "HARNESS: expected .length to read 8002 (4001 astral chars x 2)");
    assert.equal(charLength(body), 4001);
    const r = composeSkill(validFields({ body }));
    assert.equal(r.ok, true, `a body the database would accept (4001 characters) must not be refused; got: ${r.ok ? "" : r.error}`);
  });

  it("8001 astral characters are refused, and the number in the message is 8001, not 16002", () => {
    const body = "😀".repeat(8001);
    assert.equal(body.length, 16002, "HARNESS: expected .length to read 16002 (8001 astral chars x 2)");
    assert.equal(charLength(body), 8001);
    const r = composeSkill(validFields({ body }));
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    assert.equal(r.reason, "body_too_long");
    assert.match(r.error, /\b8001\b/, `expected the message to name 8001 characters; got: ${r.error}`);
    assert.doesNotMatch(r.error, /\b16002\b/, `the message must not print body.length (16002) as a character count; got: ${r.error}`);
  });

  it("ASCII is untouched at the body ceiling — 8000 in, 8001 out", () => {
    const ok = composeSkill(validFields({ body: "x".repeat(MAX_SKILL_BODY_CHARS) }));
    assert.equal(ok.ok, true);
    const over = composeSkill(validFields({ body: "x".repeat(MAX_SKILL_BODY_CHARS + 1) }));
    assert.equal(over.ok, false);
    assert.equal(over.reason, "body_too_long");
    assert.match(over.error, new RegExp(String(MAX_SKILL_BODY_CHARS + 1)));
  });
});

describe("session-learnings.ts — the one lower bound that was already correct, now delegating", () => {
  it("statementCharLength no longer keeps its own Array.from(s).length", () => {
    assert.doesNotMatch(SESSION_LEARNINGS_SRC, /Array\.from\(s\)\.length/,
      "session-learnings.ts must delegate to char-length.ts rather than keep a second implementation");
    assert.match(SESSION_LEARNINGS_SRC, /import\s*\{\s*charLength\s*\}\s*from\s*"\.\/char-length\.ts"/);
  });

  it("still counts characters correctly — five astral characters is 5, not 10", () => {
    assert.equal(statementCharLength("😀".repeat(5)), 5);
  });
});

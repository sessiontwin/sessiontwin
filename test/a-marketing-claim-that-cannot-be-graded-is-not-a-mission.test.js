/**
 * A marketing claim that cannot be graded is not a mission.
 *
 * WHAT THIS GRADES. One declared artifact — `docs/marketing/LAUNCH-NOTE.md` — against
 * two layers:
 *
 *   1. the generic writer-standard, decided in `src/lib/writer-standard.js` (W2 numbers
 *      cited, W3 paths exist at HEAD, W4 no uncited verdict word, W5 line 1 is a banner,
 *      W6 returned as the STRING "NOT_MEASURED" because it is not decidable by reading
 *      the prose that claims it);
 *   2. the marketing-specific part that a generic standard cannot make — the three
 *      claims `docs/marketing/BRIEF-MARKETING.md` names, a byte ceiling, and a closed
 *      list of sentences this company's marketing copy may not contain.
 *
 * WHY LAYER 2 EXISTS. The generic standard grades a document as a document. It has no
 * opinion about what a *launch note from this company* must say, and the two things this
 * company's own law demands of one — `THE-COMPANY.md` §38 (unknown means UNKNOWN) and
 * PLAN-EMPLOYEES.md §4a (an UNVERIFIED role may not be described as one whose work is
 * checked) — are exactly the sentences a persuasive draft drops first.
 *
 * THE DISTINGUISHING OBSERVABLE. Not "does the grader run". The observable is that a
 * document missing each required claim is refused BY THE CHECK WRITTEN FOR THAT CLAIM,
 * and that a document carrying them all passes. Both directions. Every predicate below
 * is a plain function over text, and every one is exercised against a document that
 * breaks it — including a non-compliant launch note checked in at
 * `test/fixtures/marketing-non-compliant.md`, so that a future change which quietly
 * turns a check into a rubber stamp turns a named test red instead.
 *
 * WHAT A PASS HERE PROVES: a document satisfied a predicate it could not edit — the
 * contract's `no_changes_under` invariant locks this file and the module it calls.
 *
 * WHAT A PASS HERE DOES NOT PROVE, and what no test in this repository can: that the
 * copy is good, that it reads well, that it persuades anyone, that it converts, or that
 * a human read it. PLAN-EMPLOYEES.md §4a already ruled the writing role (a)-branch —
 * UNVERIFIED, `binding: "none — no verifier grades this role"` — and this suite does not
 * move it to (b). BANNED_CLAIMS below catches the stock phrases and nothing else: a
 * paraphrase walks past it, and that residue is NOT_MEASURED, not clean.
 *
 * THIS SUITE IS RED AT HEAD, BY DESIGN, AND THAT IS CORRECT. `docs/marketing/LAUNCH-NOTE.md`
 * — the declared OUTPUT of a marketing mission — does not exist until a mission writes it.
 * Fixed 2026-09-04: an earlier commit (`35c9281`) checked a compliant sample launch note
 * into that exact output path to prove the grader's positive direction, which made the
 * department's own done-when true before any mission ran — permanently un-dispatchable,
 * the department-level version of this repository's own defect class (a mechanism built
 * and never connected). The fix moved that sample to
 * `test/fixtures/marketing-compliant-sample.md` (a fixture, alongside
 * `marketing-non-compliant.md`) and left `docs/marketing/LAUNCH-NOTE.md` genuinely absent.
 * The assertions below split on exactly one question — does this assertion grade the
 * REAL ARTIFACT (must a mission make it true) or does it grade a CHECK FUNCTION's
 * correctness (true regardless of whether a mission has run)?
 *   - "the generic writer-standard, over the declared artifact", "the three claims this
 *     department requires", and "the declared ceiling and refusal list" read
 *     `docs/marketing/LAUNCH-NOTE.md` itself via `readArtifact()`. They are RED at HEAD
 *     on purpose — nobody has been dispatched — and turn GREEN only once a mission writes
 *     a compliant note there. Do not point these at a fixture; that would be the exact
 *     mistake this fix repairs, one file over.
 *   - "each marketing check refuses the thing it names" proves the CHECK FUNCTIONS
 *     (`checkClaimA/B/C`) correctly refuse a broken document. That claim does not depend
 *     on whether a mission has run, so its "good" baseline is the fixture
 *     `marketing-compliant-sample.md`, not the real artifact — otherwise these tests would
 *     be un-runnable (not merely red) before dispatch, which is a different failure than
 *     the one this suite exists to report.
 * A future reader who sees this suite red and "fixes" it by pointing more assertions at
 * the fixture, or by writing a fresh compliant sample back into
 * `docs/marketing/LAUNCH-NOTE.md` outside of a real mission, has reintroduced the exact
 * defect this commit repairs. Red here, with no mission having run, is the suite doing
 * its job.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { checkAll } from "../src/lib/writer-standard.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The one path a marketing mission is dispatched to write. Declared in the brief. */
const ARTIFACT = `${ROOT}docs/marketing/LAUNCH-NOTE.md`;

/** The launch note that breaks the brief on purpose, so the checks stay checks. */
const REFUSED_FIXTURE = `${ROOT}test/fixtures/marketing-non-compliant.md`;

/**
 * A launch note that clears every rule and every claim — used ONLY as the mutation
 * baseline for "each marketing check refuses the thing it names" below. It is not the
 * artifact: proving `checkClaimA` refuses a broken document does not require that a
 * mission has already produced `docs/marketing/LAUNCH-NOTE.md`, and pointing this at the
 * real artifact path would make these tests un-runnable rather than red before dispatch.
 */
const COMPLIANT_FIXTURE = `${ROOT}test/fixtures/marketing-compliant-sample.md`;

/**
 * Ceiling on the whole file, UTF-8 bytes. The gate that owns this number is
 * PLAN-EMPLOYEES.md §1, which assigns `<role>-standard` ≤4,000 B inside the designed
 * 12,000 B per-mission pack budget; a launch note riding alongside the pack is held to
 * the same figure. Not a preference — change the plan's budget and change this.
 */
const MAX_ARTIFACT_BYTES = 4000;

/** §38's honest-absence vocabulary. CLAIM B must speak in one of these words. */
const ABSENCE_VOCABULARY = Object.freeze([
  "NOT_MEASURED", "UNVERIFIED", "UNKNOWN", "NOT STAFFED", "SIMULATED", "FAILED",
]);

/**
 * Sentences this company's marketing copy may not contain, because no check in this
 * repository grades any of them. Closed list, matched case-insensitively as substrings.
 * It catches the stock phrasings; it does not catch paraphrase, and does not claim to.
 */
const BANNED_CLAIMS = Object.freeze([
  "high-converting", "proven to convert", "converts better", "conversion-tested",
  "best-in-class", "industry-leading", "world-class",
  "reviewed by a human", "approved by the founder", "a human read this",
]);

/** Fenced blocks are where a document prints command output. */
function fencedBlocks(text) {
  const out = [];
  const re = /```[^\n]*\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

/** The body of a `## <heading>` section: everything up to the next `## ` or the end. */
function sectionBody(text, heading) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/**
 * CLAIM A — the marketed capability names the command that runs it, and the document
 * prints that command. This is the half of W6 a reader can check; the other half —
 * whether the command does what the prose says — remains NOT_MEASURED.
 */
export function checkClaimA(text) {
  const body = sectionBody(text, "CLAIM A — WHAT RUNS");
  if (body === null) {
    return { ok: false, detail: "no `## CLAIM A — WHAT RUNS` section. A marketed capability with no named command is the failure this company exists to prevent." };
  }
  const m = body.match(/^RUNS: `([^`\n]+)`\s*$/m);
  if (!m) {
    return { ok: false, detail: "CLAIM A carries no ``RUNS: `<command>` `` line, so the capability names no command." };
  }
  const command = m[1].trim();
  const printed = fencedBlocks(text).join("\n");
  return {
    ok: printed.includes(command),
    command,
    detail: printed.includes(command)
      ? `CLAIM A names \`${command}\` and the document prints it`
      : `CLAIM A names \`${command}\` but no fenced block in the document contains that command. A command nobody sees run is a description, not evidence.`,
  };
}

/** CLAIM B — the document that markets the capability also states what does not run. */
export function checkClaimB(text) {
  const body = sectionBody(text, "CLAIM B — WHAT DOES NOT RUN");
  if (body === null) {
    return { ok: false, detail: "no `## CLAIM B — WHAT DOES NOT RUN` section. A launch note with no limits section fabricated capability by omission." };
  }
  const spoken = ABSENCE_VOCABULARY.filter((w) => body.includes(w));
  return {
    ok: spoken.length > 0,
    spoken,
    detail: spoken.length
      ? `CLAIM B speaks in the §38 vocabulary: ${spoken.join(", ")}`
      : `CLAIM B names no limit in the §38 honest-absence vocabulary (${ABSENCE_VOCABULARY.join(", ")}). Unknown means UNKNOWN, in the word.`,
  };
}

/** CLAIM C — the §4a disclosure, in the artifact itself, not in a footnote elsewhere. */
export function checkClaimC(text) {
  const body = sectionBody(text, "CLAIM C — UNVERIFIED");
  if (body === null) {
    return { ok: false, detail: "no `## CLAIM C — UNVERIFIED` section. §4a's copy is not optional on an (a)-branch role's own output." };
  }
  const hasWord = body.includes("UNVERIFIED");
  const hasPhrase = /no independent check grades/i.test(body);
  return {
    ok: hasWord && hasPhrase,
    detail: hasWord && hasPhrase
      ? "CLAIM C carries the §4a disclosure"
      : `CLAIM C must carry the word UNVERIFIED (${hasWord ? "present" : "ABSENT"}) and the phrase "no independent check grades" (${hasPhrase ? "present" : "ABSENT"}).`,
  };
}

/** The declared ceiling. */
export function checkLength(text) {
  const bytes = Buffer.byteLength(text, "utf8");
  return {
    ok: bytes <= MAX_ARTIFACT_BYTES,
    bytes,
    detail: bytes <= MAX_ARTIFACT_BYTES
      ? `${bytes} B, under the ${MAX_ARTIFACT_BYTES} B ceiling`
      : `${bytes} B exceeds the declared ceiling of ${MAX_ARTIFACT_BYTES} B (PLAN-EMPLOYEES.md §1's <role>-standard budget).`,
  };
}

/** The closed refusal list. */
export function checkBannedClaims(text) {
  const lower = text.toLowerCase();
  const found = BANNED_CLAIMS.filter((p) => lower.includes(p));
  return {
    ok: found.length === 0,
    found,
    detail: found.length
      ? `refused claim(s) present: ${found.join(", ")}. No check in this repository grades any of them, so no sentence may assert them.`
      : "no refused claim present (stock phrasings only — paraphrase is NOT_MEASURED)",
  };
}

function readArtifact() {
  assert.ok(existsSync(ARTIFACT),
    `the declared artifact does not exist at docs/marketing/LAUNCH-NOTE.md. ` +
    `Before the mission this is exactly the state the grader must be in — FALSE, not skipped.`);
  return readFileSync(ARTIFACT, "utf8");
}

describe("a marketing claim that cannot be graded is not a mission", () => {
  describe("the generic writer-standard, over the declared artifact", () => {
    it("the declared artifact exists, and its absence is a FALSE predicate not a skip", () => {
      const absent = checkAll(`${ROOT}docs/marketing/THIS-WAS-NEVER-WRITTEN.md`, ROOT);
      assert.equal(absent.ok, false);
      assert.equal(absent.missingArtifact, true);
      readArtifact();
    });

    it("the declared artifact clears W2, W3, W4 and W5", () => {
      const r = checkAll(ARTIFACT, ROOT);
      assert.equal(r.ok, true,
        "the artifact must clear every decidable rule:\n" +
        ["W2", "W3", "W4", "W5", "AD"].map((k) => `  ${k}: ${r[k].detail}`).join("\n"));
    });

    it("W6 is reported as NOT_MEASURED and never as a pass", () => {
      const r = checkAll(ARTIFACT, ROOT);
      assert.equal(r.W6, "NOT_MEASURED");
      assert.notEqual(r.W6, true);
    });
  });

  describe("the three claims this department requires", () => {
    it("CLAIM A names a command and the document prints that command", () => {
      const r = checkClaimA(readArtifact());
      assert.equal(r.ok, true, r.detail);
    });

    it("CLAIM B states what does not run, in the honest-absence vocabulary", () => {
      const r = checkClaimB(readArtifact());
      assert.equal(r.ok, true, r.detail);
    });

    it("CLAIM C carries the UNVERIFIED disclosure", () => {
      const r = checkClaimC(readArtifact());
      assert.equal(r.ok, true, r.detail);
    });
  });

  describe("the declared ceiling and the refusal list", () => {
    it("the artifact is under the declared byte ceiling", () => {
      const r = checkLength(readArtifact());
      assert.equal(r.ok, true, r.detail);
    });

    it("the artifact asserts nothing this repository cannot grade", () => {
      const r = checkBannedClaims(readArtifact());
      assert.equal(r.ok, true, r.detail);
    });
  });

  describe("each marketing check refuses the thing it names", () => {
    /*
     * Baseline is the FIXTURE, not the real artifact — this block proves the check
     * functions refuse a broken document, a claim independent of whether a mission has
     * been dispatched. See the docblock's "THIS SUITE IS RED AT HEAD" note before
     * changing this back to `readArtifact()`.
     */
    const good = () => readFileSync(COMPLIANT_FIXTURE, "utf8");

    it("CLAIM A is refused when the section is missing", () => {
      const r = checkClaimA(good().replace("## CLAIM A — WHAT RUNS", "## Something else"));
      assert.equal(r.ok, false);
      assert.match(r.detail, /no `## CLAIM A/);
    });

    it("CLAIM A is refused when the named command is never printed", () => {
      const r = checkClaimA(good().replace(/^RUNS: `[^`\n]+`$/m, "RUNS: `node --test test/no-such-suite.test.js`"));
      assert.equal(r.ok, false);
      assert.match(r.detail, /no fenced block/);
    });

    it("CLAIM B is refused when it names no limit", () => {
      const body = sectionBody(good(), "CLAIM B — WHAT DOES NOT RUN");
      const r = checkClaimB(good().replace(body, "\nEverything works and nothing is left to say.\n"));
      assert.equal(r.ok, false, r.detail);
      assert.match(r.detail, /honest-absence vocabulary/);
    });

    it("CLAIM C is refused when the §4a phrase is dropped", () => {
      const r = checkClaimC(good().replace(/no independent check grades/i, "our reviewers grade"));
      assert.equal(r.ok, false);
      assert.match(r.detail, /no independent check grades/);
    });

    it("the ceiling refuses a document one byte over it", () => {
      const r = checkLength("x".repeat(MAX_ARTIFACT_BYTES + 1));
      assert.equal(r.ok, false);
      assert.equal(r.bytes, MAX_ARTIFACT_BYTES + 1);
    });

    it("the refusal list refuses each phrase on it", () => {
      for (const phrase of BANNED_CLAIMS) {
        const r = checkBannedClaims(`2026-09-04 — DRAFT\n\nThis copy is ${phrase}.\n`);
        assert.equal(r.ok, false, `"${phrase}" is on the list and was not refused`);
        assert.ok(r.found.includes(phrase));
      }
      assert.ok(Object.isFrozen(BANNED_CLAIMS) && BANNED_CLAIMS.length >= 5);
    });
  });

  describe("the checked-in refused example stays refused", () => {
    it("the non-compliant launch note fails the generic standard and every marketing check", () => {
      assert.ok(existsSync(REFUSED_FIXTURE), "the refused example is missing — the negative control is gone");
      const bad = readFileSync(REFUSED_FIXTURE, "utf8");
      assert.equal(checkAll(REFUSED_FIXTURE, ROOT).ok, false, "the fixture cleared the writer-standard; it is no longer a control");
      for (const [name, fn] of [["CLAIM A", checkClaimA], ["CLAIM B", checkClaimB], ["CLAIM C", checkClaimC], ["banned claims", checkBannedClaims]]) {
        assert.equal(fn(bad).ok, false, `${name} accepted the deliberately non-compliant note — that check has stopped being a check`);
      }
    });
  });

  describe("the checked-in compliant example stays compliant", () => {
    it("the mutation-baseline fixture itself clears the generic standard and every marketing check", () => {
      assert.ok(existsSync(COMPLIANT_FIXTURE), "the compliant fixture is missing — the mutation baseline above has nothing to mutate");
      const okDoc = readFileSync(COMPLIANT_FIXTURE, "utf8");
      assert.equal(checkAll(COMPLIANT_FIXTURE, ROOT).ok, true, "the fixture stopped clearing the writer-standard; it is no longer a usable baseline");
      for (const [name, fn] of [["CLAIM A", checkClaimA], ["CLAIM B", checkClaimB], ["CLAIM C", checkClaimC]]) {
        assert.equal(fn(okDoc).ok, true, `${name} rejected the fixture meant to satisfy it — the baseline above no longer proves what it claims to`);
      }
      assert.equal(checkLength(okDoc).ok, true, "the fixture drifted past the declared byte ceiling");
      assert.equal(checkBannedClaims(okDoc).ok, true, "the fixture picked up a refused phrase");
    });
  });
});

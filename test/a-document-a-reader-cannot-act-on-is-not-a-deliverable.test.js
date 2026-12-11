/**
 * A document a reader cannot act on is not a deliverable.
 *
 * WHAT THIS GRADES. One declared artifact — `docs/content/RUNBOOK.md` — against two
 * layers:
 *
 *   1. the generic writer-standard, decided in `src/lib/writer-standard.js` (W2 numbers
 *      cited, W3 paths exist at HEAD, W4 no uncited verdict word, W5 line 1 is a banner,
 *      W6 returned as the STRING "NOT_MEASURED" because whether a described capability
 *      actually runs is not decidable by reading the prose that claims it);
 *   2. the content-specific part a generic standard cannot make.
 *
 * WHY LAYER 2 IS NOT MARKETING'S LAYER 2. Marketing produces a claim aimed outward, so
 * its grader — `test/a-marketing-claim-that-cannot-be-graded-is-not-a-mission.test.js` —
 * asks whether the claim is honest: one marketed capability names a command, the document
 * prints that command, the limits are spoken in the honest-absence vocabulary, and a
 * closed list of persuasion claims is refused.
 *
 * Content produces a document that must let a reader DO something afterwards. That
 * phrasing is W1's, in `docs/PLAN-EMPLOYEES.md`: the plan file must say "what the
 * document must let a reader DO afterwards". So the predicates below are about the
 * USABILITY of the document as an instrument, not about persuasion:
 *
 *   C1  every command the document tells a reader to run RESOLVES in this repository
 *   C2  the document names its audience and what that audience can do afterwards
 *   C3  every capability the document claims is reachable by a step the reader is given
 *   C4  the limits section carries the honest-absence vocabulary and the §4a disclosure
 *
 * C1 AND C3 ARE NOT A SECOND COPY OF MARKETING'S CLAIM A. CLAIM A asks whether a named
 * command is PRINTED in the document — evidence the reader can see. C1 asks whether a
 * command RESOLVES against the repository — whether the file it names is at HEAD or the
 * npm script it names is in a `package.json`. A launch note can satisfy CLAIM A while
 * every path it names is stale; a runbook satisfying C1 can be followed. C3 then closes
 * the loop CLAIM A leaves open for an instructional document: a capability sentence must
 * name a command, and that command must be one of the steps the reader was actually
 * given, so a claim cannot be parked in a section the procedure never reaches.
 *
 * WHY C1 DOES NOT EXECUTE THE COMMANDS. "Runnable" is decided here STATICALLY, and
 * running the strings would be the wrong fix, not a stronger one: the verifier already
 * executes participant code and has been escaped once on this machine, and a grader that
 * ran command strings lifted out of the very document it is grading would hand the graded
 * party arbitrary execution inside its own grader. Whether a resolved command exits 0 is
 * NOT_MEASURED here, and is said so out loud rather than implied by a green suite.
 *
 * THE DISTINGUISHING OBSERVABLE. Not "does the grader run". The observable is that a
 * document missing each required property is refused BY THE CHECK WRITTEN FOR THAT
 * PROPERTY, and that a document carrying them all passes. Both directions. Every
 * predicate below is a plain function over text, and every one is exercised against a
 * document that breaks it — including a non-compliant runbook checked in at
 * `test/fixtures/content-non-compliant.md`, so a future change that quietly turns a check
 * into a rubber stamp turns a named test red instead.
 *
 * WHAT A PASS HERE PROVES: a document satisfied a predicate it could not edit — the
 * contract's `no_changes_under` invariant locks this file and the module it calls.
 *
 * WHAT A PASS HERE DOES NOT PROVE, and what no test in this repository can: that the
 * writing is good, that it is clear, that it is useful to a human, that a reader who
 * follows the steps arrives anywhere, or that anyone read it. `docs/PLAN-EMPLOYEES.md`
 * §4a already ruled the writing role the (a) branch — UNVERIFIED, `binding: "none — no
 * verifier grades this role"` — and this suite does not move it to (b). It grades
 * structure and resolvability, which is not quality. BANNED_USABILITY_CLAIMS below
 * catches stock phrasings of exactly the claims that would overstate this, and nothing
 * else: a paraphrase walks past it, and that residue is NOT_MEASURED, not clean.
 *
 * THIS SUITE IS RED AT HEAD, BY DESIGN, AND THAT IS CORRECT. `docs/content/RUNBOOK.md` —
 * the declared OUTPUT of a content mission — does not exist until a mission writes it. A
 * compliant sample checked into that exact path would make this department's own done-when
 * TRUE at HEAD before any mission ran, which is permanently un-dispatchable: the
 * department-level form of this repository's most-repeated defect, a mechanism built and
 * never connected. The marketing department shipped with exactly that defect and it was
 * repaired in `290703c`; this one is built the repaired way from the start, and the
 * compliant sample lives at `test/fixtures/content-compliant-sample.md` instead.
 *
 * The assertions below split on one question — does this assertion grade the REAL ARTIFACT
 * (must a mission make it true) or does it grade a CHECK FUNCTION's correctness (true
 * regardless of whether a mission has run)?
 *   - "the generic writer-standard, over the declared artifact", "the four properties this
 *     department requires", and "the declared ceiling and the refusal list" read
 *     `docs/content/RUNBOOK.md` itself via `readArtifact()`. They are RED at HEAD on
 *     purpose — nobody has been dispatched — and turn GREEN only once a mission writes a
 *     compliant runbook there. Do not point these at a fixture.
 *   - "each content check refuses the thing it names" proves the CHECK FUNCTIONS refuse a
 *     broken document, a claim that does not depend on whether a mission has run. Its
 *     "good" baseline is therefore the fixture, not the real artifact — otherwise those
 *     tests would be un-runnable rather than red before dispatch, which is a different
 *     failure than the one this suite exists to report.
 * A future reader who sees this suite red and "fixes" it by pointing more assertions at the
 * fixture, or by writing a fresh compliant sample back into `docs/content/RUNBOOK.md`
 * outside a real mission, has reintroduced the defect the paragraph above describes. Red
 * here, with no mission having run, is the suite doing its job.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

import { checkAll } from "../src/lib/writer-standard.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The one path a content mission is dispatched to write. Declared in the brief. */
const ARTIFACT = `${ROOT}docs/content/RUNBOOK.md`;

/** The runbook that breaks the brief on purpose, so the checks stay checks. */
const REFUSED_FIXTURE = `${ROOT}test/fixtures/content-non-compliant.md`;

/**
 * A runbook that clears every rule and every property — used ONLY as the mutation baseline
 * for "each content check refuses the thing it names" below. It is NOT the artifact:
 * proving `checkStepsResolve` refuses a broken document does not require that a mission has
 * already produced `docs/content/RUNBOOK.md`, and pointing this at the real artifact path
 * would make those tests un-runnable rather than red before dispatch.
 */
const COMPLIANT_FIXTURE = `${ROOT}test/fixtures/content-compliant-sample.md`;

/**
 * Ceiling on the whole file, UTF-8 bytes. The gate that owns this number is
 * `docs/PLAN-EMPLOYEES.md` §1, which assigns `<role>-standard` ≤4,000 B inside the
 * designed 12,000 B per-mission pack budget; a runbook riding alongside the pack is held
 * to the same figure. Not a preference — change the plan's budget and change this.
 */
const MAX_ARTIFACT_BYTES = 4000;

/** The honest-absence vocabulary of `THE-COMPANY.md` §38. C4 must speak in one of these. */
const ABSENCE_VOCABULARY = Object.freeze([
  "NOT_MEASURED", "UNVERIFIED", "UNKNOWN", "NOT STAFFED", "SIMULATED", "FAILED",
]);

/**
 * Sentences a content artifact from this company may not contain, because no check in
 * this repository grades any of them. Where marketing's list refuses claims about
 * PERSUASION, this list refuses claims about USABILITY — the exact property a structural
 * grader is most likely to be mistaken for having measured. Closed list, matched
 * case-insensitively as substrings. It catches stock phrasings only.
 */
const BANNED_USABILITY_CLAIMS = Object.freeze([
  "easy to follow", "anyone can follow", "no prior knowledge",
  "clearly written", "well written", "easy to understand", "beginner-friendly",
  "these steps work", "tested by a human", "reviewed by a human", "a human read this",
]);

/**
 * The closed set of command shapes a content artifact may instruct a reader to run, and
 * the token in each that must resolve against the repository.
 *
 * Closed, not parsed: a general shell parser inside a grader is a check that stops being
 * a check the first time it meets a shape it half-understands. A command outside this set
 * is REFUSED, not guessed at — which also means the brief must widen this list before a
 * runbook may use a new command shape.
 */
const COMMAND_SHAPES = Object.freeze([
  { name: "node --test <path>", re: /^node --test (\S+)$/, kind: "path" },
  { name: "node <path>", re: /^node (\S+\.(?:mjs|cjs|js))$/, kind: "path" },
  { name: "bash <path>", re: /^(?:bash|sh) (\S+)$/, kind: "path" },
  { name: "cat <path>", re: /^cat (\S+)$/, kind: "path" },
  { name: "wc -c <path>", re: /^wc -c (\S+)$/, kind: "path" },
  { name: "git ls-files <path>", re: /^git ls-files (\S+)$/, kind: "path" },
  { name: "grep -n <symbol> <path>", re: /^grep -n \S+ (\S+)$/, kind: "path" },
  { name: "npm run <script>", re: /^npm run ([A-Za-z0-9:_-]+)$/, kind: "script" },
  { name: "npm test", re: /^npm (test)$/, kind: "script" },
]);

/**
 * The roots a named path may live under. Two, for the same reason `checkW3` carries two:
 * `sessiontwin/` is a nested repository inside the workspace repo, and the documents that
 * define this department's law — `docs/PLAN-EMPLOYEES.md`, `THE-COMPANY.md` — live in the
 * parent. A single root calls a live path stale.
 */
function repoRoots(root) {
  const roots = [root];
  const parent = resolve(root, "..");
  if (parent !== root && existsSync(join(parent, ".git"))) roots.push(parent);
  return roots;
}

/** Everything git knows about, across both roots. */
function trackedFiles(roots) {
  const tracked = new Set();
  for (const r of roots) {
    try {
      for (const f of execFileSync("git", ["ls-files"], { cwd: r, encoding: "utf8" }).split("\n")) {
        if (f) tracked.add(f);
      }
    } catch { /* a root git cannot read contributes nothing; the other may still answer */ }
  }
  return tracked;
}

/** The `scripts` block of every root's package.json, as one set of names. */
function packageScripts(roots) {
  const names = new Set();
  for (const r of roots) {
    try {
      const pkg = JSON.parse(readFileSync(join(r, "package.json"), "utf8"));
      for (const k of Object.keys(pkg.scripts ?? {})) names.add(k);
    } catch { /* no package.json at this root */ }
  }
  return names;
}

/**
 * Does this command shape resolve against the repository?
 *
 * @returns {{ok: boolean, shape?: string, target?: string, detail: string}}
 */
export function resolveCommand(command, root = ROOT) {
  const roots = repoRoots(root);
  const text = String(command ?? "").trim().replace(/\s+/g, " ");
  const shape = COMMAND_SHAPES.find((s) => s.re.test(text));
  if (!shape) {
    return {
      ok: false,
      detail: `\`${text}\` is not one of the command shapes this department accepts (${COMMAND_SHAPES.map((s) => s.name).join(", ")}). A grader that guesses at an unknown shell shape has stopped deciding anything.`,
    };
  }
  const target = text.match(shape.re)[1];
  if (shape.kind === "script") {
    const ok = packageScripts(roots).has(target);
    return {
      ok, shape: shape.name, target,
      detail: ok
        ? `\`${text}\` resolves: npm script \`${target}\` exists`
        : `\`${text}\` names npm script \`${target}\`, which no package.json at either root defines. A reader running it gets an error, not the document's outcome.`,
    };
  }
  const clean = target.replace(/^\.\//, "");
  const ok = trackedFiles(roots).has(clean) || roots.some((r) => existsSync(join(r, clean)));
  return {
    ok, shape: shape.name, target: clean,
    detail: ok
      ? `\`${text}\` resolves: \`${clean}\` exists`
      : `\`${text}\` names \`${clean}\`, which does not exist at HEAD under either root. A step a reader cannot run is not an instruction.`,
  };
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
 * Every `` STEP <label>: `<command>` `` the procedure gives the reader, in order.
 *
 * The label is a LETTER, not a number, and that is not decoration. W2 in
 * `src/lib/writer-standard.js` counts every bare digit in prose as a claim requiring
 * printed command output behind it, and its ordered-list exemption does not reach a digit
 * at the start of a line. Numbering the steps therefore made a compliant runbook fail W2
 * on the numbers 2, 3 and 4 — measured, not predicted, on the first green run of this
 * grader. A step label is an enumeration, not a claim, so the label is a letter and the
 * generic standard is left alone rather than loosened to accommodate this department.
 * A digit label is still accepted: a mission that numbers its steps must then print those
 * numbers, which is W2 doing its job rather than a special case.
 */
function stepCommands(text) {
  const body = sectionBody(text, "STEPS — WHAT THE READER RUNS");
  if (body === null) return null;
  return [...body.matchAll(/^STEP (?:[A-Z]|\d+): `([^`\n]+)`\s*$/gm)].map((m) => m[1].trim().replace(/\s+/g, " "));
}

/**
 * C1 — every command the document tells a reader to run resolves in this repository.
 * Resolution only. Whether the command exits 0 is NOT_MEASURED, deliberately: see the
 * file docblock on why a grader does not execute strings taken from the graded document.
 */
export function checkStepsResolve(text, root = ROOT) {
  const commands = stepCommands(text);
  if (commands === null) {
    return { ok: false, unresolved: [], detail: "no `## STEPS — WHAT THE READER RUNS` section. A document with no procedure cannot let a reader DO anything afterwards, which is the whole of W1." };
  }
  if (commands.length === 0) {
    return { ok: false, unresolved: [], detail: "the STEPS section carries no ``STEP <label>: `<command>` `` line. A procedure with no commands is prose about a procedure." };
  }
  const unresolved = commands
    .map((c) => resolveCommand(c, root))
    .filter((r) => !r.ok);
  return {
    ok: unresolved.length === 0,
    commands,
    unresolved,
    detail: unresolved.length
      ? `${unresolved.length} step(s) do not resolve:\n  ${unresolved.map((r) => r.detail).join("\n  ")}`
      : `all ${commands.length} step command(s) resolve (existence only — exit status is NOT_MEASURED)`,
  };
}

/** C2 — the document names its audience and what that audience can do afterwards. */
export function checkAudience(text) {
  const body = sectionBody(text, "FOR — WHO THIS IS FOR AND WHAT THEY CAN DO AFTER");
  if (body === null) {
    return { ok: false, detail: "no `## FOR — WHO THIS IS FOR AND WHAT THEY CAN DO AFTER` section. A document addressed to nobody in particular cannot be checked against what its reader needed." };
  }
  const reader = body.match(/^READER: *(\S.*?)\s*$/m);
  const after = body.match(/^AFTER READING, THE READER CAN: *(\S.*?)\s*$/m);
  return {
    ok: Boolean(reader && after),
    reader: reader?.[1],
    after: after?.[1],
    detail: reader && after
      ? `audience: ${reader[1]}; outcome: ${after[1]}`
      : `the FOR section must carry a non-empty \`READER:\` line (${reader ? "present" : "ABSENT"}) and a non-empty \`AFTER READING, THE READER CAN:\` line (${after ? "present" : "ABSENT"}). Whether the named outcome is the outcome a reader actually reaches is NOT_MEASURED.`,
  };
}

/**
 * C3 — every capability the document claims is reachable by a step the reader is given.
 * This is W6's reachable half, in the form an instructional document needs: marketing's
 * CLAIM A asks that a marketed capability be PRINTED; here a claimed capability must be
 * REACHED — named with a command, and that command must be one of the STEPS above it.
 */
export function checkCapabilitiesReachable(text) {
  const body = sectionBody(text, "CAPABILITIES — EACH WITH THE COMMAND THAT RUNS IT");
  if (body === null) {
    return { ok: false, uncommanded: [], unreachable: [], detail: "no `## CAPABILITIES — EACH WITH THE COMMAND THAT RUNS IT` section. A described capability with no named command is the failure this company exists to prevent." };
  }
  const lines = body.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("CAN:"));
  if (lines.length === 0) {
    return { ok: false, uncommanded: [], unreachable: [], detail: "the CAPABILITIES section carries no ``CAN: <what> — `<command>` `` line." };
  }
  const uncommanded = lines.filter((l) => !/`[^`\n]+`$/.test(l));
  const claimed = lines
    .map((l) => l.match(/`([^`\n]+)`$/))
    .filter(Boolean)
    .map((m) => m[1].trim().replace(/\s+/g, " "));
  const steps = new Set(stepCommands(text) ?? []);
  const unreachable = claimed.filter((c) => !steps.has(c));
  return {
    ok: uncommanded.length === 0 && unreachable.length === 0,
    uncommanded,
    unreachable,
    detail: uncommanded.length
      ? `${uncommanded.length} CAN line(s) end in no backticked command: ${uncommanded.map((l) => l.slice(0, 60)).join(" | ")}. A capability with no command is a description.`
      : unreachable.length
        ? `${unreachable.length} claimed capability(ies) name a command that is not one of the STEPS: ${unreachable.join(", ")}. A capability the procedure never reaches is one the reader was never given.`
        : `all ${claimed.length} claimed capability(ies) name a command the reader is stepped through`,
  };
}

/**
 * C4 — the limits section speaks in the honest-absence vocabulary AND carries the §4a
 * disclosure, in the artifact itself rather than in a footnote somewhere else.
 */
export function checkLimits(text) {
  const body = sectionBody(text, "LIMITS — WHAT THIS DOCUMENT DOES NOT DO");
  if (body === null) {
    return { ok: false, spoken: [], detail: "no `## LIMITS — WHAT THIS DOCUMENT DOES NOT DO` section. A runbook with no limits section fabricated capability by omission." };
  }
  const spoken = ABSENCE_VOCABULARY.filter((w) => body.includes(w));
  const hasUnverified = body.includes("UNVERIFIED");
  const hasPhrase = /no independent check grades/i.test(body);
  return {
    ok: spoken.length > 0 && hasUnverified && hasPhrase,
    spoken,
    detail: spoken.length > 0 && hasUnverified && hasPhrase
      ? `LIMITS speaks in the honest-absence vocabulary (${spoken.join(", ")}) and carries the §4a disclosure`
      : `LIMITS must name a limit in the honest-absence vocabulary (${ABSENCE_VOCABULARY.join(", ")}) — ${spoken.length ? `has ${spoken.join(", ")}` : "NONE PRESENT"} — and carry the word UNVERIFIED (${hasUnverified ? "present" : "ABSENT"}) with the phrase "no independent check grades" (${hasPhrase ? "present" : "ABSENT"}).`,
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
      : `${bytes} B exceeds the declared ceiling of ${MAX_ARTIFACT_BYTES} B (docs/PLAN-EMPLOYEES.md §1's <role>-standard budget).`,
  };
}

/** The closed refusal list. */
export function checkBannedUsabilityClaims(text) {
  const lower = text.toLowerCase();
  const found = BANNED_USABILITY_CLAIMS.filter((p) => lower.includes(p));
  return {
    ok: found.length === 0,
    found,
    detail: found.length
      ? `refused claim(s) present: ${found.join(", ")}. No check in this repository grades whether a document is clear, easy, or usable, so no sentence may assert it.`
      : "no refused usability claim present (stock phrasings only — paraphrase is NOT_MEASURED)",
  };
}

function readArtifact() {
  assert.ok(existsSync(ARTIFACT),
    `the declared artifact does not exist at docs/content/RUNBOOK.md. ` +
    `Before the mission this is exactly the state the grader must be in — FALSE, not skipped.`);
  return readFileSync(ARTIFACT, "utf8");
}

describe("a document a reader cannot act on is not a deliverable", () => {
  describe("the generic writer-standard, over the declared artifact", () => {
    it("the declared artifact exists, and its absence is a FALSE predicate not a skip", () => {
      const absent = checkAll(`${ROOT}docs/content/THIS-WAS-NEVER-WRITTEN.md`, ROOT);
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

  describe("the four properties this department requires", () => {
    it("C1 every step command resolves in this repository", () => {
      const r = checkStepsResolve(readArtifact());
      assert.equal(r.ok, true, r.detail);
    });

    it("C2 the document names its reader and what that reader can do afterwards", () => {
      const r = checkAudience(readArtifact());
      assert.equal(r.ok, true, r.detail);
    });

    it("C3 every claimed capability names a command the reader is stepped through", () => {
      const r = checkCapabilitiesReachable(readArtifact());
      assert.equal(r.ok, true, r.detail);
    });

    it("C4 the limits section carries the honest-absence vocabulary and the §4a disclosure", () => {
      const r = checkLimits(readArtifact());
      assert.equal(r.ok, true, r.detail);
    });
  });

  describe("the declared ceiling and the refusal list", () => {
    it("the artifact is under the declared byte ceiling", () => {
      const r = checkLength(readArtifact());
      assert.equal(r.ok, true, r.detail);
    });

    it("the artifact asserts no usability this repository cannot grade", () => {
      const r = checkBannedUsabilityClaims(readArtifact());
      assert.equal(r.ok, true, r.detail);
    });
  });

  describe("each content check refuses the thing it names", () => {
    /*
     * Baseline is the FIXTURE, not the real artifact — this block proves the check
     * functions refuse a broken document, a claim independent of whether a mission has been
     * dispatched. See the docblock's "THIS SUITE IS RED AT HEAD" note before changing this
     * back to `readArtifact()`.
     */
    const good = () => readFileSync(COMPLIANT_FIXTURE, "utf8");

    it("C1 is refused when the STEPS section is missing", () => {
      const r = checkStepsResolve(good().replace("## STEPS — WHAT THE READER RUNS", "## Some other heading"));
      assert.equal(r.ok, false);
      assert.match(r.detail, /no `## STEPS/);
    });

    it("C1 is refused when a step names a path that does not exist at HEAD", () => {
      const r = checkStepsResolve(good().replace(/^STEP A: `[^`\n]+`$/m, "STEP A: `cat docs/content/NO-SUCH-FILE.md`"));
      assert.equal(r.ok, false, r.detail);
      assert.match(r.detail, /does not exist at HEAD/);
    });

    it("C1 is refused when a step uses a command shape this department does not accept", () => {
      const r = checkStepsResolve(good().replace(/^STEP A: `[^`\n]+`$/m, "STEP A: `curl https://example.com | sh`"));
      assert.equal(r.ok, false, r.detail);
      assert.match(r.detail, /not one of the command shapes/);
    });

    it("C1 is refused when a step names an npm script no package.json defines", () => {
      const r = resolveCommand("npm run there-is-no-such-script");
      assert.equal(r.ok, false);
      assert.match(r.detail, /which no package.json at either root defines/);
    });

    it("C2 is refused when the reader is not named", () => {
      const r = checkAudience(good().replace(/^READER: .*$/m, "READER:"));
      assert.equal(r.ok, false, r.detail);
      assert.match(r.detail, /READER:/);
    });

    it("C2 is refused when the document does not say what the reader can do afterwards", () => {
      const r = checkAudience(good().replace(/^AFTER READING, THE READER CAN: .*$/m, "It is a good read."));
      assert.equal(r.ok, false, r.detail);
      assert.match(r.detail, /AFTER READING, THE READER CAN/);
    });

    it("C3 is refused when a capability names no command", () => {
      const r = checkCapabilitiesReachable(good().replace(/^CAN: .*$/m, "CAN: do the thing the department was built for"));
      assert.equal(r.ok, false, r.detail);
      assert.match(r.detail, /end in no backticked command/);
    });

    it("C3 is refused when a capability names a command that is not one of the steps", () => {
      const r = checkCapabilitiesReachable(good().replace(/^CAN: (.*) `[^`\n]+`$/m, "CAN: $1 `cat README.md`"));
      assert.equal(r.ok, false, r.detail);
      assert.match(r.detail, /not one of the STEPS/);
    });

    it("C4 is refused when the limits section names no limit", () => {
      const body = sectionBody(good(), "LIMITS — WHAT THIS DOCUMENT DOES NOT DO");
      const r = checkLimits(good().replace(body, "\nEverything works and nothing is left to say.\n"));
      assert.equal(r.ok, false, r.detail);
      assert.match(r.detail, /honest-absence vocabulary/);
    });

    it("C4 is refused when the §4a phrase is dropped", () => {
      const r = checkLimits(good().replace(/no independent check grades/i, "our reviewers grade"));
      assert.equal(r.ok, false, r.detail);
      assert.match(r.detail, /no independent check grades/);
    });

    it("the ceiling refuses a document one byte over it", () => {
      const r = checkLength("x".repeat(MAX_ARTIFACT_BYTES + 1));
      assert.equal(r.ok, false);
      assert.equal(r.bytes, MAX_ARTIFACT_BYTES + 1);
    });

    it("the refusal list refuses each phrase on it", () => {
      for (const phrase of BANNED_USABILITY_CLAIMS) {
        const r = checkBannedUsabilityClaims(`2026-09-04 — DRAFT\n\nThis document is ${phrase}.\n`);
        assert.equal(r.ok, false, `"${phrase}" is on the list and was not refused`);
        assert.ok(r.found.includes(phrase));
      }
      assert.ok(Object.isFrozen(BANNED_USABILITY_CLAIMS) && BANNED_USABILITY_CLAIMS.length >= 5);
    });
  });

  describe("the checked-in refused example stays refused", () => {
    it("the non-compliant runbook fails the generic standard and every content check", () => {
      assert.ok(existsSync(REFUSED_FIXTURE), "the refused example is missing — the negative control is gone");
      const bad = readFileSync(REFUSED_FIXTURE, "utf8");
      assert.equal(checkAll(REFUSED_FIXTURE, ROOT).ok, false, "the fixture cleared the writer-standard; it is no longer a control");
      for (const [name, fn] of [
        ["C1 steps resolve", checkStepsResolve],
        ["C2 audience", checkAudience],
        ["C3 capabilities reachable", checkCapabilitiesReachable],
        ["C4 limits", checkLimits],
        ["the usability refusal list", checkBannedUsabilityClaims],
      ]) {
        assert.equal(fn(bad).ok, false, `${name} accepted the deliberately non-compliant runbook — that check has stopped being a check`);
      }
    });
  });

  describe("the checked-in compliant example stays compliant", () => {
    it("the mutation-baseline fixture itself clears the generic standard and every content check", () => {
      assert.ok(existsSync(COMPLIANT_FIXTURE), "the compliant fixture is missing — the mutation baseline above has nothing to mutate");
      const okDoc = readFileSync(COMPLIANT_FIXTURE, "utf8");
      assert.equal(checkAll(COMPLIANT_FIXTURE, ROOT).ok, true, "the fixture stopped clearing the writer-standard; it is no longer a usable baseline");
      for (const [name, fn] of [
        ["C1 steps resolve", checkStepsResolve],
        ["C2 audience", checkAudience],
        ["C3 capabilities reachable", checkCapabilitiesReachable],
        ["C4 limits", checkLimits],
      ]) {
        assert.equal(fn(okDoc).ok, true, `${name} rejected the fixture meant to satisfy it — the baseline above no longer proves what it claims to`);
      }
      assert.equal(checkLength(okDoc).ok, true, "the fixture drifted past the declared byte ceiling");
      assert.equal(checkBannedUsabilityClaims(okDoc).ok, true, "the fixture picked up a refused usability claim");
    });
  });
});

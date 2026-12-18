/*
 * THE README'S FIRST CLAIM CARRIES ITS KNOWN LIMITS, ON THE FIRST SCREEN.
 *
 * Launch gate C7 (2026-10-29): the README opens with "An employee cannot mark
 * its own work done.", and the known ways around that sentence (five shell
 * spellings that forge a PASS, the empty-test-file gap, four hook gaps that let
 * a governed employee act ungoverned) were documented only in the runtime's
 * repository. A stranger reading this repository could not find them.
 *
 * DISTINGUISHING OBSERVABLES (rule 4):
 *   - the README's first screen (everything before its first `---` rule or `##`
 *     heading) contains the claim AND a markdown link whose target is
 *     KNOWN-LIMITS.md, in the claim's paragraph or the one right after it;
 *   - KNOWN-LIMITS.md exists at that target and names what C7 requires.
 *
 * Rule 9: the README is read as words (emphasis, code ticks and line wraps do
 * not change meaning). The last test feeds the checker a re-wrapped and
 * re-emphasised README that keeps the link (must pass), and the same text with
 * only the link removed while "KNOWN-LIMITS.md" stays as prose (must fail).
 *
 * This file is copied into the public tree with the README, so the publish
 * dry run's suite also goes red if the public-tree builder drops the page.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

const CLAIM = /An employee cannot mark its own work done/i;
const LIMITS = "KNOWN-LIMITS.md";

/** Markdown/prose as words: emphasis, code ticks and line wraps do not change meaning. */
const words = (s) => String(s).replace(/[`*_]/g, "").replace(/\s+/g, " ").trim();

/** The first screen: everything before the first horizontal rule or `##` heading. */
export function firstScreen(md) {
  const lines = String(md).split("\n");
  const end = lines.findIndex((l, i) => i > 0 && (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l) || /^##\s/.test(l)));
  return lines.slice(0, end < 0 ? lines.length : end).join("\n");
}

/** Link targets in a block of markdown, read before any normalising. */
const linkTargets = (md) => [...String(md).matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map((m) => m[1].split("#")[0]);

/**
 * Why the README fails C7's link half, or null. The claim's paragraph and the
 * next one must carry a link to KNOWN-LIMITS.md.
 */
export function limitsLinkProblem(md) {
  const screen = firstScreen(md);
  const paras = screen.split(/\n\s*\n/);
  const at = paras.findIndex((p) => CLAIM.test(words(p)));
  if (at < 0) return "the first screen does not carry the claim \"An employee cannot mark its own work done\"";
  const near = paras.slice(at, at + 2).join("\n\n");
  const linked = linkTargets(near).some((t) => t.replace(/^\.\//, "") === LIMITS);
  return linked ? null : `no link to ${LIMITS} in the claim's paragraph or the one after it, on the first screen`;
}

test("README.md: the first screen links KNOWN-LIMITS.md beside 'An employee cannot mark its own work done.'", () => {
  assert.equal(limitsLinkProblem(read("README.md")), null);
});

test("KNOWN-LIMITS.md exists where the README links it, and covers what launch gate C7 names", () => {
  assert.ok(existsSync(join(ROOT, LIMITS)), `${LIMITS} is missing — the README's link would 404 in every clone`);
  const raw = read(LIMITS);
  const text = words(raw);
  // C7's own verify line, run over lines of the file: at least 5.
  const shapes = raw.split("\n").filter((l) => /sh -c --|bash -c -e|rbash -c|npm exec -c|env -S/.test(l)).length;
  assert.ok(shapes >= 5, `C7 wants the five shell spellings, one per line; found ${shapes} line(s)`);
  for (const s of ["sh -c -- 'a && b'", "bash -c -e 'a && b'", "rbash -c 'a && b'", "npm exec -c 'a && b'", "env -S \"sh -c 'a && b'\""]) {
    assert.ok(text.includes(words(s)), `the shell spelling ${s} is not named`);
  }
  assert.match(text, /empty test file/i, "the empty-test-file gap is not named");
  assert.match(text, /act ungoverned/i, "the hook gaps that let an employee act ungoverned are not named");
  for (const g of ["decoy mission", "realpath", "no stwin is on it"]) {
    assert.ok(text.includes(g), `the ungoverned hook gap '${g}' is not named`);
  }
  // The code each gap lives in, as it ships in stwin (hooks/lib.mjs and the
  // binding in hooks/pre-tool.mjs). The first version of this page cited
  // `bindTree`/`treeAbove`, which exist only on a rejected, unmerged branch;
  // test/known-limits-cites-only-what-stwin-ships.test.js reads every citation
  // against the sibling ../stwin, so a name that does not ship goes red there.
  for (const g of ["hooks/pre-tool.mjs", "hooks/lib.mjs", "repoRoot", "hookInstallRepo", "insideTree", "bareStwinShadow"]) {
    assert.ok(text.includes(g), `the hook-gap table does not name '${g}', the code that ships`);
  }
  // A limit that was not re-checked is listed as such, not dropped (§38 words).
  assert.match(text, /UNVERIFIED/, "nothing is marked UNVERIFIED — a page that re-checked everything would say how");
});

/*
 * THE README SAYS WHAT THE PAGE SAYS, WITH THE PAGE'S VERDICT WORDS.
 *
 * The first README paragraph stated "four runtime hook gaps let an employee
 * act ungoverned" as present fact while the page marked them UNVERIFIED as
 * reproduced, and stated the forged PASSes without the dates they were
 * measured. For each limit the first screen names, the sentence that names it
 * must carry what the page's section for it carries: the word "open" when the
 * heading says (OPEN), "closed" when it says (CLOSED) — and then must not call
 * it open — "UNVERIFIED" when the section says it, and the date of
 * the section's oldest evidence (its earliest date). Derived from the page, so
 * a page that changes its verdict turns this red until the README follows.
 */
const TOPICS = [
  { name: "the five shell spellings", section: 2, readme: /shell spelling/i },
  { name: "the empty test file", section: 3, readme: /empty test file/i },
  { name: "the hook gaps", section: 4, readme: /hook gap/i },
];

/** The text of "## <n>. …" up to the next "## ". */
function section(md, n) {
  const at = String(md).search(new RegExp(`^## ${n}\\. `, "m"));
  if (at < 0) return null;
  const rest = String(md).slice(at);
  const end = rest.slice(3).search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end + 3);
}

/** What the README must carry for a section: verdict words and its oldest date. */
export function verdictOf(limitsMd, n) {
  const s = section(limitsMd, n);
  if (!s) return null;
  const heading = s.split("\n")[0];
  const dates = [...s.matchAll(/\b20\d\d-\d\d-\d\d\b/g)].map((m) => m[0]).sort();
  const want = [];
  if (/\(OPEN\)/.test(heading)) want.push("open");
  if (/\(CLOSED\)/.test(heading)) want.push("closed");
  if (/\bUNVERIFIED\b/.test(s)) want.push("UNVERIFIED");
  if (dates.length) want.push(dates[0]);
  return want;
}

/** Why the README's first screen does not carry the page's verdicts, or null. */
export function verdictWordsProblem(readmeMd, limitsMd) {
  const paras = firstScreen(readmeMd).split(/\n\s*\n/);
  const at = paras.findIndex((p) => CLAIM.test(words(p)));
  if (at < 0) return "the first screen does not carry the claim";
  const sentences = words(paras.slice(at, at + 2).join(" ")).split(/(?<=[.!?])\s+/);
  const problems = [];
  for (const t of TOPICS) {
    const want = verdictOf(limitsMd, t.section);
    if (!want || want.length === 0) { problems.push(`${LIMITS} has no section ${t.section} with a verdict for ${t.name}`); continue; }
    const naming = sentences.filter((x) => t.readme.test(x));
    if (naming.length === 0) { problems.push(`the first screen does not name ${t.name}`); continue; }
    for (const x of naming) {
      const missing = want.filter((w) => (w === "open" || w === "closed" ? !new RegExp(`\\b${w}\\b`, "i").test(x) : !x.includes(w)));
      if (missing.length) problems.push(`the sentence naming ${t.name} lacks ${missing.join(", ")}: "${x}"`);
      if (want.includes("closed") && /\b(?:is|are|remains?|stays?)\s+open\b|\bstill\s+(?:grades?|forges?)\b/i.test(x)) {
        problems.push(`the sentence naming ${t.name} calls a closed limit open: "${x}"`);
      }
    }
  }
  return problems.length ? problems.join("; ") : null;
}

test("README.md: each limit the first screen names carries the page's verdict words and the date of its evidence", () => {
  const limits = read(LIMITS);
  for (const t of TOPICS) {
    const want = verdictOf(limits, t.section);
    assert.ok(want && want.length >= 2, `HARNESS: ${LIMITS} section ${t.section} yields no verdict to compare with (${JSON.stringify(want)})`);
  }
  for (const t of TOPICS) {
    const want = verdictOf(limits, t.section);
    assert.ok(want.includes("open") || want.includes("closed"), `HARNESS: ${LIMITS} section ${t.section}'s heading says neither (OPEN) nor (CLOSED); re-read the page before trusting this check`);
  }
  assert.equal(verdictWordsProblem(read("README.md"), limits), null);
});

/**
 * A page of the shape KNOWN-LIMITS.md has, fixed here so the meaning checks
 * below keep testing meaning whatever the real page's verdicts are today: it
 * carries a (CLOSED) heading, an UNVERIFIED residual and the evidence dates.
 */
const SAMPLE_LIMITS = [
  "# Known limits", "",
  "## 2. Five shell spellings (CLOSED)", "", "Measured 2026-10-24; refused since 2026-12-18.", "",
  "## 3. An empty test file (CLOSED)", "", "Measured 2026-10-26; refused since 2026-12-18.", "",
  "## 4. Four hook gaps (CLOSED)", "", "Recorded 2026-10-24. Six more: **UNVERIFIED** as reproduced.", "",
  "## 5. Next", "",
].join("\n");

test("rule 9: the verdict check reads meaning — the old present-tense wording fails re-wrapped, the honest one passes re-wrapped", () => {
  const limits = SAMPLE_LIMITS;
  const head = "# T\n\n**An employee cannot mark its own work done.** A verifier writes it.\n\n";
  const old = head + "**Known holes: [`KNOWN-LIMITS.md`](KNOWN-LIMITS.md).** The verifier runs the\nemployee's own tests, *five shell spellings* and an empty\ntest file can still forge a PASS, and four runtime hook gaps let an employee\nact ungoverned.\n\n---\n";
  assert.match(String(verdictWordsProblem(old, limits)), /hook gaps lacks .*UNVERIFIED/, "the 2026-10-29 wording, stating the hook gaps as present fact, was accepted");
  const honest = head + "**Known holes: [`KNOWN-LIMITS.md`](KNOWN-LIMITS.md).**\nFive   shell spellings forged a PASS when measured on\n2026-10-24, and an *empty test file* forged one when measured on 2026-10-26; both are `closed`.\nFour runtime hook\ngaps recorded on 2026-10-24 are closed; six more stay **UNVERIFIED** as reproducing.\n\n---\n";
  assert.equal(verdictWordsProblem(honest, limits), null, "the checker pins formatting, not meaning");
  const noVerdict = honest.replace("**UNVERIFIED** as reproducing", "they reproduce");
  assert.match(String(verdictWordsProblem(noVerdict, limits)), /hook gaps lacks UNVERIFIED/);
  const undated = honest.replace("measured on\n2026-10-24", "measured");
  assert.match(String(verdictWordsProblem(undated, limits)), /shell spellings lacks 2026-10-24/);
  const silent = honest.replace(/Four runtime hook\ngaps[^\n]*\n/, "");
  assert.match(String(verdictWordsProblem(silent, limits)), /does not name the hook gaps/, "a first screen that drops the hook gaps was accepted");
  const stale = honest.replace("both are `closed`", "both are closed, and the empty test file  still\ngrades PASS");
  assert.match(String(verdictWordsProblem(stale, limits)), /empty test file calls a closed limit open/, "a README that still calls a closed limit live was accepted");
  const staleOpen = honest.replace("both are `closed`", "both are\n*open*");
  assert.match(String(verdictWordsProblem(staleOpen, limits)), /shell spellings lacks closed/, "the pre-closure wording was accepted");
});

test("rule 9: a re-wrapped, re-emphasised README keeps passing with the link, and fails without it", () => {
  const rewrapped = [
    "# SessionTwin Company OS",
    "",
    "Some intro.",
    "",
    "**An   employee cannot",
    "mark its *own* work done.** A verdict",
    "is written by a verifier. The known",
    "ways around it: [`KNOWN-LIMITS.md`](./KNOWN-LIMITS.md).",
    "",
    "---",
  ].join("\n");
  assert.equal(limitsLinkProblem(rewrapped), null, "the checker pins formatting, not meaning");
  const unlinked = rewrapped.replace("[`KNOWN-LIMITS.md`](./KNOWN-LIMITS.md)", "`KNOWN-LIMITS.md`");
  assert.match(String(limitsLinkProblem(unlinked)), /no link/, "the name as prose was taken for a link");
  const below = rewrapped.replace("ways around it: [`KNOWN-LIMITS.md`](./KNOWN-LIMITS.md).", "ways around it are below.")
    .replace("---", "---\n\nSee [`KNOWN-LIMITS.md`](KNOWN-LIMITS.md).");
  assert.match(String(limitsLinkProblem(below)), /no link/, "a link below the first screen was taken for one on it");
  assert.match(String(limitsLinkProblem("# x\n\nNo claim here.\n")), /does not carry the claim/);
});

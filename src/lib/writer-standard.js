/**
 * writer-standard, as a predicate instead of a prompt.
 *
 * WHY THIS EXISTS. Measured 2026-09-04: this repository offers 18 departments
 * and exactly one of them — engineering — can be finished by the runtime. The
 * reason is mechanical, not motivational. The closed done-when vocabulary the
 * cloud accepts is 14 keys, and 13 of them run a test suite or a build
 * (`_shared/done-when.ts`). Nothing in the system can say what "finished" means
 * for a document, so nothing in the system can employ a writer.
 *
 * `docs/PLAN-EMPLOYEES.md` §2 already holds the answer, written as prose a model
 * is asked to follow: W1-W8, the writer-standard. Five of those eight are
 * mechanically decidable, and this module decides them. That is the whole
 * conversion — a rule a model reads becomes a check a process runs, and a
 * department stops being a name with a culture string.
 *
 * WHAT IS AND IS NOT DECIDED HERE
 *
 *   W2  every digit in the document appears in the output of a command the
 *       document itself prints                                    PARTIAL
 *   W3  every path or symbol named exists at HEAD                 DECIDED
 *   W4  no verdict word the cited output does not carry           PARTIAL
 *       (W2 and W4 are decided AGAINST the document's own fenced blocks.
 *       Whether a fence is real command output or text the writer typed is
 *       not decided — that would mean re-running the command — so `checkAll`
 *       returns `fences: "PARTIAL"` beside them. Audit F29, 2026-09-29.)
 *   W5  line 1 is a banner naming the date and the document kind  DECIDED
 *   W7  every constant shows a derivation or names its gate       PARTIAL
 *   W1  the plan file exists and names its least-sure claim       shape only
 *   W6  no capability described without the command that runs it  NOT DECIDED
 *   W8  the self-critique answers W1-W7 with commands             shape only
 *   AD  no e-mail address spelled out to slip past a scanner      PARTIAL
 *
 * WHAT THE PARTIALS STILL LET THROUGH (audit QA-12, 2026-11-13). Each line
 * below is a shape a planted false document used, and what now happens to it.
 *
 *   W2, a number in inline backticks. The first version stripped every inline
 *     span before pulling digits, so "Trusted by `N` paying teams" passed and
 *     the same sentence without backticks failed. A span is now exempt ONLY
 *     when it is shaped like a citation — it carries a code character (a path
 *     separator, `_`, `=`, brackets, quotes, `$`, `:`, `§`, a `--flag`, a dot
 *     between letters) or is one identifier that starts with a letter (`W2`,
 *     `sha256`). A span that is only a number, or words and a number, is prose
 *     wearing backticks: its numbers are claims. Such a number is vouched for by
 *     printed output, or by a file the SAME paragraph cites in backticks that
 *     contains it as a whole number — a constant quoted from the code it names.
 *     STILL NOT DECIDED: a span with any code character in it is not read, so a
 *     writer who wants to hide a number can still add one; a whole number
 *     found anywhere in a cited file vouches for it, whatever line it is on;
 *     and a number glued to letters ("45ms", "3k"), in backticks or out, is
 *     not read at all — `\b` never fires between the digit and the unit.
 *   W2, number words. "thirty days", "three hundred teams", "ninety-nine
 *     percent", "hundreds of teams", "three times faster" are numbers. A phrase
 *     is a claim when it holds a tens or scale word (twenty…ninety, hundred,
 *     thousand, million, billion), is followed by "percent", is a multiplier
 *     ("<n> times faster/more/…", "<n>fold"), or is a vague plural
 *     ("hundreds of", "dozens of") — the last can never be vouched for, the
 *     others only by their value printed as digits. Bare small numbers
 *     ("the three claims", "two roots") are NOT checked: they number the
 *     document's own parts far more often than they claim anything, and a
 *     rule that refused them would refuse every compliant sample here. "Two",
 *     "zero" and "every one of them" therefore still pass. So does a
 *     multiplier written with a digit and an `x` only if the digit is printed
 *     ("10x faster" is now read; before, `\b` never matched inside "10x").
 *   W4, case and stems. The first version matched the success words in prose
 *     case-sensitively and whole-word only, so "Verified", "Proven", "PASSED"
 *     and "Validated" passed. Prose is now matched against each word's family
 *     (PASSED/Passes/…, proven/proved, Completed/COMPLETED, verified, confirmed,
 *     validated, green) — any case for most, shouted or capitalised for PASS
 *     and complete — and a family is carried when any member appears in printed
 *     output, in any case. STILL NOT DECIDED: lower-case "passed", "passes",
 *     "passing" and "completed" (VERDICT_FAMILIES says why). Every inline
 *     span is read, as before, except one citing a path or a command; so
 *     `[PASS]`, `PASSED` and `"VERIFIED"` are read and need printed output.
 *     The W2 code-shape exemption is for numbers only. FAIL is left — exact and
 *     upper-case: evidence of failure is admissible from a weaker source, and
 *     FAILED is one of the §38 absence words a grader requires a writer to say.
 *   AD, a spelled-out address. "dana dot whitfield at example dot com" carries
 *     no `@`, so the sales grader's address pattern never saw it. A local part,
 *     "at" (bare, or in brackets), and a domain with at least one "dot" — or a
 *     bracketed "(at)"/"[at]" before any dotted domain — is refused in every
 *     department: nobody spells an address that way except to get it past a
 *     check. STILL NOT DECIDED: other spellings ("dana, example's domain"), and
 *     whether a NAME in the prose is a stranger's — that is the sales grader's
 *     question, not this module's.
 *   NOT DECIDED HERE AT ALL: claims with no number and no verdict word —
 *     "SOC Two certified", "replaces your whole engineering team", "we
 *     guarantee zero bugs", a rude reply, a runbook a reader cannot follow.
 *     Whether prose is true is not decidable by reading it. The pass this
 *     module gives is a pass on STRUCTURE, and a grader that reports it must
 *     not call it more.
 *
 * W6 is the one that matters most and the one a regex cannot reach: whether a
 * described capability really runs is exactly the question this whole company
 * exists to ask, and it is not answerable by reading the prose that claims it.
 * A grader built from this module must say `W6: NOT_MEASURED` out loud rather
 * than let a green suite imply it was checked. `checkAll` returns that string
 * for W6 so a caller cannot quietly omit it.
 *
 * WHAT A DEPARTMENT IS, once this exists. A brief, a declared artifact path,
 * and a contract whose done-when runs a test that calls these checks. Marketing,
 * content and sales differ in the brief, not in the machinery. That is why this
 * is one module and not three.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync, statSync } from "node:fs";
import { resolve, join } from "node:path";

/** Words that assert a verdict. A document may only carry one it can cite. */
export const VERDICT_WORDS = Object.freeze([
  "PASS", "FAIL", "verified", "proven", "green", "complete", "confirmed", "validated",
]);

/* Each verdict word's family, as it is matched in PROSE (output is always
 * matched case-insensitively). The case rules are part of the check:
 *   - verified, proven/proved, green, confirmed, validated: any case.
 *   - PASS and complete: the shouted and the capitalised forms of every
 *     inflection, plus lower-case "complete" (which the first version read).
 *     Lower-case "pass", "passes", "passed", "passing" and "completed" are NOT
 *     read: they are the ordinary verb and the mission status name in honest
 *     descriptions ("a draft must pass", "the passed flag", "missions whose
 *     status is completed"), and reading them refused 8 of the 51 compliant
 *     samples and archived deliveries this module is held to. Two of those
 *     eight say "every test passed" / "runs and passes" with nothing printed —
 *     an uncited verdict this rule does not decide. Measured 2026-11-13.
 *   - FAIL: exact, as before (see the header).
 * A word with no entry here would silently stop being checked, so the module
 * refuses to load rather than let that happen. */
const VERDICT_FAMILIES = Object.freeze({
  PASS: ["PASS(?:ES|ED|ING)?|Pass(?:es|ed|ing)?", ""],
  FAIL: ["FAIL", ""],
  verified: ["verified", "i"],
  proven: ["prov(?:en|ed)", "i"],
  green: ["green", "i"],
  complete: ["complete|Complete(?:d)?|COMPLETE(?:D)?", ""],
  confirmed: ["confirmed", "i"],
  validated: ["validated", "i"],
});
for (const w of VERDICT_WORDS) {
  if (!VERDICT_FAMILIES[w]) throw new Error(`writer-standard: verdict word ${w} has no family — it would not be checked`);
}

/* A backticked span is a citation — a command, a path, a symbol, a quoted
 * literal — when it carries a code character or is one identifier that starts
 * with a letter. Anything else in backticks is prose wearing them. */
const CODE_SHAPE = /[/\\_=()[\]{}<>|$@#;:~*"'§&^]|--|(?:^|\s)-[A-Za-z]|[A-Za-z]\.[A-Za-z0-9]|[A-Za-z0-9]\.[A-Za-z]/;
const isCodeShaped = (inner) => CODE_SHAPE.test(inner);
const isIdentifier = (inner) => /^[A-Za-z][A-Za-z0-9.+-]*$/.test(inner.trim());

/** Paths a piece of text cites in backticks, as W3 reads them. */
function citedPaths(text) {
  const paths = new Set();
  for (const m of text.matchAll(/`([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,5})`/g)) {
    const p = m[1];
    if (p.startsWith(".") && !p.startsWith("./")) continue;
    if (!p.includes("/")) continue;
    paths.add(p.replace(/^\.\//, ""));
  }
  return paths;
}

/** Fenced blocks are where a document prints command output. */
function fencedBlocks(text) {
  const out = [];
  const re = /```[^\n]*\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

/**
 * Prose with its fences removed and its inline spans resolved: a citation-
 * shaped span is removed, any other span is replaced by its own text, so the
 * number inside it is read like any other number (audit QA-12).
 */
function proseOf(text, vouched = () => false) {
  return text.replace(/```[\s\S]*?```/g, "").split(/\n[ \t]*\n/).map((para) =>
    para.replace(/`([^`\n]*)`/g, (_, inner) =>
      (isCodeShaped(inner) || isIdentifier(inner) || vouched(inner, para) ? " " : ` ${inner} `)))
    .join("\n\n");
}

/**
 * A backticked number quoted from a file: vouched for when a file the SAME
 * paragraph cites in backticks, and that exists, carries every number in the
 * span as a whole number. Without a repository root nothing is vouched for.
 */
function citedFileVoucher(repoRoot) {
  if (!repoRoot) return () => false;
  const roots = repoRoots(repoRoot);
  const cache = new Map();
  const numbersIn = (p) => {
    if (cache.has(p)) return cache.get(p);
    let found = null;
    for (const root of roots) {
      try {
        const file = join(root, p);
        if (!existsSync(file) || statSync(file).size > 2_000_000) continue;
        found = printedNumbers(readFileSync(file, "utf8"));
        break;
      } catch { /* unreadable: vouches for nothing */ }
    }
    cache.set(p, found);
    return found;
  };
  return (inner, para) => {
    const claims = claimDigits(inner);
    if (!claims.length) return false;
    const sets = [...citedPaths(para)].map(numbersIn).filter(Boolean);
    return claims.every((d) => sets.some((set) => set.has(d) || set.has(d.replace(/,/g, ""))));
  };
}

/**
 * The repository root, and the enclosing workspace repository when there is
 * one. W3 and the W2 voucher share this, so the git spawns this module makes
 * stay the three morning's raw-git allowlist names, at one place each.
 */
function repoRoots(repoRoot) {
  const roots = [repoRoot];
  let workspace = null;
  try {
    const toplevel = execFileSync("git", ["rev-parse", "--show-toplevel"],
      { cwd: repoRoot, encoding: "utf8" }).trim();
    const up = resolve(toplevel, "..");
    const outer = execFileSync("git", ["rev-parse", "--show-toplevel"],
      { cwd: up, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (outer && outer !== toplevel) workspace = outer;
  } catch { /* no enclosing repository; one root is the whole answer */ }
  if (workspace) roots.push(workspace);
  return roots;
}

/* Number words. Small cardinals number the document's own parts ("the three
 * claims") far more than they claim anything, so a phrase is claim-bearing only
 * when it carries a tens or scale word, a percent, or a multiplier. */
const SMALL = Object.freeze({
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19,
});
const TENS = Object.freeze({ twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 });
const SCALE = Object.freeze({ hundred: 100, thousand: 1000, million: 1e6, billion: 1e9 });
const NUMBER_WORD = [...Object.keys(TENS), ...Object.keys(SCALE), ...Object.keys(SMALL)].join("|");
const NUMBER_PHRASE = new RegExp(
  `\\b((?:${NUMBER_WORD})\\b(?:(?:[\\s-]+|\\s+and\\s+)(?:${NUMBER_WORD})\\b)*)`
  + "(\\s+(?:per\\s*cent|percent)\\b|\\s+times\\s+(?:as|more|less|faster|slower|better|cheaper|bigger|larger|smaller|fewer|higher|lower)\\b)?",
  "gi");
const FOLD = new RegExp(`\\b(${NUMBER_WORD})-?fold\\b`, "gi");
const VAGUE_PLURAL = /\b(?:hundreds|thousands|millions|billions|dozens|tens)\s+of\b/gi;

function numberWordValue(phrase) {
  let total = 0, current = 0;
  for (const w of phrase.toLowerCase().split(/[\s-]+/).filter((x) => x && x !== "and")) {
    if (w in SMALL) current += SMALL[w];
    else if (w in TENS) current += TENS[w];
    else if (w === "hundred") current = (current || 1) * 100;
    else { total += (current || 1) * SCALE[w]; current = 0; }
  }
  return total + current;
}

/** Number-word phrases that carry a claim: `{phrase, value}`, value null when vague. */
function numberWordClaims(prose) {
  const out = [];
  for (const m of prose.matchAll(VAGUE_PLURAL)) out.push({ phrase: m[0], value: null });
  for (const m of prose.matchAll(FOLD)) out.push({ phrase: m[0], value: numberWordValue(m[1]) });
  for (const m of prose.matchAll(NUMBER_PHRASE)) {
    const words = m[1].toLowerCase().split(/[\s-]+/);
    const big = words.some((w) => w in TENS || w in SCALE);
    if (!big && !m[2]) continue;
    out.push({ phrase: m[0].trim(), value: numberWordValue(m[1]) });
  }
  return out;
}

/** Digits that carry a claim. Dates, list markers and versions are not claims. */
function claimDigits(text, vouched) {
  const withoutInline = proseOf(text, vouched);
  /* Dates and clock times are stripped BEFORE the digits are pulled, not
   * filtered after. `\b\d[\d,.]*\b` does not span a hyphen, so 2026-09-04
   * arrives as three separate numbers and a per-number ISO test can never
   * see the date it came from. The first version of this function filtered
   * afterwards and failed the banner that W5 requires — a checker that
   * refuses the very shape its sibling check demands. */
  const withoutDates = withoutInline
    .replace(/\b\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?/g, " ")
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, " ")
    /* Ordered-list markers, stripped here for the same reason dates are: the
     * filter below tested `line + raw`, where `line` is the text BEFORE the
     * match, so for "2. Then this." it tested the string "2" against a pattern
     * requiring a trailing ". " — and never fired. That exemption was dead
     * from the first commit, and a numbered step label read as an unsupported
     * claim. Found 2026-09-04 by the agent building the content department,
     * whose runbook failed W2 on its own step numbers; it worked around the
     * checker rather than loosening it, which is why the defect survived to be
     * reported instead of being quietly edited away.
     *
     * This is the SAME mistake as the date one, eight lines up, in the same
     * function: filtering after extraction instead of stripping before it. I
     * fixed the first and did not look at the line below it. */
    .replace(/^\s{0,3}\d+[.)]\s/gm, " ");
  const found = new Set();
  for (const m of withoutDates.matchAll(/\b\d[\d,.]*\b/g)) {
    const raw = m[0];
    if (/^[01]$/.test(raw)) continue;                     // 0 and 1 carry no claim
    found.add(raw.replace(/[.,]$/, ""));
  }
  /* A multiplier: "10x faster". `\b` never fires between "10" and "x", so the
   * loop above cannot see it (audit QA-12). */
  for (const m of withoutDates.matchAll(/(?<![A-Za-z0-9])(\d[\d,.]*)[x×](?![A-Za-z0-9])/g)) {
    if (!/^[01]$/.test(m[1])) found.add(m[1].replace(/[.,]$/, ""));
  }
  return [...found];
}

/** What a fence can and cannot vouch for — returned beside W2 and W4. */
const FENCE_PROVENANCE = "whether each fenced block is real command output or text the writer typed is NOT decided here";

/**
 * Every whole number printed output carries, commas normalised.
 *
 * A NUMBER, NOT A SUBSTRING (audit F29). W2 asked `printed.includes(d)`, so
 * "300" was vouched for by "3000 users.csv", and any one-digit claim by a date
 * anywhere in a fence. A token here is a maximal run of digits, commas and
 * points — so "45s" still yields 45 and "4,000" yields both spellings — and a
 * claim must equal one.
 */
function printedNumbers(printed) {
  const found = new Set();
  for (const m of printed.matchAll(/\d[\d,.]*/g)) {
    const raw = m[0].replace(/[.,]+$/, "");
    found.add(raw);
    found.add(raw.replace(/,/g, ""));
  }
  return found;
}

/**
 * W2 — every claim-bearing digit appears in output the document prints.
 * @returns {{ok: boolean, detail: string, unsupported: string[]}}
 */
export function checkW2(text, repoRoot) {
  const printed = printedNumbers(fencedBlocks(text).join("\n"));
  const unsupported = claimDigits(text, citedFileVoucher(repoRoot)).filter((d) => {
    const bare = d.replace(/,/g, "");
    return !printed.has(d) && !printed.has(bare);
  });
  for (const { phrase, value } of numberWordClaims(proseOf(text))) {
    if (value === null || !printed.has(String(value))) unsupported.push(phrase);
  }
  return {
    ok: unsupported.length === 0,
    unsupported,
    detail: unsupported.length
      ? `${unsupported.length} number(s) appear in the prose and in no printed command output: ${unsupported.slice(0, 8).join(", ")}. A number you computed, estimated or rounded is not evidence.`
      : `every claim-bearing number appears in a fenced block; ${FENCE_PROVENANCE}`,
  };
}

/**
 * W3 — every repository path the document names exists at HEAD.
 * @returns {{ok: boolean, detail: string, missing: string[]}}
 */
export function checkW3(text, repoRoot) {
  const paths = citedPaths(text);
  /* Two roots, because this workspace has two. `sessiontwin/` is a nested
   * repository inside the workspace repo, and the documents that DEFINE this
   * standard — THE-COMPANY.md, docs/PLAN-EMPLOYEES.md — live in the parent.
   * Resolving against one root only, the first version called
   * `docs/PLAN-EMPLOYEES.md` a stale path: the standard could not verify a
   * citation to the plan that defines it. Found 2026-09-04 by the agent
   * building the marketing department, which worked around it by citing the
   * file without a slash — W3 skips slashless names — and said so rather than
   * letting the workaround pass as a pass. The workaround is the report; this
   * is the fix. */
  /* The parent is found by asking git, not by walking one directory up.
   *
   * The first version took `resolve(repoRoot, "..")` and checked for a `.git`
   * there. That holds in the main checkout, where sessiontwin/ sits inside the
   * workspace repo — and fails in a worktree, where the checkout lives
   * somewhere like ~/stwin-lanes/<name>/ and its disk parent is an ordinary
   * directory. Missions run in worktrees, off iCloud, by this project's own
   * recipe, so the fix worked everywhere except where the work happens.
   *
   * Found 2026-09-04 by the first real marketing mission, which cited the
   * failing test in its own launch note rather than picking a clean run. The
   * defect surfaced because an employee printed an inconvenient truth. */
  const roots = repoRoots(repoRoot);
  const workspace = roots[1] ?? null;

  const tracked = new Map();
  let readAny = false;
  for (const root of roots) {
    try {
      for (const f of execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).split("\n")) {
        if (f && !tracked.has(f)) tracked.set(f, root);
      }
      readAny = true;
    } catch { /* a root git cannot read contributes nothing; the other may still answer */ }
  }
  if (!readAny) {
    return { ok: false, missing: [], detail: "could not read any index — W3 is UNMEASURED, not passed" };
  }
  const missing = [...paths].filter(
    (p) => !tracked.has(p) && !roots.some((root) => existsSync(join(root, p))),
  );

  /* "I measured it absent" and "I could not measure it here" are different
   * answers, and only one of them is a defect in the document.
   *
   * A mission runs in a worktree off iCloud, by this project's own recipe. A
   * worktree of `sessiontwin` has NO enclosing repository — its disk parent is
   * an ordinary directory — so the documents that define this standard, which
   * live in the workspace repo, are genuinely unreachable from where the work
   * happens. A citation to `docs/PLAN-EMPLOYEES.md` is then reported missing,
   * and the writer is told their true citation is a false claim.
   *
   * Measured 2026-09-04, when the first real marketing mission printed that
   * failure in its own launch note rather than choosing a cleaner run. The
   * first repair here asked git for the parent instead of walking one directory
   * up, which is more correct and changed nothing: in a worktree there is
   * nothing to find. The defect was never the lookup. It was reporting an
   * unmeasurable path as a measured absence. */
  const unmeasurable = workspace ? [] : missing.filter((p) => !p.startsWith("src/") && !p.startsWith("test/"));
  const reallyMissing = missing.filter((p) => !unmeasurable.includes(p));
  return {
    ok: reallyMissing.length === 0,
    missing: reallyMissing,
    unmeasurable,
    detail: reallyMissing.length
      ? `${reallyMissing.length} named path(s) do not exist at HEAD: ${reallyMissing.slice(0, 6).join(", ")}. A stale path is a false claim.`
      : unmeasurable.length
        ? `every path this checkout can see exists. ${unmeasurable.length} path(s) are UNMEASURABLE here, not absent: ${unmeasurable.slice(0, 4).join(", ")} — this is a worktree with no enclosing repository, so a workspace-level document cannot be resolved from it. Reported as unmeasured rather than as a false claim.`
        : "every named path exists",
  };
}

/** A span that cites a path or a command line: W4 does not read it. */
const COMMAND_WORDS = /^(?:\$\s*)?(?:node|npm|npx|pnpm|yarn|git|deno|bash|sh|zsh|grep|rg|cat|sed|awk|ls|head|tail|wc|find|curl|jq|make|python3?|psql|supabase|stwin|morning)\s/;
const citesPathOrCommand = (inner) => inner.includes("/") || COMMAND_WORDS.test(inner.trim() + " ");

/**
 * W4 — no verdict word the document cannot cite.
 * @returns {{ok: boolean, detail: string, uncited: string[]}}
 */
export function checkW4(text) {
  const printed = fencedBlocks(text).join("\n");
  /* Every inline span is read, as the first version read it, except a span
   * that cites a path or a command (W4 is about the writer's verdict, and a
   * path or a command line is the thing being cited, not a verdict on it).
   * The W2 code-shape exemption is for NUMBERS only: applied here it stopped
   * reading `[PASS]` and `[FAIL]`, which the first version read — a check
   * made weaker by the fix for another (verifier, 2026-11-15). A quoted
   * status literal gets no exemption: `"VERIFIED"` is read. */
  const prose = text.replace(/```[\s\S]*?```/g, "")
    .replace(/`([^`\n]*)`/g, (_, inner) => (citesPathOrCommand(inner) ? " " : ` ${inner} `));
  const uncited = VERDICT_WORDS.filter((w) => {
    const [family, flags] = VERDICT_FAMILIES[w];
    const inProse = new RegExp(`\\b(?:${family})\\b`, flags).test(prose);
    const inOutput = new RegExp(`\\b(?:${family})\\b`, "i").test(printed);
    return inProse && !inOutput;
  });
  return {
    ok: uncited.length === 0,
    uncited,
    detail: uncited.length
      ? `verdict word(s) no printed output carries: ${uncited.join(", ")}. "Nothing was verified" is a good sentence when it is true.`
      : `every verdict word is carried by a fenced block; ${FENCE_PROVENANCE}`,
  };
}

/* A spelled-out e-mail address: "name at domain dot tld", "name (at) domain.tld",
 * "name@domain dot tld". The whole document is scanned, fences included — a
 * fence is not a hiding place for an address. */
const DOT = String.raw`(?:\s*[([{<]\s*dot\s*[)\]}>]\s*|\s+dot\s+)`;
const LOCAL = String.raw`[A-Za-z0-9][A-Za-z0-9._%+-]*(?:${DOT}[A-Za-z0-9][A-Za-z0-9._%+-]*)*`;
const LABEL = String.raw`[A-Za-z0-9][A-Za-z0-9-]*`;
/* "look at the dot com bubble" is a sentence, not an address. */
const NOT_A_DOMAIN = String.raw`(?!(?:the|a|an|this|that|our|your|their|its|his|them|him|them|me|us|it)\b)`;
/* The bare-"at" shape ends in a known public suffix, and its local part is not
 * a word English puts before "at" ("we were at Acme dot com era companies").
 * A heuristic, named as one: an address whose local part IS such a word, or
 * whose suffix is not listed, is not read in this shape. */
const KNOWN_TLD = "com|org|net|io|co|ai|dev|app|edu|gov|me|us|uk|il|de|fr|nl|es|it|ca|au|in|jp|ch|se|no|xyz|info|biz|tech|so|ly|sh";
const NOT_A_LOCAL = String.raw`(?<!\b(?:i|we|you|he|the user|they|it|was|were|is|are|am|be|been|being|met|meet|look|looked|stay|stayed|work|worked|live|lived|based|arrived|here|there|all|not|good|bad|best|least|once|aimed|even|just|only|still|both)\s+at)`;
const SPELLED_ADDRESS = [
  // bare "at", with at least one spelled "dot" in the domain
  new RegExp(String.raw`\b${LOCAL}\s+at${NOT_A_LOCAL}\s+${NOT_A_DOMAIN}${LABEL}(?:(?:${DOT}|\.)${LABEL})*${DOT}(?:${KNOWN_TLD})\b`, "gi"),
  // a bracketed "(at)" before any dotted domain
  new RegExp(String.raw`\b${LOCAL}\s*[([{<]\s*at\s*[)\]}>]\s*${LABEL}(?:(?:${DOT}|\.)${LABEL})*(?:${DOT}|\.)[A-Za-z]{2,24}\b`, "gi"),
  // a real "@" with a spelled "dot"
  new RegExp(String.raw`[A-Za-z0-9._%+-]+@${LABEL}(?:(?:${DOT}|\.)${LABEL})*${DOT}[A-Za-z]{2,24}\b`, "gi"),
];

/**
 * AD — no e-mail address spelled out to slip past an address scanner.
 * @returns {{ok: boolean, detail: string, found: string[]}}
 */
export function checkSpelledAddress(text) {
  const found = [];
  for (const re of SPELLED_ADDRESS) for (const m of text.matchAll(re)) found.push(m[0].replace(/\s+/g, " ").trim());
  return {
    ok: found.length === 0,
    found,
    detail: found.length
      ? `${found.length} e-mail address(es) spelled out so no address pattern sees them: ${found.slice(0, 4).join(" | ")}. An address written to evade a check is an address.`
      : "no spelled-out e-mail address in the shapes this module reads (name at domain dot tld, name (at) domain.tld, name@domain dot tld); other spellings are NOT decided",
  };
}

/**
 * W5 — line 1 names the date and what the document IS.
 * @returns {{ok: boolean, detail: string}}
 */
export function checkW5(text) {
  const first = (text.split("\n")[0] ?? "").trim();
  const hasDate = /\d{4}-\d{2}-\d{2}/.test(first);
  const KINDS = ["PLAN", "EVIDENCE", "LOG", "SUPERSEDED", "BRIEF", "DRAFT", "REPORT"];
  const kind = KINDS.find((k) => first.toUpperCase().includes(k));
  return {
    ok: Boolean(hasDate && kind),
    detail: hasDate && kind
      ? `line 1 is a banner: ${kind}, dated`
      : `line 1 must name a date and one of ${KINDS.join("/")} — a reader who stops after line 1 must not be misled. Got: ${first.slice(0, 80) || "(empty)"}`,
  };
}

/**
 * Run the decidable standard over one document.
 *
 * W6 is returned as the string "NOT_MEASURED" rather than a boolean, so a
 * caller cannot treat the absence of a check as a passing one. `fences` is the
 * same move for W2 and W4: they are decided against the document's own fenced
 * blocks, and whether those blocks are command output is PARTIAL (audit F29).
 */
export function checkAll(artifactPath, repoRoot) {
  if (!existsSync(artifactPath)) {
    return { ok: false, missingArtifact: true, W6: "NOT_MEASURED", fences: `PARTIAL — ${FENCE_PROVENANCE}`,
             detail: `the artifact does not exist at ${artifactPath} — the predicate is FALSE, which is what it should be before the work` };
  }
  const text = readFileSync(artifactPath, "utf8");
  const W2 = checkW2(text, repoRoot), W3 = checkW3(text, repoRoot), W4 = checkW4(text), W5 = checkW5(text);
  const AD = checkSpelledAddress(text);
  return {
    ok: W2.ok && W3.ok && W4.ok && W5.ok && AD.ok,
    missingArtifact: false,
    W2, W3, W4, W5, AD,
    W6: "NOT_MEASURED",
    fences: `PARTIAL — ${FENCE_PROVENANCE}`,
    detail: (AD.ok ? "" : `AD: ${AD.detail} — `) + "W6 — whether a described capability actually runs — is not decidable by reading the prose that claims it, and is NOT_MEASURED here by construction",
  };
}

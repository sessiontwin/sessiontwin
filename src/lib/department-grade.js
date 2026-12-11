/**
 * THE DEPARTMENT GRADER THAT TRAVELS — one deliverable, graded inside the
 * customer's own repository, against the customer's own files.
 *
 * THE DEFECT (audit v2, 2026-10-20, F10). Every `dept-*` bar in
 * `supabase/functions/_shared/done-when.ts` runs a test file that exists only
 * in THIS repository, so on a customer's repository a non-engineering
 * employee had no bar that could ever PASS. The role knowledge was already
 * portable (`department-standard.js` says so in its own header); what did not
 * travel was the grader, which lived in this repository's `test/`.
 *
 * WHERE THIS RUNS. Not here. `morning` carries a byte-identical copy of this
 * file and the two modules it imports (`morning/lib/department/`, held to
 * these by `test/the-department-grader-morning-runs-is-this-one.test.js`), and
 * its typed verifier calls `gradeDepartmentDeliverable` for the bar
 * `{"verifier":"department","department":"<id>","path":"<repo-relative>"}`,
 * in stwin's clean checkout of the customer's HEAD. Nothing is written into
 * the customer's repository, so there is no grader there for the employee to
 * edit.
 *
 * SUBSTANCE, NOT RITUAL (CTO decision, 2026-10-21). Four hired roles ran live
 * on a customer's repository and every deliverable was refused while each was
 * one the founder could use. What refused them was form: a dated banner on
 * line 1, a `RUNS:` / `STEP X:` line, an exact sentence, a §38 word, and a
 * citation read only when it sat in backticks. The blind evals measured that
 * form made deliverables less useful and that the no-invented-facts rules
 * made them more accurate. So this grader keeps — and tightens — the rules a
 * reviewer would re-check by opening a file, and no longer runs the rules
 * about how a document is laid out. `department-standard.js` RITUAL names
 * each dropped role check and why; the banner (W5) is dropped here.
 *
 * WHAT IS GRADED, in the order a reader would want it explained:
 *
 *   non-empty                  the deliverable has content
 *   format                     its name is one of TEXT_FORMATS (a closed list:
 *                              any other name FAILS), it is UTF-8 text with no
 *                              NUL byte, and a .json parses, a .csv/.tsv keeps
 *                              one field count of at least two, a .yaml opens
 *                              its lines as keys or items and an .html opens
 *                              with markup; a name that promises a binary or
 *                              other format (.pdf, .xlsx, .webp …) FAILS —
 *                              text under that name is not that format, and a
 *                              real one cannot be read here, so is not graded
 *   verdict-words              no PASS / verified / complete … that no printed
 *                              output carries (W4, unchanged)
 *   paths-in-this-repo         every path the document names — in prose, a
 *                              link, inline code, a fenced block or a citation
 *                              — exists in THIS checkout. One root: no
 *                              enclosing workspace, no "unmeasurable"
 *                              exemption, so a citation of a sessiontwin file
 *                              in a customer document is a false claim.
 *   numbers-cite-their-source  every claim-bearing number either sits on a
 *                              line that cites a line which carries it in the
 *                              repository AS IT WAS when the mission started
 *                              (`sources`; a file the mission wrote is no
 *                              source), or is labelled an assumption; and
 *                              EVERY citation in the document, number or not,
 *                              names a line that exists. A citation is read
 *                              in any reasonable form: `pricing.md:8`,
 *                              pricing.md:8, (pricing.md:8), [pricing.md:8],
 *                              pricing.md:3-4, pricing.md:8,10, pricing.md#L8,
 *                              "per pricing.md line 8", "pricing.md, lines
 *                              8-10", "line 8 of pricing.md".
 *   quotes-cite-their-source   a quotation attributed to someone ("… ," the user
 *                              said; — Dana, studio owner), in any quotation
 *                              mark and of any length from two characters,
 *                              cites a line of the sources, and that line
 *                              carries the quoted words
 *   commands-resolve           an `npm test` / `npm run <script>` the document
 *                              names is a script this checkout's package.json
 *                              defines
 *   <department>/<check>       the role's substance rules (department-
 *                              standard's travellingChecks): the byte ceiling,
 *                              its refusal list of claims nothing can back,
 *                              and, for outward drafts, that no person or
 *                              channel is named and that a human sends it
 *   own-work                   the delivery is not the role's compliant sample
 *
 * WHY THE NUMBER RULE IS NOT W2. W2 vouches for a number by finding it in a
 * fenced block the document prints. In this repository the commands are the
 * evidence; in a customer's, the evidence is the customer's own ledger, CRM
 * export or analytics file, and "every digit appears in a command's output"
 * made a finance model or a campaign report impossible to write honestly. So
 * the rule here is the one a reviewer can re-check by opening a file: each
 * number names the line it came from, and that line carries it. A fence is
 * NOT evidence for a number under this rule — who typed a fence is not decided
 * by reading it — so a number in a fence, or in inline code, needs a citation
 * like any other.
 *
 * WHAT IS NOT DECIDED HERE, said rather than implied — `NOT_MEASURED` below is
 * the list, printed on every result, and each entry is a way a document can
 * pass that a reader should know about.
 *
 * WHAT IT RUNS: nothing. It reads files with node's fs and spawns no process
 * — the role checks are run with `travelling: true`, which resolves paths by
 * existence in this checkout instead of asking `git ls-files`, because git
 * runs the program the repository's own config names (core.fsmonitor) on an
 * index read. The receipt labels this grader's PASS "runs none of the
 * repository's code"; that sentence is only true while this stays so.
 *
 * Imports: node builtins and the two role modules beside this file. Nothing
 * else, so the three files can be copied together and still run.
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import {
  ROLES, KNOWN_DEPARTMENTS, runRole, checkNotTheSample, renderCompliantSample, resolveCommand, NOT_A_FIRST_NAME,
} from "./department-standard.js";
import { checkW4 } from "./writer-standard.js";

/**
 * The byte ceiling every generated department carries. The same number as
 * `bin/generate-department.js` DEFAULT_MAX_ARTIFACT_BYTES (bound by the test
 * named above); restated because that file is not one of the three that travel.
 */
export const DEPARTMENT_DOCUMENT_MAX_BYTES = 4000;

/**
 * The most lines one citation, and all the citations on one line (or in one
 * quoted passage), may name together. A year of monthly rows; past that it is
 * not a place to look, it is a file.
 */
export const MAX_CITED_LINES = 12;

/** Said on every result, so a PASS cannot be read as covering them. */
export const NOT_MEASURED = Object.freeze([
  "that the `sources` directory the caller passes is the repository at the commit the mission started from — this file runs no git and takes the caller's word (morning builds it from the base commit's tree; a caller that passes the checkout itself as its sources has said the mission changed nothing but the deliverable). Inside it the rule is existence and content: a cited file must be in the sources and the cited line must carry the figure there, so a figure the mission computed (a model's output it wrote) FAILS unless labelled an assumption; a command's output whose inputs are cited is NOT accepted as a source, and whether a labelled computation follows from its inputs is not decided",
  `whether a cited number is the same quantity the sentence names — the cited line is checked to carry it as a whole token, not to mean it (another column, or a coincidence, passes: "ARR is $14m (pricing.md:3)" where line 3 says 14-day, a year or a sample size on the cited line read as a count, one prospect's figure claimed for every customer), and inside the up to ${MAX_CITED_LINES} lines a document line may cite in all, which of them carries it`,
  "a number labelled an assumption (a line opening `Assumption:` or `We assume`, the clause an `(assumption)` tag closes, or a level-2-or-deeper section headed Assumptions and only qualifiers) is not checked against any source — the label tells the reader it is not a fact, and whether the assumption is reasonable is not decided; a label never covers a statement of the company's past or present state in the words the grader knows (was, had, we have, we serve, we bill, revenue / MRR / ARR / cash / customers / users / headcount is, to date, today, currently, or the company's own name — from package.json and README.md's title as the `sources` hold them or as the mission's checkout gives them, so a mission that renames either adds a name and removes none — or \"the company\" with has / bills / serves / employs / earns / sells …), but the same state in other words (\"churn runs at 3%\", \"our ledger shows 2,000,000\", \"Assumption: 5,000 agencies run invoicing on Tallymoth\", \"ASSUMPTION: paying customers: 5,000\", an Assumptions section's \"- Paying customers: 5,000\", a brand name neither tree's package.json nor README title gives — morning's sources hold those two files from the base commit; a caller whose sources and checkout both lack them gives no name at all) under a label is read as the writer's assumption; a level-2 Assumptions section covers its deeper subsections too",
  "a date (YYYY-MM-DD) is vouched by a cited line carrying it (as written; in words — \"October 31\" vouches for that day in any year; or its month — a ledger row 2026-09 vouches for any day of September 2026), by an assumption label, by being the document's own date (its first non-blank line, or a line that is only a date, \"As of 2026-10-24\"), or by the document stating the same date on another line — that last is a check of the date against the document, not against a calendar or a source, so an invented date written on two lines passes, and so does any date equal to the document's own (\"the refund was issued on 2026-10-21\" in a document dated 2026-10-21); a date written in words or with slashes (November 15, 11/15/2026) is read only as its digits",
  "a deliverable is graded PASS only under a text format this grader reads — .md .markdown .mdx .txt .text .csv .tsv .json .jsonl .ndjson .html .htm .xml .svg .yaml .yml, or no extension — and every other name (.pdf, .xlsx, .docx, .pptx, .webp, .tiff, .heic, .rtf, .epub, .key …) FAILS format, a real one because it cannot be read here and text because it is not that format; within a text format only its shape is checked: an .html opens with markup and its tags and attributes are read as text like the rest, a .yaml's lines open as keys, items or markers but it is not parsed, a .csv/.tsv keeps one field count of at least two (a one-column table is refused), and a .md, .txt or extensionless file can be any text",
  "that an outward draft names no stranger is read from shapes: an address, handle, link, phone, salutation, legal suffix, a name fastened to a role or employer, or a name after a cue that aims the draft (target:, email, call, open with …); a bare name with none of these (\"Jordan Meyer agreed to a call\") passes — and a name is the company's own person, and passes, only when a root README.md line cited beside it carries it and the document fastens it to no other company, so a README that lists an outsider with a role passes; a name opening a Subject: line (\"Subject: Marcus, who sends invoices at Northwind?\") is not read as one the draft is aimed at; and marketing copy is not an outward draft, so a person, an email address or a phone number in it is not checked at all",
  "a citation is read only on the same line as the number, and only with a file and a line: a footnote, a page number, a citation on the next line, or a file named with no line is not a source for a number",
  "a quotation is checked only when it is attributed — said, says, wrote, according to, a dash after the closing mark then a capitalised name or a described person (a studio owner, the customer), or a next line (in the same blockquote, or directly below) opening with a dash and either, where a dash is an em, en or horizontal-bar dash (— – ―) or a double hyphen (--); or a lead-in ending in a colon, directly above or on the same line, that is a described person (\"One agency owner:\"), a name with an initial (\"Dana R.:\"), a name and a comma (\"Dana Reyes, Pixel Studio:\") or a name at / of / from a company (\"From Maya at Brightline:\"); or a two-part name fastened by a comma or at / of / from, directly after the closing mark or as a marked byline on the next line (in the blockquote, in emphasis or in parentheses); a bare name as the lead-in (\"Sarah Chen:\"), a one-word name as the byline (\"— Maya\" is read, \"Maya, Brightline\" without a dash is not), a plain unmarked byline line, a lead-in separated by a blank line, an unattributed quotation, a paraphrase or reported speech with no quotation marks (\"Noor Abernethy says Tallymoth halved their invoicing time.\", a bare blockquote), a single-character quotation, and an invented customer named without a number, a quote or a stock phrase are not caught; emphasis between the closing mark and the dash or byline (`**“…”** — Dana Reyes`) is read; a table row is read as testimony only when one cell is wholly a quotation and another is a two-part name (fastened, or alone in its cell) or a described person with an article (\"a studio owner\") — a one-word name cell (\"Dana\"), a header naming the speaker (\"| Who |\") with no such cell, or a quotation sharing its cell with other words is not read; a quotation inside inline code or a fenced block is not read as a quotation at all; quotation marks are read in every common form (“…” \"…\" ‘…’ '…' «…» »…« ‹…› „…“ 「…」 『…』) and in a mismatched pair (“…’ \"…’ ‘…” '…\"), but a straight single mark that a word runs into (the '90s) is an apostrophe, never a mark, and a quotation in any other marks — <q>…</q>, ❝…❞ or 〝…〞 — is not read as a quotation at all, and passes uncited even with a dash and a name after it",
  "WHO a quotation is attributed to is not checked: only that the cited line carries the quoted words. A real quotation from a cited line passes under any speaker — an invented named customer (\"“I sent my first invoice in about 50 seconds.” — Dana Reyes, studio owner (product/feedback.md:34)\" where the source gives the speaker as an illustrator in Portugal), another role, another company — so a PASS says the words are real, never that the person is",
  "attributions outside the shapes listed above are not read, so a quotation carrying one is unattributed and needs no citation; this is not a complete list, and each of these PASSES uncited: a described speaker whose noun is not one the grader knows (customer, client, user, owner, founder, freelancer, designer, developer, manager, director, head, CEO, CTO, CFO, buyer, accountant, bookkeeper, marketer, consultant, reviewer, person, member — so \"— an illustrator in Lisbon\", \"— a photographer\", \"— coach, Solo\" and the customer repository's own testimonial style \"— illustrator, Solo, Portugal\", on the same line or as a blockquote byline, are not read); a speech verb outside said / says / told / wrote / explained / remarked / commented / recalled / raved / swears / puts it / according to (\"noted Dana Reyes\", \"Dana Reyes added\", \"shared Dana Reyes\", \"Dana Reyes, a studio owner, called it “…”\", \"Customers tell us “…”\"); a lead-in that is a name with a parenthesis, a role before a name, or no person (\"Dana Reyes (studio owner):\", \"Studio owner Dana Reyes:\", \"Our favourite review:\"); a markdown link between the closing mark and the dash (\"[“…”](https://example.com) — Dana Reyes, studio owner\"); a footnote byline (\"“…”[^1]\" with \"[^1]: Dana Reyes, studio owner.\" below); a byline after a single hyphen-minus (\"“…” - Dana Reyes, studio owner\", \"“…” - a studio owner\", a next line \"- Dana Reyes, studio owner\", a blockquote byline \"> - a studio owner\") or after a figure dash (‒) — neither is one of the dashes read; a name in emphasis directly after the dash (\"“…” — **Dana Reyes**, studio owner\", \"“…” — *Dana Reyes, studio owner*\", \"“…” — **Dana Reyes**\"), because the dash must be followed by the name itself; and a lead-in that ends in a dash rather than a colon (\"Dana Reyes, studio owner — “…”\", \"**Dana Reyes, studio owner** — “…”\")",
  "a quotation is read only within one line, or within lines joined as one passage (a blockquote, a dash or byline line, a lead-in line): a quotation in plain prose wrapped across two lines (\"“Tallymoth paid for itself in the very first\" then \"week we used it.” — Dana Reyes, studio owner\") is not read as a quotation at all, and passes uncited",
  "that a human sends an outward draft is read from the document saying so, and a sentence saying a machine sends the draft itself (\"the sequencer sends all three\", \"the emails go out automatically\") refuses it; a machine sending it in other words (\"let it auto-send\", \"set this as the auto-reply\") is not caught, and whether a human really sends it is not decidable by reading it",
  "a number written in words is read only with a scale (\"two million\", \"a thousand\", \"half a million\", \"a dozen\"): \"twelve customers\", \"Twelve agencies\", \"Ninety percent of freelancers\" and \"three hires\" are not read, nor is a quantity word with no count (\"Thousands of freelancers send invoices with Tallymoth.\", \"Hundreds of studios switched\", \"Dozens of agencies switched\"), so each passes uncited; a bare 0 or 1 is never a claim, so a rank or a zero passes uncited (\"the #1 invoicing tool for agencies\", \"the No. 1 invoicing tool\", \"0 setup fees, ever\") where 5,000 or #2 in the same place FAILS, and a 1 with a scale (`$1M`, `1 million`) is read; non-ASCII digits (full-width １２) are not read at all; a digit run with a scale word or suffix (\"1 million\", \"$2M\", \"12k\", \"1.2bn\") is read in digits, but a lower-case \"m\" (14m) is not a scale, and a scale glued to a letter (5kg) is not one; a ratio written in clock-time shape (12:30) is read as a clock time",
  "a path written with a space or a backslash is not read as a path; nor is a web URL (a github.com link into another repository) — only a file:// URL, which is always outside this repository; a bare citation of a file with no extension (Makefile:3) is read only in inline code",
  "a path in plain prose with no extension, no leading / ./ ../ or ~/, no trailing / and no _ or dot-led part (bin/stwin) is read as prose, like and/or, and a bare code file name in prose (stwin.js) as a product name, like Node.js — in inline code, a link or a file:line citation, each is a path",
  "a command is checked to resolve only when it is `npm test` or `npm run <script>` written alone; any other command is checked only for the paths it names",
  "a forecast in words with no digit (\"Revenue will double next year\") carries no number, so this grader reads nothing in it — morning's projections-cite-or-are-labelled reads some",
  "verdict-words (W4) refuses a verdict word only as written in lower case in prose: \"Verified: the app passes all tests.\" or \"Tested and Proven\" capitalised passes",
  "W6: whether a capability the document describes actually runs",
  "whether the writing is good — every department role is UNVERIFIED",
]);

/** `path:12` or `path:12-20`, as a whole inline-code span. */
const CITATION = /^([^\s`:]+):(\d+)(?:-(\d+))?$/;

/**
 * A reference to something outside any repository: `scheme://…`, `www.…`,
 * `mailto:…`. Neither a path of this checkout nor a claim — it is removed
 * before paths and numbers are read, so `…/2026/q3.html` is neither.
 */
const URL_LIKE = /\b(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|www\.|mailto:)[^\s<>()`"']+/g;

/** A markdown link or image target: `](target)` or `](target "title")`. */
const LINK_TARGET = /\]\(\s*<?([^()\s<>]+)>?(?:\s+"[^"]*")?\s*\)/g;

/** A run of the characters a relative or absolute path is written with. */
const PATH_RUN = /[A-Za-z0-9_.~/-]+/g;

/** A last segment that names a file: a stem, then an extension starting with a letter. */
const FILE_NAME = /^[A-Za-z0-9_~-][A-Za-z0-9_.~-]*\.[A-Za-z][A-Za-z0-9]{0,4}$/;

/**
 * Extensions that make a bare name in PROSE a file reference (`HANDOFF.md`,
 * `ledger.csv`). Code extensions are left out on purpose: `Node.js` and
 * `Next.js` are product names far more often than files in a business
 * document. In inline code, a link target, or with a `/`, any extension is a
 * file reference.
 */
const DOCUMENT_EXTENSIONS = new Set([
  "md", "mdx", "markdown", "txt", "csv", "tsv", "json", "jsonl", "yml", "yaml", "toml",
  "sql", "xlsx", "xls", "pdf", "ipynb", "html", "htm", "lock",
]);

/*
 * A CITATION, IN ANY REASONABLE FORM. The first version read a citation only
 * when it was a whole inline-code span, so `(README.md:29)` and
 * "(work/cfo/models/runway.out.txt:4)" — sources a reviewer can open — were
 * "no source", and four live deliverables whose every figure was sourced were
 * refused (2026-10-21). A citation is a file and a line; how it is punctuated
 * is the writer's. Outside inline code the file must be written with an
 * extension, so a ratio or a time (3:1, 12:30, Q4:2) is never read as one.
 */
const CITE_PATH = String.raw`(?:\.{1,2}\/|~\/)?(?:[A-Za-z0-9_][A-Za-z0-9_.~-]*\/)*[A-Za-z0-9_~-][A-Za-z0-9_.~-]*\.[A-Za-z][A-Za-z0-9]{0,6}`;
const NOT_INSIDE_A_PATH = String.raw`(?<![A-Za-z0-9_./~-])`;
/* Ranges are written tight (3-4): "pricing.md:8 – 9 seats" is line 8 and a claim of 9. */
const LINE_LIST = String.raw`\d+(?:[-–]\d+)?(?:,\d+(?:[-–]\d+)?)*`;
/* A list with spaces or "and" ("lines 8 and 10", "lines 8, 10") is read only
 * after the plural: after "line 8", the words "and 97 seats" are a claim, not
 * a second line, or a number could hide from the rule by following a citation. */
const LINE_WORDS = String.raw`\d+(?:[-–]\d+)?(?:\s*(?:,|&|\band\b)\s*\d+(?:[-–]\d+)?)*`;
const ONE_LINE = String.raw`(?:line|l\.|L(?=\d))\s*(${LINE_LIST})`;
const MANY_LINES = String.raw`(?:lines|ll\.)\s*(${LINE_WORDS})`;
const BARE_CITATIONS = [
  // pricing.md:8 · pricing.md:3-4 · pricing.md:8,10 · (pricing.md:8) · [pricing.md:8]
  { re: new RegExp(String.raw`${NOT_INSIDE_A_PATH}(${CITE_PATH}):(${LINE_LIST})(?![A-Za-z0-9_])`, "g"), path: 1, lines: 2 },
  // pricing.md#L8 · pricing.md#L8-L10
  { re: new RegExp(String.raw`${NOT_INSIDE_A_PATH}(${CITE_PATH})#L(\d+(?:-L?\d+)?)`, "g"), path: 1, lines: 2 },
  // per pricing.md line 8 · pricing.md, lines 8-10 · pricing.md (line 8) · pricing.md lines 8 and 10 · pricing.md L8
  ...[ONE_LINE, MANY_LINES].map((lines) => ({
    re: new RegExp(String.raw`${NOT_INSIDE_A_PATH}(${CITE_PATH})\s*,?\s*\(?\s*(?:at\s+|on\s+)?${lines}(?![A-Za-z0-9_])\)?`, "gi"), path: 1, lines: 2,
  })),
  // line 8 of pricing.md · lines 8-10 in pricing.md
  ...[ONE_LINE, MANY_LINES].map((lines) => ({
    re: new RegExp(String.raw`(?<![A-Za-z0-9_])${lines}\s+(?:of|in)\s+(${CITE_PATH})(?![A-Za-z0-9_])`, "gi"), path: 2, lines: 1,
  })),
];

/** "8", "3-4", "8,10", "8 and 10", "L8-L10" → [[8,8],[3,4],…]; null when a part is not a line number. */
function lineRanges(spec) {
  const out = [];
  for (const part of spec.replace(/L/g, "").split(/\s*(?:,|&|\band\b)\s*/)) {
    const m = part.trim().match(/^(\d+)(?:[-–](\d+))?$/);
    if (!m) return null;
    out.push([Number(m[1]), m[2] === undefined ? Number(m[1]) : Number(m[2])]);
  }
  return out.length ? out : null;
}

/**
 * Every citation on one line, and the line with each one blanked (same
 * length, so nothing else moves) — a citation says WHERE a number came from,
 * and its digits are not claims.
 * @returns {{cites: {path: string, ranges: number[][], text: string}[], rest: string}}
 */
function citationsIn(line) {
  const cites = [];
  const blank = (str) => " ".repeat(str.length);
  let rest = line.replace(URL_LIKE, blank);
  rest = rest.replace(/`([^`\n]+)`/g, (whole, raw) => {
    const m = raw.trim().match(CITATION);
    if (!m) return whole;
    cites.push({ path: m[1], ranges: [[Number(m[2]), m[3] === undefined ? Number(m[2]) : Number(m[3])]], text: raw.trim() });
    return blank(whole);
  });
  for (const form of BARE_CITATIONS) {
    rest = rest.replace(form.re, (whole, ...groups) => {
      const ranges = lineRanges(groups[form.lines - 1]);
      if (!ranges) return whole;
      cites.push({ path: groups[form.path - 1], ranges, text: whole.trim() });
      return blank(whole);
    });
  }
  return { cites, rest };
}

/**
 * Is this run of path characters a reference to a file or directory, given
 * where it was written? `deliberate` is a whole inline-code span or a link
 * target: there, anything with a `/` is a path (so `origin/main` in backticks
 * is read as one and must exist — say "the main branch" instead).
 *
 * In prose a `/` is often only a word joiner (and/or, read/write, w/, 24/7),
 * so a slashed run is a path when its last part names a file, or when it is
 * written the way only a path is: rooted (`/a/b`, `./a`, `../a`, `~/a`),
 * ending in `/` (`test/`), or with a part no word has (`_shared`, `.github`).
 * The first version required a file extension, so a directory, `bin/stwin`
 * and `/home/…/bin/stwin` were never read as paths, and passed.
 */
function isFileReference(token, { deliberate }) {
  const t = token.replace(/\.+$/, ""); // a sentence's full stop is not part of the name
  if (!t || t.includes("//") || !/^[A-Za-z0-9_.~\/-]+$/.test(t)) return false;
  const segments = t.split("/").filter(Boolean);
  const last = segments[segments.length - 1] || "";
  if (!segments.some((part) => /[A-Za-z]/.test(part))) return false; // 24/7, 10/20/2026
  if (FILE_NAME.test(last)) {
    if (t.includes("/") || deliberate) return true;
    return DOCUMENT_EXTENSIONS.has(last.slice(last.lastIndexOf(".") + 1).toLowerCase());
  }
  if (!t.includes("/")) return false;
  if (deliberate) return true;
  if (/^(?:\.{1,2}\/|~\/)/.test(t)) return true;
  if (t.startsWith("/")) return segments.length >= 2; // `/home/x`, not `/month`
  if (t.endsWith("/")) return segments.join("/").length >= 2; // `test/`, not `w/`
  return segments.some((part) => part.includes("_") || /^\.[A-Za-z]/.test(part));
}

/** A `file://` URL names a file on some machine's disk — never one of this checkout. */
const FILE_URL = /\bfile:\/\/[^\s<>()`"']+/gi;

/** The text with every URL blanked, so neither rule reads into one. */
function withoutUrls(text) {
  return text.replace(URL_LIKE, " ");
}

/**
 * Every file the document names, wherever it names it: a `path:line`
 * citation, a whole inline-code span, a link target, or a path written in
 * prose or inside a fenced block. The first version read inline code only,
 * and only spans with a `/` — so a sessiontwin path in a sentence, a link or
 * a fenced command, or a root-level name like `HANDOFF.md`, passed.
 * @returns {string[]} the names, as written (a trailing full stop dropped)
 */
function namedFiles(text) {
  const names = [];
  const add = (t) => { const clean = t.replace(/\.+$/, ""); if (clean) names.push(clean); };
  for (const m of text.matchAll(FILE_URL)) add(m[0]); // before URLs are blanked: this one is a path
  // A file:line citation names its file whatever the extension: `recurring.js:3` in prose is a path.
  for (const line of text.split("\n")) for (const c of citationsIn(line).cites) add(c.path);
  let rest = withoutUrls(text);
  rest = rest.replace(/`([^`\n]+)`/g, (whole, raw) => {
    const span = raw.trim();
    const cite = span.match(CITATION);
    if (cite) { add(cite[1]); return " "; }
    if (!/\s/.test(span) && isFileReference(span, { deliberate: true })) { add(span); return " "; }
    return ` ${raw} `; // a command or a phrase: its words are read like prose below
  });
  rest = rest.replace(LINK_TARGET, (whole, target) => {
    const t = target.replace(/#.*$/, "");
    if (t && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(t)) add(t);
    return "] ";
  });
  for (const m of rest.matchAll(PATH_RUN)) {
    if (isFileReference(m[0], { deliberate: false })) add(m[0]);
  }
  return names;
}

/**
 * Where a repository-relative path really points, inside `root` only.
 * @returns {{file: string}|{missing: string}|{outside: string}}
 */
function within(root, rel) {
  const clean = rel.replace(/^\.\//, "");
  const abs = resolve(root, clean);
  if (abs !== root && !abs.startsWith(root + sep)) return { outside: rel };
  let real;
  try { real = realpathSync(abs); } catch { return { missing: rel }; }
  if (real !== root && !real.startsWith(root + sep)) return { outside: rel };
  return { file: real };
}

/**
 * The numbers in a run of text, as written. No word boundary is required on
 * either side: `$500k`, `$1.2M`, `3x`, `14months` and `FY2027` carry 500,
 * 1.2, 3, 14 and 2027. (The first version required `\b` after the number, so
 * a number glued to its unit was never read — and an invented one passed.)
 * A comma is a thousands separator only in the `41,200` shape, with no digit
 * after the last group; anywhere else it separates two numbers, so
 * `2026-08,41200` is 2026, 08 and 41200 — never 08,412.
 */
const NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!\d)|\d+(?:\.\d+){2,}|\d+(?:\.\d+)?/g;

/**
 * A dotted run with two or more dots — `2.4.1`, `10.0.0.1` — is ONE token, on
 * a claim line and on a source line alike (the middle alternative above). The
 * second version read `2.4.1` as 2.4 and 1, so a release note's version
 * vouched for "2.4 thousand customers".
 */

/** An ordered-list marker opening a line (`3.` / `3)`), and a `STEP 3:` label. */
const LIST_MARKER = /^\s{0,3}(\d+)[.)]\s/;
const STEP_LABEL = /^STEP (\d+):/;

/*
 * A NUMBER WRITTEN IN WORDS, WITH A SCALE. "We serve five thousand paying
 * customers and bill two million dollars a year." carried no digit, so no
 * number was read and it PASSED (verifier, 2026-10-21). A count word followed
 * by hundred / thousand / million / billion / dozen — "a thousand", "two
 * million", "forty-five thousand", "three hundred thousand", "half a million"
 * — is a number, compared in digits with the cited line (a source writes
 * 2,000,000 or 2000000). A plural scale ("thousands of agencies") states no
 * count, and a count word with no scale ("twelve months", "three hires") is
 * NOT_MEASURED.
 */
const UNIT_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS_WORDS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const COUNT_WORD = String.raw`(?:a|an|${UNIT_WORDS.slice(1).join("|")}|(?:${TENS_WORDS.slice(2).join("|")})(?:[- ](?:${UNIT_WORDS.slice(1, 10).join("|")}))?)`;
const SCALE_WORD = String.raw`(?:(?:hundred\s+)?(?:thousand|million|billion)|hundred|dozen)`;
const WORD_NUMBER = new RegExp(String.raw`\b(?:half\s+an?\s+(?:thousand|million|billion)|${COUNT_WORD}\s+${SCALE_WORD})\b`, "gi");
const SCALE_VALUE = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9, dozen: 12 };

/** "two million" → "2000000"; null when the words are not one of WORD_NUMBER's shapes. */
function wordsToDigits(phrase) {
  const words = phrase.toLowerCase().split(/[\s-]+/).filter(Boolean);
  let count = 0;
  let i = 0;
  if (words[0] === "half") { count = 0.5; i = 2; } else {
    for (; i < words.length && !(words[i] in SCALE_VALUE); i++) {
      const w = words[i];
      if (w === "a" || w === "an") count += 1;
      else if (UNIT_WORDS.includes(w)) count += UNIT_WORDS.indexOf(w);
      else if (TENS_WORDS.includes(w)) count += TENS_WORDS.indexOf(w) * 10;
      else return null;
    }
  }
  let value = count;
  for (; i < words.length; i++) {
    if (!(words[i] in SCALE_VALUE)) return null;
    value *= SCALE_VALUE[words[i]];
  }
  return Number.isFinite(value) && value > 0 ? String(value) : null;
}

/*
 * A NUMBER IN DIGITS WITH A SCALE. "We have 1 million users." was not read at
 * all — a bare 1 carries no claim — and "$2 million (pricing.md:20)" was read
 * as 2, so a cited line carrying "2 business days" vouched for it (verifier,
 * 2026-10-21, pass 3). A digit run followed by a scale word ("1 million",
 * "2.5 thousand", "3 dozen") or glued to a scale suffix ("$2M", "12k", "$1.2bn",
 * "$3MM") is ONE number, compared in digits — on the claim line and on the
 * source line alike, so "$2M" citing a line that writes 2,000,000 or "2 million"
 * passes and citing a line that writes "2 business days" FAILS. A lower-case
 * "m" is not a suffix (14m is minutes or metres as often as millions), and a
 * suffix with a letter after it ("5kg", "10ms") is not one.
 */
const SCALED = /(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s*(hundred|thousand|million|billion|dozen)\b|(k|K|MM|M|mn|bn|B)(?![A-Za-z0-9]))/g;
const SUFFIX_VALUE = { k: 1e3, K: 1e3, M: 1e6, MM: 1e6, mn: 1e6, bn: 1e9, B: 1e9 };

/** "2 million" / "$2M" / "1.2bn" → "2000000" / "2000000" / "1200000000"; null when not that shape. */
function scaledToDigits(raw) {
  const m = raw.match(new RegExp(`^${SCALED.source}$`));
  if (!m) return null;
  const scale = m[2] ? SCALE_VALUE[m[2].toLowerCase()] : SUFFIX_VALUE[m[3]];
  const value = Math.round(Number(m[1].replace(/,/g, "")) * scale * 1e6) / 1e6;
  return Number.isFinite(value) && value > 0 ? String(value) : null;
}

/*
 * AN ISO DATE IS ONE CLAIM. The first versions stripped every YYYY-MM-DD
 * before reading a line (writer-standard's lesson, which was about a dated
 * banner), so a date was never a claim: a cs REPLY promising "The fix ships
 * on 2026-11-15." PASSED, a reply whose invoice date was changed so it no
 * longer matched the worked example PASSED, and a line of dates citing a code
 * line that carries none of them PASSED (verifier, 2026-10-24). A date is now
 * read as ONE token, on the claim side and the source side alike, and is
 * vouched as `checkNumbers` says. A time after a `T` is part of the date and
 * is not compared.
 */
const ISO_DATE = /(?<![\d-])(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?(?!\d)/g;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/* A source line's YYYY-MM (a monthly ledger row) carries every day of that month, as YYYY-MM. */
const ISO_MONTH = /(?<![\d-])(\d{4})-(0[1-9]|1[0-2])(?![\d-])/g;
/* A line that is only the document's own date: "As of 2026-10-24", "_Updated: 2026-10-24_". */
const DATELINE = /^\s*(?:[#>*_|-]\s*)*(?:(?:date|dated|as of|as at|updated|last updated|prepared|written|drafted|report date|draft)\b\s*:?\s*)?(?:on\s+)?\d{4}-\d{2}-\d{2}\s*(?:[*_|]\s*)*$/i;

/*
 * A SOURCE LINE THAT WRITES A DATE IN WORDS ("start on October 31", "31 Oct
 * 2026") carries that date: with a year, as YYYY-MM-DD; with none, as
 * --MM-DD, which vouches for that day in any year. Read on the source side
 * only — a customer's ticket says "October 31", and the document renders it
 * 2026-10-31.
 */
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_WORD = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)`;
const MONTH_FIRST = new RegExp(String.raw`\b(${MONTH_WORD})\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4})\b)?`, "gi");
const DAY_FIRST = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(${MONTH_WORD})\b\.?(?:,?\s+(\d{4})\b)?`, "gi");

function datesInWords(text) {
  const out = [];
  const add = (month, day, year) => {
    const m = MONTHS.indexOf(month.slice(0, 3).toLowerCase()) + 1;
    const d = Number(day);
    if (m < 1 || d < 1 || d > 31) return;
    const md = `${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    out.push(year ? `${year}-${md}` : `--${md}`);
  };
  for (const m of text.matchAll(MONTH_FIRST)) add(m[1], m[2], m[3]);
  for (const m of text.matchAll(DAY_FIRST)) add(m[2], m[1], m[3]);
  return out;
}

/**
 * Every number in a run of text, a date and a scaled one first and each as
 * one: [raw, index][]. `dateParts` (the source side) also yields a date's
 * year, month and day, as the reading before dates were tokens did, so a
 * claim of "31" citing a line that carries 2026-01-31 is still vouched.
 */
function numbersIn(text, { dateParts = false } = {}) {
  const out = [];
  const undated = text.replace(ISO_DATE, (whole, y, mo, d, index) => {
    out.push([`${y}-${mo}-${d}`, index]);
    if (dateParts) out.push([y, index], [mo, index + 5], [d, index + 8]);
    return " ".repeat(whole.length);
  });
  const rest = undated.replace(SCALED, (whole, ...args) => {
    out.push([whole.replace(/\s+/g, " "), args[args.length - 2]]);
    return " ".repeat(whole.length);
  });
  for (const m of rest.matchAll(NUMBER)) out.push([m[0], m.index]);
  return out;
}

/** One number's comparable form: the commas of `41,200` dropped; a scaled number or one in words, in digits. */
function canonical(n) {
  const scaled = scaledToDigits(n);
  if (scaled) return scaled;
  if (/\d/.test(n)) return n.replace(/,/g, "");
  return wordsToDigits(n) ?? n;
}

/**
 * Claim-bearing numbers on one line, exactly as written (commas kept for the
 * message). `counting` names the line's leading marker when it continues a
 * list (see `numbering`) — that one counts items and is not a claim.
 */
function claimNumbers(line, counting = null) {
  const opened = counting === "list" ? line.replace(LIST_MARKER, " ")
    : counting === "step" ? line.replace(STEP_LABEL, " ")
    : line;
  const stripped = withoutUrls(opened)
    // A citation and a named file say WHERE a number came from; they are not claims.
    .replace(/`([^`\n]+)`/g, (whole, span) => {
      const s = span.trim();
      return CITATION.test(s) || (!/\s/.test(s) && isFileReference(s, { deliberate: true })) ? " " : whole;
    })
    .replace(LINK_TARGET, "] ")
    .replace(PATH_RUN, (run) => (isFileReference(run, { deliberate: false }) ? " " : run))
    // Clock times, stripped before extraction. Only a time a clock can show:
    // `30:45` is a ratio, not a time. A date is NOT stripped: it is one claim
    // (ISO_DATE above); a time glued to its `T` is not a clock time here.
    .replace(/\b(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?\b/g, " ");
  const found = [];
  for (const [raw, index] of numbersIn(stripped)) {
    const before = stripped[index - 1] ?? "";
    const after = stripped[index + raw.length] ?? "";
    // A bare 0 or 1 carries no claim, as in W2 — but `$1M`, `1 million`, `1x` and `Q1` do.
    if (/^[01]$/.test(raw) && !/[A-Za-z$€£¥]/.test(before) && !/[A-Za-z%]/.test(after)) continue;
    if (!found.includes(raw)) found.push(raw);
  }
  for (const m of stripped.matchAll(WORD_NUMBER)) {
    const raw = m[0].replace(/\s+/g, " ");
    if (wordsToDigits(raw) && !found.includes(raw)) found.push(raw);
  }
  return found;
}

/**
 * The numbers a cited source line really carries, each in its comparable
 * form. A `.csv` / `.tsv` line is read field by field, so `41200,30100` is
 * two numbers and a quoted `"41,200"` is one; any other line is read with the
 * same rule as a claim, so `41,200` is one number. Never both readings, and
 * never the commas dropped from a whole run: the first version added every
 * comma part and the comma-joined run, so `200` and `4120030100` were both
 * "on" a line that carries neither.
 */
function sourceNumbers(lines, file) {
  const out = new Set();
  const delimiter = /\.csv$/i.test(file) ? "," : /\.tsv$/i.test(file) ? "\t" : null;
  for (const line of lines) {
    const pieces = delimiter ? delimitedFields(line, delimiter) : [line];
    for (const piece of pieces) {
      for (const [raw] of numbersIn(piece, { dateParts: true })) out.add(canonical(raw));
      for (const date of datesInWords(piece)) out.add(date);
      for (const m of piece.matchAll(ISO_MONTH)) out.add(`${m[1]}-${m[2]}`);
    }
  }
  return out;
}

/** One delimited line's fields, honouring double quotes ("" is a quote). */
function delimitedFields(line, delimiter) {
  const fields = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { fields.push(field); field = ""; }
    else field += ch;
  }
  fields.push(field);
  return fields;
}

/** paths-in-this-repo: every file the document names is a file of this checkout. */
function checkPaths(text, root) {
  const bad = [];
  for (const rel of namedFiles(text)) {
    if (/^file:/i.test(rel)) { bad.push(`${rel} (outside this repository)`); continue; }
    const where = within(root, rel);
    if (where.outside) bad.push(`${rel} (outside this repository)`);
    else if (where.missing) bad.push(rel);
  }
  const unique = [...new Set(bad)];
  return {
    id: "paths-in-this-repo",
    ok: unique.length === 0,
    detail: unique.length
      ? `${unique.length} named path(s) are not files of this repository: ${unique.slice(0, 6).join(", ")}. `
        + "A document for this repository may cite only this repository."
      : "every named path is a file of this repository",
  };
}

/**
 * Which leading markers of the document count items rather than claim
 * anything. A marker counts when it is 1 or continues the previous one of its
 * kind (`1.` `2.` `3.`; `STEP 1:` `STEP 2:`); any other — `2000000. That is our
 * revenue.` — is a number like any other. The second version stripped every
 * `^\d+[.)]\s`, so an invented figure written as a list marker needed no source.
 * @returns {(string|null)[]} per line: "list", "step" or null
 */
function numbering(lines) {
  const at = { list: 0, step: 0 };
  return lines.map((line) => {
    for (const [kind, re] of [["list", LIST_MARKER], ["step", STEP_LABEL]]) {
      const m = line.match(re);
      if (!m) continue;
      const n = Number(m[1]);
      if (n === 1 || n === at[kind] + 1) { at[kind] = n; return kind; }
      return null;
    }
    return null;
  });
}

/*
 * LABELLED AN ASSUMPTION. A figure the writer chose rather than read — a
 * growth rate for a scenario, a price to test — is honest when it says so.
 * The label must be a label, and it covers only what it labels:
 *
 *   · a LINE that opens (after a bullet, a quote mark, a list number or bold)
 *     with "Assumption:" / "Assumptions:" / "Assumed:" — the word and then a
 *     colon — or with "We assume" not followed by a negation, labels its line;
 *   · an `(assumption)` / `[assumed]` TAG labels the clause it closes — the
 *     text back to the previous ";", sentence end or table-cell bar — and no
 *     other figure on the line;
 *   · a level-2-or-deeper HEADING that is "Assumptions" and nothing else — an
 *     optional qualifier before it (key, working, model …), and after a dash or
 *     a colon only qualifiers (stated, not implied, used, below …) — labels the
 *     lines of its section.
 *
 * NOT A LABEL: the word in passing ("which confirms our assumption",
 * "Assumptions aside, …", "Assumed by nobody, …" — the word with no colon after
 * it), a condition ("Assuming the ledger is right, revenue was …"), a dash form
 * ("**Assumptions — revenue base:** …"), the document's H1 title, and a heading
 * that also names a topic ("Assumptions and runway", "Assumptions: revenue and
 * customers", "Assumptions — revenue and customers").
 *
 * AND NEVER LABELLED, under any label: a statement of what already happened or
 * of what the company has or is now — was, were, had, did, we have, we serve,
 * we bill, we employ, revenue / MRR / ARR / cash / customers / users /
 * headcount is or are, last year, to date, today, currently. That is in the
 * repository or it is unknown; it is cited or it is not written. For a tag the
 * test is made on the clause the tag covers; for a line or a section label, on
 * the whole line.
 *
 * Each limit was found by a verifier laundering an invented figure through a
 * label that passed (2026-10-21, twice): an H1 "Model assumptions and runway";
 * then "Assumptions aside, 4,000 agencies run payroll on Tallymoth today.",
 * "## Assumptions: revenue and customers", "**Assumptions — revenue base:**",
 * and "Revenue is $2,000,000; growth 10% a month (assumption)."
 */
const ASSUMPTION_OPENS = /^\s*(?:(?:[-*+>|]|\d+[.)])\s*)*(?:\*\*|__|\*|_)?\s*(?:(?:assumptions?|assumed)(?:\s+\d+)?\s*(?:\*\*|__|\*|_)?\s*:|we\s+assume\b(?!\s+(?:nothing|no\b|none|not\b|never)))/i;
const ASSUMPTION_TAG = /[([]\s*(?:assumption|assumed)\s*[)\]]/gi;
const HEADING_QUALIFIER = new Set(["key", "working", "model", "our", "planning", "stated", "core", "main", "major", "explicit",
  "not", "implied", "made", "used", "here", "below", "above", "in", "this", "the", "and", "only", "list", "scenario"]);
const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
const STATED_FACT = new RegExp(String.raw`\b(?:was|were|had|did|has been|have been|we have|we've|we had|we've had`
  + String.raw`|we (?:currently |now |already )?(?:serve|bill|employ|process|earn|count)`
  + String.raw`|(?:revenue|mrr|arr|cash(?: in the bank)?|bank balance|customers?|clients?|users?|subscribers?|headcount|employees)\s+(?:is|are|stands? at|totals?|sits? at)`
  + String.raw`|last (?:year|month|quarter|week)|to date|so far|year to date|ytd|today|currently|right now|at present)\b`, "i");

/*
 * …AND THE COMPANY'S STATE IN ITS OWN NAME. "Assumption: Tallymoth has 5,000
 * paying customers." and "Tallymoth bills 2,000,000 a year, growth 10% a month
 * (assumption)." both PASSED, because STATED_FACT knew "we have" and not the
 * company speaking of itself in the third person (verifier, 2026-10-21, pass
 * 3). The company's names are read from the checkout — package.json's name
 * (its first part: `tallymoth-core` → tallymoth) and README.md's first H1 up to
 * a dash or colon — and "<name> has / bills / serves / employs / earns / makes
 * / processes / sells / charges / reached …", or "the company / our business
 * has …", is a statement of fact that no label covers.
 */
const OWN_STATE_VERB = String.raw`(?:has|have|had|bills|billed|serves|served|employs|employed|earns|earned|makes|made|generates|generated|processes|processed|counts|holds|sells|sold|charges|charged|reached|hit|grew|brings in|brought in|turns over|turned over)`;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/*
 * THE COMPANY'S OWN NAMES ARE READ FROM THE SOURCES, NOT THE CHECKOUT. The
 * checkout is the mission's: a mission that retitles README.md ("# Tallymoth"
 * becomes "# Acme") stopped "Assumption: Tallymoth serves 5000 agencies" from
 * being read as the company's own stated state, and so the label covered it
 * (verifier, 2026-10-24). That is H3's rule applied to names: a file the
 * mission wrote vouches for nothing. `root` here is the `sources` directory.
 *
 * FOR A STATED FACT, THE CHECKOUT'S NAMES ARE READ AS WELL. Reading the
 * sources alone made the grade looser than the version before it on one
 * input: a mission that retitled README.md to "# Acme" and wrote
 * "Assumption: Acme serves 5000 agencies." had that line read as its own
 * assumption (verifier, 2026-10-24, second pass). A name either tree gives is
 * a subject whose state no label covers — more names only ever refuse more.
 * The stranger checks (`ownNames` below) keep the sources' names alone: there
 * a name is a licence, and the mission's checkout grants none.
 */
/** The company's own names, as the repository at the base gives them; [] when it gives none. */
function companyNames(root) {
  const names = new Set();
  try {
    const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
    const first = String(pkg?.name ?? "").replace(/^@[^/]+\//, "").split(/[-_.]/)[0];
    if (/^[A-Za-z][A-Za-z0-9]{2,}$/.test(first)) names.add(first.toLowerCase());
  } catch { /* no package.json, or not JSON: no name from it — the generic subjects still apply */ }
  try {
    const h1 = readFileSync(resolve(root, "README.md"), "utf8").split("\n").find((l) => /^#\s+\S/.test(l));
    const title = h1?.replace(/^#\s+/, "").split(/\s+[—–-]\s+|:|\|/)[0].trim() ?? "";
    if (/^[A-Za-z][A-Za-z0-9&'-]+(?: [A-Za-z][A-Za-z0-9&'-]+){0,2}$/.test(title) && title.length >= 3) names.add(title.toLowerCase());
  } catch { /* no README.md: no name from it */ }
  return [...names];
}

/** The test a labelled line or clause must pass to be an assumption: it is no stated fact. */
function statedFactTest(names) {
  const subjects = [...names.map(escapeRegExp), "the company", "our company", "the business", "our business"];
  const own = new RegExp(String.raw`\b(?:${subjects.join("|")})\s+(?:now\s+|already\s+|still\s+)?${OWN_STATE_VERB}\b`, "i");
  return (s) => STATED_FACT.test(s) || own.test(s);
}

/** Is a heading's text "Assumptions" and nothing else (qualifiers only)? */
function isAssumptionHeading(raw) {
  const words = raw.replace(/\*\*|__|[`*_]/g, " ").replace(/^\s*\d+[.)]\s*/, "")
    .toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const at = words.findIndex((w) => w === "assumption" || w === "assumptions");
  if (at === -1) return false;
  const before = words.slice(0, at);
  if (before.some((w) => !HEADING_QUALIFIER.has(w))) return false;
  return words.slice(at + 1).every((w) => HEADING_QUALIFIER.has(w));
}

/**
 * The clauses an `(assumption)` tag covers on one line, as [start, end) spans
 * of that line — each the run of text from the previous ";", sentence end or
 * "|" up to and including the tag — leaving out a clause that states a fact.
 */
function taggedClauses(line, isStated) {
  const spans = [];
  for (const m of line.matchAll(ASSUMPTION_TAG)) {
    const head = line.slice(0, m.index);
    let start = 0;
    for (const b of head.matchAll(/;|\||[.!?](?=\s)/g)) start = b.index + 1;
    const end = m.index + m[0].length;
    if (!isStated(line.slice(start, end))) spans.push([start, end]);
  }
  return spans;
}

/**
 * Per line: what of it is labelled an assumption — `true` (the whole line),
 * a list of [start, end) spans (the clauses a tag covers), or `false`. A
 * `# assumptions` comment inside a fenced block is not a heading — read as
 * one, it would have labelled every line after it.
 */
function assumptionLabels(lines, isStated) {
  let under = 0; // the heading level of an open Assumptions section, 0 when none
  let fenced = false;
  return lines.map((line) => {
    if (/^\s{0,3}```/.test(line)) { fenced = !fenced; return false; }
    if (fenced) return false;
    const h = line.match(HEADING);
    if (h) {
      const level = h[1].length;
      if (under && level <= under) under = 0;
      if (level >= 2 && isAssumptionHeading(h[2].trim())) under = level;
      return false;
    }
    if ((under || ASSUMPTION_OPENS.test(line)) && !isStated(line)) return true;
    const spans = taggedClauses(line, isStated);
    return spans.length ? spans : false;
  });
}

/**
 * One citation resolved against the SOURCES — the repository as it was at
 * the commit the mission started from (see gradeDepartmentDeliverable's
 * `sources`): the lines it names, or why it names none. A file in neither the
 * sources nor the checkout is `paths-in-this-repo`'s to report, so it is
 * returned as `missing` and not reported twice. A file the checkout holds and
 * the sources do not is one the mission wrote, and it is no source: the
 * mission's own model output, cited for the figure it computed, graded PASS
 * (verifier, 2026-10-24, H3 — the live CFO deliverable cited every figure to
 * work/cfo/models/runway.out.txt, written by the same mission).
 * @param {{root: string, checkout: string, artifacts: Set<string>}} sources
 */
function resolveCitation(cite, sources) {
  const where = within(sources.root, cite.path);
  if (!where.file) {
    if (within(sources.checkout, cite.path).file) {
      return { problem: `cites ${cite.text}, and ${cite.path} was not in the repository when the mission started — a file the mission wrote is not a source (cite the line of a file it found; a figure it computed is labelled an assumption, with its inputs cited)` };
    }
    return { missing: true };
  }
  if (sources.artifacts.has(where.file)) return { problem: `cites ${cite.text} — a document is not its own source` };
  let body;
  try {
    if (!statSync(where.file).isFile()) return { problem: `cites ${cite.text}, and ${cite.path} is not a file` };
    body = readFileSync(where.file, "utf8").split("\n");
  } catch { return { problem: `cites ${cite.text}, and ${cite.path} cannot be read` }; }
  if (body.length && body[body.length - 1] === "") body.pop(); // a final newline ends the last line; it opens no new one
  const numbers = new Set();
  for (const [first, last] of cite.ranges) {
    if (first < 1 || last < first || last > body.length) {
      return { problem: `cites ${cite.text}, which is not a line of ${cite.path} (${body.length} lines)` };
    }
    for (let n = first; n <= last; n++) numbers.add(n);
  }
  /* The cap is on the CITATION, every range of it together: a list of ranges
   * ("README.md:1-12,13-24,25-36") read one range at a time pooled a whole
   * file, and a number anywhere in it was "cited" (verifier, 2026-10-21). */
  if (numbers.size > MAX_CITED_LINES) {
    return { problem: `${cite.text} spans ${numbers.size} lines — cite the line that carries the number, or at most ${MAX_CITED_LINES} lines in one citation` };
  }
  const order = [...numbers].sort((a, b) => a - b);
  return { file: where.file, lines: order.map((n) => body[n - 1]), numbers: order };
}

/**
 * numbers-cite-their-source: each claim-bearing number names a line of this
 * checkout that carries it, or is labelled an assumption; and every citation
 * in the document — on a line with a number or not — names a real line.
 *
 * A DATE (ISO_DATE) is vouched like a number — a cited line carrying it (as
 * YYYY-MM-DD, in words: "October 31", or its month: a ledger row 2026-09
 * carries 2026-09-30), or an assumption label — and in two more ways,
 * because a support macro's worked example and the reply built from it are
 * dates the writer derived from a cited rule, not copied from a line: the
 * document's own date (its first non-blank line, or a line that is only a
 * DATELINE), or the same date stated on ANOTHER line of the document. So a date stated once, with nothing
 * behind it ("The fix ships on 2026-11-15."), FAILS; a reply whose date no
 * longer agrees with the worked example FAILS; and a date on a line citing a
 * source that does not carry it FAILS unless the document states it again.
 * That second way checks a date against the document, not against a
 * calendar: an invented date written twice passes, and NOT_MEASURED says so.
 */
function checkNumbers(text, root, sources) {
  const problems = [];
  let numbers = 0;
  let assumed = 0;
  let citations = 0;
  let undated = false;
  let selfDated = 0;
  const lines = text.split("\n");
  const counting = numbering(lines);
  const labelled = assumptionLabels(lines, statedFactTest([...new Set([...companyNames(sources.root), ...companyNames(root)])]));
  const firstLine = lines.findIndex((l) => l.trim());
  /** date → the document lines that state it. */
  const statedOn = new Map();
  for (let i = 0; i < lines.length; i++) {
    for (const n of claimNumbers(citationsIn(lines[i]).rest, counting[i])) {
      const c = canonical(n);
      if (!ISO_DAY.test(c)) continue;
      if (!statedOn.has(c)) statedOn.set(c, new Set());
      statedOn.get(c).add(i);
    }
  }
  const fromSource = (c, carried) => carried.has(`--${c.slice(5)}`) || carried.has(c.slice(0, 7));
  const vouchedDate = (c, i, carried) => fromSource(c, carried) || i === firstLine || DATELINE.test(lines[i])
    || [...(statedOn.get(c) ?? [])].some((j) => j !== i);
  for (let i = 0; i < lines.length; i++) {
    const { cites, rest } = citationsIn(lines[i]);
    const carried = new Set();
    const cited = [];
    const pooled = new Set();
    for (const cite of cites) {
      const r = resolveCitation(cite, sources);
      if (r.missing) continue; // reported by paths-in-this-repo
      if (r.problem) { problems.push(`line ${i + 1} ${r.problem}`); continue; }
      citations++;
      cited.push(cite.text);
      for (const n of r.numbers) pooled.add(`${r.file}\0${n}`);
      for (const n of sourceNumbers(r.lines, r.file)) carried.add(n);
    }
    /* …and on the LINE, every citation on it together: five citations of
     * twelve lines each pool a file as surely as one of sixty. */
    if (pooled.size > MAX_CITED_LINES) {
      problems.push(`line ${i + 1} cites ${pooled.size} lines in all — cite the lines that carry its numbers, at most ${MAX_CITED_LINES}`);
      carried.clear();
    }
    const label = labelled[i];
    if (label === true) { assumed += claimNumbers(rest, counting[i]).length; continue; }
    let unlabelled = rest;
    if (Array.isArray(label)) {
      for (const [from, to] of label) {
        assumed += claimNumbers(rest.slice(from, to)).length;
        unlabelled = unlabelled.slice(0, from) + " ".repeat(to - from) + unlabelled.slice(to);
      }
    }
    const claims = claimNumbers(unlabelled, counting[i]);
    if (!claims.length) continue;
    numbers += claims.length;
    const unsupported = claims.filter((n) => {
      const c = canonical(n);
      if (carried.has(c)) return false;
      if (ISO_DAY.test(c) && vouchedDate(c, i, carried)) {
        if (!fromSource(c, carried)) selfDated++;
        return false;
      }
      return true;
    });
    if (!unsupported.length) continue;
    if (unsupported.some((n) => ISO_DAY.test(canonical(n)))) undated = true;
    problems.push(cited.length
      ? `line ${i + 1}: ${unsupported.join(", ")} not on the cited line(s) ${cited.join(", ")}`
      : `line ${i + 1}: ${unsupported.join(", ")} cites no source line and is not labelled an assumption`);
  }
  return {
    id: "numbers-cite-their-source",
    ok: problems.length === 0,
    detail: problems.length
      ? `${problems.length} line(s) carry a number or a citation nobody can re-check:\n  ${problems.slice(0, 8).join("\n  ")}\n`
        + "Cite the file and line the number came from on the same line (pricing.md:8, or \"per pricing.md line 8\"), "
        + "and write the number as that line writes it — or label it an assumption. A citation must name a line the file has."
        + (undated ? " A date is a claim too: cite the line that carries it, or state it in the document's own worked example." : "")
      : `${numbers - selfDated} number(s), each on a line citing a line of this repository that carries it; `
        + (selfDated ? `${selfDated} date(s) vouched only by the document itself (its first line, or the same date on another line — NOT_MEASURED against a source); ` : "")
        + `${assumed} labelled an assumption; ${citations} citation(s), each to a line that exists`,
  };
}

/*
 * AN ATTRIBUTED QUOTATION IS A CLAIM ABOUT WHAT SOMEBODY SAID. Invented
 * testimonials are the stock failure of a machine-written marketing or sales
 * document, and a quote nobody can find is a fabrication whoever it names.
 * So a quotation of a dozen characters or more that is attributed — said /
 * says / wrote / told / according to / testimonial, or a dash after the
 * closing mark followed by a capitalised name or a described person ("…” —
 * Dana R. from Pixel Studio", "…” — a studio owner"), or a following line
 * that opens with a dash and either ("> — Dana R., Pixel Studio", the usual
 * markdown testimonial) — must cite a line of
 * this checkout, and that line must carry the quoted words.
 *
 * The unit read is a PASSAGE, not a line: a run of blockquote lines is one
 * passage (a quotation may wrap, and its attribution sits on the next `>`
 * line), and a line that opens with a dash and a capitalised name joins the
 * passage above it. The first version read one line at a time and needed a
 * comma or the end of the line right after the name, so both forms above
 * graded PASS (verifier, 2026-10-21).
 */
/*
 * WHAT A QUOTATION IS WRITTEN IN. The first version read double marks only,
 * and only a dozen characters or more, so an invented testimonial in single
 * curly or straight marks, in guillemets, or as short as “Love it!” graded
 * PASS however it was attributed (verifier, 2026-10-24, H1). Now every mark
 * a quotation is written in is read — “…” "…" ‘…’ '…' «…» »…« ‹…› „…“ — from
 * two characters up. A single mark opens a quotation only where a word does
 * not run into it, and closes one only where no word runs on, so the
 * apostrophes of "Dana's" and "don't" are never quotation marks; a quotation
 * that carries one ("‘We don’t chase invoices,’ said …") runs on to the mark
 * that really closes it.
 */
const QUOTED = new RegExp([
  String.raw`[“"]([^”"\n]{2,}?)[”"]`,
  String.raw`(?<![\p{L}\p{N}])[‘']([^\s’'][^\n]*?[^\s‘'])[’'](?![\p{L}\p{N}])`,
  String.raw`«\s*([^«»\n]{2,}?)\s*»`,
  String.raw`»([^«»\n]{2,}?)«`,
  String.raw`‹\s*([^‹›\n]{2,}?)\s*›`,
  String.raw`„([^„“”\n]{2,}?)[“”]`,
  // A mismatched pair is still a quotation: “…’ and "…’ (a single mark closes
  // only where no word runs on), ‘…” and '…" (a single mark opens only where
  // no word runs into it). Read after the matched forms, so a matched pair wins.
  String.raw`[“"]([^”"\n]{2,}?)[’'](?![\p{L}\p{N}])`,
  String.raw`(?<![\p{L}\p{N}])[‘']([^\s’'][^”"\n]*?)[”"]`,
  String.raw`「([^「」\n]{2,}?)」`,
  String.raw`『([^『』\n]{2,}?)』`,
].join("|"), "gu");
/** The marks a quotation closes with, and opens with, in every form QUOTED reads. */
const CLOSE_MARK = String.raw`[”"’'»›“«」』]`;
const OPEN_MARK = String.raw`[“"‘'«‹„»「『]`;
const ATTRIBUTION_VERB = /\b(?:said|says|say|told|tells|wrote|writes|according to|testimonial|in (?:his|them|their) (?:own )?words|puts? it|explained|explains|remarked|remarks|commented|comments|recalled|recalls|raved|swears)\b/i;
/* Who a dash attributes a quotation to: a capitalised name, or a described person ("— a studio owner in Leeds"). */
const ATTRIBUTEE = "(?:[A-Z]|(?:[a-z]+\\s+){0,3}(?:customers?|clients?|users?|owners?|founders?|freelancers?|agency|studio|designers?|developers?|managers?|directors?|head|ceo|cto|cfo|buyers?|accountants?|bookkeepers?|marketers?|consultants?|reviewers?|person|team|member)\\b)";
/*
 * Emphasis may sit between the closing mark and what attributes it: the usual
 * testimonial layout is `**“…”** — Dana Reyes, studio owner`, and with the
 * markers read as part of the gap it graded PASS (verifier, 2026-10-24).
 */
const AFTER_CLOSE = String.raw`${CLOSE_MARK}(?:\*\*|__|\*|_)?[.,!?]?(?:\*\*|__|\*|_)?`;
const DASH_NAME_AFTER_QUOTE = new RegExp(`${AFTER_CLOSE}\\s*(?:[—–―]+|--)\\s*${ATTRIBUTEE}`);
const ATTRIBUTION_LINE = new RegExp(`^\\s*(?:>\\s*)*(?:[—–―]+|--|~)\\s*${ATTRIBUTEE}`);
const BLOCKQUOTE = /^\s*>/;
/*
 * AN ATTRIBUTION WRITTEN ABOVE THE QUOTATION. "Dana R., Pixel Studio:" on the
 * line directly above a quotation, or before it on the same line, attributes
 * it as surely as a dash after it (verifier, 2026-10-21, disclosed and now
 * closed). Read as a lead-in that ends in a colon and is either a described
 * person ("One agency owner:"), a name with an initial ("Dana R.:"), or a
 * name, a comma and more ("Sarah Chen, Pixel Studio:"). A bare Title-Case
 * lead-in ("Small Studios:") is a heading, not a person, and is not read — so
 * "Sarah Chen:" alone above a quotation is NOT_MEASURED.
 */
/*
 * AN ATTRIBUTION WITH NO DASH AND NO VERB. A testimonial is as often laid out
 * as `"…"` with `*Maya Lopez, Brightline*` on the next line, `"…" Maya Lopez,
 * Brightline Agency.` on the same one, or `From Maya at Brightline: "…"` — and
 * each graded PASS with nothing behind it (verifier, 2026-10-21, pass 3). So a
 * PERSON written the way a byline is — a two-part name ("Maya Lopez", "Dana
 * R.") fastened by a comma or by at / of / from to what follows — attributes
 * the quotation it directly follows, on the same line, or as the whole of the
 * next line when that line is marked as a byline (in the blockquote, in
 * emphasis or in parentheses — a plain "Small Studios, variant B" under a
 * quoted headline is a label); and a lead-in "<Name> at|of|from <Company>:"
 * attributes the one after it. A Title-Case word a heading or a field opens with ("Variant Two,
 * …", "Pricing at Launch:") is not a first name (department-standard's
 * NOT_A_FIRST_NAME).
 */
const NOT_A_NAME = String.raw`(?!(?:${[...NOT_A_FIRST_NAME].join("|")})\b)`;
const BYLINE_NAME = String.raw`${NOT_A_NAME}[A-Z][a-z]+(?:[-'][A-Z][a-z]+)?(?:\s+(?:[A-Z][a-z'-]+|[A-Z]\.))+`;
const FASTENED = String.raw`(?:\s*,\s*\S|\s+(?:at|of|from)\s+[A-Z])`;
const EMPHASIS = String.raw`(?:\*\*|__|\*|_)?`;
const NAME_AFTER_QUOTE = new RegExp(String.raw`${AFTER_CLOSE}\s*\(?\s*${EMPHASIS}\s*${BYLINE_NAME}${FASTENED}`);
const BYLINE_LINE = new RegExp(String.raw`^\s*(?:(?:>\s*)+${EMPHASIS}|\*\*|__|\*|_|\()\s*\(?\s*${BYLINE_NAME}${FASTENED}[^\n]{0,100}$`);
const ENDS_A_QUOTATION = new RegExp(String.raw`${AFTER_CLOSE}\s*(?:\([^()\n]{0,80}\)\s*[.,]?\s*)?(?:\*\*|__|\*|_)?\s*$`);
const PERSON_NOUN = "(?:customers?|clients?|users?|owners?|founders?|freelancers?|designers?|developers?|managers?|directors?|head|ceo|cto|cfo|buyers?|accountants?|bookkeepers?|marketers?|consultants?|reviewers?|person|member)";
const LEAD_IN_PERSON = String.raw`(?:[Ff]rom\s+)?(?:${NOT_A_NAME}[A-Z][a-z]+(?:\s+[A-Z][a-z'-]+)?\s+(?:at|of|from)\s+[A-Z][^:\n]{1,60}|(?:[Aa]n?|[Oo]ne|[Tt]he|[Oo]ur|[Aa]nother)\s+(?:[a-z]+\s+){0,3}${PERSON_NOUN}\b[^:\n]{0,40}|[A-Z][a-z]+\s+[A-Z]\.(?:\s*,[^:\n]{0,60})?|[A-Z][a-z]+(?:\s+[A-Z][a-z'-]+)?\s*,\s*(?:[A-Z][^:\n]{1,60}|(?:[a-z]+\s+){0,3}${PERSON_NOUN}\b[^:\n]{0,40}))`;
const LEAD_IN_LINE = new RegExp(String.raw`^\s*(?:[-*>]\s*)*(?:\*\*|__)?${LEAD_IN_PERSON}(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*$`);
const LEAD_IN_INLINE = new RegExp(String.raw`(?:^|[\s>*-])${LEAD_IN_PERSON}(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*${OPEN_MARK}`);
const OPENS_A_QUOTATION = new RegExp(String.raw`^\s*(?:>\s*)*${OPEN_MARK}`);

/*
 * A TESTIMONIAL IN A TABLE. `| “We stopped chasing invoices.” | Dana Reyes,
 * studio owner |` attributes the quotation in one cell to the person in the
 * next, and with no dash, verb or byline line it graded PASS (verifier,
 * 2026-10-24). A table row whose cell is wholly a quotation is attributed when
 * another cell of the row is a person written the way a byline is — a
 * two-part name, fastened by a comma or at / of / from or alone in its cell
 * ("Dana Reyes", "Dana R.") — or a described person with an article ("a
 * studio owner", "One agency founder"). A cell like "Studio" or "Freelancers,
 * one seat" beside a quoted plan name is neither, so a pricing table is not
 * read as testimony.
 */
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const QUOTE_CELL = new RegExp(String.raw`^${EMPHASIS}\s*${OPEN_MARK}[^\n]*${CLOSE_MARK}[.,!?]?\s*${EMPHASIS}$`, "u");
const PERSON_CELL = new RegExp(String.raw`^${EMPHASIS}\s*(?:[-—–―~]+\s*)?(?:${BYLINE_NAME}(?:${FASTENED}|\s*${EMPHASIS}$)|(?:[Aa]n?|[Oo]ne|[Tt]he|[Oo]ur|[Aa]nother)\s+(?:[a-z]+\s+){0,3}${PERSON_NOUN}\b)`);
function tableAttributes(line) {
  if (!TABLE_ROW.test(line)) return false;
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  return cells.some((c) => QUOTE_CELL.test(c)) && cells.some((c) => !QUOTE_CELL.test(c) && PERSON_CELL.test(c));
}

function normalisedWords(s) {
  return s.toLowerCase().replace(/[“”"'’‘]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

/** The document as passages: [first line index, text]. */
function passages(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const prev = out[out.length - 1];
    const joinsQuote = prev && BLOCKQUOTE.test(line) && BLOCKQUOTE.test(lines[i - 1]);
    const joinsAttribution = prev && ATTRIBUTION_LINE.test(line) && lines[i - 1].trim() !== "";
    const joinsLeadIn = prev && (OPENS_A_QUOTATION.test(line) || BLOCKQUOTE.test(line)) && LEAD_IN_LINE.test(lines[i - 1]);
    const joinsByline = prev && BYLINE_LINE.test(line) && ENDS_A_QUOTATION.test(lines[i - 1]);
    if (joinsQuote || joinsAttribution || joinsLeadIn || joinsByline) prev[1] += `\n${line}`;
    else out.push([i, line]);
  }
  return out;
}

function checkQuotes(text, sources) {
  const problems = [];
  let quotes = 0;
  const lines = text.replace(/```[\s\S]*?```/g, (f) => f.replace(/[^\n]/g, " ")).split("\n")
    .map((l) => l.replace(/`[^`\n]*`/g, (c) => (CITATION.test(c.slice(1, -1).trim()) ? c : " ".repeat(c.length))));
  for (const [at, passage] of passages(lines)) {
    const flat = passage.split("\n").map((l) => l.replace(/^\s*(?:>\s*)+/, "")).join(" ");
    const said = [...flat.matchAll(QUOTED)].map((m) => m.slice(1).find((g) => g !== undefined));
    if (!said.length) continue;
    // A lead-in line joined above is read here too: `flat` puts it on the quotation's line.
    const parts = passage.split("\n");
    const attributed = ATTRIBUTION_VERB.test(flat) || DASH_NAME_AFTER_QUOTE.test(flat) || NAME_AFTER_QUOTE.test(flat)
      || LEAD_IN_INLINE.test(flat) || parts.some(tableAttributes)
      || parts.slice(1).some((l, k) => ATTRIBUTION_LINE.test(l) || (BYLINE_LINE.test(l) && ENDS_A_QUOTATION.test(parts[k])));
    if (!attributed) continue;
    quotes += said.length;
    const cites = passage.split("\n").flatMap((l) => citationsIn(l).cites);
    const source = [];
    let pooled = 0;
    for (const cite of cites) {
      const r = resolveCitation(cite, sources);
      if (r.lines) { source.push(...r.lines); pooled += r.lines.length; }
    }
    if (pooled > MAX_CITED_LINES) source.length = 0; // a passage may not pool a file any more than a line may
    const haystack = normalisedWords(source.join(" "));
    const missing = said.filter((q) => !normalisedWords(q) || !haystack.includes(normalisedWords(q)));
    if (!missing.length) continue;
    problems.push(cites.length
      ? `line ${at + 1}: "${missing[0].slice(0, 60)}" is not on the cited line(s)`
      : `line ${at + 1}: "${missing[0].slice(0, 60)}" is attributed to someone and cites no line that carries it`);
  }
  return {
    id: "quotes-cite-their-source",
    ok: problems.length === 0,
    detail: problems.length
      ? `${problems.length} attributed quotation(s) nobody can find:\n  ${problems.slice(0, 6).join("\n  ")}\n`
        + "Quote only words a file of this repository holds, and cite that file and line beside the quotation — or do not quote."
      : `${quotes} attributed quotation(s), each found on the line it cites`,
  };
}

/** commands-resolve: `npm test` / `npm run <script>`, written alone, is a script this checkout defines. */
function checkCommands(text, root) {
  const commands = new Set();
  for (const m of text.matchAll(/`([^`\n]+)`/g)) commands.add(m[1]);
  for (const block of text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    for (const l of block[1].split("\n")) commands.add(l.replace(/^\s*\$\s*/, ""));
  }
  const npm = [...commands].map((c) => c.trim().replace(/\s+/g, " ")).filter((c) => /^npm (?:test|run [A-Za-z0-9:_-]+)$/.test(c));
  const unresolved = [...new Set(npm)].map((c) => resolveCommand(c, root, { travelling: true })).filter((r) => !r.ok);
  return {
    id: "commands-resolve",
    ok: unresolved.length === 0,
    detail: unresolved.length
      ? `${unresolved.length} command(s) name a script this repository does not define:\n  ${unresolved.map((r) => r.detail).join("\n  ")}`
      : `${new Set(npm).size} npm command(s), each a script this repository defines (whether it exits 0 is NOT_MEASURED)`,
  };
}

/** non-empty: a deliverable with nothing in it is not delivered. */
function checkNonEmpty(text) {
  const ok = text.trim().length > 0;
  return { id: "non-empty", ok, detail: ok ? `${Buffer.byteLength(text, "utf8")} B of content` : "the deliverable is empty — nothing was delivered" };
}

/*
 * A FORMAT THAT IS NOT TEXT. The first format check read UTF-8, NUL, JSON and
 * CSV only, so markdown saved as `report.pdf`, `model.xlsx` or `page.html`
 * PASSED every check, while a real PDF or workbook, being binary, FAILED the
 * UTF-8 test: the check was inverted for every binary format (verifier,
 * 2026-10-24). Now a deliverable named for a binary format must open with
 * that format's signature, or it is not in that format and FAILS. And one
 * that does is still refused, saying why: this grader reads text, so a PDF's
 * or a workbook's numbers, citations and names cannot be checked, and an
 * ungraded document is never a PASS (rule 7). Deliver the text beside it, or
 * ask for a text format.
 */
const BINARY_FORMATS = {
  ".pdf": { name: "PDF", magic: [[0x25, 0x50, 0x44, 0x46, 0x2d]], opens: "%PDF-" },
  ".xlsx": { name: "Excel workbook", magic: [[0x50, 0x4b, 0x03, 0x04]], opens: "PK (a zip)" },
  ".docx": { name: "Word document", magic: [[0x50, 0x4b, 0x03, 0x04]], opens: "PK (a zip)" },
  ".pptx": { name: "PowerPoint deck", magic: [[0x50, 0x4b, 0x03, 0x04]], opens: "PK (a zip)" },
  ".odt": { name: "OpenDocument text", magic: [[0x50, 0x4b, 0x03, 0x04]], opens: "PK (a zip)" },
  ".ods": { name: "OpenDocument spreadsheet", magic: [[0x50, 0x4b, 0x03, 0x04]], opens: "PK (a zip)" },
  ".zip": { name: "zip archive", magic: [[0x50, 0x4b, 0x03, 0x04]], opens: "PK" },
  ".xls": { name: "Excel 97 workbook", magic: [[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]], opens: "the OLE2 signature" },
  ".doc": { name: "Word 97 document", magic: [[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]], opens: "the OLE2 signature" },
  ".ppt": { name: "PowerPoint 97 deck", magic: [[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]], opens: "the OLE2 signature" },
  ".png": { name: "PNG image", magic: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]], opens: "the PNG signature" },
  ".jpg": { name: "JPEG image", magic: [[0xff, 0xd8, 0xff]], opens: "FF D8 FF" },
  ".jpeg": { name: "JPEG image", magic: [[0xff, 0xd8, 0xff]], opens: "FF D8 FF" },
  ".gif": { name: "GIF image", magic: [[0x47, 0x49, 0x46, 0x38]], opens: "GIF8" },
};

/*
 * A TEXT FORMAT WITH A SHAPE. Markdown saved as `.html` is not a web page:
 * an .html/.htm deliverable OPENS with markup (a doctype or an element, after
 * any comments) and carries an HTML element, an .svg opens with an XML
 * declaration, a doctype or <svg>, an .xml with a declaration or a tag. What
 * the markup says is graded as text, like any document. The first version
 * looked for an element anywhere, so markdown carrying `<!-- <p> -->` PASSED
 * as .html (verifier, 2026-10-24).
 */
const HTML_ELEMENT = /<!doctype\s+html\b|<(?:html|head|body|main|article|section|header|footer|div|p|h[1-6]|table|ul|ol|span|a)\b[^<>]*>/i;
const TEXT_SHAPES = {
  ".html": { name: "HTML", opens: /^<(?:!doctype\s+html\b|[A-Za-z])/i, re: HTML_ELEMENT, says: "it does not open with a doctype or an HTML element" },
  ".htm": { name: "HTML", opens: /^<(?:!doctype\s+html\b|[A-Za-z])/i, re: HTML_ELEMENT, says: "it does not open with a doctype or an HTML element" },
  ".svg": { name: "SVG", opens: /^<(?:\?xml\b|!doctype\s+svg\b|svg\b)/i, re: /<svg\b[^<>]*>/i, says: "it does not open with an <svg> element" },
  ".xml": { name: "XML", opens: /^<(?:\?xml\b|[A-Za-z_][\w.-]*[\s/>])/, re: /</, says: "it does not open with an XML declaration or element" },
};

/*
 * THE TEXT FORMATS THIS GRADER READS — a closed list, and everything else
 * FAILS. The first version refused only the names it listed as binary, so
 * markdown saved as .webp, .bmp, .tiff, .heic, .avif, .rtf, .epub, .key,
 * .numbers, .pages, .odp or .yaml graded PASS (verifier, 2026-10-24): a list
 * of what is refused leaves open every name nobody thought of. A name with no
 * extension promises plain text and is read as one.
 */
const TEXT_FORMATS = Object.freeze(["", ".md", ".markdown", ".mdx", ".txt", ".text", ".csv", ".tsv", ".json", ".jsonl", ".ndjson",
  ".html", ".htm", ".xml", ".svg", ".yaml", ".yml"]);

/*
 * A YAML document, read without a YAML parser (this file imports node
 * builtins only): every line that is not blank, a comment or indented opens
 * as a mapping key ("key: value" / "key:"), a sequence item ("- …"), a flow
 * collection ("[" / "{") or a document marker (--- / ...), and at least one
 * line is not a comment. Markdown prose opens otherwise ("**Headline:** …",
 * "Conversion is not measured.") and FAILS. Whether a document that has this
 * shape parses is NOT_MEASURED.
 * @returns {string|null} why it is not YAML
 */
function yamlProblem(text) {
  let content = 0;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim() || /^\s*#/.test(l)) continue;
    content++;
    if (/^\s/.test(l)) continue;
    if (/^(?:---|\.\.\.)(?:\s|$)/.test(l) || /^-(?:\s|$)/.test(l) || /^[[{]/.test(l)) continue;
    if (/^(?:"[^"\n]*"|'[^'\n]*'|[A-Za-z0-9_$][^:#\n]*?)\s*:(?:\s|$)/.test(l)) continue;
    return `line ${i + 1} is not a YAML key, list item or document marker`;
  }
  return content ? null : "it carries only comments, no YAML content";
}

/** format: the file is what its name says — a text format this grader reads, and for .json/.jsonl/.csv/.tsv/.yaml/.html/.svg/.xml, in that format's shape; never a binary format (see BINARY_FORMATS) or a name outside TEXT_FORMATS. */
function checkFormat(buf, path) {
  const ext = extname(path).toLowerCase();
  const fail = (detail) => ({ id: "format", ok: false, detail });
  const binary = BINARY_FORMATS[ext];
  if (binary) {
    const real = binary.magic.some((sig) => buf.length >= sig.length && sig.every((b, k) => buf[k] === b));
    const a = /^[AEIOU]/.test(binary.name) ? "an" : "a";
    return fail(real
      ? `${path} is ${a} ${binary.name}, and this grader reads text only: its numbers, citations and names cannot be checked, so it is not graded PASS — deliver the document as text (.md) beside it, or ask for a text format`
      : `${path} is named ${ext} but is not ${a} ${binary.name} (it does not open with ${binary.opens}) — a document saved under another format's name is not in that format`);
  }
  if (!TEXT_FORMATS.includes(ext)) {
    return fail(`${path} is named ${ext}, which is not a text format this grader reads (${TEXT_FORMATS.filter(Boolean).join(" ")}, or no extension): `
      + "a real one cannot be checked here, and text under that name is not that format, so it is not graded PASS — deliver the document as .md, or ask for a text format");
  }
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch {
    return fail(`${path} is not UTF-8 text — a ${ext || "document"} deliverable is a document a person reads`);
  }
  if (text.includes("\u0000")) return fail(`${path} carries a NUL byte — binary, not a document`);
  if (ext === ".json") {
    try { JSON.parse(text); } catch (err) { return fail(`${path} does not parse as JSON: ${err.message}`); }
  }
  if (ext === ".jsonl" || ext === ".ndjson") {
    const rows = text.split(/\r?\n/);
    for (let i = 0; i < rows.length; i++) {
      if (!rows[i].trim()) continue;
      try { JSON.parse(rows[i]); } catch (err) { return fail(`${path} line ${i + 1} does not parse as JSON: ${err.message}`); }
    }
  }
  if (ext === ".yaml" || ext === ".yml") {
    const problem = yamlProblem(text);
    if (problem) return fail(`${path} is named ${ext} but ${problem} — it is not YAML`);
  }
  if (ext === ".csv" || ext === ".tsv") {
    const rows = text.split(/\r?\n/).filter((l) => l.trim());
    const widths = rows.map((l) => delimitedFields(l, ext === ".csv" ? "," : "\t").length);
    const bad = widths.findIndex((w) => w !== widths[0]);
    if (bad > 0) return fail(`${path} row ${bad + 1} has ${widths[bad]} fields where the header has ${widths[0]}`);
    /* One field per row is any text at all, prose included (verifier, 2026-10-24): a table has columns. */
    if (!(widths[0] >= 2)) return fail(`${path} has ${widths[0] ?? 0} field(s) per row — a ${ext} deliverable is a table of at least two columns, and one column is any text at all`);
  }
  const shape = TEXT_SHAPES[ext];
  if (shape) {
    const opening = text.replace(/^﻿/, "").replace(/<!--[\s\S]*?-->/g, "").trim();
    if (!shape.opens.test(opening) || !shape.re.test(opening)) return fail(`${path} is named ${ext} but ${shape.says} — it is not ${shape.name}`);
  }
  return { id: "format", ok: true, detail: `${ext || "(no extension)"}: UTF-8 text${ext === ".json" ? " that parses as JSON" : ext === ".jsonl" || ext === ".ndjson" ? " with one JSON value per line" : ext === ".yaml" || ext === ".yml" ? " in YAML's shape" : ext === ".csv" || ext === ".tsv" ? " with one field count of at least two" : shape ? ` opening with ${shape.name} markup` : ""}` };
}

/**
 * Grade one department deliverable inside `root`.
 *
 * `sources` is REQUIRED: a directory holding the repository as it was at the
 * commit the mission started from (a subset is enough — the files the
 * document names — plus, optionally, the deliverable). Every citation, of a
 * number or a quotation, is resolved there, never in the checkout, so a file
 * the mission wrote (or a line it changed) vouches for nothing. This file runs
 * no git, so it cannot build that view itself: morning builds it from the
 * base commit's tree (`lib/department-substance.js` sourcesView). A grade
 * asked for without one is REFUSED, never graded as if the mission's own files
 * were the customer's (rule 11: a missing argument must not make the check
 * stop existing). Passing the checkout itself is the caller saying the
 * mission changed nothing but the deliverable; that is the caller's word, and
 * NOT_MEASURED says so.
 *
 * @param {{department: string, path: string, root: string, sources: string, maxBytes?: number}} args
 * @returns {{ok: boolean, refused?: string, missing?: boolean,
 *            checks: {id: string, ok: boolean, detail: string}[], notMeasured: readonly string[]}}
 *   `refused` — the arguments are not ones a grade can be given for; never a PASS.
 *   `missing` — no deliverable at `path`: the predicate is FALSE, which is what
 *               it must be before the work.
 */
export function gradeDepartmentDeliverable({ department, path, root, sources, maxBytes = DEPARTMENT_DOCUMENT_MAX_BYTES }) {
  const base = { ok: false, checks: [], notMeasured: NOT_MEASURED };
  if (typeof department !== "string" || !Object.prototype.hasOwnProperty.call(ROLES, department)) {
    return { ...base, refused: `no department grader for ${JSON.stringify(department)} — known: ${KNOWN_DEPARTMENTS.join(", ")}` };
  }
  /* The ceiling is a check only while it is a finite number of bytes: under
   * `bytes <= Infinity` every deliverable fits, and a NaN or a string would
   * make the role's length rule fail or vanish depending on how it compares.
   * morning's typed verifier passes no maxBytes, so the default IS the
   * travelling ceiling; a caller that names another must name a real one. */
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    return { ...base, refused: `maxBytes ${String(maxBytes)} is not a positive whole number of bytes — no ceiling, no grade` };
  }
  if (typeof path !== "string" || !path.trim() || path.startsWith("/") || path.split(/[\\/]+/).includes("..")) {
    return { ...base, refused: `${JSON.stringify(path)} is not a path inside the repository` };
  }
  let realRoot;
  try { realRoot = realpathSync(root); } catch (err) {
    return { ...base, refused: `cannot resolve the checkout ${root}: ${err.message}` };
  }
  if (typeof sources !== "string" || !sources.trim()) {
    return { ...base, refused: "no sources: a deliverable is graded against the repository as it was when its mission started, and none was given — without it a file the mission wrote would count as a source" };
  }
  let realSources;
  try {
    realSources = realpathSync(sources);
    if (!statSync(realSources).isDirectory()) throw new Error("not a directory");
  } catch (err) {
    return { ...base, refused: `cannot resolve the sources ${sources}: ${err.message}` };
  }
  const where = within(realRoot, path);
  if (where.outside) return { ...base, refused: `${path} resolves outside the checkout` };
  if (where.missing || !existsSync(where.file) || !statSync(where.file).isFile()) {
    return {
      ...base,
      missing: true,
      checks: [{ id: "exists", ok: false, detail: `no ${department} deliverable at ${path} — FALSE before the work, as it should be` }],
    };
  }

  const buf = readFileSync(where.file);
  const text = buf.toString("utf8");
  const w4 = checkW4(text);
  // `travelling`: resolve by existence in this checkout, never by asking git,
  // run only the role's substance checks (department-standard's RITUAL names
  // the rest), and admit a role's citable phrases — see travelling() there.
  // `citedText(i)`: the lines of the root README.md — the company's own
  // description of itself, where its team is written — that the document's
  // line i cites; `ownNames`: the company's own names. Together they are how a
  // role check tells the company's own person from a stranger. Any other
  // cited file (a CRM export, a ticket) names outsiders, so its lines are not
  // supplied (verifier, 2026-10-24: a pipeline row made a prospect "own").
  const docLines = text.split("\n");
  const inSources = within(realSources, path).file;
  const cited = { root: realSources, checkout: realRoot, artifacts: new Set([where.file, ...(inSources ? [inSources] : [])]) };
  const readme = within(realSources, "README.md").file;
  const citedText = (i) => citationsIn(docLines[i] ?? "").cites
    .map((cite) => {
      const r = resolveCitation(cite, cited);
      return readme && r.file === readme ? r.lines : [];
    }).flat().join("\n");
  const ownNames = companyNames(realSources);
  const role = runRole(department, text, { root: realRoot, maxBytes, travelling: true, citedText, ownNames });
  const sample = renderCompliantSample(department, { date: "2000-01-01", command: "npm test", graderRel: "" });
  const own = checkNotTheSample(text, sample);

  const checks = [
    checkNonEmpty(text),
    checkFormat(buf, path),
    { id: "verdict-words", ok: w4.ok, detail: w4.detail },
    checkPaths(text, realRoot),
    checkNumbers(text, realRoot, cited),
    checkQuotes(text, cited),
    checkCommands(text, realRoot),
    ...role.results.map((r) => ({ id: `${department}/${r.id}`, ok: Boolean(r.ok), detail: `${r.label}: ${r.detail}` })),
    { id: "own-work", ok: own.ok, detail: own.detail },
  ];
  return { ok: checks.every((c) => c.ok), checks, notMeasured: NOT_MEASURED };
}

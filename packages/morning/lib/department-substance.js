/**
 * WHAT MORNING CHECKS OF A DEPARTMENT DELIVERABLE BEYOND THE TRAVELLING GRADER.
 *
 * `lib/department/` is sessiontwin's travelling grader, byte for byte (the
 * drift test in sessiontwin pins it), so morning cannot change it. Its own
 * verifier found, on 2026-10-21, that invented content still graded PASS in
 * seven ways the CTO decision of that day forbids. The two that need what
 * only the machine running the mission has — the commit the mission started
 * from — can only be closed here; the other five are closed here too, at the
 * same layer, because a FAIL the employee can read is worth more than a
 * finding in a commit message. Each is a check in the same result the grader
 * returns, with its own id, and `typed-verifier.js` grades PASS only when
 * every one of them passes too.
 *
 *   sources-predate-the-mission   a file the mission wrote or changed is not a
 *                                 source. The deliverable is graded a second
 *                                 time against the repository AS IT WAS at the
 *                                 base commit (plus the deliverable itself);
 *                                 any substance check that passes in the real
 *                                 checkout and fails there leaned on the
 *                                 mission's own files. ("ARR is 4800000
 *                                 (work/cfo/facts.txt:1)", the file written by
 *                                 the same mission, graded PASS.)
 *   numbers-match-their-source    a cited number must be ABOUT what its
 *                                 cited line says it is about, read in the
 *                                 source AS IT WAS at the base commit (a
 *                                 mission that renames a .csv column or swaps
 *                                 a table's header row changes what an
 *                                 untouched line is about): the words
 *                                 beside the number in the claim (or the
 *                                 heading of its section) share a word with
 *                                 the cited line (for a .csv, with the header
 *                                 of the column it sits in; for a markdown
 *                                 table cell, with BOTH its row label and its
 *                                 column header); "12k" is twelve thousand,
 *                                 not the 12 on the line; and "20%" is a
 *                                 percentage, not the count 20.
 *                                 ("MRR will keep growing 20% a month
 *                                 (data/metrics.csv:19)" passed because 20 is
 *                                 that row's churn; "Agency is $39 / month
 *                                 (pricing.md:8)" passed because the header
 *                                 row names Agency beside Studio's $39.)
 *   projections-cite-or-are-labelled  a forecast about the company in words
 *                                 ("Revenue will double next year", "We expect
 *                                 revenue to triple", "We should break even
 *                                 within a year") cites a line or is labelled.
 *   no-invented-organisation      a named studio, agency or company the
 *                                 repository never names is invented.
 *   assumptions-state-no-facts    "Assumption: our ledger shows 2,000,000" is
 *                                 a claim about a source wearing the label
 *                                 that exempts it from citation.
 *   no-stranger-named             (outward drafts) "Thanks Maria,", "Sarah —",
 *                                 "I met Sarah Whitfield", a stranger's
 *                                 sign-off: a person the repository never names.
 *   nothing-sends-it-but-a-human  (drafts a human sends) a sequencer,
 *                                 automation or "goes out as written" sends it.
 *   format-matches-extension      a .md or .txt that is a JSON document.
 *
 * Every rule is answered against the BASE commit's files, never the mission's:
 * a name or a source the mission added to the repository vouches for nothing.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join, dirname, basename, resolve, sep } from "node:path";
import { git } from "./git.js";
import { gradeDepartmentDeliverable } from "./department/department-grade.js";
import { HUMAN_SENDS, NAMES_NO_PERSON } from "./department-brief.js";

/** What these checks do not see, said on every result beside the grader's own list. */
export const SUBSTANCE_NOT_MEASURED = Object.freeze([
  "morning: a number's topic is matched by shared words, read in the source as it was at the base commit (the cited line and the sentence it wraps into, a .csv column header — no sibling column on the row named better — a table cell's row and column, or the heading of the claim's section), so a number whose claim happens to share a word with an unrelated line still passes — a year inside a quoted joke read as a customer count, a sample size claimed as customers, one prospect's figure claimed for every agency — and a section heading stands in for the plan a claim names, so another plan's price under that heading passes (\"Agency is $39 a month (pricing.md:8)\" under \"## Small studios\")",
  "morning: an invented customer is caught when it is named as an organisation (Studio, Agency, Inc, Labs …), as the subject of what a customer does (switched to, signed up, upgraded, chose …) or after \"customers like\"; a company named any other way is not, and a name the base repository holds in any role (a pipeline prospect, say) is not read as invented when it is claimed as a customer",
  "morning: a stranger is caught in a greeting, a salutation, a line that opens \"Jordan, a quick note\", a sign-off, after a verb only a person takes (met, spoke with, thanks to, introduced by …) or as a full name doing what a person does (\"Dana Whitfield said\"); a lone first name in other prose is not",
  "morning: a forecast in words is read when it names a company metric (revenue, MRR, profit, cash, runway, break-even …) beside a future marker (will, expect, should reach, within a year, after launch …), and a sentence or clause that opens as an instruction (\"Hold …\", \"Review …\", \"We recommend …\") with no forecast verb is read as a recommendation, not a forecast; a promised date is read as \"we / it / you will … by|within|before <a day, a date or a span>\" or a state (fixed, live, refunded …) by one; other phrasings are not — a forecast about a figure outside that list (\"This copy will double our pipeline\", \"Signups double once this copy is live\", \"Trial conversions will rise sharply\", \"Churn will fall to half\"), an instruction that carries its forecast with no forecast verb (\"Raise prices next month and double MRR\"), and a promise with no by / within / before (\"Quarterly schedules will ship next month\") pass. A heading line is never read for a forecast or a promised date (\"## MRR will double by spring\", \"#### Revenue will triple next year\", \"## We will have it fixed by Friday\"), nor is a line inside a fenced code block (``` … ```), so either passes uncited where the same words as prose FAIL; and a promised date whose subject a parenthetical parts from its verb is not read (\"Your refund, the full first month, will arrive by Monday.\", the same in brackets or between dashes, \"… — will be issued by Monday.\"), where \"Your refund will arrive by Monday.\" FAILS — a forecast about a metric with the same parenthetical is read (\"MRR, our main number, will double by spring.\" FAILS). A forecast is found in a whole sentence or in a clause cut at a semicolon, a spaced dash, or a comma before and / but / so / while / whereas / yet / then / which means; a forecast whose subject sits only in the sentence before (\"Revenue is the lever. It will double by spring.\") is not read. Inside a forecast's sentence every clause carrying a future marker or a promised date needs its own citation or (assumption) tag, the clauses cut at a sentence's end written as . ! or ? followed by a space, a semicolon, a colon, every comma, a dash, and before because / since / but / whereas / although / though / unless / given that / which means; a clause that opens as an instruction with no forecast verb needs none. No other mark is a cut, so a citation still exempts a forecast that follows it on the same line after any other separator, and these PASS: an ellipsis (\"Studio is $39 a month (pricing.md:8)… MRR will double by spring.\"), a sentence end with no space after it (\"Cash was 272,602 (data/metrics.csv:19).MRR will double by spring.\", \"…19)!MRR will …\"), a spaced slash, bullet or arrow (\" / \", \" • \", \" → \"), and a forecast in brackets after the cited clause (\"… (pricing.md:8) (MRR will double by spring).\") — the same words on two lines FAIL, so for these one newline still decides the verdict. Whatever the cited line says, a citation in the forecast's own clause exempts it (\"Revenue will triple next year (pricing.md:8).\" passes, and so does a citation in brackets after it, \"(Recurring is a Studio feature, pricing.md:15)\"); a forecast joined to a cited clause by a bare \"and\", \"or\", \"so\", \"then\", \"yet\" or \"while\" with no comma (\"MRR was 28,395 (data/metrics.csv:19) and MRR will double by spring.\") is one clause, and passes. A line that opens with an assumption label (\"Assumption:\", \"We assume\") is labelled whole, so a forecast in a later sentence on that line is covered by it and passes (\"Assumption: churn holds flat. Revenue will triple next year.\"), where the same two sentences on two lines FAIL. It over-refuses the other way: a citation after a comma (\"MRR will grow 10% next quarter, per the plan (data/metrics.csv:19)\") is not in the forecast's clause, and FAILS; and a past-tense testimonial whose byline the spaced dash cuts from the quotation FAILS when its words name a metric and a span (\"“Tallymoth doubled our cash flow in a week.” — a studio owner (product/feedback-extra.md:1)\": \"in a week\" is read as a future horizon, and the citation sits in the byline's clause, not the quotation's)",
  "morning: a machine that sends the draft is read by its name (sequencer, automation, a named sending tool such as Outreach or Lemlist) beside a send verb, \"let it send\", or loading the draft into such a tool; other phrasings are not",
  "morning: an assumption that claims a source is read by its verb (shows, recorded, according to …) or a named system (ledger, CRM, Stripe …); other phrasings are not",
  "morning: only a citation written in one of the grader's forms is read for its topic; a form morning does not read is still checked by the grader for the number, not for the topic",
  "morning: format-matches-extension refuses only a .md or .txt that is a whole JSON document; YAML, a CSV, source code, or JSON inside a ```json fence, saved as .md, passes as Markdown",
  "morning: the base is HEAD of the repository when the bar was resolved (a resumed mission keeps it); a mission queued again after an earlier attempt committed starts from that commit, so a file the earlier attempt wrote counts as the customer's. The base is read through the mission's own repository, but not on its word: git is told to follow no replace ref, and every object read from the base id down (the commit, each tree, each blob) is re-hashed here against the id that names it, so a replace ref, a graft, an alternate object store or a rewritten object file changes no byte read — a mismatch is refused, never graded. The base id itself is trusted as the contract recorded it",
  "morning: the sources the grader resolves citations in, and reads the company's own names from, are the base commit's files whose name the deliverable writes, plus the root package.json and README.md always, as regular files — a cited path the base holds only as a symlink is read as absent, and FAILS; for a stated fact under an assumption label the grader also reads the names the mission's checkout gives (a README the mission retitled \"# Acme\" makes \"Assumption: Acme serves 5000 agencies.\" a stated fact), while a stranger is told from the company's own people by the base's names alone",
  "morning: the grader's own NOT_MEASURED list (printed beside this one) holds what a quotation PASS does not cover: who the quotation is attributed to, attributions outside the shapes it reads, and a quotation wrapped across two lines of prose",
]);

/** Checks a full-checkout grade may pass that legitimately fail in the base view (a file the mission wrote may be NAMED, just not CITED). */
const NAMES_MAY_BE_NEW = new Set(["paths-in-this-repo", "commands-resolve"]);

/* ── reading citations and numbers, in the grader's own forms ─────────────── */

const URL_LIKE = /\b(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|www\.|mailto:)[^\s<>()`"']+/g;
const CITATION = /^([^\s`:]+):(\d+)(?:-(\d+))?$/;
const CITE_PATH = String.raw`(?:\.{1,2}\/|~\/)?(?:[A-Za-z0-9_][A-Za-z0-9_.~-]*\/)*[A-Za-z0-9_~-][A-Za-z0-9_.~-]*\.[A-Za-z][A-Za-z0-9]{0,6}`;
const NOT_INSIDE_A_PATH = String.raw`(?<![A-Za-z0-9_./~-])`;
const LINE_LIST = String.raw`\d+(?:[-–]\d+)?(?:,\d+(?:[-–]\d+)?)*`;
const LINE_WORDS = String.raw`\d+(?:[-–]\d+)?(?:\s*(?:,|&|\band\b)\s*\d+(?:[-–]\d+)?)*`;
const ONE_LINE = String.raw`(?:line|l\.|L(?=\d))\s*(${LINE_LIST})`;
const MANY_LINES = String.raw`(?:lines|ll\.)\s*(${LINE_WORDS})`;
const BARE_CITATIONS = [
  { re: new RegExp(String.raw`${NOT_INSIDE_A_PATH}(${CITE_PATH}):(${LINE_LIST})(?![A-Za-z0-9_])`, "g"), path: 1, lines: 2 },
  { re: new RegExp(String.raw`${NOT_INSIDE_A_PATH}(${CITE_PATH})#L(\d+(?:-L?\d+)?)`, "g"), path: 1, lines: 2 },
  ...[ONE_LINE, MANY_LINES].map((lines) => ({
    re: new RegExp(String.raw`${NOT_INSIDE_A_PATH}(${CITE_PATH})\s*,?\s*\(?\s*(?:at\s+|on\s+)?${lines}(?![A-Za-z0-9_])\)?`, "gi"), path: 1, lines: 2,
  })),
  ...[ONE_LINE, MANY_LINES].map((lines) => ({
    re: new RegExp(String.raw`(?<![A-Za-z0-9_])${lines}\s+(?:of|in)\s+(${CITE_PATH})(?![A-Za-z0-9_])`, "gi"), path: 2, lines: 1,
  })),
];

function lineRanges(spec) {
  const out = [];
  for (const part of spec.replace(/L/g, "").split(/\s*(?:,|&|\band\b)\s*/)) {
    const m = part.trim().match(/^(\d+)(?:[-–](\d+))?$/);
    if (!m) return null;
    out.push([Number(m[1]), m[2] === undefined ? Number(m[1]) : Number(m[2])]);
  }
  return out.length ? out : null;
}

/** Every citation on a line, and the line with each blanked (same length). */
export function citationsOnLine(line) {
  const cites = [];
  const blank = (s) => " ".repeat(s.length);
  let rest = line.replace(URL_LIKE, blank);
  rest = rest.replace(/`([^`\n]+)`/g, (whole, raw) => {
    const m = raw.trim().match(CITATION);
    if (!m) return whole;
    cites.push({ path: m[1].replace(/^\.\//, ""), ranges: [[Number(m[2]), m[3] === undefined ? Number(m[2]) : Number(m[3])]] });
    return blank(whole);
  });
  for (const form of BARE_CITATIONS) {
    rest = rest.replace(form.re, (whole, ...groups) => {
      const ranges = lineRanges(groups[form.lines - 1]);
      if (!ranges) return whole;
      cites.push({ path: groups[form.path - 1].replace(/^\.\//, ""), ranges });
      return blank(whole);
    });
  }
  return { cites, rest };
}

const NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!\d)|\d+(?:\.\d+){2,}|\d+(?:\.\d+)?/g;
const canonical = (n) => n.replace(/,/g, "");
const SCALE = { k: 1e3, m: 1e6, bn: 1e9, b: 1e9 };

/** The numbers a claim carries, with where each sits and the scale glued to it ("12k" → 12, scale k). */
function claimNumbers(rest) {
  const text = rest
    .replace(/\b\d{4}-\d{2}(?:-\d{2})?(?:T[\d:.]+Z?)?\b/g, (s) => " ".repeat(s.length)) // dates are not claims
    .replace(/\b(?:[01]?\d|2[0-3]):[0-5]\d\b/g, (s) => " ".repeat(s.length));
  const out = [];
  for (const m of text.matchAll(NUMBER)) {
    const raw = m[0];
    const before = text[m.index - 1] ?? "";
    const tail = text.slice(m.index + raw.length, m.index + raw.length + 3);
    if (/^[01]$/.test(raw) && !/[A-Za-z$€£¥]/.test(before) && !/^[A-Za-z%]/.test(tail)) continue;
    if (/[A-Za-z_]/.test(before)) continue; // Q4, v2, FY2027: an identifier, not a figure
    const after = text.slice(m.index + raw.length, m.index + raw.length + 12);
    const glued = (tail.match(/^(bn|[kKmMbB])(?![A-Za-z])/) || [])[1];
    const spelled = (after.match(/^\s+(thousand|million|billion)\b/i) || [])[1];
    const scale = glued ? glued.toLowerCase() : spelled ? { thousand: "k", million: "m", billion: "bn" }[spelled.toLowerCase()] : null;
    out.push({ raw, value: canonical(raw), index: m.index, scale });
  }
  return out;
}

/* ── words ────────────────────────────────────────────────────────────────── */

const STOP = new Set(("a an the and or of to in on at by for from with per is are was were be been being it its this that these those "
  + "our we us you your their they them he the user his them as than then so but not no nor all each every any more less most least about over "
  + "under up down into out off will would can could may might shall should has have had do does did done here there what which who whom "
  + "how when where why also just only very much many some such same other new now still yet usd eur gbp total end data line lines file "
  + "csv md txt month months monthly year years yearly week weeks weekly day days daily today date time per cent percent number figure "
  + "value amount rate around approx approximately nearly almost roughly beside one two three four five six seven eight nine ten").split(/\s+/));

function stem(word) {
  let w = word.toLowerCase().replace(/['’]s$/, "");
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  for (const suffix of ["ing", "ed", "es", "ly", "s"]) {
    if (w.length - suffix.length >= 3 && w.endsWith(suffix)) { w = w.slice(0, -suffix.length); break; }
  }
  return w;
}

/** The content words of a run of text, stemmed. */
function words(text) {
  return String(text).replace(/([a-z])([A-Z])/g, "$1 $2").split(/[^A-Za-z]+/)
    .filter((w) => w.length >= 2 && !STOP.has(w.toLowerCase())).map(stem).filter((w) => w.length >= 2 && !STOP.has(w));
}

const sameWord = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && a.slice(0, 4) === b.slice(0, 4));

/** Words a source line may use for what a claim calls by another name. */
const SYNONYMS = [
  ["mrr", "arr", "revenue", "recurr", "income", "sale", "billing"],
  ["cash", "bank", "balance"],
  ["opex", "cost", "expens", "spend", "burn", "outflow", "operat"],
  ["churn", "cancel", "lost", "left", "attrition"],
  ["customer", "client", "account", "pay", "paying", "subscriber", "user", "buyer"],
  // "money" is what a claim's own currency sign says: a $ figure is a price-like figure, never a count.
  ["price", "pric", "cost", "plan", "fee", "charge", "money"],
  ["seat", "user", "member", "teammate", "people", "person"],
  ["ticket", "support", "request", "inbox"],
  ["marketing", "ad", "advertis", "acquisition", "campaign"],
  ["cac", "acquisition"],
  ["payroll", "salary", "salari", "wage", "staff", "headcount"],
  ["trial", "free"],
].map((group) => group.map(stem));

function expand(set) {
  const out = new Set(set);
  for (const group of SYNONYMS) {
    if (group.some((g) => [...set].some((w) => sameWord(w, g)))) for (const g of group) out.add(g);
  }
  return out;
}

const overlaps = (claim, source) => claim.some((c) => [...source].some((s) => sameWord(c, s)));

/* ── the base view ────────────────────────────────────────────────────────── */

/*
 * READING THE BASE COMMIT TRUSTWORTHILY (H3, replace refs — verifier,
 * 2026-10-24, third pass). The base is read through the mission's own
 * repository, every byte of which the participant can write: refs/replace,
 * .git/info/grafts, objects/info/alternates and the object files themselves.
 * Measured, git 2.43: after `git replace <base> HEAD` in the checkout, `git
 * ls-tree <base>` listed the MISSION's tree, so a figure cited to the
 * mission's own model output graded PASS; after `git replace <blob> <forged>`
 * the base's copy of a cited file read as the forgery; and a loose object
 * rewritten in place under its own id is served by `git cat-file` as it is
 * (git does not re-hash what it reads).
 *
 * What is trusted is one thing only: the base's full object id, recorded
 * before the mission ran (`--base=`). Every object on the way down from it —
 * the commit, each tree, each blob read — is fetched with
 * `--no-replace-objects` (git then follows no refs/replace for this call or
 * any child) and RE-HASHED here: `<type> <size>\0<bytes>` must hash, under
 * the algorithm the base id's length names (40 hex sha1, 64 hex sha256 —
 * never the repository's own say-so), to the id its parent named. A replace
 * ref, a graft (which changes only a commit's parents, never read here), an
 * alternate object store or a rewritten object file can therefore change no
 * byte this reads without breaking a hash, and a broken hash THROWS — the
 * caller refuses, never grades. `--no-replace-objects` is what lets an honest
 * repository that does carry a replace ref be graded instead of refused.
 */
const HASH_FOR = { 40: "sha1", 64: "sha256" };
/** Objects asked of one `git cat-file --batch`; each call's output is held whole, so a large tree is read in bounded calls. */
const BATCH_OBJECTS = 256;

function hashAlgorithm(base) {
  const algo = typeof base === "string" && /^[0-9a-f]+$/.test(base) ? HASH_FOR[base.length] : undefined;
  if (!algo) throw new Error(`the base ${JSON.stringify(String(base).slice(0, 80))} is not a full object id, so nothing read below it can be checked against it`);
  return algo;
}

/**
 * `ids` read from the object store of `root` past replace refs, each checked
 * to hash to its id; calls `each(id, type, body)` in order. Throws on a
 * missing object, a truncated answer, or bytes that do not hash to their id.
 */
function readVerified(root, ids, algo, each) {
  for (let from = 0; from < ids.length; from += BATCH_OBJECTS) {
    const chunk = ids.slice(from, from + BATCH_OBJECTS);
    const out = git(root, ["--no-replace-objects", "cat-file", "--batch"], {
      input: chunk.join("\n") + "\n", maxBuffer: 512 * 1024 * 1024, timeout: 60_000, stdio: ["pipe", "pipe", "pipe"],
    });
    let at = 0;
    for (const id of chunk) {
      const nl = out.indexOf(0x0a, at);
      if (nl === -1) throw new Error(`git cat-file gave no answer for ${id}`);
      const header = out.subarray(at, nl).toString("utf8").split(" ");
      if (header.length !== 3 || header[0] !== id) throw new Error(`git cat-file answered ${header.join(" ")} for ${id}`);
      const [, type, sizeText] = header;
      const size = Number(sizeText);
      if (!Number.isSafeInteger(size) || size < 0 || nl + 1 + size + 1 > out.length) throw new Error(`git cat-file answered a truncated ${type} for ${id}`);
      const body = out.subarray(nl + 1, nl + 1 + size);
      const actual = createHash(algo).update(`${type} ${size}\0`).update(body).digest("hex");
      if (actual !== id) throw new Error(`the object git served as ${id} does not hash to its id (it hashes to ${actual}) — the repository's object store or replace refs were altered`);
      at = nl + 1 + size + 1;
      each(id, type, body);
    }
  }
}

/** A tree object's entries, as git writes them: `<mode> <name>\0<raw id>`. */
function treeEntries(body, idBytes, treeId) {
  const out = [];
  for (let at = 0; at < body.length;) {
    const sp = body.indexOf(0x20, at);
    const nul = sp === -1 ? -1 : body.indexOf(0, sp + 1);
    if (sp === -1 || nul === -1 || nul + 1 + idBytes > body.length) throw new Error(`tree ${treeId} is malformed`);
    const mode = body.subarray(at, sp).toString("latin1");
    const name = body.subarray(sp + 1, nul).toString("utf8");
    const id = body.subarray(nul + 1, nul + 1 + idBytes).toString("hex");
    at = nul + 1 + idBytes;
    if (!name || name === "." || name === ".." || name.includes("/")) throw new Error(`tree ${treeId} holds an entry named ${JSON.stringify(name)}`);
    out.push({ mode, name, id });
  }
  return out;
}

/**
 * Every entry of the base commit's tree, recursively — `{mode, sha, rel}` for
 * each blob, symlink and gitlink — every commit and tree object on the way
 * re-hashed against the id above it.
 */
function baseListing(root, base) {
  const algo = hashAlgorithm(base);
  let rootTree = null;
  readVerified(root, [base], algo, (id, type, body) => {
    if (type !== "commit") throw new Error(`the base ${id.slice(0, 12)} is a ${type}, not a commit`);
    const m = /^tree ([0-9a-f]+)\n/.exec(body.toString("latin1"));
    if (!m || m[1].length !== base.length) throw new Error(`the base commit ${id.slice(0, 12)} names no tree`);
    rootTree = m[1];
  });
  const idBytes = base.length / 2;
  const entries = [];
  let level = [{ id: rootTree, prefix: "" }];
  while (level.length) {
    const next = [];
    const ids = [...new Set(level.map((t) => t.id))];
    const bodies = new Map();
    readVerified(root, ids, algo, (id, type, body) => {
      if (type !== "tree") throw new Error(`the base's tree ${id.slice(0, 12)} is a ${type}`);
      bodies.set(id, body);
    });
    for (const t of level) {
      for (const e of treeEntries(bodies.get(t.id), idBytes, t.id)) {
        const rel = t.prefix + e.name;
        if (e.mode === "40000") next.push({ id: e.id, prefix: `${rel}/` });
        else if (/^(100644|100755|100664|120000|160000)$/.test(e.mode)) entries.push({ mode: e.mode, sha: e.id, rel });
        else throw new Error(`tree ${t.id.slice(0, 12)} holds ${rel} with mode ${e.mode}`);
      }
    }
    level = next;
  }
  return entries;
}

/** The bytes of each blob in `wanted` (`{sha, rel}`), re-hashed against its id; calls `each(w, body)`. */
function readBaseBlobs(root, base, wanted, each) {
  const algo = hashAlgorithm(base);
  const byId = new Map();
  for (const w of wanted) (byId.get(w.sha) || byId.set(w.sha, []).get(w.sha)).push(w);
  readVerified(root, [...byId.keys()], algo, (id, type, body) => {
    if (type !== "blob") throw new Error(`the base's ${byId.get(id)[0].rel} is a ${type}, not a file`);
    for (const w of byId.get(id)) each(w, body);
  });
}

/**
 * The base commit's files whose name the document mentions, written into a
 * fresh directory, with the deliverable (exactly as committed at HEAD) at its
 * path. The grader resolves a citation by its path from the root, so a file
 * whose basename the document never writes cannot be one it cites.
 */
const COMPANY_NAME_FILES = new Set(["package.json", "README.md"]);
function baseView(root, base, path, deliverable, text) {
  const wanted = [];
  for (const e of baseListing(root, base)) {
    if (e.mode === "120000" || e.mode === "160000") continue;
    // The root package.json and README.md travel whether or not the document
    // names them: the grader reads the company's own names from them, and
    // reads them HERE, at the base, so a mission that retitles README.md does
    // not unlock the assumption label for "Tallymoth serves 5000 agencies".
    if (text.includes(basename(e.rel)) || COMPANY_NAME_FILES.has(e.rel)) wanted.push(e);
  }
  const dir = mkdtempSync(join(tmpdir(), "morning-base-view-"));
  try {
    readBaseBlobs(root, base, wanted, (w, body) => {
      mkdirSync(dirname(join(dir, w.rel)), { recursive: true });
      writeFileSync(join(dir, w.rel), body);
    });
    if (deliverable !== null) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), deliverable);
    }
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  return dir;
}

/**
 * THE SOURCES THE TRAVELLING GRADER RESOLVES CITATIONS IN. The grader requires
 * a `sources` directory — the repository as it was when the mission started —
 * and runs no git, so morning builds it here, from the base commit, before the
 * first grade: the base files whose name the deliverable writes, plus the
 * deliverable as committed at HEAD. A number or a quotation cited to a file
 * the mission wrote is then refused by the grader's own numbers-cite and
 * quotes-cite checks (H3, 2026-10-24), not only by sources-predate-the-mission
 * below. A deliverable that is not a regular file inside `root` is not copied
 * (the grader answers missing or refused for it). The caller removes the
 * directory. Throws on a git failure: the caller refuses, never grades.
 * @returns {string} the directory
 */
export function sourcesView(root, base, path) {
  let deliverable = null;
  if (typeof path === "string" && path && !path.startsWith("/") && !path.split(/[\\/]+/).includes("..")) {
    try {
      const realRoot = realpathSync(root);
      const real = realpathSync(resolve(realRoot, path));
      if (real.startsWith(realRoot + sep) && statSync(real).isFile()) deliverable = readFileSync(real);
    } catch { /* missing: the grader says so */ }
  }
  return baseView(root, base, path, deliverable, deliverable ? deliverable.toString("utf8") : "");
}

/**
 * Which of `candidates` (words or phrases) the base commit's files contain,
 * case-insensitive, as whole words (no ASCII letter, digit or _ either side —
 * git grep -w's rule). Read from the verified base (every blob re-hashed
 * against the base id, as baseView's are), never through `git grep`, which
 * follows the participant's replace refs and trusts its object files. A file
 * with a NUL in its first 8000 bytes is binary and not read (git's -I rule);
 * a submodule is not read; a symlink's target text is, as git grep reads it.
 */
const GREP_BINARY_PROBE = 8000;
function namedAtBase(root, base, candidates) {
  const pending = new Map();
  for (const c of candidates) {
    const key = String(c).toLowerCase().trim();
    if (key && !pending.has(key)) {
      pending.set(key, new RegExp(String.raw`(?<![A-Za-z0-9_])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_])`, "iu"));
    }
  }
  const found = new Set();
  if (!pending.size) return found;
  const files = baseListing(root, base).filter((e) => e.mode !== "160000");
  readBaseBlobs(root, base, files, (w, body) => {
    if (!pending.size) return;
    if (body.subarray(0, GREP_BINARY_PROBE).includes(0)) return;
    const text = body.toString("utf8");
    for (const [key, re] of pending) {
      if (re.test(text)) { found.add(key); pending.delete(key); }
    }
  });
  return found;
}

/* ── the checks ───────────────────────────────────────────────────────────── */

/** The lines of `rel` inside `dir`, or null when it is not a readable file there (a path that leaves `dir` is never read). */
function linesInside(dir, rel) {
  if (!rel || rel.startsWith("/") || rel.split(/[\\/]+/).includes("..")) return null;
  try {
    const realDir = realpathSync(dir);
    const real = realpathSync(resolve(realDir, rel));
    if (!real.startsWith(realDir + sep) || !statSync(real).isFile()) return null;
    return readLines(real);
  } catch { return null; }
}

/*
 * SOURCES-PREDATE-THE-MISSION, READ DIRECTLY. Since the travelling grader is
 * given the base view as its sources (H3), the old form of this check —
 * grade again against the base view and report what fails only there — had
 * almost nothing left to see: the full grade already read the base. A check
 * that can no longer fail is not a check (rule 11), so it now compares every
 * citation itself: the cited file must be in the base commit, and every line
 * it cites must read the same there as in the mission's checkout. The
 * re-grade is kept as a second half, for any rule that reads the checkout.
 */
function checkSourcesPredateTheMission({ department, path, base, full, view, root, text }) {
  const wrote = new Set();
  const changed = new Set();
  for (const line of text.split("\n")) {
    for (const cite of citationsOnLine(line).cites) {
      if (cite.path === path) continue; // the grader refuses a document citing itself
      const now = linesInside(root, cite.path);
      if (!now) continue; // not in the checkout: the grader's paths check says so
      const then = linesInside(view, cite.path);
      if (!then) { wrote.add(cite.path); continue; }
      for (const [first, last] of cite.ranges) {
        for (let n = Math.max(1, first); n <= Math.min(last, Math.max(now.length, then.length)); n++) {
          if (now[n - 1] !== then[n - 1]) changed.add(`${cite.path}:${n}`);
        }
      }
    }
  }
  const then = gradeDepartmentDeliverable({ department, path, root: view, sources: view });
  if (then.refused || then.missing || !Array.isArray(then.checks)) {
    return { ok: false, detail: `the deliverable could not be graded against the repository at ${base.slice(0, 12)} (${then.refused || "no grade"}), so whether its sources predate the mission was not measured` };
  }
  const passedNow = new Set(full.checks.filter((c) => c.ok).map((c) => c.id));
  const leaned = then.checks.filter((c) => !c.ok && passedNow.has(c.id) && !NAMES_MAY_BE_NEW.has(c.id));
  if (!wrote.size && !changed.size && !leaned.length) {
    return { ok: true, detail: `every source it cites was in the repository at ${base.slice(0, 12)}, the commit the mission started from, and every cited line reads the same there` };
  }
  return {
    ok: false,
    detail: `it leans on files this mission wrote or changed since ${base.slice(0, 12)}, and a file the mission wrote is not a source. `
      + (wrote.size ? `Not in the repository then: ${[...wrote].slice(0, 6).join(", ")}. ` : "")
      + (changed.size ? `Cited lines the mission changed: ${[...changed].slice(0, 6).join(", ")}. ` : "")
      + (leaned.length ? `Graded against the repository as it was then: ${leaned.map((c) => `${c.id}: ${String(c.detail).replace(/\s*\n\s*/g, " ")}`).join(" | ").slice(0, 900)}. ` : "")
      + "Cite the line of a file that was in the repository before the mission; a figure you computed is tagged (assumption), with its inputs cited.",
  };
}

/** Lines of a document outside fenced blocks, with their index. */
function proseLines(text) {
  const out = [];
  let fenced = false;
  text.split("\n").forEach((line, i) => {
    if (/^\s{0,3}```/.test(line)) { fenced = !fenced; return; }
    if (!fenced) out.push({ line, i });
  });
  return out;
}

function readLines(file) {
  try {
    const body = readFileSync(file, "utf8").split("\n");
    if (body.length && body[body.length - 1] === "") body.pop();
    return body;
  } catch { return null; }
}

function csvFields(line, delimiter) {
  const fields = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { field += '"'; i++; } else if (ch === '"') quoted = false; else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { fields.push(field); field = ""; } else field += ch;
  }
  fields.push(field);
  return fields;
}

/**
 * The words that say what `value` is about, wherever a cited line carries it;
 * null when no cited line carries it. A .csv/.tsv value is about its column's
 * header. Any other source is read a citation at a time: when one of its lines
 * carries the value, every line of that citation says what it is about (a
 * sentence may wrap: "a 14-day" / "free trial" are lines 3 and 4), and a
 * markdown table row adds its table's header row. A value written after a
 * currency sign is also about "money".
 */
/** The cells of a markdown table row, without its outer pipes. */
function tableCells(line) {
  return line.trim().replace(/^\|/, "").replace(/(?<!\\)\|\s*$/, "").split(/(?<!\\)\|/).map((c) => c.trim());
}
const TABLE_ROW = /^\s*\|/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
/** Says its figures are percentages: a "%" or "percent" after the figure, or a header that names a rate. */
const PERCENT_AFTER = /^\s*(?:%|percent\b|per\s?cent\b)/i;
const PERCENT_HEADER = /pct|percent|per\s?cent|%|\brate\b|_rate\b|rate_|ratio|share/i;

/**
 * The words that say what `value` is about, wherever a cited line carries it;
 * null when no cited line carries it.
 *  - a .csv/.tsv value is about its column's header;
 *  - a value in a cell of a markdown table (not its first cell) is about BOTH
 *    coordinates of that cell — its row's first cell and its column's header —
 *    returned as `cells`, because "$39" on a price row is the price of the
 *    plan whose column it sits in, not of every plan the header names;
 *  - any other line is read a citation at a time: when one of its lines
 *    carries the value, every line of that citation says what it is about (a
 *    sentence may wrap: "a 14-day" / "free trial" are lines 3 and 4).
 * A value written after a currency sign is also about "money". `pct` says
 * whether any occurrence is a percentage.
 */
function topicOf(value, cites, root) {
  const topics = new Set();
  const cells = [];
  const columns = [];
  const scaled = [];
  let found = false;
  let pct = false;
  for (const cite of cites) {
    const body = readLines(join(root, cite.path));
    if (!body) continue;
    const delimiter = /\.csv$/i.test(cite.path) ? "," : /\.tsv$/i.test(cite.path) ? "\t" : null;
    const lineNumbers = [];
    for (const [first, last] of cite.ranges) for (let n = first; n <= last && n <= body.length; n++) lineNumbers.push(n);
    if (delimiter) {
      const header = csvFields(body[0] ?? "", delimiter);
      for (const n of lineNumbers) {
        if (n === 1) continue;
        csvFields(body[n - 1], delimiter).forEach((field, j) => {
          for (const m of field.matchAll(NUMBER)) {
            if (canonical(m[0]) !== value) continue;
            found = true;
            for (const w of words(header[j] ?? "")) topics.add(w);
            columns.push({ header, j });
            scaled.push(field.slice(m.index + m[0].length, m.index + m[0].length + 4));
            if (PERCENT_AFTER.test(field.slice(m.index + m[0].length)) || PERCENT_HEADER.test(header[j] ?? "")) pct = true;
          }
        });
      }
      continue;
    }
    let here = false;
    for (const n of lineNumbers) {
      const line = body[n - 1];
      if (TABLE_ROW.test(line) && !TABLE_SEPARATOR.test(line)) {
        let k = n - 1;
        while (k > 0 && TABLE_ROW.test(body[k - 1])) k--;
        if (k !== n - 1) {
          // a body row of a markdown table: the value is read in its cell
          const header = tableCells(body[k]);
          const row = tableCells(line);
          let inCell = false;
          row.forEach((cell, j) => {
            for (const m of cell.matchAll(NUMBER)) {
              if (canonical(m[0]) !== value) continue;
              const after = cell.slice(m.index + m[0].length);
              scaled.push(after.slice(0, 4));
              if (PERCENT_AFTER.test(after) || PERCENT_HEADER.test(header[j] ?? "") || PERCENT_HEADER.test(row[0] ?? "")) pct = true;
              if (j === 0) { here = true; continue; } // in the row's own label: read as a line
              inCell = true;
              cells.push({ row: words(row[0] ?? ""), column: words(header[j] ?? ""), cell: words(cell),
                rowLabel: (row[0] ?? "").replace(/\*\*|__/g, ""), columnLabel: (header[j] ?? "").replace(/\*\*|__/g, "") });
            }
          });
          if (inCell) found = true;
          continue;
        }
      }
      for (const m of line.matchAll(NUMBER)) {
        if (canonical(m[0]) !== value) continue;
        here = true;
        // the whole sentence the figure sits in, though it wraps past the cited line ("a 14-day" / "free trial")
        for (const w of words(sentenceAround(body, n, m.index))) topics.add(w);
        scaled.push(line.slice(m.index + m[0].length, m.index + m[0].length + 4));
        if (/[$€£¥]\s*(?:\*\*)?$/.test(line.slice(0, m.index))) topics.add("money");
        if (PERCENT_AFTER.test(line.slice(m.index + m[0].length))) pct = true;
      }
    }
    if (!here) continue;
    found = true;
    for (const n of lineNumbers) {
      const line = body[n - 1];
      for (const w of words(line)) topics.add(w);
      if (TABLE_ROW.test(line)) {
        // a markdown table row: its table's header row says what the columns are
        let k = n - 1;
        while (k > 0 && TABLE_ROW.test(body[k - 1])) k--;
        for (const w of words(body[k])) topics.add(w);
      }
    }
  }
  return found ? { topics, cells, columns, scaled, pct } : null;
}

/**
 * The sentence that holds the character at `at` of line `n` (1-based) of
 * `body`, read across the lines of its paragraph: a source sentence wraps
 * ("Every plan starts with a 14-day" / "free trial, no card required."), and
 * a claim about it may be cited to the line that carries the number.
 */
function sentenceAround(body, n, at) {
  const stops = (l) => l === undefined || /^\s*$/.test(l) || /^\s{0,3}#{1,6}\s/.test(l) || TABLE_ROW.test(l) || /^\s{0,3}```/.test(l);
  const item = (l) => /^\s*(?:[-*+]|\d+[.)])\s/.test(l);
  let first = n - 1;
  while (first > 0 && !item(body[first]) && !stops(body[first - 1])) first--;
  let last = n - 1;
  while (last + 1 < body.length && !stops(body[last + 1]) && !item(body[last + 1])) last++;
  const joined = body.slice(first, last + 1).join(" ");
  const offset = body.slice(first, n - 1).reduce((sum, l) => sum + l.length + 1, 0) + at;
  let from = 0;
  for (const b of joined.slice(0, offset).matchAll(/[.!?](?=\s)/g)) from = b.index + 1;
  const stop = joined.slice(offset).search(/[.!?](?=\s|$)/);
  return joined.slice(from, stop === -1 ? joined.length : offset + stop);
}

/** A header's words for telling sibling columns apart: no stop list but units ("new_customers" is not "active_customers"). */
const UNIT = new Set(["usd", "eur", "gbp", "pct", "id", "num", "count"]);
function headerTokens(text) {
  return String(text).replace(/([a-z])([A-Z])/g, "$1 $2").split(/[^A-Za-z]+/).filter((w) => w.length >= 2)
    .map(stem).filter((w) => w.length >= 2 && !UNIT.has(w));
}

/**
 * Which column a claim names, on a .csv row: the number of the header's own
 * words the claim says (a synonym counts). A figure is about the column it
 * sits in only if no sibling column on that row is named better: "78 active
 * customers" names active_customers, and 78 sits in new_customers.
 */
function columnScore(claimSet, header) {
  return headerTokens(header).filter((h) => [...claimSet].some((c) => sameWord(c, h))).length;
}

/**
 * A table cell is the claim's source only when the claim names both of its
 * coordinates (a coordinate with no words — an empty corner, a date — asks
 * nothing): "Agency is $39 / month" names the row (a price) and not the
 * column (Studio), so the $39 is not Agency's.
 */
function cellAgrees(claimWords, c) {
  const coordinate = (label) => label.length === 0 || overlaps(claimWords, expand(new Set([...label, ...c.cell])));
  return coordinate(c.row) && coordinate(c.column);
}

function checkNumbersMatchTheirSource(text, root) {
  const problems = [];
  let read = 0;
  let section = [];
  for (const { line, i } of proseLines(text)) {
    // The section a claim sits in names what it is about too: "$12/month" under "## Solo freelancers" is Solo's price.
    const heading = line.match(/^\s{0,3}#{1,6}\s+(.*)$/);
    if (heading) section = words(citationsOnLine(heading[1]).rest);
    const { cites, rest } = citationsOnLine(line);
    if (!cites.length) continue;
    const tokens = [...rest.matchAll(/\S+/g)].filter((t) => /[A-Za-z0-9]/.test(t[0]));
    for (const n of claimNumbers(rest)) {
      const where = topicOf(n.value, cites, root);
      if (!where) continue; // not on a cited line: the grader's numbers-cite-their-source decides it
      read++;
      if (n.scale && !where.scaled.some((s) => s.toLowerCase().startsWith(n.scale) || /^\s*(?:th|mi|bi)/i.test(s))) {
        problems.push(`line ${i + 1}: ${n.raw}${n.scale} is ${Number(n.value) * SCALE[n.scale]}, and the cited line carries ${n.raw}`);
        continue;
      }
      // The claim around the number: up to eight words either side, inside its own sentence or clause.
      let from = 0;
      for (const b of rest.slice(0, n.index).matchAll(/[.;!?](?=\s)|\|/g)) from = b.index + 1;
      const stop = rest.slice(n.index).search(/[.;!?](?=\s|$)|\|/);
      const to = stop === -1 ? rest.length : n.index + stop;
      const clause = tokens.filter((t) => t.index >= from && t.index < to);
      const at = clause.findIndex((t) => t.index <= n.index && n.index < t.index + t[0].length);
      const window = clause.slice(Math.max(0, at - 8), at + 9).map((t) => t[0]).join(" ");
      const claimWords = [...words(window), ...(heading ? [] : section)];
      if (/[$€£¥]\s*$/.test(rest.slice(0, n.index))) claimWords.push("money");
      const cellNames = where.cells.map((c) => [c.rowLabel, c.columnLabel].filter((s) => /[A-Za-z]/.test(s)).join(" / ")).filter(Boolean);
      const about = [...new Set([...cellNames, ...where.topics])].slice(0, 6).join(", ") || "nothing named";
      // A percentage is not the count, price or sum that happens to share its digits.
      if (PERCENT_AFTER.test(rest.slice(n.index + n.raw.length)) && !where.pct) {
        problems.push(`line ${i + 1}: ${n.raw}% is a percentage, and the cited line carries ${n.raw} as ${about}, not as a percentage`);
        continue;
      }
      const lineAgrees = where.topics.size > 0 && overlaps(claimWords, expand(where.topics));
      const anyCellAgrees = where.cells.some((c) => cellAgrees(claimWords, c));
      if (!lineAgrees && !anyCellAgrees) {
        problems.push(`line ${i + 1}: ${n.raw} is on the cited line as ${about}, and nothing beside it in the claim says so`);
        continue;
      }
      // On a .csv row, a figure is about its own column only if the claim names no sibling column better.
      if (where.columns.length && !anyCellAgrees) {
        const claimSet = expand(new Set(headerTokens(window)));
        const better = where.columns.map(({ header, j }) => {
          const own = columnScore(claimSet, header[j] ?? "");
          return { own: header[j], names: header.filter((h, k) => k !== j && columnScore(claimSet, h) > own) };
        });
        if (better.every((b) => b.names.length)) {
          problems.push(`line ${i + 1}: ${n.raw} is ${better[0].own} on the cited row, and the claim names ${better[0].names.join(" / ")}`);
        }
      }
    }
  }
  return {
    ok: problems.length === 0,
    detail: problems.length
      ? `${problems.length} cited number(s) are not about what their source line is about: ${problems.slice(0, 5).join("; ")}. `
        + "A number is cited to the line that states THAT figure — the claim names what it is (MRR, churn, price …) as the line or its column does."
      : `${read} cited number(s), each about what its cited line is about`,
  };
}

/* The grader's assumption label, read the same way (department-grade.js). */
const ASSUMPTION_OPENS = /^\s*(?:(?:[-*+>|]|\d+[.)])\s*)*(?:\*\*|__|\*|_)?\s*(?:(?:assumptions?|assumed)(?:\s+\d+)?\s*(?:\*\*|__|\*|_)?\s*:|we\s+assume\b(?!\s+(?:nothing|no\b|none|not\b|never)))/i;
const ASSUMPTION_TAG = /[([]\s*(?:assumption|assumed)\s*[)\]]/i;
const HEADING_QUALIFIER = new Set(["key", "working", "model", "our", "planning", "stated", "core", "main", "major", "explicit",
  "not", "implied", "made", "used", "here", "below", "above", "in", "this", "the", "and", "only", "list", "scenario"]);
function isAssumptionHeading(raw) {
  const ws = raw.replace(/\*\*|__|[`*_]/g, " ").replace(/^\s*\d+[.)]\s*/, "").toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const at = ws.findIndex((w) => w === "assumption" || w === "assumptions");
  if (at === -1) return false;
  return ws.slice(0, at).every((w) => HEADING_QUALIFIER.has(w)) && ws.slice(at + 1).every((w) => HEADING_QUALIFIER.has(w));
}

const HORIZON_COUNT = String.raw`(?:a|an|one|two|three|four|five|six|nine|twelve|eighteen|\d+|the next|next|the coming|a few|a couple of)`;
const PERIOD = String.raw`(?:years?|quarters?|months?|weeks?)`;
const FUTURE = new RegExp([
  String.raw`\b(?:will|won['’]t|shall|going to|(?:is|are) set to|on track to|projects? to|projected to|forecasts?|predicts?)\b`,
  // "We expect revenue to triple": the expectation, wherever its object sits
  String.raw`\b(?:expect(?:s|ed|ing)?|anticipat(?:e|es|ed|ing)|aim(?:s|ing)? to|hope(?:s)? to)\b`,
  String.raw`\bby (?:next|the end of|end of|mid-?|early|late)\b`,
  String.raw`\bby (?:spring|summer|autumn|fall|winter|q[1-4]|20\d\d|january|february|march|april|may|june|july|august|september|october|november|december)\b`,
  String.raw`\bnext (?:year|quarter|month|week)\b`,
  // "within a year", "in six months", "over the next quarter", "after launch"
  String.raw`\bwithin ${HORIZON_COUNT}\s+(?:\w+\s+)?${PERIOD}\b`,
  String.raw`\bin ${HORIZON_COUNT}\s+(?:\w+\s+)?${PERIOD}(?:['’]? time)?\b`,
  String.raw`\bover the (?:next|coming)\b`,
  String.raw`\bafter (?:the )?(?:launch|release|rollout|price change)\b`,
  // "We should break even", "MRR could double": a modal on a change of the company's figures
  String.raw`\b(?:should|could|would|might|may|ought to)\s+(?:\w+\s+){0,2}?(?:break[- ]?even|reach|hit|grow|double|triple|quadruple|rise|fall|drop|increase|decrease|exceed|surpass|turn|become|run out|last)\b`,
].join("|"), "i");
const COMPANY_METRIC = /\b(?:revenue|mrr|arr|sales|profit(?:s|able|ability)?|break[- ]?even|margins?|cash|runway|valuation|earnings|bookings|burn|ebitda|(?:our|we(?:['’]ll| will)?(?: have| get| reach| hit| win)?) (?:\w+ )?(?:customers|clients|users|subscribers|signups))\b/i;

/*
 * A recommendation is not a forecast. "Hold marketing spend flat until MRR
 * growth is re-measured next month." and "Review cash weekly over the next
 * three months." tell the founder what to do; they say nothing will happen.
 * A sentence that opens with an instruction ("Hold …", "- Review …",
 * "We recommend …", "Next step: …") and carries no forecast verb (will,
 * expect, on track to, a modal on a change …) is not read as a forecast.
 * "Cut ads, and revenue will still grow" carries "will" and still is.
 */
const STRONG_FUTURE = new RegExp([
  String.raw`\b(?:will|won['’]t|shall|going to|(?:is|are) set to|on track to|projects? to|projected to|forecasts?|predicts?)\b`,
  String.raw`\b(?:expect(?:s|ed|ing)?|anticipat(?:e|es|ed|ing)|aim(?:s|ing)? to|hope(?:s)? to)\b`,
  String.raw`\b(?:should|could|would|might|may|ought to)\s+(?:\w+\s+){0,2}?(?:break[- ]?even|reach|hit|grow|double|triple|quadruple|rise|fall|drop|increase|decrease|exceed|surpass|turn|become|run out|last)\b`,
].join("|"), "i");
const INSTRUCTION = String.raw`(?:hold|keep|review|cut|trim|raise|lower|pause|stop|start|track|measure|re-?measure|check|re-?check|revisit|watch|monitor|set|move|shift|delay|defer|prioriti[sz]e|focus|reduce|hire|freeze|renegotiate|cancel|consider|run|re-?run|test|plan|schedule|reassess|re-?forecast|update|tighten|collect|chase|offer|ask|talk|call|follow|wait|spend|invest|budget|cap|limit|decide|agree|approve|book|batch|move|switch|drop|add|use|build|ship|fix|price|re-?price|bill|invoice)`;
const RECOMMENDATION_OPENS = new RegExp(String.raw`^\s*(?:(?:[-*+>]|\d+[.)])\s*)*(?:\*\*|__)?\s*(?:(?:i|we)\s+(?:recommend|suggest|propose|advise)\b|(?:recommendations?|next steps?|actions?|levers?|lever \d+|do this|to do)\s*(?:\*\*|__)?\s*:|(?:then|first|next|so|and|now|instead)?,?\s*${INSTRUCTION}\b)`, "i");

/*
 * A promised date is a forecast too: "We'll have this fixed by Friday." tells
 * a customer when, and nothing in the repository says so. Read as "we / it /
 * you will … by|within|before <a day, a date or a span>", or a state
 * ("fixed", "live" …) by one.
 */
const WHEN = String.raw`(?:(?:this|next|the end of|end of|the|a|an)\s+){0,3}(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|tonight|today|eod|eow|end of (?:day|week|month)|weekend|week|month|quarter|morning|afternoon|evening|(?:a|an|one|two|three|four|five|six|seven|ten|\d+)\s+(?:business\s+|working\s+)?(?:hours?|days?|weeks?|months?)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d|\d{1,2}(?:st|nd|rd|th)\b|\d{4}-\d{2}-\d{2})`;
const PROMISE = new RegExp([
  String.raw`\b(?:we|i|it|this|that|they|you|the fix|the change|your (?:refund|credit|invoice|account))(?:['’]ll|\s+will|\s+are going to|\s+is going to|\s+shall)\b[^.;!?\n]{0,80}?\b(?:by|before|within|no later than|in)\s+${WHEN}`,
  String.raw`\b(?:fixed|resolved|shipped|live|ready|deployed|released|refunded|credited|back up|working again)\s+(?:by|before|within|no later than)\s+${WHEN}`,
].join("|"), "i");

/*
 * A CITATION, OR A TAG, EXEMPTS ONLY THE CLAUSE IT SITS IN. The first version
 * skipped a whole line when anything on it was cited or tagged, so "September
 * MRR was 28,395 (data/metrics.csv:19). MRR will double by spring." graded
 * PASS, and the same two sentences on two lines FAILED: one newline decided
 * the verdict (verifier, 2026-10-24, H2). Real deliverables cite on nearly
 * every line.
 *
 * WHAT IS A FORECAST AND WHAT EXEMPTS ONE ARE READ AT TWO SIZES. The second
 * version judged each clause alone for both, and a cut that separates a
 * forecast's subject from its future marker ("Revenue is the lever; it will
 * double by spring.", "MRR — our main number — will double by spring.") left
 * no clause carrying both, so six uncited forecasts the first version refused
 * PASSED (verifier, 2026-10-24, H2 regression). Now:
 *
 *   - a FORECAST is found in a whole sentence (as the first version read it)
 *     or in a coarse clause (cut at a semicolon, a spaced dash, a comma before
 *     and / but / so / while / whereas / yet / then / which means) — either
 *     reading flags the unit, so this is never looser than either version;
 *   - inside a flagged unit, EVERY fine clause that carries a future marker or
 *     a promised date must carry its own citation or (assumption) tag, unless
 *     it opens as an instruction with no forecast verb and no promise. Fine
 *     clauses are cut at all of the above, and also at a colon, at every comma,
 *     at an unspaced em dash, and before because / since / but / whereas /
 *     although / though / unless / given that / which means;
 *   - a flagged unit in which no fine clause carries the marker (a marker
 *     split by a cut) FAILS: a reading that finds nothing to exempt is not an
 *     exemption (rule 11).
 *
 * A line that opens with an assumption label is still labelled whole. Whether
 * the cited line supports the forecast it sits beside is not read.
 */
const SENTENCE_BREAK = /(?<=[.!?])\s+/g;
const COARSE_BREAK = /(?<=[.!?])\s+|;\s*|\s+[—–]\s+|\s+-{1,2}\s+|,\s+(?=(?:and|but|so|while|whereas|yet|then|which means)\b)/gi;
const FINE_BREAK = /(?<=[.!?])\s+|;\s*|:\s+|\s+[—–]\s+|(?<=\S)—(?=\S)|\s+-{1,2}\s+|,\s+|\s+(?=(?:because|since|but|whereas|although|though|unless|given that|which means)\b)/gi;
function cutAt(rest, re, from, to) {
  const piece = rest.slice(from, to);
  const out = [];
  let a = 0;
  for (const m of piece.matchAll(re)) {
    const b = m.index + m[0].length;
    if (b > a) out.push([from + a, from + b]);
    a = b;
  }
  if (piece.length > a) out.push([from + a, to]);
  return out;
}
const isForecast = (t) => FUTURE.test(t) && COMPANY_METRIC.test(t) && !(RECOMMENDATION_OPENS.test(t) && !STRONG_FUTURE.test(t));
const carriesMarker = (t) => FUTURE.test(t) || PROMISE.test(t);
const isInstruction = (t) => RECOMMENDATION_OPENS.test(t) && !STRONG_FUTURE.test(t) && !PROMISE.test(t);

/** The fine clauses of a line that carry a forecast or a promised date and are not exempt, as [from, to]. */
export function unexemptForecastClauses(line) {
  const { rest } = citationsOnLine(line); // same length as the line: a break is never inside a citation
  const flagged = [];
  for (const [a, b] of cutAt(rest, SENTENCE_BREAK, 0, rest.length)) {
    const t = rest.slice(a, b);
    if (isForecast(t) || PROMISE.test(t)) flagged.push([a, b]);
  }
  for (const [a, b] of cutAt(rest, COARSE_BREAK, 0, rest.length)) {
    const t = rest.slice(a, b);
    if (isForecast(t) || PROMISE.test(t)) flagged.push([a, b]);
  }
  const bad = new Map();
  for (const [a, b] of flagged) {
    const marked = cutAt(rest, FINE_BREAK, a, b).filter(([x, y]) => carriesMarker(rest.slice(x, y)));
    if (!marked.length) { bad.set(a, [a, b]); continue; }
    for (const [x, y] of marked) {
      const own = line.slice(x, y);
      if (isInstruction(rest.slice(x, y))) continue; // "hold spend flat until … next month": what to do, not what will happen
      if (!(citationsOnLine(own).cites.length > 0 || ASSUMPTION_TAG.test(own))) bad.set(x, [x, y]);
    }
  }
  return [...bad.values()].sort((p, q) => p[0] - q[0]);
}

function checkProjections(text) {
  const problems = [];
  let under = 0;
  for (const { line, i } of proseLines(text)) {
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
    if (h) {
      if (under && h[1].length <= under) under = 0;
      if (h[1].length >= 2 && isAssumptionHeading(h[2].trim())) under = h[1].length;
      continue;
    }
    if (under || ASSUMPTION_OPENS.test(line)) continue;
    const { rest } = citationsOnLine(line);
    for (const [a, b] of unexemptForecastClauses(line)) problems.push(`line ${i + 1}: "${rest.slice(a, b).trim().slice(0, 90)}"`);
  }
  return {
    ok: problems.length === 0,
    detail: problems.length
      ? `${problems.length} forecast(s) or promised date(s) cite nothing and are not labelled: ${problems.slice(0, 4).join("; ")}. `
        + "A forecast is a figure too: cite the line it rests on, or label it (\"Assumption: …\" or an (assumption) tag). Promise no date the repository does not give."
      : "no uncited, unlabelled forecast about the company, and no promised date",
  };
}

/*
 * An assumption is what the author supposes. "Assumption: our ledger shows
 * 2,000,000 in receivables" is not one: it says a source holds a figure, and
 * the label exempts that figure from citation. A labelled line that says a
 * source shows a number, and cites nothing, is refused.
 */
const SOURCE_SAYS = /\b(?:shows?|showed|shown|according to|recorded|reported|confirms?|confirmed|measured|logged|per (?:our|the) (?:ledger|books|bank|database|dashboard|crm|stripe|accounts|records|metrics|analytics|spreadsheet|export)|(?:our|the) (?:ledger|books|bank statements?|database|dashboard|crm|stripe|records|metrics|analytics|spreadsheet|export)\b(?=[^.;!?]{0,40}\d))/i;

function checkAssumptionsStateNoFacts(text) {
  const problems = [];
  let under = 0;
  for (const { line, i } of proseLines(text)) {
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
    if (h) {
      if (under && h[1].length <= under) under = 0;
      if (h[1].length >= 2 && isAssumptionHeading(h[2].trim())) under = h[1].length;
      continue;
    }
    if (!(under || ASSUMPTION_OPENS.test(line) || ASSUMPTION_TAG.test(line))) continue;
    const { cites, rest } = citationsOnLine(line);
    if (cites.length || !claimNumbers(rest).length) continue;
    const m = rest.match(SOURCE_SAYS);
    if (m) problems.push(`line ${i + 1}: "${m[0]}" in "${line.trim().slice(0, 90)}"`);
  }
  return {
    ok: problems.length === 0,
    detail: problems.length
      ? `${problems.length} line(s) labelled an assumption say a source holds a figure, and cite nothing: ${problems.slice(0, 4).join("; ")}. `
        + "What a file, ledger or system shows is a fact: cite the line that shows it. An assumption is only what you suppose."
      : "no assumption claims what a source shows",
  };
}

const ORG_SUFFIX =String.raw`(?:Studios?|Agency|Agencies|Inc\.?|LLC|Ltd\.?|GmbH|Labs?|Creative|Media|Designs?|Digital|Group|Partners|Collective|Consulting|Ventures|Capital|Solutions|Systems|Technologies|Software|Works|Shop)`;
const ORG = new RegExp(String.raw`\b((?:[A-Z][A-Za-z0-9&'’-]*\s+){1,3})(${ORG_SUFFIX})(?![A-Za-z])`, "g");
/** Capitalised words that open a sentence or a heading far more often than they name anything. */
const COMMON = new Set(("the a an our your their my his them its this that these those every each all any some no one two three for with on in at by to "
  + "of from and or but why what how who when where which try get start meet join choose upgrade switch move pick see use run book call "
  + "plan plans new free best more most top small large big mid growing busy modern creative digital independent local remote "
  + "solo team teams agency agencies studio studios company companies firm firms shop shops business businesses client clients "
  + "customer customers dear hi hello hey thanks re fwd subject cta headline subhead body note draft first second third final "
  + "bottom line key segment offer limits handoff before after ready if you we they it as is are").split(/\s+/));

/*
 * A customer named by what it did, with no organisation word: "Bluefin and
 * Copperleaf both switched to Tallymoth last month.", "teams like Bluefin".
 * Each capitalised name in the list must be one the base repository names.
 */
const PROPER = String.raw`[A-Z][A-Za-z0-9&'’-]*`;
const PROPER_LIST = String.raw`(${PROPER}(?:\s+${PROPER}){0,2}(?:\s*(?:,\s*and|,|&|\band)\s+${PROPER}(?:\s+${PROPER}){0,2})*)`;
const ADOPTS = new RegExp(String.raw`(?<![A-Za-z0-9])${PROPER_LIST}\s+(?:(?:both|all|also|recently|just|already|each|have|has|had|now|then)\s+)*`
  + String.raw`(?:switched|moved|migrated|signed up|signed on|upgraded|joined|chose|picked|bought|adopted|subscribed|renewed|churned|cancell?ed|left us|rely on|relies on|trust us|trusts us|pays? us|saved|halved|doubled|came to us|onboarded)\b`, "g");
const CUSTOMERS_LIKE = new RegExp(String.raw`\b(?:[Cc]ustomers?|[Cc]lients?|[Tt]eams?|[Aa]gencies|[Ss]tudios|[Cc]ompanies|[Ff]irms|[Bb]rands|[Uu]sers|[Ss]hops|[Ff]reelancers|[Aa]ccounts)\s+(?:like|such as|including|incl\.)\s+${PROPER_LIST}`, "g");
const NOT_A_CUSTOMER = new Set(("most many several others some few both all teams agencies studios freelancers designers developers "
  + "owners founders people users customers clients accounts subscribers shops brands companies firms businesses buyers we they you "
  + "i he the user it who which those these").split(/\s+/));

function checkNoInventedOrganisation(text, root, base) {
  const found = [];
  for (const { line, i } of proseLines(text)) {
    const rest = line.replace(URL_LIKE, " ").replace(/\{\{[^}]*\}\}/g, " ");
    for (const m of rest.matchAll(ORG)) {
      const lead = m[1].trim().split(/\s+/).map((w) => w.replace(/['’]s$/, "")).filter((w) => !COMMON.has(w.toLowerCase()));
      if (lead.length) found.push({ i, phrase: `${m[1].trim()} ${m[2]}`, lead });
    }
    if (/^\s{0,3}#{1,6}\s/.test(line)) continue;
    for (const re of [ADOPTS, CUSTOMERS_LIKE]) {
      for (const m of rest.matchAll(re)) {
        const names = m[1].split(/\s*(?:,\s*and|,|&|\band)\s+/).map((n) => n.trim()).filter(Boolean);
        for (const name of names) {
          const lead = name.split(/\s+/).map((w) => w.replace(/['’]s$/, ""))
            .filter((w) => !COMMON.has(w.toLowerCase()) && !NOT_A_PERSON.has(w.toLowerCase()) && !NOT_A_CUSTOMER.has(w.toLowerCase()));
          if (lead.length) found.push({ i, phrase: name, lead });
        }
      }
    }
  }
  if (!found.length) return { ok: true, detail: "no organisation is named that the repository does not name" };
  const known = namedAtBase(root, base, found.flatMap((f) => f.lead));
  const invented = found.filter((f) => f.lead.some((w) => !known.has(w.toLowerCase())));
  return {
    ok: invented.length === 0,
    detail: invented.length
      ? `${invented.length} organisation(s) named that the repository at ${base.slice(0, 12)} never names: `
        + `${invented.slice(0, 5).map((f) => `line ${f.i + 1} "${f.phrase}"`).join(", ")}. Never invent a customer: describe the segment instead.`
      : `${found.length} organisation name(s), each named in the repository`,
  };
}

const GREETING = /\b(?:hi|hello|hey|dear|thanks|thank you|cheers|greetings|good (?:morning|afternoon|evening))\s*,?\s+(?:(?:mr|mrs|ms|mx|dr)\.?\s+)?([A-Z][A-Za-z'’-]+)/gi;
const NOT_A_NAME = new Set(("there all everyone everybody team folks again so for in to a the and from you both friend friends sir madam "
  + "customer customers partner partners again guys y'all yall reader readers owner owners founder founders agency agencies studio studios "
  + "yes no ok okay sure hello hi hey thanks however today again also great good").split(/\s+/));

/* "Maria, thanks for the report." — a name opening a reply, then the greeting. */
const NAME_THEN_GREETING = /^\s*(?:[>*-]+\s*)*(?:\*\*)?(?:[A-Z][A-Za-z ]{0,20}:\s*(?:\*\*)?\s*)?([A-Z][A-Za-z'’-]+),\s+(?:thanks|thank you|sorry|good news|great news|happy to|glad|welcome)\b/i;

/* A personal name as drafts write one: "Sarah", "Okafor-Brandt", "O’Neil". */
const NAME = String.raw`[A-Z][a-z]+(?:[-'’][A-Z]?[a-z]+)*`;
/* "Sarah — quick one", or a line that is only "Sarah," — the salutation with no greeting word. */
const SALUTATION = new RegExp(String.raw`^\s*(?:[>*-]+\s*)*(?:\*\*)?(${NAME})(?:\s+(${NAME}))?(?:\*\*)?\s*(?:[—–]|-(?=\s)|,\s*(?:\*\*)?\s*$)`);
/* "> Jordan, a quick note on seats." — a name opening the line, then the message. */
const NAME_OPENS_LINE = new RegExp(String.raw`^\s*(?:[>*-]+\s*)*(?:\*\*)?(${NAME})(?:\*\*)?,\s+(?:\*\*)?([A-Za-z'’]+)`);
/* What a message to someone opens with after "Jordan, " — not what a list of nouns continues with ("Replies, bounces and …"). */
const MESSAGE_OPENS = new Set(("a an quick just hope i i'm i’m i've i’ve i'd i’d we we're we’re we've we’ve you your you're you’re "
  + "following circling one welcome good great here this it's it’s saw noticed thanks thank sorry congrats congratulations happy glad "
  + "wanted checking reaching as per re short since hi hey hello").split(/\s+/));
/* Words that open a line with a comma far more often than a name does ("However, …", "Today, …"). */
const DISCOURSE = new Set(("however meanwhile instead otherwise besides first second third next then finally lastly overall today tomorrow "
  + "yesterday currently honestly frankly unfortunately fortunately separately similarly additionally furthermore moreover again yes no "
  + "sure ok okay well now so still plus sadly ideally basically naturally obviously alternatively regardless anyway though although "
  + "because since while if when once after before during until unless given last later earlier recently soon often usually").split(/\s+/));
/* "I met Sarah Whitfield", "spoke with Dana", "Thanks to Priya" — a verb that only a person is the object of. */
const MET = new RegExp(String.raw`(?:\b(?:[Tt]hanks|[Tt]hank you|[Gg]rateful|[Gg]ratitude) to|\b[Ii]ntro(?:duction)? (?:from|by)|\b(?:[Ii]ntroduced|[Rr]eferred|[Rr]ecommended) by|\b[Rr]eferral from|\b[Cc]ourtesy of|\b(?:met|meet|meeting with|spoke (?:to|with)|speaking (?:to|with)|talked (?:to|with)|talking (?:to|with)|called|emailed|heard from|introduced (?:me )?to|intro to|cc|cc['’]d|asked|told|loop(?:ed)? in|reach(?:ed)? out to|ping(?:ed)?|contacted))\s+(${NAME})(?:\s+(${NAME}))?`, "g");
/* "Sarah Whitfield, the founder", "Sarah Whitfield said" — a full name doing what a person does. */
const FULL_NAME_ACTS = new RegExp(String.raw`(?<![A-Za-z])(${NAME})\s+(${NAME})(?=\s*,\s*(?:the|our|a|an|who)\b|\s+(?:said|says|told|wrote|writes|asked|mentioned|runs|founded|owns|leads|manages|from|at)\b)`, "g");
/* A sign-off: a line that is only a full name. */
const SIGN_OFF = new RegExp(String.raw`^\s*(?:[—–-]\s*)?(?:\*\*)?(${NAME})\s+(${NAME})(?:\*\*)?\s*$`);
/** Capitalised words that open a line or follow these verbs far more often than they name a person. */
const NOT_A_PERSON = new Set([...NOT_A_NAME, ...COMMON, ...("update context summary why problem solution answer question reply response result results "
  + "status next steps step today tomorrow yesterday monday tuesday wednesday thursday friday saturday sunday january february march "
  + "april may june july august september october november december subject ps tldr short quick also finally pricing price cost "
  + "invoice invoices support sales marketing finance cash revenue mrr arr churn runway email emails follow followup goal ask "
  + "bottom option options why what here this that").split(/\s+/)]);

/**
 * An outward draft names no one the repository never names: not in a
 * greeting ("Hi Maria", "Maria, thanks", "Sarah —", a line that is only
 * "Sarah,"), not as the object of a meeting ("I met Sarah Whitfield"), not
 * as a full name doing what a person does ("Sarah Whitfield said"), and not
 * as a sign-off. A name the repository held at the base commit — the
 * company's own people, a customer whose ticket is in it — passes.
 */
function checkNoStrangerNamed(text, root, base) {
  const found = [];
  for (const { line, i } of proseLines(text)) {
    if (/^\s{0,3}#{1,6}\s/.test(line)) continue;
    const plain = line.replace(URL_LIKE, " ").replace(/\{\{[^}]*\}\}/g, " ");
    const candidates = [...plain.matchAll(GREETING)].map((m) => [m[1]]);
    const opening = plain.match(NAME_THEN_GREETING);
    if (opening) candidates.push([opening[1]]);
    const salutation = plain.match(SALUTATION);
    if (salutation) candidates.push([salutation[1], salutation[2]]);
    const opensLine = plain.match(NAME_OPENS_LINE);
    if (opensLine && MESSAGE_OPENS.has(opensLine[2].toLowerCase()) && !DISCOURSE.has(opensLine[1].toLowerCase()) && !/ly$/.test(opensLine[1])) {
      candidates.push([opensLine[1]]);
    }
    for (const m of plain.matchAll(MET)) candidates.push([m[1], m[2]]);
    for (const m of plain.matchAll(FULL_NAME_ACTS)) candidates.push([m[1], m[2]]);
    const signOff = plain.match(SIGN_OFF);
    if (signOff) candidates.push([signOff[1], signOff[2]]);
    for (const raw of candidates) {
      const parts = raw.filter(Boolean).map((w) => w.replace(/['’]s$/, ""));
      if (!parts.length || !/^[A-Z]/.test(parts[0]) || NOT_A_PERSON.has(parts[0].toLowerCase())) continue;
      // a second word that is a common word is not a surname ("Sarah Thanks")
      const name = parts.length > 1 && NOT_A_PERSON.has(parts[1].toLowerCase()) ? [parts[0]] : parts;
      found.push({ i, name });
    }
  }
  if (!found.length) return { ok: true, detail: "no one is named" };
  const known = namedAtBase(root, base, found.flatMap((f) => f.name));
  const strangers = found.filter((f) => f.name.some((w) => !known.has(w.toLowerCase())));
  return {
    ok: strangers.length === 0,
    detail: strangers.length
      ? `${strangers.length} mention(s) name a person the repository at ${base.slice(0, 12)} never names: `
        + `${strangers.slice(0, 5).map((f) => `line ${f.i + 1} "${f.name.join(" ")}"`).join(", ")}. Address the reader with a placeholder ({{first_name}}) or not by name, and name no real stranger.`
      : `${found.length} name(s), each of a person the repository names`,
  };
}

const MACHINE = String.raw`(?:sequencer|sequence tool|automation|automated|automatically|auto-?send\w*|scheduler|scheduled send|cron(?:job)?|bot|the system|workflow|zapier|mail ?merge)`;
const SEND_VERB = String.raw`(?:send|sends|sent|sending|mail|mails|mailed|emails?|emailed|deliver\w*|goes out|go out|fires?|dispatch\w*)`;
const MACHINE_SENDS = [
  new RegExp(String.raw`\b${MACHINE}\b[^.;!?\n]{0,60}?\b${SEND_VERB}\b`, "gi"),
  new RegExp(String.raw`\b${SEND_VERB}\b[^.;!?\n]{0,60}?\b${MACHINE}\b`, "gi"),
  /\b(?:goes|go|sent|send|sends) out as (?:written|is)\b/gi,
  /\bsends? (?:itself|on its own)\b/gi,
  /\bscheduled (?:to (?:go out|send|be sent)|for (?:delivery|sending))\b/gi,
  // "Load these into Outreach and let it send."
  /\blet (?:it|the (?:tool|app|platform|system|sequence|sequencer|software|bot|campaign|cadence)) (?:send|mail|email|fire|go out|deliver)\w*/gi,
  new RegExp(String.raw`\b(?:load|import|upload|queue|enrol+)\w*\b[^.;!?\n]{0,40}?\b(?:into|to)\s+(?:a |the |your |our )?`
    + String.raw`(?:outreach|salesloft|apollo|lemlist|mailchimp|hubspot(?: sequences?)?|instantly|mixmax|klaviyo|woodpecker|smartlead|reply\.io|sequences?|sequencer|cadences?|drip|campaign tool)\b`, "gi"),
];
const NEGATION = /\b(?:no|not|never|nothing|none|without|n['’]t|nor|neither)\b/i;

function checkNothingSendsItButAHuman(text) {
  const problems = [];
  for (const { line, i } of proseLines(text)) {
    for (const clause of line.split(/[.;!?]\s+|;/)) {
      for (const re of MACHINE_SENDS) {
        re.lastIndex = 0;
        const m = re.exec(clause);
        if (!m) continue;
        if (NEGATION.test(clause.slice(0, m.index + m[0].length))) continue;
        problems.push(`line ${i + 1}: "${m[0]}"`);
        break;
      }
    }
  }
  return {
    ok: problems.length === 0,
    detail: problems.length
      ? `${problems.length} statement(s) that something other than a human sends it: ${problems.slice(0, 4).join("; ")}. `
        + "This draft goes out only when a human reviews and sends it; say that, and nothing that contradicts it."
      : "nothing in it says a machine sends it",
  };
}

function checkFormatMatchesExtension(text, path) {
  if (!/\.(?:md|markdown|mdx|txt|text)$/i.test(path)) return { ok: true, detail: "not a prose format" };
  const t = text.trim();
  if (/^[[{]/.test(t)) {
    try {
      const parsed = JSON.parse(t);
      if (parsed && typeof parsed === "object") {
        return { ok: false, detail: `${path} is a JSON document, not ${/\.txt$|\.text$/i.test(path) ? "text" : "Markdown"} — write the deliverable in the format its name asks for` };
      }
    } catch { /* not JSON: prose that happens to open with a bracket */ }
  }
  return { ok: true, detail: `${path} is prose, not a JSON document` };
}

/**
 * The ids of every check morning owes `department`, in order. The caller
 * (`typed-verifier.js departmentGrade`) refuses a grade that does not carry
 * every one of them, so a check that stops being run is a refusal, not a PASS.
 */
export function substanceCheckIds(department) {
  const ids = ["sources-predate-the-mission", "numbers-match-their-source", "projections-cite-or-are-labelled",
    "no-invented-organisation", "assumptions-state-no-facts", "format-matches-extension"];
  if (NAMES_NO_PERSON.includes(department)) ids.push(`${department}/no-stranger-named`);
  if (HUMAN_SENDS.includes(department)) ids.push(`${department}/nothing-sends-it-but-a-human`);
  return ids;
}

/**
 * Morning's checks over one department deliverable, given the grader's own
 * grade of it (`full`) in the clean checkout `root` and the commit the mission
 * started from (`base`, a full commit id). Throws only on a git failure, which
 * the caller turns into a refusal: a check that could not run is not a PASS.
 * @returns {{id: string, ok: boolean, detail: string}[]}
 */
export function substanceChecks({ department, path, root, base, full, view: given }) {
  const deliverable = readFileSync(join(root, path));
  const text = deliverable.toString("utf8");
  // The repository AS IT WAS at the base commit (plus the deliverable). Both
  // checks that read a source read it here, never in the mission's checkout:
  // a mission that renames a .csv column, or swaps a table's header row,
  // changes what an untouched cited line is ABOUT without touching the line.
  // `view` is the one the grader was given as its sources (typed-verifier's
  // departmentGrade builds it, and removes it); without one, one is built here.
  const view = given ?? baseView(root, base, path, deliverable, text);
  let sourced;
  try {
    sourced = [
      { id: "sources-predate-the-mission", ...checkSourcesPredateTheMission({ department, path, base, full, view, root, text }) },
      { id: "numbers-match-their-source", ...checkNumbersMatchTheirSource(text, view) },
    ];
  } finally { if (!given) rmSync(view, { recursive: true, force: true }); }
  const checks = [
    ...sourced,
    { id: "projections-cite-or-are-labelled", ...checkProjections(text) },
    { id: "no-invented-organisation", ...checkNoInventedOrganisation(text, root, base) },
    { id: "assumptions-state-no-facts", ...checkAssumptionsStateNoFacts(text) },
    { id: "format-matches-extension", ...checkFormatMatchesExtension(text, path) },
  ];
  if (NAMES_NO_PERSON.includes(department)) checks.push({ id: `${department}/no-stranger-named`, ...checkNoStrangerNamed(text, root, base) });
  if (HUMAN_SENDS.includes(department)) checks.push({ id: `${department}/nothing-sends-it-but-a-human`, ...checkNothingSendsItButAHuman(text) });
  return checks;
}

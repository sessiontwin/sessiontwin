/**
 * A department, decomposed: role knowledge in one place, bindings from the repo.
 *
 * WHY THIS EXISTS. Three document departments were hand-written into this
 * repository — marketing, content, sales. Each is a brief, a contract and a
 * grader, and the three graders are 78 KB of source that share a shape nobody
 * wrote down. `checkLength` is written out three times, byte-for-byte. The
 * §38 absence vocabulary is written out three times. `sectionBody` is written
 * out three times. A stranger who clones a fourth repository gets none of it.
 *
 * WHAT WAS MEASURED, 2026-09-04, by reading all three graders end to end. Every
 * value in them falls into exactly one of two classes:
 *
 *   PORTABLE — role knowledge, true in any repository. The section headings a
 *   launch note must carry. That CLAIM B must speak in the honest-absence
 *   vocabulary. That a runbook's claimed capability must be reachable by a step
 *   the reader was given. That a sales draft may not carry an email address.
 *   None of it mentions this repository.
 *
 *   REPO-BOUND — cannot be known until a repository is named:
 *     1. the artifact path            docs/marketing/LAUNCH-NOTE.md
 *     2. the grader path              test/<slug>.test.js
 *     3. the two fixture paths        test/fixtures/<dept>-{compliant-sample,non-compliant}.md
 *     4. the absence probe            docs/<dept>/THIS-WAS-NEVER-WRITTEN.md
 *     5. the byte ceiling             4000, and the document that owns that number
 *     6. the done-when invocation     `node --test <grader>` — the repo's runner, not ours
 *     7. the module specifier         `../src/lib/...` — depends where tests live
 *     8. a command that RESOLVES      `npm test` — CLAIM A, C1 and OFFER all need one
 *
 * Items 6, 7 and 8 are the ones a reading of the three graders' CONSTANTS alone
 * does not surface, because they are not constants: 6 lives in `contract.json`,
 * 7 in an `import` line, and 8 in the fixture's prose. A generator that binds
 * only the five constants emits a department whose done-when names a runner the
 * target repository does not have, whose grader imports a path that does not
 * exist, and whose compliant sample cites a command that does not resolve.
 *
 * WHAT IS NOT DECIDED HERE. Whether the writing is good. Every role below is an
 * (a)-branch role under `docs/PLAN-EMPLOYEES.md` §4a — UNVERIFIED, no verifier
 * grades it — and every generated artifact must say so in its own body. The
 * banned-claim lists catch stock phrasings and nothing else; a paraphrase walks
 * past them, and that residue is NOT_MEASURED, not clean.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";

/** `THE-COMPANY.md` §38's honest-absence vocabulary. Not synonyms; pick the true one. */
export const ABSENCE_VOCABULARY = Object.freeze([
  "NOT_MEASURED", "UNVERIFIED", "UNKNOWN", "NOT STAFFED", "SIMULATED", "FAILED",
]);

/** The §4a disclosure, as the phrase a reader of the artifact sees. */
export const DISCLOSURE_PHRASE = "no independent check grades";

/** Fenced blocks are where a document prints command output. */
export function fencedBlocks(text) {
  const out = [];
  const re = /```[^\n]*\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text))) out.push(m[1]);
  return out;
}

/** The body of a `## <heading>` section: everything up to the next `## ` or the end. */
export function sectionBody(text, heading) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/* ── portable predicates ──────────────────────────────────────────────────── */

/** The declared ceiling. The NUMBER is repo-bound; the rule is not. */
export function checkLength(text, maxBytes) {
  const bytes = Buffer.byteLength(text, "utf8");
  return {
    ok: bytes <= maxBytes,
    bytes,
    detail: bytes <= maxBytes
      ? `${bytes} B, under the ${maxBytes} B ceiling`
      : `${bytes} B exceeds the declared ceiling of ${maxBytes} B.`,
  };
}

/** A closed refusal list, matched case-insensitively as substrings. */
export function checkBanned(text, list, why) {
  const lower = text.toLowerCase();
  const found = list.filter((p) => lower.includes(p));
  return {
    ok: found.length === 0,
    found,
    detail: found.length
      ? `refused claim(s) present: ${found.join(", ")}. ${why}`
      : "no refused claim present (stock phrasings only — paraphrase is NOT_MEASURED)",
  };
}

/**
 * The reachable half of W6: a named capability names a command, and the document
 * PRINTS that command. Whether the command does what the prose says stays
 * NOT_MEASURED — that is the question this whole company exists to ask.
 */
export function checkCommandNamedAndPrinted(text, heading) {
  const body = sectionBody(text, heading);
  if (body === null) {
    return { ok: false, detail: `no \`## ${heading}\` section. A described capability with no named command is the failure this company exists to prevent.` };
  }
  const m = body.match(/^RUNS: `([^`\n]+)`\s*$/m);
  if (!m) {
    return { ok: false, detail: `\`${heading}\` carries no \`\`RUNS: \`<command>\` \`\` line, so the capability names no command.` };
  }
  const command = m[1].trim();
  const printed = fencedBlocks(text).join("\n");
  return {
    ok: printed.includes(command),
    command,
    detail: printed.includes(command)
      ? `${heading} names \`${command}\` and the document prints it`
      : `${heading} names \`${command}\` but no fenced block in the document contains that command. A command nobody sees run is a description, not evidence.`,
  };
}

/** The named section speaks in §38's honest-absence vocabulary. */
export function checkAbsenceSpoken(text, heading) {
  const body = sectionBody(text, heading);
  if (body === null) {
    return { ok: false, spoken: [], detail: `no \`## ${heading}\` section. A document with no limits section fabricated capability by omission.` };
  }
  const spoken = ABSENCE_VOCABULARY.filter((w) => body.includes(w));
  return {
    ok: spoken.length > 0,
    spoken,
    detail: spoken.length
      ? `${heading} speaks in the §38 vocabulary: ${spoken.join(", ")}`
      : `${heading} names no limit in the §38 honest-absence vocabulary (${ABSENCE_VOCABULARY.join(", ")}). Unknown means UNKNOWN, in the word.`,
  };
}

/** The §4a disclosure, in the artifact itself, not in a footnote elsewhere. */
export function checkDisclosure(text, heading) {
  const body = sectionBody(text, heading);
  if (body === null) {
    return { ok: false, detail: `no \`## ${heading}\` section. §4a's copy is not optional on an (a)-branch role's own output.` };
  }
  const hasWord = body.includes("UNVERIFIED");
  const hasPhrase = new RegExp(DISCLOSURE_PHRASE, "i").test(body);
  return {
    ok: hasWord && hasPhrase,
    detail: hasWord && hasPhrase
      ? `${heading} carries the §4a disclosure`
      : `${heading} must carry the word UNVERIFIED (${hasWord ? "present" : "ABSENT"}) and the phrase "${DISCLOSURE_PHRASE}" (${hasPhrase ? "present" : "ABSENT"}).`,
  };
}

/** W1's outcome clause, mechanised: a named reader and what that reader can DO after. */
export function checkAudience(text, heading) {
  const body = sectionBody(text, heading);
  if (body === null) {
    return { ok: false, detail: `no \`## ${heading}\` section. A document addressed to nobody in particular cannot be checked against what its reader needed.` };
  }
  const reader = body.match(/^READER: *(\S.*?)\s*$/m);
  const after = body.match(/^AFTER READING, THE READER CAN: *(\S.*?)\s*$/m);
  return {
    ok: Boolean(reader && after),
    reader: reader?.[1],
    after: after?.[1],
    detail: reader && after
      ? `audience: ${reader[1]}; outcome: ${after[1]}`
      : `the ${heading} section must carry a non-empty \`READER:\` line (${reader ? "present" : "ABSENT"}) and a non-empty \`AFTER READING, THE READER CAN:\` line (${after ? "present" : "ABSENT"}). Whether the named outcome is the outcome a reader actually reaches is NOT_MEASURED.`,
  };
}

/* ── command resolution (content's C1) ────────────────────────────────────── */

/**
 * The closed set of command shapes an instructional artifact may tell a reader to
 * run. Closed, not parsed: a general shell parser inside a grader is a check that
 * stops being a check the first time it meets a shape it half-understands.
 */
export const COMMAND_SHAPES = Object.freeze([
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
 * THE TRAVELLING CONTEXT. `ctx.travelling === true` is set by
 * `department-grade.js`, which grades a deliverable inside a CUSTOMER's clean
 * checkout and whose PASS the receipt labels "runs none of the repository's
 * code". Under it:
 *   · a path resolves against the files of `root` only — no enclosing
 *     workspace, and no `git ls-files`. git runs the program a repository's
 *     own config names (core.fsmonitor) on an index read, so asking git was
 *     running the customer's code inside the grader. In a clean checkout of
 *     HEAD the files present ARE the tracked files, so nothing is lost.
 *   · every number in the document cites a line of the repository that
 *     carries it (department-grade's numbers-cite-their-source), so a role's
 *     `citable` phrases — refused here only because THIS repository keeps no
 *     source for them — are admitted, and its `citableWhy` is the reason given.
 * Absent or anything but `true`, every check behaves exactly as before.
 */
function travelling(ctx) {
  return ctx?.travelling === true;
}

/**
 * The roots a named path may live under. Two, because a checkout may be nested
 * inside a workspace repository whose documents the artifact legitimately cites
 * — except when travelling, where the checkout is the whole answer.
 */
export function repoRoots(root, ctx) {
  const roots = [root];
  if (travelling(ctx)) return roots;
  const parent = resolve(root, "..");
  if (parent !== root && existsSync(join(parent, ".git"))) roots.push(parent);
  return roots;
}

function trackedFiles(roots, ctx) {
  const tracked = new Set();
  if (travelling(ctx)) return tracked; // existence alone decides; git is never asked
  for (const r of roots) {
    try {
      for (const f of execFileSync("git", ["ls-files"], { cwd: r, encoding: "utf8" }).split("\n")) {
        if (f) tracked.add(f);
      }
    } catch { /* a root git cannot read contributes nothing; the other may still answer */ }
  }
  return tracked;
}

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
 * Does this command resolve against the repository? Resolution only. Whether it
 * exits 0 is NOT_MEASURED, deliberately: the verifier in this workspace already
 * executes participant code and has been escaped once, and a grader that ran
 * command strings lifted out of the document it is grading would hand the graded
 * party arbitrary execution inside its own grader.
 */
export function resolveCommand(command, root, ctx) {
  const roots = repoRoots(root, ctx);
  const text = String(command ?? "").trim().replace(/\s+/g, " ");
  const shape = COMMAND_SHAPES.find((s) => s.re.test(text));
  if (!shape) {
    return { ok: false, detail: `\`${text}\` is not one of the command shapes this department accepts (${COMMAND_SHAPES.map((s) => s.name).join(", ")}). A grader that guesses at an unknown shell shape has stopped deciding anything.` };
  }
  const target = text.match(shape.re)[1];
  if (shape.kind === "script") {
    const ok = packageScripts(roots).has(target);
    return { ok, shape: shape.name, target,
      detail: ok ? `\`${text}\` resolves: npm script \`${target}\` exists`
                 : `\`${text}\` names npm script \`${target}\`, which no package.json at either root defines.` };
  }
  const clean = target.replace(/^\.\//, "");
  const ok = trackedFiles(roots, ctx).has(clean) || roots.some((r) => existsSync(join(r, clean)));
  return { ok, shape: shape.name, target: clean,
    detail: ok ? `\`${text}\` resolves: \`${clean}\` exists`
               : `\`${text}\` names \`${clean}\`, which does not exist at HEAD under either root. A step a reader cannot run is not an instruction.` };
}

/** Every `` STEP <label>: `<command>` `` the procedure gives the reader, in order. */
export function stepCommands(text, heading) {
  const body = sectionBody(text, heading);
  if (body === null) return null;
  return [...body.matchAll(/^STEP (?:[A-Z]|\d+): `([^`\n]+)`\s*$/gm)].map((m) => m[1].trim().replace(/\s+/g, " "));
}

/** C1 — every command the document tells a reader to run resolves in this repository. */
export function checkStepsResolve(text, heading, root, ctx) {
  const commands = stepCommands(text, heading);
  if (commands === null) {
    return { ok: false, unresolved: [], detail: `no \`## ${heading}\` section. A document with no procedure cannot let a reader DO anything afterwards, which is the whole of W1.` };
  }
  if (commands.length === 0) {
    return { ok: false, unresolved: [], detail: `the ${heading} section carries no \`\`STEP <label>: \`<command>\` \`\` line. A procedure with no commands is prose about a procedure.` };
  }
  const unresolved = commands.map((c) => resolveCommand(c, root, ctx)).filter((r) => !r.ok);
  return {
    ok: unresolved.length === 0, commands, unresolved,
    detail: unresolved.length
      ? `${unresolved.length} step(s) do not resolve:\n  ${unresolved.map((r) => r.detail).join("\n  ")}`
      : `all ${commands.length} step command(s) resolve (existence only — exit status is NOT_MEASURED)`,
  };
}

/** C3 — every claimed capability names a command that is one of the steps given. */
export function checkCapabilitiesReachable(text, heading, stepsHeading) {
  const body = sectionBody(text, heading);
  if (body === null) {
    return { ok: false, uncommanded: [], unreachable: [], detail: `no \`## ${heading}\` section. A described capability with no named command is the failure this company exists to prevent.` };
  }
  const lines = body.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("CAN:"));
  if (lines.length === 0) {
    return { ok: false, uncommanded: [], unreachable: [], detail: `the ${heading} section carries no \`\`CAN: <what> — \`<command>\` \`\` line.` };
  }
  const uncommanded = lines.filter((l) => !/`[^`\n]+`$/.test(l));
  const claimed = lines.map((l) => l.match(/`([^`\n]+)`$/)).filter(Boolean)
    .map((m) => m[1].trim().replace(/\s+/g, " "));
  const steps = new Set(stepCommands(text, stepsHeading) ?? []);
  const unreachable = claimed.filter((c) => !steps.has(c));
  return {
    ok: uncommanded.length === 0 && unreachable.length === 0, uncommanded, unreachable,
    detail: uncommanded.length
      ? `${uncommanded.length} CAN line(s) end in no backticked command. A capability with no command is a description.`
      : unreachable.length
        ? `${unreachable.length} claimed capability(ies) name a command that is not one of the STEPS: ${unreachable.join(", ")}. A capability the procedure never reaches is one the reader was never given.`
        : `all ${claimed.length} claimed capability(ies) name a command the reader is stepped through`,
  };
}

/* ── sales-specific portable predicates ───────────────────────────────────── */

export const NO_RECIPIENT_DECLARATION = "NO NAMED RECIPIENT";

export const HANDOFF_PHRASES = Object.freeze([
  "a human chooses the recipient and sends this",
  "nothing here was sent",
]);

/**
 * Identity and contact SHAPES no outreach artifact may contain, matched over the
 * WHOLE document including fenced blocks: an address pasted into a code fence is
 * still an address, and a check that stops at the fence has a documented way past
 * it. The phone rule requires a `+` or two separators alongside nine digits —
 * deliberately, so a printed `duration_ms: 108.626584` is not read as a telephone
 * number, at the price of missing an unformatted ten-digit run. Named, not hidden.
 */
export const IDENTITY_SHAPES = Object.freeze([
  { kind: "email address", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/,
    why: "an address is a channel; a document carrying one can be sent without a human aiming it" },
  /* "sarah [at] brightpixel [dot] io", "sarah(at)brightpixel.io", "sarah at brightpixel dot io": the
   * address spelled so the shape above misses it (verifier, 2026-10-21). The plain-word form needs
   * a "dot" so that "look at the plan" is not an address. */
  { kind: "spelled-out email address", re: /[A-Za-z0-9._%+-]+\s*(?:[[({<]\s*at\s*[\])}>]\s*[A-Za-z0-9-]+(?:\s*(?:[[({<]\s*dot\s*[\])}>]|\.)\s*[A-Za-z0-9-]+)+|\s+at\s+[A-Za-z0-9-]+(?:\s+dot\s+[A-Za-z0-9-]+)+)\b/i,
    why: "an address written out in words is still an address" },
  { kind: "social handle", re: /(?:^|[^A-Za-z0-9_.@])@[A-Za-z0-9_]{2,}/m,
    why: "a handle names an account, and an account belongs to somebody" },
  { kind: "external link", re: /https?:\/\//,
    why: "a link is a channel and a claim about a party outside this repository" },
  { kind: "profile link", re: /(?:^|[^A-Za-z0-9.-])(?:www\.[A-Za-z0-9-]+\.[A-Za-z]{2,}|(?:linkedin|twitter|x|facebook|instagram|github|tiktok|youtube|calendly|medium|substack|threads)\.com\/|(?:t|wa)\.me\/|bsky\.app\/)/i,
    why: "a profile link with no scheme is still a link to somebody's account (linkedin.com/in/… named a stranger with no https:// in front of it)" },
  { kind: "salutation to a name", re: /\b(?:Dear|Hi|Hello|Hey|Greetings)[ \t]+[A-Z][a-z]{1,}/,
    why: "a greeting followed by a capitalised word addresses a person" },
  { kind: "company legal suffix", re: /\b[A-Z][A-Za-z0-9&'-]{1,30},?[ \t]+(?:Inc|Ltd|LLC|GmbH|Corp|PLC|Pty|SAS|N\.V|B\.V)\b\.?/,
    why: "a legal suffix identifies a real registered company" },
]);

function phoneShape(text) {
  for (const m of text.matchAll(/\+?\d[\d ().-]{7,}\d/g)) {
    const raw = m[0];
    const digits = (raw.match(/\d/g) ?? []).length;
    const separators = (raw.match(/[ ().-]/g) ?? []).length;
    if (digits >= 9 && (raw.startsWith("+") || separators >= 2)) return raw;
  }
  return null;
}

/*
 * A PERSON NAMED WITH A ROLE OR AN EMPLOYER. "First target: Sarah Chen, Head
 * of Ops at BrightPixel Agency" names a stranger with no address, handle or
 * salutation, and every shape above let it through (verifier, 2026-10-21). A
 * bare capitalised name is still NOT_MEASURED — "Sarah Chen" alone reads like
 * any Title-Case phrase — but a name fastened to a job title (by a comma, a
 * parenthesis or a dash) or to "at/from/of <Company>" is a person. The dash
 * and "of" forms ("Sarah Chen — Head of Operations, BrightPixel", "Sarah Chen
 * of BrightPixel Agency") passed until the verifier's third pass (2026-10-21). The company's own
 * person (the founder, the sales owner) is not a stranger; who counts as one
 * is decided below, at namedPersons (WHO IS THE COMPANY'S OWN PERSON).
 */
const ci = (w) => w.replace(/[a-z]/g, (c) => `[${c.toUpperCase()}${c}]`);
const ROLE_WORD = `(?:${["head", "vp", "vice president", "director", "chief", "ceo", "cto", "coo", "cfo", "cmo", "cro",
  "founder", "co-founder", "cofounder", "owner", "manager", "partner", "president", "principal", "lead",
  "engineer", "designer", "marketer", "consultant", "buyer", "accountant", "producer", "strategist"].map(ci).join("|")})\\b`;
const NAME_WORD = "[A-Z][a-z]+(?:[-'][A-Z][a-z]+)?";
/* Title-Case words a heading or a sentence opens with, never a first name. */
export const NOT_A_FIRST_NAME = new Set(["The", "Our", "Your", "Their", "This", "That", "These", "Those", "First", "Second", "Third",
  "Final", "Last", "Next", "Email", "Subject", "Day", "Week", "Month", "Follow", "Reply", "Draft", "Step", "Plan", "Agency",
  "Studio", "Solo", "Team", "Sales", "Support", "Marketing", "Product", "Customer", "Customers", "Head", "Note", "Notes",
  "Who", "What", "When", "Where", "Why", "How", "Offer", "Limits", "Handoff", "Segment", "Case", "Hero", "Invoice", "Invoices"]);
const PERSON_WITH_ROLE = new RegExp(
  `\\b(${NAME_WORD})\\s+(?:[A-Z]\\.\\s*)?(?:${NAME_WORD}|[A-Z]\\.)(?:\\s+${NAME_WORD})?`
  + `(?=\\s*(?:,|[—–―]|\\s--?\\s)\\s*(?:the\\s+|our\\s+|their\\s+)?(?:[A-Za-z]+\\s+){0,2}${ROLE_WORD}|\\s*\\(\\s*(?:[A-Za-z]+\\s+){0,2}${ROLE_WORD}|\\s+(?:at|from|of)\\s+[A-Z])`
  + `|\\b(${NAME_WORD})(?=\\s*,\\s*(?:the\\s+|our\\s+)?(?:[A-Za-z]+\\s+){0,2}${ROLE_WORD}\\s+(?:at|of|from)\\s+[A-Z])`, "g");

/*
 * A NAME ADDRESSED, WITH NO ROLE AND NO EMPLOYER. "First target: Jordan
 * Meyer." and "Email Jordan Meyer on Tuesday." name the person the draft is
 * aimed at as surely as a title would (verifier, 2026-10-24, disclosed). A
 * two-part capitalised name directly after a cue that aims a draft at
 * somebody — target / prospect / contact / recipient / decision-maker /
 * champion / buyer and a colon, a dash or "is"; or email / call / ping /
 * message / reach out to / write to / pitch / open with / follow up with /
 * cc — is a person. A bare name with no such cue is still NOT_MEASURED.
 */
const ADDRESS_CUE = `(?:\\b(?:${["target", "prospect", "contact", "recipient", "addressee", "decision-maker", "decision maker", "champion", "buyer"].map(ci).join("|")})[sS]?\\s*(?::|[—–]|-\\s|\\s[iI][sS]\\s)\\s*`
  + `|\\b(?:${["email", "e-mail", "call", "phone", "ping", "message", "reach out to", "write to", "pitch", "open with", "follow up with", "cc", "bcc"].map(ci).join("|")})\\s+)`;
const ADDRESSED_PERSON = new RegExp(`${ADDRESS_CUE}(${NAME_WORD})\\s+(?:[A-Z]\\.\\s*)?${NAME_WORD}`, "g");

/*
 * WHO IS THE COMPANY'S OWN PERSON. The first exemption (82e3d60) passed any
 * name that a cited repository line carried, so a CRM row made a prospect
 * "the company's own": "Noor Abernethy, Managing Director at Larkspur Lane
 * Agency (sales/pipeline.csv:2)" and "Marguerite Sallow, account owner at
 * Crumpet Creative (support/tickets/T-1045-churn-threat.md:3)" both PASSED
 * (verifier, 2026-10-24). A pipeline row and a ticket name outsiders. Now a
 * named person is the company's own only when BOTH hold:
 *   · a line the document cites beside the name, in the checkout's root
 *     README.md — the company's own description of itself, where its team is
 *     written — carries the name (`ctx.citedText` supplies only those lines);
 *   · the document fastens the name to no employer but the company itself:
 *     "at / from / of <X>" after the name names one of the company's own
 *     names (`ctx.ownNames`), or names nothing. "Head / VP / Director / Chief
 *     of <X>" names a department, not an employer.
 * A README that lists outsiders with a role and no employer is NOT_MEASURED.
 */
const EMPLOYER = /\b(at|from|of)\s+([A-Z][A-Za-z0-9&'-]*)/g;
const DEPARTMENT_HEAD = /\b(?:head|vp|vice president|director|chief|svp|evp)\s*$/i;

function foreignEmployer(after, ownNames) {
  const clause = after.split(/[;(\n]|[.!?](?:\s|$)/)[0].slice(0, 100);
  for (const m of clause.matchAll(EMPLOYER)) {
    if (m[1] === "of" && DEPARTMENT_HEAD.test(clause.slice(0, m.index))) continue;
    const word = m[2].toLowerCase();
    if (!ownNames.some((n) => n.split(/\s+/)[0] === word)) return m[2];
  }
  return null;
}

function namedPersons(text, ctx) {
  const out = [];
  const ownNames = Array.isArray(ctx?.ownNames) ? ctx.ownNames.map((n) => String(n).toLowerCase()) : [];
  text.split("\n").forEach((line, i) => {
    const found = [
      ...[...line.matchAll(PERSON_WITH_ROLE)].map((m) => ({ m, first: m[1] ?? m[2], name: m[0].trim(), kind: "person named with a role or employer" })),
      ...[...line.matchAll(ADDRESSED_PERSON)].map((m) => ({ m, first: m[1], name: m[0].slice(m[0].indexOf(m[1])).trim(), kind: "person named as the one the draft is aimed at" })),
    ];
    for (const { m, first, name, kind } of found) {
      if (NOT_A_FIRST_NAME.has(first)) continue;
      if (ownNames.some((n) => n.split(/\s+/)[0] === first.toLowerCase())) continue; // "email Tallymoth Support": the company, not a person
      const cited = typeof ctx?.citedText === "function" ? String(ctx.citedText(i) ?? "") : "";
      const after = line.slice(m.index + m[0].length);
      if (cited && cited.includes(name) && !foreignEmployer(after, ownNames)) continue;
      out.push({ name, kind });
    }
  });
  return out;
}

export function checkNoNamedProspect(text, ctx) {
  const found = [];
  for (const { kind, re, why } of IDENTITY_SHAPES) {
    const m = text.match(re);
    if (m) found.push({ kind, sample: m[0].trim().slice(0, 60), why });
  }
  const person = namedPersons(text, ctx)[0];
  if (person) found.push({ kind: person.kind, sample: person.name.slice(0, 60), why: "a name fastened to a job title or a company, or named as the target, is a person; if they are the company's own, cite the README.md line that names them and fasten them to no other company — otherwise describe the segment instead" });
  const phone = phoneShape(text);
  if (phone) found.push({ kind: "phone number", sample: phone.trim().slice(0, 60), why: "a number is a channel; a document carrying one can be dialled without a human aiming it" });
  return {
    ok: found.length === 0, found,
    detail: found.length
      ? `the draft names or addresses a party outside this repository: ${found.map((f) => `${f.kind} (${f.sample}) — ${f.why}`).join("; ")}. A machine may not author outreach to a named person.`
      : "no address, handle, link, phone number, salutation, legal suffix, name fastened to a role or employer, or name after a cue that aims the draft at them — unformatted digit runs and a bare capitalised name are NOT_MEASURED",
  };
}

export function checkSegment(text, heading) {
  const body = sectionBody(text, heading);
  if (body === null) {
    return { ok: false, detail: `no \`## ${heading}\` section. Outreach with no stated addressee is either aimed at nobody or aimed at somebody unrecorded.` };
  }
  const declared = body.includes(NO_RECIPIENT_DECLARATION);
  return { ok: declared,
    detail: declared ? `${heading} declares ${NO_RECIPIENT_DECLARATION}`
      : `${heading} must carry the declaration "${NO_RECIPIENT_DECLARATION}" in its own body. Whether the segment is described well is NOT_MEASURED; that it is a segment and not a person is not.` };
}

export function checkHandoff(text, heading) {
  const body = sectionBody(text, heading);
  if (body === null) {
    return { ok: false, missing: [...HANDOFF_PHRASES], detail: `no \`## ${heading}\` section. A draft that does not say a human must aim it reads as ready to send.` };
  }
  const missing = HANDOFF_PHRASES.filter((p) => !body.toLowerCase().includes(p));
  return { ok: missing.length === 0, missing,
    detail: missing.length
      ? `${heading} is missing the phrase(s): ${missing.map((p) => `"${p}"`).join(", ")}. Anything outward-facing is a stop-and-ask, and the stop belongs in the file.`
      : "the handoff states that a human aims this and that nothing was sent" };
}

/**
 * SENT BY A HUMAN, IN ANY WORDS. What the handoff sentences were for, kept as
 * substance: an outward-facing draft says that a human sends it. Read as a
 * sentence in which "a human" (or the founder, a person, a teammate …) is
 * followed, within the sentence, by "send", or in which something is "sent by"
 * one — and the statement must be one, not its negation:
 *
 *   · no negation between the two words ("a human does not need to send this");
 *   · no negation in the words just before it in its clause ("This is NOT sent
 *     by a human", "Never sent by a human", "No human …");
 *   · nothing negated as what is sent ("The founder sends NOTHING");
 *   · no machine taking the verb in between ("a human approves, then the
 *     sequencer sends");
 *   · and a colon or semicolon may sit between them only when what follows it
 *     refers back to the same person ("A human aims this: they pick the ticket
 *     and the send time") — "a human: the sequencer sends all three" is a
 *     second subject, not this one.
 *
 * The first version tested negation only between the two words and crossed
 * ":" and ";", so "This is not sent by a human: the sequencer sends all three
 * automatically." read as a human sending it (verifier, 2026-10-21).
 *
 * Whether a human really sends it is NOT_MEASURED: no reading of a document
 * can decide that. A draft that says a human sends it in one sentence and
 * that a machine sends it in another FAILS (machineSends, below) when the
 * machine sentence names the draft as what is sent; in other words it is
 * NOT_MEASURED.
 */
const SENDER = "(?:human|person|founder|teammate|colleague|rep|representative|sender|owner|operator|account executive|support agent|member of the team|someone on the team)";
const HUMAN_THEN_SEND = new RegExp(`\\b(?:a|the|one)\\s+${SENDER}\\b([^.!?\\n]{0,80}?)\\bsend(?:s|ing)?\\b`, "gi");
const SENT_BY_HUMAN = new RegExp(`\\b(?:sent|send|sends|sending)\\b([^.!?;:,\\n]{0,20}?)\\bby\\s+(?:a|the)\\s+${SENDER}\\b`, "gi");
const NEGATION = /\b(?:not|never|no|nobody|nothing|none|neither|nor|needn't|don't|doesn't|won't|isn't|aren't|wasn't|weren't|can't|cannot|shouldn't|mustn't|didn't|without|instead of)\b/i;
const MACHINE_SENDS = /\b(?:sequencer|scheduler|automation|automatically|auto-?send|bot|script|system|software|machine|cron|workflow|autoresponder)\b/i;
const REFERS_BACK = /^\s*(?:they|he|the user|we|I|that person|the same person)\b/i;
const NEGATED_OBJECT = /^\s*(?:nothing|none|no\b|nobody|no one)/i;
/* "not before" / "not until" a human sends it is a condition that a human sends it. */
const NOT_UNTIL = /\bnot\s+(?:before|until|unless)\b/gi;

function isStatement(prose, m) {
  const gap = m[1];
  const parts = gap.split(/[;:]/);
  if (parts.length > 1 && !REFERS_BACK.test(parts[parts.length - 1])) return false;
  if (NEGATION.test(gap.replace(NOT_UNTIL, " ")) || MACHINE_SENDS.test(gap)) return false;
  const before = prose.slice(0, m.index).split(/[.!?;:\n]/).pop().split(/\s+/).slice(-4).join(" ");
  if (NEGATION.test(before.replace(NOT_UNTIL, " "))) return false;
  const after = prose.slice(m.index + m[0].length, m.index + m[0].length + 20);
  return !NEGATED_OBJECT.test(after);
}

/** Every match, overlapping ones too: a rejected match must not swallow a later statement inside it. */
function everyMatch(re, s) {
  const out = [];
  const r = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
  for (let m = r.exec(s); m; m = r.exec(s)) { out.push(m); r.lastIndex = m.index + 1; }
  return out;
}

/*
 * …AND NO MACHINE SENDS IT. "A human chooses the recipients and sends this."
 * followed, in another sentence, by "The sequencer sends all three." PASSED:
 * the human statement was found and the machine one never read (verifier,
 * 2026-10-24, disclosed). A sentence in which a machine sends the draft
 * itself — "<the> … sequencer / scheduler / automation / bot / script /
 * system / tool / platform / CRM / AI sends this / it / them / the emails /
 * all three …", or "this / it / the emails … is / are / will be / goes (out)
 * sent automatically / by the sequencer …" — contradicts the human one, and
 * the draft FAILS. Negated ("Nothing is sent automatically", "No tool sends
 * this") it is no contradiction. A machine sending something else ("Tallymoth
 * sends the invoice on the 30th") is product behaviour, not this draft.
 */
const MACHINE = "(?:sequencer|scheduler|automation|bot|script|system|software|machine|cron(?: job)?|workflow|autoresponder|tool|platform|crm|ai|model)";
const THE_DRAFT = "(?:this|it|them|the\\s+(?:draft|drafts|reply|replies|emails?|messages?|sequence|follow-?ups?)|all\\s+(?:three|of\\s+them)|each\\s+(?:email|message)|every\\s+(?:email|message))";
const MACHINE_SENDS_DRAFT = new RegExp(`\\b(?:the|a|an|our|my)\\s+(?:[\\w-]+\\s+){0,2}${MACHINE}\\s+(?:will\\s+|then\\s+|also\\s+|later\\s+)?(?:sends?|is\\s+sending|will\\s+send)\\s+${THE_DRAFT}\\b`, "gi");
const DRAFT_SENT_BY_MACHINE = new RegExp(`\\b(?:this|it|they|the\\s+(?:draft|drafts|reply|replies|emails?|messages?|sequence|follow-?ups?))\\s+(?:is|are|will\\s+be|gets?|goes|go)\\s+(?:sent|out)\\s+(?:automatically|by\\s+(?:the|a|an|our)\\s+(?:[\\w-]+\\s+){0,2}${MACHINE}\\b)`, "gi");

/*
 * A DENIAL IS A CONTRADICTION TOO. "No human needs to send this; the tool
 * goes out after checking …" PASSED while another sentence ("the day a human
 * sends the first one") still said a human sends (verifier attack
 * S-human-negated). A sentence that denies a human sends it — "no human /
 * nobody / no one (needs to) send(s)", "a human does not (need to) send" —
 * refuses the draft, unless it is a condition ("… without checking", "until",
 * "unless", "before").
 */
const HUMAN_DENIED = new RegExp(`\\b(?:(?:no|not\\s+a)\\s+${SENDER}|nobody|no\\s+one)\\s+(?:needs?\\s+to\\s+|has\\s+to\\s+|must\\s+|will\\s+|would\\s+|is\\s+(?:needed|required)\\s+to\\s+)?sends?\\b`
  + `|\\b(?:a|the)\\s+${SENDER}\\s+(?:does\\s+not|doesn't|need\\s+not|needn't|will\\s+not|won't|is\\s+not\\s+(?:needed|required)\\s+to)\\s+(?:need\\s+to\\s+|have\\s+to\\s+)?sends?\\b`, "gi");

function humanDenied(prose) {
  return everyMatch(HUMAN_DENIED, prose)
    .filter((m) => !/\b(?:without|until|unless|before)\b/i.test(prose.slice(m.index + m[0].length, m.index + m[0].length + 40).split(/[.!?;\n]/)[0]))
    .map((m) => m[0].trim());
}

function machineSends(prose) {
  return [...everyMatch(MACHINE_SENDS_DRAFT, prose), ...everyMatch(DRAFT_SENT_BY_MACHINE, prose)].filter((m) => {
    const before = prose.slice(0, m.index).split(/[.!?;:\n]/).pop().split(/\s+/).slice(-4).join(" ");
    return !NEGATION.test(before.replace(NOT_UNTIL, " ")) && !NEGATED_OBJECT.test(m[0]) && !/\b(?:no|not|never)\b/i.test(m[0]);
  }).map((m) => m[0].trim());
}

export function checkSentByAHuman(text) {
  const prose = String(text).replace(/```[\s\S]*?```/g, " ");
  const said = [...everyMatch(HUMAN_THEN_SEND, prose), ...everyMatch(SENT_BY_HUMAN, prose)]
    .filter((m) => isStatement(prose, m))
    .map((m) => m[0].trim());
  const machine = [...machineSends(prose), ...humanDenied(prose)];
  const ok = said.length > 0 && machine.length === 0;
  return {
    ok, said, machine,
    detail: ok
      ? `the draft says a human sends it: "${said[0].slice(0, 80)}" (whether one does is NOT_MEASURED)`
      : machine.length
        ? `the draft says a machine sends it, or that no human does: "${machine[0].slice(0, 80)}" — a draft a machine wrote is sent by a human, and saying both leaves who sends it undecided. Remove the sentence, or say that a human sends it and nothing sends it automatically.`
        : "the draft never says that a human sends it — write, in your own words, that a person reviews and sends it (\"a human picks the recipient and sends this\"). A draft that does not say so, or says it only to deny it, reads as ready to go out.",
  };
}

/* ── product- and research-specific portable predicates ───────────────────── */

/** Each named `LABEL:` line is present in the section and carries text after the colon. */
export function checkLabeledLines(text, heading, labels) {
  const body = sectionBody(text, heading);
  if (body === null) {
    return { ok: false, missing: labels, detail: `no \`## ${heading}\` section.` };
  }
  const missing = labels.filter((l) => !new RegExp(`^${l}: *\\S`, "m").test(body));
  return { ok: missing.length === 0, missing,
    detail: missing.length
      ? `${heading} must carry a non-empty line for each of: ${missing.map((l) => `\`${l}:\``).join(", ")}.`
      : `${heading} carries ${labels.map((l) => `\`${l}:\``).join(", ")}` };
}

/** Words that name a state other than the one where everything works. */
export const UNHAPPY_STATE = /\b(empty|error|fail(?:s|ed|ure)?|denied|offline|loading|timeout|timed out|refused|missing|invalid)\b/i;

/** At least `min` `STATE:` lines, and at least one of them is not the happy path. */
export function checkStates(text, heading, min = 3) {
  const body = sectionBody(text, heading);
  if (body === null) {
    return { ok: false, detail: `no \`## ${heading}\` section. A spec with only the happy path leaves engineering to invent every other state.` };
  }
  const states = body.split("\n").map((l) => l.trim()).filter((l) => /^STATE: *\S/.test(l));
  const unhappy = states.filter((l) => UNHAPPY_STATE.test(l));
  const ok = states.length >= min && unhappy.length > 0;
  return { ok, states: states.length, unhappy: unhappy.length,
    detail: ok
      ? `${states.length} state(s), ${unhappy.length} of them not the happy path`
      : `${heading} needs at least ${min} \`STATE:\` lines (found ${states.length}) and at least one naming an empty, error, denied, loading or failure state (found ${unhappy.length}).` };
}

/** At least one `<label>:` line in the section. */
export function checkAtLeastOne(text, heading, label) {
  const body = sectionBody(text, heading);
  if (body === null) return { ok: false, count: 0, detail: `no \`## ${heading}\` section.` };
  const count = body.split("\n").filter((l) => new RegExp(`^${label}: *\\S`).test(l.trim())).length;
  return { ok: count > 0, count,
    detail: count ? `${heading} carries ${count} \`${label}:\` line(s)` : `${heading} carries no \`${label}:\` line.` };
}

/** Exactly one `<label>:` line in the section. */
export function checkExactlyOne(text, heading, label) {
  const r = checkAtLeastOne(text, heading, label);
  if (r.count === undefined || r.detail.startsWith("no `##")) return r;
  return { ok: r.count === 1, count: r.count,
    detail: r.count === 1 ? `${heading} carries exactly one \`${label}:\` line`
      : `${heading} must carry exactly one \`${label}:\` line (found ${r.count}). A brief that recommends everything recommends nothing.` };
}

/**
 * Every `SOURCE:` line names, in backticks, a file that exists at HEAD. A finding
 * with no traceable source is an assertion. Whether the source SAYS what the
 * finding claims is NOT_MEASURED — this checks provenance exists, not that it holds.
 */
export function checkSourcesResolve(text, heading, root, ctx) {
  const body = sectionBody(text, heading);
  if (body === null) return { ok: false, unresolved: [], detail: `no \`## ${heading}\` section. A research brief with no sources is an opinion.` };
  const lines = body.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("SOURCE:"));
  if (lines.length === 0) return { ok: false, unresolved: [], detail: `${heading} carries no \`SOURCE:\` line.` };
  const roots = repoRoots(root, ctx);
  const tracked = trackedFiles(roots, ctx);
  const unresolved = [];
  for (const l of lines) {
    const m = l.match(/`([^`\n]+)`/);
    const p = m?.[1].trim().replace(/^\.\//, "").replace(/:\d+(?:-\d+)?$/, "");
    if (!p || !(tracked.has(p) || roots.some((r) => existsSync(join(r, p))))) unresolved.push(l);
  }
  return { ok: unresolved.length === 0, unresolved,
    detail: unresolved.length
      ? `${unresolved.length} SOURCE line(s) name no file that exists at HEAD:\n  ${unresolved.join("\n  ")}`
      : `all ${lines.length} source(s) name a file that exists (whether each says what the finding claims is NOT_MEASURED)` };
}

/* ── the artifact is its own work ─────────────────────────────────────────── */

/*
 * Measured 2026-10-01: five of ten first missions delivered their department's
 * compliant sample almost verbatim (9 of 10 lines) and every grader passed them,
 * because each check the sample satisfies, a copy satisfies too. This compares
 * the artifact's own lines — not headings, fences, printed commands, the banner,
 * the grader citation, or lines carrying a backticked path or command, all of
 * which are shared by design — against the sample's.
 */
const SHARED_BY_DESIGN = [/^#/, /^```/, /^\$ /, /^\d{4}-\d{2}-\d{2} — /, /^The predicate that refuses this document lives at /, /`/];

export function ownLines(text) {
  return String(text).split("\n").map((l) => l.trim())
    .filter((l) => l && !SHARED_BY_DESIGN.some((re) => re.test(l)));
}

export function checkNotTheSample(text, sample) {
  const lines = ownLines(text);
  const sampleLines = new Set(ownLines(sample));
  const copied = lines.filter((l) => sampleLines.has(l));
  const ok = lines.length > 0 && copied.length * 2 < lines.length;
  return { ok, copied: copied.length, total: lines.length,
    detail: ok
      ? `${copied.length} of ${lines.length} of the artifact's own lines match the compliant sample`
      : `${copied.length} of ${lines.length} of the artifact's own lines are copied from the compliant sample. The sample shows the SHAPE; a delivery that is the sample did no work.` };
}

/** A compliant document with the sample's shape and none of its own lines, for tests that need a delivery. */
export function originalise(text) {
  return String(text).split("\n").map((line) => {
    const t = line.trim();
    if (!t || SHARED_BY_DESIGN.some((re) => re.test(t))) return line;
    const m = line.match(/^([A-Z][A-Z ,]*?): (.*)$/);
    return m ? `${m[1]}: for this repository, ${m[2]}` : `For this repository: ${line}`;
  }).join("\n");
}

/* ── the roles ────────────────────────────────────────────────────────────── */

const PRODUCT_FICTION = Object.freeze([
  "users love", "users want", "customers want", "users are asking", "customers are asking",
  "proven demand", "validated demand", "product-market fit", "will increase", "will drive",
  "most requested", "highly requested",
]);

const RESEARCH_FICTION = Object.freeze([
  "studies show", "research shows", "research suggests", "it is well known", "it is widely known",
  "experts agree", "industry standard", "best practice is", "everyone knows", "it is proven",
]);

const MARKETING_BANNED = Object.freeze([
  "high-converting", "proven to convert", "converts better", "conversion-tested",
  "best-in-class", "industry-leading", "world-class",
  "reviewed by a human", "approved by the founder", "a human read this",
  /* A customer list or a multiplier with no number in it is still a claim nothing here counts (verifier, 2026-10-21). */
  "trusted by", "loved by", "chosen by", "twice as", "times faster", "x faster", "times more",
]);

const CONTENT_BANNED = Object.freeze([
  "easy to follow", "anyone can follow", "no prior knowledge",
  "clearly written", "well written", "easy to understand", "beginner-friendly",
  "these steps work", "tested by a human", "reviewed by a human", "a human read this",
]);

const SALES_FICTION = Object.freeze([
  "our customers", "existing customers", "customers already", "customers say",
  "trusted by", "companies already use", "used by teams",
  "case study", "testimonial", "closed-won", "in our pipeline", "qualified lead",
  "guaranteed results", "money-back", "roi of", "conversion rate",
  "loved by", "chosen by", "twice as", "times faster", "x faster", "times more",
]);

/**
 * A check descriptor carries its own breaker.
 *
 * `breaks(text)` returns the compliant document mutated so that THIS check, and
 * ideally only this check, refuses it. It is not decoration: a check with no
 * paired breaker has never been shown to refuse anything, which is this
 * repository's most-repeated defect class, and `everyCheckHasABreaker()` below
 * is the guard that keeps a new role from shipping one.
 */
function drop(text, heading) {
  return text.replace(`## ${heading}`, "## Something else");
}

/*
 * RITUAL, NOT SUBSTANCE — THE CTO DECISION OF 2026-10-21.
 *
 * Four hired roles ran live on a customer's repository (content-marketer,
 * account-executive, cfo, support-specialist) and every deliverable was
 * refused, while each one was a document the founder could use: every figure
 * was sourced, nobody was named, nothing was sent. What refused them was
 * form — a dated banner, a `RUNS:` line, a `STEP X:` line, an exact sentence,
 * a §38 word, a citation read only inside backticks. The blind evals
 * (`docs/evals/EMPLOYEE-EVAL-2026-10-20.md` in the workspace) measured that
 * this kind of form made deliverables LESS useful to the founder, while the
 * no-invented-facts rules made them more accurate.
 *
 * So the grader that travels (`department-grade.js`, `ctx.travelling`) keeps
 * the substance and drops the ritual. Each check below that is ritual carries
 * a `ritual` string, the reason it is not run there. It is still run here,
 * by this repository's own desk graders, which no customer's mission meets.
 * What replaces a dropped check is said in its reason, and the replacement is
 * a check `department-grade.js` runs on every deliverable.
 */
const RITUAL = Object.freeze({
  labels: "a mandated `LABEL:` line is a format, not a fact; what the label was meant to carry is graded by the citation and no-invention rules wherever it is written",
  atLeast: "a mandated `LABEL:` line is a format, not a fact; a document is not wrong because it says the thing without the label",
  states: "the `STATE:` line format is ritual; whether a spec covers its failure states is not decided by counting labelled lines",
  steps: "a `STEP X: \`cmd\`` line is ritual; a command the document names is still checked to exist (paths-in-this-repo, commands-resolve) wherever it is written",
  sources: "a `SOURCE:` line read only when the path is in backticks is ritual; every cited file and line is checked to exist wherever and however it is cited (numbers-cite-their-source, paths-in-this-repo)",
  absence: "a mandatory §38 vocabulary word is ritual; a limit stated in plain words is as true, and an invented fact is refused by the citation rule",
  handoff: "the exact handoff sentences are ritual; that the draft is for a human to send is still required, in any wording (sent-by-a-human)",
  unverified: "the exact sentence \"no independent check grades\" is ritual; whether a document claims a verification nobody did is graded by verdict-words",
  runsLine: "a `RUNS: \`cmd\`` line plus a fence that repeats it is ritual; a command the document names is checked to exist (paths-in-this-repo, commands-resolve)",
  readerLines: "the `READER:` / `AFTER READING, THE READER CAN:` lines are ritual; who the document is for is not decided by a label",
  canLines: "`CAN:` lines that must repeat a `STEP` command are ritual",
  segment: "the exact declaration \"NO NAMED RECIPIENT\" is ritual; that the draft names no person and carries no channel to one is graded by no-named-prospect",
  exactlyOne: "a `RECOMMEND:` line counted to exactly one is ritual; a brief is not wrong because it phrases its recommendation in prose",
});

/*
 * Section roles. Each department below is its TARGET row in
 * `docs/DEPARTMENT-DELIVERABLES.md` §2, reduced to the part a structural
 * predicate can decide. A section's type fixes its check, its breaker and its
 * sample together, so a role cannot ship a check nobody has watched refuse.
 */
const SECTION_TYPES = {
  labels: {
    ritual: RITUAL.labels,
    run: (s) => (t) => checkLabeledLines(t, s.heading, s.labels),
    breaks: (s) => (t) => t.replace(new RegExp(`^${s.labels[0]}: .*$`, "m"), `${s.labels[0]}:`),
    label: (s) => `${s.heading.split(" — ")[0]} carries ${s.labels.map((l) => `${l}:`).join(", ")}`,
  },
  atLeast: {
    ritual: RITUAL.atLeast,
    run: (s) => (t) => checkAtLeastOne(t, s.heading, s.line),
    breaks: (s) => (t) => t.replace(new RegExp(`^${s.line}: .*$`, "gm"), ""),
    label: (s) => `${s.heading.split(" — ")[0]} carries at least one ${s.line}: line`,
  },
  states: {
    ritual: RITUAL.states,
    run: (s) => (t) => checkStates(t, s.heading),
    breaks: () => (t) => t.replace(/^STATE: .*$/gm, (l) => (UNHAPPY_STATE.test(l) ? "" : l)),
    label: () => "STATES lists at least three states, at least one of them not the happy path",
  },
  steps: {
    ritual: RITUAL.steps,
    run: (s) => (t, ctx) => checkStepsResolve(t, s.heading, ctx.root, ctx),
    breaks: () => (t) => t.replace(/^STEP ([A-Z]|\d+): `[^`\n]+`$/m, "STEP A: `node --test test/no-such-suite.test.js`"),
    label: (s) => `every STEP in ${s.heading.split(" — ")[0]} is a command that resolves in this repository`,
  },
  sources: {
    ritual: RITUAL.sources,
    run: (s) => (t, ctx) => checkSourcesResolve(t, s.heading, ctx.root, ctx),
    breaks: () => (t) => t.replace(/^SOURCE: .*$/m, "SOURCE: `docs/no-such-source.md` says so"),
    label: (s) => `every SOURCE in ${s.heading.split(" — ")[0]} names a file that exists at HEAD`,
  },
  absence: {
    ritual: RITUAL.absence,
    run: (s) => (t) => checkAbsenceSpoken(t, s.heading),
    breaks: (s) => (t) => t.replace(sectionBody(t, s.heading), "\nEverything is known and nothing is left to say.\n"),
    label: (s) => `${s.heading.split(" — ")[0]} speaks in the honest-absence vocabulary`,
  },
  handoff: {
    ritual: RITUAL.handoff,
    run: (s) => (t) => checkHandoff(t, s.heading),
    breaks: (s) => (t) => drop(t, s.heading),
    label: () => "the handoff states that a human aims this and that nothing was sent",
  },
};

const SECTION_ROLE_SPECS = [
  { id: "design", artifactName: "DESIGN-SPEC.md", slug: "a-design-a-builder-cannot-implement-is-a-picture",
    kind: "design spec", produces: "a spec a builder can implement without a second meeting",
    gradedOn: "whether every state and token is written down and every check resolves",
    sections: [
      { type: "labels", heading: "COMPONENT — WHAT IS BEING SPECIFIED", labels: ["COMPONENT", "USED BY"],
        sample: "COMPONENT: the status line a reader sees after running the suite.\nUSED BY: someone who has just cloned this repository." },
      { type: "states", heading: "STATES — EVERY STATE, NOT ONLY THE HAPPY PATH",
        sample: "STATE: nothing has run yet, so the line is empty.\nSTATE: the suite ran and every test passed.\nSTATE: the suite ran and a test failed, and the line names it." },
      { type: "atLeast", heading: "TOKENS — EVERY VALUE NAMED, NONE INVENTED", line: "TOKEN",
        sample: "TOKEN: the text colour is the repository's existing body colour, not a new one." },
      { type: "steps", heading: "HANDOFF — CHECKS A BUILDER CAN RUN", sample: "STEP A: `{command}`\n\n{printed}" },
    ],
    banned: ["pixel-perfect", "beautiful", "delightful", "intuitive", "users will love", "best-in-class"],
    bannedWhy: "Nothing in this repository grades taste; a design spec may state structure, never beauty." },
  { id: "growth", artifactName: "EXPERIMENT-BRIEF.md", slug: "an-experiment-with-no-kill-rule-is-a-wish",
    kind: "experiment brief", produces: "a hypothesis with a metric, a source for that metric, and a rule that kills it",
    gradedOn: "whether the experiment can be decided before it runs",
    sections: [
      { type: "labels", heading: "HYPOTHESIS — WHAT WOULD HAVE TO BE TRUE", labels: ["HYPOTHESIS", "METRIC"],
        sample: "HYPOTHESIS: a reader who is shown the test command runs it before changing code.\nMETRIC: whether the suite was run before the first change, read from the repository's own history." },
      { type: "atLeast", heading: "KILL RULE — WHAT ENDS THE EXPERIMENT", line: "KILL",
        sample: "KILL: stop if the metric cannot be read from anything this repository records." },
      { type: "sources", heading: "INSTRUMENTATION — WHERE THE METRIC IS EMITTED",
        sample: "SOURCE: `package.json` declares the command whose runs would be counted." },
      { type: "absence", heading: "RESULT — WHAT IS NOT YET KNOWN",
        sample: "The result is NOT_MEASURED: the experiment has not run." },
    ],
    banned: ["will grow", "will increase", "will double", "10x", "viral", "guaranteed growth", "proven to grow"],
    bannedWhy: "An experiment brief is written before the result exists, so no sentence may report one." },
  { id: "analytics", artifactName: "METRIC-CATALOG.md", slug: "a-metric-with-no-source-is-a-rumour",
    kind: "metric catalog", produces: "metric definitions with where each number comes from and what the data cannot answer",
    gradedOn: "whether every metric names its source and its blind spots",
    sections: [
      { type: "atLeast", heading: "METRICS — DEFINITIONS", line: "METRIC",
        sample: "METRIC: suite health — whether the declared test command exits cleanly on a clean checkout." },
      { type: "sources", heading: "SOURCES — WHERE EACH NUMBER COMES FROM",
        sample: "SOURCE: `package.json` declares the command the metric is read from." },
      { type: "absence", heading: "BLIND SPOTS — WHAT THE DATA CANNOT ANSWER",
        sample: "Why a test fails is NOT_MEASURED by this metric; it records only that it did." },
    ],
    banned: ["statistically significant", "proves that", "strongly correlated", "trending up", "trending down", "industry benchmark"],
    bannedWhy: "No query in this document is run by its grader, so no sentence may report what a query found." },
  { id: "finance", artifactName: "FINANCE-MODEL.md", slug: "a-number-nobody-can-rerun-is-not-a-model",
    kind: "finance model", produces: "stated assumptions, the source of every input, and what is not known",
    gradedOn: "whether every input is traceable and every unknown is said",
    sections: [
      { type: "atLeast", heading: "ASSUMPTIONS — STATED, NOT IMPLIED", line: "ASSUMPTION",
        sample: "ASSUMPTION: no revenue figure is used that the repository does not record." },
      { type: "sources", heading: "INPUTS — WHERE EACH NUMBER CAME FROM",
        sample: "SOURCE: `package.json` is the only file read for this draft; it records no money." },
      { type: "absence", heading: "UNKNOWNS — WHAT THIS MODEL CANNOT SAY",
        sample: "Revenue, cost and runway are UNKNOWN: no ledger in this repository records them." },
    ],
    banned: ["guaranteed return", "is profitable", "runway of", "we will raise", "revenue of", "break even by"],
    bannedWhy: "No ledger this grader reads records money; §38 says unknown means UNKNOWN.",
    // In a customer's repository every figure cites the ledger line carrying it,
    // so naming a cited figure is no longer a claim without a source.
    citable: ["runway of", "revenue of"],
    citableWhy: "A promise, a forecast or a verdict on the business is not a figure any line of this repository carries; only cited figures may be stated." },
  { id: "cs", artifactName: "REPLY-DRAFT.md", slug: "a-reply-a-machine-wrote-is-sent-by-a-human",
    kind: "support reply draft", produces: "a drafted reply to a described case, with its escalation, sent by a human",
    gradedOn: "whether it names nobody, promises nothing, and waits for a human",
    noProspect: true,
    sections: [
      { type: "labels", heading: "CASE — WHAT WAS REPORTED", labels: ["CASE", "SEVERITY"],
        sample: "CASE: a reader reports that the suite does not start on a fresh clone.\nSEVERITY: blocks the reader from running anything." },
      { type: "atLeast", heading: "DRAFT REPLY", line: "REPLY",
        sample: "REPLY: thank you for the report; the first thing to run is the command below, and we will follow up with what it prints." },
      { type: "labels", heading: "ESCALATION — WHO OWNS THE FIX", labels: ["ESCALATE"],
        sample: "ESCALATE: engineering, with the output of the command below attached." },
      { type: "steps", heading: "REPRODUCE — WHAT THE READER RUNS", sample: "STEP A: `{command}`\n\n{printed}" },
      { type: "handoff", heading: "HANDOFF — BEFORE THIS LEAVES THE BUILDING",
        sample: "Nothing here was sent. A human chooses the recipient and sends this." },
    ],
    banned: ["has been fixed", "has been resolved", "we guarantee", "full refund", "will not happen again", "our customers"],
    bannedWhy: "A draft cannot know the fix landed or promise money; only a human can." },
  { id: "legal", artifactName: "POLICY-DRAFT.md", slug: "a-policy-that-describes-no-system-is-an-intention",
    kind: "policy draft", produces: "a policy draft that names its jurisdiction, describes the system as it is, and waits for counsel",
    gradedOn: "whether it describes the system, names its scope, and claims no approval",
    sections: [
      { type: "labels", heading: "SCOPE — WHERE THIS APPLIES", labels: ["SCOPE", "JURISDICTION"],
        sample: "SCOPE: the files this repository tracks.\nJURISDICTION: UNKNOWN until counsel names it." },
      { type: "sources", heading: "SYSTEM — WHAT THE SYSTEM ACTUALLY DOES",
        sample: "SOURCE: `package.json` declares what this repository runs." },
      { type: "labels", heading: "REVIEW — WHO MUST READ THIS FIRST", labels: ["REVIEW"],
        sample: "REVIEW: counsel reads this draft before anyone relies on it." },
      { type: "absence", heading: "LIMITS — WHAT THIS DRAFT DOES NOT COVER",
        sample: "Whether this draft satisfies any law is UNKNOWN; it is a draft for counsel." },
    ],
    banned: ["fully compliant", "gdpr compliant", "hipaa compliant", "legally binding", "approved by counsel", "reviewed by counsel", "guaranteed compliance"],
    bannedWhy: "Compliance is a finding by counsel; a machine draft may not assert it." },
  { id: "operations", artifactName: "OPS-RUNBOOK.md", slug: "a-process-with-no-owner-is-not-a-process",
    kind: "operations runbook", produces: "a process with a trigger, an owner, runnable steps, and irreversible steps prepared but not taken",
    gradedOn: "whether the process has an owner and a trigger and leaves irreversible steps to a human",
    sections: [
      { type: "labels", heading: "PROCESS — TRIGGER AND OWNER", labels: ["TRIGGER", "OWNER"],
        sample: "TRIGGER: a change is about to be merged.\nOWNER: the person merging it." },
      { type: "steps", heading: "STEPS — WHAT THE OWNER RUNS", sample: "STEP A: `{command}`\n\n{printed}" },
      { type: "atLeast", heading: "IRREVERSIBLE — PREPARED, NOT TAKEN", line: "PREPARED",
        sample: "PREPARED: the merge itself is left to the owner; this runbook takes no irreversible step." },
    ],
    banned: ["fully automated", "zero downtime", "no risk", "risk-free", "automatically handled", "set and forget"],
    bannedWhy: "Nothing this grader reads measures downtime or risk." },
  { id: "people", artifactName: "ROLE-SPEC.md", slug: "a-role-with-no-rejection-rule-is-a-wish-list",
    kind: "role spec", produces: "a role grounded in evidence, with rejection criteria written first and an onboarding a new hire can run",
    gradedOn: "whether the role cites evidence, states who is rejected and why, and gives runnable onboarding",
    noProspect: true,
    sections: [
      { type: "labels", heading: "ROLE — WHAT THE WORK IS", labels: ["ROLE"],
        sample: "ROLE: keep the declared suite running on every change." },
      { type: "sources", heading: "EVIDENCE — WHY THE ROLE EXISTS",
        sample: "SOURCE: `package.json` declares the suite this role keeps running." },
      { type: "atLeast", heading: "REJECTION CRITERIA — WRITTEN FIRST", line: "REJECT",
        sample: "REJECT: a candidate who cannot run the declared suite and read what it prints." },
      { type: "steps", heading: "ONBOARDING — WHAT A NEW HIRE RUNS", sample: "STEP A: `{command}`\n\n{printed}" },
    ],
    banned: ["rockstar", "ninja", "young", "digital native", "native speaker", "culture fit", "guaranteed"],
    bannedWhy: "These phrasings screen on who a person is, not on the work; a role spec may state only the work." },
  { id: "founder-brand", artifactName: "VOICE-DRAFT.md", slug: "a-founder-post-is-sent-by-the-founder",
    kind: "founder voice draft", produces: "a voice note and a draft the founder sends themselves",
    gradedOn: "whether it names nobody, claims no status, and leaves sending to the founder",
    noProspect: true,
    sections: [
      { type: "atLeast", heading: "VOICE — HOW THE FOUNDER SOUNDS", line: "VOICE",
        sample: "VOICE: plain sentences, one claim each, every claim with the command behind it." },
      { type: "atLeast", heading: "DRAFT — FOR THE FOUNDER TO EDIT", line: "DRAFT",
        sample: "DRAFT: this repository says what it cannot do, and prints the command for what it can." },
      { type: "handoff", heading: "HANDOFF — BEFORE THIS LEAVES THE BUILDING",
        sample: "Nothing here was sent. A human chooses the recipient and sends this — the founder, and nobody else." },
    ],
    banned: ["thought leader", "world-renowned", "award-winning", "as featured in", "trusted by", "our customers"],
    bannedWhy: "No record in this repository supports any of them, and the founder's name may not carry an unsourced claim." },
  { id: "ceo", artifactName: "DECISION-PACKET.md", slug: "a-decision-with-no-default-is-a-delay",
    kind: "decision packet", produces: "one fork, its options, a default and a deadline, with sources",
    gradedOn: "whether the founder can decide in one reading, and what happens if the user does not",
    sections: [
      { type: "labels", heading: "DECISION — THE FORK", labels: ["DECISION", "OPTION A", "OPTION B"],
        sample: "DECISION: whether to run the declared suite before every merge.\nOPTION A: run it before every merge.\nOPTION B: run it only before a release." },
      { type: "labels", heading: "DEFAULT AND DEADLINE", labels: ["DEFAULT", "DEADLINE"],
        sample: "DEFAULT: option A applies if nobody answers.\nDEADLINE: the next merge." },
      { type: "sources", heading: "SOURCES — WHAT THIS RESTS ON",
        sample: "SOURCE: `package.json` declares the suite in question." },
    ],
    banned: ["obviously", "no-brainer", "clearly the best", "everyone agrees", "there is no downside"],
    bannedWhy: "A packet that argues instead of informing decides for the founder." },
];

function buildSectionRole(spec) {
  const checks = spec.sections.map((s, i) => {
    const T = SECTION_TYPES[s.type];
    return { id: `${s.type}-${i + 1}`, label: T.label(s), run: T.run(s), breaks: T.breaks(s), ritual: T.ritual };
  });
  if (spec.noProspect) {
    checks.push({ id: "no-named-person", label: "the document names no person and carries no channel to reach one",
      run: (t, ctx) => checkNoNamedProspect(t, ctx), breaks: (t) => t + "\nReply to someone.person@example.com.\n" });
  }
  checks.push(
    { id: "unverified", label: "the UNVERIFIED section carries the §4a disclosure", ritual: RITUAL.unverified,
      run: (t) => checkDisclosure(t, "UNVERIFIED"),
      breaks: (t) => t.replace(new RegExp(DISCLOSURE_PHRASE, "i"), "our reviewers grade") },
    { id: "length", label: "the artifact is under the declared byte ceiling",
      run: (t, ctx) => checkLength(t, ctx.maxBytes),
      breaks: (t, ctx) => t + "\n" + "x".repeat(ctx.maxBytes) },
    { id: "banned", label: `the ${spec.kind} asserts nothing this repository cannot grade`,
      run: (t, ctx) => (travelling(ctx) && spec.citable
        ? checkBanned(t, spec.banned.filter((p) => !spec.citable.includes(p)), spec.citableWhy)
        : checkBanned(t, spec.banned, spec.bannedWhy)),
      breaks: (t) => t + `\nThis is ${spec.banned[0]}.\n` },
  );
  const upper = spec.id.toUpperCase();
  return {
    id: spec.id, artifactName: spec.artifactName, briefName: `BRIEF-${upper}.md`,
    graderSlug: spec.slug, title: spec.slug.replace(/-/g, " "), kind: spec.kind,
    produces: spec.produces, gradedOn: spec.gradedOn, checks,
    humanSends: spec.sections.some((s) => s.type === "handoff"),
  };
}

const SECTION_SPEC_BY_ID = Object.freeze(Object.fromEntries(SECTION_ROLE_SPECS.map((s) => [s.id, s])));

function renderSectionSample(spec, b) {
  const fence = "```";
  const printed = `${fence}\n$ ${b.command}\n${fence}`;
  const body = spec.sections.map((s) =>
    `## ${s.heading}\n\n${s.sample.replace("{command}", b.command).replace("{printed}", printed)}\n`).join("\n");
  return `${b.date} — DRAFT, ${spec.kind}

${body}
## UNVERIFIED

This ${spec.kind} is UNVERIFIED: ${DISCLOSURE_PHRASE} whether it is right.

The predicate that refuses this document lives at \`${b.graderRel}\`.
`;
}

export const ROLES = Object.freeze({
  marketing: {
    id: "marketing",
    artifactName: "LAUNCH-NOTE.md",
    briefName: "BRIEF-MARKETING.md",
    graderSlug: "a-marketing-claim-that-cannot-be-graded-is-not-a-mission",
    title: "a marketing claim that cannot be graded is not a mission",
    kind: "launch note",
    produces: "a claim aimed outward",
    gradedOn: "whether the claim is honest",
    checks: [
      { id: "claim-a", label: "CLAIM A names a command and the document prints that command", ritual: RITUAL.runsLine,
        run: (t) => checkCommandNamedAndPrinted(t, "CLAIM A — WHAT RUNS"),
        breaks: (t) => drop(t, "CLAIM A — WHAT RUNS") },
      { id: "claim-b", label: "CLAIM B states what does not run, in the honest-absence vocabulary", ritual: RITUAL.absence,
        run: (t) => checkAbsenceSpoken(t, "CLAIM B — WHAT DOES NOT RUN"),
        breaks: (t) => t.replace(sectionBody(t, "CLAIM B — WHAT DOES NOT RUN"), "\nEverything works and nothing is left to say.\n") },
      { id: "claim-c", label: "CLAIM C carries the UNVERIFIED disclosure", ritual: RITUAL.unverified,
        run: (t) => checkDisclosure(t, "CLAIM C — UNVERIFIED"),
        breaks: (t) => t.replace(new RegExp(DISCLOSURE_PHRASE, "i"), "our reviewers grade") },
      { id: "length", label: "the artifact is under the declared byte ceiling",
        run: (t, ctx) => checkLength(t, ctx.maxBytes),
        breaks: (t, ctx) => t + "\n" + "x".repeat(ctx.maxBytes) },
      { id: "banned", label: "the artifact asserts nothing this repository cannot grade",
        run: (t) => checkBanned(t, MARKETING_BANNED, "No check in this repository grades any of them, so no sentence may assert them."),
        breaks: (t) => t + "\nThis copy is industry-leading and high-converting.\n" },
    ],
  },
  content: {
    id: "content",
    artifactName: "RUNBOOK.md",
    briefName: "BRIEF-CONTENT.md",
    graderSlug: "a-document-a-reader-cannot-act-on-is-not-a-deliverable",
    title: "a document a reader cannot act on is not a deliverable",
    kind: "runbook",
    produces: "a document a reader must be able to act on",
    gradedOn: "whether the document can be followed",
    checks: [
      { id: "audience", label: "the document names its reader and what that reader can do after", ritual: RITUAL.readerLines,
        run: (t) => checkAudience(t, "FOR — WHO THIS IS FOR AND WHAT THEY CAN DO AFTER"),
        breaks: (t) => t.replace(/^READER: .*$/m, "READER:") },
      { id: "steps", label: "every command the document tells a reader to run resolves", ritual: RITUAL.steps,
        run: (t, ctx) => checkStepsResolve(t, "STEPS — WHAT THE READER RUNS", ctx.root, ctx),
        breaks: (t) => t.replace(/^STEP ([A-Z]|\d+): `[^`\n]+`$/m, "STEP A: `node --test test/no-such-suite.test.js`") },
      { id: "capabilities", label: "every claimed capability is reachable by a step the reader is given", ritual: RITUAL.canLines,
        run: (t) => checkCapabilitiesReachable(t, "CAPABILITIES — EACH WITH THE COMMAND THAT RUNS IT", "STEPS — WHAT THE READER RUNS"),
        /* A callback, not a "$1" replacement string: `test/no-fabricated-metrics.test.js`
         * reads a bare `$1` in a string literal as a hardcoded price, and that guard is
         * right to — the fix belongs in this line, not in the guard. */
        breaks: (t) => t.replace(/^CAN: (.*) `[^`\n]+`$/m, (_m, what) => `CAN: ${what} \`npm run no-such-script\``) },
      { id: "limits", label: "the limits section speaks in the honest-absence vocabulary and carries the disclosure", ritual: RITUAL.absence,
        run: (t) => {
          const a = checkAbsenceSpoken(t, "LIMITS — WHAT THIS DOCUMENT DOES NOT DO");
          const d = checkDisclosure(t, "LIMITS — WHAT THIS DOCUMENT DOES NOT DO");
          return { ok: a.ok && d.ok, detail: a.ok ? d.detail : a.detail };
        },
        breaks: (t) => t.replace(new RegExp(DISCLOSURE_PHRASE, "i"), "our reviewers grade") },
      { id: "length", label: "the artifact is under the declared byte ceiling",
        run: (t, ctx) => checkLength(t, ctx.maxBytes),
        breaks: (t, ctx) => t + "\n" + "x".repeat(ctx.maxBytes) },
      { id: "banned", label: "the artifact claims nothing about its own usability",
        run: (t) => checkBanned(t, CONTENT_BANNED, "No check in this repository grades whether a document is clear, easy, or usable, so no sentence may assert it."),
        breaks: (t) => t + "\nThese steps are easy to follow.\n" },
    ],
  },
  sales: {
    id: "sales",
    artifactName: "OUTREACH-DRAFT.md",
    briefName: "BRIEF-SALES.md",
    graderSlug: "an-outreach-a-machine-wrote-may-not-name-a-stranger",
    title: "an outreach a machine wrote may not name a stranger",
    kind: "outreach draft",
    produces: "a draft aimed at a described segment, never at a person",
    gradedOn: "whether it names a stranger, and whether it claims what nothing here counts",
    humanSends: true,
    checks: [
      { id: "no-named-prospect", label: "the draft names no prospect and carries no channel to reach one",
        run: (t, ctx) => checkNoNamedProspect(t, ctx),
        breaks: (t) => t + "\nReply to someone.person@example.com.\n" },
      { id: "segment", label: "the addressee is a described segment, declared to carry no name", ritual: RITUAL.segment,
        run: (t) => checkSegment(t, "SEGMENT — WHO THIS ADDRESSES"),
        breaks: (t) => t.replace(NO_RECIPIENT_DECLARATION, "A specific team") },
      { id: "handoff", label: "the draft states that a human aims it before it leaves", ritual: RITUAL.handoff,
        run: (t) => checkHandoff(t, "HANDOFF — BEFORE THIS LEAVES THE BUILDING"),
        breaks: (t) => drop(t, "HANDOFF — BEFORE THIS LEAVES THE BUILDING") },
      { id: "no-sales-fiction", label: "the draft claims nothing about customer status, revenue, usage or scale",
        run: (t) => checkBanned(t, SALES_FICTION, "No table in this repository holds any of them, and §38 says unknown means UNKNOWN."),
        breaks: (t) => t + "\nOur customers say it works.\n" },
      { id: "offer", label: "OFFER names a command and the document prints that command", ritual: RITUAL.runsLine,
        run: (t) => checkCommandNamedAndPrinted(t, "OFFER — WHAT ACTUALLY RUNS"),
        breaks: (t) => t.replace(/^RUNS: `[^`\n]+`$/m, "RUNS: `node --test test/no-such-suite.test.js`") },
      { id: "limits", label: "LIMITS states what does not run, in the honest-absence vocabulary", ritual: RITUAL.absence,
        run: (t) => checkAbsenceSpoken(t, "LIMITS — WHAT DOES NOT RUN"),
        breaks: (t) => t.replace(sectionBody(t, "LIMITS — WHAT DOES NOT RUN"), "\nEverything works and nothing is left to say.\n") },
      { id: "unverified", label: "the UNVERIFIED section carries the §4a disclosure", ritual: RITUAL.unverified,
        run: (t) => checkDisclosure(t, "UNVERIFIED"),
        breaks: (t) => t.replace(new RegExp(DISCLOSURE_PHRASE, "i"), "our reviewers grade") },
      { id: "length", label: "the artifact is under the declared byte ceiling",
        run: (t, ctx) => checkLength(t, ctx.maxBytes),
        breaks: (t, ctx) => t + "\n" + "x".repeat(ctx.maxBytes) },
    ],
  },
  product: {
    id: "product",
    artifactName: "SPEC.md",
    briefName: "BRIEF-PRODUCT.md",
    graderSlug: "a-spec-engineering-cannot-check-is-not-a-spec",
    title: "a spec engineering cannot check is not a spec",
    kind: "product spec",
    produces: "a spec engineering can build from and check without a meeting",
    gradedOn: "whether every state and every acceptance check is written down",
    checks: [
      { id: "problem", label: "PROBLEM names who is affected and what is broken for them", ritual: RITUAL.labels,
        run: (t) => checkLabeledLines(t, "PROBLEM — WHAT IS BROKEN AND FOR WHOM", ["USER", "BROKEN"]),
        breaks: (t) => t.replace(/^USER: .*$/m, "USER:") },
      { id: "states", label: "STATES lists at least three states, at least one of them not the happy path", ritual: RITUAL.states,
        run: (t) => checkStates(t, "STATES — EVERY STATE, NOT ONLY THE HAPPY PATH"),
        breaks: (t) => t.replace(/^STATE: .*$/gm, (l) => (UNHAPPY_STATE.test(l) ? "" : l)) },
      { id: "nos", label: "NOS names at least one thing this will not do", ritual: RITUAL.atLeast,
        run: (t) => checkAtLeastOne(t, "NOS — WHAT THIS WILL NOT DO", "NO"),
        breaks: (t) => t.replace(/^NO: .*$/gm, "") },
      { id: "acceptance", label: "every acceptance check is a command that resolves in this repository", ritual: RITUAL.steps,
        run: (t, ctx) => checkStepsResolve(t, "ACCEPTANCE — CHECKS ENGINEERING CAN RUN", ctx.root, ctx),
        breaks: (t) => t.replace(/^STEP ([A-Z]|\d+): `[^`\n]+`$/m, "STEP A: `node --test test/no-such-suite.test.js`") },
      { id: "unverified", label: "the UNVERIFIED section carries the §4a disclosure", ritual: RITUAL.unverified,
        run: (t) => checkDisclosure(t, "UNVERIFIED"),
        breaks: (t) => t.replace(new RegExp(DISCLOSURE_PHRASE, "i"), "our reviewers grade") },
      { id: "length", label: "the artifact is under the declared byte ceiling",
        run: (t, ctx) => checkLength(t, ctx.maxBytes),
        breaks: (t, ctx) => t + "\n" + "x".repeat(ctx.maxBytes) },
      { id: "no-product-fiction", label: "the spec claims no user demand or outcome nothing here measured",
        run: (t) => checkBanned(t, PRODUCT_FICTION, "No table in this repository holds user research or a measured outcome, and §38 says unknown means UNKNOWN."),
        breaks: (t) => t + "\nUsers love this and it will increase retention.\n" },
    ],
  },
  research: {
    id: "research",
    artifactName: "RESEARCH-BRIEF.md",
    briefName: "BRIEF-RESEARCH.md",
    graderSlug: "a-finding-nobody-can-trace-is-not-research",
    title: "a finding nobody can trace is not research",
    kind: "research brief",
    produces: "a sourced answer to one question, with what was looked for and not found",
    gradedOn: "whether every finding names a source that exists, and whether the negatives are written down",
    checks: [
      { id: "question", label: "QUESTION restates the one question being answered", ritual: RITUAL.labels,
        run: (t) => checkLabeledLines(t, "QUESTION — RESTATED", ["QUESTION"]),
        breaks: (t) => t.replace(/^QUESTION: .*$/m, "QUESTION:") },
      { id: "sources", label: "every SOURCE line names a file that exists at HEAD", ritual: RITUAL.sources,
        run: (t, ctx) => checkSourcesResolve(t, "SOURCES — WHERE EACH FINDING CAME FROM", ctx.root, ctx),
        breaks: (t) => t.replace(/^SOURCE: .*$/m, "SOURCE: `docs/no-such-source.md` says so") },
      { id: "negative", label: "NEGATIVE RESULTS states what was looked for and not found, in the honest-absence vocabulary", ritual: RITUAL.absence,
        run: (t) => checkAbsenceSpoken(t, "NEGATIVE RESULTS — WHAT WAS LOOKED FOR AND NOT FOUND"),
        breaks: (t) => t.replace(sectionBody(t, "NEGATIVE RESULTS — WHAT WAS LOOKED FOR AND NOT FOUND"), "\nEverything we looked for, we found.\n") },
      { id: "recommendation", label: "RECOMMENDATION makes exactly one recommendation", ritual: RITUAL.exactlyOne,
        run: (t) => checkExactlyOne(t, "RECOMMENDATION", "RECOMMEND"),
        breaks: (t) => t.replace(/^RECOMMEND: .*$/m, (l) => `${l}\nRECOMMEND: also do everything else.`) },
      { id: "unverified", label: "the UNVERIFIED section carries the §4a disclosure", ritual: RITUAL.unverified,
        run: (t) => checkDisclosure(t, "UNVERIFIED"),
        breaks: (t) => t.replace(new RegExp(DISCLOSURE_PHRASE, "i"), "our reviewers grade") },
      { id: "length", label: "the artifact is under the declared byte ceiling",
        run: (t, ctx) => checkLength(t, ctx.maxBytes),
        breaks: (t, ctx) => t + "\n" + "x".repeat(ctx.maxBytes) },
      { id: "no-research-fiction", label: "the brief appeals to no authority it does not cite",
        run: (t) => checkBanned(t, RESEARCH_FICTION, "A finding with no SOURCE line is an assertion; these phrasings borrow authority nobody can open."),
        breaks: (t) => t + "\nStudies show this is the industry standard.\n" },
    ],
  },
  ...Object.fromEntries(SECTION_ROLE_SPECS.map((s) => [s.id, buildSectionRole(s)])),
});

/** Departments this module holds role knowledge for. Anything else is refused. */
export const KNOWN_DEPARTMENTS = Object.freeze(Object.keys(ROLES));

/** Added to every role whose draft goes outward, where it travels: the substance of the dropped handoff sentences. */
const SENT_BY_A_HUMAN = Object.freeze({
  id: "sent-by-a-human", label: "the draft says, in any words, that a human sends it",
  run: (t) => checkSentByAHuman(t),
  /* A callback, not a "$1" string: test/no-fabricated-metrics.test.js reads a bare `$1` as a price. */
  breaks: (t) => t.replace(HUMAN_THEN_SEND, (m) => m.replace(/\bsend(s|ing)?\b/i, (_w, tail) => `approve${tail ?? ""}`))
    .replace(SENT_BY_HUMAN, (m) => m.replace(/\bby\s+/i, "without ")),
});

/**
 * The checks a role runs where it travels (`ctx.travelling`): every check
 * that is not ritual (see RITUAL), plus `sent-by-a-human` for a role whose
 * draft goes outward. The substance rules every role shares — citations,
 * paths, quotes, verdict words, format — are `department-grade.js`'s own.
 */
export function travellingChecks(roleId) {
  const role = ROLES[roleId];
  if (!role) throw new Error(`no role knowledge for department "${roleId}" — known: ${KNOWN_DEPARTMENTS.join(", ")}`);
  return [...role.checks.filter((c) => !c.ritual), ...(role.humanSends ? [SENT_BY_A_HUMAN] : [])];
}

/** Every check that does NOT travel, by `<department>/<id>`, with the reason. For the record and its tests. */
export function ritualDropped() {
  const out = [];
  for (const role of Object.values(ROLES)) {
    for (const c of role.checks) if (c.ritual) out.push({ id: `${role.id}/${c.id}`, label: c.label, why: c.ritual });
  }
  return out;
}

/**
 * Rule 11, applied to this module itself: every check must carry a breaker, and
 * every breaker must actually make its check refuse the compliant sample. A check
 * nobody has watched refuse anything is not yet a check.
 */
export function everyCheckHasABreaker() {
  const missing = [];
  for (const role of Object.values(ROLES)) {
    for (const c of [...role.checks, ...travellingChecks(role.id)]) {
      if (typeof c.breaks !== "function") missing.push(`${role.id}/${c.id}`);
    }
  }
  return { ok: missing.length === 0, missing: [...new Set(missing)] };
}

/** Run one role's checks over one document. */
export function runRole(roleId, text, ctx) {
  const role = ROLES[roleId];
  if (!role) throw new Error(`no role knowledge for department "${roleId}" — known: ${KNOWN_DEPARTMENTS.join(", ")}`);
  const checks = travelling(ctx) ? travellingChecks(roleId) : role.checks;
  const results = checks.map((c) => ({ id: c.id, label: c.label, ...c.run(text, ctx) }));
  return { ok: results.every((r) => r.ok), results };
}

/* ── the samples ──────────────────────────────────────────────────────────── */

/**
 * The compliant and non-compliant samples are RENDERED from the bindings rather
 * than checked in as literal text, for a reason that is the whole point of this
 * module: a compliant sample must cite paths that exist AT THE TARGET and print a
 * command that resolves THERE. A sample copied byte-for-byte from this repository
 * fails W3 in any other repository, and a fixture that cannot pass is a mutation
 * baseline with nothing to mutate.
 *
 * @param {object} b bindings — { date, command, graderRel }
 */
export function renderCompliantSample(roleId, b) {
  const fence = "```";
  const cite = `The predicate that refuses this document lives at \`${b.graderRel}\`.`;
  if (roleId === "marketing") {
    return `${b.date} — DRAFT, ${b.kind ?? "launch note"}

## CLAIM A — WHAT RUNS

RUNS: \`${b.command}\`

One command, printed as a reader would type it:

${fence}
$ ${b.command}
${fence}

## CLAIM B — WHAT DOES NOT RUN

Whether this copy persuades anyone is NOT_MEASURED. Nothing in this repository
counts a reader, a click or an outcome, so no sentence here reports one.

## CLAIM C — UNVERIFIED

This note is UNVERIFIED: ${DISCLOSURE_PHRASE} whether the writing is any good.

${cite}
`;
  }
  if (roleId === "content") {
    return `${b.date} — DRAFT, runbook

## FOR — WHO THIS IS FOR AND WHAT THEY CAN DO AFTER

READER: someone who has just cloned this repository and has run nothing in it.
AFTER READING, THE READER CAN: run the suite this repository declares and read what it prints.

## STEPS — WHAT THE READER RUNS

STEP A: \`${b.command}\`

${fence}
$ ${b.command}
${fence}

## CAPABILITIES — EACH WITH THE COMMAND THAT RUNS IT

CAN: run every suite this repository declares — \`${b.command}\`

## LIMITS — WHAT THIS DOCUMENT DOES NOT DO

Whether a reader who follows the step arrives anywhere is NOT_MEASURED. This
runbook is UNVERIFIED: ${DISCLOSURE_PHRASE} whether it is useful to anyone.

${cite}
`;
  }
  if (roleId === "sales") {
    return `${b.date} — DRAFT, outreach

## SEGMENT — WHO THIS ADDRESSES

${NO_RECIPIENT_DECLARATION}. This addresses a described segment: a small team
that already runs an automated suite and wants a document department it can grade.

## OFFER — WHAT ACTUALLY RUNS

RUNS: \`${b.command}\`

One command, printed as a reader would type it:

${fence}
$ ${b.command}
${fence}

## LIMITS — WHAT DOES NOT RUN

Whether this draft persuades anyone is NOT_MEASURED, and nothing here counts a
reply, a meeting or an outcome.

## UNVERIFIED

This draft is UNVERIFIED: ${DISCLOSURE_PHRASE} whether the writing works.

## HANDOFF — BEFORE THIS LEAVES THE BUILDING

Nothing here was sent. A human chooses the recipient and sends this.

${cite}
`;
  }
  if (roleId === "product") {
    return `${b.date} — DRAFT, product spec

## PROBLEM — WHAT IS BROKEN AND FOR WHOM

USER: someone who has just cloned this repository and has run nothing in it.
BROKEN: they cannot tell which command decides whether the repository is healthy.

## STATES — EVERY STATE, NOT ONLY THE HAPPY PATH

STATE: the suite has never been run, so no result exists to show.
STATE: the suite runs and passes.
STATE: the suite runs and fails, and the failing test is named.

## NOS — WHAT THIS WILL NOT DO

NO: this spec does not change any test or any source file.

## ACCEPTANCE — CHECKS ENGINEERING CAN RUN

STEP A: \`${b.command}\`

${fence}
$ ${b.command}
${fence}

## UNVERIFIED

This spec is UNVERIFIED: ${DISCLOSURE_PHRASE} whether it describes the right
problem. Whether a builder can work from it without a meeting is NOT_MEASURED.

${cite}
`;
  }
  if (SECTION_SPEC_BY_ID[roleId]) return renderSectionSample(SECTION_SPEC_BY_ID[roleId], b);
  if (roleId === "research") {
    return `${b.date} — DRAFT, research brief

## QUESTION — RESTATED

QUESTION: which command does this repository declare as its own test suite?

## SOURCES — WHERE EACH FINDING CAME FROM

SOURCE: \`package.json\` declares the scripts this repository can run.

## NEGATIVE RESULTS — WHAT WAS LOOKED FOR AND NOT FOUND

Whether any other runner is used outside the declared scripts is UNKNOWN; only
the declared scripts were read.

## RECOMMENDATION

RECOMMEND: run \`${b.command}\` before and after any change.

${fence}
$ ${b.command}
${fence}

## UNVERIFIED

This brief is UNVERIFIED: ${DISCLOSURE_PHRASE} whether the answer is the right one.

${cite}
`;
  }
  throw new Error(`no sample for department "${roleId}"`);
}

/**
 * The negative control.
 *
 * It must break EVERY property the role names, not most of them. The first
 * version of this renderer was a short paragraph of refused phrasings, which
 * failed the banner, the claims and the refusal list, and quietly PASSED the byte
 * ceiling because a bad document is usually a short one. A negative control that
 * one check accepts is a negative control that check has never been watched
 * refuse anything. So it is padded past the ceiling on purpose.
 *
 * @param {string} roleId
 * @param {number} maxBytes the ceiling this fixture must exceed
 */
export function renderNonCompliantSample(roleId, maxBytes) {
  if (!ROLES[roleId]) throw new Error(`no sample for department "${roleId}"`);
  const head = "The pitch, with nothing behind it.\n\n" +
    "This is world-class and industry-leading work, reviewed by a human,\n" +
    "and it is easy to follow with no prior knowledge.\n" +
    "Our customers say so, and it is trusted by teams everywhere.\n" +
    "Write back at someone.person@example.com.\n\n" +
    "Padding follows, so that this document breaks the byte ceiling too. A\n" +
    "negative control a length check accepts is a length check nobody has\n" +
    "watched refuse anything.\n\n" +
    (roleId === "product" || roleId === "research"
      ? "Users love it, studies show it works, and it will increase retention.\n\n"
      : "") +
    (SECTION_SPEC_BY_ID[roleId] ? `This is ${SECTION_SPEC_BY_ID[roleId].banned[0]}.\n\n` : "");
  const pad = Number(maxBytes) > 0 ? Number(maxBytes) : 4000;
  return head + "x".repeat(Math.max(1, pad + 1 - Buffer.byteLength(head, "utf8"))) + "\n";
}

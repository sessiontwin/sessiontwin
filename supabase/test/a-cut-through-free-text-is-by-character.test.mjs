/**
 * A CUT THROUGH FREE TEXT IS BY CHARACTER — EVERY CUT, NOT FOUR OF THEM.
 *
 * `half-a-character-is-not-a-character.test.mjs` proved the defect and the
 * fix on the call sites it moved: `.slice(0, n)` cuts by UTF-16 CODE UNIT, so
 * a string whose n-th code unit lands between the two halves of an emoji is
 * cut to a LONE SURROGATE, which Postgres refuses at the json→text boundary
 * (22P02) and which no reader can display. `sliceChars` (`_shared/char-length.ts`)
 * cuts by code point and cannot manufacture one.
 *
 * That wave moved four call sites and left about ninety. A fix applied by hand
 * to a list of call sites is a list, and a list is out of date the day a new
 * handler cuts a goal with `.slice(0, 4000)`. So this file does not name the
 * call sites that must use `sliceChars`; it FINDS every cut and asks each one
 * what it is cutting.
 *
 * THE WALK. Every `.ts` under `supabase/functions/` (every handler and every
 * `_shared/` module), comments blanked by the one shared blanker
 * (`test/tests-source-block.js`), every `.slice(0, …)`, `.substring(0, …)` and
 * `.substr(0, …)`. For each, the RECEIVER — the expression being cut — is read
 * back from the call and given one of three verdicts (`classify` below):
 *
 *   PROVEN NOT TEXT — passes. An array literal or spread; a chain ending in
 *     an array method (`.split()`, `.filter()`, `.map()`, `Array.from()`, …);
 *     a parenthesised expression whose fallback is `[]`; a cast to an array
 *     type; a receiver guarded by `Array.isArray(<the same expression>) ?`;
 *     a cut whose result is used as an array (`.map(`, `.join(`, `as Array<`),
 *     which the Edge type-check would refuse on a string; a `.toISOString()`.
 *
 *   PROVEN TEXT — must be `sliceChars`, or listed. A `String(…)`, a template,
 *     a `.trim()` chain, a `JSON.stringify(…)`, a string-literal fallback, an
 *     `as string` cast, ANY request body field (`body.x`, `body?.[k]`), an
 *     identifier whose name says free text (goal, title, note, notes, …,
 *     singular or plural), or an identifier its own file declares `: string`
 *     or assigns from a string expression.
 *
 *   UNKNOWN — FAILS unless listed. A receiver nothing above proves either way
 *     is not given the benefit of the doubt. The first version of this file
 *     passed unknowns as "not text", and a reviewer planted
 *     `(body.user_agent as string).slice(0, 400)`, `body.detail.slice(0, 500)`
 *     and `body.notes.slice(0, 120)` in a handler and the file stayed green.
 *     Now each is text, and anything else it cannot read is a failure.
 *
 * The list, `NOT_FREE_TEXT`, holds each listed site with a category and a
 * reason: an identifier or key that must be cut the same way everywhere it
 * is compared, a hash, bytes, a value known to be ASCII, a value only ever
 * compared against a closed vocabulary, or an array whose declaration is
 * not visible at the cut. It is exact both ways — a site not on it fails,
 * and an entry that no longer matches a site fails — so it can only be
 * shortened on purpose.
 *
 * WHAT THIS DOES NOT CATCH, named rather than hidden:
 *   · a "proven not text" rule that is wrong about one site — chiefly a cast
 *     (`x as string[]`) on a value that is really a string. A cast from `any`
 *     is an assertion, not a check.
 *   · a cut written another way (`Array.prototype.slice.call`, a regex
 *     capture, `.substring(n - 10, n)`): only cuts from index 0 are read.
 *   · whether a value on `NOT_FREE_TEXT` is really what its reason says.
 *     The reason is a claim a reviewer reads; this file only holds it to the
 *     site it was written for.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const FUNCTIONS = join(REPO, "supabase", "functions");

/* ─────────────────────────────── the walk ─────────────────────────────── */

function sources() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const abs = join(dir, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else if (name.endsWith(".ts")) out.push(abs);
    }
  };
  walk(FUNCTIONS);
  return out;
}

const isIdChar = (c) => c !== undefined && /[A-Za-z0-9_$]/.test(c);

/** Index of the opener matching the closer at `close`, walking back. */
function openerBack(s, close, open, shut) {
  let depth = 0;
  for (let j = close; j >= 0; j -= 1) {
    const c = s[j];
    if (c === "`") { j = templateStartBack(s, j); continue; }
    if (c === shut) depth += 1;
    else if (c === open) { depth -= 1; if (depth === 0) return j; }
  }
  return -1;
}

/** Index of the backtick that opens the template literal closed at `end`. */
function templateStartBack(s, end) {
  for (let j = end - 1; j >= 0; j -= 1) {
    if (s[j] === "\\") continue;
    if (s[j] === "`" && s[j - 1] !== "\\") return j;
    if (s[j] === "}") {
      /* `${ … }` read backwards: skip to its `{`, then past the `$`. */
      const open = openerBack(s, j, "{", "}");
      if (open < 0) return -1;
      j = open - 1; // lands on `$`; the loop's decrement steps past it
    }
  }
  return -1;
}

/** Index of the quote opening the string literal closed at `end`. */
function quoteStartBack(s, end) {
  const q = s[end];
  for (let j = end - 1; j >= 0; j -= 1) {
    if (s[j] === "\n") return -1;
    if (s[j] === q && s[j - 1] !== "\\") return j;
  }
  return -1;
}

/** A keyword before `(` or `[` (`return [...]`, `await (…)`) starts an
 * expression; it is not a callee or an indexed value. */
const KEYWORDS = new Set(["return", "typeof", "await", "in", "of", "case", "yield", "void", "delete", "throw", "new", "else", "do"]);
function keywordEndsAt(s, p) {
  let k = p;
  while (k >= 0 && isIdChar(s[k])) k -= 1;
  return s[k] !== "." && KEYWORDS.has(s.slice(k + 1, p + 1));
}

const prevNonSpace = (s, i) => { let k = i; while (k >= 0 && /\s/.test(s[k])) k -= 1; return k; };

/**
 * The expression a `.slice` at `dot` is called on: a postfix chain read
 * backwards — identifiers, `.member`, `?.member`, calls, index brackets,
 * a parenthesised expression, an array literal, a template or string.
 */
export function receiverStart(s, dot) {
  let i = dot - 1;
  for (;;) {
    i = prevNonSpace(s, i);
    const c = s[i];
    let start;
    if (c === ")") {
      start = openerBack(s, i, "(", ")");
      if (start < 0) break;
      const p = prevNonSpace(s, start - 1);
      if ((isIdChar(s[p]) && !keywordEndsAt(s, p)) || s[p] === ")" || s[p] === "]") { i = p; continue; } // a call
      i = start - 1; // a parenthesised expression
    } else if (c === "]") {
      start = openerBack(s, i, "[", "]");
      if (start < 0) break;
      const p = prevNonSpace(s, start - 1);
      if ((isIdChar(s[p]) && !keywordEndsAt(s, p)) || s[p] === ")" || s[p] === "]") { i = p; continue; } // an index
      i = start - 1; // an array literal
      break;
    } else if (c === "`") {
      start = templateStartBack(s, i);
      if (start < 0) break;
      i = start - 1;
    } else if (c === '"' || c === "'") {
      start = quoteStartBack(s, i);
      if (start < 0) break;
      i = start - 1;
    } else if (isIdChar(c)) {
      while (i >= 0 && isIdChar(s[i])) i -= 1;
    } else {
      break;
    }
    /* A member access continues the chain; a spread (`...x`) does not. */
    let k = prevNonSpace(s, i);
    if (s[k] === "." && s[k - 1] !== ".") {
      if (s[k - 1] === "?") k -= 1;
      i = k - 1;
      continue;
    }
    break;
  }
  return i + 1;
}

export function receiverOf(s, dot) {
  return s.slice(receiverStart(s, dot), dot).trim();
}

/** The `(…)` argument list of the call whose `(` is at `open`, inclusive. */
function argsAt(s, open) {
  let depth = 0;
  for (let j = open; j < s.length; j += 1) {
    if (s[j] === "(") depth += 1;
    else if (s[j] === ")") { depth -= 1; if (depth === 0) return s.slice(open, j + 1); }
  }
  return s.slice(open);
}

const norm = (t) => t.replace(/\s+/g, " ").trim();

/**
 * Names that say "a person or a model typed this". Matched against the LAST
 * identifier of the receiver, case-insensitive, as a suffix, singular or
 * plural — so `firstGoal`, `doneWhenRaw`, `notes` and `titles` are all caught.
 */
const FREE_TEXT_NAME = /(goal|title|statement|question|text|name|summary|reason|note|message|label|why|instruction|answer|choice|target|horizon|sentence|content|description|cite|scoped|template|ruling|kind|path|verifier|key|raw|dw|detail|comment|body|prompt|bio|caption|subject|agent)s?$/i;

/** Methods whose result is an array: a chain ending in one is cutting a list.
 * (`concat` is not here — a string has it too.) */
const ARRAY_METHODS = new Set(["split", "filter", "map", "sort", "reverse", "flat", "flatMap", "keys", "values", "entries", "from"]);

/** The receiver's LAST postfix step is a call to an array method. */
function endsInArrayCall(r) {
  if (!r.endsWith(")")) return false;
  const open = openerBack(r, r.length - 1, "(", ")");
  if (open < 0) return false;
  const m = r.slice(0, open).match(/\.\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*$/);
  return Boolean(m && ARRAY_METHODS.has(m[1]));
}

function lastIdentifier(receiver) {
  const m = receiver.match(/([A-Za-z_$][A-Za-z0-9_$]*)\s*$/);
  return m ? m[1] : null;
}

const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * What the cut's result is used as, read from the text right after the call:
 * a method a string does not have (`.map`, `.join`, `.reverse`, …) or a cast
 * to an array type. The Edge type-check suite refuses either on a string, so
 * the receiver is an array.
 */
const USED_AS_ARRAY = /^\s*(?:as\s+(?:unknown\s+as\s+)?(?:Array\s*<|[A-Za-z_$][\w$]*\s*\[\])|\??\.\s*(?:map|filter|forEach|join|some|every|reduce|flatMap|find|findIndex|sort|reverse)\s*\()/;

/**
 * What the receiver of a cut is PROVEN to be, from its spelling:
 *   { kind: "array" | "ascii" }  proven not text — passes;
 *   { kind: "text" }             proven text — must be `sliceChars`, or listed;
 *   { kind: "unknown" }          proven nothing — must be listed (FAIL CLOSED).
 *
 * `before` is the source just before the receiver, `after` the source just
 * after the call; both may be empty (the unit cases below pass neither).
 * Proofs of "not text" are checked first and are each a fact the type
 * checker would hold the code to; everything else that is not proven text is
 * unknown, and an unknown cut is a failure until a reviewer writes down what
 * it is.
 */
export function classify(receiver, fileSource = "", before = "", after = "") {
  const r = norm(receiver);
  /* ── proven NOT text ── */
  if (endsInArrayCall(r)) return { kind: "array", why: "a chain ending in an array method" };
  if (/^\(?\s*\[/.test(r)) return { kind: "array", why: "an array literal" };
  if (r.startsWith("(") && /(?:\|\||\?\?)\s*\[\s*\]\s*\)$/.test(r)) {
    return { kind: "array", why: "a parenthesised expression whose fallback is []" };
  }
  if (r.startsWith("(") && /\bas\s+(?:unknown\s+as\s+)?(?:Array\s*<|[A-Za-z_$][\w$]*\s*\[\])/.test(r)) {
    return { kind: "array", why: "a cast to an array type" };
  }
  if (before && new RegExp(`Array\\.isArray\\(\\s*${reEsc(r)}\\s*\\)\\s*(?:\\?|&&)\\s*$`).test(norm(before))) {
    return { kind: "array", why: "guarded by Array.isArray on the same expression" };
  }
  if (after && USED_AS_ARRAY.test(after)) {
    return { kind: "array", why: "its cut is used as an array, which a string cannot be" };
  }
  if (/\.toISOString\(\)$/.test(r)) return { kind: "ascii", why: "a Date's ISO string" };
  /* ── proven text ── */
  if (/^\(?\s*`/.test(r)) return { kind: "text", why: "a template literal" };
  if (/\bString\s*\(/.test(r)) return { kind: "text", why: "a String(…) conversion" };
  if (/\bJSON\.stringify\s*\(/.test(r)) return { kind: "text", why: "a JSON.stringify(…) result" };
  if (/\.trim\(\)$/.test(r)) return { kind: "text", why: "a .trim() chain" };
  if (/\|\|\s*[`"']/.test(r) || /\?\?\s*[`"']/.test(r)) {
    return { kind: "text", why: "an expression whose fallback is a string literal" };
  }
  if (/\bas\s+string\b(?!\s*\[)/.test(r)) return { kind: "text", why: "an `as string` cast" };
  if (/(?:^|[^\w$.])body\s*(?:\?\.|\.|\[)/.test(r)) {
    return { kind: "text", why: "a request body field — whoever sent the request typed it" };
  }
  const id = /^[A-Za-z_$][A-Za-z0-9_$.?]*$/.test(r) ? lastIdentifier(r) : null;
  if (id) {
    if (FREE_TEXT_NAME.test(id)) return { kind: "text", why: `the name ${id}` };
    const declared = new RegExp(
      `\\b${reEsc(id)}\\s*\\??:\\s*string\\b(?!\\s*\\[)`
      + `|\\b(?:const|let)\\s+${reEsc(id)}\\s*=\\s*(?:String\\s*\\(|\`|JSON\\.stringify\\(`
      + `|[^;\\n]*\\.(?:trim|trimEnd|trimStart|join|replace|replaceAll|toLowerCase|toUpperCase)\\()`,
    );
    if (declared.test(fileSource)) return { kind: "text", why: `${id}, declared a string in this file` };
  }
  return { kind: "unknown", why: "nothing in its spelling proves it is or is not text" };
}

/** Every cut from index 0 in one source (comments already blanked). */
export function cutsIn(file, blanked) {
  const cuts = [];
  const re = /\.(slice|substring|substr)\(\s*0\s*,/g;
  let m;
  while ((m = re.exec(blanked))) {
    const start = receiverStart(blanked, m.index);
    const receiver = blanked.slice(start, m.index).trim();
    const callText = argsAt(blanked, m.index + m[1].length + 1);
    const callEnd = m.index + m[1].length + 1 + callText.length;
    const verdict = classify(
      receiver,
      blanked,
      blanked.slice(Math.max(0, start - 300), start),
      blanked.slice(callEnd, callEnd + 80),
    );
    cuts.push({
      file,
      line: blanked.slice(0, m.index).split("\n").length,
      receiver: norm(receiver),
      site: norm(`${receiver}.${m[1]}${callText}`),
      kind: verdict.kind,
      why: verdict.why,
    });
  }
  return cuts;
}

/** Every cut from index 0 in every Edge source, with its verdict. */
export function scanCuts() {
  return sources().flatMap((abs) => cutsIn(relative(FUNCTIONS, abs), blankComments(readFileSync(abs, "utf8"))));
}

/* ─────────────── the cuts that are not free text, and why ─────────────── *
 *
 * Keyed by file and the exact site text (whitespace collapsed). `count` is
 * how many times that exact site appears in that file. Categories:
 *   id          an identifier or key, compared against a stored copy; every
 *               site that cuts it must cut it the same way, so it is not
 *               changed piecemeal here, and it is not prose.
 *   hash        hex digest output — ASCII by construction.
 *   ascii       a value that cannot hold a surrogate by construction.
 *   bytes       a Uint8Array, not a string.
 *   vocabulary  the cut value is only compared against a closed ASCII list,
 *               never stored and never shown.
 *   array       a list cut by count, whose array-ness the spelling at the cut
 *               does not prove; the reason names the declaration that does.
 */
const NOT_FREE_TEXT = [
  { file: "_shared/auth.ts", site: "digest.slice(0, 16)", count: 2, category: "hash",
    why: "a SHA-256 hex digest; the principal is `cli:`/`svc:` plus sixteen hex digits." },
  { file: "_shared/claim.ts", site: 'String(machineId || "machine").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 48)', count: 1, category: "ascii",
    why: "the replace before the cut leaves only [a-zA-Z0-9._-]; there is no surrogate left to split." },
  { file: "_shared/device-code.ts", site: 'String(headers.get(name) ?? "").split(",")[0].trim().toLowerCase().slice(0, 64)', count: 1, category: "ascii",
    why: "an HTTP header value; the Headers API only carries ByteStrings (U+0000–U+00FF), which hold no surrogate." },
  { file: "_shared/device-code.ts", site: "code.slice(0, 4)", count: 1, category: "ascii",
    why: "the pairing user code, minted from this file's own unambiguous ASCII alphabet, shown as XXXX-XXXX." },
  { file: "_shared/github-repos-edge.ts", site: "r.default_branch.trim().slice(0, 120)", count: 1, category: "id",
    why: "a git ref name from GitHub, compared against refs; workspace/index.ts and repo-observe-edge.ts cut the same ref the same way, and a ref cut at all is a different ref." },
  { file: "_shared/repo-observe-edge.ts", site: 'atob(String(data.content).replace(/\\n/g, "")).slice(0, 80_000)', count: 1, category: "ascii",
    why: "atob returns a binary string — every code unit is 0–255 — so no surrogate exists to split." },
  { file: "_shared/repo-observe-edge.ts", site: "String(meta.default_branch).trim().slice(0, 120)", count: 1, category: "id",
    why: "a git ref name; cut the same way as github-repos-edge.ts and workspace set_default_branch." },
  { file: "_shared/skill-carriage.ts", site: "s.slice(0, CARRIAGE_SLUG_CHARS)", count: 1, category: "id",
    why: "a skill slug — stored slugs match SKILL_SLUG_RE (ASCII) — and carriageSlug is the ONE implementation both the write side and the read side call, so they cannot disagree." },
  { file: "_shared/step-kind.ts", site: 'String(kind || "").trim().slice(0, 40)', count: 1, category: "vocabulary",
    why: "the cut value is only tested against KNOWN and replaced by `note` when it is not in it; it is never stored or shown." },
  { file: "_shared/stripe-checkout.ts", site: "(await hmacHex(secret, licenseMessage(ws, issuedOnIso))).slice(0, 32)", count: 1, category: "hash",
    why: "HMAC-SHA256 hex output, ASCII by construction." },
  { file: "_shared/stripe-checkout.ts", site: "(await hmacHex(secret, licenseMessage(ws, issuedOn))).slice(0, 32)", count: 1, category: "hash",
    why: "HMAC-SHA256 hex output, ASCII by construction." },
  { file: "_shared/stripe-webhook.ts", site: "part.slice(0, idx)", count: 1, category: "ascii",
    why: "a piece of the Stripe-Signature header (a ByteString), cut at its own `=`." },
  { file: "report/index.ts", site: "String(body.machine_id).slice(0, 160)", count: 2, category: "id",
    why: "the machine fingerprint the worker mints; it is compared with the lease holder, so every site that reads it must cut it identically." },
  { file: "report/index.ts", site: "String(body.claim_token).slice(0, 120)", count: 4, category: "id",
    why: "the claim token minted by this plane and compared with the stored one; four sites cut it the same way on purpose." },
  { file: "report/index.ts", site: "machineId.slice(0, 160)", count: 1, category: "id",
    why: "the same machine fingerprint as body.machine_id, cut to the same 160 code units it was cut to on the way in; the environments row is found by equality on it, so it must be cut the way the two body.machine_id sites cut it." },
  { file: "_shared/social-account-edge.ts", site: "raw.slice(0, 12)", count: 1, category: "bytes",
    why: "a Uint8Array from b64urlDec — the 12-byte AES-GCM nonce of a sealed credential, not a string." },
  { file: "_shared/twin-edge.ts", site: 'String(question || "") .toLowerCase() .replace(/\\b[0-9a-f]{7,}\\b/g, "<hash>") .replace(/\\b\\d+(\\.\\d+)?\\b/g, "<n>") .replace(/"[^"]*"|\'[^\']*\'/g, "<str>") .replace(/\\S*\\/\\S*/g, "<path>") .replace(/\\s+/g, " ") .trim().slice(0, 200)', count: 1, category: "id",
    why: "patternOf is a precedent KEY computed three times — here, src/lib/twin.js and base44/shared/twin.js — and matched by equality across them; moving only this copy would make one question two keys. NOT FIXED: the stored approvals.pattern can still end in half a character; moving all three copies together is reported as follow-up work." },
  { file: "report/index.ts", site: "String(item.local_event).slice(0, 120)", count: 1, category: "id",
    why: "the worker's local event name, a key into its own ledger — not prose." },
  { file: "workspace/index.ts", site: "token.slice(0, 12)", count: 1, category: "ascii",
    why: "the minted CLI token's visible prefix; the token is this plane's own ASCII." },
  { file: "workspace/index.ts", site: "String(body.dedupe_key).slice(0, 160)", count: 1, category: "id",
    why: "an idempotency key compared with stored keys; the caller's key, not their prose." },
  { file: "workspace/index.ts", site: "String(body.default_branch).trim().slice(0, 120)", count: 1, category: "id",
    why: "a git ref name the founder picks from their repository's branches; cut the same way as the two observe paths, and a ref cut at all is a different ref." },
  /* Arrays the spelling at the cut cannot prove. Each reason names the
   * declaration that makes it one; the fail-closed test is what put them here. */
  { file: "_shared/founder-query-edge.ts", site: "cards.slice(0, 3)", count: 1, category: "array",
    why: "the parameter `cards: MissionCard[]` of citeMissions — a list of mission cards, cut to the first three citations." },
  { file: "_shared/os-brief-edge.ts", site: "live.slice(0, cap)", count: 1, category: "array",
    why: "`const live = opts.live || []`, where opts.live is typed `Row[] | null | undefined` — a list of agent rows." },
  { file: "_shared/os-brief-edge.ts", site: "answered.slice(0, MEMORY_PRECEDENT_CAP)", count: 1, category: "array",
    why: "`const answered = approvals.filter((a) => a.answered)` — a filtered list of approval rows." },
  { file: "_shared/os-brief-edge.ts", site: "proven.slice(0, MEMORY_OUTCOME_CAP)", count: 1, category: "array",
    why: "`const proven = provenObjectives(objectives)`, declared to return `Row[]`." },
  { file: "_shared/skill-report.ts", site: "list.slice(0, MAX_SKILL_REPORTS)", count: 1, category: "array",
    why: "`const list = Array.isArray(posted) ? posted : []` — the posted skill reports, capped by count." },
  { file: "_shared/web-push.ts", site: "block.slice(0, length)", count: 1, category: "bytes",
    why: "`block` is the Uint8Array HMAC output inside hkdfExpand — bytes, not a string." },
  { file: "_shared/web-push.ts", site: "verdictIds.slice(0, PUSH_EVIDENCE_CAP)", count: 1, category: "array",
    why: "`objectiveVerdictIds(objective)`, declared to return `string[]` — a list of verdict ids, capped by count." },
  { file: "workspace/index.ts", site: "sweepRead.slice(0, STALL_SWEEP_READ)", count: 1, category: "array",
    why: "`const sweepRead = openMissions || []`, the rows of a `missions` select — a list, capped by count." },
  { file: "workspace/index.ts", site: "missionsProbed.slice(0, OS_BRIEF_CAPS.missions)", count: 1, category: "array",
    why: "declared `(… || []) as unknown as Array<…>` — the brief's mission rows, capped by count." },
  { file: "workspace/index.ts", site: "verdictRows.slice(0, verdictsCap)", count: 1, category: "array",
    why: "declared `let verdictRows: Array<Record<string, unknown>> = []` — the brief's verdict rows, capped by count." },
];

const CATEGORIES = new Set(["id", "hash", "ascii", "bytes", "vocabulary", "array"]);
const keyOf = (f, s) => `${f} :: ${s}`;

let scanned = null;
function scan() {
  if (!scanned) scanned = scanCuts();
  return scanned;
}

/* ──────────────────────────────── tests ──────────────────────────────── */

describe("HARNESS — the walk and the classifier measure what this file says", () => {
  it("the defect is real in this Node: .slice cuts a pair in half at an odd boundary", () => {
    const cut = ("a".repeat(119) + "\u{1F600}tail").slice(0, 120);
    assert.equal(cut.isWellFormed(), false, "PREMISE: .slice no longer splits a pair — this file's reason is gone");
  });

  it("the walk reached every handler and _shared/", () => {
    const files = new Set(scan().map((c) => c.file.split("/")[0]));
    for (const dir of ["_shared", "workspace", "report", "answer"]) {
      assert.ok(files.has(dir), `HARNESS: no cut found under ${dir}/ — the walk is not reading it`);
    }
    assert.ok(scan().length >= 50, `HARNESS: only ${scan().length} cuts found — the needle has stopped searching`);
    /* The cuts that were moved are not cuts any more; they are counted here
     * so that a walk which silently stopped reading files cannot pass. */
    const moved = sources()
      .map((abs) => (blankComments(readFileSync(abs, "utf8")).match(/\bsliceChars\s*\(/g) || []).length)
      .reduce((a, b) => a + b, 0);
    assert.ok(moved >= 100, `HARNESS: only ${moved} sliceChars calls found across the Edge sources`);
    assert.ok(scan().some((c) => c.kind === "array"), "HARNESS: nothing proven an array — the classifier is calling everything text");
  });

  const shaped = [
    ['String(body.title || goal)', "text"],
    ['String(body.goal || "").trim()', "text"],
    ["`Scheduled: ${row.goal}`", "text"],
    ["`a ${`b ${c}`} d`", "text"],
    ["firstGoal", "text"],
    ["proposal.question", "text"],
    ['xs.map(f).join(",").trim()', "text"],
    ['(typeof d === "string" ? d : JSON.stringify(d))', "text"],
    ["(inherited.goal || `Advance ${id}`)", "text"],
    /* The three the reviewer planted and the first version of this file passed. */
    ["(body.user_agent as string)", "text"],
    ["body.detail", "text"],
    ["body.notes", "text"],
    ["row.notes", "text"],
    ["(x as string)", "text"],
    ["body?.[k]", "text"],
    ["(subs || [])", "array"],
    ["(rows ?? [])", "array"],
    ['String(row.storage_path).split("/")', "array"],
    ["[...new Set(xs)]", "array"],
    ["missionsRaw .filter((m) => keep(m))", "array"],
    ["Array.from(s)", "array"],
    ["((probed || []) as Array<Record<string, unknown>>)", "array"],
    ["new Date().toISOString()", "ascii"],
    /* FAIL CLOSED: a receiver nothing proves is unknown, never "not text". */
    ["liveRows", "unknown"],
    ["cards", "unknown"],
    ["(await hmacHex(k, m))", "unknown"],
    ["(x as string[])", "array"],
    ['(a + "b").concat(c)', "unknown"],
  ];
  for (const [receiver, want] of shaped) {
    it(`classifies ${receiver} as ${want}`, () => {
      assert.equal(classify(receiver, "").kind, want, `classify said ${JSON.stringify(classify(receiver, ""))}`);
    });
  }

  it("an identifier declared `: string` in its file is text; the same name undeclared is unknown", () => {
    assert.equal(classify("s", "function clip(s: string, max: number) {}").kind, "text");
    assert.equal(classify("s", "const s = String(v ?? '').trim();").kind, "text");
    assert.equal(classify("s", "const s = v.trim();").kind, "text");
    assert.equal(classify("joined", 'const joined = lines.join("\\n");').kind, "text");
    assert.equal(classify("s", "const s = rows;").kind, "unknown");
    assert.equal(classify("s", "let s: string[] = [];").kind, "unknown");
  });

  it("a cut is proven an array by an Array.isArray guard, or by being used as one — and not otherwise", () => {
    const at = (src) => cutsIn("t.ts", src)[0];
    assert.equal(at("const p = Array.isArray(body.learnings) ? body.learnings.slice(0, 50) : [];").kind, "array");
    assert.equal(at("const p = Array.isArray(body.other) ? body.learnings.slice(0, 50) : [];").kind, "text");
    assert.equal(at("const l = running.slice(0, 3).map((c) => c.id);").kind, "array");
    assert.equal(at("const b = items.slice(0, 50) as Array<Record<string, unknown>>;").kind, "array");
    assert.equal(at("const l = running.slice(0, 3).length;").kind, "unknown");
  });

  it("the reviewer's three plants and a control, scanned as a handler would be, are each flagged", () => {
    const src = [
      "const a = { user_agent: body.user_agent ? (body.user_agent as string).slice(0, 400) : null };",
      "const b = { target: body.target ? body.detail.slice(0, 500) : null };",
      "const c = { horizon: body.horizon ? body.notes.slice(0, 120) : null };",
      "const d = cards.slice(0, 3);",
      "const e = (rows || []).slice(0, 3);",
    ].join("\n");
    const kinds = cutsIn("plant.ts", src).map((c) => c.kind);
    assert.deepEqual(kinds, ["text", "text", "text", "unknown", "array"]);
  });

  it("the receiver is read back through calls, members, templates and a spread", () => {
    const src = "x = [...(rows || []).slice(0, 3)]; y = `a ${b} c`.slice(0, 9); z = String(q).trim().slice(0, 4);";
    const at = (needle) => src.indexOf(needle);
    assert.equal(receiverOf(src, at(".slice(0, 3)")), "(rows || [])");
    assert.equal(receiverOf(src, at(".slice(0, 9)")), "`a ${b} c`");
    assert.equal(receiverOf(src, at(".slice(0, 4)")), "String(q).trim()");
  });
});

describe("every cut through free text is by character", () => {
  const allowed = () => new Map(NOT_FREE_TEXT.map((e) => [keyOf(e.file, e.site), e]));

  it("no text-shaped .slice(0, n) is left outside NOT_FREE_TEXT — route it through sliceChars", () => {
    const listed = allowed();
    const offenders = scan()
      .filter((c) => c.kind === "text" && !listed.has(keyOf(c.file, c.site)))
      .map((c) => `${c.file}:${c.line}  ${c.site}   (${c.why})`);
    assert.deepEqual(offenders, [],
      `${offenders.length} cut(s) by UTF-16 code unit on free text — each can leave half a character `
      + `that Postgres refuses (22P02). Use sliceChars from _shared/char-length.ts, or, if the value `
      + `is genuinely not free text, add it to NOT_FREE_TEXT with its reason:\n  ${offenders.join("\n  ")}`);
  });

  it("FAIL CLOSED: no cut whose receiver nothing proves is left outside NOT_FREE_TEXT", () => {
    const listed = allowed();
    const offenders = scan()
      .filter((c) => c.kind === "unknown" && !listed.has(keyOf(c.file, c.site)))
      .map((c) => `${c.file}:${c.line}  ${c.site}`);
    assert.deepEqual(offenders, [],
      `${offenders.length} cut(s) on a receiver this file cannot prove is or is not text. A cut it cannot `
      + `read is not passed as "not text": use sliceChars if it is anything a person or a model typed, `
      + `or add it to NOT_FREE_TEXT with what it is (array, bytes, hash, …) and why:\n  ${offenders.join("\n  ")}`);
  });

  it("NOT_FREE_TEXT is exact: every entry matches its site the stated number of times", () => {
    const counts = new Map();
    for (const c of scan()) counts.set(keyOf(c.file, c.site), (counts.get(keyOf(c.file, c.site)) || 0) + 1);
    const wrong = NOT_FREE_TEXT
      .filter((e) => counts.get(keyOf(e.file, e.site)) !== e.count)
      .map((e) => `${keyOf(e.file, e.site)} — listed ${e.count}, found ${counts.get(keyOf(e.file, e.site)) || 0}`);
    assert.deepEqual(wrong, [], `stale entries — a site that moved to sliceChars or changed must leave the list:\n  ${wrong.join("\n  ")}`);
  });

  it("every NOT_FREE_TEXT entry carries a known category and a reason", () => {
    for (const e of NOT_FREE_TEXT) {
      assert.ok(CATEGORIES.has(e.category), `${e.file}: unknown category ${e.category}`);
      assert.ok(e.why && e.why.length > 20 && !/placeholder/i.test(e.why), `${keyOf(e.file, e.site)}: no reason`);
    }
  });
});

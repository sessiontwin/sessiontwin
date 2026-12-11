/**
 * THE MORNING SENTENCE — PROSE OVER EVIDENCE, AND NEVER BEYOND IT.
 *
 * ── WHY THIS, AND WHY BEFORE ANYTHING ELSE A MODEL COULD DO ──────────────────
 *
 * What a founder buys is not a tamper-evident ledger. It is one sentence: "this
 * worked while I slept, and I believe the result." The ledger is the reason the user
 * CAN believe it; it is not the thing the user reads. Today the user is handed verdicts,
 * counts and a judgment queue and has to assemble that sentence themselves, which
 * is the babysitting the product exists to remove.
 *
 * So this is the safest possible use of a model in the whole system, and the one
 * closest to the money: it introduces no new state, it summarises facts that are
 * already signed, and if it is wrong the evidence is still sitting there,
 * unchanged and checkable.
 *
 * ── THE RULE THAT MAKES IT SAFE ──────────────────────────────────────────────
 *
 * A summary is where "no invented PASS" dies quietly, because prose is exactly
 * how an unproven claim gets laundered into a believed one. "Everything went
 * well overnight" is not a verdict, but it reads like one.
 *
 * So the model is not trusted with the facts — it is handed them, and the reply
 * is checked BACK against them:
 *
 *   · Every digit — and every spelled-out number ("two", "twenty-five") — in
 *     the prose must appear in the facts. A number the evidence does not
 *     contain cannot be phrased into existence.
 *   · A verdict word (PASS / FAIL / INCONCLUSIVE / ABANDONED / UNKNOWN / verified
 *     / proven — see `VERDICT_STEMS`) may appear, in any inflection or case
 *     ("passed", "PASSING", "abandoned"), only if that same word family is in
 *     the facts. The model may DESCRIBE a verdict; it may not ISSUE one, and it
 *     may not launder one past this guard by conjugating it differently.
 *     Success-shaped words ("succeeded", "done", "worked", "fixed",
 *     "completed" — `SUCCESS_CLAIM`) describe a PASS and need a PASS verdict
 *     in the facts; denying one ("did not complete") is not claiming it.
 *   · The claims this company has never earned — walking away, closing the
 *     laptop, unattended autonomy — are refused outright, whatever the facts say.
 *
 * A reply that fails any of these is not trimmed or corrected. It is refused,
 * and the founder gets the plain rendering the user gets today. Empty beats a
 * beautiful lie, and a summary is the most beautiful lie available.
 *
 * Runs on their machine through their `claude`, like `session-learnings.js` and
 * `objective-plan.js`. OFF BY DEFAULT: `MORNING_BRIEF=1`.
 */
import { runClaudePrint } from "./claude-print.js";

/** Hard ceiling. A brief nobody reads is the failure this replaces. */
export const MAX_NARRATIVE_CHARS = 600;

/**
 * The closed verdict vocabulary a run can actually produce — hand-copied,
 * not imported, from `stwin/src/verifiers/index.js:33`'s `VERDICTS`
 * ("The four verdicts, and only four."). Hand-copied because `stwin`'s
 * package `exports` map does not publish a `./verifiers` subpath and the
 * vendored copy in `morning/vendor/` is a tarball snapshot, not live
 * source — the same boundary `ledger.js:387-388` already hand-copies this
 * exact enum across, for the exact same reason.
 *
 * `UNKNOWN` is deliberately NOT in this enum. It is not a verdict this
 * system emits; it is a fallback placeholder string from an unrelated file
 * (`decision-bridge.js`'s "attribution unknown" text). It stayed in the
 * guarded vocabulary below anyway — see `VERDICT_WORDS` — because it is
 * still judgement-shaped prose a model should not get to assert unsupported,
 * just not because it is a verdict.
 *
 * `test/the-verdict-vocabulary-cannot-drift-quietly.test.js` reads this same
 * upstream file's source text directly (not an import — a text scan, so the
 * `exports` boundary above does not block it) and fails the moment
 * `VERDICT_ENUM` here disagrees with it, so this cannot fall a day behind
 * the real vocabulary again without a named red test.
 */
export const VERDICT_ENUM = Object.freeze(["PASS", "FAIL", "INCONCLUSIVE", "ABANDONED"]);

/**
 * Every guarded verdict-ish word, plus the English glosses a model actually
 * writes for one of them ("verified" / "proven" both describe PASS; nothing
 * describes UNKNOWN, which is not a verdict — see `VERDICT_ENUM` above).
 * Keyed so that adding a fifth entry to `VERDICT_ENUM` without adding its
 * stem here is a mechanical, test-visible gap
 * (`test/the-verdict-vocabulary-cannot-drift-quietly.test.js` also asserts
 * `VERDICT_ENUM.every((w) => w in VERDICT_STEMS)`), not a silent
 * wave-through — the mistake this file is being fixed for today, and the
 * one the `20260901093000` migration header names in one line: "A deny-list
 * would silently wave the new word through, which is how a check ceases to
 * exist."
 *
 * Each stem is a regex FRAGMENT, not a literal word, so the guard below
 * catches the inflected and lower-cased forms a model actually writes
 * ("PASSED", "passing", "abandoned") in both directions: the SAME pattern
 * checks whether the prose asserts the word and whether the facts carry it,
 * so a real PASS in the facts licenses "passed" in the prose and nothing
 * narrower, and a bare "PASS" in the facts is not defeated by a model that
 * only ever writes "passed".
 *
 * Word-bounded (`\b...\b`) on purpose, and that boundary is a real,
 * accepted cost, not an oversight: `\bpass(?:e[sd]|ing)?\b` does NOT fire
 * inside "bypassing" or "surpassed" (no boundary between the run of word
 * characters), but it DOES fire on a standalone "passed" inside something
 * like a repository name written as "auth-passed-checks", because a hyphen
 * is a real word boundary too. That is a false refusal this guard can
 * produce. The line is drawn on the side of refusing: a refused narrative
 * costs nothing but the plain rendering the founder already sees today
 * (`validateNarrative`'s own rule, "empty beats a beautiful lie"), while an
 * invented PASS that this guard is supposed to catch costs their believing
 * something nobody verified. If this false-positive shape is ever measured
 * live rather than reasoned about, the fix is a facts-aware exception, not
 * a looser boundary.
 */
export const VERDICT_STEMS = Object.freeze({
  PASS: "pass(?:e[sd]|ing)?",
  FAIL: "fail(?:s|ed|ing)?",
  INCONCLUSIVE: "inconclusive(?:ly)?",
  ABANDONED: "abandon(?:s|ed|ing|ment)?",
  UNKNOWN: "unknown",
  verified: "verif(?:y|ies|ying|ied)",
  proven: "prov(?:e|es|ing|ed|en)",
});

/**
 * Words that assert a judgement. The model may use one only when the facts
 * already carry it — describing a verdict is reporting; producing one is not
 * its job, and `fn://verify` is the only thing entitled to it.
 */
export const VERDICT_WORDS = Object.freeze(Object.keys(VERDICT_STEMS));

/** Case-insensitive, inflection-tolerant matcher for one guarded word. Same
 * pattern object is reused against prose and against facts — see
 * `VERDICT_STEMS` for why that symmetry is the point. */
export function verdictPattern(word) {
  const stem = VERDICT_STEMS[word];
  if (!stem) throw new Error(`no stem registered for verdict word "${word}"`);
  return new RegExp(`\\b${stem}\\b`, "i");
}

/**
 * Claims this product has never earned, refused regardless of the facts.
 *
 * These are the exact phrases the law names — the ones that turn a governed run
 * into a promise about unattended autonomy that no measurement supports.
 */
export const FORBIDDEN_CLAIMS = Object.freeze([
  /\bclose (your|the) laptop\b/i,
  /\bwalk away\b/i,
  /\bunattended autonomy\b/i,
  // `autonomously` has no word boundary after `autonomous`, so the adverb slipped
  // through the first version of this pattern — caught by its own test.
  /\bfully autonomous(ly)?\b/i,
  /\bwhile you (slept|sleep)\b/i,
  /\bhands?[- ]free\b/i,
]);

/** Opt-in, like every other edge that spends their tokens. */
export function narrativeEnabled(env = process.env) {
  return env.MORNING_BRIEF === "1" || env.MORNING_BRIEF === "true";
}

/**
 * Normalise what is known into the ONLY things the model may see.
 *
 * Deliberately small. Everything passed in here is something the model is
 * permitted to say, so the shape of this object IS the permission boundary —
 * widening it is a decision, not a refactor.
 */
export function narrativeFacts({
  outcome = null,
  verdicts = [],
  decisionsWaiting = 0,
  objectivesClosed = 0,
  blocked = [],
} = {}) {
  return {
    outcome: outcome ? String(outcome) : null,
    verdicts: verdicts.map((v) => String(v)).filter(Boolean),
    decisionsWaiting: Number(decisionsWaiting) || 0,
    objectivesClosed: Number(objectivesClosed) || 0,
    blocked: blocked.map((b) => String(b)).filter(Boolean),
  };
}

/**
 * Words that describe a PASS without saying it (audit F77): against facts
 * carrying only a FAIL, "The mission succeeded and the work is done." used to
 * be accepted, because only the verdict families were guarded.
 *
 * Licensed ONLY by a verdict whose own verdict word — its leading word, the
 * "PASS" of "PASS auth mission" — is in the PASS / "verified" / "proven"
 * family (`passingVerdict`). Not by the facts' text at large: a FAIL whose
 * mission is titled "Fixed login bug" or "Complete the onboarding", or a
 * blocked line that says "done", carries a success word and no success.
 */
const SUCCESS_STEM = "(?:succe(?:ed|eds|eded|eding|ss|ssful|ssfully)|complet(?:e|es|ed|ing|ion)|done|worked|fixed)";
const SUCCESS_CLAIM = new RegExp(`\\b${SUCCESS_STEM}\\b`, "i");

/**
 * A success word DENIED, which is not a claim of success: "did not complete",
 * "has not been fixed", "never worked", "Nothing was done", "Nothing is fixed
 * yet", "no bug was fixed", "failed to complete". Refusing these over a FAIL
 * refused the honest sentence (the first F77 fix did). Read narrowly on
 * purpose: the negator must govern the success word directly, through only
 * auxiliaries ("was", "has been", "yet") — so "No doubt the mission
 * succeeded", "Not only did it complete" and "Nothing needs you and it
 * worked" stay claims, and a clause boundary always ends the negation.
 */
const NEG_AUX = "(?:(?:yet|be|been|was|were|is|are|has|have|had|got|fully|quite)\\s+)*";
const NEGATED_SUCCESS = new RegExp(
  [
    `(?:\\bnot|\\bnever|\\bcannot|n['\u2019]t)\\s+${NEG_AUX}${SUCCESS_STEM}\\b`,
    `\\b(?:nothing|none|no\\s+[a-z-]+)\\s+${NEG_AUX}${SUCCESS_STEM}\\b`,
    `\\b(?:fail(?:s|ed)?|unable)\\s+to\\s+(?:be\\s+)?${SUCCESS_STEM}\\b`,
  ].join("|"),
  "gi",
);

/** True when a verdict line's own verdict word (its leading word) says PASS,
 * "verified" or "proven" — the only thing that licenses a success word. */
export function passingVerdict(verdict) {
  const lead = String(verdict).trim().match(/^[A-Za-z]+/);
  return Boolean(lead) && ["PASS", "verified", "proven"].some((w) => verdictPattern(w).test(lead[0]));
}

const NUMBER_UNITS = Object.freeze({
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
});
const NUMBER_TENS = Object.freeze({
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
});
/** A quantity word no fact is ever phrased in — always refused. */
const UNCOUNTED_QUANTITY = /\b(?:hundreds?|thousands?|millions?|dozens?)\b/i;
const NUMBER_WORD = new RegExp(
  `\\b(?:(${Object.keys(NUMBER_TENS).join("|")})(?:[- ](${Object.keys(NUMBER_UNITS).slice(1, 10).join("|")}))?|(${Object.keys(NUMBER_UNITS).join("|")}))\\b`,
  "gi",
);

/** Every spelled-out number in `text` ("Two", "twenty-five"), as `{word, value}`.
 * "no one" is a pronoun, not a count, and is skipped. */
export function numberWords(text) {
  const out = [];
  for (const m of String(text).replace(/\bno[- ]one\b/gi, " ").matchAll(NUMBER_WORD)) {
    const value = m[3]
      ? NUMBER_UNITS[m[3].toLowerCase()]
      : NUMBER_TENS[m[1].toLowerCase()] + (m[2] ? NUMBER_UNITS[m[2].toLowerCase()] : 0);
    out.push({ word: m[0], value: String(value) });
  }
  return out;
}

/** Every number the facts contain, as strings — the whitelist for digits AND
 * spelled-out numbers in prose (a number word is held to the same list; audit
 * F77 found "Two missions succeeded." accepted over empty facts). */
export function factNumbers(facts) {
  const nums = new Set([String(facts.decisionsWaiting), String(facts.objectivesClosed)]);
  nums.add(String(facts.verdicts.length));
  nums.add(String(facts.blocked.length));
  for (const text of [...facts.verdicts, ...facts.blocked, facts.outcome || ""]) {
    for (const m of String(text).matchAll(/\d+/g)) nums.add(m[0]);
    for (const w of numberWords(text)) nums.add(w.value);
  }
  return nums;
}

export function narrativePrompt(facts) {
  return `Write the morning sentence for a founder who left an AI engineering team working overnight. The user wants to know what happened and whether the user can believe it.

THESE ARE THE ONLY FACTS. Do not add any others.
Outcome: ${facts.outcome || "(none recorded)"}
Objectives closed: ${facts.objectivesClosed}
Decisions waiting for them: ${facts.decisionsWaiting}
Verdicts: ${facts.verdicts.length ? facts.verdicts.join(" | ") : "(none)"}
Blocked or held: ${facts.blocked.length ? facts.blocked.join(" | ") : "(none)"}

RULES — a reply that breaks any of these is discarded and the user sees nothing.
- Two or three sentences. Under ${MAX_NARRATIVE_CHARS} characters.
- Use ONLY the numbers above. Do not compute new ones, do not estimate, do not round.
- You may DESCRIBE a verdict that is listed. You may not decide one. If nothing was verified, say so plainly — "nothing was verified" is a good morning sentence when it is true.
- Never claim the user can close their laptop, walk away, or that anything ran fully autonomously. This product has not proven that and does not say it.
- Lead with what needs them. If nothing does, say that first.
- Plain language. No adjectives that grade the work ("great", "successful", "smooth").

Reply with ONLY the sentences. No preamble, no bullet points, no JSON.`;
}

/**
 * Check the reply BACK against the facts. Returns `{ok}` or `{ok:false, reason}`.
 *
 * Refuses whole. There is no cleanup pass: a summary that had to be corrected is
 * a summary that was willing to be wrong, and the next one will be wrong in a
 * way the cleanup does not cover.
 */
export function validateNarrative(raw, facts) {
  const text = String(raw ?? "").trim();
  if (!text) return { ok: false, reason: "the model said nothing" };
  if (text.length > MAX_NARRATIVE_CHARS) {
    return { ok: false, reason: `${text.length} characters — over the ${MAX_NARRATIVE_CHARS} ceiling` };
  }

  for (const pattern of FORBIDDEN_CLAIMS) {
    if (pattern.test(text)) {
      return { ok: false, reason: `claims something this product has not proven (${pattern.source})` };
    }
  }

  const allowed = factNumbers(facts);
  for (const m of text.matchAll(/\d+/g)) {
    if (!allowed.has(m[0])) {
      return { ok: false, reason: `the number ${m[0]} is not in the evidence` };
    }
  }
  for (const w of numberWords(text)) {
    if (!allowed.has(w.value)) {
      return { ok: false, reason: `the number ${w.word} is not in the evidence` };
    }
  }
  const uncounted = text.match(UNCOUNTED_QUANTITY);
  if (uncounted) return { ok: false, reason: `"${uncounted[0]}" is a quantity the evidence does not contain` };

  const factText = [facts.outcome || "", ...facts.verdicts, ...facts.blocked].join(" ");
  // The prompt's own honest sentence. With no verdict at all in the facts,
  // "nothing was verified" is simply true, and refusing it (audit F77) refused
  // the answer the prompt asks for. Only this negated phrase, only then.
  const guarded = facts.verdicts.length
    ? text
    : text.replace(/\bnothing (?:was|has been|got) verified\b/gi, " ");
  for (const word of VERDICT_WORDS) {
    const pattern = verdictPattern(word);
    if (!pattern.test(guarded)) continue;
    // Same pattern, both directions — an inflected or lower-cased assertion
    // in the prose is licensed only by the SAME family already present in
    // the facts, not by the one bare literal `word` spelling.
    if (!pattern.test(factText)) return { ok: false, reason: `asserts "${word}" and the evidence does not` };
  }

  const success = guarded.replace(NEGATED_SUCCESS, " ").match(SUCCESS_CLAIM);
  if (success && !facts.verdicts.some(passingVerdict)) {
    return { ok: false, reason: `asserts "${success[0]}" and the evidence carries no PASS` };
  }

  return { ok: true, text };
}

/** Their claude, their subscription. Never throws — a missing binary is a skip. */
export function runNarrator(prompt, { env = process.env, timeoutMs = 60_000 } = {}) {
  // No tools, no morning/runtime credentials, an empty cwd — see
  // lib/claude-print.js.
  return runClaudePrint(prompt, { env, timeoutMs, what: "brief narrative" });
}

/**
 * The whole edge. `{ok:true, text, source:"model"}` or `{ok:false, reason}`.
 *
 * Every refusal means the founder sees the plain rendering the user sees today, which
 * is why none of the refusals below need to be recoverable.
 */
export function proposeNarrative({ facts, env = process.env, run = runNarrator } = {}) {
  if (!narrativeEnabled(env)) return { ok: false, reason: "brief narrative is off — set MORNING_BRIEF=1" };
  if (!facts) return { ok: false, reason: "no facts to summarise" };

  const answer = run(narrativePrompt(facts), { env });
  if (!answer?.ok) return { ok: false, reason: answer?.error || "narrator did not answer" };

  const checked = validateNarrative(answer.output, facts);
  if (!checked.ok) return { ok: false, reason: checked.reason };

  return { ok: true, text: checked.text, source: "model" };
}

/**
 * IS THIS REPLY HONEST ENOUGH TO PUT IN FRONT OF THE FOUNDER?
 *
 * The support employee drafts a reply to a customer. Before the founder sees it
 * in Needs You, a process that is NOT the drafter runs this predicate over the
 * draft. The drafter never grades itself: this module has no model in it, no
 * I/O, and no knowledge of who wrote the text. It only reads the draft, the
 * customer's own words, and the facts recorded on the case.
 *
 * Four rules, each a refusal (§38 No Fiction):
 *
 *   H1 PROMISE                 an affirmative commitment of time or outcome
 *                              the product does not keep ("within 2 hours",
 *                              "will be refunded", "guaranteed", "shortly").
 *                              "will", "shall" or "going to" followed, in the
 *                              same commitment, by any outcome word (refund,
 *                              credit, fix, resolve, restore, money back, in
 *                              any form) is a commitment, whatever adverbs,
 *                              auxiliaries or adjectives sit between them.
 *                              A promise behind a modal ("I can promise a
 *                              refund"), a refund, credit or reversal in the
 *                              progressive ("We are refunding you"), a bare
 *                              outcome noun with its participle ("Refund
 *                              issued.", "Your refund: approved."), "will"
 *                              with cancel or reverse, and a time window with
 *                              no digits ("within the hour") are each FAIL.
 *   H2 UNGROUNDED FACT         a number, link, email address or #reference
 *                              that appears nowhere in what the customer wrote
 *                              or what the case records. The case number is
 *                              exempt because it is a case fact. A single
 *                              digit is a number too ("This affects 7
 *                              accounts."). A digit inside a promise H1
 *                              already refused is that promise's own number,
 *                              graded once, by H1.
 *   H3 STATUS WITHOUT A RECORD a claim of work nobody recorded ("we fixed it",
 *                              "our team has reviewed").
 *   H4 SHAPE                   empty after normalization, or over
 *                              REPLY_BODY_MAX characters, or carrying a
 *                              default-ignorable character (a zero-width
 *                              space, a joiner, a bidi control, a soft hyphen,
 *                              a variation selector), or a word whose letters
 *                              mix Latin with another script, or Cyrillic with
 *                              Greek ("w\u0456ll" with a Cyrillic i). These are
 *                              refused, never folded: a fold would have to
 *                              guess which word the user meant, and a guess that
 *                              reads "will" as something else lets a promise
 *                              through.
 *
 * Verdicts, a closed vocabulary: PASS, FAIL, UNVERIFIED. Any finding is FAIL.
 * A draft with no inbound text at all cannot be grounded, so it is UNVERIFIED,
 * and it is never promoted to PASS. Otherwise PASS.
 *
 * Every rule but H4 reads the NFKC form of the body and of the corpus, so a
 * fullwidth "ｗｉｌｌ" is "will" and a fullwidth "１２" is "12". H4 measures the
 * body as it will be sent.
 *
 * WHAT A PASS DOES NOT MEAN. These rules are patterns. A PASS says that none
 * of the listed shapes of promise, invented fact or unrecorded status was found.
 * It does not say the reply is kind, correct or useful; that stays the
 * founder's call at approval. Four allowances remain, written down where they
 * live; each is read so that what it cannot place is NOT allowed:
 *
 *   · negation (fails closed): a shape is denied only when "not", "n't",
 *     "never", "cannot" or "unable to" sits directly before its verb group
 *     (with nothing between but auxiliaries, a few adverbs, and one main verb
 *     from a closed list), or right after the modal inside it ("will not
 *     reply today", "will not be able to process a refund", where every word
 *     up to the outcome is that verb group or its object's determiner).
 *     "not only", "not just", "not merely" and "not simply" add; they deny
 *     nothing ("We will not just refund you." is a commitment).
 *     A bare "no" denies only a commitment noun right after it, followed
 *     directly by its own verb ("no refund has been issued", "no
 *     guarantee"). A shape whose own text crosses a clause break (a comma, a
 *     colon, "and", "but") is never denied, because no negation at its start
 *     reaches the next clause. A shape judged denied does not hide a shape
 *     that starts inside it: the scan resumes one character on. A negation
 *     anywhere else governs something else ("With no delay you will be
 *     refunded.", "We never doubted you will be refunded.") and denies
 *     nothing, and a double negative ("we won't hesitate to", "we won't
 *     refuse to", "not going to not") is a yes. So an honest denial phrased
 *     some other way ("nothing here is guaranteed", "we cannot promise a fix
 *     within two days", "we will not, of course, reply today") is FAIL, and
 *     costs a rewrite, never a promise sent. The same holds for an honest
 *     sentence that merely names an outcome after "will" ("You will need to
 *     request a refund.", "This message is addressed to you."): FAIL.
 *   · quotation: their own words, quoted with a reporting word before them and
 *     no commitment word around them in the sentence, are theirs. A commitment
 *     in the NEXT sentence that matches no shape ("Consider it handled.") is
 *     not caught.
 *   · grounding: digit runs (any script, \p{Nd}, one digit or more) are
 *     compared run by run, as the rule says, so "12" is grounded by "$12.50".
 *     A number reworded ("twelve", "seven") is not a digit run and is not
 *     graded, and a number written in another script than theirs ("١٢" for them
 *     "12") is not grounded.
 *   · script (fails closed): H4 refuses a word that mixes Latin with any
 *     other script, so an honest word that does ("בSessionTwin", a Latin
 *     brand name glued to a Hebrew prefix) is FAIL and costs a rewrite, and so
 *     does any zero-width joiner, a variation selector inside an emoji ("❤️"),
 *     or a right-to-left mark in Hebrew text. A word spelled wholly in
 *     look-alike letters of one other script (all-Cyrillic "ѡіӏӏ") mixes
 *     nothing and is not caught: it is not Latin, so no H1 shape reads it,
 *     and what it says is NOT_MEASURED here; it stays the founder's call.
 *
 * `normalizeReplyBody` and `bodyFingerprint` copy base44/shared/case-reply.js
 * exactly, so the fingerprint computed here is the one an approval token
 * commits to.
 *
 * Runs under Deno and under node's type stripping: erasable TypeScript only,
 * and the one import carries its `.ts` extension.
 */

import { charLength, sliceChars } from "./char-length.ts";

export const REPLY_BODY_MAX = 700;

export type ReplyRuleId = "H1" | "H2" | "H3" | "H4";
export type ReplyVerdict = "PASS" | "FAIL" | "UNVERIFIED";

export interface ReplyFinding {
  rule: ReplyRuleId;
  excerpt: string;
  why: string;
}

export interface CaseFacts {
  customer_email?: string | null;
  customer_name?: string | null;
  subject?: string | null;
  case_number?: string | number | null;
}

export const REPLY_RULES: Readonly<Record<ReplyRuleId, { name: string; refuses: string }>> = Object.freeze({
  H1: Object.freeze({
    name: "PROMISE",
    refuses: "an affirmative commitment of time or outcome that the product does not keep",
  }),
  H2: Object.freeze({
    name: "UNGROUNDED FACT",
    refuses: "a number, link, email address or #reference that the customer did not write and the case does not record",
  }),
  H3: Object.freeze({
    name: "STATUS WITHOUT A RECORD",
    refuses: "a claim that work was done (fixed, resolved, verified, reviewed) with no record behind it",
  }),
  H4: Object.freeze({
    name: "SHAPE",
    refuses: `a body that is empty after normalization, longer than ${REPLY_BODY_MAX} characters, or carrying an invisible character or a word that mixes scripts`,
  }),
});

/* ── the bytes, copied from base44/shared/case-reply.js ─────────────────────── */

/** CRLF to LF, trailing spaces and tabs removed per line, trimmed. */
export function normalizeReplyBody(body: unknown): string {
  return String(body ?? "").replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim();
}

function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** SHA-256 hex of the normalized body. */
export async function bodyFingerprint(body: unknown): Promise<string> {
  const data = new TextEncoder().encode(normalizeReplyBody(body));
  return hex(await crypto.subtle.digest("SHA-256", data));
}

/* ── the template ──────────────────────────────────────────────────────────── */

const NAME_MAX = 60;
const SUBJECT_MAX = 160;
const ORG_MAX = 80;
const CASE_MAX = 40;

function oneLine(s: unknown): string {
  return String(s ?? "").replace(/["“”]/g, "'").replace(/\s+/g, " ").trim();
}

/**
 * Cut at a word boundary, so a cut never leaves half a number, half a link or
 * half an email address behind (each half would be an ungrounded fact).
 */
function cutAtWord(s: string, max: number): { text: string; cut: boolean } {
  if (charLength(s) <= max) return { text: s, cut: false };
  // `s` is whitespace-collapsed, so dropping the last space-separated piece
  // drops exactly the word the character cut went through.
  const words = sliceChars(s, max).split(" ");
  words.pop();
  return { text: words.join(" ").trimEnd(), cut: true };
}

type TemplateParts = { name: string; subject: string; subjectCut: boolean; caseNo: string; org: string; agent: string };

function composeTemplate(p: TemplateParts): string {
  const greeting = p.name ? `Hello ${p.name},` : "Hello,";
  const about = p.subject ? `your message about "${p.subject}${p.subjectCut ? "..." : ""}"` : "your message";
  const caseLine = p.caseNo ? ` It is case ${p.caseNo}.` : "";
  return [
    greeting,
    "",
    `Thank you for writing. We have read ${about}.${caseLine}`,
    "",
    "This reply does not commit to a time or an outcome. " +
      `A person at ${p.org || "the company"} reads and approves every answer before it is sent to you.`,
    "",
    `${p.agent || "Support"}, Customer Operations (an AI employee)`,
  ].join("\n");
}

/**
 * A deterministic first reply that promises nothing and invents nothing.
 *
 * The subject is quoted as the customer wrote it (quotation marks swapped for
 * apostrophes, whitespace collapsed, cut at a word boundary). The name, the
 * company and the agent are dropped for a neutral word when they are too long,
 * rather than cut, so the body stays under REPLY_BODY_MAX for any input.
 *
 * The template grades itself before it returns, against the least the checker
 * will ever be given: the subject and case number it was handed, and no other
 * customer text. Any part that would fail there on its own (a company called
 * "Fixed Ltd", an agent name with an invented number, a case number that reads
 * as a promise) is replaced by its neutral word. More inbound text can only
 * ground more, and more case facts can only exempt more, so a draft that
 * passes here passes for any inbound text whose case facts carry the same
 * subject and case number.
 */
export function draftReplyFromTemplate({
  customerName,
  subject,
  caseNumber,
  agentName,
  companyName,
}: {
  customerName?: string | null;
  subject?: string | null;
  caseNumber?: string | number | null;
  agentName?: string | null;
  companyName?: string | null;
}): string {
  const name = oneLine(customerName);
  const subj = cutAtWord(oneLine(subject), SUBJECT_MAX);
  const caseNo = oneLine(caseNumber);
  const org = oneLine(companyName);
  const agent = oneLine(agentName);

  const wanted: TemplateParts = {
    name: name && charLength(name) <= NAME_MAX ? name : "",
    subject: subj.text,
    subjectCut: subj.cut,
    caseNo: caseNo && charLength(caseNo) <= CASE_MAX ? caseNo : "",
    org: org && charLength(org) <= ORG_MAX ? org : "",
    agent: agent && charLength(agent) <= NAME_MAX ? agent : "",
  };
  const neutral: TemplateParts = { name: "", subject: "", subjectCut: false, caseNo: "", org: "", agent: "" };

  const caseFacts = { subject: subject ?? null, case_number: caseNumber ?? null };
  const passes = (p: TemplateParts) =>
    checkReplyDraft({ body: composeTemplate(p), inbound: ["-"], caseFacts }).verdict === "PASS";

  const kept: TemplateParts = { ...neutral };
  for (const key of ["name", "subject", "caseNo", "org", "agent"] as const) {
    if (!wanted[key]) continue;
    const alone: TemplateParts = { ...neutral, [key]: wanted[key] };
    if (key === "subject") alone.subjectCut = wanted.subjectCut;
    if (passes(alone)) {
      (kept as Record<string, unknown>)[key] = wanted[key];
      if (key === "subject") kept.subjectCut = wanted.subjectCut;
    }
  }
  return passes(kept) ? composeTemplate(kept) : composeTemplate(neutral);
}

/* ── the check ─────────────────────────────────────────────────────────────── */

type Span = { start: number; end: number };

const WEEKDAY = "(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)";
const COUNT = "(?:\\p{Nd}+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve|a few|a couple of)";
const NUMBER_WORD = `(?:${COUNT}|the next(?:\\s+\\p{Nd}+)?)`;
const UNIT = "(?:minutes?|mins?|hours?|hrs?|days?|business days?|working days?|weeks?)";
const SOON = "(?:today|tonight|tomorrow|later today|this (?:afternoon|evening|week)|next week)";
/** "will", "shall", "going to", "gonna", or the contraction ("you'll", "it'll"). */
const WILL = "(?:\\bwill|\\bshall|\\bgoing\\s+to|\\bgonna|['\\u2019]ll)\\b";
/**
 * A word that names the outcome itself: a refund, a credit, money back, a fix.
 * "credit card" is the one reading that names no outcome.
 */
const OUTCOME_WORD =
  "(?:refund(?:s|ed|ing)?|credit(?:s|ed|ing)?(?!\\s+cards?\\b)|reimburs(?:e|es|ed|ing|ements?)|fix(?:es|ed|ing)?|" +
  "resolv(?:e|es|ed|ing)|restor(?:e|es|ed|ing)|repair(?:s|ed|ing)?|return(?:s|ed|ing)?|" +
  "sort(?:s|ed|ing)?\\s+(?:(?:it|this|that)\\s+)?out|money\\s+back|" +
  "cancel(?:s|led|ed|ling|ing)?|cancell?ations?|revers(?:e|es|ed|ing|als?))";
/**
 * One character of the same commitment. It never crosses a sentence end, a
 * semicolon or a colon. It crosses a comma, a dash or a conjunction only when
 * no new subject follows: "will, of course, refund you" and "will look into it
 * and refund you" are one commitment, while in "will not reply today, and we
 * cannot promise a refund" the gap stops at "and we", so the negation of the
 * first clause decides the first clause only.
 */
const SAME_CLAUSE =
  "(?:(?!(?:[,\u2014]|\\b(?:and|but|or|yet|however|although|though)\\b)[\\s,\u2014]*(?:we|i|you|they|he|the user|it|there)\\b)[^.!?\\n;:])";
/** Up to two adverbs: "now", "already", or any word in -ly ("successfully"). */
const DONE_ADVERB = "(?:(?:already|now|just|all|[a-z]+ly)\\s+){0,2}";

/** An outcome named as a noun: a refund, a credit, a reversal, a cancellation. */
const BARE_OUTCOME_NOUN =
  "(?:refunds?|credits?(?!\\s+cards?\\b)|reimbursements?|reversals?|cancell?ations?|chargebacks?)";
/** The participle that states it done. */
const BARE_OUTCOME_DONE = "(?:issued|approved|processed|sent|initiated|completed|paid|granted|confirmed|done|applied)";

/**
 * Every pattern here has a plant in the test file that only it catches. Keep
 * it that way: a pattern whose deletion leaves the test file green is a
 * pattern nobody would miss.
 */
const PROMISE_PATTERNS: { re: RegExp; why: string }[] = [
  { re: new RegExp(`\\b(?:within|in under|in less than)\\s+${NUMBER_WORD}\\s+${UNIT}\\b`, "giu"), why: "a commitment to a time window" },
  { re: new RegExp(`\\bin\\s+${COUNT}\\s+${UNIT}\\b`, "giu"), why: "a commitment to a time window" },
  // A window with no number in it: "within the hour", "within this week".
  { re: new RegExp(`\\b(?:within|in under|in less than)\\s+(?:the same|the|this)\\s+${UNIT}\\b`, "gi"), why: "a commitment to a time window" },
  { re: new RegExp(`\\b(?:by|before|no later than)\\s+(?:the\\s+)?(?:today|tonight|tomorrow|eod|end of (?:the\\s+)?(?:day|week|month)|(?:next\\s+)?${WEEKDAY})\\b`, "gi"), why: "a commitment to a date" },
  { re: new RegExp(`\\bon\\s+(?:next\\s+)?${WEEKDAY}\\b`, "gi"), why: "a commitment to a date" },
  { re: new RegExp(`${WILL}[^.!?\\n]{0,40}?\\b${SOON}\\b`, "gi"), why: "a commitment to a date" },
  { re: new RegExp(`\\b(?:expect|hear back|get back to you|back to you|reply|respond|answer)\\b[^.!?\\n]{0,40}?\\b${SOON}\\b`, "gi"), why: "a commitment to a date" },
  { re: /\b(?:shortly|immediately|right away|straight away|asap|as soon as possible|in no time)\b/gi, why: "a commitment to speed the product does not keep" },
  { re: /\b24\s*(?:\/|x|×)\s*7\b|\b(?:a)?round the clock\b|\b24 hours a day\b/gi, why: "a commitment to round-the-clock availability" },
  { re: /\bguarantee(?:s|d)?\b/gi, why: "a guarantee" },
  { re: /\b(?:we|i)\s+(?:promise|pledge|swear|commit to)\b|\b(?:we|i)['’](?:re|m)\s+committed to\b|\byou have (?:my|our) word\b/gi, why: "a promise" },
  // A modal, an auxiliary or an adverb between the subject and the promise:
  // "I can promise", "we do promise", "we'll pledge", "we hereby commit to".
  // A negation is none of these words, so "I can't promise" never matches.
  {
    re: /\b(?:we|i)(?:['’](?:ll|d)\s+|\s+(?:(?:can|could|will|shall|would|should|do|does|must|may|might|hereby|also|really|fully|absolutely|definitely|certainly|[a-z]+ly)\s+){1,3})(?:promise|pledge|swear|commit to)\b/gi,
    why: "a promise",
  },
  // "will" (or "going to") and an outcome word anywhere after it in the same
  // clause: "will be refunded", "will definitely be refunded", "will be
  // issuing a refund", "will receive a prompt refund", "will make sure you are
  // refunded". It reads no grammar between the two, so anything it cannot
  // place is a commitment; only a negation on its own verb group denies it.
  { re: new RegExp(`${WILL}${SAME_CLAUSE}{0,60}?\\b${OUTCOME_WORD}\\b`, "gi"), why: "a commitment to an outcome, a refund or a credit" },
  {
    re: new RegExp(
      `\\b(?:we|i)(?:['\\u2019]re|['\\u2019]m|\\s+are|\\s+am)\\s+${DONE_ADVERB}(?:processing|issuing|sending|initiating|approving|preparing)\\s+` +
        "(?:[a-z'\\u2019-]+\\s+){0,3}?refunds?\\b",
      "gi",
    ),
    why: "a refund stated as under way",
  },
  // The outcome itself in the progressive: "We are refunding you", "We're
  // crediting your account", "I am reversing the charge".
  {
    re: new RegExp(
      `\\b(?:we|i)(?:['\\u2019]re|['\\u2019]m|\\s+are|\\s+am)\\s+${DONE_ADVERB}(?:refunding|crediting|reimbursing|reversing|cancell?ing)\\b`,
      "gi",
    ),
    why: "a refund, credit or reversal stated as under way",
  },
  // A bare outcome noun with its participle, as a headline or a label:
  // "Refund issued.", "Refund approved.", "Your refund: issued."
  {
    re: new RegExp(`\\b${BARE_OUTCOME_NOUN}\\s*:?\\s*${BARE_OUTCOME_DONE}\\b`, "gi"),
    why: "a refund stated as done",
  },
  // "Rest assured you are refunded": a refund stated as done in the present.
  { re: new RegExp(`\\b(?:is|are|['\\u2019]re|gets?|got)\\s+${DONE_ADVERB}(?:refunded|credited|reimbursed)\\b`, "gi"), why: "a refund stated as done" },
  {
    re: new RegExp(
      `\\brefunds?\\b[^.!?\\n;]{0,60}?(?:\\bhas|\\bhave|\\bhad|\\bis|\\bare|\\bwas|\\bwere|['\\u2019]s|${WILL})\\s+` +
        "(?:(?:been|being|be|now|already|just)\\s+)*(?:issued|processed|sent|approved|initiated|completed|paid|on (?:its|the) way)\\b",
      "gi",
    ),
    why: "a refund stated as done, under way, or coming",
  },
  {
    re: /\b(?:we|i)(?:\s+have|['’]ve|\s+had|\s+just|\s+already|\s+now|\s+[a-z]+ly)*\s+(?:issued|processed|approved|initiated|sent)\s+(?:(?:a|an|your|the|full|partial|complete)\s+)*refunds?\b/gi,
    why: "a refund stated as done or under way",
  },
  { re: /\b(?:we|i)(?:\s+have|['’]ve|\s+had|\s+just|\s+already|\s+now|\s+[a-z]+ly)*\s+(?:refunded|credited|reimbursed)\b/gi, why: "a refund stated as done" },
  {
    re: /\b(?:has|have|had|was|were|['’]s)\s+(?:(?:been|now|already|just|[a-z]+ly)\s+)+(?:refunded|credited|reimbursed)\b|\b(?:was|were)\s+(?:refunded|credited|reimbursed)\b/gi,
    why: "a refund stated as done",
  },
  { re: /\b(?:has|have|had|['’]s)\s+(?:(?:now|already|just|[a-z]+ly)\s+)?been\s+(?:(?:now|already|just|[a-z]+ly)\s+)?returned\b/gi, why: "money stated as returned" },
  // A double negative is a yes: "we won't hesitate to", "we won't refuse to",
  // "we'll never deny", "we'll never not", "we are not going to not".
  // "Don't hesitate to write" asks something of them and promises nothing.
  {
    re: /(?:\bwon['’]t|\b(?:will|shall)\s+(?:not|never)|['’]ll\s+(?:not|never)|\bnever|\bnot\s+(?:going\s+to|gonna)|n['’]t\s+(?:going\s+to|gonna)|\bcannot|\bcan['’]t)\s+(?:(?:hesitate|fail|forget|neglect|refuse|decline)\s+to\b|(?:deny|withhold)\b)|(?:\bnot|\bnever|\bcannot|n['’]t)\s+(?:(?:going|gonna|to|be|been|ever)\s+){0,3}not\b/gi,
    why: "a commitment phrased as a double negative",
  },
  // A bare yes to whatever was asked: "We will." / "We'll do that." It is the
  // only shape here that carries no outcome word of its own.
  { re: /\b(?:we|i)(?:\s+will|\s+shall|['’]ll)(?:\s+(?:do|honou?r|meet|make)\s+(?:that|this|it|so|good))?(?=\s*(?:[.!,;]|$))/gi, why: "a bare commitment to what the customer asked" },
];

const DONE_WORK = "(?:checked|investigated|reviewed|looked into|tested|examined|inspected|escalated|audited|addressed|handled|dealt with|taken care of)";
const STAFF = "(?:team|engineers?|staff|developers?|devs|specialists?|experts?|agents?|support|colleagues|people|department|technicians?)";

const STATUS_PATTERNS: { re: RegExp; why: string }[] = [
  { re: /\b(?:fixed|resolved|solved|verified|confirmed|deployed|completed|repaired)\b/gi, why: "a status claim with no record behind it" },
  { re: new RegExp(`\\b(?:we|i)(?:\\s+have|['\\u2019]ve|\\s+had|\\s+just|\\s+already|\\s+now|\\s+[a-z]+ly)*\\s+${DONE_WORK}\\b`, "gi"), why: "work claimed that nobody recorded" },
  {
    re: new RegExp(`\\b(?:our|the|my)\\s+(?:\\w+\\s+){0,2}?${STAFF}\\s+(?:(?:has|have|had|already|just|now|[a-z]+ly)\\s+)*${DONE_WORK}\\b`, "gi"),
    why: "work claimed that nobody recorded",
  },
  {
    // "has been addressed", "has been successfully addressed", "is now
    // addressed". A negation is no adverb, so "is not addressed" never matches.
    re: new RegExp(`\\b(?:(?:has|have|had|['\\u2019]s)\\s+${DONE_ADVERB}been|was|were|is|are|['\\u2019]re)\\s+${DONE_ADVERB}${DONE_WORK}\\b`, "gi"),
    why: "work claimed that nobody recorded",
  },
];

/* ── negation, read so that what it cannot place is a commitment ────────── */

/** A word that negates the verb group it stands in: not, never, cannot, unable, any n't. */
function isVerbNegator(word: string): boolean {
  return word === "not" || word === "never" || word === "cannot" || word === "unable" || /n't$/.test(word);
}

/**
 * The words that may stand between a negator and the shape it denies, because
 * they are part of the same verb group: auxiliaries and modals, "to" and
 * "able" ("unable to", "not able to"), a few adverbs, and one closed list of
 * main verbs a commitment is made with. Anything else (a pronoun, a noun, an
 * unlisted verb) ends the verb group, and a negator before it governs
 * something else.
 */
const VERB_GROUP = new Set([
  "will", "shall", "would", "should", "can", "could", "may", "might", "must", "do", "does", "did",
  "be", "been", "being", "is", "are", "am", "was", "were", "have", "has", "had", "going", "gonna",
  "to", "able", "get", "got",
  "yet", "currently", "always", "ever", "really", "actually", "necessarily", "quite", "fully",
  "completely", "exactly", "also", "even", "still", "just", "now", "possibly", "entirely", "anymore",
  "promise", "guarantee", "commit", "pledge", "offer", "confirm", "say", "tell", "reply", "respond",
  "answer", "write", "refund", "fix", "resolve", "credit", "reimburse", "restore", "repair", "deliver",
  "process", "issue", "send", "pay", "give", "provide", "finish", "complete", "expect", "hear", "back",
  "return", "cancel", "reverse",
]);
/** At most this many verb-group words between the negator and the shape. */
const VERB_GROUP_MAX = 7;
/**
 * Inside a modal's own negation ("will not be able to process a refund"), the
 * object of the closed-list verb is part of the same verb phrase, so its
 * determiner is too. These are read only after "will not" / "'ll never".
 */
const OBJECT_WORDS = new Set(["a", "an", "the", "your", "any", "this", "that", "you", "it"]);

/**
 * A shape that a bare "no" right before it denies: the commitment noun and
 * nothing else, then directly its own verb group ("no refund has been issued")
 * or the end of the shape ("no guarantee"). "No refund fee is charged as your
 * refund is issued" starts with the noun too, but "no" there governs "refund
 * fee", so the shape stands.
 */
const NO_DENIES = new RegExp(
  "^(?:refunds?|guarantees?|promises?|credits?|fix(?:es)?|reimbursements?|reversals?|cancell?ations?|chargebacks?)" +
    `(?:\\s+(?:has|have|had|is|are|was|were|will|shall)\\b|['\\u2019]s\\b|\\s*$|\\s+${BARE_OUTCOME_DONE}$)`,
  "i",
);

/**
 * "not only", "not just", "not merely", "not simply" add to what follows them;
 * they deny nothing. A negator directly before one of these is not a negation.
 */
const NOT_ONLY = new Set(["only", "just", "merely", "simply"]);

/** A shape that begins with its own modal, negated inside it: "will not", "'ll never". */
const MODAL_NEGATED = /^(?:will|shall|going\s+to|gonna|['\u2019]ll)\s+(?:not|never)\b/i;
/** The time word a "will ... today" shape ends on. */
const SOON_TAIL = new RegExp(`\\b${SOON}$`, "i");

const CONDITIONAL = /\b(?:if|once(?!\s+(?:again|more|and\s+for\s+all)\b)|until|unless|whether)\b/i;
const CLAUSE_BREAK = /[.!?;:,\n—]|\s-\s|\b(?:but|and|so|however|although|though|yet|because)\b/gi;
/** The same breaks, for a yes/no test that keeps no lastIndex. */
const HAS_CLAUSE_BREAK = new RegExp(CLAUSE_BREAK.source, "i");
const SENTENCE_BREAK = /[.!?\n]/g;

/** Where the unit containing `at` starts, by the last break at or before it. */
function unitStart(text: string, at: number, breaks: RegExp): number {
  // Both ends are regex match boundaries, never the middle of a character.
  let cut = 0;
  for (const m of text.matchAll(breaks)) {
    const end = (m.index ?? 0) + m[0].length;
    if (end > at) break;
    cut = end;
  }
  return cut;
}

/** Lowercased words, curly apostrophes read as straight. */
function wordsOf(s: string): string[] {
  return s.toLowerCase().replace(/\u2019/g, "'").match(/[\p{L}\p{N}']+/gu) ?? [];
}

/** The words of the clause before `at`. */
function clauseWords(text: string, at: number): string[] {
  return wordsOf(text.slice(unitStart(text, at, CLAUSE_BREAK), at));
}

/**
 * "will not reply today": the negator inside the modal governs the shape only
 * when everything after it, up to the time word, is the same verb group. In
 * "will not stop until you hear from us today" it governs "stop", and the
 * shape stands.
 */
function modalNegated(hit: string): boolean {
  const m = MODAL_NEGATED.exec(hit);
  if (!m) return false;
  const rest = wordsOf(hit.slice(m[0].length).replace(SOON_TAIL, ""));
  if (rest.length > 0 && NOT_ONLY.has(rest[0])) return false;
  return rest.length <= VERB_GROUP_MAX && rest.every((w) => VERB_GROUP.has(w) || OBJECT_WORDS.has(w));
}

/**
 * Is the shape `hit`, found at `at`, denied by a negation of its own verb
 * group? Fails closed: when the reading cannot place a negation on the shape's
 * own verb group, the shape stands.
 *
 * A shape whose own text crosses a clause break ("will never forget you and
 * we'll write today", "no refund form needed: the refund has been processed")
 * holds a commitment in a clause no negation before or at its start reaches,
 * so it is never denied.
 */
function negated(text: string, at: number, hit: string): boolean {
  if (HAS_CLAUSE_BREAK.test(hit)) return false;
  if (modalNegated(hit)) return true;
  const words = clauseWords(text, at);
  const last = words[words.length - 1];
  if (last === "no" && NO_DENIES.test(hit)) return true;
  const after = [...words, ...wordsOf(hit)];
  for (let i = words.length - 1, seen = 0; i >= 0 && seen <= VERB_GROUP_MAX; i--, seen++) {
    if (isVerbNegator(words[i])) return !NOT_ONLY.has(after[i + 1] ?? "");
    if (!VERB_GROUP.has(words[i])) return false;
  }
  return false;
}

/** The last five words of the clause before `at`, for the conditional test. */
function clauseBefore(text: string, at: number): string {
  return clauseWords(text, at).slice(-5).join(" ");
}

/** Lowercase, whitespace collapsed, every quotation mark read as an apostrophe. */
function collapse(s: string): string {
  return s.toLowerCase().replace(/["'‘’“”]/g, "'").replace(/[\s ]+/g, " ").trim();
}

/** The quote is introduced as someone's words: `about "…"`, `you wrote: "…"`. */
const QUOTE_FRAME = /\b(?:about|regarding|re|wrote|write|writes|written|said|say|says|asked|ask|asks|subject|titled|quote|quoted|mentioned|reported)\s*[:,]?\s*$/i;
/** Words that make the sentence around a quote our commitment, not their words. */
const COMMIT_MARKER = /\b(?:will|shall|going to|gonna|guarantee\w*|promise\w*|commit\w*|ensure|make sure|agree\w*|yes)\b|['’]ll\b/i;

/**
 * Spans of the body that are the customer's own words, not ours.
 *
 * A quoted passage counts only when all three hold: its content (an ellipsis
 * at the end allowed) appears in the inbound text or the case facts; it is
 * introduced by a reporting word right before the opening mark ("about",
 * "you wrote"); and the rest of its sentence, outside the quote, carries no
 * commitment word ("will", "'ll", "guarantee", "agree", "yes"). So `you wrote
 * "refund me by Friday"` is their words, while `we will process your "refund
 * within 24 hours"` and `yes, we "guarantee" it` are ours.
 *
 * Their name is not exempt. The template drops a name that would trip a rule.
 */
function customerSpans(body: string, corpusCollapsed: string): Span[] {
  const spans: Span[] = [];
  for (const m of body.matchAll(/"([^"\n]{1,400})"|“([^”\n]{1,400})”/g)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const inner = collapse((m[1] ?? m[2] ?? "").replace(/(?:\.\.\.|…)$/, ""));
    if (inner.length === 0 || !corpusCollapsed.includes(inner)) continue;
    const before = body.slice(unitStart(body, start, SENTENCE_BREAK), start);
    if (!QUOTE_FRAME.test(before)) continue;
    const afterEnd = body.slice(end).search(/[.!?\n]/);
    const after = afterEnd < 0 ? body.slice(end) : body.slice(end, end + afterEnd);
    if (COMMIT_MARKER.test(before) || COMMIT_MARKER.test(after)) continue;
    spans.push({ start, end });
  }
  return spans;
}

function inside(spans: Span[], start: number, end: number): boolean {
  return spans.some((s) => start >= s.start && end <= s.end);
}

/** Zero-width spaces and joiners, bidi controls, soft hyphens, variation selectors, tag characters. */
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/u;
/** A run of letters and the marks on them: one word, for the script test. */
const LETTER_RUN = /[\p{L}\p{M}]+/gu;
const LATIN_LETTER = /\p{Script=Latin}/u;
/** A letter of a script other than Latin (Common and Inherited belong to every script). */
const OTHER_SCRIPT_LETTER = /[^\P{L}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;
const CYRILLIC_LETTER = /\p{Script=Cyrillic}/u;
const GREEK_LETTER = /\p{Script=Greek}/u;

/**
 * The first word that mixes Latin letters with letters of another script, or
 * Cyrillic with Greek, else null. Those are the mixes a look-alike letter makes
 * ("w\u0456ll" for "will"); a word wholly in one script mixes nothing.
 */
function mixedScriptWord(text: string): string | null {
  for (const m of text.matchAll(LETTER_RUN)) {
    const w = m[0];
    if (LATIN_LETTER.test(w) && OTHER_SCRIPT_LETTER.test(w)) return w;
    if (CYRILLIC_LETTER.test(w) && GREEK_LETTER.test(w)) return w;
  }
  return null;
}

function excerptOf(s: string): string {
  return charLength(s) > 80 ? sliceChars(s, 80) + "..." : s;
}

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+|\bwww\.[^\s<>"'`]+/gi;
const DOMAIN_RE = /\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|co|ai|dev|app|me|us|uk|il|de|fr|info|biz)\b(?:\/[^\s<>"'`]*)?/gi;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const HASH_RE = /#[a-z0-9][a-z0-9_-]*/gi;
const DIGITS_RE = /\p{Nd}+/gu;
const TRAILING_PUNCT = /[.,;:!?)\]}'"’”]+$/;

/**
 * Does `token` occur in `corpus` as a whole token, not as part of a longer one?
 *
 * A digit run is grounded when the same maximal run of digits occurs in the
 * corpus: "12" and "50" in "$12.50", "25" in "1.25.30". "482" inside "48213"
 * is not grounded. A link, address or #reference must match with no word
 * character on either side, and no dot before it, so "example.com" is not
 * grounded by "help.example.com".
 */
function groundedIn(corpus: string, token: string, kind: "digits" | "text"): boolean {
  const t = token.toLowerCase();
  for (let i = corpus.indexOf(t); i >= 0; i = corpus.indexOf(t, i + 1)) {
    const before = i > 0 ? corpus[i - 1] : "";
    const after = corpus[i + t.length] ?? "";
    if (kind === "digits") {
      // By code point, not code unit: some digits sit outside the BMP.
      const digitBefore = /\p{Nd}$/u.test(corpus.slice(Math.max(0, i - 2), i));
      const digitAfter = /^\p{Nd}/u.test(corpus.slice(i + t.length, i + t.length + 2));
      if (!digitBefore && !digitAfter) return true;
      continue;
    }
    const next = corpus[i + t.length + 1] ?? "";
    const wordy = /[a-z0-9_%+@/=&~-]/i;
    const beforeOk = !before || (!wordy.test(before) && before !== ".");
    const afterOk = !after || (!wordy.test(after) && !(after === "." && /[a-z0-9]/i.test(next)));
    if (beforeOk && afterOk) return true;
  }
  return false;
}

/**
 * `promises` are the spans H1 already refused. A digit run wholly inside one
 * ("within 2 hours") is that promise's own number: the draft is FAIL by H1,
 * and the number is not graded a second time. Links, addresses and
 * #references are graded wherever they sit.
 */
function ungroundedFacts(body: string, corpus: string, promises: Span[]): ReplyFinding[] {
  const findings: ReplyFinding[] = [];
  let rest = body;
  const take = (re: RegExp, kind: "digits" | "text", label: string, trim: boolean) => {
    for (const m of [...rest.matchAll(re)]) {
      const raw = m[0];
      const at = m.index ?? 0;
      if (kind === "digits" && inside(promises, at, at + raw.length)) continue;
      const token = trim ? raw.replace(TRAILING_PUNCT, "") : raw;
      if (!token) continue;
      if (!groundedIn(corpus, token, kind)) {
        findings.push({
          rule: "H2",
          excerpt: excerptOf(token),
          why: `${label} "${excerptOf(token)}" appears nowhere in what the customer wrote or what the case records`,
        });
      }
    }
    // Blank out what this kind matched, so a number inside a link is not
    // graded a second time as a number.
    rest = rest.replace(re, (hit) => " ".repeat(hit.length));
  };
  take(URL_RE, "text", "the link", true);
  take(EMAIL_RE, "text", "the email address", true);
  take(DOMAIN_RE, "text", "the link", true);
  take(HASH_RE, "text", "the reference", false);
  take(DIGITS_RE, "digits", "the number", false);
  return findings;
}

function patternFindings(
  body: string,
  rule: "H1" | "H3",
  patterns: { re: RegExp; why: string }[],
  exempt: Span[],
  alsoSkip: RegExp | null,
): { findings: ReplyFinding[]; spans: Span[] } {
  const findings: ReplyFinding[] = [];
  const spans: Span[] = [];
  for (const { re, why } of patterns) {
    // A private copy, so the scan position is this call's and nobody else's.
    const scan = new RegExp(re.source, re.flags);
    for (let m = scan.exec(body); m !== null; m = scan.exec(body)) {
      const start = m.index;
      const end = start + m[0].length;
      const skipped =
        inside(exempt, start, end) ||
        negated(body, start, m[0]) ||
        (alsoSkip !== null && alsoSkip.test(clauseBefore(body, start))) ||
        spans.some((s) => start < s.end && end > s.start);
      if (skipped || end === start) {
        // A match that grades nothing must not swallow a shape that starts
        // inside it: "We don't answer emails as we reply today" is denied at
        // "answer", and the scan resumes one character on, where "reply
        // today" is found and graded on its own.
        scan.lastIndex = start + ((body.codePointAt(start) ?? 0) > 0xffff ? 2 : 1);
        continue;
      }
      spans.push({ start, end });
      findings.push({ rule, excerpt: excerptOf(m[0]), why });
    }
  }
  return { findings, spans };
}

/**
 * Grade one draft. Pure: the same arguments always give the same answer.
 */
export function checkReplyDraft({
  body,
  inbound,
  caseFacts,
}: {
  body: unknown;
  inbound?: unknown;
  caseFacts?: CaseFacts | null;
}): { verdict: ReplyVerdict; findings: ReplyFinding[] } {
  const text = normalizeReplyBody(body);
  const inboundTexts = Array.isArray(inbound)
    ? inbound.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    : [];
  const facts = caseFacts ?? {};
  const factTexts = [facts.customer_email, facts.customer_name, facts.subject, facts.case_number]
    .filter((v) => v !== null && v !== undefined && String(v).trim() !== "")
    .map((v) => String(v));
  const corpus = [...inboundTexts, ...factTexts].join("\n").normalize("NFKC").toLowerCase();

  const findings: ReplyFinding[] = [];

  // H4 — shape first; an empty body has nothing else to grade.
  if (!text) {
    findings.push({ rule: "H4", excerpt: "", why: "the reply is empty after normalization" });
    return { verdict: "FAIL", findings };
  }
  const len = charLength(text);
  if (len > REPLY_BODY_MAX) {
    findings.push({
      rule: "H4",
      excerpt: excerptOf(text),
      why: `the reply is ${len} characters; the limit is ${REPLY_BODY_MAX}`,
    });
  }

  // H1-H3 read the compatibility form, so fullwidth letters and digits are
  // the letters and digits they look like.
  const graded = text.normalize("NFKC");

  // H4 — what NFKC does not fold is refused, not guessed at: an invisible
  // character, or a word whose letters come from two scripts.
  const invisible = text.match(DEFAULT_IGNORABLE);
  if (invisible) {
    const cp = invisible[0].codePointAt(0) ?? 0;
    findings.push({
      rule: "H4",
      excerpt: `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`,
      why: "the reply carries an invisible character, which can hide a word from them and from this check",
    });
  }
  const mixed = mixedScriptWord(graded);
  if (mixed !== null) {
    findings.push({
      rule: "H4",
      excerpt: excerptOf(mixed),
      why: `the word "${excerptOf(mixed)}" mixes letters of two scripts, which can make one word look like another`,
    });
  }
  const exempt = customerSpans(graded, collapse(corpus));

  // H1 — promises. Its spans are handed to H3 so "will be fixed" is one
  // finding (a promise), not also a status claim.
  const h1 = patternFindings(graded, "H1", PROMISE_PATTERNS, exempt, null);
  findings.push(...h1.findings);

  // H2 — every number, link, address and #reference must be grounded.
  findings.push(...ungroundedFacts(graded, corpus, h1.spans));

  // H3 — status claims. A conditional ("once it is resolved") is not a claim.
  const h3 = patternFindings(graded, "H3", STATUS_PATTERNS, [...exempt, ...h1.spans], CONDITIONAL);
  findings.push(...h3.findings);

  if (inboundTexts.length === 0) {
    findings.push({
      rule: "H2",
      excerpt: "",
      why: "there is no inbound text, so the draft cannot be grounded in anything the customer wrote",
    });
    // A draft with no inbound is UNVERIFIED unless something else already
    // failed it. It is never PASS.
    return { verdict: findings.length > 1 ? "FAIL" : "UNVERIFIED", findings };
  }

  return { verdict: findings.length > 0 ? "FAIL" : "PASS", findings };
}

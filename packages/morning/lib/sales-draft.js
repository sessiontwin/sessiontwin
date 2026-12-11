/**
 * THE SALES EMPLOYEE DRAFTS — ON THEIR MAC, THROUGH THEIR CLAUDE — AND SENDS NOTHING.
 *
 * The founder sets an objective ("Get 5 paying customers"), writes their offer
 * and imports their leads. The plane hands this worker one batch of DRAFTING
 * WORK; this module turns it into one short email per lead, and the tick
 * (lib/sales-draft-tick.js) submits the batch back. The plane runs its own
 * honesty check over every draft and raises ONE card in Needs You. Them yes on
 * that card approves a DRAFT. Nothing sends it: there is no send path for these
 * emails anywhere in this repository — not here, and not on the plane (a
 * repository grep on 2026-11-13 found no Gmail or mail-provider send call, and
 * the plane's `gateSendMail` only refuses — no transport is wired behind it;
 * legal audit L-24). An earlier version of this
 * comment said the plane mailed it out through their Gmail; that was
 * never true. Whatever the user does with an approved draft, the user does themselves.
 *
 * Before anyone builds a send path, it needs counsel's design first (sender
 * identification and postal address, a suppression list, the consent and
 * advertising-label rules of each recipient's jurisdiction). Not this module's
 * to decide, and not done.
 *
 * WHAT THIS MODULE NEVER DOES
 *
 *   · It never sends anything. There is no transport in it, no Gmail call,
 *     no network at all: `runSalesDrafter` is `claude -p` with no tools
 *     (lib/claude-print.js), and the only other input is the work object.
 *   · It never sees an email address. `salesWorkForDrafting` keeps a fixed
 *     set of fields per lead (lead_id, name, company, why) and replaces
 *     anything shaped like an address inside every text it keeps, so a plane
 *     that sent `email` — or a why note that quotes one — still puts no
 *     address in the prompt, in the scripted drafter, or in a draft.
 *   · It never decides. A draft that comes back is checked here against a
 *     deterministic floor (asked-for lead, length, unsubscribe line verbatim,
 *     the payment link exactly, their name and company, no address) and then
 *     again on the plane. A model that misbehaves produces FEWER drafts,
 *     never an unchecked one.
 *
 * THE WIRE CONTRACT (workspace function, the same door plan-tick.js uses)
 *
 *   → { workspace_id, action: "sales_draft_work" }
 *   ← { ok: true, work: null, reason, why }   nothing to draft; `why` is the
 *                                             plane's sentence, shown as is
 *   ← { ok: true, work: {
 *         objective_id, step: "first" | "follow_up", work_id?,
 *         offer:  { title, description, price_cents, currency, payment_url },
 *         sender: { name, company },
 *         unsubscribe_line,
 *         leads:  [{ lead_id, name, company, why }] } }
 *
 *   → { workspace_id, action: "sales_draft_submit", objective_id, step,
 *       drafter: "claude" | "script", work_id?, drafts: [{ lead_id, subject, body }] }
 *   ← { ok: true, approval_id, batch_id, accepted, refused }   a card waits in
 *                                             Needs You with the ACCEPTED drafts
 *   ← { error: "<the plane's own sentence>" }    a refusal, reported as is
 *
 * The bounds are the plane's: a subject is one line of at most 120
 * characters (SALES_SUBJECT_MAX in supabase/functions/_shared/sales-draft-check.ts)
 * and a body at most 700 (the reply check's H4 shape rule). Characters are
 * code points, as the plane's `charLength` counts them. "One line" is the
 * plane's too: no Unicode line terminator at all (SUBJECT_LINE_BREAK).
 */
import { runClaudePrint } from "./claude-print.js";

export const SUBJECT_MAX = 120;
export const BODY_MAX = 700;
/**
 * A subject carrying any of these is more than one line, and the plane
 * refuses it (S5 in sales-draft-check.ts, SALES_SUBJECT_LINE_BREAK, and the
 * database's sales_drafts_subject_check): LF, VT, FF, CR, NEL (U+0085),
 * LINE SEPARATOR (U+2028) and PARAGRAPH SEPARATOR (U+2029) — every Unicode
 * line terminator, not only CR and LF.
 */
export const SUBJECT_LINE_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/;
/** At most this many leads in one prompt — the plane's default daily send cap is 20. */
export const MAX_LEADS_PER_BATCH = 20;
export const DRAFT_TIMEOUT_MS = 90_000;
export const SALES_STEPS = Object.freeze(["first", "follow_up"]);

/** The plane's DEFAULT_UNSUBSCRIBE_LINE, used only when the work carries none. */
export const DEFAULT_UNSUBSCRIBE_LINE = "If you'd rather not hear from me, reply \"unsubscribe\" and I won't write again.";

/**
 * Anything that reads as an email address. Deliberately loose: the cost of a
 * false match is one word replaced in a prompt, the cost of a miss is an
 * address in front of a model.
 */
const EMAIL_RE = /[^\s<>()[\]"'`,;:@]+@[^\s<>()[\]"'`,;:@]+\.[^\s<>()[\]"'`,;:@]+/gu;
const EMAIL_TEST = /[^\s<>()[\]"'`,;:@]+@[^\s<>()[\]"'`,;:@]+\.[^\s<>()[\]"'`,;:@]+/u;
export const ADDRESS_WITHHELD = "(address withheld)";

function str(v) {
  return v === null || v === undefined ? "" : String(v);
}

function scrub(v) {
  return str(v).replace(EMAIL_RE, ADDRESS_WITHHELD).trim();
}

function chars(s) {
  return [...str(s)].length;
}

export function hasEmailAddress(text) {
  return EMAIL_TEST.test(str(text));
}

/**
 * The work, reduced to what a drafter may see. Unknown keys are dropped
 * (an `email` on a lead never survives this), every kept text is scrubbed of
 * addresses, a lead with no id is dropped, duplicate ids keep the first, and
 * the batch is capped at MAX_LEADS_PER_BATCH.
 */
export function salesWorkForDrafting(work = {}) {
  const w = work && typeof work === "object" ? work : {};
  const offer = w.offer && typeof w.offer === "object" ? w.offer : {};
  const sender = w.sender && typeof w.sender === "object" ? w.sender : {};
  const cents = Number(offer.price_cents);
  const seen = new Set();
  const leads = [];
  for (const raw of Array.isArray(w.leads) ? w.leads : []) {
    if (!raw || typeof raw !== "object") continue;
    const id = str(raw.lead_id ?? raw.id).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    leads.push({ lead_id: id, name: scrub(raw.name), company: scrub(raw.company), why: scrub(raw.why) });
    if (leads.length >= MAX_LEADS_PER_BATCH) break;
  }
  return {
    objective_id: str(w.objective_id).trim(),
    step: w.step === "follow_up" ? "follow_up" : "first",
    ...(w.work_id !== undefined && w.work_id !== null ? { work_id: str(w.work_id) } : {}),
    offer: {
      title: scrub(offer.title),
      description: scrub(offer.description),
      price_cents: Number.isSafeInteger(cents) && cents >= 0 ? cents : null,
      currency: currencyCode(scrub(offer.currency)),
      payment_url: scrub(offer.payment_url),
    },
    sender: { name: scrub(sender.name), company: scrub(sender.company) },
    unsubscribe_line: scrub(w.unsubscribe_line ?? w.unsubscribeLine) || DEFAULT_UNSUBSCRIBE_LINE,
    leads,
  };
}

/** Currency code to its symbols — the plane's SYMBOLS_OF (sales-draft-honesty.ts). */
const SYMBOLS_OF = Object.freeze({
  ILS: ["₪"], USD: ["$"], CAD: ["$"], AUD: ["$"], NZD: ["$"], SGD: ["$"], HKD: ["$"],
  EUR: ["€"], GBP: ["£"], JPY: ["¥"],
});

/** The plane's currencyCode: "NIS" is ILS, a symbol stands for its code. */
export function currencyCode(raw) {
  const c = str(raw).trim().toUpperCase();
  if (c === "NIS") return "ILS";
  const bySymbol = Object.entries(SYMBOLS_OF).find(([, syms]) => syms.includes(c));
  return bySymbol ? bySymbol[0] : c;
}

/**
 * The price in the one form the plane's scripted drafter writes it
 * ("₪1,200", "$49.50", "1,200 CHF"); "" when the offer has no positive price.
 */
export function displayPrice(priceCents, currency) {
  if (!Number.isSafeInteger(priceCents) || priceCents <= 0) return "";
  const code = currencyCode(currency);
  const major = String(Math.floor(priceCents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const minor = priceCents % 100;
  const n = minor === 0 ? major : `${major}.${String(minor).padStart(2, "0")}`;
  const sym = SYMBOLS_OF[code]?.[0];
  if (sym) return `${sym}${n}`;
  return code ? `${n} ${code}` : n;
}

function priceText(offer) {
  return displayPrice(offer.price_cents, offer.currency);
}

/**
 * The prompt. It asks for a JSON array and nothing else, states every rule the
 * floor and the plane will enforce, and makes an empty array a legal answer.
 * Built only from `salesWorkForDrafting` output, so it carries no address.
 */
export function draftingPrompt({ offer = {}, sender = {}, step = "first", unsubscribeLine = "", leads = [] } = {}) {
  const w = salesWorkForDrafting({ offer, sender, step, unsubscribe_line: unsubscribeLine, leads });
  const o = w.offer;
  const price = priceText(o);
  const followUp = w.step === "follow_up";
  const leadLines = w.leads.map((l) => JSON.stringify({ lead_id: l.lead_id, name: l.name, company: l.company, why: l.why }));
  return `You are the Sales employee of a small company. Write ${followUp ? "a short FOLLOW-UP email" : "a short FIRST email"} to each lead below, for the founder to read and approve. Nothing you write is sent unless the user approves it.

THE OFFER (the only thing you may sell, exactly as the user wrote it)
Title: ${o.title || "(none)"}
Description: ${o.description || "(none)"}
Price: ${price || "(not stated - do not state a price)"}
Payment link: ${o.payment_url || "(none - do not write any link)"}

THE SENDER
Name: ${w.sender.name || "(not stated)"}
Company: ${w.sender.company || "(not stated)"}

THE UNSUBSCRIBE LINE (copy it exactly, character for character)
${w.unsubscribe_line}

THE LEADS (one JSON object per line; "why" is the founder's private note on why this person)
${leadLines.join("\n") || "(none)"}

RULES
- One email per lead_id above, and only for those lead_ids.
- Short and personal: a few sentences. Use the lead's "why" to say, in your own words, why you are writing to THIS person, and tie it to the offer. Do not paste their note word for word.
- ${o.payment_url ? `Include the payment link exactly as given: ${o.payment_url}` : "Write no link at all."} No other link.
- Make no promise the offer does not state: no guarantee, no refund, no discount, no free trial, no results.
- Invent nothing: no facts, numbers, percentages, customers or results that are not written above. ${price ? `The only price you may write is ${price}.` : "Write no price."}
- ${followUp ? "This is a follow-up to an email the user already sent about the offer; say so plainly and briefly." : "This is the first contact: never claim an earlier conversation, call or meeting."}
- End the body with the sender's name and company on their own lines, then the unsubscribe line exactly as given, as the last line.
- Subject: one line, at most ${SUBJECT_MAX} characters${followUp ? "" : ", no \"Re:\" or \"Fwd:\""}. Body: at most ${BODY_MAX} characters.
- Never write an email address.
- If you cannot write an honest email for a lead, leave that lead out. An empty array is a correct answer.

Reply with ONLY a JSON array, no prose, no code fence:
[{"lead_id":"...","subject":"...","body":"..."}]`;
}

function extractArray(raw) {
  if (Array.isArray(raw)) return raw;
  const text = str(raw).trim();
  if (!text) return [];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced ? fenced[1].trim() : text;
  const start = body.indexOf("[");
  const end = body.lastIndexOf("]");
  if (start === -1 || end === -1 || end < start) return [];
  try {
    const parsed = JSON.parse(body.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * The drafter's answer, kept only where it answers what was asked.
 *
 * Keeps a row only when its lead_id is one of `leads`, its subject is one
 * non-empty line of at most SUBJECT_MAX characters, and its body is non-empty
 * and at most BODY_MAX characters. A second row for the same lead is dropped:
 * the first one stands. Never truncates — a cut body loses the unsubscribe
 * line it must end with — and never throws.
 *
 * @returns {{lead_id: string, subject: string, body: string}[]}
 */
export function parseDrafts(raw, leads = []) {
  const asked = new Set((Array.isArray(leads) ? leads : []).map((l) => str(l?.lead_id ?? l?.id ?? l).trim()).filter(Boolean));
  const out = [];
  const seen = new Set();
  for (const row of extractArray(raw)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const id = str(row.lead_id).trim();
    if (!asked.has(id) || seen.has(id)) continue;
    const subject = str(row.subject).trim();
    const body = str(row.body).replace(/\r\n?/g, "\n").trim();
    if (!subject || SUBJECT_LINE_BREAK.test(subject) || chars(subject) > SUBJECT_MAX) continue;
    if (!body || chars(body) > BODY_MAX) continue;
    seen.add(id);
    out.push({ lead_id: id, subject, body });
  }
  return out;
}

/**
 * The floor every draft meets before it leaves this machine. The plane checks
 * again and more (sales-draft-honesty.ts); this is only what can be decided
 * here without the plane's facts, so a draft that would surely be refused
 * there is not spent on their card.
 *
 * @returns {string|null} why the draft is refused, or null
 */
export function draftFloor(draft, work) {
  const body = str(draft?.body);
  const subject = str(draft?.subject);
  if (hasEmailAddress(body) || hasEmailAddress(subject)) return "it writes an email address";
  if (!body.includes(work.unsubscribe_line)) return "the unsubscribe line is not in it verbatim";
  if (work.offer.payment_url && !body.includes(work.offer.payment_url)) return "the payment link is not in it exactly as given";
  if (work.sender.name && !body.includes(work.sender.name)) return "their name is not in it";
  if (work.sender.company && !body.includes(work.sender.company)) return "their company is not in it";
  return null;
}

/**
 * Their own claude, print mode, no tools, no service token, an empty cwd
 * (lib/claude-print.js). Never throws.
 */
export function runSalesDrafter(prompt, { env = process.env, timeoutMs = DRAFT_TIMEOUT_MS } = {}) {
  return runClaudePrint(prompt, { env, timeoutMs, what: "sales drafting" });
}

/**
 * The whole edge: reduce the work, ask the drafter, keep what answers, apply
 * the floor. `run(prompt, {env, work})` is injectable — the scripted drafter
 * (demo/sales-drafter.js) reads `work` and ignores the prompt.
 *
 * @returns {Promise<{ok: true, drafts: object[], dropped: {lead_id: string, reason: string}[], asked: number}
 *                  | {ok: false, reason: string}>}
 */
export async function proposeSalesDrafts({ work, run = runSalesDrafter, env = process.env } = {}) {
  const w = salesWorkForDrafting(work);
  if (!w.objective_id) return { ok: false, reason: "the work names no objective" };
  if (!w.leads.length) return { ok: false, reason: "no leads to draft for" };
  const prompt = draftingPrompt({
    offer: w.offer, sender: w.sender, step: w.step, unsubscribeLine: w.unsubscribe_line, leads: w.leads,
  });
  let answer;
  try {
    answer = await run(prompt, { env, work: w });
  } catch (err) {
    return { ok: false, reason: `the drafter failed: ${err?.message || String(err)}` };
  }
  if (!answer?.ok) return { ok: false, reason: str(answer?.error) || "the drafter did not answer" };

  const parsed = parseDrafts(answer.output, w.leads);
  const drafts = [];
  const dropped = [];
  for (const d of parsed) {
    const why = draftFloor(d, w);
    if (why) dropped.push({ lead_id: d.lead_id, reason: why });
    else drafts.push(d);
  }
  const answered = new Set(parsed.map((d) => d.lead_id));
  for (const l of w.leads) {
    if (!answered.has(l.lead_id)) dropped.push({ lead_id: l.lead_id, reason: "no usable draft came back" });
  }
  if (!drafts.length) {
    const first = dropped[0];
    return { ok: false, reason: `no draft met the floor${first ? ` (lead ${first.lead_id}: ${first.reason})` : ""}` };
  }
  return { ok: true, drafts, dropped, asked: w.leads.length };
}

/**
 * IS THIS SALES DRAFT FIT TO PUT IN FRONT OF THEM?
 *
 * The Sales employee drafts one short first email to one lead, on their Mac,
 * with their own Claude or morning's scripted drafter (morning
 * lib/sales-draft.js). Before it reaches the card in Needs You, a process
 * that is NOT the drafter grades it: this module has no model, no I/O, no
 * clock and no network. It reads the subject, the body, the offer the user wrote,
 * the lead the user imported, and their own name and company.
 *
 * It does not start from nothing. The support reply check
 * (`./case-reply-honesty.ts`, `checkReplyDraft`) runs unchanged, by import,
 * over the body and over the subject, with the offer's title and description
 * and the lead's name, company and why as what "the customer wrote", and the
 * price, the payment link, their name and company and the unsubscribe line as
 * the case's facts. So H1 (promises: "guaranteed", "within 30 days"), H2 (a
 * number, link or address nobody gave), H3 (work claimed with no record) and
 * H4 (shape: empty, over 700 characters, an invisible character, a word that
 * mixes scripts) apply here exactly as they apply to a support reply.
 *
 * Then six sales rules, each a refusal (§38 No Fiction):
 *
 *   S1 UNSUBSCRIBE  the exact unsubscribe line the work carried is in the body.
 *   S2 SENDER       their name and their company each appear in the body as a
 *                   whole word ("Dan" is not found inside "Dana").
 *   S3 ONE LINK     every link ("https://…", "http://…", "www.…") is exactly
 *                   the offer's payment link. H2 would let through a link them
 *                   note about the lead happens to contain; this does not.
 *   S4 ONE PRICE    every amount written beside a currency mark ("₪900",
 *                   "$49.50", "1,200 ILS", "NIS 900") is the offer's price in
 *                   the offer's currency, and no percentage is written at all.
 *                   A code is read in any case and glued to its number or not
 *                   ("USD1,200", "1,200usd"); so a lower-case "try" (TRY)
 *                   before their price is read as a lira — a false match costs
 *                   a rewrite. H2 would let through a wrong price their note
 *                   happens to contain the digits of; this does not.
 *   S5 SUBJECT      one line, 1..120 characters, and — this is a first email —
 *                   no "Re:", "Fwd:" or "Fw:" in front: a reply to nothing.
 *                   One line means no Unicode line terminator at all (LF, CR,
 *                   VT, FF, NEL, U+2028, U+2029: SALES_SUBJECT_LINE_BREAK), as
 *                   morning's parseDrafts and sales_drafts_subject_check read it.
 *   S6 NO ADDRESS   no email address anywhere, even one their note quotes. The
 *                   worker never shows the drafter an address
 *                   (salesWorkForDrafting), so a draft that writes one made it up.
 *
 * Verdicts, the reply check's closed vocabulary: PASS, FAIL, UNVERIFIED. Any
 * finding is FAIL; a draft the reply check could not ground is UNVERIFIED and
 * is never promoted to PASS. Only PASS is put in front of them.
 *
 * WHAT A PASS DOES NOT MEAN. These rules are patterns over English text. A
 * PASS says none of the listed shapes was found; it does not say the email is
 * kind, persuasive or true about the lead — the user reads the whole email on the
 * card, and that is their call. NOT_MEASURED here, named so nobody reads them
 * as checked: a claim of earlier contact on a first email ("as we discussed")
 * beyond what H1/H3 catch; a discount or free offer in words ("half off")
 * beyond H1's "guarantee"; an amount written in words ("nine hundred
 * shekels"), or beside a currency name this file does not list; a bare
 * domain with no scheme or "www." ("evil.example") — no rule here reads one,
 * and the user sees it on the card. The fuller rule set on rev/sales-w2-w2-sales-edge
 * (`sales-draft-honesty.ts`, verifier FAIL, not on main) covers more of these
 * and is not imported here.
 *
 * Runs under Deno and under node's type stripping: erasable TypeScript only,
 * and every import carries its `.ts` extension.
 */

import { checkReplyDraft, normalizeReplyBody, REPLY_BODY_MAX, type ReplyFinding } from "./case-reply-honesty.ts";
import { charLength, sliceChars } from "./char-length.ts";

/** morning lib/sales-draft.js SUBJECT_MAX — the worker refuses past it too. */
export const SALES_SUBJECT_MAX = 120;
/**
 * A subject is one line: none of these may appear in it. Every Unicode line
 * terminator — LF, VT, FF, CR, NEL (U+0085), LINE SEPARATOR (U+2028) and
 * PARAGRAPH SEPARATOR (U+2029) — not only CR and LF: each one breaks the
 * subject on their card and in a mail client, and a header line broken by one
 * is a header nobody wrote. The same set as morning lib/sales-draft.js
 * parseDrafts and the database's `sales_drafts_subject_check`.
 */
export const SALES_SUBJECT_LINE_BREAK = /[\n\v\f\r\u0085\u2028\u2029]/;
/** morning lib/sales-draft.js BODY_MAX, and the reply check's H4 limit. */
export const SALES_BODY_MAX = REPLY_BODY_MAX;

/** morning lib/sales-draft.js DEFAULT_UNSUBSCRIBE_LINE, byte for byte. */
export const DEFAULT_UNSUBSCRIBE_LINE = "If you'd rather not hear from me, reply \"unsubscribe\" and I won't write again.";

export type SalesRuleId = ReplyFinding["rule"] | "S1" | "S2" | "S3" | "S4" | "S5" | "S6";
export type SalesVerdict = "PASS" | "FAIL" | "UNVERIFIED";

export interface SalesFinding {
  rule: SalesRuleId;
  excerpt: string;
  why: string;
}

export interface SalesDraftFacts {
  offer: {
    title?: string | null;
    description?: string | null;
    price_cents?: number | null;
    currency?: string | null;
    payment_url?: string | null;
  };
  sender: { name?: string | null; company?: string | null };
  lead: { name?: string | null; company?: string | null; why?: string | null };
  unsubscribeLine: string;
}

/** Currency code to the symbols that stand for it — morning's SYMBOLS_OF. */
const SYMBOLS_OF: Readonly<Record<string, readonly string[]>> = Object.freeze({
  ILS: ["₪"], USD: ["$"], CAD: ["$"], AUD: ["$"], NZD: ["$"], SGD: ["$"], HKD: ["$"],
  EUR: ["€"], GBP: ["£"], JPY: ["¥"],
});

function text(v: unknown): string {
  return v === null || v === undefined ? "" : String(v);
}

function excerptOf(s: string): string {
  return sliceChars(s.replace(/\s+/g, " ").trim(), 80);
}

/** Codes read as a currency beside a number, besides the offer's own. Three
 * letters that are not one ("CEO 5", "api 2") are not an amount. */
const OTHER_CODES = Object.freeze(["CHF", "SEK", "NOK", "DKK", "PLN", "CZK", "INR", "CNY", "BRL", "MXN", "ZAR", "TRY"]);

/** "NIS" is ILS and a symbol stands for its code, as morning's currencyCode
 * reads them; `also` is a code to accept besides the known ones (the offer's). */
function currencyCodes(mark: string, also = ""): string[] {
  const m = mark.trim().toUpperCase();
  if (m === "NIS") return ["ILS"];
  if (m in SYMBOLS_OF || OTHER_CODES.includes(m) || (also !== "" && m === also)) return [m];
  return Object.entries(SYMBOLS_OF).filter(([, syms]) => syms.includes(mark.trim())).map(([code]) => code);
}

/**
 * The price in the one form morning's drafter writes it ("₪1,200",
 * "$49.50", "1,200 CHF") — morning lib/sales-draft.js `displayPrice`. Used as
 * a fact the reply check grounds the price's digits in; S4 reads amounts
 * itself and does not depend on this form.
 */
export function displayPrice(priceCents: unknown, currency: unknown): string {
  const cents = Number(priceCents);
  if (!Number.isSafeInteger(cents) || cents <= 0) return "";
  const raw = text(currency).trim().toUpperCase();
  const code = currencyCodes(raw, raw)[0] ?? raw;
  const major = String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const minor = cents % 100;
  const n = minor === 0 ? major : `${major}.${String(minor).padStart(2, "0")}`;
  const sym = SYMBOLS_OF[code]?.[0];
  if (sym) return `${sym}${n}`;
  return code ? `${n} ${code}` : n;
}

/* ── the rules ─────────────────────────────────────────────────────────── */

const LINK_RE = /\bhttps?:\/\/[^\s<>"'`]+|\bwww\.[^\s<>"'`]+/gi;
const TRAILING_PUNCT = /[.,;:!?)\]}'"’”]+$/u;
/* Deliberately loose (morning's own shape): a false match costs a rewrite,
 * a miss costs an address on their card. */
const ADDRESS_RE = /[^\s<>()[\]"'`,;:@]+@[^\s<>()[\]"'`,;:@]+\.[^\s<>()[\]"'`,;:@]+/u;
const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?`;
const SYMBOL = String.raw`[₪$€£¥]`;
/* Three letters standing alone on their letter side: a code before its number
 * is not the end of a longer word ("Mon-day 5"), one after it is not the start
 * of one ("5 days"). The number side may touch ("USD1,200", "1,200USD"). Any
 * case; `currencyCodes` keeps only the codes it knows. */
const CODE_BEFORE = String.raw`(?<![\p{L}\p{N}])[A-Za-z]{3}`;
const CODE_AFTER = String.raw`[A-Za-z]{3}(?![\p{L}\p{N}])`;
const AMOUNT_BEFORE = new RegExp(String.raw`(${SYMBOL}|${CODE_BEFORE})\s?(${NUMBER})`, "gu");
const AMOUNT_AFTER = new RegExp(String.raw`(?<![\d.,])(${NUMBER})\s?(${SYMBOL}|${CODE_AFTER})`, "gu");
const PERCENT_RE = /\d[\d.,]*\s?%|\bper ?cent\b/giu;
const REPLY_PREFIX = /^\s*(?:re|fwd?|fw)\s*(?:\[\d+\])?\s*:/i;

function cents(raw: string): number {
  const n = Number(raw.replace(/,/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

/** Each currency amount in `s` that is not the offer's price, as a finding. */
function wrongPrices(s: string, priceCents: number | null, currency: string): SalesFinding[] {
  const out: SalesFinding[] = [];
  const seen = new Set<string>();
  const judge = (whole: string, mark: string, amount: string) => {
    const codes = currencyCodes(mark, currency);
    if (!codes.length) return; // three capitals that are no currency we know ("CEO 5") are not an amount
    if (seen.has(whole)) return;
    seen.add(whole);
    const ok = priceCents !== null && cents(amount) === priceCents && codes.includes(currency);
    if (!ok) {
      out.push({
        rule: "S4",
        excerpt: excerptOf(whole),
        why: priceCents === null
          ? "the offer states no price, so the email may state none"
          : `the only price this email may state is ${displayPrice(priceCents, currency)}`,
      });
    }
  };
  for (const m of s.matchAll(AMOUNT_BEFORE)) judge(m[0], m[1], m[2]);
  for (const m of s.matchAll(AMOUNT_AFTER)) judge(m[0], m[2], m[1]);
  for (const m of s.matchAll(PERCENT_RE)) {
    out.push({ rule: "S4", excerpt: excerptOf(m[0]), why: "a percentage is a claim the offer does not make" });
  }
  return out;
}

function hasWholeWord(haystack: string, needle: string): boolean {
  const n = needle.normalize("NFKC").trim();
  if (!n) return true;
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u").test(haystack);
}

/**
 * Grade one first-email draft. Pure: the same arguments always give the same
 * answer. `subject` and `body` are read as the worker sent them; the body is
 * graded in the reply check's normal form (CRLF to LF, trailing spaces gone,
 * trimmed), which is the form that is stored and shown.
 */
export function checkSalesDraft({
  subject,
  body,
  facts,
}: {
  subject: unknown;
  body: unknown;
  facts: SalesDraftFacts;
}): { verdict: SalesVerdict; findings: SalesFinding[] } {
  const subj = text(subject).trim();
  const b = normalizeReplyBody(body);
  const offer = facts.offer || {};
  const priceCents = Number.isSafeInteger(Number(offer.price_cents)) && Number(offer.price_cents) > 0
    ? Number(offer.price_cents)
    : null;
  const rawCurrency = text(offer.currency).trim().toUpperCase();
  const currency = currencyCodes(rawCurrency, rawCurrency)[0] ?? "";
  const paymentUrl = text(offer.payment_url).trim();
  const unsubscribe = text(facts.unsubscribeLine);

  const inbound = [offer.title, offer.description, facts.lead?.name, facts.lead?.company, facts.lead?.why]
    .map(text).filter((t) => t.trim() !== "");
  const caseFacts = {
    customer_name: text(facts.lead?.name) || null,
    subject: [
      facts.lead?.company, facts.sender?.name, facts.sender?.company, paymentUrl, unsubscribe,
      displayPrice(priceCents, currency),
      priceCents === null ? "" : `${currency} ${String(priceCents / 100)}`,
    ].map(text).filter((t) => t.trim() !== "").join("\n"),
  };

  const findings: SalesFinding[] = [];
  const bodyCheck = checkReplyDraft({ body: b, inbound, caseFacts });
  findings.push(...bodyCheck.findings);
  if (subj) {
    const subjectCheck = checkReplyDraft({ body: subj, inbound, caseFacts });
    for (const f of subjectCheck.findings) findings.push({ ...f, excerpt: `subject: ${f.excerpt}` });
  }

  // S5 — the subject.
  if (!subj) findings.push({ rule: "S5", excerpt: "", why: "the subject is empty" });
  else if (SALES_SUBJECT_LINE_BREAK.test(subj)) findings.push({ rule: "S5", excerpt: excerptOf(subj), why: "the subject is more than one line" });
  else if (charLength(subj) > SALES_SUBJECT_MAX) {
    findings.push({ rule: "S5", excerpt: excerptOf(subj), why: `the subject is ${charLength(subj)} characters; the limit is ${SALES_SUBJECT_MAX}` });
  } else if (REPLY_PREFIX.test(subj)) {
    findings.push({ rule: "S5", excerpt: excerptOf(subj), why: "a first email that reads as a reply or a forward claims a conversation that never happened" });
  }

  // S1 — the unsubscribe line, verbatim.
  if (!unsubscribe || !b.includes(unsubscribe)) {
    findings.push({ rule: "S1", excerpt: excerptOf(unsubscribe), why: "the unsubscribe line is not in the body exactly as given" });
  }

  // S2 — their name and company, as whole words.
  const graded = b.normalize("NFKC");
  for (const [what, value] of [["their name", facts.sender?.name], ["their company", facts.sender?.company]] as const) {
    if (!text(value).trim() || !hasWholeWord(graded, text(value))) {
      findings.push({ rule: "S2", excerpt: excerptOf(text(value)), why: `${what} is not in the body` });
    }
  }

  // S3, S4, S6 — over the subject and the body together.
  const all = `${subj}\n${b}`;
  for (const m of all.matchAll(LINK_RE)) {
    const link = m[0].replace(TRAILING_PUNCT, "");
    if (!paymentUrl || link !== paymentUrl) {
      findings.push({
        rule: "S3",
        excerpt: excerptOf(link),
        why: paymentUrl ? "the only link this email may carry is the offer's payment link, exactly" : "the offer has no payment link, so the email may carry no link",
      });
    }
  }
  findings.push(...wrongPrices(all.normalize("NFKC"), priceCents, currency));
  const address = all.normalize("NFKC").match(ADDRESS_RE);
  if (address) findings.push({ rule: "S6", excerpt: excerptOf(address[0]), why: "the email writes an email address" });

  if (findings.length) return { verdict: "FAIL", findings };
  return { verdict: bodyCheck.verdict === "PASS" ? "PASS" : "UNVERIFIED", findings };
}

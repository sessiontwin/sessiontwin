/**
 * THE SCRIPTED SALES DRAFTER — NO MODEL, NO KEY, THE SAME WORDS EVERY TIME.
 *
 * What `morning sales-draft --once --demo` and `morning watch --demo` draft
 * with, so the whole loop (work → drafts → one card in Needs You) can be
 * driven with no Claude subscription and no ANTHROPIC_API_KEY or
 * CLAUDE_CODE_OAUTH_TOKEN. It is a `run(prompt, {work})` for
 * `proposeSalesDrafts`: it ignores the prompt, reads the reduced work
 * (lib/sales-draft.js `salesWorkForDrafting` — no email address ever reaches
 * it), and answers the same JSON a model would, so its drafts meet the same
 * parse and the same floor.
 *
 * THE TEMPLATE MIRRORS THE PLANE'S `salesDraftFromTemplate`
 * (sessiontwin supabase/functions/_shared/sales-draft-honesty.ts): the lead's
 * first name, the lead's company, the offer title and description, the price
 * in the plane's one display form, the payment link, their name and company and
 * the unsubscribe line, in the same order and the same sentences. Like the
 * plane's, it uses the lead's why only to choose this person, and never pastes
 * it into the email: the why is THEIR note about the person, and a script cannot
 * turn a note about someone into a sentence to them.
 *
 * What it does NOT mirror, and what stands in for it: the plane grades each
 * optional part (greeting, the lead's company, the offer's title, the offer's
 * description) with `checkSalesDraft`, keeps each one that passes alone, and
 * falls back to the NEUTRAL draft — none of those four parts, the price and
 * the payment link kept — when the kept set fails. That check lives on the
 * plane and this file cannot run it. So the full form goes first, the plane's
 * check grades it on submit, and when the plane refuses every draft on its
 * check (a 422 that stored nothing) the tick submits once more with
 * `{ neutral: true }`: the same neutral draft the plane falls back to
 * (lib/sales-draft-tick.js). The residual, named: where the plane would keep
 * SOME of the four parts, this drafter keeps all of them or none.
 */
import { salesWorkForDrafting, displayPrice, DEFAULT_UNSUBSCRIBE_LINE, SUBJECT_MAX } from "../lib/sales-draft.js";

const NAME_MAX = 60;
const COMPANY_MAX = 80;
const TITLE_MAX = 80;
const DESCRIPTION_MAX = 280;
const TRAILING_PUNCT = /[.,;:!?)\]}'"’”。]+$/u;

function str(v) {
  return v === null || v === undefined ? "" : String(v);
}
function oneLine(s) {
  return str(s).replace(/["“”]/g, "'").replace(/\s+/g, " ").trim();
}
function chars(s) {
  return [...s].length;
}
function firstName(name) {
  return name.split(" ")[0] ?? "";
}
function endSentence(s) {
  return /[.!?]$/.test(s) ? s : `${s}.`;
}

function composeSubject(step, p) {
  const base = p.title && p.leadCompany
    ? `${p.title}, for ${p.leadCompany}`
    : p.title || (p.leadCompany ? `A short note for ${p.leadCompany}` : "A short note");
  const fitted = chars(base) <= SUBJECT_MAX - 4 ? base : "A short note";
  return step === "follow_up" ? `Re: ${fitted}` : fitted;
}

function composeBody(step, p, senderName, senderCompany, unsub) {
  const lines = [p.greetName ? `Hi ${p.greetName},` : "Hi,", ""];
  if (step === "follow_up") {
    lines.push(p.title ? `I'm writing once more about ${p.title}, in case my earlier note got buried.` : "I'm writing once more, in case my earlier note got buried.");
  } else {
    const at = p.leadCompany ? ` at ${p.leadCompany}` : "";
    lines.push(`I'm writing to you${at} because I think this may be relevant to your work.`);
  }
  lines.push("");
  if (p.title && p.description) lines.push(`${p.title}: ${p.description}`);
  else if (p.title) lines.push(p.title);
  else if (p.description) lines.push(p.description);
  if (p.price) lines.push(`The price is ${p.price}.`);
  if (p.url) lines.push(`If it is useful, you can pay here: ${p.url}`);
  lines.push("", "If it is not a fit, no reply is needed.", "", senderName, senderCompany, "", unsub);
  return lines.join("\n");
}

/**
 * One draft for one lead, from already-reduced parts. `neutral` drops the four
 * optional parts exactly as the plane's neutral fallback does.
 */
export function scriptedSalesDraft({ lead = {}, offer = {}, sender = {}, step = "first", unsubscribeLine = "", neutral = false } = {}) {
  const st = step === "follow_up" ? "follow_up" : "first";
  const unsub = str(unsubscribeLine).replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim() || DEFAULT_UNSUBSCRIBE_LINE;
  const name = oneLine(lead.name);
  const company = oneLine(lead.company);
  const title = oneLine(offer.title);
  const description = oneLine(offer.description);
  const url = str(offer.payment_url).trim();
  const urlOk = /^https?:\/\/[^\s<>"'`]+$/i.test(url) && !TRAILING_PUNCT.test(url);
  const parts = {
    greetName: name && chars(name) <= NAME_MAX ? firstName(name) : "",
    leadCompany: company && chars(company) <= COMPANY_MAX ? company : "",
    title: title && chars(title) <= TITLE_MAX ? title : "",
    description: description && chars(description) <= DESCRIPTION_MAX ? endSentence(description) : "",
    price: displayPrice(offer.price_cents, offer.currency),
    url: urlOk ? url : "",
  };
  if (neutral) Object.assign(parts, { greetName: "", leadCompany: "", title: "", description: "" });
  return {
    subject: composeSubject(st, parts),
    body: composeBody(st, parts, oneLine(sender.name), oneLine(sender.company), unsub),
  };
}

/** Every lead in the work, drafted. */
export function scriptedSalesDrafts(work, { neutral = false } = {}) {
  const w = salesWorkForDrafting(work);
  return w.leads.map((lead) => ({
    lead_id: lead.lead_id,
    ...scriptedSalesDraft({ lead, offer: w.offer, sender: w.sender, step: w.step, unsubscribeLine: w.unsubscribe_line, neutral }),
  }));
}

/** A `run` for proposeSalesDrafts: the prompt is ignored, the work is drafted. */
export function runScriptedSalesDrafter(_prompt, { work, neutral = false } = {}) {
  return { ok: true, output: JSON.stringify(scriptedSalesDrafts(work, { neutral })) };
}

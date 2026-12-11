/**
 * MORNING'S SALES PAYLOADS, COPIED — the fixtures the plane's sales_draft_*
 * tests are pinned to.
 *
 * Source: morning `7b4544d`. `UNSUB`, `PAY`, the offer, the sender and Dana
 * are `WORK` in morning test/sales-drafts-are-proposed-never-sent.test.js.
 * `DANA_FULL`, `DANA_PROMISE` and `NEUTRAL` are what morning's scripted
 * drafter (demo/sales-drafter.js `scriptedSalesDrafts`) writes for that work
 * with one lead: the full form, the full form for the PROMISE work
 * (description "Guaranteed 3x results in 30 days"), and `{ neutral: true }`.
 * They were captured by running that code, not typed.
 *
 * mornings-own-sales-tick-against-the-planes-doors.test.mjs compares every one of them to
 * morning's code when a checkout of morning sits beside this repository (or
 * MORNING_REPO names one), and says NOT_MEASURED when none does.
 */

export const UNSUB = "If you'd rather not hear from me, reply \"unsubscribe\" and I won't write again.";
export const PAY = "https://buy.stripe.com/test_00abc";
export const OFFER = Object.freeze({
  title: "Onboarding audit",
  description: "A one-week review of how you onboard customers",
  price_cents: 120000,
  currency: "ILS",
  payment_url: PAY,
});
export const SENDER = Object.freeze({ name: "Sam Example", company: "Northwind" });
export const DANA = Object.freeze({ name: "Dana Cohen", company: "Acme", why: "runs onboarding at Acme and asked about audits", email: "dana@acme.example" });
/** scriptedSalesDrafts(WORK)[0] for Dana, morning 7b4544d. */
export const DANA_FULL = Object.freeze({
  subject: "Onboarding audit, for Acme",
  body: "Hi Dana,\n\nI'm writing to you at Acme because I think this may be relevant to your work.\n\nOnboarding audit: A one-week review of how you onboard customers.\nThe price is ₪1,200.\nIf it is useful, you can pay here: https://buy.stripe.com/test_00abc\n\nIf it is not a fit, no reply is needed.\n\nSam Example\nNorthwind\n\nIf you'd rather not hear from me, reply \"unsubscribe\" and I won't write again.",
});
/** The same, for morning's PROMISE work (description "Guaranteed 3x results in 30 days"). */
export const PROMISE_DESCRIPTION = "Guaranteed 3x results in 30 days";
export const DANA_PROMISE = Object.freeze({
  subject: "Onboarding audit, for Acme",
  body: "Hi Dana,\n\nI'm writing to you at Acme because I think this may be relevant to your work.\n\nOnboarding audit: Guaranteed 3x results in 30 days.\nThe price is ₪1,200.\nIf it is useful, you can pay here: https://buy.stripe.com/test_00abc\n\nIf it is not a fit, no reply is needed.\n\nSam Example\nNorthwind\n\nIf you'd rather not hear from me, reply \"unsubscribe\" and I won't write again.",
});
/** scriptedSalesDrafts(PROMISE, { neutral: true })[0] — no greeting, company, title or description. */
export const NEUTRAL = Object.freeze({
  subject: "A short note",
  body: "Hi,\n\nI'm writing to you because I think this may be relevant to your work.\n\nThe price is ₪1,200.\nIf it is useful, you can pay here: https://buy.stripe.com/test_00abc\n\nIf it is not a fit, no reply is needed.\n\nSam Example\nNorthwind\n\nIf you'd rather not hear from me, reply \"unsubscribe\" and I won't write again.",
});

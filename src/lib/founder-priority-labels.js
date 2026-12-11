/**
 * Founder priority display labels — the human sentence for each
 * `Workspace.founder_priorities` token.
 *
 * First-class SPA copy (2026-08-30, base44 cutover step 3 — a per-symbol
 * pass over the five modules `src/components/` still reached into
 * `base44/shared/` for). `os-brief.js` is the 2,800-line brief-building
 * engine; this file extracts ONLY `FOUNDER_PRIORITY_LABELS`, a flat
 * id → English-label dictionary with no branch of its own. It is not a
 * verbatim module copy the way `departments.js` or `twin.js` are —
 * `FOUNDER_PRIORITY_OPTIONS` (the value list the brief's `PRIORITY_HINTS`
 * classifier reads) and every other export of `os-brief.js` are deliberately
 * left behind on `base44/shared/os-brief.js`; porting those would be the
 * engine-for-a-label mistake this pass exists to avoid.
 *
 * Why this one symbol is safe to fork: the only current reader
 * (`DailyBriefView.jsx`, `foundersPriorityLabel(key)`) already falls back to
 * `String(key).replace(/_/g, " ")` when a key is missing here, so a copy that
 * fell behind (a tenth priority added to `FOUNDER_PRIORITY_OPTIONS` without a
 * matching label here) degrades to a readable raw key, never to a wrong or
 * invented label. No test pins this dictionary's value against
 * `base44/shared/os-brief.js`, so there is nothing here for a drift test to
 * grow a third leg against — unlike `MANAGEMENT_STALE_AFTER_MS` in the same
 * file, which stays on `base44/shared/` (see the cutover-step-3 report).
 */

export const FOUNDER_PRIORITY_LABELS = {
  revenue: "Revenue",
  growth: "Growth",
  product: "Product",
  engineering: "Engineering",
  customer_retention: "Customer retention",
  fundraising: "Fundraising",
  hiring: "Hiring",
  cash_runway: "Cash runway",
  security: "Security",
  speed: "Speed",
};

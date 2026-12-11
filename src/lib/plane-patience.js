/**
 * HOW LONG THE OFFICE WAITS BEFORE IT SAYS THE PLANE IS NOT ANSWERING (E3).
 *
 * Every call to the plane already has a hard deadline (EDGE_TIMEOUT_MS, 60 s,
 * src/lib/supabase-os-client.js), and `/os` makes three of them in a row
 * before it can draw anything: who the user is, their companies, the company. Against
 * a plane that accepts connections and never answers, that was up to three
 * minutes of "Loading. Opening the company…" with nothing the user could act on —
 * measured 2026-10-29 (e2e/company-os, step plane-hung: still loading at 30 s).
 *
 * This is not a deadline. Nothing is cancelled at this mark: a plane that is
 * merely slow still lands its answer and the office draws it. It is the moment
 * the office stops implying progress and says, in words, that the plane has
 * not answered for this long, and offers Retry. 12 s is the Login door's own
 * boot timer (src/pages/Login.jsx, failTimer) — the same patience for the same
 * question, "is the plane there?" — chosen by this lane, not measured.
 */
export const OS_PLANE_PATIENCE_MS = 12_000;

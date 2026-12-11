/**
 * DOES THEIR ANSWER TO AN "ADVANCE BLOCKED" CARD DO ANYTHING?
 *
 * `advance` raises a Needs You card for an objective no later tick can clear
 * (`judgmentsFromBlocked`, pattern `advance blocked: <objective_id>`). Its
 * options end in "stop this outcome". Nothing read that answer: the objective
 * stayed open, and because the dedupe asked only for an UNANSWERED card, the
 * next tick raised the same question again — every five minutes, for every
 * answer the user gave.
 *
 * Runs the REAL workspace (advance) and answer handlers on the fake plane,
 * for two objectives nobody is hired on: one the user stops, one the user answers
 * "hire someone" and then does not (yet).
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure.
 *
 *   deno run -A test/harness/supabase-plane/advance-blocked-answer-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, seedRepository, seedObjective, dump } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
globalThis.fetch = (...a) => { throw new Error(`advance-blocked-answer-probe: unexpected fetch ${a[0]}`); };

const realServe = Deno.serve;
const H = new Map();
for (const fn of ["workspace", "answer"]) {
  let captured = null;
  Deno.serve = (h) => { captured = h; return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${fn}/index.ts`, ROOT).href + "?v=advance-blocked-answer-probe");
  if (!captured) throw new Error(`${fn} never called Deno.serve`);
  H.set(fn, captured);
}
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

resetSupabaseFake();
const owner = "stop@example.com";
const ws = seedWorkspace({ owner_email: owner, member_emails: [owner], plan: "founder" });
seedRepository(ws.id, "acme/billing");
const stopped = seedObjective(ws.id, { statement: "Ship the invoice page", status: "open" });
const later = seedObjective(ws.id, { statement: "Ship the receipts page", status: "open" });

const call = async (fn, body) => {
  const r = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${owner}` },
    body: JSON.stringify(body),
  }));
  return { status: r.status, body: await r.json().catch(() => null) };
};
const cards = (objectiveId) => dump("approvals")
  .filter((a) => a.objective_id === objectiveId && String(a.pattern || "").startsWith("advance blocked:"));
const objective = (id) => dump("objectives").find((o) => o.id === id);

await call("workspace", { action: "advance" });
const firstStop = cards(stopped.id);
const firstLater = cards(later.id);
const stopAnswer = firstStop.length === 1
  ? await call("answer", { approval_id: firstStop[0].id, answer: "stop this outcome" })
  : null;
const laterAnswer = firstLater.length === 1
  ? await call("answer", { approval_id: firstLater[0].id, answer: "hire someone" })
  : null;
await call("workspace", { action: "advance" });

console.log(JSON.stringify({
  firstTick: {
    stopCards: firstStop.length,
    stopOptions: firstStop[0]?.options ?? null,
    laterCards: firstLater.length,
  },
  stopAnswer: { status: stopAnswer?.status ?? null, objective_stopped: stopAnswer?.body?.objective_stopped ?? null },
  laterAnswer: { status: laterAnswer?.status ?? null, objective_stopped: laterAnswer?.body?.objective_stopped ?? null },
  stoppedStatusAfter: objective(stopped.id)?.status ?? null,
  stoppedSummaryAfter: objective(stopped.id)?.outcome_summary ?? null,
  stopCardsAfterSecondTick: cards(stopped.id).map((c) => ({ answered: c.answered, answer: c.answer })),
  laterStatusAfter: objective(later.id)?.status ?? null,
  laterCardsAfterSecondTick: cards(later.id).map((c) => ({ answered: c.answered, answer: c.answer })),
}));

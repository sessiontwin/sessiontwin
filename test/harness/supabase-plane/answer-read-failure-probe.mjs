/**
 * THE TWO READS `answer` MAKES AFTER THE ANSWER IS WRITTEN, FAILING — driven
 * through the REAL `answer/index.ts` with `Deno.serve` intercepted.
 *
 * WHY THIS EXISTS (audit F12, 2026-09-29). Two sites in `answer` still handed
 * the client the database's own sentence after the handler was "converted":
 *   · the Twin history read → a 200 carrying `twin_read_error`;
 *   · the re-read after a lost CAS → a 409 carrying `answer_read_error`.
 * `other-handlers-server-error-probe.mjs` fails a whole table, so it never
 * reached either — both run only after an earlier read of the same table
 * succeeded. Here the Nth `from("approvals")` call fails alone.
 *
 *   deno run -A test/harness/supabase-plane/answer-read-failure-probe.mjs
 */
import { createClient, resetSupabaseFake, seedApproval, seedWorkspace } from "./supabase-fake.js";

const ROOT = new URL("../../../supabase/", import.meta.url);
const MARKER = "tbl_secret_marker_answer_reads";

globalThis.fetch = (...args) => { throw new Error(`answer-read-failure-probe: unexpected real fetch — ${args[0]}`); };

const captured = [];
const realServe = Deno.serve;
Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
await import(new URL("functions/answer/index.ts", ROOT).href + "?v=answer-read-failure-probe");
Deno.serve = realServe;
if (!captured.length) throw new Error("answer never called Deno.serve");
const answer = captured[0];

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const logged = [];
const realError = console.error;
const realLog = console.log;
console.error = (...args) => { logged.push(args.map(String).join(" ")); };

/* `from("approvals")` calls in order: 1 the load, 2 the CAS update, 3 the
 * history read (or, when the CAS lost, the re-read). `failAt` fails that one
 * call alone; `raceAt` answers the row behind the handler's back first. */
const client = createClient();
const realFrom = client.from;
let plan = null; // { failAt, raceAt, approvalId }
let n = 0;
const pgError = () => ({
  code: "42501",
  message: `permission denied for relation public.approvals_${MARKER}`,
  details: null,
  hint: null,
});
client.from = (name) => {
  const b = realFrom(name);
  if (!plan || name !== "approvals") return b;
  n += 1;
  if (n === plan.raceAt) {
    /* Someone else answers first — written just before this call runs. */
    const race = () => realFrom("approvals").update({ answered: true, answer: "deny" }).eq("id", plan.approvalId);
    const single = b.maybeSingle;
    b.maybeSingle = async () => { await race(); return single.call(b); };
  }
  if (n === plan.failAt) {
    b.then = (ok, ko) => Promise.resolve({ data: null, error: pgError() }).then(ok, ko);
    b.maybeSingle = async () => ({ data: null, error: pgError() });
  }
  return b;
};

const OWNER = "founder@example.com";

async function run(p) {
  resetSupabaseFake();
  plan = null;
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  const a = seedApproval(ws.id, { kind: "judgment", question: "Ship the release notes?" });
  n = 0;
  plan = p ? { ...p, approvalId: a.id } : null;
  const before = logged.length;
  const res = await answer(new Request("http://fn/answer", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${OWNER}` },
    body: JSON.stringify({ approval_id: a.id, answer: "approve" }),
  }));
  plan = null;
  return { status: res.status, text: await res.text(), log: logged.slice(before) };
}

const results = {
  marker: MARKER,
  control: await run(null),
  twin_history_read: await run({ failAt: 3 }),
  lost_cas_control: await run({ raceAt: 2 }),
  lost_cas_reread: await run({ raceAt: 2, failAt: 3 }),
};

console.error = realError;
realLog(JSON.stringify(results));

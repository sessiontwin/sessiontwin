/**
 * A VERDICT RE-READ THAT FAILS AFTER A UNIQUE CONFLICT NAMES NO RELATION
 * (audit F115).
 *
 * Real `report` (claim / steps / close) and `verify` handlers on the in-repo
 * supabase-fake. One mission is claimed, carries an independent PASS, closes
 * and is verified once (the Verdict row exists). Then `verify` is called again
 * with the `verdicts` INSERT answering the unique conflict
 * (`verdicts_mission_attempt_uidx`, 23505) — the second of two racing calls:
 *
 *   conflict_reread_ok      the re-read of the existing Verdict answers
 *   conflict_reread_failed  the re-read fails with a planted MARKER in the
 *                           database's sentence
 *
 * Prints one JSON line: `{ fetchCalls, marker, first, conflict_reread_ok,
 * conflict_reread_failed }`, each with status, body text and the stderr lines
 * logged during that call. A throw is a harness failure (exit 1).
 */
import {
  createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedMission, seedObjective, seedAgent,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);
const MARKER = "tbl_secret_marker_f115";
let fetchCalls = 0;
globalThis.fetch = (...a) => { fetchCalls += 1; throw new Error(`unexpected fetch ${a[0]}`); };

const H = new Map();
const realServe = Deno.serve;
for (const name of ["report", "verify"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=f115");
  Deno.serve = realServe;
  H.set(name, captured[0]);
}
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const logged = [];
const realError = console.error;
const realLog = console.log;
console.error = (...args) => { logged.push(args.map(String).join(" ")); };

/* The verdicts wrapper, in conflict mode, replays the race: the prior-attempt
 * read (the one with `.order`) sees no Verdict yet, so this call computes the
 * SAME attempt the first call stored; its INSERT then answers the unique
 * conflict; and the re-read after the conflict answers `rereadError` when one
 * is set, else the stored row. */
const client = createClient();
const realFrom = client.from;
let conflict = false;
let conflicted = false;
let rereadError = null;
client.from = (name) => {
  const b = realFrom(name);
  if (name !== "verdicts" || !conflict) return b;
  let inserting = false;
  let ordered = false;
  const realInsert = b.insert;
  b.insert = (row) => { inserting = true; realInsert(row); return b; };
  const realOrder = b.order;
  b.order = (...a) => { ordered = true; realOrder(...a); return b; };
  const answer = () => {
    if (inserting) {
      conflicted = true;
      return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "verdicts_mission_attempt_uidx"' } };
    }
    if (ordered && !conflicted) return { data: [], error: null };
    if (conflicted && rereadError) return { data: null, error: rereadError };
    return null;
  };
  const realMaybe = b.maybeSingle;
  b.maybeSingle = async () => answer() ?? await realMaybe();
  const realThen = b.then;
  b.then = (ok, ko) => { const a = answer(); return a ? Promise.resolve(a).then(ok, ko) : realThen(ok, ko); };
  return b;
};

const call = async (fn, body, bearer) => {
  const before = logged.length;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body ?? {}),
  }));
  return { status: res.status, text: await res.text(), log: logged.slice(before) };
};

const OWNER = "founder@example.com";
const CLI = "stwin_f115_probe_token_0001";
const HEAD = { keyed: true, head_hmac: "c".repeat(32), hash: "d".repeat(64), seq: 7, chain_length: 7, chain_ok: true };
const verifyStep = {
  kind: "verify",
  title: "Local verification PASS",
  payload: {
    stwin_type: "VerificationVerdict", verifier: "independent-verifier", verdict: "PASS", passed: true,
    results: [{ id: "predicate:tests", status: "PASS", judged: "deterministic" }],
  },
};

resetSupabaseFake();
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(CLI) });
seedRepository(ws.id, "acme/billing");
const obj = seedObjective(ws.id, { statement: "Fix billing rounding", status: "executing" });
const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
const m = seedMission(ws.id, { status: "running", claim_count: 0, objective_id: obj.id, agent_id: agent.id });

const c = await call("report", { action: "claim", mission_id: m.id, machine_id: "mac-1", repo: "acme/billing", tools: ["cli://claude-code"] }, CLI);
const token = JSON.parse(c.text).claim_token;
await call("report", { action: "steps", mission_id: m.id, claim_token: token, steps: [{ kind: "plan", title: "run started" }, verifyStep] }, CLI);
await call("report", { action: "close", mission_id: m.id, claim_token: token, status: "completed", summary: "closed", local_head: HEAD }, CLI);

const results = { marker: MARKER };
results.first = await call("verify", { mission_id: m.id, local_head: HEAD }, CLI);

conflict = true;
conflicted = false;
results.conflict_reread_ok = await call("verify", { mission_id: m.id, local_head: HEAD }, CLI);
conflicted = false;
rereadError = { code: "42501", message: `permission denied for relation "public.verdicts" ${MARKER}` };
results.conflict_reread_failed = await call("verify", { mission_id: m.id, local_head: HEAD }, CLI);
conflict = false;
rereadError = null;

results.fetchCalls = fetchCalls;
console.error = realError;
realLog(JSON.stringify(results));

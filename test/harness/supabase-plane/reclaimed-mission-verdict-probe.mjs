/**
 * A RE-CLAIMED MISSION IS GRADED ON ITS OWN CLAIM'S EVIDENCE (F147).
 *
 * Real `report` (claim / steps / close), `verify` and `workspace` (advance)
 * handlers on the in-repo supabase-fake — Node cannot import them, see
 * `supabase/test/lib/employee-binding-probe.mjs`.
 *
 * The sequence every scenario shares:
 *   claim #1 -> steps (claim 1's run, pushed before close by morning's 12 s
 *   sync) -> claim 1's close never lands, its lease expires -> claim #2 on the
 *   same mission (claim_count 2) -> steps (claim 2's run) -> close with a
 *   signed head -> verify -> advance.
 *
 * Scenarios:
 *   stale_pass   claim 1 PASS, claim 2 died with no verdict, closed "failed".
 *                Before the fix: a bound PASS verdict, a PASS outcome row and
 *                an objective closed "achieved" on a mission that failed.
 *   stale_fail   claim 1 FAIL, claim 2 died with no verdict. A FAIL measured on
 *                a run that is not this one is not this run's verdict either.
 *   own_pass     claim 1 FAIL, claim 2 verified PASS and closed completed —
 *                the legitimate re-claim, which must still be graded PASS.
 *   single_pass  one claim, PASS — the ordinary path, unchanged.
 *
 * Prints one JSON line: `{ fetchCalls, scenarios: { <name>: {...} } }`.
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedMission, seedObjective, seedAgent, dump,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);
let fetchCalls = 0;
globalThis.fetch = (...a) => { fetchCalls += 1; throw new Error(`unexpected fetch ${a[0]}`); };

const H = new Map();
const realServe = Deno.serve;
for (const name of ["report", "verify", "workspace"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=f147");
  Deno.serve = realServe;
  H.set(name, captured[0]);
}
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const call = async (fn, body, bearer) => {
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
    body: JSON.stringify(body ?? {}),
  }));
  return { status: res.status, body: await res.json() };
};

const OWNER = "founder@example.com";
const CLI = "stwin_f147_probe_token_0001";
const HEAD = { keyed: true, head_hmac: "c".repeat(32), hash: "d".repeat(64), seq: 7, chain_length: 7, chain_ok: true };

const verifyStep = (word) => ({
  kind: "verify",
  title: `Local verification ${word}`,
  payload: {
    stwin_type: "VerificationVerdict",
    verifier: "independent-verifier",
    verdict: word,
    passed: word === "PASS",
    results: [{ id: "predicate:tests", status: word, judged: "deterministic" }],
  },
});
const diedStep = { kind: "refuse", title: "Participant died · exit 1", payload: { stwin_type: "ParticipantDied" } };

async function scenario({ claims }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(CLI) });
  seedRepository(ws.id, "acme/billing");
  const obj = seedObjective(ws.id, { statement: "Fix billing rounding", status: "executing" });
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
  const m = seedMission(ws.id, { status: "running", claim_count: 0, objective_id: obj.id, agent_id: agent.id });
  const out = { claims: [] };

  for (let i = 0; i < claims.length; i += 1) {
    const plan = claims[i];
    if (i > 0) {
      /* The previous claim's close never landed; its lease is now expired. */
      const row = dump("missions").find((x) => x.id === m.id);
      seedMission(ws.id, { ...row, leased_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() });
    }
    const c = await call("report", {
      action: "claim", mission_id: m.id, machine_id: `mac-${i + 1}`, repo: "acme/billing", tools: ["cli://claude-code"],
    }, CLI);
    const token = c.body.claim_token;
    const s = await call("report", {
      action: "steps", mission_id: m.id, claim_token: token,
      steps: [{ kind: "plan", title: `claim ${i + 1} run started` }, ...plan.steps],
    }, CLI);
    const rec = {
      claim_status: c.status,
      claim_ok: c.body.ok === true,
      claim_count: dump("missions").find((x) => x.id === m.id).claim_count,
      steps_status: s.status,
    };
    if (plan.close) {
      const closed = await call("report", {
        action: "close", mission_id: m.id, claim_token: token, status: plan.close,
        summary: `claim ${i + 1} closed ${plan.close}`, local_head: HEAD,
      }, CLI);
      rec.close_status = closed.status;
      rec.mission_status = closed.body.status;
    }
    out.claims.push(rec);
  }

  const v = await call("verify", { mission_id: m.id, local_head: HEAD }, CLI);
  out.verify = {
    status: v.status, passed: v.body.passed ?? null, verdict: v.body.verdict ?? null,
    reason: v.body.reason ?? null, error: v.body.error ?? null,
  };
  out.mission_status_after = dump("missions").find((x) => x.id === m.id).status;
  out.verdict_rows = dump("verdicts").filter((r) => r.mission_id === m.id)
    .map((r) => ({ verdict: r.verdict, passed: r.passed }));
  out.outcome_rows = dump("mission_outcomes").filter((r) => r.mission_id === m.id)
    .map((r) => ({ verdict: r.verdict }));
  const adv = await call("workspace", { action: "advance" }, OWNER);
  out.advance_status = adv.status;
  out.objective_status_after = dump("objectives").find((o) => o.id === obj.id).status;
  return out;
}

const scenarios = {
  stale_pass: await scenario({ claims: [
    { steps: [verifyStep("PASS")] },
    { steps: [diedStep], close: "failed" },
  ] }),
  stale_fail: await scenario({ claims: [
    { steps: [verifyStep("FAIL")] },
    { steps: [diedStep], close: "failed" },
  ] }),
  own_pass: await scenario({ claims: [
    { steps: [verifyStep("FAIL")] },
    { steps: [verifyStep("PASS")], close: "completed" },
  ] }),
  single_pass: await scenario({ claims: [
    { steps: [verifyStep("PASS")], close: "completed" },
  ] }),
};

console.log(JSON.stringify({ fetchCalls, scenarios }));

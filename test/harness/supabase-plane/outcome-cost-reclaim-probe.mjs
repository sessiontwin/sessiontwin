/**
 * A RE-CLAIMED MISSION'S OUTCOME DOES NOT STORE ONE CLAIM'S COST AS THE
 * MISSION'S (audit F251).
 *
 * Real `report` (claim / steps / close) and `verify` handlers on the in-repo
 * supabase-fake, the same sequence `reclaimed-mission-verdict-probe.mjs`
 * drives. Every verify carries the SAME machine attempt_cost — usd 0.42,
 * 1000 + 500 tokens, 300 s — which is what the machine that closed measured
 * over ITS OWN ledger window.
 *
 *   reclaimed  claim 1 dies, claim 2 verified PASS and closed (claim_count 2)
 *   single     one claim, PASS — the ordinary path
 *
 * Prints one JSON line: `{ fetchCalls, scenarios: { <name>: {...} } }` with
 * the stored `mission_outcomes` row for each.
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
for (const name of ["report", "verify"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=outcome-cost-reclaim");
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
const CLI = "stwin_f251_probe_token_0001";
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

const ATTEMPT_COST = { usd: 0.42, input_tokens: 1000, output_tokens: 500, wall_seconds: 300 };

async function scenario({ claims }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", cli_token_hash: await hashCliToken(CLI) });
  seedRepository(ws.id, "acme/billing");
  const obj = seedObjective(ws.id, { statement: "Fix billing rounding", status: "executing" });
  const agent = seedAgent(ws.id, { display_name: "Ada", executor_uri: "cli://claude-code", repo: "acme/billing" });
  const m = seedMission(ws.id, { status: "running", claim_count: 0, objective_id: obj.id, agent_id: agent.id });

  for (let i = 0; i < claims.length; i += 1) {
    const plan = claims[i];
    if (i > 0) {
      const row = dump("missions").find((x) => x.id === m.id);
      seedMission(ws.id, { ...row, leased_at: new Date(Date.now() - 60 * 60 * 1000).toISOString() });
    }
    const c = await call("report", {
      action: "claim", mission_id: m.id, machine_id: `mac-${i + 1}`, repo: "acme/billing", tools: ["cli://claude-code"],
    }, CLI);
    const token = c.body.claim_token;
    await call("report", {
      action: "steps", mission_id: m.id, claim_token: token,
      steps: [{ kind: "plan", title: `claim ${i + 1} run started` }, ...plan.steps],
    }, CLI);
    if (plan.close) {
      await call("report", {
        action: "close", mission_id: m.id, claim_token: token, status: plan.close,
        summary: `claim ${i + 1} closed ${plan.close}`, local_head: HEAD,
      }, CLI);
    }
  }

  const v = await call("verify", { mission_id: m.id, local_head: HEAD, attempt_cost: ATTEMPT_COST }, CLI);
  const outcome = dump("mission_outcomes").find((r) => r.mission_id === m.id) || null;
  return {
    claim_count: dump("missions").find((x) => x.id === m.id).claim_count,
    verify_status: v.status,
    verdict: v.body.verdict ?? null,
    outcome_status: v.body.outcome_status ?? null,
    outcome: outcome && {
      verdict: outcome.verdict,
      cost_usd: outcome.cost_usd,
      tokens: outcome.tokens,
      wall_clock_seconds: outcome.wall_clock_seconds,
      human_touches: outcome.human_touches,
    },
  };
}

const scenarios = {
  reclaimed: await scenario({ claims: [
    { steps: [diedStep] },
    { steps: [verifyStep("PASS")], close: "completed" },
  ] }),
  single: await scenario({ claims: [
    { steps: [verifyStep("PASS")], close: "completed" },
  ] }),
};

console.log(JSON.stringify({ fetchCalls, scenarios }));

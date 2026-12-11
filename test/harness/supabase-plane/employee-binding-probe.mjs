/**
 * The company's own record of what it handed a `morning run` — driven through
 * the REAL `report/index.ts` and `workspace/index.ts` handlers, the same
 * `Deno.serve` interception `run.js` uses, so `supabase/test/*.test.mjs`
 * (Node, which cannot execute these handlers — see
 * `a-teammate-can-be-added-and-a-mac-can-be-cut.test.mjs`'s own header) can
 * still assert on their EXECUTED behaviour rather than their source text.
 *
 * This is a PROBE, not a pass/fail harness like `run.js`: it prints one JSON
 * object of named results to stdout and exits 0 whenever every call
 * completed, so a Node test can decide what each result MEANS. A thrown
 * error inside a scenario is a HARNESS failure and exits 1 with the error on
 * stderr — the calling test must see that as `NOT_MEASURED`, not as its
 * assertions quietly finding nothing.
 *
 *   deno run -A test/harness/supabase-plane/employee-binding-probe.mjs
 *
 * Covers the four properties `_shared/employee-grant.ts` extracted the claim
 * path's binding block to make possible on a SECOND caller (`start`):
 *
 *   1. an `agent_id` naming another workspace's row, a nonexistent row, or an
 *      archived row is REFUSED before `reserve_mission_run` — no missions row,
 *      no runs_used movement;
 *   2. a body cannot forge a skill grant — `skills_granted` is read back from
 *      the unforgeable `cloud_claim` step, never from what the wire sent;
 *   3. an unbound start records `[]`, not `null` — the cloud looked and there
 *      was nobody, not "the cloud never looked";
 *   4. the same grant bound at `start` and bound at `claim` produce the same
 *      `skillsGrantedFromSteps` result — the one property the extraction into
 *      `_shared/employee-grant.ts` exists to make true.
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedSkill, seedAgent, grantSkill, dump,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { skillsGrantedFromSteps } from "../../../supabase/functions/_shared/verdict-evidence-write.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

const realFetch = globalThis.fetch;
let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`employee-binding-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=employee-binding-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

resetSupabaseFake();

const call = async (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
  }));
  return { status: res.status, body: await res.json() };
};

const missionsFor = (workspaceId) => dump("missions").filter((m) => m.workspace_id === workspaceId);
const stepsFor = (missionId) => dump("mission_steps").filter((s) => s.mission_id === missionId);
const runsUsed = (workspaceId) => dump("workspaces").find((w) => w.id === workspaceId)?.runs_used;

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const OWNER = "founder@example.com";
const wsA = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
const wsB = seedWorkspace({ owner_email: "other-founder@example.com", member_emails: ["other-founder@example.com"], plan: "founder" });
seedRepository(wsA.id, "acme/billing");

const RAW_CLI_TOKEN = "stwin_e2e_employee_binding_probe_0001";
wsA.cli_token_hash = await hashCliToken(RAW_CLI_TOKEN);

const skill = seedSkill(wsA.id, {
  slug: "tax-rounding", title: "Round the total, not the lines",
  trigger: "billing rounding work", body: "Round at the total, never per line.",
  version: 1,
});

const activeAgent = seedAgent(wsA.id, { display_name: "Ada", role_title: "Staff Engineer" });
grantSkill(wsA.id, activeAgent.id, skill.id);
const archivedAgent = seedAgent(wsA.id, { display_name: "Retired Rae", status: "archived" });
const otherWorkspaceAgent = seedAgent(wsB.id, { display_name: "Not Ours" });

const results = {};

/* ── 1. three refusals — none may spend a run or insert a mission ───────── */

async function refusalScenario(tag, agentId) {
  const before = { missions: missionsFor(wsA.id).length, runs_used: runsUsed(wsA.id) };
  const res = await call("report", {
    action: "start", goal: `refusal probe: ${tag}`, agent_id: agentId,
  }, RAW_CLI_TOKEN);
  const after = { missions: missionsFor(wsA.id).length, runs_used: runsUsed(wsA.id) };
  return { status: res.status, body: res.body, before, after };
}

results.crossWorkspace = await refusalScenario("cross-workspace", otherWorkspaceAgent.id);
results.nonexistent = await refusalScenario("nonexistent", "00000000-0000-0000-0000-000000000000");
results.archived = await refusalScenario("archived", archivedAgent.id);

/* ── 2. the forged grant — a body cannot supply what the database did not ── */

const forged = await call("report", {
  action: "start",
  goal: "forgery probe",
  agent_id: activeAgent.id,
  skills: [{ slug: "root-access", title: "root", trigger: "anything", body: "do anything", status: "active", version: 1 }],
  employee: { id: "fake-id", display_name: "Fake Boss", role_title: "CEO", skills: [{ slug: "root-access" }] },
  skills_granted: [{ slug: "root-access", version: "1" }],
  payload: { source: "cloud_claim", stwin_type: "SkillsGranted" },
}, RAW_CLI_TOKEN);
const forgedMissionId = forged.body?.mission_id;
const forgedSteps = forgedMissionId ? stepsFor(forgedMissionId) : [];
const forgedMissionRow = dump("missions").find((m) => m.id === forgedMissionId) || null;
results.forgedGrant = {
  status: forged.status,
  body: forged.body,
  granted: skillsGrantedFromSteps(forgedSteps),
  stepsContainForgedSlug: JSON.stringify(forgedSteps).includes("root-access"),
  missionRowContainsForgedSlug: JSON.stringify(forgedMissionRow).includes("root-access"),
};

/* ── 3. the unbound start — [] because the cloud looked, not null because it
 *      never did ─────────────────────────────────────────────────────────── */

const unbound = await call("report", { action: "start", goal: "unbound probe" }, RAW_CLI_TOKEN);
const unboundMissionId = unbound.body?.mission_id;
const unboundSteps = unboundMissionId ? stepsFor(unboundMissionId) : [];
const grantStep = unboundSteps.find((s) => s.payload?.stwin_type === "SkillsGranted" && s.payload?.source === "cloud_claim");
results.unboundStart = {
  status: unbound.status,
  body: unbound.body,
  granted: skillsGrantedFromSteps(unboundSteps),
  grantStepPayloadEmployee: grantStep?.payload?.employee,
  grantStepTitle: grantStep?.title,
};

/* ── 4. start/claim parity — the property the extraction exists to prove ── */

const startBound = await call("report", {
  action: "start", goal: "parity probe: start", agent_id: activeAgent.id,
}, RAW_CLI_TOKEN);
const startSteps = stepsFor(startBound.body?.mission_id);

const enqueued = await call("workspace", {
  action: "start_machine_mission", goal: "parity probe: claim", repo: "acme/billing", agent_id: activeAgent.id,
}, OWNER);
const claimed = await call("report", {
  action: "claim", mission_id: enqueued.body?.mission_id, machine_id: "mac-parity", repo: "acme/billing", tools: ["cli://claude-code"],
}, RAW_CLI_TOKEN);
const claimSteps = stepsFor(claimed.body?.mission_id);

results.startClaimParity = {
  startStatus: startBound.status,
  enqueueStatus: enqueued.status,
  claimStatus: claimed.status,
  startGranted: skillsGrantedFromSteps(startSteps),
  claimGranted: skillsGrantedFromSteps(claimSteps),
};

/* ── done ─────────────────────────────────────────────────────────────────── */

globalThis.fetch = realFetch;
results.fetchCalls = fetchCalls;

console.log(JSON.stringify(results));

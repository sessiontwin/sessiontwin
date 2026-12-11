/**
 * A DRAFT PR IS ASKED FOR BY THE OWNER AND HANDED TO THE WORKER — driven
 * through the REAL `workspace/index.ts` and `report/index.ts` handlers,
 * `Deno.serve` intercepted exactly as `employee-binding-probe.mjs` does.
 *
 * `missions.draft_pr` (20261007140000) is their opt-in to `morning`'s draft pull
 * request after a PASS. This probe asks the plane four things, each against a
 * second company and a non-owner member as well as the owner:
 *
 *   start      — what `start_machine_mission` stores and answers for
 *                draft_pr true / absent / false / a value that only looks like
 *                a yes, and that a refused value reserves no run;
 *   tenancy    — company B's owner naming A's workspace, and a non-owner
 *                member of A, cannot write a row that asks;
 *   claim      — the fresh claim and the heartbeat reclaim carry the stored
 *                answer as a boolean; a row from before the column, and a
 *                stored non-boolean, travel as false; B's CLI token is told
 *                nothing about A's mission;
 *   detail     — A's owner reads the field back on mission_detail; B's owner
 *                reads nothing.
 *
 * A PROBE: prints one JSON object of named results and exits 0 when every
 * call completed. A throw is a harness failure (exit 1), which the calling
 * test reads as a failure, never as a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/draft-pr-opt-in-probe.mjs
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedMission, dump,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`draft-pr-opt-in-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=draft-pr-opt-in-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

/* The handlers log refusals; the probe's stdout is one JSON line. */
const realError = console.error;
const realLog = console.log;
const quiet = async (fn) => {
  console.error = () => {};
  console.log = () => {};
  try { return await fn(); } finally { console.error = realError; console.log = realLog; }
};

const call = (fn, body, bearer) => quiet(async () => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
  }));
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 200) }; }
  return { status: res.status, body: parsed, text };
});

/* ── two companies, one non-owner member ──────────────────────────────────── */

resetSupabaseFake();
const OWNER_A = "founder-a@example.com";
const MEMBER_A = "teammate-a@example.com";
const OWNER_B = "founder-b@example.com";
const CLI_A = "stwin_draft_pr_probe_company_a_0001";
const CLI_B = "stwin_draft_pr_probe_company_b_0001";

const wsA = seedWorkspace({
  owner_email: OWNER_A, member_emails: [OWNER_A, MEMBER_A], plan: "founder", cli_token_hash: await hashCliToken(CLI_A),
});
const wsB = seedWorkspace({
  owner_email: OWNER_B, member_emails: [OWNER_B], plan: "founder", cli_token_hash: await hashCliToken(CLI_B),
});
seedRepository(wsA.id, "acme/app");
seedRepository(wsB.id, "bravo/app");

const missionRow = (id) => dump("missions").find((m) => m.id === id) || null;
const rowsOf = (wsId) => dump("missions").filter((m) => m.workspace_id === wsId);
const runsUsed = (wsId) => dump("workspaces").find((w) => w.id === wsId)?.runs_used ?? null;
/* The fake does not apply column defaults; Postgres does (NOT NULL DEFAULT
 * false). So "not asked" in the fake is the KEY ABSENT, and the real-database
 * half of this is the migration test. Recorded as the raw value. */
const stored = (row) => (row && Object.prototype.hasOwnProperty.call(row, "draft_pr") ? row.draft_pr : "(absent)");

const start = (bearer, workspaceId, extra = {}) => call("workspace", {
  action: "start_machine_mission", workspace_id: workspaceId, goal: "add the login page", repo: "acme/app", ...extra,
}, bearer);

const out = {};

/* ── start: what the door stores and answers ─────────────────────────────── */

{
  const asked = await start(OWNER_A, wsA.id, { draft_pr: true });
  const absent = await start(OWNER_A, wsA.id, {});
  const no = await start(OWNER_A, wsA.id, { draft_pr: false });
  out.start = {
    asked: { status: asked.status, answered: asked.body?.draft_pr, stored: stored(missionRow(asked.body?.mission_id)), mission_id: asked.body?.mission_id || null },
    absent: { status: absent.status, answered: absent.body?.draft_pr, stored: stored(missionRow(absent.body?.mission_id)), mission_id: absent.body?.mission_id || null },
    no: { status: no.status, answered: no.body?.draft_pr, stored: stored(missionRow(no.body?.mission_id)), mission_id: no.body?.mission_id || null },
  };

  /* Values that only LOOK like a yes. Each must be refused before the run
   * reservation and before any row — the bar's own discipline. */
  const looksLikeYes = {};
  for (const [label, value] of [["string yes", "yes"], ["string true", "true"], ["number 1", 1], ["object", {}], ["array", [true]]]) {
    const rowsBefore = rowsOf(wsA.id).length;
    const runsBefore = runsUsed(wsA.id);
    const r = await start(OWNER_A, wsA.id, { draft_pr: value });
    looksLikeYes[label] = {
      status: r.status,
      reason: r.body?.reason ?? null,
      error: r.body?.error ?? null,
      rowsAdded: rowsOf(wsA.id).length - rowsBefore,
      runsReserved: Number(runsUsed(wsA.id) ?? 0) - Number(runsBefore ?? 0),
    };
  }
  out.start.looksLikeYes = looksLikeYes;
}

/* ── tenancy: nobody but A's owner writes A's opt-in ─────────────────────── */

{
  const aRowsBefore = rowsOf(wsA.id).length;
  const bRowsBefore = rowsOf(wsB.id).length;
  const bAtA = await start(OWNER_B, wsA.id, { draft_pr: true });
  const memberAtA = await start(MEMBER_A, wsA.id, { draft_pr: true });
  /* CONTROL: B's owner at B's own workspace, own repo — the door works for B,
   * so the refusal above is about A, not about a broken body. */
  const bOwn = await call("workspace", {
    action: "start_machine_mission", workspace_id: wsB.id, goal: "B's own work", repo: "bravo/app", draft_pr: true,
  }, OWNER_B);
  out.tenancy = {
    bAtA: { status: bAtA.status, text: bAtA.text.slice(0, 300) },
    memberAtA: { status: memberAtA.status, text: memberAtA.text.slice(0, 300) },
    aRowsAdded: rowsOf(wsA.id).length - aRowsBefore,
    bOwn: { status: bOwn.status, answered: bOwn.body?.draft_pr, stored: stored(missionRow(bOwn.body?.mission_id)) },
    bRowsAdded: rowsOf(wsB.id).length - bRowsBefore,
    bOwnRowWorkspace: missionRow(bOwn.body?.mission_id)?.workspace_id === wsB.id,
  };
}

/* ── claim: the worker is handed the stored answer, as a boolean ─────────── */

{
  const claim = (bearer, missionId, extra = {}) => call("report", {
    action: "claim", mission_id: missionId, machine_id: "mac-draft-pr", repo: "acme/app", tools: ["cli://claude-code"], ...extra,
  }, bearer);

  /* B first, while A's missions are still unleased — so a refusal here is
   * tenancy, not "already claimed by another machine". */
  const bClaimsA = await claim(CLI_B, out.start.asked.mission_id, { repo: "acme/app" });
  const leaseAfterB = missionRow(out.start.asked.mission_id)?.lease_holder ?? null;

  const asked = await claim(CLI_A, out.start.asked.mission_id);
  const absent = await claim(CLI_A, out.start.absent.mission_id);
  const reclaim = await claim(CLI_A, out.start.asked.mission_id, { claim_token: asked.body?.claim_token });

  /* Rows the door did not write: one from before the column existed, and one
   * whose stored value is a string that only looks like yes. */
  const preColumn = seedMission(wsA.id, { repo: "acme/app", goal: "written before 2026-10-07" });
  delete missionRow(preColumn.id)?.draft_pr;
  const stringYes = seedMission(wsA.id, { repo: "acme/app", goal: "a string in a boolean column", draft_pr: "true" });
  const pre = await claim(CLI_A, preColumn.id);
  const str = await claim(CLI_A, stringYes.id);

  const shape = (r) => ({
    status: r.status,
    has: Boolean(r.body && Object.prototype.hasOwnProperty.call(r.body, "draft_pr")),
    draft_pr: r.body?.draft_pr,
    already_claimed: r.body?.already_claimed === true,
    mission_id: r.body?.mission_id ?? null,
  });
  out.claim = {
    asked: shape(asked),
    absent: shape(absent),
    reclaim: shape(reclaim),
    preColumn: shape(pre),
    stringYes: shape(str),
    bClaimsA: {
      status: bClaimsA.status,
      has: Boolean(bClaimsA.body && Object.prototype.hasOwnProperty.call(bClaimsA.body, "draft_pr")),
      leakedGoal: bClaimsA.text.includes("add the login page"),
      text: bClaimsA.text.slice(0, 300),
      leaseAfterB,
    },
  };
}

/* ── detail: the owner reads it back; the other company reads nothing ────── */

{
  const id = out.start.asked.mission_id;
  const own = await call("workspace", { action: "mission_detail", workspace_id: wsA.id, mission_id: id }, OWNER_A);
  const bAtA = await call("workspace", { action: "mission_detail", workspace_id: wsA.id, mission_id: id }, OWNER_B);
  const bOwnWs = await call("workspace", { action: "mission_detail", workspace_id: wsB.id, mission_id: id }, OWNER_B);
  out.detail = {
    own: { status: own.status, draft_pr: own.body?.mission?.draft_pr },
    bAtA: { status: bAtA.status, mentionsDraft: bAtA.text.includes("draft_pr"), text: bAtA.text.slice(0, 200) },
    bOwnWs: { status: bOwnWs.status, mentionsDraft: bOwnWs.text.includes("draft_pr"), text: bOwnWs.text.slice(0, 200) },
  };
}

/* Every row in company B: none of them may be one of A's asks. */
out.bRowsAskingForAWork = rowsOf(wsB.id).filter((m) => m.repo === "acme/app" && m.draft_pr === true).length;
out.fetchCalls = fetchCalls;
console.log(JSON.stringify(out));

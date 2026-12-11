/**
 * A HIRE NAMES THE ROSTER ROLE IT RUNS AS, AND THE CLAIM HANDS IT OVER.
 *
 * docs/launch/integration/ROSTER-WIRING.md §2 and §6 Step 2, plane half:
 * `hire_agent` and `employee_create` store `agents.roster_slug` (and how it
 * was chosen), the claim's `employee` carries it to the machine, and
 * `roster_backfill` proposes — and, on their word, writes — a slug for the
 * employees hired before the column existed.
 *
 * Driven through the REAL `workspace/index.ts` and `report/index.ts` handlers
 * (the `Deno.serve` interception `employee-binding-probe.mjs` uses) over the
 * fake client, so the Node test asserts on executed behaviour, not on source
 * text. Prints one JSON object; a throw is a HARNESS failure (exit 1), which
 * the calling test must report as such.
 *
 *   deno run -A test/harness/supabase-plane/roster-slug-probe.mjs
 */
import {
  dump, resetSupabaseFake, seedAgent, seedRepository, seedWorkspace,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { faultableClient } from "./workspace-probe-kit.mjs";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => { throw new Error(`roster-slug-probe: unexpected real fetch — ${args[0]}`); };
const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=roster-slug-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const faults = faultableClient();
const call = async (fn, body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await H.get(fn)(new Request(`http://fn/${fn}`, {
    method: "POST", headers, body: JSON.stringify(body ?? {}),
  }));
  return { status: res.status, body: await res.json() };
};

resetSupabaseFake();
const OWNER = "founder@example.com";
const MEMBER = "teammate@example.com";
const RAW_CLI_TOKEN = "stwin_roster_slug_probe_0001";
const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER, MEMBER], plan: "founder" });
ws.cli_token_hash = await hashCliToken(RAW_CLI_TOKEN);
seedRepository(ws.id, "acme/billing");

const agentsOf = (id) => dump("agents").filter((a) => a.workspace_id === id);
const rosterOf = (row) => row
  ? {
    roster_slug: row.roster_slug ?? null,
    roster_slug_source: row.roster_slug_source ?? null,
    roster_fit: row.roster_fit ?? null,
    roster_gap: row.roster_gap ?? null,
  }
  : null;

const hire = (fields) => call("workspace", {
  action: "hire_agent", workspace_id: ws.id, executor_uri: "cli://claude-code", ...fields,
}, OWNER);

/** Hire → enqueue → claim: what the machine is handed. */
async function claimFor(agentId, tag) {
  const enq = await call("workspace", {
    action: "start_machine_mission", workspace_id: ws.id, goal: `roster probe: ${tag}`,
    repo: "acme/billing", agent_id: agentId,
  }, OWNER);
  const claimed = await call("report", {
    action: "claim", mission_id: enq.body?.mission_id, machine_id: `mac-${tag}`,
    repo: "acme/billing", tools: ["cli://claude-code"],
  }, RAW_CLI_TOKEN);
  const employee = claimed.body?.employee ?? null;
  return {
    enqueue_status: enq.status,
    claim_status: claimed.status,
    employee_present: Boolean(employee),
    has_roster_key: Boolean(employee) && Object.hasOwn(employee, "roster_slug"),
    roster_slug: employee ? (employee.roster_slug === undefined ? "<undefined>" : employee.roster_slug) : "<no employee>",
  };
}

const out = {};

/* 1 · an exact title. */
{
  const res = await hire({ display_name: "Ada", department_id: "engineering", role_title: "Backend Engineer" });
  const row = agentsOf(ws.id).find((a) => a.id === res.body?.agent?.id) || null;
  out.exact = { status: res.status, reason: res.body?.reason ?? null, roster: res.body?.roster ?? null, row: rosterOf(row) };
  out.exact.claim = row ? await claimFor(row.id, "exact") : null;
}

/* 2 · a title the roster lacks: the nearest slug, and the gap written down. */
{
  const res = await hire({ display_name: "Bo", department_id: "engineering", role_title: "Billing Wrangler" });
  const row = agentsOf(ws.id).find((a) => a.id === res.body?.agent?.id) || null;
  out.nearest = { status: res.status, roster: res.body?.roster ?? null, row: rosterOf(row) };
  out.nearest.claim = row ? await claimFor(row.id, "nearest") : null;
}

/* 3 · a department with no roster role: no slug, the gap recorded, and the
 *     claim still says so with an explicit null. */
{
  const res = await hire({ display_name: "Cy", department_id: "founder-brand", role_title: "Founder Brand" });
  const row = agentsOf(ws.id).find((a) => a.id === res.body?.agent?.id) || null;
  out.gap = { status: res.status, roster: res.body?.roster ?? null, row: rosterOf(row) };
  out.gap.claim = row ? await claimFor(row.id, "gap") : null;
}

/* 4 · their own choice, named on the body. */
{
  const res = await hire({
    display_name: "Di", department_id: "engineering", role_title: "Backend Engineer", roster_slug: "qa-engineer",
  });
  const row = agentsOf(ws.id).find((a) => a.id === res.body?.agent?.id) || null;
  out.founder = { status: res.status, roster: res.body?.roster ?? null, row: rosterOf(row) };
}

/* 5 · a slug that is not a roster role is refused BEFORE any write. */
out.refused = [];
for (const bad of ["../x", "Backend Engineer", "", 7, "no-such-role", ["qa-engineer"]]) {
  const before = agentsOf(ws.id).length;
  const res = await hire({ display_name: "Refused", department_id: "engineering", role_title: "QA Engineer", roster_slug: bad });
  out.refused.push({
    sent: bad, status: res.status, reason: res.body?.reason ?? null,
    accepted_count: Array.isArray(res.body?.accepted) ? res.body.accepted.length : null,
    agents_before: before, agents_after: agentsOf(ws.id).length,
  });
}

/* 6 · employee_create, the other door that writes an agents row. */
{
  const res = await call("workspace", {
    action: "employee_create", workspace_id: ws.id, display_name: "Eve",
    department_id: "cs", role_title: "CS Manager", executor_uri: "cli://claude-code",
    template: {
      role: "cs",
      standard: { title: "The support standard", trigger: "before a reply leaves", body: "Never promise a fix." },
      skills: [],
    },
  }, OWNER);
  const id = res.body?.employee?.id;
  const row = agentsOf(ws.id).find((a) => a.id === id) || null;
  out.employee_create = { status: res.status, error: res.body?.error ?? null, roster: res.body?.roster ?? null, row: rosterOf(row) };
}

/* 7 · a plane whose migration has not been pushed: the hire still happens,
 *     and the answer says the slug was NOT stored — never a silent drop. */
{
  faults.setFaults([{
    table: "agents", op: "insert", times: 1,
    when: ({ payload }) => payload && Object.hasOwn(payload, "roster_slug"),
    code: "PGRST204", message: "Could not find the 'roster_slug' column of 'agents' in the schema cache",
  }]);
  const before = agentsOf(ws.id).length;
  const res = await hire({ display_name: "Fay", department_id: "engineering", role_title: "QA Engineer" });
  out.unmigrated = {
    status: res.status, roster: res.body?.roster ?? null,
    hired: agentsOf(ws.id).length - before, fired: faults.fired(),
  };
  faults.setFaults([]);
}

/* 8 · the backfill, over a company hired before the column existed. */
{
  /* Its own founder: a bearer resolves to one company, so a second company
   * needs a second owner (the handler answers "workspace_id does not match
   * token" otherwise, which would measure the auth, not the backfill). */
  const OWNER2 = "second-founder@example.com";
  const MEMBER2 = "second-teammate@example.com";
  const ws2 = seedWorkspace({ owner_email: OWNER2, member_emails: [OWNER2, MEMBER2], plan: "founder" });
  const seeded = [
    seedAgent(ws2.id, { display_name: "Old Eng", department_id: "engineering", role_title: "Software Engineer" }),
    seedAgent(ws2.id, { display_name: "Old Wrangler", department_id: "engineering", role_title: "Billing Wrangler" }),
    seedAgent(ws2.id, { display_name: "Old Brand", department_id: "founder-brand", role_title: "Founder Brand" }),
    seedAgent(ws2.id, { display_name: "Old Seller", department_id: "sales", role_title: "SDR" }),
    seedAgent(ws2.id, { display_name: "Old Unknown Dept", department_id: "skunkworks", role_title: "Tinkerer" }),
    seedAgent(ws2.id, {
      display_name: "Already Bound", department_id: "cs", role_title: "CS Manager",
      roster_slug: "support-specialist", roster_slug_source: "founder", roster_fit: "founder", roster_gap: null,
    }),
  ];
  const snapshot = () => JSON.stringify(agentsOf(ws2.id).sort((a, b) => a.id.localeCompare(b.id)));
  const before = snapshot();
  const dry1 = await call("workspace", { action: "roster_backfill", workspace_id: ws2.id }, OWNER2);
  const dry2 = await call("workspace", { action: "roster_backfill", workspace_id: ws2.id, dry_run: true }, OWNER2);
  const afterDry = snapshot();
  const member = await call("workspace", { action: "roster_backfill", workspace_id: ws2.id, dry_run: false, agent_ids: [seeded[0].id] }, MEMBER2);
  const afterMember = snapshot();
  const noIds = await call("workspace", { action: "roster_backfill", workspace_id: ws2.id, dry_run: false }, OWNER2);
  const afterNoIds = snapshot();
  const apply = await call("workspace", {
    action: "roster_backfill", workspace_id: ws2.id, dry_run: false,
    agent_ids: [seeded[0].id, seeded[2].id, seeded[5].id],
  }, OWNER2);
  const again = await call("workspace", {
    action: "roster_backfill", workspace_id: ws2.id, dry_run: false, agent_ids: [seeded[0].id],
  }, OWNER2);
  const rowsAfterApply = seeded.map((x) => rosterOf(agentsOf(ws2.id).find((a) => a.id === x.id)));
  /* One write of two fails mid-way: the answer is a 500 that names what
   * landed and what did not, never a green over half a backfill. */
  faults.setFaults([{ table: "agents", op: "update", times: 1, code: "57014", message: "probe: statement timeout" }]);
  const partial = await call("workspace", {
    action: "roster_backfill", workspace_id: ws2.id, dry_run: false, agent_ids: [seeded[1].id, seeded[3].id],
  }, OWNER2);
  const partialFired = faults.fired();
  faults.setFaults([]);
  const rowOf = (s) => rosterOf(agentsOf(ws2.id).find((a) => a.id === s.id));
  out.backfill = {
    dry1_status: dry1.status,
    dry1_refusal: dry1.status === 200 ? null : { error: dry1.body?.error ?? null, reason: dry1.body?.reason ?? null },
    dry1_rows: dry1.body?.rows ?? null,
    dry2_rows: dry2.body?.rows ?? null,
    dry_wrote_nothing: before === afterDry,
    member_status: member.status,
    member_wrote_nothing: afterDry === afterMember,
    no_ids_status: noIds.status,
    no_ids_reason: noIds.body?.reason ?? null,
    no_ids_wrote_nothing: afterMember === afterNoIds,
    apply_status: apply.status,
    applied: apply.body?.applied ?? null,
    skipped: apply.body?.skipped ?? null,
    again_status: again.status,
    again_applied: again.body?.applied ?? null,
    again_skipped: again.body?.skipped ?? null,
    partial_status: partial.status,
    partial_reason: partial.body?.reason ?? null,
    partial_ok: partial.body?.ok ?? null,
    partial_applied: partial.body?.applied ?? null,
    partial_failed: partial.body?.failed ?? null,
    partial_fired: partialFired,
    ids: seeded.map((s) => s.id),
    rows_after_apply: rowsAfterApply,
    rows_after: seeded.map(rowOf),
  };
}

console.log(JSON.stringify(out));

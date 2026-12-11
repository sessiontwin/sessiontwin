/**
 * The Supabase plane's first end-to-end harness.
 *
 * Every existing e2e harness in `test/harness/` drives `base44/functions/*`
 * — the plane believed, until this session, to be "the plane we left". It is
 * not: base44 was last touched the same day as this Supabase plane, ships
 * inside the production bundle (`base44/shared/` via `Formation.jsx:9` and
 * `OnboardingSetup.jsx:7`), and the DEPLOYED Supabase edge functions had only
 * unit tests — nothing exercised `workspace/index.ts` or `report/index.ts`
 * end to end. This is that harness.
 *
 * It imports the real `workspace/index.ts` and `report/index.ts` unmodified
 * — the exact files that deploy — with `Deno.serve` intercepted so each
 * handler can be called directly, exactly like `test/harness/run.js` does
 * for base44. `./supabase-fake.js` stands in for `@supabase/supabase-js`;
 * see its own header for what it does and does not simulate.
 *
 * THE ONE CHAIN THIS PROVES: hire → enqueue → claim → step → close → verdict.
 *
 *   deno run -A test/harness/supabase-plane/run.js
 */
import {
  resetSupabaseFake, seedWorkspace, seedRepository, seedSkill, grantSkill, dump, createClient,
} from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { digestClaimToken } from "../../../supabase/functions/_shared/claim.ts";
import { missionVerdictState } from "../../../supabase/functions/_shared/verdict-evidence.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

/* ── no network: any real fetch during this run is a defect in the fake ─── */
const realFetch = globalThis.fetch;
let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`supabase-plane harness: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=supabase-plane");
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

let failures = 0;
const say = (s) => console.log(s);
const check = (label, ok, detail = "") => {
  say(`  ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

/* ── setup: a workspace, a registered repo, a machine credential ────────── */

const OWNER = "founder@example.com";
const MEMBER = "member@example.com";
const workspace = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER, MEMBER], plan: "founder" });
seedRepository(workspace.id, "acme/billing");

const RAW_CLI_TOKEN = "stwin_e2e_supabase_plane_0001";
workspace.cli_token_hash = await hashCliToken(RAW_CLI_TOKEN);

say("\n── the Supabase plane, end to end: hire → enqueue → claim → step → close → verdict ──");

/* ── 1. hire_agent creates an agent — owner-gated ────────────────────────── */

const notOwner = await call("workspace", {
  action: "hire_agent", display_name: "Ada", department_id: "engineering",
}, MEMBER);
check("a non-owner is refused hire_agent", notOwner.status === 403 && notOwner.body.reason === "owner_only",
  `${notOwner.status} ${notOwner.body.reason ?? notOwner.body.error ?? ""}`);

const hired = await call("workspace", {
  action: "hire_agent", display_name: "Ada", department_id: "engineering", executor_uri: "cli://claude-code",
}, OWNER);
check("the owner hires an agent", hired.status === 200 && hired.body.ok === true && Boolean(hired.body.agent?.id),
  hired.body.error ?? JSON.stringify(hired.body));
const agentId = hired.body.agent?.id;

/* A skill the employee carries — the quality mechanism: a skill row becomes
 * .claude/skills/<slug>/SKILL.md on the machine that claims this mission
 * (morning's materializeEmployee, cited by employee-claim.ts). */
/* `version: 1` is not on the wire — `ClaimSkill` carries no database key, see
 * `skill-carriage.ts`'s header — but `skillCarryRows` refuses to write a
 * carriage row for any skill whose `version` fails `skillVersion`'s integer
 * gate, DELIBERATELY: a deployment missing `skills.version` must record
 * UNKNOWN rather than a fabricated 1. Leaving this out here would silently
 * make Job 1's `skill_carries` assertion measure "no version column" instead
 * of "the writer works", which is a different claim than the one it exists
 * to prove. */
const skill = seedSkill(workspace.id, {
  slug: "tax-rounding", title: "Round the total, not the lines",
  trigger: "billing rounding work", body: "Round at the total, never per line.",
  version: 1,
});
grantSkill(workspace.id, agentId, skill.id);

/* ── 2. a mission is enqueued and appears in `pending` ───────────────────── */

const enqueued = await call("workspace", {
  action: "start_machine_mission", goal: "Fix the tax rounding in billing", repo: "acme/billing", agent_id: agentId,
}, OWNER);
check("the owner enqueues machine work", enqueued.status === 200 && enqueued.body.ok === true && Boolean(enqueued.body.mission_id),
  enqueued.body.error ?? JSON.stringify(enqueued.body));
const missionId = enqueued.body.mission_id;

const pendingList = await call("report", {
  action: "pending", repo: "acme/billing", tools: ["cli://claude-code"],
}, RAW_CLI_TOKEN);
check("the mission appears in pending",
  pendingList.status === 200 && pendingList.body.count === 1 && pendingList.body.missions?.[0]?.mission_id === missionId,
  JSON.stringify(pendingList.body).slice(0, 200));

/* ── 3. claim takes the lease once ───────────────────────────────────────── */

const claim1 = await call("report", {
  action: "claim", mission_id: missionId, machine_id: "mac-one", repo: "acme/billing", tools: ["cli://claude-code"],
}, RAW_CLI_TOKEN);
check("the first claim takes the lease",
  claim1.status === 200 && claim1.body.ok === true && claim1.body.mission_id === missionId,
  JSON.stringify(claim1.body).slice(0, 200));
const claimToken = claim1.body.claim_token;

/* ── 4. the claim response carries the employee payload, budgeted ───────── */

check("the claim carries the employee's identity", claim1.body.employee?.display_name === "Ada",
  JSON.stringify(claim1.body.employee));
check("the claim carries the employee's skill, shaped by employee-claim.ts",
  claim1.body.employee?.skills?.length === 1
    && claim1.body.employee.skills[0].slug === "tax-rounding"
    && claim1.body.employee.skills[0].body === "Round at the total, never per line.",
  JSON.stringify(claim1.body.employee?.skills));

/* THE WRITER `report/index.ts:728` INSERTS. A claim carrying one skill must
 * leave exactly one row in `skill_carries` — the table `skillCarryRows`
 * shapes and the claim path best-effort-upserts, best-effort so bookkeeping
 * can never strand a lease (see `report/index.ts:711`). Best-effort is not
 * the same as untested: on 2026-08-31 this assertion was RED because
 * `supabase-fake.js` had no `.upsert()` at all and the `catch {}` around the
 * write ate the "not a function" TypeError silently, so the chain above read
 * "ALL PASSED" while writing zero carriage rows for a mission that carried
 * one skill. A silently-broken writer is indistinguishable from a working
 * one without a check exactly like this one. */
check("the claim's grant left exactly one skill_carries row for this mission",
  dump("skill_carries").length === 1,
  JSON.stringify(dump("skill_carries")));

const claim2 = await call("report", {
  action: "claim", mission_id: missionId, machine_id: "mac-two", repo: "acme/billing", tools: ["cli://claude-code"],
}, RAW_CLI_TOKEN);
check("a second claimant is refused, not served", claim2.status === 409 && claim2.body.claimed === true,
  `${claim2.status} ${JSON.stringify(claim2.body)}`);

/* ── 5. step writes are refused without a live lease ─────────────────────── */

const stepNoToken = await call("report", {
  action: "step", mission_id: missionId, kind: "note", title: "no lease",
}, RAW_CLI_TOKEN);
check("a step write is refused without a live lease",
  stepNoToken.status === 403 && /claim_token required/.test(stepNoToken.body.error || ""),
  JSON.stringify(stepNoToken.body));

const stepWithToken = await call("report", {
  action: "step", mission_id: missionId, claim_token: claimToken, kind: "edit", title: "rewrote roundTax",
}, RAW_CLI_TOKEN);
check("a step write with the live lease is accepted",
  stepWithToken.status === 200 && stepWithToken.body.ok === true && stepWithToken.body.written?.length === 1,
  JSON.stringify(stepWithToken.body));

/* ── 5b. `skills_carried` — the ONE `unknown_skill` refusal `shapeSkillReports`
 * cannot produce on its own (`skill-report.ts`'s own header says so): a slug
 * that IS a real, well-formed skill name but that THIS mission was never
 * granted. It needs the carriage rows Job 1 in this session made writable —
 * `supabase/test/skill-report-refusals-are-named.test.mjs` covers every other
 * refusal `skill-report.ts` can emit in-process; this is the one that needs
 * the real handler. A valid report for the ACTUALLY-granted skill is sent in
 * the same call, so this also proves the two outcomes are not confused with
 * each other. */
const skillsCarried = await call("report", {
  action: "skills_carried", mission_id: missionId, claim_token: claimToken,
  skills: [
    { slug: "tax-rounding", outcome: "written", digest: "a".repeat(64), bytes: 512 },
    { slug: "never-granted-to-this-mission", outcome: "written", digest: "b".repeat(64), bytes: 100 },
  ],
}, RAW_CLI_TOKEN);
check("skills_carried records the granted skill and refuses the ungranted one as unknown_skill",
  skillsCarried.status === 200 && skillsCarried.body.ok === true
    && skillsCarried.body.recorded === 1
    && skillsCarried.body.rejected?.length === 1
    && skillsCarried.body.rejected[0].slug === "never-granted-to-this-mission"
    && skillsCarried.body.rejected[0].reason === "unknown_skill",
  JSON.stringify(skillsCarried.body));
check("the reported carriage row now carries the worker's self-report — reported_outcome: written",
  dump("skill_carries").find((r) => r.mission_id === missionId)?.reported_outcome === "written",
  JSON.stringify(dump("skill_carries").find((r) => r.mission_id === missionId)));

/* ── 6. close is the worker's REPORT — a close does not mint a PASS ─────── */

const closed = await call("report", {
  action: "close", mission_id: missionId, claim_token: claimToken, passed: true,
  summary: "Rewrote roundTax to round at the total",
}, RAW_CLI_TOKEN);
check("close succeeds", closed.status === 200 && closed.body.ok === true && closed.body.status === "completed",
  JSON.stringify(closed.body));
check("close does NOT mint a PASS", closed.body.verified === false && closed.body.verdict === null,
  JSON.stringify(closed.body));

const detail = await call("workspace", { action: "mission_detail", mission_id: missionId }, OWNER);
check("mission_detail reads ok", detail.status === 200 && detail.body.ok === true, detail.body.error ?? "");
check("a closed mission with no verdict row derives UNVERIFIED",
  detail.body.verdict_state === "UNVERIFIED"
    && detail.body.verdict === null
    && detail.body.verdict_state_source === "absence"
    && detail.body.verdict_present === false,
  JSON.stringify({
    state: detail.body.verdict_state, source: detail.body.verdict_state_source, present: detail.body.verdict_present,
  }));

/* ── 6b. the close vocabulary, exercised BEHAVIOURALLY ───────────────────── */
/*
 * Added 2026-09-01, the same day `20260901130000_a_mission_nothing_measured_
 * is_not_a_failed_mission.sql` added the fourth close word `inconclusive` and
 * `supabase-fake.js`'s hand-copied `close_mission` branch was found to have NO
 * status-vocabulary check at all — it would have accepted 'INCONCLUSIVE'
 * (uppercase) or 'banana' from a direct rpc() caller, silently. Nothing on
 * this plane exercised the vocabulary before this block: the only close this
 * harness performed was `passed: true` → "completed", above. Proven, not
 * assumed — see the comment on this suite's own pin in
 * `supabase/test/a-hand-copy-does-not-quietly-outlive-its-migration.test.mjs`:
 * mutating the FIXED fake back to the three-word list, before this block
 * existed, left the harness at "ALL PASSED".
 *
 * Each case below claims and closes its OWN mission — `close_mission` only
 * matches a lease on a `status = 'running'` row, so the mission this file
 * already closed above cannot be reused.
 */
async function freshClaimedMission(tag) {
  const enq = await call("workspace", {
    action: "start_machine_mission", goal: `close-vocabulary: ${tag}`, repo: "acme/billing", agent_id: agentId,
  }, OWNER);
  const mid = enq.body.mission_id;
  const clm = await call("report", {
    action: "claim", mission_id: mid, machine_id: `mac-${tag}`, repo: "acme/billing", tools: ["cli://claude-code"],
  }, RAW_CLI_TOKEN);
  return { missionId: mid, claimToken: clm.body.claim_token };
}

say("\n── the close vocabulary, exercised behaviourally ───────────────────────");

/* (1) THE ONE THE WHOLE DAY WAS ABOUT. `inconclusive` succeeds and the
 * mission ends carrying that exact word — not "failed", which is where a
 * runtime INCONCLUSIVE landed before 20260901130000 existed. This is also
 * the ONLY one of the four cases below that reaches
 * `supabase-fake.js`'s own vocabulary check: `report/index.ts`'s OWN
 * status allow-list already contains all four words, so 'inconclusive' is
 * the single word that passes THAT gate and still depends on the fake's
 * `close_mission` RPC branch accepting it — which is exactly what a
 * three-word fake would get wrong. See the mutation proof at the bottom of
 * this file's own run and in the task report. */
{
  const { missionId: mid, claimToken: tok } = await freshClaimedMission("inconclusive");
  const res = await call("report", {
    action: "close", mission_id: mid, claim_token: tok, status: "inconclusive",
  }, RAW_CLI_TOKEN);
  check("a close with status 'inconclusive' succeeds and the mission ends carrying it",
    res.status === 200 && res.body.ok === true && res.body.status === "inconclusive",
    JSON.stringify(res.body));
}

/* (2) Uppercase 'INCONCLUSIVE' is refused. Statuses are lowercase, verdict
 * words are uppercase (`verdicts.verdict`, `close_mission`'s own comment) —
 * the asymmetry is load-bearing in four places now (the migration, the RPC,
 * `report/index.ts`'s own allow-list, and here). This is refused by
 * `report/index.ts`'s own check, one gate before the RPC — named so a
 * reader does not mistake it for exercising the fake. */
{
  const { missionId: mid, claimToken: tok } = await freshClaimedMission("upper");
  const res = await call("report", {
    action: "close", mission_id: mid, claim_token: tok, status: "INCONCLUSIVE",
  }, RAW_CLI_TOKEN);
  check("a close with uppercase 'INCONCLUSIVE' is refused (400 invalid status)",
    res.status === 400 && res.body.error === "invalid status",
    JSON.stringify(res.body));
  const stillOpen = dump("missions").find((m) => m.id === mid);
  check("...and the mission is left exactly as it was — still running, lease held",
    stillOpen?.status === "running" && stillOpen?.lease_holder === (await digestClaimToken(tok)),
    JSON.stringify({ status: stillOpen?.status }));
}

/* (3) Junk is refused, same gate as (2). */
{
  const { missionId: mid, claimToken: tok } = await freshClaimedMission("junk");
  const res = await call("report", {
    action: "close", mission_id: mid, claim_token: tok, status: "banana",
  }, RAW_CLI_TOKEN);
  check("a close with a junk status ('banana') is refused (400 invalid status)",
    res.status === 400 && res.body.error === "invalid status",
    JSON.stringify(res.body));
}

/* (4) THE HONEST DIRECTION MUST SURVIVE, or this block is a wall and not a
 * guard. Re-asserted on its OWN fresh mission rather than relying only on
 * step 6 above, so this block stands as a complete, self-contained unit. */
{
  const { missionId: mid, claimToken: tok } = await freshClaimedMission("completed");
  const res = await call("report", {
    action: "close", mission_id: mid, claim_token: tok, status: "completed",
  }, RAW_CLI_TOKEN);
  check("a close with 'completed' still succeeds",
    res.status === 200 && res.body.ok === true && res.body.status === "completed",
    JSON.stringify(res.body));
}

/* (5) THE `p_status => NULL` RESIDUAL — pinned against the fake DIRECTLY,
 * not through `report/index.ts`, and that is a deliberate, stated exception
 * to "drive it through the real handler": `report/index.ts:1058` refuses
 * anything outside the four words with a 400 BEFORE the RPC is ever reached,
 * and its own status derivation (`if (body.status) status = …`) treats a
 * JSON `null` as falsy and silently defaults to "failed" — so a literal
 * NULL cannot be produced through this harness's HTTP-shaped `call()` at
 * all; forcing one through would mean patching `report/index.ts`'s own
 * derivation, which is the "contorting the harness" this residual was
 * allowed to be skipped over rather than do. Calling `createClient().rpc()`
 * directly is not that: it is the fake's own documented public surface —
 * the same one `report/index.ts` is handed by `serviceClient()` — so this
 * is the least-contorted way to ask of the FAKE the exact question
 * `supabase/test/db-matrices/verdicts-outcomes-employees-close.sql` already
 * asks of the REAL database. */
{
  const { missionId: mid, claimToken: tok } = await freshClaimedMission("null-status");
  const res = await createClient().rpc("close_mission", {
    p_mission_id: mid, p_workspace_id: workspace.id, p_lease_digest: await digestClaimToken(tok), p_status: null,
  });
  check("close_mission(p_status => NULL) fails on the column's NOT NULL constraint, not 'invalid close status'",
    /not-null constraint/.test(res.error?.message || "") && !/invalid close status/i.test(res.error?.message || ""),
    JSON.stringify(res.error));
  const untouched = dump("missions").find((m) => m.id === mid);
  check("...and the mission is left exactly as it was — still running, lease held",
    untouched?.status === "running" && untouched?.lease_holder === (await digestClaimToken(tok)),
    JSON.stringify({ status: untouched?.status }));
}

/* ── the skills_granted reconciliation, on an honest RE-CLAIM ───────────── */
/*
 * `supabase/test/skill-carries-count-reconciles-with-what-was-granted.test.mjs`
 * proves the CORRECTED invariant in-process, with no database, over a fixture.
 * This is the same invariant driven through the real handlers, against the
 * real (fake-backed) `skill_carries` table Job 1 above made measurable: for
 * the mission's `SkillsGranted`/`cloud_claim` step with the GREATEST `seq`,
 * `expected` = entries of its `payload.skills` whose `version` is non-null,
 * matches `/^\d+$/`, and is `>= 1`; `actual` = `skill_carries` rows for that
 * mission and workspace.
 *
 * A `machine_queue` mission gets up to 3 leases, so this claims, releases,
 * and RE-claims the SAME mission — an ordinary retry, not an edge case — to
 * prove the reconciliation does not double-count the second grant. Summing
 * across both `SkillsGranted` steps would read `expected = 2` for one
 * carried skill; this asserts the honest answer is `1`, both from the
 * greatest-`seq` step alone and from the actual row count.
 */
say("\n── the skills_granted reconciliation, on an honest re-claim ───────────");
{
  const { missionId: mid, claimToken: tok1 } = await freshClaimedMission("reclaim");
  const released = await call("report", { action: "release", mission_id: mid, claim_token: tok1 }, RAW_CLI_TOKEN);
  check("the lease releases cleanly, ahead of the re-claim",
    released.status === 200 && released.body.ok === true && released.body.released === true,
    JSON.stringify(released.body));

  const reclaimed = await call("report", {
    action: "claim", mission_id: mid, machine_id: "mac-reclaim-2", repo: "acme/billing", tools: ["cli://claude-code"],
  }, RAW_CLI_TOKEN);
  check("the SAME mission is re-claimed by a second machine",
    reclaimed.status === 200 && reclaimed.body.ok === true && reclaimed.body.mission_id === mid,
    JSON.stringify(reclaimed.body).slice(0, 200));

  const grantSteps = dump("mission_steps")
    .filter((s) => s.mission_id === mid
      && s.payload?.stwin_type === "SkillsGranted" && s.payload?.source === "cloud_claim");
  check("the re-claim wrote a SECOND cloud_claim SkillsGranted step, not zero and not merged into the first",
    grantSteps.length === 2, `${grantSteps.length} step(s)`);

  // THE RULE UNDER TEST: greatest seq, never the sum across steps.
  const latest = grantSteps.reduce((a, b) => (Number(b.seq) > Number(a.seq) ? b : a));
  const expected = (latest.payload.skills || [])
    .filter((s) => s.version !== null && /^\d+$/.test(String(s.version ?? "")) && Number(s.version) >= 1);
  const actual = dump("skill_carries").filter((r) => r.mission_id === mid && r.workspace_id === workspace.id);

  check("expected (from the greatest-seq step alone) is exactly 1 skill — the mission's one grant, not summed twice",
    expected.length === 1, JSON.stringify(latest.payload.skills));
  check("actual skill_carries rows === expected — the re-claim's second upsert added ZERO new rows, not a second one",
    actual.length === expected.length && actual.length === 1,
    `expected ${expected.length}, actual ${actual.length}: ${JSON.stringify(actual)}`);
  check("...and summing across BOTH steps would have read expected = 2, which is the invariant that is FALSE",
    grantSteps.reduce((n, s) => n + (s.payload.skills || []).length, 0) !== actual.length,
    `summed = ${grantSteps.reduce((n, s) => n + (s.payload.skills || []).length, 0)}, actual = ${actual.length}`);
}

/* ── the state machine this must not let regress ─────────────────────────── */
/* Same production function (`_shared/verdict-evidence.ts`), same mission,
 * same absent verdict — the only thing that changes is whether the read
 * itself succeeded. UNVERIFIED ("we looked and nobody graded it") and UNKNOWN
 * ("we could not look") must never be reachable from the same conditions. */

say("\n── the state machine this must not let regress ──────────────────────────");
const missionRow = dump("missions").find((m) => m.id === missionId);
const absent = missionVerdictState(missionRow, null, { ok: true });
const unreadable = missionVerdictState(missionRow, null, { ok: false });
check("no row, read ok → UNVERIFIED (we looked and nobody graded it)",
  absent.state === "UNVERIFIED" && absent.state_source === "absence", JSON.stringify(absent));
check("no row, read FAILED → UNKNOWN (we could not look)",
  unreadable.state === "UNKNOWN" && unreadable.state_source === "unreadable", JSON.stringify(unreadable));
check("UNVERIFIED and UNKNOWN are never reachable from the same read outcome",
  absent.state !== unreadable.state, `${absent.state} vs ${unreadable.state}`);

/* ── done ─────────────────────────────────────────────────────────────────── */

globalThis.fetch = realFetch;
check("nothing in this run touched the network", fetchCalls === 0, `${fetchCalls} real fetch call(s)`);

say(`\n${"─".repeat(70)}`);
say(failures === 0
  ? "ALL PASSED — the Supabase plane's hire→enqueue→claim→step→close→verdict chain runs end to end on the real handler code."
  : `${failures} FAILED`);
say(`
Not proven here: RLS (that is the database's job — see check:migrations),
concurrent claims (this fake is single-threaded JS, not a Postgres row lock),
or that the six RPC bodies above match their migrations forever — they are a
hand copy, made on 2026-08-30, of claim_mission_first/_heartbeat, close_mission,
reserve/release_mission_run and release_mission_lease; a migration that changes
those WHERE-clauses without updating supabase-fake.js would make this harness
quietly test a Postgres function that no longer exists.
`);

Deno.exit(failures === 0 ? 0 : 1);

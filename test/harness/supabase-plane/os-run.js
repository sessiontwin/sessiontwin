/**
 * The Supabase plane's second end-to-end harness — the founder's home screen.
 *
 * `run.js` (this directory) proved the fleet-queue chain: hire → enqueue →
 * claim → step → close → verdict. This proves a DIFFERENT chain through the
 * same two deployed handlers — the CLI-direct report path (`report` action
 * `start`/`step`/`close` with `kind: null`, no lease claim, no fleet queue —
 * the shape a founder's own terminal run takes) landing on `workspace` action
 * `os`/`brief`/`founder_query`/`mission_detail`, the exact rollup
 * `src/components/os/*` renders and `src/lib/os-api.js` calls. If base44 goes
 * and nothing exercises this, the one screen the founder looks at every day
 * has zero end-to-end coverage on the plane that is about to be the only one.
 *
 * ONE ARCHITECTURAL DIFFERENCE FROM base44's `os-run.js`, STATED RATHER THAN
 * WORKED AROUND: base44 minted a CLI token through `workspace` action
 * `create_cli_token`. Supabase has never served that action —
 * `workspace/index.ts:576` names the reason as a security decision, not a
 * gap: a CLI token IS the workspace, and the only door that may mint one is
 * `complete_device_pair`, which hands the raw string to the local companion
 * process directly and never into a browser response. This harness does not
 * exercise device pairing (a separate chain — see `device-pair-plane.test.mjs`
 * for its unit coverage); like `run.js` in this same directory, it seeds
 * `cli_token_hash` on the fake row directly and proves the CHAIN AFTER
 * minting, not the mint.
 *
 * It imports the real `workspace/index.ts` and `report/index.ts` unmodified
 * — the exact files that deploy — with `Deno.serve` intercepted, exactly like
 * `run.js`. `./supabase-fake.js` stands in for `@supabase/supabase-js`; this
 * harness is the reason it now supports `.in()` (generic list membership —
 * see the fake's own header for why that needed no drift guard).
 *
 * THE ONE CHAIN THIS PROVES: hire (a card on the roster) + a CLI-direct
 * mission run (start → step → close, UNBOUND — no ledger head cited) →
 * the OS rollup renders both, correctly, and the honesty guards hold:
 * an unbound close may not report verified hours, and the read caps say
 * what they capped.
 *
 *   deno run -A test/harness/supabase-plane/os-run.js
 */
import { resetSupabaseFake, seedWorkspace } from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

/* ── no network: any real fetch during this run is a defect in the fake ─── */
const realFetch = globalThis.fetch;
let fetchCalls = 0;
globalThis.fetch = (...args) => {
  fetchCalls++;
  throw new Error(`supabase-plane/os-run harness: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=supabase-plane-os");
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

/* ── setup: a workspace with a minted CLI credential ─────────────────────── */

const OWNER = "founder@example.com";
const workspace = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });

const RAW_CLI_TOKEN = "stwin_e2e_supabase_plane_os_0001";
workspace.cli_token_hash = await hashCliToken(RAW_CLI_TOKEN);

say("\n── the Supabase plane's home screen: hire + a CLI-direct run → os/brief/founder_query/mission_detail ──");

/* ── 1. a hired employee is a roster card whether or not it has a mission ── */

const hired = await call("workspace", {
  action: "hire_agent", display_name: "Ada", department_id: "engineering", executor_uri: "cli://claude-code",
}, OWNER);
check("the owner hires an agent", hired.status === 200 && hired.body.ok === true && Boolean(hired.body.agent?.id),
  hired.body.error ?? JSON.stringify(hired.body));

/* ── 2. a CLI-direct run: start → step → close, no fleet queue, no lease ── */

const started = await call("report", {
  action: "start", goal: "OS harness mission",
}, RAW_CLI_TOKEN);
check("the CLI run starts", started.status === 200 && started.body.ok === true && Boolean(started.body.mission_id),
  started.body.error ?? JSON.stringify(started.body));
const missionId = started.body.mission_id;
const claimToken = started.body.claim_token;

const stepped = await call("report", {
  action: "step", mission_id: missionId, kind: "verify", title: "Verification passed",
  payload: { runtime_snapshot: { schema: "stwin.report.v1", verified: true, summary: "OS harness · VERIFIED" } },
}, RAW_CLI_TOKEN);
check("the CLI run's step lands with no claim_token required (kind is not machine_queue/fleet/scan)",
  stepped.status === 200 && stepped.body.ok === true && stepped.body.written?.length === 1,
  JSON.stringify(stepped.body));

/* WHILE THE MISSION IS STILL RUNNING — the only state `os`'s evidence read
 * (one read per id in `liveIds`, gated to UNSETTLED statuses) ever attaches
 * step_count/last_step to a mission card. Checking `os` only AFTER close
 * below would never exercise that branch at all: `supabase-fake.js`'s new
 * `.in()` support (added for this harness) would be dead code from this
 * file's own point of view, which is exactly the silent-gap shape this
 * territory's skills warn about. */
const osMidRun = await call("workspace", { action: "os" }, OWNER);
/* Three rows, named rather than counted, because the literal `2` here was
 * wrong from the day `_shared/employee-grant.ts` was created and nothing
 * noticed for the same reason this whole file goes unrun: CI's only e2e job
 * is `deno run -A test/harness/run.js`, the base44 plane.
 *   seq 1  the plan step written by report `action: "start"`
 *   seq 2  the grant step — `recordEmployeeGrant` writes one even with no
 *          employee bound, titled "No employee on this mission — nothing was
 *          carried", which is the §38 statement that nothing was carried
 *          rather than silence (report/index.ts and _shared/employee-grant.ts)
 *   seq 3  the "Verification passed" step this harness itself wrote above */
const EXPECTED_STEPS = 1 /* plan */ + 1 /* grant */ + 1 /* this harness */;
const midCard = osMidRun.body.mission_cards?.find((m) => m.id === missionId);
check("os while running shows live step evidence via the .in() read",
  midCard?.step_count === EXPECTED_STEPS,
  JSON.stringify(midCard));
check("and the newest of those steps is the one this harness wrote",
  midCard?.last_step?.kind === "verify" && midCard?.last_step?.title === "Verification passed",
  JSON.stringify(midCard?.last_step));

/* Closed with NO `local_head` — the same UNBOUND shape the base44 harness
 * this replaces regression-tested: a worker's own report of success may
 * never become "verified hours" without an independent ledger citation. */
const closed = await call("report", {
  action: "close", mission_id: missionId, claim_token: claimToken, passed: true, summary: "Harness completed",
}, RAW_CLI_TOKEN);
check("the CLI run closes", closed.status === 200 && closed.body.ok === true && closed.body.status === "completed",
  JSON.stringify(closed.body));
check("close does NOT mint a PASS (same rule as run.js's fleet-queue close)",
  closed.body.verified === false && closed.body.verdict === null, JSON.stringify(closed.body));

/* ── 3. the OS rollup — the actual screen — reflects both, honestly ──────── */

const os = await call("workspace", { action: "os" }, OWNER);
check("os ok", os.status === 200 && os.body.ok === true, os.body.error ?? JSON.stringify(os.body));
check("brief headline is present", Boolean(os.body.brief?.headline?.primary), JSON.stringify(os.body.brief?.headline));
check("the hired agent is on the team card", (os.body.team?.length ?? 0) === 1 && os.body.team?.[0]?.display_name === "Ada",
  JSON.stringify(os.body.team));
check("the CLI mission is on the mission list", (os.body.missions?.length ?? 0) === 1 && os.body.missions?.[0]?.id === missionId,
  JSON.stringify((os.body.missions ?? []).map((m) => m.id)));
// §38 — an unbound close (no local_head cited) may not report verified hours.
// This is the exact assertion the base44 os-run.js used to get wrong (it once
// hardcoded 2.5 and sold a lie); on Supabase the field is `brief.stats`.
check("unbound close withholds verified hours",
  os.body.brief?.stats?.verified_hours == null, JSON.stringify(os.body.brief?.stats ?? {}));
check("data_limits cap says what it capped", os.body.data_limits?.missions_cap === 80,
  JSON.stringify(os.body.data_limits ?? {}));

const founder = await call("workspace", {
  action: "founder_query", query: "Which company should I focus on?",
}, OWNER);
check("founder_query answers", founder.status === 200 && typeof founder.body.answer === "string" && founder.body.answer.length > 0,
  JSON.stringify(founder.body));

const detail = await call("workspace", { action: "mission_detail", mission_id: missionId }, OWNER);
check("mission_detail reads the CLI mission's steps", detail.status === 200 && (detail.body.steps?.length ?? 0) >= 1,
  JSON.stringify({ status: detail.status, steps: detail.body.steps?.length }));
check("mission_detail derives UNVERIFIED for the unbound close, same state machine run.js proves",
  detail.body.verdict_state === "UNVERIFIED" && detail.body.verdict === null, JSON.stringify({
    state: detail.body.verdict_state, verdict: detail.body.verdict,
  }));

/* ── done ─────────────────────────────────────────────────────────────────── */

globalThis.fetch = realFetch;
check("nothing in this run touched the network", fetchCalls === 0, `${fetchCalls} real fetch call(s)`);

say(`\n${"─".repeat(70)}`);
say(failures === 0
  ? "ALL PASSED — the Supabase plane's hire + CLI-direct-run → os/brief/founder_query/mission_detail chain runs end to end on the real handler code."
  : `${failures} FAILED`);
say(`
Not proven here: device pairing / CLI token minting (device-pair-plane.test.mjs
covers that unit), RLS (check:migrations), concurrency (single JS call stack —
see supabase-fake.js's own header), or the Company Brain tick ("advance") and
Super Agent delegation chain, which this harness does not touch and which
remain base44-only coverage today.
`);

Deno.exit(failures === 0 ? 0 : 1);

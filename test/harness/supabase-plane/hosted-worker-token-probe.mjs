/**
 * A HOSTED WORKER IS A MACHINE THE PLANE NAMES — the real `workspace/index.ts`
 * (`mint_hosted_worker_token`, `revoke_hosted_worker_token`,
 * `list_environments`, `worker_pulse`, `connection_health`) and the real
 * `report/index.ts` (`pending`), `Deno.serve` intercepted the way every probe
 * beside this one works, against the fake client in `supabase-fake.js`.
 *
 * What it drives, each from the principal that would really send it:
 *   · the owner's browser session mints (default, clamped, junk days) until
 *     the per-company cap refuses the next one;
 *   · a member, the linked Mac's CLI token, a purpose-less service token, a
 *     hosted token itself, and another company's owner naming this company
 *     all try to mint and to revoke;
 *   · `report pending` with a machine id under the hosted token, the CLI token,
 *     a purpose-less `stsa_` token, and a CLI token whose BODY claims
 *     `hosting: "hosted"` — and one machine polled by two credentials in turn,
 *     so the row is seen to follow the credential and not its history;
 *   · the three reads that name machines, and the health read for a company
 *     with only a hosted token and for one with nothing at all;
 *   · the doors that refuse "the worker" by principal rather than by scope
 *     (the real `answer` and `billing`): a hosted token on a high-risk
 *     operational approval and on the bill, beside the linked Mac's CLI token
 *     and a purpose-less `stsa_` token carrying `mission:answer` (the
 *     documented machine answerer, which must still answer);
 *   · a hosted row whose scopes were widened by hand after the mint, on a
 *     door asking for a scope the Mac does not hold;
 *   · revoke, then the revoked bearer's next `report` call.
 *
 * Every console line the handlers write is captured, so the test can assert
 * the raw token never reached a log.
 *
 * A PROBE: prints one JSON object and exits 0 when every call completed; a
 * throw is a harness failure (exit 1), which the calling test reads as
 * NOT_MEASURED, never a pass.
 *
 *   deno run -A test/harness/supabase-plane/hosted-worker-token-probe.mjs
 *
 * Caller: supabase/test/a-hosted-worker-is-a-machine-the-plane-names.test.mjs
 */
import { createClient, dump, resetSupabaseFake, seedApproval, seedMission, seedTenantRow, seedWorkspace } from "./supabase-fake.js";
import { faultableClient } from "./workspace-probe-kit.mjs";
import { hashServiceToken } from "../../../supabase/functions/_shared/service-token.ts";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

globalThis.fetch = (...args) => {
  throw new Error(`hosted-worker-token-probe: unexpected real fetch — ${args[0]}`);
};

const H = new Map();
const realServe = Deno.serve;
for (const name of ["workspace", "report", "answer", "billing"]) {
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`functions/${name}/index.ts`, ROOT).href + "?v=hosted-worker-token-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  H.set(name, captured[0]);
}
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

const { setFaults } = faultableClient();

/* Every line any handler writes, for the "never in a log" assertion. */
const LOG = [];
const call = async (fn, body, bearer) => {
  const realError = console.error;
  const realLog = console.log;
  const realWarn = console.warn;
  const realInfo = console.info;
  const sink = (...a) => { LOG.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); };
  console.error = sink; console.log = sink; console.warn = sink; console.info = sink;
  let res;
  try {
    res = await H.get(fn)(new Request(`http://fn/${fn}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      body: JSON.stringify(body ?? {}),
    }));
  } finally {
    console.error = realError; console.log = realLog; console.warn = realWarn; console.info = realInfo;
  }
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 300) }; }
  return { status: res.status, body: parsed };
};

resetSupabaseFake();

const NOW = Date.now();
const DAY_MS = 24 * 3600 * 1000;
const iso = (ms) => new Date(ms).toISOString();

const OWNER_A = "founder-a@example.com";
const MEMBER_A = "teammate-a@example.com";
const OWNER_B = "founder-b@example.org";
const OWNER_C = "founder-c@example.net";
const OWNER_D = "founder-d@example.io";

const wsA = seedWorkspace({ name: "A Co", owner_email: OWNER_A, member_emails: [OWNER_A, MEMBER_A], plan: "founder" });
const wsB = seedWorkspace({ name: "B Co", owner_email: OWNER_B, member_emails: [OWNER_B], plan: "founder" });
const wsC = seedWorkspace({ name: "C Co", owner_email: OWNER_C, member_emails: [OWNER_C], plan: "founder" });
const wsD = seedWorkspace({ name: "D Co", owner_email: OWNER_D, member_emails: [OWNER_D], plan: "founder" });

const CLI_SCOPES = ["workspace:read", "mission:read", "mission:enqueue", "mission:answer", "mission:claim_lease", "mission:abort_lease"];

/* A's other machine credentials: the linked Mac, and an `stsa_` token minted
 * with every CLI scope but NO purpose — the shape every token on the plane had
 * before this lane. Neither may make a machine "hosted". */
const RAW_CLI_A = "stwin_hosted_probe_cli_a_0001";
const RAW_SVC_A = "stsa_hosted_probe_plain_a_0001";
await createClient().from("workspaces").update({ cli_token_hash: await hashCliToken(RAW_CLI_A), cli_token_prefix: "stwin_hosted" }).eq("id", wsA.id);
seedTenantRow("service_tokens", wsA.id, { token_prefix: "stsa_hosted_…", token_hash: await hashServiceToken(RAW_SVC_A), scopes: CLI_SCOPES, expires_at: iso(NOW + 30 * DAY_MS), created_at: iso(NOW - DAY_MS) });
/* An EXPIRED hosted token on A, which the cap must not count. */
seedTenantRow("service_tokens", wsA.id, { token_prefix: "stsa_oldhost…", token_hash: "e".repeat(64), scopes: CLI_SCOPES, expires_at: iso(NOW - DAY_MS), created_at: iso(NOW - 100 * DAY_MS), purpose: "hosted_worker" });
/* B already holds nine unexpired hosted tokens of its own. A's cap is A's. */
for (let i = 0; i < 9; i++) {
  seedTenantRow("service_tokens", wsB.id, { token_prefix: `stsa_b_host${i}…`, token_hash: `${i}`.repeat(64), scopes: CLI_SCOPES, expires_at: iso(NOW + 30 * DAY_MS), created_at: iso(NOW - DAY_MS), purpose: "hosted_worker" });
}

const rowFor = async (raw) => {
  if (!raw) return null;
  const h = await hashServiceToken(raw);
  const r = dump("service_tokens").find((t) => t.token_hash === h);
  return r ? { workspace_id: r.workspace_id, purpose: r.purpose ?? null, scopes: r.scopes, expires_at: r.expires_at, token_prefix: r.token_prefix, token_hash_is_digest: r.token_hash === h } : null;
};
const mintBrief = (r) => ({
  status: r.status,
  ok: r.body?.ok ?? null,
  reason: r.body?.reason ?? null,
  error: r.body?.error ?? null,
  token: typeof r.body?.token === "string" ? r.body.token : null,
  token_prefix: r.body?.token_prefix ?? null,
  expires_at: r.body?.expires_at ?? null,
  scopes: r.body?.scopes ?? null,
  workspace_id: r.body?.workspace_id ?? null,
  keys: r.body ? Object.keys(r.body).sort() : [],
});
const countHosted = (wsId) => dump("service_tokens").filter((t) => t.workspace_id === wsId && t.purpose === "hosted_worker").length;

const out = { wsA: wsA.id, wsB: wsB.id, wsC: wsC.id, wsD: wsD.id, measuredFrom: iso(NOW), cliScopes: CLI_SCOPES };

/* ── the owner mints ────────────────────────────────────────────────────── */
const mDefault = await call("workspace", { action: "mint_hosted_worker_token" }, OWNER_A);
out.mintDefault = { ...mintBrief(mDefault), row: await rowFor(mDefault.body?.token) };
const mWide = await call("workspace", { action: "mint_hosted_worker_token", expires_in_days: 1000 }, OWNER_A);
out.mintClampHigh = { ...mintBrief(mWide), row: await rowFor(mWide.body?.token) };
const mWeek = await call("workspace", { action: "mint_hosted_worker_token", expires_in_days: 7 }, OWNER_A);
out.mintSevenDays = { ...mintBrief(mWeek), row: await rowFor(mWeek.body?.token) };
const mJunk = await call("workspace", { action: "mint_hosted_worker_token", expires_in_days: "soon" }, OWNER_A);
out.mintJunkDays = { ...mintBrief(mJunk), row: await rowFor(mJunk.body?.token) };
/* The raw token appears in the mint reply once, and nowhere on the row. */
out.rawOnRow = dump("service_tokens").some((t) => Object.values(t).some((v) => typeof v === "string" && v === mDefault.body?.token));

const HOSTED_A = mDefault.body?.token || "stsa_no_token_was_minted";

/* ── nobody else mints ──────────────────────────────────────────────────── */
const beforeRefusals = countHosted(wsA.id);
out.mintMember = mintBrief(await call("workspace", { action: "mint_hosted_worker_token" }, MEMBER_A));
out.mintCli = mintBrief(await call("workspace", { action: "mint_hosted_worker_token" }, RAW_CLI_A));
out.mintPlainService = mintBrief(await call("workspace", { action: "mint_hosted_worker_token" }, RAW_SVC_A));
out.mintByHosted = mintBrief(await call("workspace", { action: "mint_hosted_worker_token" }, HOSTED_A));
out.mintOwnerBNamingA = mintBrief(await call("workspace", { action: "mint_hosted_worker_token", workspace_id: wsA.id }, OWNER_B));
out.hostedOnAAfterRefusals = countHosted(wsA.id) - beforeRefusals;

/* ── a hosted token is not wider than the linked Mac ───────────────────── */
out.hostedFounderInstruct = mintBrief(await call("workspace", { action: "founder_instruct", text: "Ship the release today" }, HOSTED_A));
out.hostedRevokeCli = mintBrief(await call("workspace", { action: "revoke_cli_token" }, HOSTED_A));

/* ── the cap ────────────────────────────────────────────────────────────── */
/* A now has 4 unexpired hosted tokens (plus one expired one, not counted).
 * Six more fill the cap of ten; the eleventh is refused. */
out.capFill = [];
for (let i = 0; i < 6; i++) {
  const r = await call("workspace", { action: "mint_hosted_worker_token" }, OWNER_A);
  out.capFill.push(r.status);
}
const beforeEleventh = countHosted(wsA.id);
out.mintEleventh = mintBrief(await call("workspace", { action: "mint_hosted_worker_token" }, OWNER_A));
out.eleventhWroteRows = countHosted(wsA.id) - beforeEleventh;
/* B had nine; its tenth is still allowed — A's count is not B's. */
const mB = await call("workspace", { action: "mint_hosted_worker_token" }, OWNER_B);
out.mintB = { ...mintBrief(mB), row: await rowFor(mB.body?.token) };
/* A failed count is a refusal, never a mint past the cap. */
setFaults([{ table: "service_tokens", op: "select", times: 1 }]);
out.mintCountFails = mintBrief(await call("workspace", { action: "mint_hosted_worker_token" }, OWNER_C));
setFaults([{ table: "service_tokens", op: "insert", times: 1 }]);
out.mintInsertFails = mintBrief(await call("workspace", { action: "mint_hosted_worker_token" }, OWNER_C));
setFaults([]);
out.cHostedAfterFaults = countHosted(wsC.id);

/* ── the credential, not the body and not history, names the machine ──── */
const envOf = (fp) => {
  const r = dump("environments").find((e) => e.machine_fingerprint === fp);
  return r ? { workspace_id: r.workspace_id, hosting: r.hosting ?? null } : null;
};
const pend = (bearer, machine_id, extra = {}) => call("report", { action: "pending", machine_id, machine_label: machine_id.split(":")[0], tools: ["claude-code"], ...extra }, bearer);

const pHosted = await pend(HOSTED_A, "cloud-1:acme/app");
out.pendingHosted = { status: pHosted.status, ok: pHosted.body?.ok ?? null, env: envOf("cloud-1:acme/app") };
const pCli = await pend(RAW_CLI_A, "mac-1:acme/app");
out.pendingCli = { status: pCli.status, env: envOf("mac-1:acme/app") };
const pPlain = await pend(RAW_SVC_A, "svc-1:acme/app");
out.pendingPlainService = { status: pPlain.status, env: envOf("svc-1:acme/app") };
const pClaim = await pend(RAW_CLI_A, "mac-2:acme/app", { hosting: "hosted", hosted: true });
out.pendingCliClaimsHosted = { status: pClaim.status, env: envOf("mac-2:acme/app") };
/* One machine, three polls: CLI, then the hosted token, then CLI again. */
await pend(RAW_CLI_A, "shared-1:acme/app");
out.sharedAfterCli = envOf("shared-1:acme/app");
await pend(HOSTED_A, "shared-1:acme/app");
out.sharedAfterHosted = envOf("shared-1:acme/app");
await pend(RAW_CLI_A, "shared-1:acme/app", { hosting: "hosted" });
out.sharedAfterCliAgain = envOf("shared-1:acme/app");

/* ── the reads that name machines ───────────────────────────────────────── */
const le = await call("workspace", { action: "list_environments" }, OWNER_A);
out.listEnvironments = {
  status: le.status,
  rows: (le.body?.environments || []).map((e) => [e.machine_fingerprint, e.hosting ?? null]).sort(),
};
const wp = await call("workspace", { action: "worker_pulse" }, OWNER_A);
out.workerPulse = {
  status: wp.status,
  live_workers: wp.body?.live_workers ?? null,
  live_hosted_workers: wp.body?.live_hosted_workers ?? null,
  hosted_machines_read: wp.body?.hosted_machines_read ?? null,
  machines_read: wp.body?.machines_read ?? null,
  hosted_worker_tokens: wp.body?.credentials?.hosted_worker_tokens ?? null,
  token_purposes: (wp.body?.credentials?.service_tokens || []).map((t) => t.purpose === undefined ? "(absent)" : t.purpose),
};
const os = await call("workspace", { action: "os" }, OWNER_A);
out.osEnvironments = {
  status: os.status,
  rows: (os.body?.environments || []).map((e) => [e.machine_fingerprint, e.hosting === undefined ? "(absent)" : e.hosting]).sort(),
};

/* ── connection health: C has only a hosted token; D has nothing ───────── */
const mC = await call("workspace", { action: "mint_hosted_worker_token" }, OWNER_C);
const HOSTED_C = mC.body?.token || "stsa_no_token_was_minted_c";
out.mintC = mintBrief(mC);
const chC0 = await call("workspace", { action: "connection_health" }, OWNER_C);
await pend(HOSTED_C, "cloud-c:c/app");
const chC = await call("workspace", { action: "connection_health" }, OWNER_C);
const chD = await call("workspace", { action: "connection_health" }, OWNER_D);
const health = (r) => ({
  status: r.status,
  reason: r.body?.reason ?? null,
  cli_linked: r.body?.workspace?.cli_linked ?? null,
  hosted_worker_linked: r.body?.workspace?.hosted_worker_linked ?? null,
  hosted_workers_online: r.body?.workspace?.hosted_workers_online ?? null,
  worker_online: r.body?.workspace?.worker_online ?? null,
  blocking: (r.body?.workspace?.blocking_failures || []).map((b) => b.id),
  cli_unlinked_message: (r.body?.workspace?.blocking_failures || []).find((b) => b.id === "cli_unlinked")?.message ?? null,
});
out.healthCBeforePoll = health(chC0);
out.healthC = health(chC);
out.healthD = health(chD);
setFaults([{ table: "service_tokens", op: "select", times: 1 }]);
out.healthCTokenReadFails = health(await call("workspace", { action: "connection_health" }, OWNER_C));
setFaults([]);

/* ── the doors that refuse the worker by principal ─────────────────────── */
/* `answer` and `billing` refuse the linked Mac by principal, because the scope
 * they would ask for is one the worker needs elsewhere (`mission:answer` for
 * verify, learnings and settle_approval). A hosted token is a service_token by
 * mode with the same scopes; it must meet the same refusal. */
const missionOf = (id) => {
  const m = dump("missions").find((r) => r.id === id) || {};
  return { status: m.status ?? null, lease_holder: m.lease_holder ?? null };
};
const approvalOf = (id) => {
  const a = dump("approvals").find((r) => r.id === id) || {};
  return { answered: a.answered ?? null, answer: a.answer ?? null, answered_by: a.answered_by ?? null };
};
const leasedMission = (holder) => seedMission(wsA.id, { status: "running", lease_holder: holder, leased_at: iso(NOW) });
const gatedCard = (missionId, question) => seedApproval(wsA.id, { kind: "operational", risk: "high", question, mission_id: missionId });

const mHosted = leasedMission("cloud-1");
const apHosted = gatedCard(mHosted.id, "Push to production?");
const aHosted = await call("answer", { approval_id: apHosted.id, answer: "approve" }, HOSTED_A);
out.answerHosted = { status: aHosted.status, reason: aHosted.body?.reason ?? null, lease_released: aHosted.body?.lease_released ?? null, approval: approvalOf(apHosted.id), mission: missionOf(mHosted.id) };
const aHostedDeny = await call("answer", { approval_id: apHosted.id, answer: "deny" }, HOSTED_A);
out.answerHostedDeny = { status: aHostedDeny.status, reason: aHostedDeny.body?.reason ?? null, approval: approvalOf(apHosted.id) };
const aCli = await call("answer", { approval_id: apHosted.id, answer: "approve" }, RAW_CLI_A);
out.answerCli = { status: aCli.status, reason: aCli.body?.reason ?? null, approval: approvalOf(apHosted.id), mission: missionOf(mHosted.id) };
/* The card was left for them, and the user can still answer it. */
const aOwner = await call("answer", { approval_id: apHosted.id, answer: "approve" }, OWNER_A);
out.answerOwnerAfter = { status: aOwner.status, lease_released: aOwner.body?.lease_released ?? null, approval: approvalOf(apHosted.id), mission: missionOf(mHosted.id) };
/* Control: the refusal is by PURPOSE, not by scope — a purpose-less `stsa_`
 * token carrying `mission:answer` is the documented machine answerer. */
const mPlain = leasedMission("svc-1");
const apPlain = gatedCard(mPlain.id, "Run the migration?");
const aPlain = await call("answer", { approval_id: apPlain.id, answer: "approve" }, RAW_SVC_A);
out.answerPlainService = { status: aPlain.status, reason: aPlain.body?.reason ?? null, approval: approvalOf(apPlain.id) };

const billBrief = (r) => ({ status: r.status, reason: r.body?.reason ?? null, plan: r.body?.plan ?? null, keys: r.body ? Object.keys(r.body).sort() : [] });
out.billingHosted = billBrief(await call("billing", { action: "status" }, HOSTED_A));
out.billingHostedManage = billBrief(await call("billing", { action: "create_checkout" }, HOSTED_A));
out.billingCli = billBrief(await call("billing", { action: "status" }, RAW_CLI_A));
out.billingPlainService = billBrief(await call("billing", { action: "status" }, RAW_SVC_A));

/* A hosted row widened by hand after the mint keeps only the Mac's scopes;
 * the same widened scopes on a purpose-less row are honoured. E is its own
 * company so A's cap is not touched. */
const OWNER_E = "founder-e@example.dev";
const wsE = seedWorkspace({ name: "E Co", owner_email: OWNER_E, member_emails: [OWNER_E], plan: "founder" });
out.wsE = wsE.id;
const WIDE = [...CLI_SCOPES, "case:read", "billing:manage", "integration:use"];
const RAW_WIDE_HOSTED_E = "stsa_hosted_probe_wide_hosted_e_0001";
const RAW_WIDE_PLAIN_E = "stsa_hosted_probe_wide_plain_e_0001";
seedTenantRow("service_tokens", wsE.id, { token_prefix: "stsa_widehst…", token_hash: await hashServiceToken(RAW_WIDE_HOSTED_E), scopes: WIDE, expires_at: iso(NOW + 30 * DAY_MS), created_at: iso(NOW - DAY_MS), purpose: "hosted_worker" });
seedTenantRow("service_tokens", wsE.id, { token_prefix: "stsa_widepln…", token_hash: await hashServiceToken(RAW_WIDE_PLAIN_E), scopes: WIDE, expires_at: iso(NOW + 30 * DAY_MS), created_at: iso(NOW - DAY_MS) });
const cl = (r) => ({ status: r.status, reason: r.body?.reason ?? null });
out.widenedHostedCaseList = cl(await call("workspace", { action: "case_list" }, RAW_WIDE_HOSTED_E));
out.widenedPlainCaseList = cl(await call("workspace", { action: "case_list" }, RAW_WIDE_PLAIN_E));
/* …and the widened hosted row still reaches what the Mac reaches. */
out.widenedHostedOs = cl(await call("workspace", { action: "os" }, RAW_WIDE_HOSTED_E));

/* ── revoke ─────────────────────────────────────────────────────────────── */
const prefixA = mDefault.body?.token_prefix || "stsa_none…";
const plainPrefix = "stsa_hosted_…";
out.revokeByOwnerB = mintBrief(await call("workspace", { action: "revoke_hosted_worker_token", token_prefix: prefixA }, OWNER_B));
out.revokeByMember = mintBrief(await call("workspace", { action: "revoke_hosted_worker_token", token_prefix: prefixA }, MEMBER_A));
out.revokeByCli = mintBrief(await call("workspace", { action: "revoke_hosted_worker_token", token_prefix: prefixA }, RAW_CLI_A));
out.revokeBySelf = mintBrief(await call("workspace", { action: "revoke_hosted_worker_token", token_prefix: prefixA }, HOSTED_A));
out.revokePlainPrefix = mintBrief(await call("workspace", { action: "revoke_hosted_worker_token", token_prefix: plainPrefix }, OWNER_A));
out.plainStillThere = dump("service_tokens").some((t) => t.token_prefix === plainPrefix && t.workspace_id === wsA.id);
out.aRowStillThereBeforeRevoke = Boolean(await rowFor(HOSTED_A));
const preRevokeReport = await call("report", { action: "status" }, HOSTED_A);
out.reportBeforeRevoke = { status: preRevokeReport.status };
const rv = await call("workspace", { action: "revoke_hosted_worker_token", token_prefix: prefixA }, OWNER_A);
out.revokeOwner = { status: rv.status, ok: rv.body?.ok ?? null, revoked: rv.body?.revoked ?? null, reason: rv.body?.reason ?? null };
out.aRowAfterRevoke = await rowFor(HOSTED_A);
const postRevoke = await call("report", { action: "pending", machine_id: "cloud-1:acme/app" }, HOSTED_A);
out.reportAfterRevoke = { status: postRevoke.status, error: postRevoke.body?.error ?? null };
out.revokedAt = iso(Date.now());
out.revokeAgain = mintBrief(await call("workspace", { action: "revoke_hosted_worker_token", token_prefix: prefixA }, OWNER_A));
out.revokeNoPrefix = mintBrief(await call("workspace", { action: "revoke_hosted_worker_token" }, OWNER_A));
/* The revoked token no longer counts against the cap: A was at ten. */
out.mintAfterRevoke = mintBrief(await call("workspace", { action: "mint_hosted_worker_token" }, OWNER_A));

/* ── the log ────────────────────────────────────────────────────────────── */
const raws = [mDefault, mWide, mWeek, mJunk, mB, mC, { body: { token: out.mintAfterRevoke.token } }].map((r) => r.body?.token).filter(Boolean);
out.rawTokensMinted = raws.length;
out.logLines = LOG.length;
out.rawTokenInLog = LOG.some((line) => raws.some((raw) => line.includes(raw)));

console.log(JSON.stringify(out));

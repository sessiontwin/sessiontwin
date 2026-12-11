/**
 * IS A GITHUB SIGN-IN FINISHED ONCE, BY THE OWNER WHO STARTED IT — AND IS
 * THE TOKEN KEPT NOWHERE?
 *
 * Drives the REAL `workspace/index.ts` handler (Deno.serve intercepted, the
 * way `workspace-handler-device-code-probe.mjs` beside it does) through
 * `github_oauth_status` → `github_oauth_start` → `github_oauth_callback`, and
 * through every refusal: env unset, a member, a machine credential, no
 * credential, a state nobody minted, a malformed state, another company's
 * owner holding this company's state, a replay, an expired state, a state
 * bound to another user id, a code GitHub refuses, too many open sign-ins, and
 * a table that cannot be written or read.
 *
 * GITHUB IS A FAKE, AND SAYS SO. `globalThis.fetch` is replaced with a stand-in
 * for exactly three GitHub endpoints — the code exchange, `/user/repos`, and
 * the token revoke — and anything else throws. Every call is recorded, so the
 * suite can assert that a refused state never reached GitHub at all.
 *
 * No RPC is involved: the handler's only writes are PostgREST calls the shared
 * fake already implements (`insert`, a conditional `update` with
 * eq/is/gte + `select`, a `delete` with `or`). What the fake cannot prove —
 * the UNIQUE and CHECK constraints, RLS, two UPDATEs racing under a real row
 * lock — is a real cluster's job (`npm run check:migrations`), not this file's.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-github-oauth-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, createClient, dump } from "./supabase-fake.js";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { hashOAuthState, GITHUB_OAUTH_MAX_LIVE_STATES } from "../../../supabase/functions/_shared/github-oauth-edge.ts";
import { TENANT_TABLES } from "../../../supabase/functions/_shared/isolation-assert.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

/* ── the fake GitHub ────────────────────────────────────────────────────── */

const CLIENT_ID = "Iv1.probeclientid";
const CLIENT_SECRET = "probe-client-secret-value";
const GOOD_CODE = "goodcode0123456789ab";
const BAD_CODE = "badcode00123456789ab";
const ISSUED_TOKEN = "gho_" + "P".repeat(36);
const githubCalls = [];

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  const method = String(init.method || "GET").toUpperCase();
  githubCalls.push({ url, method });
  if (url === "https://github.com/login/oauth/access_token" && method === "POST") {
    const form = new URLSearchParams(String(init.body || ""));
    const credsOk = form.get("client_id") === CLIENT_ID && form.get("client_secret") === CLIENT_SECRET;
    const body = credsOk && form.get("code") === GOOD_CODE
      ? { access_token: ISSUED_TOKEN, scope: "repo", token_type: "bearer" }
      : { error: "bad_verification_code", error_description: "PROSE THAT MUST NOT BE RELAYED" };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url.startsWith("https://api.github.com/user/repos?") && method === "GET") {
    const auth = new Headers(init.headers).get("authorization");
    if (auth !== `Bearer ${ISSUED_TOKEN}`) return new Response("{}", { status: 401 });
    return new Response(JSON.stringify([
      { full_name: "maya/company-app", default_branch: "main", private: true, pushed_at: "2026-09-26T10:00:00Z" },
      { full_name: "maya/site", default_branch: "trunk", private: false, pushed_at: "2026-09-20T10:00:00Z" },
    ]), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url === `https://api.github.com/applications/${CLIENT_ID}/grant` && method === "DELETE") {
    const auth = new Headers(init.headers).get("authorization");
    const sent = JSON.parse(String(init.body || "{}"));
    const ok = auth === `Basic ${btoa(`${CLIENT_ID}:${CLIENT_SECRET}`)}` && sent.access_token === ISSUED_TOKEN;
    return new Response(null, { status: ok ? 204 : 422 });
  }
  throw new Error(`github-oauth-probe: unexpected fetch — ${method} ${url}`);
};
const exchangeCalls = () => githubCalls.filter((c) => c.url.startsWith("https://github.com/login/oauth/access_token")).length;

/* ── fault injection on the one table this flow owns ────────────────────── */

const sr = createClient();
const baseFrom = sr.from;
let fault = null; // "write" (insert and update) | "update" | null
sr.from = (name) => {
  const b = baseFrom(name);
  if (name !== "github_oauth_states" || !fault) return b;
  const failing = { data: null, error: { message: `probe: injected ${fault} failure`, code: "XX000" } };
  if (fault === "write") b.insert = () => ({ then: (ok, bad) => Promise.resolve(failing).then(ok, bad) });
  if (fault === "update" || fault === "write") {
    b.update = () => {
      const chain = { eq: () => chain, is: () => chain, gte: () => chain, select: () => chain,
        then: (ok, bad) => Promise.resolve(failing).then(ok, bad) };
      return chain;
    };
  }
  return b;
};

/* ── the real handler ───────────────────────────────────────────────────── */

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=github-oauth-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SITE_URL", "https://sessiontwin.example/login");
Deno.env.delete("GITHUB_CLIENT_ID");
Deno.env.delete("GITHUB_CLIENT_SECRET");

const OWNER = "founder@example.com";
const MEMBER = "teammate@example.com";
const OTHER_OWNER = "other@example.com";
const RAW_CLI_TOKEN = "stwin_github_oauth_probe_machine";

resetSupabaseFake();
const ws = seedWorkspace({ name: "Probe Co", owner_email: OWNER, member_emails: [OWNER, MEMBER], plan: "founder" });
const other = seedWorkspace({ name: "Other Co", owner_email: OTHER_OWNER, member_emails: [OTHER_OWNER], plan: "founder" });
await sr.from("workspaces").update({ cli_token_hash: await hashCliToken(RAW_CLI_TOKEN) }).eq("id", ws.id);

const call = async (body, bearer) => {
  const headers = { "content-type": "application/json" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
  }));
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = null; }
  return { status: res.status, body: parsed, text };
};

const shape = (r) => ({
  status: r.status,
  reason: r.body?.reason ?? null,
  error: r.body?.error ?? null,
  ok: r.body?.ok ?? null,
  tokenInResponse: r.text.includes(ISSUED_TOKEN),
  secretInResponse: r.text.includes(CLIENT_SECRET),
  githubProseRelayed: r.text.includes("PROSE THAT MUST NOT BE RELAYED"),
});

const stateRow = async (state) => {
  const h = await hashOAuthState(state);
  return dump("github_oauth_states").find((r) => r.state_hash === h) || null;
};

const start = (bearer = OWNER, wsId = ws.id) => call({ action: "github_oauth_start", workspace_id: wsId }, bearer);
const finish = (state, code, bearer = OWNER, wsId = ws.id) =>
  call({ action: "github_oauth_callback", workspace_id: wsId, state, code }, bearer);

const results = {};

/* 1. ENV UNSET — a named refusal everywhere, and GitHub is never asked. */
results.unset = {
  status: { ...shape(await call({ action: "github_oauth_status", workspace_id: ws.id }, OWNER)) },
  start: shape(await start()),
  callback: shape(await finish("stgh_" + "a".repeat(64), GOOD_CODE)),
  githubCalls: githubCalls.length,
};
{
  const r = await call({ action: "github_oauth_status", workspace_id: ws.id }, OWNER);
  results.unset.status.configured = r.body?.configured ?? null;
}
Deno.env.set("GITHUB_CLIENT_ID", CLIENT_ID);
results.halfSet = { start: shape(await start()) };
Deno.env.set("GITHUB_CLIENT_SECRET", "   ");
results.blankSecret = { start: shape(await start()) };
Deno.env.set("GITHUB_CLIENT_SECRET", CLIENT_SECRET);

/* 2. CONFIGURED — status says so, and names the scope and the callback. */
{
  const r = await call({ action: "github_oauth_status", workspace_id: ws.id }, OWNER);
  results.status = { ...shape(r), configured: r.body?.configured ?? null, scopes: r.body?.scopes ?? null,
    redirect_uri: r.body?.redirect_uri ?? null };
}

/* 3. WHO MAY START. */
results.memberStart = shape(await start(MEMBER));
results.cliStart = shape(await start(RAW_CLI_TOKEN));
results.anonStart = shape(await start(null));
results.statesAfterRefusedStarts = dump("github_oauth_states").length;

/* 4. THE OWNER STARTS. */
const s1 = await start();
const STATE_1 = String(s1.body?.state || "");
{
  const u = (() => { try { return new URL(String(s1.body?.auth_url || "")); } catch { return null; } })();
  const row = await stateRow(STATE_1);
  results.ownerStart = {
    ...shape(s1),
    host: u?.host ?? null,
    path: u?.pathname ?? null,
    client_id: u?.searchParams.get("client_id") ?? null,
    redirect_uri: u?.searchParams.get("redirect_uri") ?? null,
    scope: u?.searchParams.get("scope") ?? null,
    stateInUrlIsReturnedState: u?.searchParams.get("state") === STATE_1 && STATE_1.length > 0,
    stateShape: /^stgh_[0-9a-f]{64}$/.test(STATE_1),
    expires_in: s1.body?.expires_in ?? null,
    rowStored: Boolean(row),
    rowWorkspace: row?.workspace_id === ws.id,
    rowActor: row?.actor ?? null,
    rowUserId: row?.user_id ?? null,
    rowTtlSeconds: row ? Math.round((Date.parse(row.expires_at) - Date.now()) / 1000) : null,
    rawStateStored: JSON.stringify(dump("github_oauth_states")).includes(STATE_1),
    secretInAuthUrl: String(s1.body?.auth_url || "").includes(CLIENT_SECRET),
  };
}

/* 5. STATES THAT ARE NOT THIS ONE — refused before GitHub is asked. */
{
  const before = exchangeCalls();
  results.mismatch = shape(await finish("stgh_" + "0".repeat(64), GOOD_CODE));
  results.malformed = shape(await finish("not-a-state", GOOD_CODE));
  results.noCode = shape(await finish(STATE_1, ""));
  results.memberCallback = shape(await finish(STATE_1, GOOD_CODE, MEMBER));
  results.cliCallback = shape(await finish(STATE_1, GOOD_CODE, RAW_CLI_TOKEN));
  results.otherOwnerCallback = shape(await finish(STATE_1, GOOD_CODE, OTHER_OWNER, other.id));
  results.otherOwnerCallbackNamingThisCompany = shape(await finish(STATE_1, GOOD_CODE, OTHER_OWNER, ws.id));
  results.exchangesDuringRefusals = exchangeCalls() - before;
  results.stateStillUsableAfterRefusals = (await stateRow(STATE_1))?.consumed_at == null;
}

/* 6. THE OWNER FINISHES — the list comes back; the token goes nowhere. */
{
  const before = githubCalls.length;
  const r = await finish(STATE_1, GOOD_CODE);
  const everyRow = JSON.stringify([...TENANT_TABLES, "workspaces", "device_pairings"].map((t) => dump(t)));
  const calls = githubCalls.slice(before);
  results.ownerCallback = {
    ...shape(r),
    repos: Array.isArray(r.body?.repos) ? r.body.repos.map((x) => x.full_name) : null,
    token_stored: r.body?.token_stored ?? null,
    token_revoked: r.body?.token_revoked ?? null,
    grant_revoked: r.body?.grant_revoked ?? null,
    scopes_granted: r.body?.scopes_granted ?? null,
    tokenInAnyRow: everyRow.includes(ISSUED_TOKEN),
    stateConsumed: (await stateRow(STATE_1))?.consumed_at != null,
    githubSequence: calls.map((c) => `${c.method} ${c.url.split("?")[0]}`),
    repositoriesRegistered: dump("repositories").length,
  };
}

/* 7. REPLAY — the same state and code again. */
{
  const before = exchangeCalls();
  results.replay = { ...shape(await finish(STATE_1, GOOD_CODE)), exchanges: exchangeCalls() - before };
}

/* 8. EXPIRED. */
{
  const s = await start();
  const st = String(s.body?.state || "");
  const row = await stateRow(st);
  await sr.from("github_oauth_states").update({ expires_at: new Date(Date.now() - 1000).toISOString() })
    .eq("workspace_id", ws.id).eq("id", row.id);
  const before = exchangeCalls();
  results.expired = { ...shape(await finish(st, GOOD_CODE)), exchanges: exchangeCalls() - before };
}

/* 9. BOUND TO A DIFFERENT USER ID — the same address, another account. */
{
  const s = await start();
  const st = String(s.body?.state || "");
  const row = await stateRow(st);
  await sr.from("github_oauth_states").update({ user_id: "u-someone-else" })
    .eq("workspace_id", ws.id).eq("id", row.id);
  const before = exchangeCalls();
  results.notYours = { ...shape(await finish(st, GOOD_CODE)), exchanges: exchangeCalls() - before };
}

/* 10. A CODE GITHUB REFUSES — named, prose not relayed, and the state is spent. */
{
  const s = await start();
  const st = String(s.body?.state || "");
  results.badCode = shape(await finish(st, BAD_CODE));
  results.badCode.stateSpent = (await stateRow(st))?.consumed_at != null;
  results.badCodeRetry = shape(await finish(st, GOOD_CODE));
}

/* 11. TOO MANY OPEN SIGN-INS — in the other company, so the count is clean. */
{
  const statuses = [];
  for (let i = 0; i < GITHUB_OAUTH_MAX_LIVE_STATES; i += 1) statuses.push((await start(OTHER_OWNER, other.id)).status);
  results.busy = { firstStatuses: statuses, next: shape(await start(OTHER_OWNER, other.id)) };
  // Expired ones stop counting, and the next start RECYCLES one instead of adding a row.
  for (const r of dump("github_oauth_states").filter((x) => x.workspace_id === other.id)) {
    await sr.from("github_oauth_states").update({ expires_at: new Date(Date.now() - 1000).toISOString() })
      .eq("workspace_id", other.id).eq("id", r.id);
  }
  const again = await start(OTHER_OWNER, other.id);
  results.busy.afterExpiry = shape(again);
  results.busy.otherRowsAfterRecycle = dump("github_oauth_states").filter((x) => x.workspace_id === other.id).length;
  results.busy.recycledRowHoldsNewState = Boolean(await stateRow(String(again.body?.state || "")));
  results.busy.recycledRowIsLive = (await stateRow(String(again.body?.state || "")))?.consumed_at == null;
}

/* 12. THE TABLE FAILS. */
fault = "write";
results.writeFailed = shape(await start());
fault = null;
{
  const s = await start();
  const st = String(s.body?.state || "");
  fault = "update";
  results.readFailed = shape(await finish(st, GOOD_CODE));
  fault = null;
}

globalThis.fetch = realFetch;
console.log(JSON.stringify(results));

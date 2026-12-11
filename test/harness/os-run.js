/**
 * Company OS workspace action — real function, fake backend.
 * Uses CLI report ingest (no Claude credits) then workspace os rollup.
 *   deno run -A test/harness/os-run.js
 */
import { registerFunction, reset, setUser, rules, seedWorkspace } from "./base44-fake.js";

const ROOT = new URL("../../", import.meta.url);
for await (const f of Deno.readDir(new URL("base44/entities/", ROOT))) {
  if (!f.name.endsWith(".json")) continue;
  rules.set(f.name.replace(".json", ""), JSON.parse(await Deno.readTextFile(new URL(`base44/entities/${f.name}`, ROOT))).rls ?? {});
}

const H = new Map();
const real = Deno.serve;
for (const n of ["workspace", "report"]) {
  const c = [];
  Deno.serve = (h) => { c.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`base44/functions/${n}/entry.js`, ROOT).href + `?v=os-${n}`);
  Deno.serve = real;
  H.set(n, c[0]);
  registerFunction(n, c[0]);
}

const ALICE = { email: "alice@example.com", id: "u1", role: "user", full_name: "Alice" };
setUser(ALICE);
reset();
Deno.env.set("STWIN_SIGNING_JWK", JSON.stringify(await crypto.subtle.exportKey("jwk", (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])).privateKey)));
Deno.env.set("ALLOW_OPEN_INTERNAL", "1");
Deno.env.set("GIT_TOKEN_ENCRYPTION_SECRET", Deno.env.get("GIT_TOKEN_ENCRYPTION_SECRET") ?? "harness-git-token-secret");
Deno.env.set("NODE_ENV", Deno.env.get("NODE_ENV") ?? "test");

const wsId = seedWorkspace(ALICE);
const call = async (n, b, u = ALICE, extraHeaders = {}) => {
  const r = await H.get(n)(new Request(`http://fn/${n}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-user": JSON.stringify(u),
      ...extraHeaders,
    },
    body: JSON.stringify(b),
  }));
  return { status: r.status, body: await r.json() };
};

let bad = 0;
const ck = (l, ok, d = "") => { console.log(`  ${ok ? "✓" : "✗"} ${l}${d ? ` — ${d}` : ""}`); if (!ok) bad++; };

console.log("\n── CLI ingest → workspace os ───────────────────────────────");
const tok = await call("workspace", { action: "create_cli_token", workspace_id: wsId });
ck("CLI token minted", tok.body.ok === true && tok.body.token, tok.body.error ?? "");
const auth = { authorization: `Bearer ${tok.body.token}` };

const start = await call("report", {
  action: "start",
  goal: "OS harness mission",
  workspace_id: wsId,
  executor: "cli://claude-code",
}, null, auth);
ck("CLI mission started", start.body.ok === true, start.body.error ?? "");
const mid = start.body.mission_id;

await call("report", {
  action: "step",
  mission_id: mid,
  kind: "verify",
  title: "Verification passed",
  payload: {
    runtime_snapshot: {
      schema: "stwin.report.v1",
      verified: true,
      summary: "OS harness · VERIFIED",
      unattended_hours: 2.5,
      citations: { ledger_events: 42 },
    },
  },
}, null, auth);

const closed = await call("report", {
  action: "close",
  mission_id: mid,
  passed: true,
  summary: "Harness completed",
  runtime_snapshot: {
    schema: "stwin.report.v1",
    verified: true,
    summary: "OS harness · VERIFIED",
    unattended_hours: 2.5,
    citations: { ledger_events: 42 },
  },
}, null, auth);
ck("CLI mission closed", closed.body.ok === true, closed.body.error ?? "");

const os = await call("workspace", { action: "os", workspace_id: wsId });
ck("os ok", os.body.ok === true, os.body.error ?? "");
ck("brief headline", Boolean(os.body.brief?.headline?.primary));
ck("team from executor", (os.body.team?.length ?? 0) >= 1);
ck("mission cards", (os.body.missions?.length ?? 0) >= 1);
// CLI close without a ledger head is recorded UNBOUND — hours must NOT become
// "verified" (THE-COMPANY §38). The harness used to assert 2.5 here and sold a lie.
ck(
  "unbound close withholds verified hours",
  os.body.brief?.stats?.verified_hours == null
    && os.body.brief?.stats?.verified_hours_withheld_ungraded === 1,
  JSON.stringify(os.body.brief?.stats ?? {}),
);
ck("data_limits cap", os.body.data_limits?.missions_cap === 80);

const founder = await call("workspace", {
  action: "founder_query",
  workspace_id: wsId,
  query: "Which company should I focus on?",
});
ck("founder_query company", /Workspace/i.test(founder.body.answer ?? ""));

const detail = await call("workspace", { action: "mission_detail", workspace_id: wsId, mission_id: mid });
ck("mission_detail steps", (detail.body.steps?.length ?? 0) >= 1);

console.log(`\n${bad ? "FAILED" : "ALL PASSED"} — workspace OS actions (${bad} failures)\n`);
Deno.exit(bad ? 1 : 0);

/**
 * Session A EXIT — real workspace handler, fake backend.
 *
 * A machine principal can advance in-scope. It cannot mint tokens. It cannot
 * drive another tenant's mission. Heartbeat (no mission_id) only invokes
 * advance for this workspace's missions.
 *
 *   deno run -A test/harness/machine-advance-run.js
 */
import { registerFunction, reset, setUser, rules, seedWorkspace, dump } from "./base44-fake.js";

const ROOT = new URL("../../", import.meta.url);
for await (const f of Deno.readDir(new URL("base44/entities/", ROOT))) {
  if (!f.name.endsWith(".json")) continue;
  rules.set(
    f.name.replace(".json", ""),
    JSON.parse(await Deno.readTextFile(new URL(`base44/entities/${f.name}`, ROOT))).rls ?? {},
  );
}

const H = new Map();
const real = Deno.serve;
{
  const c = [];
  Deno.serve = (h) => { c.push(h); return { finished: Promise.resolve() }; };
  await import(new URL("base44/functions/workspace/entry.js", ROOT).href + "?v=machine-advance");
  Deno.serve = real;
  H.set("workspace", c[0]);
  registerFunction("workspace", c[0]);
}

const advanceCalls = [];
registerFunction("advance", async (req) => {
  const body = await req.json().catch(() => ({}));
  advanceCalls.push(body);
  return Response.json({
    ok: true,
    advanced: [{ mission: body.mission_id, skipped: "harness-stub" }],
  });
});

const ALICE = { email: "alice@acme.test", id: "u-alice", role: "user", full_name: "Alice" };
const BOB = { email: "bob@rival.test", id: "u-bob", role: "user", full_name: "Bob" };
setUser(ALICE);
reset();
Deno.env.set("ALLOW_OPEN_INTERNAL", "1");
Deno.env.set("NODE_ENV", "test");

const aliceWs = seedWorkspace(ALICE);
setUser(BOB);
const bobWs = seedWorkspace(BOB);
setUser(ALICE);

const { createClient } = await import("./base44-fake.js");
const sr = createClient().asServiceRole;

const aliceMission = await sr.entities.Mission.create({
  workspace_id: aliceWs,
  status: "running",
  source: "cloud",
  goal: "alice work",
});
const bobMission = await sr.entities.Mission.create({
  workspace_id: bobWs,
  status: "running",
  source: "cloud",
  goal: "bob secret",
});

const call = async (b, extraHeaders = {}, user = ALICE) => {
  const r = await H.get("workspace")(new Request("http://fn/workspace", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-user": JSON.stringify(user),
      ...extraHeaders,
    },
    body: JSON.stringify(b),
  }));
  return { status: r.status, body: await r.json() };
};

let bad = 0;
const ck = (l, ok, d = "") => {
  console.log(`  ${ok ? "✓" : "✗"} ${l}${d ? ` — ${d}` : ""}`);
  if (!ok) bad++;
};

console.log("\n── Session A · machine advance door ────────────────────────");

const minted = await call({
  action: "create_service_token",
  workspace_id: aliceWs,
  name: "heartbeat",
});
ck("human mints a service token", minted.body.ok === true && String(minted.body.token || "").startsWith("stsa_"), minted.body.error ?? "");
const saAuth = { authorization: `Bearer ${minted.body.token}` };

advanceCalls.length = 0;
const inScope = await call({
  action: "advance",
  workspace_id: aliceWs,
  mission_id: aliceMission.id,
}, saAuth, null);
ck("machine can advance in-scope", inScope.status === 200 && inScope.body.ok === true, JSON.stringify(inScope.body).slice(0, 180));
ck("audit names the service_account principal", inScope.body.audit?.principal === "service_account");
ck("advance was invoked for Alice's mission", advanceCalls.some((c) => c.mission_id === aliceMission.id));

const tokenRow = dump("ServiceAccountToken")[0];
ck("successful advance stamps last_outcome ok", tokenRow?.last_outcome === "ok", tokenRow?.last_outcome ?? "none");

const mintAsMachine = await call({
  action: "create_service_token",
  workspace_id: aliceWs,
  name: "stolen",
}, saAuth, null);
ck("machine cannot mint tokens",
  mintAsMachine.status === 403 && mintAsMachine.body.reason === "action_not_available_to_machine_principal",
  `${mintAsMachine.status} ${mintAsMachine.body.reason || mintAsMachine.body.error || ""}`);

const crossWs = await call({
  action: "advance",
  workspace_id: bobWs,
  mission_id: bobMission.id,
}, saAuth, null);
ck("machine aimed at another workspace is 404, not a confirmation",
  crossWs.status === 404,
  `${crossWs.status} ${JSON.stringify(crossWs.body).slice(0, 120)}`);

advanceCalls.length = 0;
const crossMission = await call({
  action: "advance",
  workspace_id: aliceWs,
  mission_id: bobMission.id,
}, saAuth, null);
ck("machine aimed at another tenant's mission is mission-not-found",
  crossMission.status === 404 && crossMission.body.reason === "cross_tenant",
  `${crossMission.status} ${JSON.stringify(crossMission.body).slice(0, 160)}`);
ck("cross-tenant did not invoke advance", advanceCalls.length === 0, String(advanceCalls.length));

advanceCalls.length = 0;
const beat = await call({
  action: "advance",
  workspace_id: aliceWs,
}, saAuth, null);
ck("machine heartbeat (no mission_id) is ok", beat.status === 200 && beat.body.heartbeat === true, JSON.stringify(beat.body).slice(0, 180));
ck("heartbeat only advanced Alice's mission",
  advanceCalls.length === 1 && advanceCalls[0].mission_id === aliceMission.id,
  JSON.stringify(advanceCalls.map((c) => c.mission_id)));
ck("heartbeat did not touch Bob's mission",
  !advanceCalls.some((c) => c.mission_id === bobMission.id));

const humanNoId = await call({ action: "advance", workspace_id: aliceWs });
ck("a human without mission_id still needs mission_id",
  humanNoId.status === 400 && /mission_id/.test(humanNoId.body.error || ""),
  `${humanNoId.status} ${humanNoId.body.error || ""}`);

console.log(`\n${bad ? "FAILED" : "ALL PASSED"} — machine advance door (${bad} failures)\n`);
Deno.exit(bad ? 1 : 0);

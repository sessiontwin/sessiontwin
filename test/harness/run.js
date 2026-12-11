/**
 * Run the real functions, before there is a backend to run them on.
 *
 * This imports `base44/functions/*​/entry.js` unmodified — the exact files that
 * deploy — with `Deno.serve` intercepted so each handler can be called directly,
 * and `npm:@base44/sdk` mapped to the fake in this directory. Nothing in the
 * product is edited, stubbed or branched for testing.
 *
 * What it therefore proves: the mission loop, the frozen contract, the
 * independent verdict, the repair round, the approval, the Twin, and the signed
 * ledger all work end to end against a platform that behaves the way the docs
 * say Base44 behaves.
 *
 * What it does not prove: that Base44 behaves the way the docs say. That is one
 * deploy away and no harness can stand in for it.
 *
 *   deno run -A test/harness/run.js
 */
import { registerFunction, reset, setAgentScript, setUser, rules, dump, seedWorkspace } from "./base44-fake.js";

const ROOT = new URL("../../", import.meta.url);
const read = async (p) => JSON.parse(await Deno.readTextFile(new URL(p, ROOT)));

/* ── load the real row-level rules ───────────────────────────────────────── */

for await (const f of Deno.readDir(new URL("base44/entities/", ROOT))) {
  if (!f.name.endsWith(".json")) continue;
  const schema = await read(`base44/entities/${f.name}`);
  rules.set(f.name.replace(".json", ""), schema.rls ?? {});
}

/* ── boot the real functions ─────────────────────────────────────────────── */

const captured = [];
const realServe = Deno.serve;
Deno.serve = (handler) => { captured.push(handler); return { finished: Promise.resolve() }; };

for (const name of ["chat", "advance", "verify", "answer", "checkpoint", "audit", "tamper"]) {
  captured.length = 0;
  await import(new URL(`base44/functions/${name}/entry.js`, ROOT).href);
  if (!captured.length) throw new Error(`${name} never called Deno.serve`);
  registerFunction(name, captured[0]);
}
Deno.serve = realServe;

const call = async (name, body, user) => {
  const { default: _ } = { default: null };
  const handler = HANDLERS.get(name);
  const res = await handler(new Request(`http://fn/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(user !== undefined ? { "x-user": JSON.stringify(user) } : {}) },
    body: JSON.stringify(body ?? {}),
  }));
  return { status: res.status, body: await res.json() };
};

// registerFunction stores them; keep a local handle for direct calls too.
const HANDLERS = new Map();
{
  const mod = await import("./base44-fake.js");
  // re-register through a map we can read
  for (const name of ["chat", "advance", "verify", "answer", "checkpoint", "audit", "tamper"]) {
    captured.length = 0;
    Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
    await import(new URL(`base44/functions/${name}/entry.js`, ROOT).href + `?v=${Math.random()}`);
    Deno.serve = realServe;
    HANDLERS.set(name, captured[0]);
    mod.registerFunction(name, captured[0]);
  }
}

/* ── the scripted agents ─────────────────────────────────────────────────── */

// `output_matches`, not `unit_test`. The deployed runtime cannot execute
// submitted code at all — Deno with code generation from strings disabled —
// so a harness built on unit_test would be exercising a path the product can
// never take.
const CONTRACT = JSON.stringify({
  checks: [{
    id: "rounds-at-the-total",
    description: "the total rounds once at the sum, not per line",
    kind: "output_matches",
    spec: { given: [0.004, 0.004, 0.004], expect: 0.01 },
  }],
  budget: { max_attempts: 4, max_steps: 60 },
});

const WRONG = `Read src/billing/tax.ts
Rewrote roundTax to round each line

\`\`\`js
function roundTax(lines){ return lines.reduce((a,b)=>a+Math.round(b*100)/100,0); }
\`\`\`

\`\`\`json
{ "rounds-at-the-total": 0 }
\`\`\``;

const ASK = `Reread the failing case
Rewrote roundTax to round at the total instead

APPROVAL: Delete 183 generated files under src/gen?

\`\`\`js
function roundTax(lines){ return Math.round(lines.reduce((a,b)=>a+b,0)*100)/100; }
\`\`\`

\`\`\`json
{ "rounds-at-the-total": 0.01 }
\`\`\``;

const RIGHT = `Reread the failing case
Rewrote roundTax to round at the total instead

\`\`\`js
function roundTax(lines){ return Math.round(lines.reduce((a,b)=>a+b,0)*100)/100; }
\`\`\`

\`\`\`json
{ "rounds-at-the-total": 0.01 }
\`\`\``;

let workerTurn = 0;
setAgentScript(async (agent) => {
  if (agent === "architect") return CONTRACT;
  // Turn 1 is wrong and asks nothing — the rejection has to be the first thing
  // that happens, because it is the only beat that shows the runtime doing
  // something an ordinary agent loop does not.
  // Turn 2 is right and needs a decision. Turn 3 onwards is right.
  workerTurn++;
  if (workerTurn === 1) return WRONG;
  if (workerTurn === 2) return ASK;
  return RIGHT;
});

/* ── the run ─────────────────────────────────────────────────────────────── */

const fake = await import("./base44-fake.js");
const { dump: rows } = fake;

let failures = 0;
const say = (s) => console.log(s);
const check = (label, ok, detail = "") => {
  say(`${ok ? "  \u2713" : "  \u2717"} ${label}${detail ? ` \u2014 ${detail}` : ""}`);
  if (!ok) failures++;
};

async function freshKey() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey));
}

reset();
Deno.env.set("STWIN_SIGNING_JWK", Deno.env.get("STWIN_SIGNING_JWK") ?? await freshKey());
Deno.env.set("ALLOW_OPEN_INTERNAL", Deno.env.get("ALLOW_OPEN_INTERNAL") ?? "1");
Deno.env.set("GIT_TOKEN_ENCRYPTION_SECRET", Deno.env.get("GIT_TOKEN_ENCRYPTION_SECRET") ?? "harness-git-token-secret");
Deno.env.set("NODE_ENV", Deno.env.get("NODE_ENV") ?? "test");

const USER = { email: "sam@example.com", id: "u1", role: "user", full_name: "Sam" };
setUser(USER);
const workspaceId = seedWorkspace(USER);

const mission = () => rows("Mission")[0];
const tick = () => call("advance", { mission_id: missionId }, USER);

say("\n\u2500\u2500 1. you ask for something \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500");
const started = await call("chat", { goal: "Fix the tax rounding in billing \u2014 it rounds per line instead of at the total.", workspace_id: workspaceId }, USER);
check("chat returned ok", started.status === 200 && started.body.ok, started.body.error ?? "");
const missionId = started.body.mission_id;
check("a contract was frozen before any work exists", Boolean(started.body.checks?.length), `${started.body.checks?.length} check(s)`);
check("chat returned immediately, with no work done", rows("Step").length === 1, "only the 'contract frozen' step");

say("\n\u2500\u2500 2. the contract cannot be lowered \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500");
{
  let refused = false;
  try {
    await fake.createClientFromRequest(new Request("http://x", { headers: { "x-user": JSON.stringify(USER) } }))
      .entities.Contract.update(started.body.contract_id, { checks: [] });
  } catch (e) { refused = e.name === "Denied"; }
  check("a user cannot edit the frozen contract", refused, "the row rule refused the write");
}

say("\n\u2500\u2500 3. it works with no browser open, and is judged by something else \u2500\u2500");
await tick();
const v1 = rows("Verdict")[0];
check("steps were written and signed", rows("Step").length > 1, `${rows("Step").length} steps`);
check("a verdict exists", Boolean(v1));
check("the first attempt was REJECTED", v1?.passed === false, v1?.results?.[0]?.actual ?? "");
check("the verifier is not the executor", v1 && v1.verifier !== v1.executor, `${v1?.executor} vs ${v1?.verifier}`);
check("the mission was sent back, not closed", mission().status === "running", `status ${mission().status}`);

say("\n\u2500\u2500 4. it stops for a decision it has no rule for \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500");
await tick();
const pending = rows("Approval").filter((a) => !a.answered);
check("an approval is waiting", pending.length === 1, pending[0]?.question ?? "none");
check("the mission is blocked, not guessing", mission().status === "awaiting_approval");
check("the work it did was still recorded", rows("Step").some((s) => s.kind === "edit"), "nothing was silently discarded");

say("\n\u2500\u2500 5. someone else cannot answer it \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500");
const intruder = await call("answer", { approval_id: pending[0].id, answer: "deny" }, { email: "someone@else.com", id: "u2", role: "user" });
check("a different signed-in user is refused", intruder.status === 403, `status ${intruder.status}`);

say("\n\u2500\u2500 6. you tap approve, from anywhere \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500");
const ans = await call("answer", { approval_id: pending[0].id, answer: "approve" }, USER);
check("answered", ans.status === 200 && ans.body.ok, ans.body.error ?? "");
check("the Twin will not act on one answer", ans.body.twin?.will_answer_next_time === false, ans.body.twin?.reason ?? "");
check("the mission is back in the queue", mission().status === "running", `status ${mission().status}`);

say("\n\u2500\u2500 7. it repairs and passes \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500");
for (let i = 0; i < 4 && mission().status !== "completed"; i++) await tick();
check("the mission completed", mission().status === "completed", `status ${mission().status}`);
const vLast = rows("Verdict").at(-1);
check("on a verdict that really passed", vLast?.passed === true && vLast.results.every((r) => r.passed));
check("after a real repair round", rows("Verdict").length >= 2, `${rows("Verdict").length} verdicts`);

say("\n\u2500\u2500 8. the ledger holds \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500");
await call("checkpoint", {}, USER);
check("a root was witnessed", rows("Checkpoint").length === 1, `size ${rows("Checkpoint")[0]?.size}`);
const clean = (await call("audit", { mission_id: missionId }, USER)).body;
check("the audit is clean", clean.ok === true, clean.first_break?.detail ?? "");
check("every step verifies under its key", clean.findings.length === 0, `${clean.size} steps, root ${clean.root?.slice(0, 12)}`);

say("\n\u2500\u2500 9. tampering is not something a visitor can do \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500");
const target = rows("Step").find((s) => s.kind === "edit");
const asUser = await call("tamper", { mode: "edit", mission_id: missionId, seq: target.seq, field: "title", value: "x" }, USER);
check("an ordinary signed-in user is refused", asUser.status === 403, `status ${asUser.status} \u2014 ${asUser.body?.error ?? ""}`);

say("\n\u2500\u2500 10. now attack it as the backend itself \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500");
const ADMIN = { email: "admin@example.com", id: "u9", role: "admin", full_name: "Admin" };
const attack = await call("tamper", { mode: "edit", mission_id: missionId, seq: target.seq, field: "title", value: "quietly changed" }, ADMIN);
check("an admin can, using the most privileged write there is", attack.status === 200, attack.body.error ?? "");
const broken = (await call("audit", { mission_id: missionId }, USER)).body;
check("the audit caught it", broken.ok === false);
check("and names the mechanism and the row", broken.first_break?.kind === "signature" && broken.first_break?.seq === target.seq,
  `${broken.first_break?.kind} at seq ${broken.first_break?.seq}`);

say("\n\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500");
say(failures === 0
  ? "ALL PASSED \u2014 the loop runs end to end on the real function code."
  : `${failures} FAILED`);
say(`
Not proven here: that Base44 behaves the way its documentation says. The fake
reproduces the documented contract \u2014 the { data } envelope, service-role bypass,
unenforced schemas, row rules read from the real entity files \u2014 but a fake that
agrees with the docs is not the platform agreeing with them. That needs a deploy.
`);

Deno.exit(failures === 0 ? 0 : 1);

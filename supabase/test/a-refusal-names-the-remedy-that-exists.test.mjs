/**
 * A REFUSAL NAMES THE REMEDY THAT EXISTS.
 *
 * Three refusals in `workspace/index.ts` sent the founder somewhere that does
 * not help, measured on main 2026-10-11 through the real handler:
 *
 *   1 · founder_instruct, start_machine_mission and start_fleet_mission — a
 *       company with a frontend repo AND a backend repo, talking to an
 *       employee bound to neither, was told "repository required — register a
 *       repo". The user had registered two. `resolveMachineRepo` returns null when
 *       it cannot pick, and the three doors read that null as "none". From
 *       chat the user could start no work at all and was told to repeat what the user
 *       had already done: a deterministic dead end in the first hour.
 *   2 · social_media_confirm — when the storage listing failed, the storage
 *       layer's own sentence was handed to the client under `why`, and nothing
 *       reached the function log, so the one reader who could act on it (the
 *       operator) never saw it.
 *   3 · employee_create — when the seat put back on the subscription could not
 *       be confirmed, the user was sent to "Settings → Billing: it shows whether the
 *       subscription matches the team". Settings has no Billing tab (General,
 *       Profile, Connections, Plan, Team), and nothing in it shows that match.
 *
 * Each remedy asserted here is one a caller can take today, and arm (1d)
 * TAKES it: an instruction that starts with `owner/name:` runs in that repo.
 *
 * Measured on the REAL handler under Deno with `Deno.serve` intercepted,
 * against `test/harness/supabase-plane/supabase-fake.js` (imported, never
 * edited) and an in-memory Stripe for arm 3. `denoAvailable: false` means
 * nothing ran: NOT_MEASURED. PASS here is PASS (participant-executed).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");
const MARKER = "probe-storage-marker-5c1e";

const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const MARKER = ${JSON.stringify(MARKER)};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const { createClient, resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedTenantRow, seedObject, dump } = fake;
const OWNER = "founder@example.com";
const FRONT = "acme/web";
const BACK = "acme/api";

/* ── Stripe, in memory — only what employee_create's seat path calls ─────── */
const BASE_PRICE = "price_" + "companybase01";
const SEAT_PRICE = "price_" + "employeeseat01";
const SUB_ID = "sub_" + "remedy01";
const stripe = { items: [], fail: null, next: 1 };
const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function route(method, path, form) {
  let m;
  if (method === "GET" && (m = /^\\/prices\\/([^?]+)/.exec(path))) {
    const id = decodeURIComponent(m[1]);
    return [200, { id, unit_amount: id === SEAT_PRICE ? 1000 : 2900, currency: "usd", recurring: { interval: "month" } }];
  }
  if (method === "GET" && (m = /^\\/subscriptions\\/([^?]+)/.exec(path))) {
    if (decodeURIComponent(m[1]) !== SUB_ID) return [404, { error: { message: "no such subscription" } }];
    return [200, { id: SUB_ID, status: "active", items: { data: stripe.items.map((i) => ({ ...i })) } }];
  }
  if (method === "POST" && path === "/subscription_items") {
    const it = { id: "si_new" + (stripe.next++), price: { id: form.price }, quantity: Number(form.quantity) };
    stripe.items.push(it);
    return [200, { ...it }];
  }
  if (method === "POST" && (m = /^\\/subscription_items\\/([^?]+)/.exec(path))) {
    const it = stripe.items.find((i) => i.id === decodeURIComponent(m[1]));
    if (!it) return [404, { error: { message: "no such item" } }];
    it.quantity = Number(form.quantity);
    return [200, { ...it }];
  }
  if (method === "DELETE" && (m = /^\\/subscription_items\\/([^?]+)/.exec(path))) {
    const at = stripe.items.findIndex((i) => i.id === decodeURIComponent(m[1]));
    if (at < 0) return [404, { error: { message: "no such item" } }];
    stripe.items.splice(at, 1);
    return [200, { deleted: true }];
  }
  return [404, { error: { message: "no route " + method + " " + path } }];
}
const realFetch = globalThis.fetch;
const stripeFetch = async (input, init = {}) => {
  const url = String(input);
  if (!url.startsWith("https://api.stripe.com/v1")) throw new Error("remedy probe: unexpected real fetch — " + url);
  const method = String(init.method || "GET").toUpperCase();
  const path = url.replace("https://api.stripe.com/v1", "");
  const form = Object.fromEntries(new URLSearchParams(String(init.body || "")));
  if (stripe.fail && stripe.fail({ method, path })) return answer(500, { error: { message: "stripe is down (probe)" } });
  const [status, body] = route(method, path, form);
  return answer(status, body);
};

/* ── the real handler ──────────────────────────────────────────────────── */
const kit = await import(BASE + "test/harness/supabase-plane/workspace-probe-kit.mjs");
const handler = await kit.loadWorkspaceHandler("refusal-names-the-remedy");
const call = kit.workspaceCaller(handler);
globalThis.fetch = stripeFetch;
const sr = createClient();

async function company(repos, agentRepo = null) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", runs_used: 0 });
  for (const r of repos) seedRepository(ws.id, r);
  const agent = seedAgent(ws.id, {
    display_name: "Ada", status: "active", hire_phase: "ready", executor_uri: "cli://claude-code", repo: agentRepo,
  });
  await sr.from("environments").insert({
    workspace_id: ws.id, label: "mac", tools: ["claude-code"],
    last_seen_at: new Date().toISOString(), machine_fingerprint: "f".repeat(32),
  });
  return { ws, agent };
}

function brief(res) {
  return {
    status: res.status,
    reason: res.body?.reason ?? null,
    error: typeof res.body?.error === "string" ? res.body.error : null,
    blocked: res.body?.blocked ?? null,
    repositories: res.body?.repositories ?? null,
    missions: dump("missions").map((m) => ({ repo: m.repo ?? null })),
  };
}

const instruct = (ws, agent, instruction) =>
  call({ action: "founder_instruct", workspace_id: ws.id, instruction, agent_id: agent.id }, OWNER);
const start = (ws, agent, goal) =>
  call({ action: "start_machine_mission", workspace_id: ws.id, goal, agent_id: agent.id }, OWNER);
const fleet = (ws) => call({
  action: "start_fleet_mission", workspace_id: ws.id, goal: "Add a health check", done_when: "npm-test",
  streams: [
    { stream_key: "a", goal: "Do the first half", path_prefix: "src/a/", done_when: "npm-test" },
    { stream_key: "b", goal: "Do the second half", path_prefix: "src/b/", done_when: "npm-test" },
  ],
}, OWNER);

const R = {};
{ const { ws, agent } = await company([FRONT, BACK]); R.instruct_two = brief(await instruct(ws, agent, "Add a /login page")); }
{ const { ws, agent } = await company([FRONT, BACK]); R.start_two = brief(await start(ws, agent, "Add a /login page")); }
{ const { ws } = await company([FRONT, BACK]); R.fleet_two = brief(await fleet(ws)); }
{ const { ws, agent } = await company([]); R.instruct_zero = brief(await instruct(ws, agent, "Add a /login page")); }
{ const { ws, agent } = await company([]); R.start_zero = brief(await start(ws, agent, "Add a /login page")); }
{ const { ws } = await company([]); R.fleet_zero = brief(await fleet(ws)); }
{ const { ws, agent } = await company([FRONT]); R.instruct_one = brief(await instruct(ws, agent, "Add a /login page")); }
{ const { ws, agent } = await company([FRONT, BACK]); R.instruct_named = brief(await instruct(ws, agent, "acme/web: Add a /login page")); }
{ const { ws, agent } = await company([FRONT, BACK]); R.start_named = brief(await start(ws, agent, "Acme/Web: Add a /login page")); }
{ const { ws, agent } = await company([FRONT, BACK]); R.instruct_unregistered_named = brief(await instruct(ws, agent, "acme/docs: Add a /login page")); }
{ const { ws, agent } = await company([FRONT, BACK], BACK); R.instruct_bound = brief(await instruct(ws, agent, "Add a /login page")); }

/* ── 2 · social_media_confirm, the storage listing failing ─────────────── */
async function confirm(fault) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  seedTenantRow("social_media", ws.id, {
    id: "media-1", status: "pending", kind: "image", mime_type: "image/jpeg",
    storage_path: ws.id + "/media-1.jpg", byte_size: 4096,
  });
  seedObject("social-media", ws.id + "/media-1.jpg");
  const realStorageFrom = sr.storage.from;
  if (fault) {
    sr.storage.from = (bucket) => ({
      ...realStorageFrom(bucket),
      async list() { return { data: null, error: { message: "storage unreachable " + MARKER } }; },
    });
  }
  let res;
  try {
    res = await call({ action: "social_media_confirm", workspace_id: ws.id, media_id: "media-1" }, OWNER);
  } finally {
    sr.storage.from = realStorageFrom;
  }
  return {
    status: res.status,
    reason: res.body?.reason ?? null,
    error: res.body?.error ?? null,
    keys: res.body ? Object.keys(res.body) : null,
    bodyHasMarker: res.text.includes(MARKER),
    logHasMarker: res.log.some((l) => l.includes(MARKER)),
    mediaStatus: (dump("social_media")[0] || {}).status || null,
  };
}
R.confirm_fault = await confirm(true);
R.confirm_control = await confirm(false);

/* ── 3 · employee_create, the seat put-back unconfirmed ────────────────── */
{
  for (const k of ["STRIPE_SECRET_KEY", "STRIPE_PRICE_ID", "STRIPE_EMPLOYEE_PRICE_ID", "SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES"]) Deno.env.delete(k);
  Deno.env.set("STRIPE_SECRET_KEY", "sk_" + "probe_not_a_real_key");
  Deno.env.set("STRIPE_PRICE_ID", BASE_PRICE);
  Deno.env.set("STRIPE_EMPLOYEE_PRICE_ID", SEAT_PRICE);
  Deno.env.set("SESSIONTWIN_COMPANY_INCLUDED_EMPLOYEES", "3");
  stripe.items = [{ id: "si_base", price: { id: BASE_PRICE }, quantity: 1 }];
  stripe.fail = ({ method }) => method === "DELETE";
  resetSupabaseFake();
  const ws = seedWorkspace({
    owner_email: OWNER, member_emails: [OWNER], plan: "pro", runs_limit: null,
    stripe_subscription_id: SUB_ID, stripe_customer_id: "cus_probe",
  });
  for (let i = 0; i < 3; i++) {
    seedAgent(ws.id, { display_name: "Live " + i, status: "active", hire_phase: "ready", executor_uri: "cli://claude-code" });
  }
  /* The skills insert fails after the seat was billed, so the hire is undone
   * and the seat must come off — and Stripe refuses the DELETE. */
  const realFrom = sr.from;
  sr.from = (name) => {
    const b = realFrom(name);
    if (name !== "skills") return b;
    const ins = b.insert;
    let hit = false;
    b.insert = (...a) => { hit = true; ins.apply(b, a); return b; };
    const err = { data: null, error: { message: "skills insert failed (probe)" } };
    const th = b.then;
    const ms = b.maybeSingle;
    b.then = (ok, ko) => (hit ? Promise.resolve(err).then(ok, ko) : th.call(b, ok, ko));
    b.maybeSingle = async () => (hit ? err : ms.call(b));
    return b;
  };
  let res;
  try {
    res = await call({
      action: "employee_create", workspace_id: ws.id, display_name: "Unmade",
      template: {
        role: "engineer",
        standard: {
          title: "What good engineering looks like here",
          trigger: "Before you change code in this company",
          body: "Read the tests first. Change the least code that makes the failing test pass. Say what you did not check.",
        },
        skills: [],
      },
    }, OWNER);
  } finally {
    sr.from = realFrom;
  }
  R.create_seat_unconfirmed = { status: res.status, reason: res.body?.reason ?? null, blocked: res.body?.blocked ?? null };
}
globalThis.fetch = realFetch;
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "refusal-names-the-remedy-"));
writeFileSync(join(dir, "probe.mjs"), PROBE);
let denoAvailable = true;
let R = null;
try {
  const out = execFileSync(
    "deno",
    ["run", "-A", "--quiet", "--no-lock", "--config", CONFIG, join(dir, "probe.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 170_000, stdio: ["ignore", "pipe", "pipe"] },
  );
  R = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message)) && !err?.stderr) denoAvailable = false;
  else throw new Error(`${err?.message}\n--- probe stderr ---\n${err?.stderr || ""}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const show = (x) => JSON.stringify(x);
const said = (r) => `${r?.error || ""} ${r?.blocked?.why || ""} ${r?.blocked?.do || ""}`;

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "NOT_MEASURED: deno is not installed — this file proved nothing");
  });
});

describe("1 · two registered repositories are not zero", () => {
  for (const door of ["instruct", "start", "fleet"]) {
    it(`${door}: refused as repository_ambiguous, naming both registered repositories`, () => {
      const r = R[`${door}_two`];
      assert.equal(r.status, 400, show(r));
      assert.equal(r.reason, "repository_ambiguous", show(r));
      assert.match(r.error, /acme\/web/, show(r));
      assert.match(r.error, /acme\/api/, show(r));
      assert.deepEqual([...(r.repositories || [])].sort(), ["acme/api", "acme/web"], show(r));
      assert.equal(r.missions.length, 0, "nothing may be started while the repository is ambiguous");
    });

    it(`${door}: is not told to register a repository the user already registered`, () => {
      const r = R[`${door}_two`];
      assert.doesNotMatch(said(r), /register (a|the) repo|Register owner\/name/i, show(r));
      assert.equal(r.blocked?.missing, "which repository", show(r));
    });
  }

  it("instruct / start: the remedy names the two moves that exist — owner/name first in the message, or an employee hired with one", () => {
    for (const door of ["instruct", "start"]) {
      const d = R[`${door}_two`].blocked?.do || "";
      assert.match(d, /owner\/name/, `${door}: ${d}`);
      assert.match(d, /hire/i, `${door}: ${d}`);
    }
  });

  it("fleet: the remedy names the repo field the fleet takes, or an employee hired with one", () => {
    const d = R.fleet_two.blocked?.do || "";
    assert.match(d, /\brepo\b/, d);
    assert.match(d, /owner\/name/, d);
  });

  it("1d · the remedy is real: a message that starts with owner/name: runs in that repository", () => {
    assert.equal(R.instruct_named.status, 200, show(R.instruct_named));
    assert.deepEqual(R.instruct_named.missions.map((m) => m.repo), ["acme/web"], show(R.instruct_named));
    assert.equal(R.start_named.status, 200, show(R.start_named));
    assert.deepEqual(R.start_named.missions.map((m) => m.repo), ["acme/web"], show(R.start_named));
  });

  it("a name that is not registered picks nothing — still ambiguous, nothing started", () => {
    const r = R.instruct_unregistered_named;
    assert.equal(r.reason, "repository_ambiguous", show(r));
    assert.equal(r.missions.length, 0, show(r));
  });
});

describe("CONTROL — what was right stays right", () => {
  for (const door of ["instruct", "start"]) {
    it(`${door}: zero registered repositories keeps the register sentence`, () => {
      const r = R[`${door}_zero`];
      assert.equal(r.status, 400, show(r));
      assert.equal(r.error, "repository required — register a repo and bind it to this employee");
      assert.notEqual(r.reason, "repository_ambiguous");
    });
  }
  it("fleet: zero registered repositories keeps its sentence", () => {
    assert.equal(R.fleet_zero.status, 400, show(R.fleet_zero));
    assert.equal(R.fleet_zero.error, "repository required — a fleet runs in one checkout");
  });
  it("one registered repository still resolves on its own", () => {
    assert.equal(R.instruct_one.status, 200, show(R.instruct_one));
    assert.deepEqual(R.instruct_one.missions.map((m) => m.repo), ["acme/web"]);
  });
  it("an employee bound to one of two repositories still works there", () => {
    assert.equal(R.instruct_bound.status, 200, show(R.instruct_bound));
    assert.deepEqual(R.instruct_bound.missions.map((m) => m.repo), ["acme/api"]);
  });
});

describe("2 · a storage fault reaches the log, not the founder", () => {
  it("the refusal keeps its reason and its own sentence", () => {
    const r = R.confirm_fault;
    assert.equal(r.status, 500, show(r));
    assert.equal(r.reason, "media_check_unavailable", show(r));
    assert.match(r.error, /could not check whether the file arrived/, show(r));
    assert.equal(r.mediaStatus, "pending", "a failed listing may not mark the upload failed");
  });
  it("the storage layer's sentence is not in the body", () => {
    assert.equal(R.confirm_fault.bodyHasMarker, false, show(R.confirm_fault));
    assert.ok(!R.confirm_fault.keys.includes("why"), show(R.confirm_fault));
  });
  it("and it IS in the function log, where the operator reads it", () => {
    assert.equal(R.confirm_fault.logHasMarker, true, show(R.confirm_fault));
  });
  it("CONTROL — with the listing working, the upload confirms ready", () => {
    assert.equal(R.confirm_control.status, 200, show(R.confirm_control));
    assert.equal(R.confirm_control.mediaStatus, "ready");
  });
});

describe("3 · an unconfirmed seat put-back points at a screen that exists", () => {
  it("the branch was reached", () => {
    const r = R.create_seat_unconfirmed;
    assert.equal(r.status, 500, show(r));
    assert.equal(r.reason, "employee_create_rollback_incomplete", show(r));
  });
  it("the remedy does not name a Billing tab Settings does not have", () => {
    const d = R.create_seat_unconfirmed.blocked?.do || "";
    assert.ok(d, show(R.create_seat_unconfirmed));
    assert.doesNotMatch(d, /Billing/, d);
  });
  it("it names Settings → Plan, the tab that exists", () => {
    assert.match(R.create_seat_unconfirmed.blocked?.do || "", /Settings → Plan/);
  });
  it("and does not claim a screen shows whether the subscription matches the team", () => {
    assert.doesNotMatch(R.create_seat_unconfirmed.blocked?.do || "", /shows whether/i);
  });
});

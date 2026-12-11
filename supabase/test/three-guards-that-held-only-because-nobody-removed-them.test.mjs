/**
 * THREE GUARDS THAT HELD ONLY BECAUSE NOBODY REMOVED THEM — AND ONE HAND-OFF.
 *
 * `a7e39e3` ("edge: cut text by character, never half of one") added guards
 * that its own test never fed. The review after it found three of them in the
 * code and unpinned: delete any one and every suite stayed green. A guard no
 * test can turn red is a comment with a branch in it. This file feeds each one
 * the input that makes it fire, and was proven by deleting each guard in turn
 * (the planted defects are listed in the commit that added this file).
 *
 *   1. `validateFleetStreams` checks `path_prefix`, not only `goal`, for text
 *      Postgres cannot store. Its test sent a bad goal and never a bad prefix.
 *   2. `hire_agent` checks `primary_mission_goal`. Its test sent a bad name
 *      and a bad role_title, never a bad goal.
 *   3. `register_push`'s 500 branch no longer says "Apply the
 *      push_subscriptions migration". Its test asserted `do: null` on a 400 —
 *      the branch that changed was never executed, because the fake could not
 *      fail that insert. The fake now carries the table's real UNIQUE key on
 *      `endpoint` (`20260817000000_push_subscriptions.sql`), and the probe
 *      lands a second registration between the handler's read and its insert,
 *      which is the race the real plane refuses with 23505.
 *
 * And the hand-off the same review found: `hire_agent` cut and guarded
 * `role_title`, then handed the RAW `body.role_title` to
 * `composeEmployeeTemplate`, which refuses a title over 120 characters. A
 * founder who typed a 130-character title got an employee stored with the cut
 * title and NO bundle — `skills_failed: ["template: role_title is at most …"]`
 * — over a length the handler had already accepted.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const FUNCTIONS = join(REPO_ROOT, "supabase", "functions");
const FAKE = join(REPO_ROOT, "test", "harness", "supabase-plane", "supabase-fake.js");

const fleet = await import(pathToFileURL(join(FUNCTIONS, "_shared/fleet-streams.ts")).href);

const EMOJI = "\u{1F600}";
const HIGH = "\ud83d";
const LOW = "\ude00";

/* ───────────── 1 · the fleet enqueue's path_prefix ───────────── */

describe("validateFleetStreams: a path_prefix Postgres cannot store is refused by name", () => {
  const stream = (over = {}) => ({
    stream_key: "alpha", goal: "Make the thing", path_prefix: "src/alpha", done_when: "npm-test", ...over,
  });
  const pair = (first) => [stream(first), stream({ stream_key: "beta", path_prefix: "src/beta" })];

  for (const [label, prefix] of [
    ["a lone HIGH surrogate", `src/al${HIGH}pha`],
    ["a lone LOW surrogate", `src/${LOW}alpha`],
    ["a NUL", "src/al\u0000pha"],
  ]) {
    it(`${label} in path_prefix is a 400 text_not_storable naming path_prefix`, () => {
      const out = fleet.validateFleetStreams(pair({ path_prefix: prefix }));
      assert.equal(out.ok, false, `accepted a path_prefix with ${label}: ${JSON.stringify(out)}`);
      assert.equal(out.status, 400);
      assert.equal(out.reason, "text_not_storable");
      assert.equal(out.field, "path_prefix");
      assert.equal(out.stream_key, "alpha");
      assert.ok(out.blocked && out.blocked.missing && out.blocked.why && out.blocked.do);
    });
  }

  it("CONTROL: a path_prefix carrying a well-formed emoji is accepted, emoji intact", () => {
    const out = fleet.validateFleetStreams(pair({ path_prefix: `src/al${EMOJI}pha` }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.streams[0].path_prefix, `src/al${EMOJI}pha`);
  });
});

/* ───────────── the fake carries the table's real key ───────────── */

describe("the fake's push_subscriptions key is the migration's key", () => {
  it("the migration declares endpoint unique, and the fake enforces the same column", () => {
    const file = readdirSync(join(REPO_ROOT, "supabase", "migrations")).find((f) => f.endsWith("_push_subscriptions.sql"));
    assert.ok(file, "the push_subscriptions migration is gone");
    const sql = readFileSync(join(REPO_ROOT, "supabase", "migrations", file), "utf8");
    assert.match(sql, /\bendpoint\s+text\s+not\s+null\s+unique\b/i,
      "the migration no longer declares endpoint unique — the fake's key models nothing");
    assert.match(readFileSync(FAKE, "utf8"), /push_subscriptions:\s*\[\["endpoint"\]\]/,
      "the fake does not enforce push_subscriptions(endpoint) — the 500 branch below cannot be reached");
  });
});

/* ───────────── the real workspace handler under Deno ───────────── */

const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");

const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const { resetSupabaseFake, seedWorkspace, seedTenantRow, dump, createClient } = fake;
const { DEPARTMENT_TEMPLATES } = await import(BASE + "src/lib/department-templates.js");
globalThis.fetch = (...a) => { throw new Error("unexpected fetch " + a[0]); };
let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(BASE + "supabase/functions/workspace/index.ts?v=three-guards");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
const OWNER = "founder@example.com";
const client = createClient();
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + OWNER },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, body: j || {} };
};
function company() {
  resetSupabaseFake();
  return seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
}
const HIGH = "\\ud83d";
const R = {};

async function hire(fields) {
  const ws = company();
  const r = await call({ action: "hire_agent", workspace_id: ws.id, department_id: "engineering", display_name: "Dana", ...fields });
  return { status: r.status, reason: r.body.reason ?? null, field: r.body.field ?? null, rows: dump("agents").length };
}
R.goal_lone = await hire({ primary_mission_goal: "Ship the " + HIGH + " parser" });
R.goal_nul = await hire({ primary_mission_goal: "Ship\\u0000it" });
R.goal_ok = await hire({ primary_mission_goal: "Ship \\u{1F600} today" });
/* The first mission's goal is cut at 4000 from the RAW body, not from the
 * 500-character primary_mission_goal the guard above reads. A bad character
 * past 500, or anywhere in first_work_goal, must still be refused up front —
 * before the employee row, not after it, or the hire stands and its first
 * mission dies on the insert. */
R.goal_late = await hire({ primary_mission_goal: "a".repeat(600) + HIGH + " tail", auto_dispatch: false });
R.first_lone = await hire({ first_work_goal: "Fix the " + HIGH + " login", auto_dispatch: false });
R.first_nul = await hire({ first_work_goal: "Fix\u0000it", primary_mission_goal: "Ship it", auto_dispatch: false });
/* The reverse pair. With a clean first_work_goal, the computed first-goal key no longer
 * stands in for primary_mission_goal, so only its own guard refuses this. */
R.goal_nul_beside_first = await hire({ first_work_goal: "Fix it", primary_mission_goal: "Ship\\u0000it", auto_dispatch: false });
R.first_ok = await hire({ first_work_goal: "Fix the \u{1F600} login", auto_dispatch: false });

const template = DEPARTMENT_TEMPLATES.engineering;
const bundle = [template.role + "-standard", ...template.skills.map((s) => s.slug)];
async function hireTemplate(roleTitle) {
  const ws = company();
  const r = await call({
    action: "hire_agent", workspace_id: ws.id, display_name: "Ada", department_id: "engineering",
    executor_uri: "cli://claude-code", template, role_title: roleTitle,
  });
  const a = dump("agents")[0] || null;
  return {
    status: r.status, bundle: bundle.length,
    skills_granted: r.body.skills_granted ?? null, skills_failed: r.body.skills_failed ?? null,
    role_title_chars: a && typeof a.role_title === "string" ? Array.from(a.role_title).length : null,
  };
}
R.title_long = await hireTemplate("T".repeat(130));
R.title_ok = await hireTemplate("Staff engineer");

/* THE RACE. A second registration of the same browser lands between the
 * handler's "who holds this endpoint?" read and its insert. The fake's
 * UNIQUE(endpoint) — the migration's own key — refuses the insert with 23505,
 * which is what the real plane does. */
const realFrom = client.from;
async function pushRace() {
  const ws = company();
  const other = seedWorkspace({ owner_email: "someone@example.com", member_emails: ["someone@example.com"], plan: "founder" });
  const endpoint = "https://fcm.googleapis.com/fcm/send/raced";
  client.from = (name) => {
    const b = realFrom(name);
    if (name !== "push_subscriptions") return b;
    const realInsert = b.insert;
    b.insert = (row) => {
      seedTenantRow("push_subscriptions", other.id, { endpoint, p256dh: "BOther", auth: "other" });
      return realInsert(row);
    };
    return b;
  };
  try {
    const r = await call({ action: "register_push", workspace_id: ws.id, endpoint, p256dh: "BKey", auth: "secret" });
    return {
      status: r.status, has_do: Object.prototype.hasOwnProperty.call(r.body, "do"),
      text: JSON.stringify(r.body), code: r.body.code ?? null,
      mine: dump("push_subscriptions").filter((s) => s.workspace_id === ws.id).length,
    };
  } finally {
    client.from = realFrom;
  }
}
R.push_race = await pushRace();

/* user_agent is cut by character, and must also be text Postgres can store:
 * a NUL in it reached the insert and came back as the generic 500. */
async function pushAgent(userAgent) {
  const ws = company();
  const r = await call({
    action: "register_push", workspace_id: ws.id, endpoint: "https://fcm.googleapis.com/fcm/send/ua",
    p256dh: "BKey", auth: "secret", user_agent: userAgent,
  });
  return {
    status: r.status, reason: r.body.reason ?? null, field: r.body.field ?? null,
    rows: dump("push_subscriptions").filter((x) => x.workspace_id === ws.id).length,
  };
}
R.ua_nul = await pushAgent("Mozilla\u0000/5.0");
R.ua_lone = await pushAgent("Mozilla " + HIGH);
R.ua_ok = await pushAgent("Mozilla \u{1F600}");
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "three-guards-"));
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

describe("the workspace probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this layer proved nothing");
    for (const k of ["goal_lone", "goal_nul", "goal_ok", "goal_late", "first_lone", "first_nul", "first_ok", "goal_nul_beside_first",
      "title_long", "title_ok", "push_race", "ua_nul", "ua_lone", "ua_ok"]) {
      assert.ok(R && R[k], `${k} did not run`);
    }
  });
});

describe("2 · hire_agent: a primary_mission_goal Postgres cannot store", () => {
  it("a goal with a lone surrogate is a 400 naming primary_mission_goal, and no employee is made", () => {
    const r = R.goal_lone;
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.equal(r.reason, "text_not_storable");
    assert.equal(r.field, "primary_mission_goal");
    assert.equal(r.rows, 0);
  });
  it("a goal with a NUL is a 400 naming primary_mission_goal", () => {
    assert.equal(R.goal_nul.status, 400, JSON.stringify(R.goal_nul));
    assert.equal(R.goal_nul.field, "primary_mission_goal");
    assert.equal(R.goal_nul.rows, 0);
  });
  it("CONTROL: a goal with a well-formed emoji hires", () => {
    assert.equal(R.goal_ok.status, 200, JSON.stringify(R.goal_ok));
    assert.equal(R.goal_ok.rows, 1);
  });
});

describe("2b · hire_agent: the first mission's goal is guarded too, before anyone is hired", () => {
  it("a lone surrogate past character 500 of primary_mission_goal is a 400 naming primary_mission_goal", () => {
    const r = R.goal_late;
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.equal(r.reason, "text_not_storable");
    assert.equal(r.field, "primary_mission_goal");
    assert.equal(r.rows, 0, "an employee was hired before the refusal");
  });
  it("a lone surrogate in first_work_goal is a 400 naming first_work_goal, and no employee is made", () => {
    assert.equal(R.first_lone.status, 400, JSON.stringify(R.first_lone));
    assert.equal(R.first_lone.reason, "text_not_storable");
    assert.equal(R.first_lone.field, "first_work_goal");
    assert.equal(R.first_lone.rows, 0);
  });
  it("a NUL in first_work_goal is refused even when primary_mission_goal is clean", () => {
    assert.equal(R.first_nul.status, 400, JSON.stringify(R.first_nul));
    assert.equal(R.first_nul.field, "first_work_goal");
    assert.equal(R.first_nul.rows, 0);
  });
  it("a NUL in primary_mission_goal is refused even when first_work_goal is clean", () => {
    const r = R.goal_nul_beside_first;
    assert.equal(r.status, 400, JSON.stringify(r));
    assert.equal(r.field, "primary_mission_goal");
    assert.equal(r.rows, 0);
  });
  it("CONTROL: a first_work_goal carrying a well-formed emoji hires", () => {
    assert.equal(R.first_ok.status, 200, JSON.stringify(R.first_ok));
    assert.equal(R.first_ok.rows, 1);
  });
});

describe("hire_agent hands the template the title it stored, not the one it was sent", () => {
  /* The engineering bundle does not all fit on the worker's disk, so a hire
   * reports some skills as granted-but-not-carried whatever its title. The
   * claim here is narrower and exact: a long title grants what a short one
   * does, and the template refused nothing. */
  it("a 130-character role_title is stored at 120 AND grants what a short title grants", () => {
    const r = R.title_long;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.role_title_chars, 120);
    const templateFailures = (r.skills_failed || []).filter((f) => /^template:/.test(f));
    assert.deepEqual(templateFailures, [],
      "the template refused a title the handler had already cut to fit — the raw title reached it");
    assert.equal(r.skills_granted, R.title_ok.skills_granted, JSON.stringify(r));
  });
  it("CONTROL: a short title grants some of the bundle and no template refusal", () => {
    assert.equal(R.title_ok.status, 200, JSON.stringify(R.title_ok));
    assert.ok(R.title_ok.skills_granted > 0, JSON.stringify(R.title_ok));
    assert.deepEqual((R.title_ok.skills_failed || []).filter((f) => /^template:/.test(f)), []);
  });
});

describe("3 · register_push: a failed write does not prescribe a migration", () => {
  it("the raced insert reaches the 500 branch — the branch under test actually executed", () => {
    assert.equal(R.push_race.status, 500, JSON.stringify(R.push_race));
    assert.equal(R.push_race.code, "internal_error");
    assert.equal(R.push_race.mine, 0, "a row was written for this company despite the refusal");
  });
  it("the 500 carries no `do:` line and names no migration", () => {
    assert.equal(R.push_race.has_do, false, `the 500 still prescribes a repair: ${R.push_race.text}`);
    assert.doesNotMatch(R.push_race.text, /migration/i);
  });
});

describe("3b · register_push: a user_agent Postgres cannot store is refused by name", () => {
  it("a NUL in user_agent is a 400 text_not_storable naming user_agent, not the generic 500", () => {
    assert.equal(R.ua_nul.status, 400, JSON.stringify(R.ua_nul));
    assert.equal(R.ua_nul.reason, "text_not_storable");
    assert.equal(R.ua_nul.field, "user_agent");
    assert.equal(R.ua_nul.rows, 0);
  });
  it("a lone surrogate in user_agent is refused the same way", () => {
    assert.equal(R.ua_lone.status, 400, JSON.stringify(R.ua_lone));
    assert.equal(R.ua_lone.field, "user_agent");
    assert.equal(R.ua_lone.rows, 0);
  });
  it("CONTROL: a user_agent carrying a well-formed emoji registers", () => {
    assert.equal(R.ua_ok.status, 200, JSON.stringify(R.ua_ok));
    assert.equal(R.ua_ok.rows, 1);
  });
});

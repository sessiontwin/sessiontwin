/**
 * THE SALES EMPLOYEE DRAFTS ON AN IDLE CYCLE — NEVER BESIDE A CLAIMED MISSION.
 *
 * lib/sales-draft-tick.js holds their `claude` for up to 90 s. A claimed
 * mission must never wait on it, so `watchLoop` calls it only in the
 * `result.empty` branch, right after the planner, in its own try/catch.
 * These drive the REAL loop against the fake plane (test/helpers/fake-cloud.mjs,
 * a loopback server) with every other side effect stubbed, and count the calls.
 *
 * Every home is a scratch directory: HOME and MORNING_HOME are replaced before
 * the loop runs, MORNING_CREDENTIAL_STORE=file, and no real claude is spawned
 * (draftSales is a spy, and the planner is stubbed).
 */
import { it, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";

process.env.MORNING_CREDENTIAL_STORE = "file";

const made = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}

const saved = {};
let cloud;

before(() => {
  for (const k of ["HOME", "MORNING_HOME"]) saved[k] = process.env[k];
});
after(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  if (cloud) await cloud.close();
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

beforeEach(async () => {
  process.env.HOME = tempDir("morning-sales-watch-home-");
  process.env.MORNING_HOME = tempDir("morning-sales-watch-mhome-");
  mkdirSync(join(process.env.MORNING_HOME, "locks"), { recursive: true });
  if (cloud) await cloud.close();
  cloud = await startFakeCloud();
  const { saveCloudConfig } = await import("../lib/cloud.js");
  saveCloudConfig({ workspace_id: "ws-sales-watch", api_base: cloud.apiBase, token: cloud.token });
});

function seedRepo() {
  const repo = tempDir("morning-sales-watch-repo-");
  const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
  git("init", "-q", ".");
  git("config", "user.email", "test@morning.dev");
  git("config", "user.name", "morning test");
  return repo;
}

function stubs(extra = {}) {
  const planned = [];
  const drafted = [];
  return {
    planned,
    drafted,
    opts: {
      rotateLog: () => ({ rotated: false }),
      managementTick: async () => ({ state: "not_linked" }),
      sweepDecisions: async () => ({ ok: true, ran: false, settled: false }),
      settleClosed: async () => ({ settled: 0 }),
      stayAwake: { hold() {}, release() {} },
      planObjectives: async (o) => { planned.push(o); return null; },
      draftSales: async (o) => { drafted.push(o); return { ran: false, why: "spy" }; },
      ...extra,
    },
  };
}

async function quietly(fn) {
  const lines = [];
  const prev = console.error;
  const prevLog = console.log;
  console.error = (...a) => lines.push(a.join(" "));
  console.log = () => {};
  try {
    return { out: await fn(), lines };
  } finally {
    console.error = prev;
    console.log = prevLog;
  }
}

describe("the loop drafts on an idle cycle", () => {
  it("an empty cycle calls draftSales once, idle, after the planner, with the loop's demo flag", async () => {
    const { watchLoop } = await import("../lib/watch.js");
    const s = stubs();
    const order = [];
    s.opts.planObjectives = async () => { order.push("plan"); return null; };
    s.opts.draftSales = async (o) => { order.push("sales"); s.drafted.push(o); return { ran: false, why: "spy" }; };
    const repo = seedRepo();
    const { out } = await quietly(() => watchLoop({ repo, demo: true, once: true, ...s.opts }));
    assert.equal(out.empty, true, `harness: this must be an ordinary empty cycle (${out.phase}: ${out.error})`);
    assert.equal(s.drafted.length, 1, "an idle cycle must give the Sales employee its turn");
    assert.equal(s.drafted[0].idle, true);
    assert.equal(s.drafted[0].demo, true, "--demo must reach the drafter, or a demo worker would spend their Claude");
    assert.equal(s.drafted[0].repo, repo);
    assert.deepEqual(order, ["plan", "sales"]);
  });

  it("a drafter that throws costs one line, never the cycle", async () => {
    const { watchLoop } = await import("../lib/watch.js");
    const s = stubs({ draftSales: async () => { throw new Error("drafter exploded"); } });
    const { out, lines } = await quietly(() => watchLoop({ repo: seedRepo(), demo: true, once: true, ...s.opts }));
    assert.equal(out.empty, true, "the loop's own cycle result is unaffected");
    assert.ok(lines.some((l) => /sales drafting crashed: drafter exploded — the loop continues/.test(l)), lines.join("\n"));
  });

  it("a submitted batch is said in the log, and says nothing was sent", async () => {
    const { watchLoop } = await import("../lib/watch.js");
    const s = stubs({
      draftSales: async () => ({
        ran: true,
        submitted: { objective_id: "obj_s", step: "first", drafter: "script", drafts: 2, approval_id: "apr_s", batch_id: "sb_1", dropped: [] },
      }),
    });
    const { lines } = await quietly(() => watchLoop({ repo: seedRepo(), demo: true, once: true, ...s.opts }));
    assert.ok(lines.some((l) => /2 first email draft\(s\) for objective obj_s/.test(l) && /nothing was sent/.test(l)), lines.join("\n"));
  });
});

describe("a claimed mission cycle never drafts", () => {
  it("a cycle that CLAIMED a mission does not call draftSales (nor the planner)", async () => {
    const { watchLoop } = await import("../lib/watch.js");
    // A claude-code mission under --demo: the worker claims it, confirms the
    // lease, then hands it back (demo never closes a real agent's mission).
    // Cheap, and a real claim on the plane's side — not an idle cycle.
    cloud.addMission({ id: "m-busy", goal: "a mission someone is waiting for", executor: "cli://claude-code" });
    const s = stubs();
    const { out } = await quietly(() => watchLoop({ repo: seedRepo(), demo: true, once: true, ...s.opts }));
    assert.ok(cloud.log.some((c) => c.action === "claim"),
      `harness: the cycle must have claimed (${JSON.stringify(cloud.log.map((c) => c.action))})`);
    assert.notEqual(out.empty, true, `harness: a claimed cycle is not empty (${out.phase}: ${out.error})`);
    assert.equal(out.phase, "demo", `harness: the claim was handed back by the demo gate (${out.phase}: ${out.error})`);
    assert.equal(cloud.mission("m-busy").lease_holder, null, "harness: the demo gate released the lease");
    assert.equal(s.drafted.length, 0, "the Sales employee drafted beside a claimed mission");
    assert.equal(s.planned.length, 0, "control: the planner, gated the same way, was not called either");
  });

  it("the call sits inside the `result.empty` branch, after the planner, in its own try", () => {
    const src = readFileSync(new URL("../lib/watch.js", import.meta.url), "utf8");
    const planAt = src.indexOf("const planned = await planObjectives({ repo, idle: true, nowMs: now() });");
    const salesAt = src.indexOf("const drafted = await draftSales({ repo, idle: true, demo, nowMs: now() });");
    const tickAt = src.indexOf("tick = await managementTick({ nowMs: now() });");
    assert.ok(planAt > 0 && salesAt > 0, "the loop no longer calls the planner and the drafter");
    assert.ok(planAt < salesAt && salesAt < tickAt, "drafting must run after the planner, inside the idle branch");
    const branchAt = src.lastIndexOf("if (result?.empty) {", salesAt);
    assert.ok(branchAt > 0 && branchAt < planAt, "drafting left the idle branch");
    assert.match(src.slice(planAt, salesAt), /\btry \{\s*$/m, "drafting must sit in its own try");
  });
});

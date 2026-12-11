/**
 * Smoke fixtures are retired, not left behind.
 *
 * MEASURED 2026-09-28: live-smoke hired a "Smoke Hire" on every run and never
 * removed it — 44 were live on the workspace. This holds:
 *   · live-smoke retires EXACTLY the agent this run hired, by the returned id,
 *     in a finally-block, and reports it as a result line;
 *   · the one-off cleanup (retire-smoke-fixtures.mjs) selects only exact
 *     fixture names/labels, is a DRY RUN unless --apply, and makes no request
 *     at all in a dry run. Since 2026-09-28 --apply also archives fixture
 *     machines through `archive_environment`; that half is held by
 *     a-fixture-machine-can-be-archived-and-brought-back.test.mjs.
 *
 * No network: the selection and teardown logic is executed against fixtures
 * with an injected `call`; live-smoke itself is asserted on its source (it runs
 * against the live plane on import, so it is never imported here).
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WS = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const A1 = "11111111-1111-4111-8111-111111111111";
const A2 = "22222222-2222-4222-8222-222222222222";
const A3 = "33333333-3333-4333-8333-333333333333";
const A4 = "44444444-4444-4444-8444-444444444444";

let fx;
let smokeSrc;
let cleanupSrc;
before(async () => {
  fx = await import(pathToFileURL(join(ROOT, "scripts/smoke-fixtures.mjs")).href);
  smokeSrc = readFileSync(join(ROOT, "scripts/live-smoke.mjs"), "utf8");
  cleanupSrc = readFileSync(join(ROOT, "scripts/retire-smoke-fixtures.mjs"), "utf8");
});

const AGENTS = [
  { id: A1, display_name: "Smoke Hire", status: "active", hire_phase: "ready" },
  { id: A2, display_name: "Smoke Hire", status: "archived", hire_phase: "retired" },
  { id: A3, display_name: "Smoke Hire 2", status: "active" },
  { id: A4, display_name: "smoke hire", status: "active" },
  { id: "not-a-uuid", display_name: "Smoke Hire", status: "active" },
  { id: "55555555-5555-4555-8555-555555555555", display_name: "Ada", status: "active" },
];
const ENVS = [
  { id: "e1", label: "nulldiag" },
  { id: "e2", label: "employee handover probe" },
  { id: "e3", label: "Sam's MacBook" },
  { id: "e4", label: "diag2" },
  { id: "e5", label: null },
  { id: "e6", label: "queue-peek-readonly" },
];

describe("selection is exact", () => {
  it("only live agents named exactly 'Smoke Hire' with a uuid id", () => {
    assert.deepEqual(fx.selectSmokeAgents(AGENTS).map((a) => a.id), [A1]);
  });

  it("only environments whose label is exactly a known fixture label", () => {
    assert.deepEqual(fx.selectFixtureEnvironments(ENVS).map((e) => e.id), ["e1", "e2", "e6"]);
  });

  it("the fixture label list is the eleven named, nothing broader", () => {
    assert.deepEqual([...fx.FIXTURE_ENVIRONMENT_LABELS].sort(), [
      "cleanup-worker", "diag", "employee handover probe", "harness-fleet-worker",
      "harness-old-worker", "harness-probe", "nulldiag", "postfix", "queue-peek-readonly",
      "seed", "some-other-machine",
    ]);
  });

  it("garbage in selects nothing", () => {
    assert.deepEqual(fx.selectSmokeAgents(null), []);
    assert.deepEqual(fx.selectFixtureEnvironments(undefined), []);
  });
});

describe("the cleanup CLI defaults to a dry run", () => {
  it("no --apply is a dry run", () => {
    assert.deepEqual(fx.parseCleanupArgs(["--workspace", WS]), { ok: true, workspaceId: WS, apply: false });
  });
  it("--apply must be spelled out", () => {
    assert.equal(fx.parseCleanupArgs(["--workspace", WS, "--apply"]).apply, true);
    assert.equal(fx.parseCleanupArgs([`--workspace=${WS}`, "--apply=yes"]).ok, false, "a near-miss is refused, not applied");
  });
  it("a workspace that is not a uuid is refused", () => {
    assert.equal(fx.parseCleanupArgs([]).ok, false);
    assert.equal(fx.parseCleanupArgs(["--workspace", "x&select=*"]).ok, false);
  });

  it("a dry run makes no request and retires nothing", async () => {
    let calls = 0;
    const report = await fx.runCleanup({
      agents: AGENTS, environments: ENVS, apply: false, workspaceId: WS,
      call: async () => { calls += 1; return { status: 200, data: {} }; },
    });
    assert.equal(calls, 0);
    assert.equal(report.mode, "dry-run");
    assert.deepEqual(report.agents.map((a) => a.id), [A1]);
    assert.deepEqual(report.environments.map((e) => e.label), ["nulldiag", "employee handover probe", "queue-peek-readonly"]);
    assert.deepEqual(report.retired, []);
    assert.match(report.environments_action, /listed only/);
  });

  it("--apply retires each selected agent through retire_agent, by id, and nothing else", async () => {
    const sent = [];
    const report = await fx.runCleanup({
      agents: AGENTS, environments: ENVS, apply: true, workspaceId: WS,
      call: async (fn, body) => {
        sent.push({ fn, body });
        return { status: 200, data: { ok: true, retired: true, agent: { id: body.agent_id } } };
      },
    });
    assert.deepEqual(sent, [{ fn: "workspace", body: { action: "retire_agent", workspace_id: WS, agent_id: A1 } }]);
    assert.equal(report.retired.length, 1);
    assert.equal(report.retired[0].ok, true);
  });

  it("the CLI parses its arguments before it reads any environment or network", () => {
    const parse = cleanupSrc.indexOf("parseCleanupArgs(process.argv");
    assert.ok(parse > 0);
    assert.ok(parse < cleanupSrc.indexOf("loadEnvFile(join("), "arguments are checked before credentials load");
    assert.ok(parse < cleanupSrc.indexOf("await fetch("), "arguments are checked before any request");
    assert.match(cleanupSrc, /let call = null;\s*if \(args\.apply\)/, "the retire caller exists only under --apply");
  });
});

describe("retireHiredAgent — the teardown line", () => {
  it("retires the given id and reports ok", async () => {
    const line = await fx.retireHiredAgent({
      workspaceId: WS, agentId: A1,
      call: async (_fn, body) => ({ status: 200, data: { ok: true, retired: true, agent: { id: body.agent_id } } }),
    });
    assert.equal(line.name, "teardown_retire_smoke_hire");
    assert.equal(line.ok, true);
    assert.equal(line.detail.agent_id, A1);
  });

  it("a refusal is a red line with the reason carried", async () => {
    const line = await fx.retireHiredAgent({
      workspaceId: WS, agentId: A1,
      call: async () => ({ status: 403, data: { error: "owner only", reason: "owner_only" } }),
    });
    assert.equal(line.ok, false);
    assert.equal(line.detail.reason, "owner_only");
  });

  it("a response about a DIFFERENT agent is not a pass", async () => {
    const line = await fx.retireHiredAgent({
      workspaceId: WS, agentId: A1,
      call: async () => ({ status: 200, data: { ok: true, retired: true, agent: { id: A2 } } }),
    });
    assert.equal(line.ok, false);
  });

  it("a thrown request is a red line, not a crash", async () => {
    const line = await fx.retireHiredAgent({
      workspaceId: WS, agentId: A1,
      call: async () => { throw new Error("socket hang up"); },
    });
    assert.equal(line.ok, false);
    assert.match(line.detail.error, /socket hang up/);
  });

  it("nothing hired, nothing called", async () => {
    let calls = 0;
    const line = await fx.retireHiredAgent({ workspaceId: WS, agentId: null, call: async () => { calls += 1; } });
    assert.equal(calls, 0);
    assert.equal(line.detail.retired, null);
  });
});

describe("live-smoke retires exactly the agent it hired, in a finally-block", () => {
  it("records the id the hire returned", () => {
    assert.match(smokeSrc, /let smokeHiredId = null;/);
    assert.match(smokeSrc, /smokeHiredId = String\(hiredId\)/);
  });

  it("the hire sits inside a try whose finally retires smokeHiredId and pushes the line", () => {
    const tryAt = smokeSrc.indexOf("\ntry {\n");
    const hireAt = smokeSrc.indexOf('action: "hire_agent"');
    const finallyAt = smokeSrc.indexOf("\n} finally {\n");
    assert.ok(tryAt > 0 && tryAt < hireAt && hireAt < finallyAt, "hire_agent is not inside the try");
    const fin = smokeSrc.slice(finallyAt, smokeSrc.indexOf("\n}\n", finallyAt + 5));
    assert.match(fin, /results\.push\(await retireHiredAgent\(\{ call, workspaceId: meta\.workspace_id, agentId: smokeHiredId \}\)\)/);
    assert.ok(finallyAt < smokeSrc.indexOf("const failed = results.filter"), "the teardown line is pushed before the verdict is computed");
  });

  it("never retires by name — only by the returned id", () => {
    assert.doesNotMatch(smokeSrc, /selectSmokeAgents|retire_agent[^\n]*Smoke Hire/);
  });
});

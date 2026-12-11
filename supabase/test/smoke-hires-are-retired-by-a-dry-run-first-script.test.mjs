/**
 * The smoke hires already left in a company are retired by a script that is a
 * DRY RUN unless told otherwise, and that retires exactly the smoke hires.
 *
 * MEASURED 2026-10-12 (docs/loop/TRUTH-CHECK-2026-10-12.md, row 1): 44 of the
 * founder's 50 active employees were live-smoke hires. Cleaning them is a
 * production write the user approves separately; this holds the tool the user will run:
 *   · a dry run reads, prints the count and ids, and writes NOTHING;
 *   · --apply retires exactly the live "Smoke Hire" rows of THAT workspace,
 *     through `retire_agent` (the path their own Retire click takes), and
 *     nothing else: not "Smokey Test", not "Smoke Hire 2", not a smoke
 *     hire in another workspace, not one already retired;
 *   · after --apply it re-reads and reports how many remain;
 *   · a workspace CLI token is refused before any request (retire_agent is
 *     owner-only for it since 2026-09-17).
 *
 * The plane here is in memory: `retire_agent` flips status the way
 * _shared/agent-retire.ts does (archived/retired, row kept). No network.
 */
import { it, before, beforeEach } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WS = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const OTHER_WS = "ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const id = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

const SMOKE_1 = id(1);
const SMOKE_2 = id(2);
const SMOKE_RETIRED = id(3);
const SMOKEY = id(4);
const SMOKE_HIRE_2 = id(5);
const ADA = id(6);
const SMOKE_ELSEWHERE = id(7);

let mod;
before(async () => {
  mod = await import(pathToFileURL(join(ROOT, "scripts/retire-smoke-hires.mjs")).href);
});

function seed() {
  return [
    { id: SMOKE_1, workspace_id: WS, display_name: "Smoke Hire", status: "active", hire_phase: "ready" },
    { id: SMOKE_2, workspace_id: WS, display_name: "Smoke Hire", status: "active", hire_phase: "ready" },
    { id: SMOKE_RETIRED, workspace_id: WS, display_name: "Smoke Hire", status: "archived", hire_phase: "retired" },
    { id: SMOKEY, workspace_id: WS, display_name: "Smokey Test", status: "active", hire_phase: "ready" },
    { id: SMOKE_HIRE_2, workspace_id: WS, display_name: "Smoke Hire 2", status: "active", hire_phase: "ready" },
    { id: ADA, workspace_id: WS, display_name: "Ada", status: "active", hire_phase: "ready" },
    { id: SMOKE_ELSEWHERE, workspace_id: OTHER_WS, display_name: "Smoke Hire", status: "active", hire_phase: "ready" },
  ];
}

/** An in-memory plane. Every write is counted; `retire_agent` is the only one. */
function fakePlane({ refuse = false } = {}) {
  const agents = seed();
  const writes = [];
  const calls = [];
  return {
    agents,
    writes,
    calls,
    async listAgents(workspaceId) {
      return agents.filter((a) => a.workspace_id === workspaceId).map((a) => ({ ...a }));
    },
    async call(fn, body) {
      calls.push({ fn, body });
      if (refuse) return { status: 403, data: { error: "owner only", reason: "owner_only" } };
      if (fn !== "workspace" || body.action !== "retire_agent") return { status: 400, data: { error: "unexpected" } };
      const row = agents.find((a) => a.id === body.agent_id && a.workspace_id === body.workspace_id);
      if (!row) return { status: 404, data: { error: "employee not found in this workspace", reason: "agent_not_found" } };
      if (row.status === "archived") {
        return { status: 200, data: { ok: true, retired: false, already_retired: true, agent: { id: row.id } } };
      }
      row.status = "archived";
      row.hire_phase = "retired";
      writes.push(row.id);
      return { status: 200, data: { ok: true, retired: true, agent: { id: row.id } } };
    },
  };
}

let plane;
beforeEach(() => {
  plane = fakePlane();
});

describe("a dry run writes nothing", () => {
  it("is the default: no --apply, no apply", () => {
    const p = mod.parseRetireHiresArgs(["--workspace", WS]);
    assert.equal(p.ok, true);
    assert.equal(p.apply, false);
  });

  it("near-misses of --apply are refused, not applied", () => {
    assert.equal(mod.parseRetireHiresArgs(["--workspace", WS, "--apply=yes"]).ok, false);
    assert.equal(mod.parseRetireHiresArgs(["--workspace", WS, "--Apply"]).ok, false);
    assert.equal(mod.parseRetireHiresArgs(["--workspace", "not-a-uuid", "--apply"]).ok, false);
    assert.equal(mod.parseRetireHiresArgs(["--apply"]).ok, false);
  });

  it("prints the count and the ids, makes no write call, changes no row", async () => {
    const before = JSON.stringify(plane.agents);
    const { exitCode, report } = await mod.runRetireSmokeHires({ workspaceId: WS, apply: false, plane });
    assert.equal(exitCode, 0);
    assert.equal(report.mode, "dry-run");
    assert.equal(report.count, 2);
    assert.deepEqual(report.ids.sort(), [SMOKE_1, SMOKE_2].sort());
    assert.equal(report.writes, 0);
    assert.deepEqual(plane.calls, [], "a dry run sends no request to the write path");
    assert.deepEqual(plane.writes, []);
    assert.equal(JSON.stringify(plane.agents), before, "no row changed");
  });
});

describe("--apply retires exactly the smoke hires, through retire_agent", () => {
  it("retires the two live 'Smoke Hire' rows of this workspace and nothing else", async () => {
    const { exitCode, report } = await mod.runRetireSmokeHires({ workspaceId: WS, apply: true, plane });
    assert.equal(exitCode, 0);
    assert.deepEqual(plane.writes.sort(), [SMOKE_1, SMOKE_2].sort());
    assert.deepEqual(
      plane.calls.map((c) => c.body).sort((a, b) => a.agent_id.localeCompare(b.agent_id)),
      [SMOKE_1, SMOKE_2].sort().map((agent_id) => ({ action: "retire_agent", workspace_id: WS, agent_id })),
      "every write is a retire_agent on the workspace function, by id",
    );
    assert.equal(report.retired.length, 2);
    assert.ok(report.retired.every((r) => r.ok));
    assert.deepEqual(report.remaining, []);
    assert.equal(report.remaining_count, 0);
  });

  it("'Smokey Test' is untouched", async () => {
    await mod.runRetireSmokeHires({ workspaceId: WS, apply: true, plane });
    const smokey = plane.agents.find((a) => a.id === SMOKEY);
    assert.equal(smokey.status, "active");
    assert.equal(smokey.hire_phase, "ready");
    assert.ok(!plane.calls.some((c) => c.body.agent_id === SMOKEY));
  });

  it("'Smoke Hire 2', 'Ada', an already-retired hire and another workspace's hire are untouched", async () => {
    await mod.runRetireSmokeHires({ workspaceId: WS, apply: true, plane });
    for (const untouched of [SMOKE_HIRE_2, ADA, SMOKE_RETIRED, SMOKE_ELSEWHERE]) {
      assert.ok(!plane.calls.some((c) => c.body.agent_id === untouched), `${untouched} was sent a retire`);
    }
    assert.equal(plane.agents.find((a) => a.id === SMOKE_ELSEWHERE).status, "active");
    assert.equal(plane.agents.find((a) => a.id === SMOKE_HIRE_2).status, "active");
  });

  it("rows are retired, not deleted: every row is still there", async () => {
    await mod.runRetireSmokeHires({ workspaceId: WS, apply: true, plane });
    assert.equal(plane.agents.length, seed().length);
  });

  it("a refused retire is exit 1 and the remaining hires are named from a fresh read", async () => {
    const refusing = fakePlane({ refuse: true });
    const { exitCode, report } = await mod.runRetireSmokeHires({ workspaceId: WS, apply: true, plane: refusing });
    assert.equal(exitCode, 1);
    assert.ok(report.retired.every((r) => !r.ok && r.detail.reason === "owner_only"));
    assert.deepEqual(report.remaining.sort(), [SMOKE_1, SMOKE_2].sort());
  });

  it("an unreadable re-read is UNVERIFIED and exit 1, never a clean pass", async () => {
    let reads = 0;
    const flaky = fakePlane();
    const list = flaky.listAgents;
    flaky.listAgents = async (w) => {
      reads += 1;
      if (reads > 1) throw new Error("HTTP 503");
      return list(w);
    };
    const { exitCode, report } = await mod.runRetireSmokeHires({ workspaceId: WS, apply: true, plane: flaky });
    assert.equal(exitCode, 1);
    assert.equal(report.remaining_count, "UNVERIFIED");
  });
});

describe("only the owner's own token may retire", () => {
  it("a workspace CLI token is refused before any request", () => {
    assert.match(mod.ownerTokenRefusal("stwin_abc"), /CLI token/);
    assert.match(mod.ownerTokenRefusal(""), /--token-file/);
    assert.equal(mod.ownerTokenRefusal("eyJhbGciOi.owner.jwt"), null);
  });
});

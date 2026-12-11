/**
 * A FIXTURE MACHINE CAN BE ARCHIVED, AND BROUGHT BACK.
 *
 * `environments` had no status of any kind and no action removed or hid a
 * row, so machines registered by probes and harness runs under fixture labels
 * ("nulldiag", "harness-probe", …) sat in the Setup view's machine list for
 * good, and `retire-smoke-fixtures.mjs` could only print them.
 *
 * Now:
 *   1. `environments.archived_at` (20260928100000) — NULL listed, set archived;
 *   2. owner-only `archive_environment` / `restore_environment`, in neither
 *      machine-token list, workspace-scoped, never a delete;
 *   3. every list the Setup view reads — `list_environments`,
 *      `connection_health`, the OS brief — and hire's auto-pick read
 *      `archived_at is null`;
 *   4. `retire-smoke-fixtures.mjs --apply` archives the fixture labels through
 *      that action (still a dry run by default).
 *
 * The handler is EXECUTED under Deno through the real `workspace/index.ts`
 * (test/harness/supabase-plane/undo-probe.mjs); the cleanup script's logic is
 * executed here with an injected `call`, and the script itself is never run.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { undoProbeResults } from "./lib/undo-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

const WS = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const E1 = "e1e1e1e1-0000-4000-8000-000000000001";
const E2 = "e2e2e2e2-0000-4000-8000-000000000002";
const E3 = "e3e3e3e3-0000-4000-8000-000000000003";
const NOW = "2026-09-28T12:00:00.000Z";

let env;
let iam;
let fx;
let CODE;
let cleanupSrc;
before(async () => {
  env = await import(pathToFileURL(join(ROOT, "functions/_shared/environment-archive.ts")).href);
  iam = await import(pathToFileURL(join(ROOT, "functions/_shared/iam.ts")).href);
  fx = await import(pathToFileURL(join(ROOT, "scripts/smoke-fixtures.mjs")).href);
  CODE = stripComments(read("functions/workspace/index.ts"));
  cleanupSrc = read("scripts/retire-smoke-fixtures.mjs");
});

function block(action) {
  const at = CODE.indexOf(`action === "${action}"`);
  assert.ok(at > 0, `workspace has no ${action} action`);
  const next = CODE.indexOf("if (action === ", at + 30);
  return CODE.slice(at, next > at ? next : undefined);
}

describe("the column", () => {
  it("a migration adds environments.archived_at, nullable, and nothing else destructive", () => {
    const name = readdirSync(join(ROOT, "migrations")).find((f) => f.startsWith("20260928100000_"));
    assert.ok(name, "no 20260928100000 migration");
    const sql = stripComments(read(`migrations/${name}`)).replace(/--.*$/gm, "");
    assert.match(sql, /alter table public\.environments\s+add column if not exists archived_at timestamptz;/);
    assert.doesNotMatch(sql, /\bnot null\b|\bdrop\b|\bdelete\b|\btruncate\b/i);
  });
});

describe("the two transitions", () => {
  it("archive sets archived_at once; a second archive writes nothing", () => {
    const d = env.archiveEnvironmentDecision({ id: E1, archived_at: null }, NOW);
    assert.equal(d.kind, "archive");
    assert.deepEqual(d.patch, { archived_at: NOW });
    assert.equal(env.archiveEnvironmentDecision({ id: E1, archived_at: NOW }, NOW).kind, "already_archived");
    assert.equal(env.archiveEnvironmentDecision(null, NOW).kind, "not_found");
  });

  it("restore clears archived_at; a listed machine is not written", () => {
    const d = env.restoreEnvironmentDecision({ id: E1, archived_at: NOW });
    assert.equal(d.kind, "restore");
    assert.deepEqual(d.patch, { archived_at: null });
    assert.equal(env.restoreEnvironmentDecision({ id: E1, archived_at: null }).kind, "not_archived");
    assert.equal(env.restoreEnvironmentDecision({ id: E1 }).kind, "not_archived", "a row from before the column is listed");
  });

  it("the id must be a uuid", () => {
    assert.equal(env.environmentIdFrom(E1), E1);
    assert.equal(env.environmentIdFrom("nulldiag"), null);
    assert.equal(env.environmentIdFrom(undefined), null);
  });
});

describe("owner-only, under their own names", () => {
  for (const action of ["archive_environment", "restore_environment"]) {
    it(`${action} is owner-only and in neither machine-token list`, () => {
      assert.equal(iam.isOwnerOnlyAction(action), true);
      assert.equal(iam.SERVICE_TOKEN_OWNER_ACTIONS.includes(action), false);
      assert.equal(iam.CLI_TOKEN_OWNER_ACTIONS.includes(action), false);
    });
  }

  it("the handler gates before it reads, scopes every chain, guards the write, and never deletes", () => {
    const b = block("archive_environment");
    const gate = b.indexOf("requireOwnerMutation(auth, action, workspace)");
    assert.ok(gate > 0);
    assert.ok(b.indexOf('.from("environments")') > gate, "a read happens before the gate");
    const chains = b.split('.from("environments")').length - 1;
    const scoped = (b.match(/\.eq\("workspace_id", workspaceId\)/g) || []).length;
    assert.equal(chains, 3, "the read, the archive write, the restore write");
    assert.equal(scoped, chains);
    assert.match(b, /\.update\(decision\.patch\)\s*\.eq\("id", envId\)\.eq\("workspace_id", workspaceId\)\.is\("archived_at", null\)/);
    assert.match(b, /\.update\(decision\.patch\)\s*\.eq\("id", envId\)\.eq\("workspace_id", workspaceId\)\.not\("archived_at", "is", null\)/);
    assert.doesNotMatch(b, /\.delete\(/);
    for (const reason of ["environment_id_required", "environment_read_failed", "environment_not_found",
      "environment_archive_write_failed", "environment_restore_write_failed"]) {
      assert.match(b, new RegExp(`reason: "${reason}"`), reason);
    }
  });
});

describe("every list the Setup view reads leaves archived machines out", () => {
  const chain = (b, cols) => {
    const at = b.indexOf(`.from("environments")\n        .select("${cols}")`);
    assert.ok(at >= 0, `no environments read selecting ${cols}`);
    return b.slice(at, b.indexOf(";", at));
  };

  it("list_environments", () => {
    assert.match(chain(block("list_environments"), "id, machine_fingerprint, label, tools, last_seen_at"), /\.is\("archived_at", null\)/);
  });
  it("connection_health", () => {
    assert.match(chain(block("connection_health"), "id, label, last_seen_at, tools, machine_fingerprint"), /\.is\("archived_at", null\)/);
  });
  it("the OS brief", () => {
    const os = CODE.slice(CODE.indexOf('action === "os"'), CODE.indexOf('action === "create_policy"'));
    assert.match(chain(os, "id, machine_fingerprint, label, tools, last_seen_at"), /\.is\("archived_at", null\)/);
  });
  it("hire_agent's machine pick", () => {
    assert.match(chain(block("hire_agent"), "id, label, last_seen_at, tools"), /\.is\("archived_at", null\)/);
  });
});

describe("executed: the real workspace handler", () => {
  let probe;
  let r;
  before(() => { probe = undoProbeResults(); r = probe.results?.environments; });

  it("deno is installed, or this block proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "deno is not installed — every assertion in this block is NOT_MEASURED, not passing");
  });

  it("the control: both machines are listed before anything is archived", () => {
    assert.deepEqual([...r.before.list.ids].sort(), [r.real_id, r.fixture_id].sort());
    assert.equal(r.before.health.environments, 2);
    assert.deepEqual([...r.before.os.ids].sort(), [r.real_id, r.fixture_id].sort());
  });

  it("a member, the CLI token and another company's machine are refused, nothing written", () => {
    assert.equal(r.member.status, 403);
    assert.equal(r.member.reason, "owner_only");
    assert.equal(r.cli.status, 403);
    assert.equal(r.cli.reason, "owner_only");
    assert.equal(r.foreign.status, 404);
    assert.equal(r.foreign.reason, "environment_not_found");
    assert.equal(r.foreign_row_after, null);
  });

  it("archived: off list_environments, connection_health and the OS brief — and still in the table", () => {
    assert.equal(r.archive.status, 200, JSON.stringify(r.archive));
    assert.equal(r.archive.archived, true);
    assert.equal(r.archived_at_set, true);
    assert.equal(r.row_still_there, true, "archive deleted the row");
    assert.deepEqual(r.during.list.ids, [r.real_id]);
    assert.equal(r.during.health.environments, 1);
    assert.deepEqual(r.during.os.ids, [r.real_id]);
  });

  it("a second archive writes nothing; restore brings it back; a second restore writes nothing", () => {
    assert.equal(r.again.archived, false);
    assert.equal(r.again.already_archived, true);
    assert.equal(r.restore.status, 200);
    assert.equal(r.restore.restored, true);
    assert.deepEqual([...r.after.list.ids].sort(), [r.real_id, r.fixture_id].sort());
    assert.equal(r.after.health.environments, 2);
    assert.deepEqual([...r.after.os.ids].sort(), [r.real_id, r.fixture_id].sort());
    assert.equal(r.restore_again.restored, false);
    assert.equal(r.restore_again.already_listed, true);
  });
});

describe("retire-smoke-fixtures --apply archives the fixture machines", () => {
  const ENVS = [
    { id: E1, label: "nulldiag", archived_at: null },
    { id: E2, label: "Sam's MacBook", archived_at: null },
    { id: E3, label: "harness-probe", archived_at: NOW },
    { id: "not-a-uuid", label: "diag" },
  ];

  it("selection leaves an already-archived fixture out", () => {
    assert.deepEqual(fx.selectFixtureEnvironments(ENVS).map((e) => e.id), [E1, "not-a-uuid"]);
  });

  it("a dry run makes no request, and says what --apply would do", async () => {
    let calls = 0;
    const report = await fx.runCleanup({ agents: [], environments: ENVS, apply: false, workspaceId: WS, call: async () => { calls += 1; } });
    assert.equal(calls, 0);
    assert.deepEqual(report.archived, []);
    assert.match(report.environments_action, /listed only/);
    assert.match(report.environments_action, /archive_environment/);
  });

  it("--apply sends archive_environment for each fixture uuid, by id, and nothing else", async () => {
    const sent = [];
    const report = await fx.runCleanup({
      agents: [], environments: ENVS, apply: true, workspaceId: WS,
      call: async (fn, body) => {
        sent.push({ fn, body });
        return { status: 200, data: { ok: true, archived: true, environment: { id: body.environment_id } } };
      },
    });
    assert.deepEqual(sent, [{ fn: "workspace", body: { action: "archive_environment", workspace_id: WS, environment_id: E1 } }]);
    assert.equal(report.archived.length, 2);
    assert.equal(report.archived[0].ok, true);
    assert.equal(report.archived[1].ok, false, "an id that is not a uuid is a red line, not a request");
    assert.match(report.archived[1].detail.error, /not a uuid/);
    assert.match(report.environments_action, /^archived through archive_environment/);
  });

  it("a refusal, a different machine, and a thrown request are each a red line", async () => {
    const refused = await fx.archiveFixtureEnvironment({ workspaceId: WS, environmentId: E1, call: async () => ({ status: 403, data: { reason: "owner_only" } }) });
    assert.equal(refused.ok, false);
    assert.equal(refused.detail.reason, "owner_only");
    const other = await fx.archiveFixtureEnvironment({ workspaceId: WS, environmentId: E1, call: async () => ({ status: 200, data: { ok: true, archived: true, environment: { id: E2 } } }) });
    assert.equal(other.ok, false);
    const thrown = await fx.archiveFixtureEnvironment({ workspaceId: WS, environmentId: E1, call: async () => { throw new Error("socket hang up"); } });
    assert.equal(thrown.ok, false);
    assert.match(thrown.detail.error, /socket hang up/);
  });

  it("the CLI reads archived_at and fails on a failed archive as it does on a failed retire", () => {
    assert.match(cleanupSrc, /restSelect\("environments", "id,label,last_seen_at,archived_at"\)/);
    assert.match(cleanupSrc, /const failed = \[\.\.\.report\.retired, \.\.\.report\.archived\]\.filter\(\(r\) => !r\.ok\);/);
    assert.match(cleanupSrc, /let call = null;\s*if \(args\.apply\)/, "the caller still exists only under --apply");
  });
});

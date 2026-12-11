/**
 * A DRAFT PR IS ASKED FOR BY THE OWNER, AND HANDED TO THE WORKER.
 *
 * Wave 2 built `morning run --draft-pr` (morning/lib/draft-pr.js): after a
 * PASS, push a new branch `morning/<mission>` to the repository's remote and
 * open a DRAFT pull request with the receipt as the body. A mission queued
 * from the cloud could not ask for it — nothing on the mission row said so,
 * and the claim did not carry it. This file holds the plane's half:
 *
 *   P1  the door (`start_machine_mission`) stores `draft_pr` true only when the
 *       owner sent the JSON boolean true; absent and false store no ask; a
 *       value that only looks like yes ("yes", "true", 1, {}, [true]) is a 400
 *       named `draft_pr_not_boolean`, before the run reservation and before
 *       any row.
 *   P2  only the owner of the workspace writes it: company B's owner naming
 *       A's workspace and a non-owner member of A are refused and write no
 *       row (control: B's owner at B's own workspace is answered 200).
 *   P3  the claim and the heartbeat reclaim carry `draft_pr` as a boolean;
 *       a row from before the column and a stored non-boolean travel as
 *       false; B's CLI token learns nothing about A's mission.
 *   P4  A's owner reads it back on mission_detail; B's owner reads nothing.
 *   P5  the database: NOT NULL DEFAULT false, type boolean — a row nobody
 *       asked for reads false, and NULL is refused — on a real throwaway
 *       cluster lent by `npm run check:migrations`.
 *
 * P1–P4 execute the real handlers under Deno against the supabase-fake
 * (`test/harness/supabase-plane/draft-pr-opt-in-probe.mjs`). A missing deno
 * is a red, never a pass. P5 skips by name where PostgreSQL 16 is absent —
 * a NOT_MEASURED the runner prints, not a green.
 *
 * RED WITHOUT THE CHANGE: with `_shared/draft-pr.ts` absent the probe cannot
 * import the handlers; with the gate removed from `start_machine_mission`
 * P1's refusals and P2's control fail; with the claim lines removed from
 * `report/index.ts` P3 fails on `has: false`; with the migration absent P5
 * fails on the missing column.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const PROBE = join(ROOT, "test", "harness", "supabase-plane", "draft-pr-opt-in-probe.mjs");
const MIGRATION = join(ROOT, "supabase", "migrations", "20261007140000_a_draft_pr_is_asked_for_per_mission.sql");

let probe = null;
let probeError = null;
before(() => {
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
    });
    probe = JSON.parse(out.trim().split("\n").pop());
  } catch (e) {
    probeError = e;
  }
});

function results() {
  assert.ok(probe, `the probe did not run — NOT_MEASURED, and red on purpose: ${probeError?.message || "no output"}`
    + `${probeError?.stderr ? `\n${String(probeError.stderr).slice(-1500)}` : ""}`);
  return probe;
}

describe("P1 the door stores their answer, and refuses one it would have to guess", () => {
  it("draft_pr: true is stored true and answered true", () => {
    const { asked } = results().start;
    assert.equal(asked.status, 200);
    assert.equal(asked.stored, true);
    assert.equal(asked.answered, true);
  });

  it("absent and false store no ask, and the answer says false", () => {
    for (const [what, r] of Object.entries({ absent: results().start.absent, no: results().start.no })) {
      assert.equal(r.status, 200, `${what}: ${JSON.stringify(r)}`);
      assert.notEqual(r.stored, true, `${what}: a mission that did not ask was stored as asking`);
      assert.equal(r.answered, false, `${what}: the answer must be the boolean false, not absent`);
    }
  });

  it("a value that only looks like yes is a 400 by name — no row, no run reserved", () => {
    const cases = results().start.looksLikeYes;
    assert.deepEqual(Object.keys(cases).sort(), ["array", "number 1", "object", "string true", "string yes"]);
    for (const [what, r] of Object.entries(cases)) {
      assert.equal(r.status, 400, `${what}: ${JSON.stringify(r)}`);
      assert.equal(r.reason, "draft_pr_not_boolean", what);
      assert.match(r.error, /nothing was queued/, `${what}: the refusal must say nothing was queued`);
      assert.match(r.error, /pushes a new branch/, `${what}: the refusal must say what asking does`);
      assert.equal(r.rowsAdded, 0, `${what}: a refused ask wrote a mission`);
      assert.equal(r.runsReserved, 0, `${what}: a refused ask spent a run`);
    }
  });
});

describe("P2 only the owner of the workspace asks", () => {
  it("company B's owner naming A's workspace is refused and writes nothing in A", () => {
    const t = results().tenancy;
    assert.equal(t.bAtA.status, 403, t.bAtA.text);
    assert.equal(t.aRowsAdded, 0);
  });

  it("a non-owner member of A is refused by the owner gate", () => {
    const t = results().tenancy;
    assert.equal(t.memberAtA.status, 403, t.memberAtA.text);
    assert.match(t.memberAtA.text, /owner_only/);
  });

  it("CONTROL — B's owner at B's own workspace is answered, so the refusals are about A", () => {
    const t = results().tenancy;
    assert.equal(t.bOwn.status, 200);
    assert.equal(t.bOwn.stored, true);
    assert.equal(t.bOwnRowWorkspace, true);
    assert.equal(t.bRowsAdded, 1);
    assert.equal(results().bRowsAskingForAWork, 0);
  });
});

describe("P3 the claim hands the worker the stored answer, as a boolean", () => {
  it("a fresh claim of a mission that asked carries draft_pr: true", () => {
    const c = results().claim.asked;
    assert.equal(c.status, 200);
    assert.equal(c.has, true);
    assert.equal(c.draft_pr, true);
  });

  it("a fresh claim of a mission that did not ask carries draft_pr: false — present, not absent", () => {
    const c = results().claim.absent;
    assert.equal(c.status, 200);
    assert.equal(c.has, true);
    assert.equal(c.draft_pr, false);
  });

  it("the heartbeat reclaim carries it again — a restarted worker has only this answer", () => {
    const c = results().claim.reclaim;
    assert.equal(c.status, 200);
    assert.equal(c.already_claimed, true, "HARNESS: this was not the heartbeat path");
    assert.equal(c.draft_pr, true);
  });

  it("a row from before the column, and a stored string 'true', travel as false", () => {
    for (const [what, c] of Object.entries({ preColumn: results().claim.preColumn, stringYes: results().claim.stringYes })) {
      assert.equal(c.status, 200, `${what}: ${JSON.stringify(c)}`);
      assert.equal(c.has, true, what);
      assert.equal(c.draft_pr, false, `${what}: only a stored boolean true is a yes`);
    }
  });

  it("company B's CLI token is told nothing about A's mission, and takes no lease", () => {
    const b = results().claim.bClaimsA;
    assert.notEqual(b.status, 200, b.text);
    assert.equal(b.has, false, b.text);
    assert.equal(b.leakedGoal, false, b.text);
    assert.equal(b.leaseAfterB, null);
  });
});

describe("P4 the owner reads it back; the other company reads nothing", () => {
  it("mission_detail for A's owner carries draft_pr: true", () => {
    const d = results().detail;
    assert.equal(d.own.status, 200);
    assert.equal(d.own.draft_pr, true);
  });

  it("B's owner — naming A's workspace or their own — gets no mission and no field", () => {
    const d = results().detail;
    assert.equal(d.bAtA.status, 403, d.bAtA.text);
    assert.equal(d.bAtA.mentionsDraft, false);
    assert.equal(d.bOwnWs.status, 404, d.bOwnWs.text);
    assert.equal(d.bOwnWs.mentionsDraft, false);
  });

  it("nothing in the probe touched the real network", () => {
    assert.equal(results().fetchCalls, 0);
  });
});

describe("P5 the column, as the database holds it", () => {
  it("the migration adds a NOT NULL boolean defaulting to false, and says what asking is not", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    assert.match(sql, /add column if not exists draft_pr boolean not null default false;/);
    assert.match(sql, /comment on column public\.missions\.draft_pr is/);
    assert.match(sql, /Asking is not opening/);
    assert.match(sql, /DEPLOY ORDER/);
  });

  it("the shared module only ever says yes for the boolean true", async () => {
    const m = await import(pathToFileURL(join(ROOT, "supabase", "functions", "_shared", "draft-pr.ts")).href);
    assert.deepEqual(m.draftPrGate(undefined), { ok: true, value: false });
    assert.deepEqual(m.draftPrGate(null), { ok: true, value: false });
    assert.deepEqual(m.draftPrGate(true), { ok: true, value: true });
    assert.deepEqual(m.draftPrGate(false), { ok: true, value: false });
    for (const v of ["yes", "true", 1, 0, {}, [true], "false"]) {
      assert.equal(m.draftPrGate(v).ok, false, JSON.stringify(v));
    }
    assert.equal(m.draftPrForWorker({ draft_pr: true }), true);
    for (const row of [{ draft_pr: false }, { draft_pr: "true" }, { draft_pr: 1 }, {}, null, undefined]) {
      assert.equal(m.draftPrForWorker(row), false, JSON.stringify(row));
    }
  });

  const MISSING = ["initdb", "pg_ctl", "psql"].filter((t) => spawnSync("which", [t]).status !== 0);
  it(
    "on a real throwaway cluster: an unasked row reads false, NULL is refused, the type is boolean",
    {
      skip: MISSING.length
        ? `NOT_MEASURED — ${MISSING.join(", ")} not on PATH; scripts/migrations-apply-check.sh needs PostgreSQL 16`
        : undefined,
      timeout: 300_000,
    },
    () => {
      const dir = mkdtempSync(join(tmpdir(), "st-draft-pr-cluster-"));
      const keep = join(dir, "cluster.env");
      let env = null;
      try {
        const applied = spawnSync("npm", ["run", "check:migrations"], {
          cwd: ROOT,
          /* Its own port: the other cluster suites in this directory run in
           * parallel under `node --test` and default to the same one. */
          env: { ...process.env, ST_KEEP_CLUSTER: keep, PGPORT_CHECK: String(56000 + (process.pid % 1000)) },
          encoding: "utf8",
          timeout: 240_000,
        });
        assert.equal(applied.status, 0, `the migration gate did not pass:\n${applied.stdout}\n${applied.stderr}`);
        assert.ok(existsSync(keep), "the gate passed but lent no cluster");
        env = Object.fromEntries(readFileSync(keep, "utf8").trim().split("\n").filter(Boolean)
          .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
        const sql = `
insert into public.workspaces (id, name, owner_email)
values ('e1e1e1e1-0000-0000-0000-000000000001', 'matrix-draft-pr', 'd@example.com');
insert into public.missions (id, workspace_id, source, kind, status, title, goal)
values ('e1e1e1e1-0000-0000-0000-000000000002', 'e1e1e1e1-0000-0000-0000-000000000001',
        'cli', 'machine_queue', 'running', 'd', 'd');
do $$
declare v boolean; t text; n text; d text;
begin
  select draft_pr into v from public.missions where id = 'e1e1e1e1-0000-0000-0000-000000000002';
  if v is distinct from false then raise exception 'an unasked row reads %', v; end if;
  select data_type, is_nullable, column_default into t, n, d
    from information_schema.columns
   where table_schema = 'public' and table_name = 'missions' and column_name = 'draft_pr';
  if t is distinct from 'boolean' or n is distinct from 'NO' or d is distinct from 'false' then
    raise exception 'draft_pr is % nullable=% default=%', t, n, d;
  end if;
  begin
    update public.missions set draft_pr = null where id = 'e1e1e1e1-0000-0000-0000-000000000002';
    raise exception 'NULL was accepted into draft_pr';
  exception when not_null_violation then null;
  end;
  update public.missions set draft_pr = true where id = 'e1e1e1e1-0000-0000-0000-000000000002';
  select draft_pr into v from public.missions where id = 'e1e1e1e1-0000-0000-0000-000000000002';
  if v is not true then raise exception 'an ask was not kept: %', v; end if;
  raise notice 'matrix(draft_pr): ok';
end $$;`;
        const r = spawnSync("psql", [
          "-h", env.ST_PG_SOCK, "-p", env.ST_PG_PORT, "-U", "postgres", "-d", env.ST_PG_DB,
          "-v", "ON_ERROR_STOP=1", "-c", sql,
        ], { encoding: "utf8" });
        const said = `${r.stdout || ""}\n${r.stderr || ""}`;
        assert.equal(r.status, 0, said);
        assert.match(said, /matrix\(draft_pr\): ok/, "the matrix ran no assertion");
      } finally {
        if (env?.ST_PG_DATA) spawnSync("pg_ctl", ["-D", env.ST_PG_DATA, "-m", "immediate", "stop"], { encoding: "utf8" });
        if (env?.ST_PG_TMP) rmSync(env.ST_PG_TMP, { recursive: true, force: true });
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

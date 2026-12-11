/**
 * THE DRAFT PR OUTCOME REACHES THE PLANE — and only in the shape their page can
 * render honestly, and only from the worker running their mission.
 *
 * Wave 3 carried their opt-in from Employee Chat to the worker
 * (`missions.draft_pr`). What the worker then did — opened the PR, or refused:
 * no remote, gh not signed in, the push failed, `gh pr create` failed with the
 * branch left on the remote — stayed on their machine. This file holds the
 * plane's half of carrying it back:
 *
 *   O1  `steps` stores the three shapes on `missions.draft_pr_outcome`, and the
 *       marked step is a note whatever kind it was sent as.
 *   O2  every malformed outcome — http, a look-alike host, an issues link, a
 *       query, a fragment, javascript:, a sentence for a reason, an unknown
 *       word, an extra key, two in one batch — is a 400
 *       `draft_pr_outcome_malformed` and writes NOTHING, step included.
 *   O3  a mission the user did not ask on: 409 `draft_pr_not_asked`, nothing written.
 *   O4  a foreign workspace cannot write it: B's CLI token, a wrong or missing
 *       claim token (on a queued mission AND on a locally started one, where
 *       only the outcome's own token check stands), A's owner's browser
 *       session, a closed mission.
 *   O5  mission_detail: A's owner and member read it; B reads nothing; a row
 *       that did not ask says nothing whatever the column holds.
 *   O6  the database: the CHECK refuses the same malformed shapes, refuses an
 *       outcome on an unasked row, and a browser role cannot write the column
 *       — on a real throwaway cluster lent by `npm run check:migrations`.
 *   O7  one vocabulary: the migration's CHECK, report/index.ts, the mission
 *       page and morning's `draftPrOutcomeForPlane` name the same reason words
 *       and the same URL pattern.
 *
 * O1–O5 execute the real handlers under Deno against the supabase-fake
 * (`test/harness/supabase-plane/draft-pr-outcome-probe.mjs`). A missing deno is
 * a red, never a pass. O6 skips by name where PostgreSQL 16 is absent — a
 * NOT_MEASURED the runner prints, not a green.
 *
 * RED WITHOUT THE CHANGE: with the steps-handler block removed, O1 stores
 * nothing and O2/O3/O4-local write the step; with the mission_detail lines
 * removed O5 reads no `draft_pr_outcome`; with the migration absent O6 fails
 * on the missing column and O7 on the missing file.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageDir } from "../../bin/packages.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
const PROBE = join(ROOT, "test", "harness", "supabase-plane", "draft-pr-outcome-probe.mjs");
const MIGRATION = join(ROOT, "supabase", "migrations", "20261007150000_a_draft_pr_outcome_is_what_the_worker_reported.sql");
const REPORT = join(ROOT, "supabase", "functions", "report", "index.ts");
const VIEW = join(ROOT, "src", "components", "os", "views", "MissionDetailView.jsx");
const MORNING_DRAFT_PR = join(packageDir("morning", ROOT), "lib", "draft-pr.js");

const PR_URL = "https://github.com/acme/app/pull/42";
const REASONS = [
  "not_passed", "no_receipt", "nothing_to_propose", "git_failed", "no_remote", "ambiguous_remote",
  "gh_missing", "gh_failed", "gh_not_authenticated", "detached_head", "on_mission_branch",
  "push_failed", "pr_create_failed", "error",
];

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

describe("O1 the worker's outcome is stored on their mission", () => {
  const CASES = {
    opened: { opened: true, url: PR_URL },
    openedNoUrl: { opened: true, url: null },
    refused: { opened: false, reason: "no_remote" },
    prFailed: { opened: false, reason: "pr_create_failed" },
    asVerify: { opened: false, reason: "gh_not_authenticated" },
  };
  for (const [what, want] of Object.entries(CASES)) {
    it(`${what}: 200, recorded, stored exactly`, () => {
      const r = results().store[what];
      assert.equal(r.claimSaidAsked, true, "HARNESS: the mission did not ask");
      assert.equal(r.status, 200, r.text);
      assert.equal(r.recorded, true, r.text);
      assert.deepEqual(r.stored, want);
      assert.equal(r.written, 1, "the outcome step itself is on the timeline");
    });
  }

  it("the outcome step is a note even when it was sent as kind verify — never evidence", () => {
    assert.deepEqual(results().store.asVerify.stepKinds, ["note", "note"]);
  });
});

describe("O2 a malformed outcome is refused, and nothing is written", () => {
  it("every case is a 400 by name, stores nothing, and writes no step — not even the ordinary one beside it", () => {
    const { cases } = results().malformed;
    assert.ok(Object.keys(cases).length >= 22, `HARNESS: only ${Object.keys(cases).length} cases ran`);
    for (const [what, r] of Object.entries(cases)) {
      assert.equal(r.status, 400, `${what}: ${JSON.stringify(r)}`);
      assert.equal(r.reason, "draft_pr_outcome_malformed", what);
      assert.equal(r.stored, "(absent)", `${what}: a refused outcome was stored`);
      assert.equal(r.stepsAdded, 0, `${what}: a refused batch wrote a step`);
    }
  });

  it("the malformed URLs named in the task are among them", () => {
    const { cases } = results().malformed;
    for (const what of ["http, not https", "a look-alike host", "an issues link", "javascript:", "a query string"]) {
      assert.ok(cases[what], `missing case: ${what}`);
    }
  });

  it("CONTROL — the same mission and token store a well-formed outcome, so the refusals were about shape", () => {
    const { control } = results().malformed;
    assert.equal(control.status, 200);
    assert.deepEqual(control.stored, { opened: false, reason: "push_failed" });
  });
});

describe("O3 a mission the user did not ask on records no outcome", () => {
  it("409 draft_pr_not_asked; nothing stored; the refused step is not written", () => {
    const r = results().notAsked;
    assert.equal(r.claimSaidAsked, false, "HARNESS: this mission asked");
    assert.equal(r.status, 409);
    assert.equal(r.reason, "draft_pr_not_asked");
    assert.equal(r.stored, "(absent)");
    assert.equal(r.ordinaryStatus, 200, "CONTROL: an ordinary step on the same mission is written");
    assert.equal(r.stepsAfterRefusal, 0);
  });
});

describe("O4 only that mission's worker credential writes it", () => {
  it("company B's CLI token, a wrong claim token, no claim token, and A's owner's browser session write nothing", () => {
    const t = results().tenancy;
    assert.equal(t.bCli.status, 404, t.bCli.text);
    assert.equal(t.wrongToken.status, 403, t.wrongToken.text);
    assert.equal(t.noToken.status, 403, t.noToken.text);
    assert.equal(t.ownerJwt.status, 403, t.ownerJwt.text);
    assert.equal(t.afterAll.stored, "(absent)");
    assert.equal(t.afterAll.steps, 1, "only the plan step the start wrote");
  });

  it("a closed mission is refused: steps stop at the close", () => {
    const c = results().tenancy.onClosed;
    assert.equal(c.status, 409);
    assert.equal(c.stored, "(absent)");
    assert.equal(c.steps, 0);
  });

  it("a locally started mission (not machine_queue): no token and a wrong token are refused by the outcome's own check", () => {
    const l = results().tenancy.local;
    assert.equal(l.noToken.status, 403, l.noToken.text);
    assert.match(l.noToken.text, /draft pull request outcome/);
    assert.equal(l.wrongToken.status, 403, l.wrongToken.text);
    assert.deepEqual(l.afterRefusals, { stored: "(absent)", steps: 0 });
    assert.equal(l.right.status, 200, "CONTROL: the token that holds the lease is answered");
    assert.deepEqual(l.right.stored, { opened: false, reason: "gh_missing" });
  });

  it("nothing in the probe touched the real network", () => {
    assert.equal(results().fetchCalls, 0);
  });
});

describe("O5 read within the workspace, and nowhere else", () => {
  it("A's owner and A's member read the outcome on mission_detail", () => {
    const d = results().detail;
    for (const who of ["own", "member"]) {
      assert.equal(d[who].status, 200, who);
      assert.equal(d[who].draft_pr, true, who);
      assert.deepEqual(d[who].draft_pr_outcome, { opened: true, url: PR_URL }, who);
    }
    assert.deepEqual(d.refusedOwn.draft_pr_outcome, { opened: false, reason: "no_remote" });
  });

  it("company B — its owner at A's workspace, at their own, and its CLI token — reads nothing", () => {
    const d = results().detail;
    assert.equal(d.bAtA.status, 403);
    assert.equal(d.bOwnWs.status, 404);
    assert.equal(d.bCli.status, 404);
    for (const who of ["bAtA", "bOwnWs", "bCli"]) assert.equal(d[who].leaksUrl, false, who);
  });

  it("a row that did not ask says nothing, whatever the column holds", () => {
    const u = results().detail.unasked;
    assert.equal(u.status, 200);
    assert.equal(u.draft_pr, false);
    assert.equal(u.draft_pr_outcome, null);
    assert.equal(u.leaksUrl, false, "the stray value reached the wire on the mission row");
  });
});

describe("O6 the column, as the database holds it", () => {
  it("the migration adds a nullable jsonb with a named shape CHECK and says what it does not prove", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    assert.match(sql, /add column if not exists draft_pr_outcome jsonb;/);
    assert.match(sql, /add constraint missions_draft_pr_outcome_shape check/);
    assert.match(sql, /draft_pr is true/);
    assert.match(sql, /WHAT THIS DOES NOT PROVE/);
    assert.match(sql, /DEPLOY ORDER/);
  });

  const MISSING = ["initdb", "pg_ctl", "psql"].filter((t) => spawnSync("which", [t]).status !== 0);
  it(
    "on a real throwaway cluster: good shapes store, malformed ones and an unasked row are refused, a browser role writes nothing",
    {
      skip: MISSING.length
        ? `NOT_MEASURED — ${MISSING.join(", ")} not on PATH; scripts/migrations-apply-check.sh needs PostgreSQL 16`
        : undefined,
      timeout: 300_000,
    },
    () => {
      const dir = mkdtempSync(join(tmpdir(), "st-draft-pr-outcome-cluster-"));
      const keep = join(dir, "cluster.env");
      let env = null;
      try {
        const applied = spawnSync("npm", ["run", "check:migrations"], {
          cwd: ROOT,
          env: { ...process.env, ST_KEEP_CLUSTER: keep, PGPORT_CHECK: String(57000 + (process.pid % 1000)) },
          encoding: "utf8",
          timeout: 240_000,
        });
        assert.equal(applied.status, 0, `the migration gate did not pass:\n${applied.stdout}\n${applied.stderr}`);
        assert.ok(existsSync(keep), "the gate passed but lent no cluster");
        env = Object.fromEntries(readFileSync(keep, "utf8").trim().split("\n").filter(Boolean)
          .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
        const lit = (v) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
        const GOOD = [
          { opened: true, url: PR_URL },
          { opened: true, url: null },
          ...REASONS.map((reason) => ({ opened: false, reason })),
        ];
        const BAD = [
          { opened: true, url: "http://github.com/acme/app/pull/1" },
          { opened: true, url: "https://github.com.evil.example/acme/app/pull/1" },
          { opened: true, url: "https://evil.example/github.com/acme/app/pull/1" },
          { opened: true, url: "https://github.com/acme/app/issues/1" },
          { opened: true, url: "https://github.com/acme/app/pull/1?x=1" },
          { opened: true, url: "https://github.com/acme/app/pull/1#x" },
          { opened: true, url: "https://github.com/acme/app/pull/1/" },
          { opened: true, url: "https://github.com/acme/app/pull/0" },
          { opened: true, url: "javascript:alert(1)" },
          { opened: true, url: ` ${PR_URL}` },
          { opened: true, url: `${PR_URL}\n` },
          { opened: true, url: 42 },
          { opened: true },
          { opened: true, url: PR_URL, reason: "no_remote" },
          { opened: "true", url: PR_URL },
          { opened: false, reason: "the push failed" },
          { opened: false, reason: "network_down" },
          { opened: false, reason: "push_failed", url: PR_URL },
          { opened: false },
          [true, PR_URL],
          PR_URL,
          true,
        ];
        const ASKED = "f2f2f2f2-0000-0000-0000-000000000002";
        const UNASKED = "f2f2f2f2-0000-0000-0000-000000000003";
        const sql = `
insert into public.workspaces (id, name, owner_email)
values ('f2f2f2f2-0000-0000-0000-000000000001', 'matrix-draft-pr-outcome', 'o@example.com');
insert into public.missions (id, workspace_id, source, kind, status, title, goal, draft_pr)
values ('${ASKED}', 'f2f2f2f2-0000-0000-0000-000000000001', 'cli', 'machine_queue', 'running', 'o', 'o', true),
       ('${UNASKED}', 'f2f2f2f2-0000-0000-0000-000000000001', 'cli', 'machine_queue', 'running', 'o', 'o', false);
do $$
declare v jsonb; t text; n text;
begin
  select draft_pr_outcome into v from public.missions where id = '${ASKED}';
  if v is not null then raise exception 'a new row carries an outcome: %', v; end if;
  select data_type, is_nullable into t, n from information_schema.columns
   where table_schema = 'public' and table_name = 'missions' and column_name = 'draft_pr_outcome';
  if t is distinct from 'jsonb' or n is distinct from 'YES' then raise exception 'draft_pr_outcome is % nullable=%', t, n; end if;
${GOOD.map((g, i) => `
  update public.missions set draft_pr_outcome = ${lit(g)} where id = '${ASKED}';
  select draft_pr_outcome into v from public.missions where id = '${ASKED}';
  if v is distinct from ${lit(g)} then raise exception 'good #${i} was not kept: %', v; end if;`).join("")}
${BAD.map((b, i) => `
  begin
    update public.missions set draft_pr_outcome = ${lit(b)} where id = '${ASKED}';
    raise exception 'bad #${i} was accepted: %', ${lit(b)}::text;
  exception when check_violation then null;
  end;`).join("")}
  begin
    update public.missions set draft_pr_outcome = ${lit({ opened: true, url: PR_URL })} where id = '${UNASKED}';
    raise exception 'an outcome was stored on a row that did not ask';
  exception when check_violation then null;
  end;
  begin
    update public.missions set draft_pr = false where id = '${ASKED}';
    raise exception 'un-asking left an outcome on the row';
  exception when check_violation then null;
  end;
  update public.missions set draft_pr_outcome = null where id = '${ASKED}';
  raise notice 'matrix(draft_pr_outcome): ok · ${GOOD.length} kept · ${BAD.length + 2} refused';
end $$;
set role authenticated;
update public.missions set draft_pr_outcome = ${lit({ opened: true, url: PR_URL })} where id = '${ASKED}';
reset role;
do $$
declare v jsonb;
begin
  select draft_pr_outcome into v from public.missions where id = '${ASKED}';
  if v is not null then raise exception 'a browser role wrote the outcome: %', v; end if;
  raise notice 'matrix(draft_pr_outcome, authenticated): wrote nothing';
end $$;`;
        const r = spawnSync("psql", [
          "-h", env.ST_PG_SOCK, "-p", env.ST_PG_PORT, "-U", "postgres", "-d", env.ST_PG_DB,
          "-v", "ON_ERROR_STOP=1", "-c", sql,
        ], { encoding: "utf8" });
        const said = `${r.stdout || ""}\n${r.stderr || ""}`;
        assert.equal(r.status, 0, said);
        assert.match(said, /matrix\(draft_pr_outcome\): ok · 16 kept · 24 refused/, `the matrix ran no assertion:\n${said}`);
        assert.match(said, /matrix\(draft_pr_outcome, authenticated\): wrote nothing/, said);
      } finally {
        if (env?.ST_PG_DATA) spawnSync("pg_ctl", ["-D", env.ST_PG_DATA, "-m", "immediate", "stop"], { encoding: "utf8" });
        if (env?.ST_PG_TMP) rmSync(env.ST_PG_TMP, { recursive: true, force: true });
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe("O7 one vocabulary, four places", () => {
  const sortedQuoted = (text, re) => [...text.matchAll(re)].map((m) => m[1]).sort();

  it("the migration's CHECK names exactly the reason words", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const open = "->> 'reason') in (";
    const at = sql.indexOf(open);
    assert.ok(at > 0, "the CHECK has no reason list");
    const list = sql.slice(at + open.length, sql.indexOf(")", at + open.length));
    assert.deepEqual(sortedQuoted(list, /'([a-z_]+)'/g), [...REASONS].sort());
  });

  it("report/index.ts names exactly the reason words", () => {
    const src = readFileSync(REPORT, "utf8");
    const at = src.indexOf("const DRAFT_PR_OUTCOME_REASONS = Object.freeze([");
    assert.ok(at > 0, "report/index.ts has no DRAFT_PR_OUTCOME_REASONS");
    const list = src.slice(at, src.indexOf("])", at));
    assert.deepEqual(sortedQuoted(list, /"([a-z_]+)"/g), [...REASONS].sort());
  });

  it("the mission page has words for exactly the reason words", () => {
    const src = readFileSync(VIEW, "utf8");
    const at = src.indexOf("const WHY = {");
    assert.ok(at > 0, "the mission page has no WHY map");
    const list = src.slice(at, src.indexOf("};", at));
    assert.deepEqual(sortedQuoted(list, /^\s*([a-z_]+):/gm), [...REASONS].sort());
  });

  it("the same URL pattern in the CHECK, the Edge and the page", () => {
    const PATTERN = "^https://github\\.com/[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}/pull/[1-9][0-9]{0,9}$";
    assert.ok(readFileSync(MIGRATION, "utf8").includes(`'${PATTERN}'`), "migration");
    const asJs = `/${PATTERN.replace(/\//g, "\\/")}/`;
    assert.ok(readFileSync(REPORT, "utf8").includes(asJs), `report/index.ts lacks ${asJs}`);
    assert.ok(readFileSync(VIEW, "utf8").includes(asJs), `MissionDetailView.jsx lacks ${asJs}`);
  });

  it("morning's draftPrOutcomeForPlane speaks the same words and pattern, when morning is beside this checkout", async (t) => {
    if (!existsSync(MORNING_DRAFT_PR)) {
      t.skip("NOT_MEASURED: packages/morning/lib/draft-pr.js is not in this checkout; the lists above carry the plane's half");
      return;
    }
    const m = await import(pathToFileURL(MORNING_DRAFT_PR).href);
    assert.deepEqual([...m.DRAFT_PR_OUTCOME_REASONS].sort(), [...REASONS].sort());
    const PATTERN = "^https:\\/\\/github\\.com\\/[A-Za-z0-9-]{1,39}\\/[A-Za-z0-9._-]{1,100}\\/pull\\/[1-9][0-9]{0,9}$";
    assert.equal(m.GITHUB_PR_URL.source, PATTERN);
  });
});

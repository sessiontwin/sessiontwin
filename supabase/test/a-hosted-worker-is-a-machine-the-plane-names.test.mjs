/**
 * A HOSTED WORKER IS A MACHINE THE PLANE NAMES — NOT ONE THAT NAMES ITSELF.
 *
 * Company OS stage 2: `morning` runs headless on a host that is not the
 * founder's Mac, so a stranger's mission does not wait for a laptop to be
 * open. That worker needs a credential of its own (one that does not unlink
 * their Mac when it is cut), and the plane must be able to say which of them
 * machines is hosted. "Hosted" is a fact the CREDENTIAL proves:
 *
 *   · the owner's browser session mints a `purpose = 'hosted_worker'` service
 *     token (`workspace` `mint_hosted_worker_token`), with exactly the linked
 *     Mac's scopes, an expiry, and at most ten live per company;
 *   · `report` writes `environments.hosting` from the credential that polled —
 *     on insert AND update — and reads nothing about hosting from the body;
 *   · the reads that name machines carry `hosting`, the pulse counts hosted
 *     workers, and connection health stops telling a company with a hosted
 *     worker that nothing can claim its queue.
 *
 * Four halves: the pure derivations (executed under Node), the migration's
 * text, the migration on a real throwaway cluster (skipped as NOT_MEASURED
 * without PostgreSQL), and the real handlers under Deno
 * (`hosted-worker-token-probe.mjs`) through every principal that could ask.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const REPO_ROOT = join(ROOT, "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "hosted-worker-token-probe.mjs");
const MODULE = join(ROOT, "functions/_shared/hosted-worker-token.ts");
const IAM = join(ROOT, "functions/_shared/iam.ts");
const HEALTH = join(ROOT, "functions/_shared/connection-health-edge.ts");
const PULSE = join(ROOT, "functions/_shared/worker-pulse.ts");
const MIGRATION = join(ROOT, "migrations/20261012100000_a_hosted_worker_is_a_machine_the_plane_names.sql");

const DAY_MS = 24 * 3600 * 1000;

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 180_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (err?.code === "ENOENT") denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never a pass
}

const near = (isoA, msB, slackMs, what) => {
  const a = Date.parse(String(isoA));
  assert.ok(Number.isFinite(a), `${what}: ${isoA} is not a date`);
  assert.ok(Math.abs(a - msB) <= slackMs, `${what}: ${isoA} is not within ${slackMs} ms of ${new Date(msB).toISOString()}`);
};

describe("the derivation, executed", () => {
  it("the module exists", () => {
    assert.ok(existsSync(MODULE), "_shared/hosted-worker-token.ts is missing");
  });

  it("the constants are the contract other lanes build on", async () => {
    const m = await import(pathToFileURL(MODULE).href);
    assert.equal(m.HOSTED_WORKER_PURPOSE, "hosted_worker");
    assert.equal(m.HOSTED_TOKEN_DEFAULT_DAYS, 90);
    assert.equal(m.HOSTED_TOKEN_MAX_DAYS, 365);
    assert.equal(m.HOSTED_TOKENS_PER_COMPANY, 10);
  });

  it("an expiry is clamped to 1..365 days, and anything that is not a number is the default", async () => {
    const { hostedTokenExpiry } = await import(pathToFileURL(MODULE).href);
    const now = Date.parse("2026-10-12T00:00:00.000Z");
    const days = (v) => (Date.parse(hostedTokenExpiry(v, now)) - now) / DAY_MS;
    assert.equal(days(undefined), 90);
    assert.equal(days(null), 90);
    assert.equal(days("soon"), 90);
    assert.equal(days(""), 90);
    assert.equal(days(true), 90, "a boolean is not a number of days");
    assert.equal(days(Number.NaN), 90);
    assert.equal(days(Number.POSITIVE_INFINITY), 90);
    assert.equal(days(30), 30);
    assert.equal(days("30"), 30, "a numeric string is a number of days");
    assert.equal(days(0), 1);
    assert.equal(days(-5), 1);
    assert.equal(days(1000), 365);
    assert.equal(days(365), 365);
    assert.equal(days(7.9), 7, "a fraction of a day is not granted");
  });

  it("hosted is the credential's fact: only a service token minted for a hosted worker", async () => {
    const { hostingForAuth } = await import(pathToFileURL(MODULE).href);
    assert.equal(hostingForAuth({ mode: "service_token", tokenPurpose: "hosted_worker" }), "hosted");
    assert.equal(hostingForAuth({ mode: "service_token", tokenPurpose: null }), "local");
    assert.equal(hostingForAuth({ mode: "service_token" }), "local");
    assert.equal(hostingForAuth({ mode: "service_token", tokenPurpose: "Hosted_Worker" }), "local");
    assert.equal(hostingForAuth({ mode: "cli_token", tokenPurpose: "hosted_worker" }), "local",
      "a CLI principal carrying the word is still the linked Mac");
    assert.equal(hostingForAuth({ mode: "user_jwt", tokenPurpose: "hosted_worker" }), "local");
    assert.equal(hostingForAuth(null), "local");
    assert.equal(hostingForAuth(undefined), "local");
  });
});

describe("the grant is the linked Mac's, never wider", () => {
  it("HOSTED_WORKER_SCOPES is CLI_TOKEN_SCOPES", async () => {
    const iam = await import(pathToFileURL(IAM).href);
    assert.ok(Array.isArray(iam.HOSTED_WORKER_SCOPES), "iam.ts exports no HOSTED_WORKER_SCOPES");
    assert.deepEqual([...iam.HOSTED_WORKER_SCOPES], [...iam.CLI_TOKEN_SCOPES]);
    assert.ok(Object.isFrozen(iam.HOSTED_WORKER_SCOPES));
  });

  it("minting and revoking are owner-only and reachable by no machine credential", async () => {
    const iam = await import(pathToFileURL(IAM).href);
    for (const a of ["mint_hosted_worker_token", "revoke_hosted_worker_token"]) {
      assert.ok(iam.OWNER_ONLY_WORKSPACE_ACTIONS.includes(a), `${a} is not owner-only`);
      assert.ok(!iam.CLI_TOKEN_OWNER_ACTIONS.includes(a), `${a} reachable by a CLI token`);
      assert.ok(!iam.SERVICE_TOKEN_OWNER_ACTIONS.includes(a), `${a} reachable by a service token`);
    }
  });

  it("a hosted token reaches the owner-only doors the linked Mac reaches, and no other", async () => {
    const iam = await import(pathToFileURL(IAM).href);
    const ws = { id: "w1", owner_email: "o@example.com" };
    const hosted = { mode: "service_token", tokenPurpose: "hosted_worker", email: "o@example.com", workspace: ws, scopes: [...iam.CLI_TOKEN_SCOPES] };
    const plain = { ...hosted, tokenPurpose: null };
    for (const a of iam.CLI_TOKEN_OWNER_ACTIONS) {
      assert.equal(iam.requireOwner(hosted, a, ws).ok, true, `hosted token refused ${a}, which the linked Mac may do`);
    }
    for (const a of iam.SERVICE_TOKEN_OWNER_ACTIONS.filter((x) => !iam.CLI_TOKEN_OWNER_ACTIONS.includes(x))) {
      assert.equal(iam.requireOwner(hosted, a, ws).ok, false, `hosted token reached ${a}, which the linked Mac may not`);
      assert.equal(iam.requireOwner(plain, a, ws).ok, true, `${a}: a purpose-less service token lost a door it had`);
    }
  });

  it("isWorkerCredential names the linked Mac and the hosted worker, and nothing else", async () => {
    const iam = await import(pathToFileURL(IAM).href);
    assert.equal(typeof iam.isWorkerCredential, "function", "iam.ts exports no isWorkerCredential");
    assert.equal(iam.isWorkerCredential({ mode: "cli_token" }), true);
    assert.equal(iam.isWorkerCredential({ mode: "service_token", tokenPurpose: "hosted_worker" }), true);
    assert.equal(iam.isWorkerCredential({ mode: "service_token", tokenPurpose: null }), false,
      "a purpose-less stsa_ token is the documented machine answerer, not a worker");
    assert.equal(iam.isWorkerCredential({ mode: "service_token" }), false);
    assert.equal(iam.isWorkerCredential({ mode: "service_token", tokenPurpose: "Hosted_Worker" }), false);
    assert.equal(iam.isWorkerCredential({ mode: "user_jwt", tokenPurpose: "hosted_worker" }), false);
    assert.equal(iam.isWorkerCredential(null), false);
  });

  it("a hosted row widened after the mint still holds only the Mac's scopes; a purpose-less row holds what it says", async () => {
    const iam = await import(pathToFileURL(IAM).href);
    const wide = [...iam.CLI_TOKEN_SCOPES, "case:read", "billing:manage", "integration:use"];
    const hosted = { mode: "service_token", tokenPurpose: "hosted_worker", scopes: wide };
    const plain = { mode: "service_token", tokenPurpose: null, scopes: wide };
    for (const sc of iam.CLI_TOKEN_SCOPES) assert.equal(iam.requireScope(hosted, sc).ok, true, `hosted lost ${sc}`);
    for (const sc of ["case:read", "billing:manage", "integration:use"]) {
      const h = iam.requireScope(hosted, sc);
      assert.equal(h.ok, false, `a widened hosted row reached ${sc}`);
      assert.equal(h.reason, "scope_not_granted");
      assert.equal(iam.requireScope(plain, sc).ok, true, `a purpose-less row lost ${sc}`);
    }
    /* The intersection, not a replacement: a hosted row minted narrower stays narrower. */
    const narrow = { mode: "service_token", tokenPurpose: "hosted_worker", scopes: ["workspace:read"] };
    assert.equal(iam.requireScope(narrow, "mission:claim_lease").ok, false);
  });

  it("every door that refuses the linked Mac by principal also refuses the hosted worker", () => {
    /* A door that names `auth.mode === "cli_token"` in a refusal branch is
     * refusing "the worker" — and a hosted token is a service_token by mode,
     * so it walks past that line unless the file also asks isWorkerCredential.
     * This is how answer and billing let it through (verifier, 2026-10-12). */
    const FN = join(ROOT, "functions");
    const doors = readdirSync(FN, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("_"))
      .map((d) => join(FN, d.name, "index.ts"))
      .filter((f) => existsSync(f));
    const refusing = doors.filter((f) => /if \(auth\.mode === "cli_token"\)/.test(readFileSync(f, "utf8")));
    assert.ok(refusing.length >= 2, `expected answer and billing among the doors, found ${refusing.length}`);
    for (const f of refusing) {
      assert.match(readFileSync(f, "utf8"), /isWorkerCredential\(auth\)/,
        `${f.slice(ROOT.length + 1)} refuses the CLI token by principal but not the hosted worker's token`);
    }
  });
});

describe("connection health counts a hosted worker as a way to claim work", () => {
  it("cli_unlinked only when neither the CLI token nor a hosted token is linked, with the same message", async () => {
    const { integrationBlockingFailures } = await import(pathToFileURL(HEALTH).href);
    const ids = (o) => integrationBlockingFailures(o).map((b) => b.id);
    assert.deepEqual(ids({ cli_linked: false, hosted_worker_linked: false }), ["cli_unlinked"]);
    assert.equal(integrationBlockingFailures({ cli_linked: false }).find((b) => b.id === "cli_unlinked").message,
      "No CLI token — machine_queue missions cannot be claimed.");
    assert.deepEqual(ids({ cli_linked: false, hosted_worker_linked: true }), []);
    assert.deepEqual(ids({ cli_linked: true, hosted_worker_linked: false }), []);
    assert.deepEqual(ids({ cli_linked: false, hosted_worker_linked: true, worker_online: false, queue_waiting: 2, stuck_leases: 0 }),
      ["worker_offline_with_work"], "a hosted-only company with work and no worker online was not told so");
  });

  it("the workspace health names hosted_worker_linked and counts hosted machines online", async () => {
    const { buildSupabaseWorkspaceHealth } = await import(pathToFileURL(HEALTH).href);
    const now = Date.parse("2026-10-12T12:00:00.000Z");
    const ago = (s) => new Date(now - s * 1000).toISOString();
    const envs = [
      { machine_fingerprint: "c1:a/b", last_seen_at: ago(10), hosting: "hosted" },
      { machine_fingerprint: "c2:a/b", last_seen_at: ago(3600), hosting: "hosted" },
      { machine_fingerprint: "m1:a/b", last_seen_at: ago(20), hosting: "local" },
    ];
    const h = buildSupabaseWorkspaceHealth({ cli_token_hash: null }, envs, 1, now, { missions: [], hostedWorkerLinked: true });
    assert.equal(h.cli_linked, false);
    assert.equal(h.hosted_worker_linked, true);
    assert.equal(h.hosted_workers_online, 1);
    assert.deepEqual(h.blocking_failures, []);
    const none = buildSupabaseWorkspaceHealth({ cli_token_hash: null }, [], 0, now, { missions: [] });
    assert.equal(none.hosted_worker_linked, false);
    assert.deepEqual(none.blocking_failures.map((b) => b.id), ["cli_unlinked"]);
  });
});

describe("the pulse names hosted workers and hosted credentials", () => {
  it("live_hosted_workers, hosted_machines_read, per-token purpose and the hosted token count", async () => {
    const { workerPulse } = await import(pathToFileURL(PULSE).href);
    const NOW = Date.parse("2026-10-12T12:00:00.000Z");
    const ago = (s) => new Date(NOW - s * 1000).toISOString();
    const ahead = (s) => new Date(NOW + s * 1000).toISOString();
    const p = workerPulse({
      environments: [
        { last_seen_at: ago(10), hosting: "hosted" },
        { last_seen_at: ago(20), hosting: "local" },
        { last_seen_at: ago(3600), hosting: "hosted" },
        { last_seen_at: ago(30) },
      ],
      serviceTokens: [
        { token_prefix: "stsa_h1…", expires_at: ahead(86400), purpose: "hosted_worker" },
        { token_prefix: "stsa_h2…", expires_at: ago(60), purpose: "hosted_worker" },
        { token_prefix: "stsa_p…", expires_at: ahead(86400), purpose: null },
        { token_prefix: "stsa_q…", expires_at: ahead(86400) },
      ],
      cliLinked: false,
      nowMs: NOW,
    });
    assert.equal(p.live_workers, 3);
    assert.equal(p.live_hosted_workers, 1);
    assert.equal(p.hosted_machines_read, 2);
    assert.deepEqual(p.credentials.service_tokens.map((t) => t.purpose ?? null), ["hosted_worker", "hosted_worker", null, null]);
    /* A purpose-less token keeps exactly the four fields it always had — the
     * worker-pulse suite pins that set, and a hosted token adds only its purpose. */
    assert.deepEqual(Object.keys(p.credentials.service_tokens[2]).sort(), ["expired", "expires_at", "expires_in_s", "prefix"]);
    assert.deepEqual(Object.keys(p.credentials.service_tokens[0]).sort(), ["expired", "expires_at", "expires_in_s", "prefix", "purpose"]);
    assert.equal(p.credentials.hosted_worker_tokens, 1, "an expired hosted token was counted as one the user has");
  });
});

describe("the migration, as written", () => {
  const sql = existsSync(MIGRATION) ? readFileSync(MIGRATION, "utf8") : "";
  const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();

  it("exists", () => assert.ok(sql, `${MIGRATION} is missing`));
  it("adds service_tokens.purpose and environments.hosting, additively", () => {
    assert.match(code, /alter table public\.service_tokens\s+add column if not exists purpose text/);
    assert.match(code, /alter table public\.environments\s+add column if not exists hosting text not null default 'local'/);
    assert.doesNotMatch(code, /\bdrop\s+(table|column)\b/, "an additive migration dropped something");
  });
  it("re-asserts RLS on both tables and grants a browser role nothing", () => {
    assert.match(code, /alter table public\.service_tokens enable row level security/);
    assert.match(code, /alter table public\.environments enable row level security/);
    assert.doesNotMatch(code, /\bcreate policy\b/);
    assert.doesNotMatch(code, /\bgrant\b[^;]*\bto\s+(anon|authenticated|public)\b/);
  });
  it("says who sets each column", () => {
    assert.match(code, /comment on column public\.service_tokens\.purpose/);
    assert.match(code, /comment on column public\.environments\.hosting/);
  });
});

function haveTool(name) {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}
const MISSING_TOOLS = ["initdb", "pg_ctl", "psql"].filter((t) => !haveTool(t));
const SKIP_REASON = MISSING_TOOLS.length === 0
  ? undefined
  : `NOT_MEASURED — ${MISSING_TOOLS.join(", ")} not on PATH; the check constraints below are real SQL this suite cannot run without PostgreSQL 16.`;

/* Each statement prints one `matrix(<label>): ok` line only after every
 * assertion in it held — a matrix that ran nothing prints nothing. */
const CLUSTER_SQL = `
do $$
declare ws uuid; got text; n int;
begin
  insert into public.workspaces (name, owner_email, member_emails)
    values ('hosted-matrix', 'hosted-matrix@example.com', array['hosted-matrix@example.com'])
    returning id into ws;

  insert into public.service_tokens (workspace_id, token_prefix, token_hash, scopes)
    values (ws, 'stsa_m_null…', repeat('a', 64), '{}');
  insert into public.service_tokens (workspace_id, token_prefix, token_hash, scopes, purpose)
    values (ws, 'stsa_m_host…', repeat('b', 64), '{}', 'hosted_worker');
  begin
    insert into public.service_tokens (workspace_id, token_prefix, token_hash, scopes, purpose)
      values (ws, 'stsa_m_other…', repeat('c', 64), '{}', 'other');
    raise exception 'service_tokens.purpose accepted ''other''';
  exception when check_violation then null;
  end;
  begin
    insert into public.service_tokens (workspace_id, token_prefix, token_hash, scopes, purpose)
      values (ws, 'stsa_m_empty…', repeat('d', 64), '{}', '');
    raise exception 'service_tokens.purpose accepted an empty string';
  exception when check_violation then null;
  end;
  raise notice 'matrix(service_tokens_purpose): ok';

  insert into public.environments (workspace_id, machine_fingerprint, label)
    values (ws, 'm-default:a/b', 'default');
  select hosting into got from public.environments where workspace_id = ws and machine_fingerprint = 'm-default:a/b';
  if got is distinct from 'local' then raise exception 'environments.hosting defaulted to %', got; end if;
  insert into public.environments (workspace_id, machine_fingerprint, label, hosting)
    values (ws, 'm-hosted:a/b', 'hosted', 'hosted');
  begin
    insert into public.environments (workspace_id, machine_fingerprint, label, hosting)
      values (ws, 'm-cloud:a/b', 'cloud', 'cloud');
    raise exception 'environments.hosting accepted ''cloud''';
  exception when check_violation then null;
  end;
  begin
    insert into public.environments (workspace_id, machine_fingerprint, label, hosting)
      values (ws, 'm-null:a/b', 'null', null);
    raise exception 'environments.hosting accepted null';
  exception when not_null_violation then null;
  end;
  begin
    update public.environments set hosting = 'other' where workspace_id = ws and machine_fingerprint = 'm-hosted:a/b';
    raise exception 'environments.hosting accepted ''other'' on update';
  exception when check_violation then null;
  end;
  raise notice 'matrix(environments_hosting): ok';

  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename in ('service_tokens', 'environments')
     and policyname not in ('service_tokens_anon_deny', 'service_tokens_authenticated_deny',
                            'environments_anon_deny', 'environments_authenticated_deny');
  if n <> 0 then raise exception '% policies on service_tokens/environments beyond the four deny policies', n; end if;
  select count(*) into n from pg_class
   where oid in ('public.service_tokens'::regclass, 'public.environments'::regclass) and relrowsecurity;
  if n <> 2 then raise exception 'row level security is off on % of the two tables', 2 - n; end if;
  raise notice 'matrix(hosted_rls_unchanged): ok';

  delete from public.workspaces where id = ws;
end $$;
`;

describe("the migration, on a real cluster", () => {
  it(
    "the check constraints refuse 'cloud' and 'other', the default is local, and RLS is unchanged",
    { skip: SKIP_REASON, timeout: 300000 },
    () => {
      const handoffDir = mkdtempSync(join(tmpdir(), "st-hosted-handoff-"));
      const keepFile = join(handoffDir, "cluster.env");
      let env = null;
      try {
        const applied = spawnSync("npm", ["run", "check:migrations"], {
          cwd: REPO_ROOT,
          env: { ...process.env, ST_KEEP_CLUSTER: keepFile },
          encoding: "utf8",
          timeout: 280000,
        });
        assert.equal(applied.status, 0,
          "scripts/migrations-apply-check.sh did not pass — NOT_MEASURED for this matrix, not a false pass:\n"
          + `${(applied.stdout || "").slice(-3000)}\n${(applied.stderr || "").slice(-3000)}`);
        assert.ok(existsSync(keepFile), "the gate exited 0 but left no ST_KEEP_CLUSTER handoff file");
        env = Object.fromEntries(readFileSync(keepFile, "utf8").trim().split("\n").filter(Boolean).map((line) => {
          const idx = line.indexOf("=");
          return [line.slice(0, idx), line.slice(idx + 1)];
        }));
        const matrix = spawnSync("psql", [
          "-h", env.ST_PG_SOCK, "-p", env.ST_PG_PORT, "-U", "postgres", "-d", env.ST_PG_DB,
          "-v", "ON_ERROR_STOP=1",
        ], { encoding: "utf8", input: CLUSTER_SQL });
        const combined = `${matrix.stdout || ""}\n${matrix.stderr || ""}`;
        assert.equal(matrix.status, 0, `the matrix raised against the real cluster:\n${combined}`);
        for (const label of ["service_tokens_purpose", "environments_hosting", "hosted_rls_unchanged"]) {
          assert.match(combined, new RegExp(`matrix\\(${label}\\): ok`), `the ${label} matrix did not report ok`);
        }
      } finally {
        if (env && env.ST_PG_DATA) spawnSync("pg_ctl", ["-D", env.ST_PG_DATA, "-m", "immediate", "stop"]);
        if (env && env.ST_PG_TMP) rmSync(env.ST_PG_TMP, { recursive: true, force: true });
        rmSync(handoffDir, { recursive: true, force: true });
      }
    },
  );
});

describe("the handlers ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing about the handlers");
    assert.ok(r && typeof r === "object", "the probe printed no result");
  });
});

describe("the owner's browser session mints", () => {
  it("a raw stsa_ token, returned once, whose row is a hosted_worker token of their company with the Mac's scopes", () => {
    const m = r.mintDefault;
    assert.equal(m.status, 200, JSON.stringify(m));
    assert.equal(m.ok, true);
    assert.match(String(m.token), /^stsa_[0-9a-f]{64}$/);
    assert.equal(m.workspace_id, r.wsA);
    assert.equal(m.token_prefix, `${m.token.slice(0, 12)}…`);
    assert.deepEqual(m.scopes, r.cliScopes);
    assert.ok(m.row, "no service_tokens row carries the returned token's digest");
    assert.equal(m.row.workspace_id, r.wsA);
    assert.equal(m.row.purpose, "hosted_worker");
    assert.deepEqual(m.row.scopes, r.cliScopes);
    assert.equal(m.row.token_prefix, m.token_prefix);
    assert.equal(m.row.expires_at, m.expires_at);
    assert.equal(r.rawOnRow, false, "the raw token was stored on the row");
    assert.deepEqual(m.keys, ["expires_at", "ok", "scopes", "token", "token_prefix", "workspace_id"]);
  });

  it("expires in about ninety days by default; 1000 days is 365; 7 is 7; junk is the default", () => {
    const from = Date.parse(r.measuredFrom);
    const slack = 5 * 60 * 1000;
    near(r.mintDefault.expires_at, from + 90 * DAY_MS, slack, "default");
    near(r.mintClampHigh.expires_at, from + 365 * DAY_MS, slack, "clamped");
    near(r.mintSevenDays.expires_at, from + 7 * DAY_MS, slack, "seven days");
    near(r.mintJunkDays.expires_at, from + 90 * DAY_MS, slack, "junk days");
    for (const k of ["mintClampHigh", "mintSevenDays", "mintJunkDays"]) {
      assert.equal(r[k].status, 200, `${k}: ${JSON.stringify(r[k])}`);
      assert.equal(r[k].row?.purpose, "hosted_worker");
    }
  });
});

describe("nobody else mints", () => {
  const refused = (row, status, reason) => {
    assert.equal(row.status, status, JSON.stringify(row));
    assert.equal(row.token, null, "a refusal carried a token");
    if (reason) assert.equal(row.reason, reason, JSON.stringify(row));
  };
  it("a member of the company: 403 owner_only", () => refused(r.mintMember, 403, "owner_only"));
  it("the linked Mac's CLI token: 403 browser_owner_required", () => refused(r.mintCli, 403, "browser_owner_required"));
  it("a purpose-less service token: 403 browser_owner_required", () => refused(r.mintPlainService, 403, "browser_owner_required"));
  it("a hosted token minting its own successor: 403 browser_owner_required", () => refused(r.mintByHosted, 403, "browser_owner_required"));
  it("another company's owner naming this company: 403", () => refused(r.mintOwnerBNamingA, 403));
  it("and none of those refusals wrote a row", () => assert.equal(r.hostedOnAAfterRefusals, 0));
});

describe("a hosted token is not wider than the linked Mac", () => {
  it("it cannot instruct in the founder's name", () => {
    assert.equal(r.hostedFounderInstruct.status, 403, JSON.stringify(r.hostedFounderInstruct));
  });
  it("it cannot cut the linked Mac's credential", () => {
    assert.equal(r.hostedRevokeCli.status, 403, JSON.stringify(r.hostedRevokeCli));
    assert.equal(r.hostedRevokeCli.reason, "browser_owner_required");
  });
  it("it cannot answer the founder's high-risk approval: 403, the card stays open and the lease stays held", () => {
    assert.equal(r.answerHosted.status, 403, JSON.stringify(r.answerHosted));
    assert.equal(r.answerHosted.reason, "hosted_worker_cannot_answer");
    assert.deepEqual(r.answerHosted.approval, { answered: false, answer: null, answered_by: null });
    assert.deepEqual(r.answerHosted.mission, { status: "running", lease_holder: "cloud-1" });
    assert.equal(r.answerHostedDeny.status, 403, JSON.stringify(r.answerHostedDeny));
    assert.equal(r.answerHostedDeny.approval.answered, false);
  });
  it("the linked Mac is refused at the same door, unchanged", () => {
    assert.equal(r.answerCli.status, 403, JSON.stringify(r.answerCli));
    assert.equal(r.answerCli.reason, "cli_token_cannot_answer");
    assert.equal(r.answerCli.approval.answered, false);
  });
  it("the card was left for them: the owner answers it and the lease is released", () => {
    assert.equal(r.answerOwnerAfter.status, 200, JSON.stringify(r.answerOwnerAfter));
    assert.equal(r.answerOwnerAfter.lease_released, true);
    assert.deepEqual(r.answerOwnerAfter.approval, { answered: true, answer: "approve", answered_by: "human" });
  });
  it("the refusal is by purpose, not by scope: a purpose-less stsa_ token with mission:answer still answers", () => {
    assert.equal(r.answerPlainService.status, 200, JSON.stringify(r.answerPlainService));
    assert.equal(r.answerPlainService.approval.answered, true);
    assert.equal(r.answerPlainService.approval.answered_by, null);
  });
  it("it cannot read or change the bill, which the linked Mac cannot either", () => {
    for (const k of ["billingHosted", "billingHostedManage", "billingCli"]) {
      assert.equal(r[k].status, 403, `${k}: ${JSON.stringify(r[k])}`);
      assert.equal(r[k].reason, "scope_not_granted", k);
      assert.equal(r[k].plan, null, `${k} carried the plan`);
    }
    assert.equal(r.billingPlainService.status, 200, "a purpose-less service token lost the bill read it had");
  });
  it("a hosted row widened by hand reaches no door the Mac cannot; the same scopes on a purpose-less row are honoured", () => {
    assert.equal(r.widenedHostedCaseList.status, 403, JSON.stringify(r.widenedHostedCaseList));
    assert.equal(r.widenedHostedCaseList.reason, "scope_not_granted");
    assert.equal(r.widenedPlainCaseList.status, 200, JSON.stringify(r.widenedPlainCaseList));
    assert.equal(r.widenedHostedOs.status, 200, "the widened hosted row lost a read the Mac has");
  });
});

describe("ten live hosted tokens per company", () => {
  it("the fill up to ten succeeds; the expired one and the purpose-less one are not counted", () => {
    assert.deepEqual(r.capFill, [200, 200, 200, 200, 200, 200]);
  });
  it("the eleventh unexpired mint is 409 hosted_token_cap and writes nothing", () => {
    assert.equal(r.mintEleventh.status, 409, JSON.stringify(r.mintEleventh));
    assert.equal(r.mintEleventh.reason, "hosted_token_cap");
    assert.equal(r.mintEleventh.token, null);
    assert.equal(r.eleventhWroteRows, 0);
  });
  it("another company's nine do not count against this one, and its tenth is its own", () => {
    assert.equal(r.mintB.status, 200, JSON.stringify(r.mintB));
    assert.equal(r.mintB.row?.workspace_id, r.wsB);
  });
  it("a count that could not be read, or an insert that failed, is a 5xx refusal and never a token", () => {
    assert.ok(r.mintCountFails.status >= 500, JSON.stringify(r.mintCountFails));
    assert.equal(r.mintCountFails.token, null);
    assert.ok(r.mintInsertFails.status >= 500, JSON.stringify(r.mintInsertFails));
    assert.equal(r.mintInsertFails.token, null);
    assert.equal(r.cHostedAfterFaults, 0);
  });
});

describe("the credential, not the body and not history, names the machine", () => {
  it("a poll under the hosted token makes a hosted machine", () => {
    assert.equal(r.pendingHosted.status, 200, JSON.stringify(r.pendingHosted));
    assert.deepEqual(r.pendingHosted.env, { workspace_id: r.wsA, hosting: "hosted" });
  });
  it("the linked Mac's CLI token makes a local one", () => {
    assert.equal(r.pendingCli.status, 200);
    assert.deepEqual(r.pendingCli.env, { workspace_id: r.wsA, hosting: "local" });
  });
  it("a service token with no purpose makes a local one", () => {
    assert.equal(r.pendingPlainService.status, 200, JSON.stringify(r.pendingPlainService));
    assert.deepEqual(r.pendingPlainService.env, { workspace_id: r.wsA, hosting: "local" });
  });
  it("a CLI token whose body says hosting: 'hosted' still makes a local one", () => {
    assert.equal(r.pendingCliClaimsHosted.status, 200);
    assert.deepEqual(r.pendingCliClaimsHosted.env, { workspace_id: r.wsA, hosting: "local" });
  });
  it("one machine polled by the Mac, then the hosted token, then the Mac follows the credential each time", () => {
    assert.equal(r.sharedAfterCli?.hosting, "local");
    assert.equal(r.sharedAfterHosted?.hosting, "hosted");
    assert.equal(r.sharedAfterCliAgain?.hosting, "local", "history, or a body field, kept the machine hosted");
  });
});

describe("the reads that name machines carry hosting", () => {
  it("list_environments", () => {
    assert.equal(r.listEnvironments.status, 200);
    assert.deepEqual(r.listEnvironments.rows, [
      ["cloud-1:acme/app", "hosted"],
      ["mac-1:acme/app", "local"],
      ["mac-2:acme/app", "local"],
      ["shared-1:acme/app", "local"],
      ["svc-1:acme/app", "local"],
    ]);
  });
  it("the OS brief", () => {
    assert.equal(r.osEnvironments.status, 200);
    const hosted = r.osEnvironments.rows.filter(([, h]) => h === "hosted").map(([fp]) => fp);
    assert.deepEqual(hosted, ["cloud-1:acme/app"]);
    assert.ok(r.osEnvironments.rows.every(([, h]) => h === "hosted" || h === "local"), JSON.stringify(r.osEnvironments.rows));
  });
  it("worker_pulse counts the live hosted worker, names each token's purpose, and counts live hosted tokens", () => {
    const p = r.workerPulse;
    assert.equal(p.status, 200, JSON.stringify(p));
    assert.equal(p.live_hosted_workers, 1);
    assert.equal(p.hosted_machines_read, 1);
    assert.equal(p.live_workers, 5);
    /* Ten live hosted tokens on A, and one expired one not counted. */
    assert.equal(p.hosted_worker_tokens, 10);
    assert.equal(p.token_purposes.filter((x) => x === "hosted_worker").length, 11, "each hosted token row names its purpose — ten live and the expired one");
    assert.ok(p.token_purposes.includes("(absent)"), "the purpose-less token grew a purpose field");
    assert.deepEqual([...new Set(p.token_purposes)].sort(), ["(absent)", "hosted_worker"]);
  });
});

describe("connection health", () => {
  it("a company with only a hosted token is linked: hosted_worker_linked true, cli_linked false, no cli_unlinked", () => {
    for (const h of [r.healthCBeforePoll, r.healthC]) {
      assert.equal(h.status, 200, JSON.stringify(h));
      assert.equal(h.cli_linked, false);
      assert.equal(h.hosted_worker_linked, true);
      assert.ok(!h.blocking.includes("cli_unlinked"), JSON.stringify(h));
    }
    assert.equal(r.healthCBeforePoll.hosted_workers_online, 0);
    assert.equal(r.healthC.hosted_workers_online, 1);
    assert.equal(r.healthC.worker_online, true);
  });
  it("a company with neither still hears cli_unlinked, in the same words", () => {
    assert.equal(r.healthD.status, 200);
    assert.equal(r.healthD.hosted_worker_linked, false);
    assert.equal(r.healthD.cli_linked, false);
    assert.deepEqual(r.healthD.blocking, ["cli_unlinked"]);
    assert.equal(r.healthD.cli_unlinked_message, "No CLI token — machine_queue missions cannot be claimed.");
  });
  it("an unread service_tokens table is the existing 500 refusal, never hosted_worker_linked: false", () => {
    assert.equal(r.healthCTokenReadFails.status, 500, JSON.stringify(r.healthCTokenReadFails));
    assert.equal(r.healthCTokenReadFails.reason, "connection_health_unreadable");
    assert.equal(r.healthCTokenReadFails.hosted_worker_linked, null);
  });
});

describe("revoke", () => {
  it("another company's owner cannot revoke it: 404 hosted_token_not_found, and the row stays", () => {
    assert.equal(r.revokeByOwnerB.status, 404, JSON.stringify(r.revokeByOwnerB));
    assert.equal(r.revokeByOwnerB.reason, "hosted_token_not_found");
    assert.equal(r.aRowStillThereBeforeRevoke, true);
  });
  it("a member, the CLI token and the hosted token itself are refused", () => {
    assert.equal(r.revokeByMember.status, 403);
    assert.equal(r.revokeByMember.reason, "owner_only");
    assert.equal(r.revokeByCli.status, 403);
    assert.equal(r.revokeByCli.reason, "browser_owner_required");
    assert.equal(r.revokeBySelf.status, 403);
    assert.equal(r.revokeBySelf.reason, "browser_owner_required");
  });
  it("a purpose-less token's prefix is not a hosted token: 404, and that token stays", () => {
    assert.equal(r.revokePlainPrefix.status, 404, JSON.stringify(r.revokePlainPrefix));
    assert.equal(r.revokePlainPrefix.reason, "hosted_token_not_found");
    assert.equal(r.plainStillThere, true);
  });
  it("the owner revokes it, and that bearer's next report call is 401", () => {
    assert.equal(r.reportBeforeRevoke.status, 200, "the hosted token did not work before the revoke — the 401 below would prove nothing");
    assert.deepEqual(r.revokeOwner, { status: 200, ok: true, revoked: 1, reason: null });
    assert.equal(r.reportAfterRevoke.status, 401, JSON.stringify(r.reportAfterRevoke));
  });
  it("revoking expires the row — kept as the record, never deleted — and a second revoke finds nothing live", () => {
    assert.ok(r.aRowAfterRevoke, "the revoked row was deleted");
    assert.equal(r.aRowAfterRevoke.purpose, "hosted_worker");
    assert.ok(Date.parse(r.aRowAfterRevoke.expires_at) < Date.parse(r.revokedAt),
      `revoked row still expires at ${r.aRowAfterRevoke.expires_at}`);
    assert.equal(r.revokeAgain.status, 404);
    assert.equal(r.revokeAgain.reason, "hosted_token_not_found");
  });
  it("a revoke that names no token is 400 token_prefix_required", () => {
    assert.equal(r.revokeNoPrefix.status, 400, JSON.stringify(r.revokeNoPrefix));
    assert.equal(r.revokeNoPrefix.reason, "token_prefix_required");
  });
  it("a revoked token stops counting against the cap: the company at ten can mint again", () => {
    assert.equal(r.mintAfterRevoke.status, 200, JSON.stringify(r.mintAfterRevoke));
  });
});

describe("the raw token never reaches a log line", () => {
  it("every minted token, against every line the handlers wrote", () => {
    assert.ok(r.rawTokensMinted >= 6, `only ${r.rawTokensMinted} tokens were minted — the log check would be vacuous`);
    assert.ok(r.logLines > 0, "the handlers wrote no log line at all — the check below would be vacuous");
    assert.equal(r.rawTokenInLog, false);
  });
});

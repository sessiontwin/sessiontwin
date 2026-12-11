/**
 * A HEARTBEAT THE DATABASE COULD NOT ANSWER IS NOT A LOST CLAIM.
 *
 * `report claim` with the worker's own claim token renews the lease through
 * `claim_mission_heartbeat`. Before this file, `if (hbErr || !hb?.id)` answered
 * BOTH outcomes 409 "lost claim race": a heartbeat that matched no row (the
 * lease really is gone) and a heartbeat whose call FAILED (a connection reset,
 * a statement timeout — nothing is known about the lease at all).
 * `morning/lib/run.js isDefinitiveClaimLoss` reads every 409 as definitive, so
 * one database hiccup made a worker drop the claim state of a mission it still
 * held: the customer's in-flight run was abandoned, and the user paid for it twice.
 *
 * The same split for the fleet streams read on the claim path: a read that
 * FAILED is not a fleet with no streams. It answered 409
 * `fleet_streams_unreadable`, read as definitive by the same function, so a
 * fleet was dropped over a transient read. Nothing is leased either way — the
 * streams are read before `claim_mission_first` — so the honest answer is 503,
 * retry.
 *
 * Kept: a heartbeat that answered NULL, or a row without an id, is still 409
 * "lost claim race". A fleet with genuinely no stream rows is still 409
 * `fleet_streams_missing`.
 *
 * Executed: the real `report` handler under Deno, on the in-repo supabase-fake
 * (`test/harness/supabase-plane/supabase-fake.js`), with one RPC or one table
 * read made to fail on the shared fake client. The probe is inline below and
 * run with `deno eval`, so this file writes nothing to disk.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packagePath } from "../../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PLANE = join(ROOT, "test", "harness", "supabase-plane");

/* `morning/lib/run.js isDefinitiveClaimLoss`, as read on 2026-10-08. A 503
 * body that matches this regex is still read by a worker as a lost lease,
 * whatever its status. The last describe below re-reads morning's source when
 * it is checked out beside this one and fails if the two have drifted. */
const DEFINITIVE_STATUSES = [403, 404, 409];
const DEFINITIVE_ERROR = /already claimed|lost claim|not claimable|does not hold|lease (expired|lost)|mission not found/i;

function readAsDefinitiveLoss(r) {
  if (DEFINITIVE_STATUSES.includes(r.status)) return true;
  return DEFINITIVE_ERROR.test(String(r.body?.error || "")) || DEFINITIVE_ERROR.test(JSON.stringify(r.body ?? {}));
}

/* Runs inside Deno. Self-contained: it may only use its argument. */
async function heartbeatProbe(U) {
  globalThis.fetch = (...a) => { throw new Error(`heartbeat probe: unexpected real fetch ${a[0]}`); };
  const fake = await import(U.fake);
  const { hashCliToken } = await import(U.cliToken);
  const realServe = Deno.serve;
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(U.report + "?v=heartbeat-db-error-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error("report never called Deno.serve");
  const report = captured[0];
  Deno.env.set("SUPABASE_URL", "http://fake.local");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

  const CLI = "stwin_probe_heartbeat_db_error_0001";
  const call = async (body) => {
    const res = await report(new Request("http://fn/report", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${CLI}` },
      body: JSON.stringify(body),
    }));
    const text = await res.text();
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = { unparsed: text.slice(0, 300) }; }
    return { status: res.status, body: parsed };
  };
  const client = fake.createClient();
  const realRpc = client.rpc;
  const realFrom = client.from;
  const row = (id) => {
    const m = fake.dump("missions").find((r) => r.id === id);
    return m ? { status: m.status, lease_holder: m.lease_holder ?? null, claim_count: m.claim_count ?? 0 } : null;
  };
  async function fresh() {
    fake.resetSupabaseFake();
    const ws = fake.seedWorkspace({ name: "Heartbeat Co", owner_email: "founder@example.com", member_emails: ["founder@example.com"], plan: "founder" });
    ws.cli_token_hash = await hashCliToken(CLI);
    fake.seedRepository(ws.id, "acme/billing");
    return ws;
  }
  const claimBody = (missionId, extra = {}) => ({
    action: "claim", mission_id: missionId, machine_id: "mac-1", repo: "acme/billing",
    tools: ["cli://claude-code"], ...extra,
  });

  /* A held lease, then the heartbeat answered `answer` once. */
  async function heartbeatAnswered(answer) {
    const ws = await fresh();
    const m = fake.seedMission(ws.id, { status: "running", claim_count: 0 });
    const first = await call(claimBody(m.id));
    if (first.status !== 200 || !first.body?.claim_token) throw new Error(`fresh claim refused: ${JSON.stringify(first)}`);
    const token = first.body.claim_token;
    const before = row(m.id);
    let heartbeatCalls = 0;
    client.rpc = (name, params) => {
      if (name === "claim_mission_heartbeat") { heartbeatCalls += 1; return Promise.resolve(answer); }
      return realRpc(name, params);
    };
    let hb;
    try { hb = await call(claimBody(m.id, { claim_token: token })); } finally { client.rpc = realRpc; }
    const after = row(m.id);
    const retry = await call(claimBody(m.id, { claim_token: token }));
    return {
      heartbeat: hb, heartbeatCalls, before, after,
      retry: { status: retry.status, already_claimed: retry.body?.already_claimed ?? null },
    };
  }

  /* A fleet mission, with its streams read made to fail, absent, or present. */
  async function fleetClaim(mode) {
    const ws = await fresh();
    const m = fake.seedMission(ws.id, { kind: "fleet_queue", status: "running", claim_count: 0 });
    if (mode !== "missing") {
      fake.seedTenantRow("fleet_streams", ws.id, {
        mission_id: m.id, stream_key: "alpha", goal: "Fix rounding", path_prefix: "src", done_when: "npm test", position: 0,
      });
    }
    let streamReads = 0;
    if (mode === "error") {
      client.from = (table) => {
        if (table !== "fleet_streams") return realFrom.call(client, table);
        streamReads += 1;
        const failing = {
          select: () => failing, eq: () => failing, order: () => failing, limit: () => failing,
          then: (ok, bad) => Promise.resolve({ data: null, error: { message: "connection reset" } }).then(ok, bad),
        };
        return failing;
      };
    }
    let r;
    try { r = await call(claimBody(m.id, { fleet: true })); } finally { client.from = realFrom; }
    return { claim: r, streamReads, after: row(m.id) };
  }

  return {
    hbError: await heartbeatAnswered({ data: null, error: { message: "connection reset" } }),
    hbNull: await heartbeatAnswered({ data: null, error: null }),
    hbRowOfNulls: await heartbeatAnswered({ data: { id: null, status: null }, error: null }),
    streamsError: await fleetClaim("error"),
    streamsMissing: await fleetClaim("missing"),
    streamsPresent: await fleetClaim("present"),
  };
}

function runProbe() {
  const U = {
    fake: pathToFileURL(join(PLANE, "supabase-fake.js")).href,
    cliToken: pathToFileURL(join(ROOT, "supabase", "functions", "_shared", "cli-token.ts")).href,
    report: pathToFileURL(join(ROOT, "supabase", "functions", "report", "index.ts")).href,
  };
  const code = `const __r = await (${heartbeatProbe.toString()})(${JSON.stringify(U)});\nconsole.log(JSON.stringify(__r));`;
  try {
    const stdout = execFileSync("deno", ["eval", "--config", join(PLANE, "deno.json"), code], {
      cwd: ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
    });
    return { denoAvailable: true, results: JSON.parse(stdout.trim().split("\n").pop()) };
  } catch (err) {
    if (err?.code === "ENOENT") return { denoAvailable: false, results: null };
    throw err;
  }
}

let probe;
let R;
before(() => {
  probe = runProbe();
  R = probe.results || {};
});

describe("a heartbeat whose database call failed is retryable, not a lost claim", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "NOT_MEASURED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  it("the probe reached the heartbeat it meant to fail", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.hbError.before.lease_holder !== null, true, "the fresh claim took no lease — nothing was tested");
    assert.equal(R.hbError.heartbeatCalls, 1, "the reclaim never called claim_mission_heartbeat");
  });

  it("a heartbeat that answered { error: connection reset } is 503, not 409", () => {
    if (!probe.denoAvailable) return;
    const r = R.hbError.heartbeat;
    assert.equal(r.status, 503, `the failed heartbeat answered ${JSON.stringify(r)}`);
    assert.notEqual(r.body?.ok, true);
    assert.equal(r.body?.reason, "lease_check_failed");
    assert.equal(r.body?.code, "internal_error");
  });

  it("its body is not read as a definitive claim loss by morning's isDefinitiveClaimLoss", () => {
    if (!probe.denoAvailable) return;
    const r = R.hbError.heartbeat;
    assert.equal(readAsDefinitiveLoss(r), false, `a worker would drop this lease: ${JSON.stringify(r)}`);
    assert.doesNotMatch(String(r.body?.error || ""), /connection reset/, "the database's own sentence must not reach the wire");
  });

  it("the lease is untouched, and the same token heartbeats normally once the database answers", () => {
    if (!probe.denoAvailable) return;
    assert.deepEqual(R.hbError.after, R.hbError.before);
    assert.equal(R.hbError.retry.status, 200);
    assert.equal(R.hbError.retry.already_claimed, true);
  });
});

describe("a heartbeat that matched no row is still a lost claim", () => {
  it("a NULL heartbeat answer is 409 lost claim race", () => {
    if (!probe.denoAvailable) return;
    const r = R.hbNull.heartbeat;
    assert.equal(r.status, 409, JSON.stringify(r));
    assert.match(String(r.body?.error), /lost claim race/);
    assert.equal(R.hbNull.heartbeatCalls, 1);
  });

  it("a row of nulls (no id) is 409 lost claim race, not ok", () => {
    if (!probe.denoAvailable) return;
    const r = R.hbRowOfNulls.heartbeat;
    assert.equal(r.status, 409, JSON.stringify(r));
    assert.match(String(r.body?.error), /lost claim race/);
    assert.notEqual(r.body?.ok, true);
  });
});

describe("a fleet whose streams could not be read is retryable, not a fleet with no streams", () => {
  it("the probe failed the streams read it meant to fail", () => {
    if (!probe.denoAvailable) return;
    assert.ok(R.streamsError.streamReads >= 1, "the claim never read fleet_streams");
  });

  it("a streams read that answered { error } is 503, nothing leased", () => {
    if (!probe.denoAvailable) return;
    const r = R.streamsError.claim;
    assert.equal(r.status, 503, `the failed streams read answered ${JSON.stringify(r)}`);
    assert.notEqual(r.body?.ok, true);
    assert.equal(r.body?.reason, "fleet_streams_unreadable");
    assert.equal(r.body?.code, "internal_error");
    assert.equal(R.streamsError.after.lease_holder, null, "a lease was taken on a fleet nobody can run");
    assert.equal(R.streamsError.after.claim_count, 0);
  });

  it("its body is not read as a definitive claim loss by morning's isDefinitiveClaimLoss", () => {
    if (!probe.denoAvailable) return;
    const r = R.streamsError.claim;
    assert.equal(readAsDefinitiveLoss(r), false, `a worker would drop this fleet: ${JSON.stringify(r)}`);
  });

  it("a fleet with no stream rows at all is still 409 fleet_streams_missing", () => {
    if (!probe.denoAvailable) return;
    const r = R.streamsMissing.claim;
    assert.equal(r.status, 409, JSON.stringify(r));
    assert.equal(r.body?.reason, "fleet_streams_missing");
    assert.equal(R.streamsMissing.after.lease_holder, null);
  });

  it("CONTROL — a fleet whose streams read cleanly is claimed with its streams", () => {
    if (!probe.denoAvailable) return;
    const r = R.streamsPresent.claim;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.body?.fleet, true);
    assert.equal(r.body?.streams?.[0]?.stream_key, "alpha");
  });
});

describe("the definitive-loss rule this file asserts against is morning's own", () => {
  const RUN_JS = packagePath("morning", "lib", "run.js");
  it("morning's isDefinitiveClaimLoss still uses the statuses and regex pinned above", (t) => {
    if (!existsSync(RUN_JS)) {
      t.skip("NOT_MEASURED: morning/ is not checked out beside sessiontwin/, so the pinned regex was not compared with its source");
      return;
    }
    const src = readFileSync(RUN_JS, "utf8");
    const at = src.indexOf("export function isDefinitiveClaimLoss(");
    assert.ok(at >= 0, "isDefinitiveClaimLoss is gone from morning/lib/run.js — re-read what a worker treats as a lost lease");
    const body = src.slice(at, src.indexOf("\n}\n", at));
    assert.match(body, /res\.status === 403 \|\| res\.status === 409 \|\| res\.status === 404/);
    const literal = body.match(/return (\/.+\/i)\s*\n?\s*\.test\(/);
    assert.ok(literal, "the error regex in isDefinitiveClaimLoss could not be read");
    assert.equal(literal[1], String(DEFINITIVE_ERROR), "morning widened or changed what it reads as a lost lease — re-check every 503 body here");
  });
});

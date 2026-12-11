/**
 * A CLOSE THE DATABASE COULD NOT ANSWER IS NOT A LOST LEASE.
 *
 * `report close` and `report release` each make one RPC (`close_mission`,
 * `release_mission_lease`). Before this file, `if (error || !data?.id)`
 * answered BOTH outcomes 409: an RPC that matched no row (the lease is gone, or
 * the mission already closed) and an RPC whose call FAILED (a connection reset,
 * a statement timeout — nothing is known about the lease). `morning/lib/run.js
 * isDefinitiveClaimLoss` reads every 409 as definitive, so on a failed close
 * the worker cleared its claim state and skipped `verify`: a mission that
 * finished had no Verdict, and the founder saw a failure for work that
 * completed. A failed release told the worker its lease was gone when nothing
 * had been measured either way.
 *
 * Now a failed RPC is 503, retryable, with a named `reason` (`close_failed`,
 * `release_failed`) and `code: internal_error`, and no sentence a worker reads
 * as a lost lease. Kept, each asserted below: a NULL answer is still 409 (after
 * close's replay re-read finds the mission still running); the `invalid close
 * status` raise is still answered by name, 409, as it was.
 *
 * Executed: the real `report` handler under Deno, on the in-repo supabase-fake
 * (`test/harness/supabase-plane/supabase-fake.js`), with one RPC made to fail
 * on the shared fake client. The probe is inline below and run with
 * `deno eval`, so this file writes nothing to disk. `denoAvailable: false` is
 * NOT_MEASURED, never a pass.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PLANE = join(ROOT, "test", "harness", "supabase-plane");

/* `morning/lib/run.js isDefinitiveClaimLoss`, as read on 2026-10-08.
 * `a-heartbeat-db-error-is-not-a-lost-claim.test.mjs` compares this pin with
 * morning's source when morning is checked out beside sessiontwin. */
const DEFINITIVE_STATUSES = [403, 404, 409];
const DEFINITIVE_ERROR = /already claimed|lost claim|not claimable|does not hold|lease (expired|lost)|mission not found/i;

function readAsDefinitiveLoss(r) {
  if (DEFINITIVE_STATUSES.includes(r.status)) return true;
  return DEFINITIVE_ERROR.test(String(r.body?.error || "")) || DEFINITIVE_ERROR.test(JSON.stringify(r.body ?? {}));
}

/* Runs inside Deno. Self-contained: it may only use its argument. */
async function closeProbe(U) {
  globalThis.fetch = (...a) => { throw new Error(`close probe: unexpected real fetch ${a[0]}`); };
  const fake = await import(U.fake);
  const { hashCliToken } = await import(U.cliToken);
  const realServe = Deno.serve;
  const captured = [];
  Deno.serve = (h) => { captured.push(h); return { finished: Promise.resolve() }; };
  await import(U.report + "?v=close-db-error-probe");
  Deno.serve = realServe;
  if (!captured.length) throw new Error("report never called Deno.serve");
  const report = captured[0];
  Deno.env.set("SUPABASE_URL", "http://fake.local");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");

  const CLI = "stwin_probe_close_db_error_0001";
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
  const row = (id) => {
    const m = fake.dump("missions").find((r) => r.id === id);
    return m ? { status: m.status, lease_holder: m.lease_holder ?? null } : null;
  };
  async function started() {
    fake.resetSupabaseFake();
    const ws = fake.seedWorkspace({ name: "Close Co", owner_email: "founder@example.com", member_emails: ["founder@example.com"], plan: "founder" });
    ws.cli_token_hash = await hashCliToken(CLI);
    const r = await call({ action: "start", goal: "Make the failing suite pass" });
    if (r.status !== 200 || !r.body?.mission_id || !r.body?.claim_token) throw new Error(`start refused: ${JSON.stringify(r)}`);
    return { missionId: String(r.body.mission_id), claimToken: String(r.body.claim_token) };
  }

  /* One action whose RPC is answered `answer` once, then the same call again
   * against the real fake. */
  async function answered(rpcName, answer, bodyOf) {
    const { missionId, claimToken } = await started();
    const before = row(missionId);
    let calls = 0;
    client.rpc = (name, params) => {
      if (name === rpcName) { calls += 1; return Promise.resolve(answer); }
      return realRpc(name, params);
    };
    let first;
    try { first = await call(bodyOf(missionId, claimToken)); } finally { client.rpc = realRpc; }
    const after = row(missionId);
    const retry = await call(bodyOf(missionId, claimToken));
    return {
      first, calls, before, after,
      retry: { status: retry.status, ok: retry.body?.ok ?? null, already_closed: retry.body?.already_closed ?? null },
      afterRetry: row(missionId),
    };
  }
  const close = (id, token) => ({ action: "close", mission_id: id, claim_token: token, status: "completed", summary: "done" });
  const release = (id, token) => ({ action: "release", mission_id: id, claim_token: token });
  const reset = { data: null, error: { message: "connection reset" } };

  return {
    closeError: await answered("close_mission", reset, close),
    closeNull: await answered("close_mission", { data: null, error: null }, close),
    closeRowOfNulls: await answered("close_mission", { data: { id: null, status: null }, error: null }, close),
    closeInvalidStatus: await answered("close_mission", { data: null, error: { message: "invalid close status" } }, close),
    releaseError: await answered("release_mission_lease", reset, release),
    releaseNull: await answered("release_mission_lease", { data: null, error: null }, release),
  };
}

function runProbe() {
  const U = {
    fake: pathToFileURL(join(PLANE, "supabase-fake.js")).href,
    cliToken: pathToFileURL(join(ROOT, "supabase", "functions", "_shared", "cli-token.ts")).href,
    report: pathToFileURL(join(ROOT, "supabase", "functions", "report", "index.ts")).href,
  };
  const code = `const __r = await (${closeProbe.toString()})(${JSON.stringify(U)});\nconsole.log(JSON.stringify(__r));`;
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

describe("a close whose database call failed is retryable, not a lost lease", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable, "NOT_MEASURED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  it("the probe held a lease and reached the close RPC it meant to fail", () => {
    if (!probe.denoAvailable) return;
    assert.notEqual(R.closeError.before.lease_holder, null, "start took no lease — nothing was tested");
    assert.equal(R.closeError.calls, 1, "close never called close_mission");
  });

  it("close_mission answering { error: connection reset } is 503 close_failed, not 409", () => {
    if (!probe.denoAvailable) return;
    const r = R.closeError.first;
    assert.equal(r.status, 503, `the failed close answered ${JSON.stringify(r)}`);
    assert.notEqual(r.body?.ok, true);
    assert.equal(r.body?.reason, "close_failed");
    assert.equal(r.body?.code, "internal_error");
    assert.match(String(r.body?.error), /^close not confirmed — retry/);
    assert.doesNotMatch(String(r.body?.error), /connection reset/, "the database's own sentence must not reach the wire");
  });

  it("its body is not read as a definitive claim loss by morning's isDefinitiveClaimLoss", () => {
    if (!probe.denoAvailable) return;
    const r = R.closeError.first;
    assert.equal(readAsDefinitiveLoss(r), false, `a worker would skip verify on this: ${JSON.stringify(r)}`);
  });

  it("the mission is still open under the same lease, and the same close then commits", () => {
    if (!probe.denoAvailable) return;
    assert.deepEqual(R.closeError.after, R.closeError.before);
    assert.equal(R.closeError.retry.status, 200);
    assert.equal(R.closeError.retry.ok, true);
    assert.notEqual(R.closeError.retry.already_closed, true, "the retry was the real close, not a replay");
    assert.deepEqual(R.closeError.afterRetry, { status: "completed", lease_holder: null });
  });
});

describe("a close that matched no row is still refused 409", () => {
  it("a NULL close_mission answer on a mission still running is 409 lost lease or already closed", () => {
    if (!probe.denoAvailable) return;
    const r = R.closeNull.first;
    assert.equal(r.status, 409, JSON.stringify(r));
    assert.match(String(r.body?.error), /close refused — lost lease or already closed/);
    assert.notEqual(r.body?.already_closed, true);
    assert.deepEqual(R.closeNull.after, R.closeNull.before);
  });

  it("a row of nulls (no id) is 409, not ok", () => {
    if (!probe.denoAvailable) return;
    const r = R.closeRowOfNulls.first;
    assert.equal(r.status, 409, JSON.stringify(r));
    assert.notEqual(r.body?.ok, true);
  });

  it("the 'invalid close status' raise is still answered by name, 409, not as a retryable 503", () => {
    if (!probe.denoAvailable) return;
    const r = R.closeInvalidStatus.first;
    assert.equal(r.status, 409, JSON.stringify(r));
    assert.equal(r.body?.deployed_status_vocabulary, false);
    assert.notEqual(r.body?.reason, "close_failed");
  });
});

describe("a release whose database call failed is retryable, not a lost lease", () => {
  it("the probe reached the release RPC it meant to fail", () => {
    if (!probe.denoAvailable) return;
    assert.equal(R.releaseError.calls, 1, "release never called release_mission_lease");
  });

  it("release_mission_lease answering { error: connection reset } is 503 release_failed, not 409", () => {
    if (!probe.denoAvailable) return;
    const r = R.releaseError.first;
    assert.equal(r.status, 503, `the failed release answered ${JSON.stringify(r)}`);
    assert.notEqual(r.body?.ok, true);
    assert.equal(r.body?.reason, "release_failed");
    assert.equal(r.body?.code, "internal_error");
    assert.doesNotMatch(String(r.body?.error), /connection reset/);
  });

  it("its body is not read as a definitive claim loss by morning's isDefinitiveClaimLoss", () => {
    if (!probe.denoAvailable) return;
    const r = R.releaseError.first;
    assert.equal(readAsDefinitiveLoss(r), false, `a worker would drop this lease: ${JSON.stringify(r)}`);
  });

  it("the lease is untouched, and the same release then succeeds", () => {
    if (!probe.denoAvailable) return;
    assert.deepEqual(R.releaseError.after, R.releaseError.before);
    assert.equal(R.releaseError.retry.status, 200);
    assert.equal(R.releaseError.afterRetry.lease_holder, null);
  });

  it("a NULL release answer is still 409 release refused", () => {
    if (!probe.denoAvailable) return;
    const r = R.releaseNull.first;
    assert.equal(r.status, 409, JSON.stringify(r));
    assert.match(String(r.body?.error), /release refused/);
  });
});

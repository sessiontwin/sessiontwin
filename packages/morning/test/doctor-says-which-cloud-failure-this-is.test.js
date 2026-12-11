/**
 * DOCTOR SAYS WHICH CLOUD FAILURE THIS IS.
 *
 * Two live incidents on 2026-08-11, and `morning doctor` was blind to both:
 *
 *   1. Every GitHub Actions tick for three days was killed at the 8-minute job
 *      timeout — the CLI had fallen back to interactive device login and was
 *      waiting for a human. Nothing on the machine recorded that it had not
 *      reached the company since Saturday, and `doctor` had nothing to say about
 *      the cloud side at all.
 *   2. The platform answered ordinary polling with
 *      `401 {"error":"Unauthorized — service-account token rejected"}` — it
 *      blamed the credential for a rate limit that heals in seconds.
 *
 * "The cloud refused us", "the cloud is throttling us" and "we cannot reach the
 * cloud" are three different problems with three different actions, and they
 * used to read the same (or, mostly, not read at all). This file pins the
 * distinction, from the exact production payloads.
 *
 * Two invariants run through every test here:
 *   - a check never claims success it did not observe — a probe that was not run
 *     is SKIPPED with a reason, never a green tick;
 *   - `doctor` does not mutate. The credential, the auth-failure counter and
 *     `last_success_at` must be byte-identical before and after. That is not
 *     hygiene: `report()` wipes the local secret on a SECOND credential-shaped
 *     refusal, so a diagnostic built on `report()` would let `morning doctor`,
 *     run twice during a 401-shaped rate limit, unlink the machine.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { cloudChecks, checkState, doctorAll } from "../lib/doctor.js";
import { probeCloud, report, isLinked, saveCloudConfig, classifyCloudRefusal } from "../lib/cloud.js";

const HOME = process.env.HOME;
const PATH = process.env.PATH;
const HOUR = 60 * 60 * 1000;
const MORNING_BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "morning.js");
let home;

/* A fake `claude`, first on PATH, in this process and every CLI it spawns.
 * doctorAll's executor-start probe runs `claude auth status`, and the real CLI
 * reads the founder's own Claude credential out of the login keychain whatever
 * HOME says — loop round 4 measured this file doing it four times. Signed out,
 * the way a fresh machine is. */
const FAKE_CLAUDE_DIR = mkdtempSync(join(tmpdir(), "morning-doctor-fake-claude-"));
writeFileSync(join(FAKE_CLAUDE_DIR, "claude"), `#!/bin/sh
[ "$1" = "--version" ] && { echo "0.0.0 (fake claude)"; exit 0; }
[ "$1" = "auth" ] && { echo '{"loggedIn":false}'; exit 1; }
exit 1
`, { mode: 0o755 });
process.on("exit", () => rmSync(FAKE_CLAUDE_DIR, { recursive: true, force: true }));

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "morning-doctor-cloud-"));
  process.env.HOME = home;
  process.env.PATH = `${FAKE_CLAUDE_DIR}:${PATH}`;
  process.env.MORNING_CREDENTIAL_STORE = "file";
});
afterEach(() => {
  process.env.HOME = HOME;
  process.env.PATH = PATH;
  delete process.env.MORNING_DOCTOR_NO_NETWORK;
  rmSync(home, { recursive: true, force: true });
});

/** Link this scratch HOME the way `morning link` would. */
function link(extra = {}) {
  mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, ".morning", "cloud.json"),
    `${JSON.stringify({
      workspace_id: "ws-live",
      api_base: "https://cloud.test/api/functions",
      credential_store: "file",
      linked_at: new Date(Date.now() - 4 * HOUR).toISOString(),
      token_expires_at: new Date(Date.now() + 20 * 24 * HOUR).toISOString(),
      last_success_at: new Date(Date.now() - 30_000).toISOString(),
      ...extra,
    }, null, 2)}\n`,
    { mode: 0o600 },
  );
  writeFileSync(join(home, ".morning", "cli.token.ws-live"), "stwin_doctor_probe_token_1234567890\n", { mode: 0o600 });
}

function metaBytes() {
  return readFileSync(join(home, ".morning", "cloud.json"), "utf8");
}

/**
 * A fetch that answers with one canned response and COUNTS ITS CALLS.
 *
 * The count is the harness assertion (rule 5): "the probe reported unreachable"
 * proves nothing about classification if the probe never actually asked.
 */
function serve(status, body) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  f.calls = calls;
  return f;
}

/** A fetch that fails the way an offline machine fails. */
function networkError(code = "ENOTFOUND") {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    const err = new TypeError("fetch failed");
    err.cause = Object.assign(new Error(`getaddrinfo ${code} cloud.test`), { code });
    throw err;
  };
  f.calls = calls;
  return f;
}

function byName(checks, name) {
  const c = checks.find((x) => x.name === name);
  assert.ok(c, `HARNESS FAILURE: doctor has no "${name}" check — got ${checks.map((x) => x.name).join(", ")}`);
  return c;
}

describe("the three failures are three different sentences", () => {
  it("REFUSED — the exact production 401 is named as a refusal of THIS credential, and nothing is revoked", async () => {
    link();
    const before = metaBytes();
    const fetchImpl = serve(401, { error: "Unauthorized — service-account token rejected" });

    const probe = await probeCloud({ fetchImpl });
    assert.equal(probe.state, "refused", "a credential refusal must not read as anything else");
    assert.equal(fetchImpl.calls.length, 1, "HARNESS FAILURE: the probe never asked the cloud");

    const checks = await cloudChecks({ fetchImpl });
    const reach = byName(checks, "Cloud reachability");
    assert.equal(checkState(reach), "fail");
    assert.match(reach.detail, /REFUSED/i);
    assert.doesNotMatch(reach.detail, /rate.?limit|cannot reach/i, "a refusal must not borrow another failure's words");
    assert.ok(reach.fix, "every check names the action that fixes it");
    assert.match(reach.fix, /morning link/, "the fix for a refused credential is a new one");

    // The whole point of not building this on `report()`.
    assert.equal(metaBytes(), before, "doctor wrote to cloud.json");
    assert.equal(isLinked(), true, "doctor revoked a credential it was asked to inspect");
  });

  it("RATE LIMITED — the 500 'Rate limit exceeded' is not a credential problem and says so", async () => {
    link();
    const before = metaBytes();
    const fetchImpl = serve(500, { error: "Rate limit exceeded" });

    const probe = await probeCloud({ fetchImpl });
    assert.equal(probe.state, "rate_limited", "the platform's 500-shaped rate limit read as a server fault");

    const checks = await cloudChecks({ fetchImpl });
    const reach = byName(checks, "Cloud reachability");
    assert.equal(checkState(reach), "warn", "a rate limit is transient — it must not fail doctor");
    assert.match(reach.detail, /RATE-LIMITING/i);
    assert.match(reach.detail, /credential is fine/i, "the operator must be told NOT to re-link");
    assert.match(reach.fix, /wait/i);
    assert.equal(metaBytes(), before);
  });

  it("RATE LIMITED — a 401 that blames the token but says 'rate limit' is still a rate limit", async () => {
    // The production pair: the same condition arrives as 500 sometimes and as a
    // 401 other times. `doctor` must read the words, not only the status.
    link();
    const fetchImpl = serve(401, { error: "Rate limit exceeded — too many requests" });
    const probe = await probeCloud({ fetchImpl });
    assert.equal(probe.state, "rate_limited", "a 401 that admits it is a rate limit was read as a revocation");

    const reach = byName(await cloudChecks({ fetchImpl }), "Cloud reachability");
    assert.equal(checkState(reach), "warn");
    assert.equal(isLinked(), true);
  });

  it("RATE LIMITED — a plain 429 counts too", async () => {
    link();
    const fetchImpl = serve(429, { error: "Too Many Requests" });
    assert.equal((await probeCloud({ fetchImpl })).state, "rate_limited");
  });

  it("doctor and the worker read a refusal with ONE function — the classifier itself", () => {
    // `probeCloud` checks "rate limited" before "credential shaped", so the
    // ordering alone would hide a classifier that called a throttled 401 a
    // revocation — and `report()`, which has no such ordering, would then COUNT
    // that 401 toward wiping the secret while doctor reported it as harmless.
    // The two must never be able to drift, so the shared function is pinned here.
    assert.equal(classifyCloudRefusal(401, "Rate limit exceeded").credentialShaped, false,
      "a throttled 401 is credential-shaped — report() would count it toward revocation");
    assert.equal(classifyCloudRefusal(429, "Too Many Requests").credentialShaped, false);
    assert.equal(classifyCloudRefusal(500, "Rate limit exceeded").rateLimited, true);
    // CONTROL — the classifier still recognises a real refusal (rule 4).
    assert.equal(classifyCloudRefusal(401, "Unauthorized — service-account token rejected").credentialShaped, true);
    // And §14, unchanged: a mission-scoped lease refusal is nobody's credential.
    assert.equal(
      classifyCloudRefusal(403, "claim_token does not hold this lease").credentialShaped,
      false,
    );
  });

  it("UNREACHABLE — a network error names the host and says nothing about the credential", async () => {
    link();
    const before = metaBytes();
    const fetchImpl = networkError("ENOTFOUND");

    const probe = await probeCloud({ fetchImpl });
    assert.equal(probe.state, "unreachable", "an offline machine must not read as a refusal");
    assert.equal(probe.code, "ENOTFOUND");
    assert.equal(fetchImpl.calls.length, 1, "HARNESS FAILURE: the probe never asked");

    const reach = byName(await cloudChecks({ fetchImpl }), "Cloud reachability");
    assert.equal(checkState(reach), "warn", "being offline is not a broken link — it must not fail doctor");
    assert.match(reach.detail, /CANNOT REACH/i);
    assert.match(reach.detail, /cloud\.test/, "the message names the host we failed to reach");
    assert.match(reach.detail, /nothing was said about the credential/i);
    assert.equal(metaBytes(), before);
  });

  it("UNREACHABLE — connection refused reads the same way, and doctor still returns", async () => {
    link();
    const reach = byName(await cloudChecks({ fetchImpl: networkError("ECONNREFUSED") }), "Cloud reachability");
    assert.equal(checkState(reach), "warn");
    assert.match(reach.detail, /ECONNREFUSED/);
  });

  it("TIMEOUT — a cloud that takes the call and goes quiet is its own state, bounded", async () => {
    link();
    // Answers only when the deadline fires — the shape `report()` measured in
    // production, where a trickled body waited forever. The interval is not
    // decoration: a real open socket holds the event loop, and `AbortSignal`'s
    // own timer is unref'd, so without it node would call the loop empty and
    // the "it waited" assertion below could never be made.
    const fetchImpl = (url, init) => new Promise((_res, rej) => {
      const socket = setInterval(() => {}, 20);
      init.signal.addEventListener("abort", () => {
        clearInterval(socket);
        rej(init.signal.reason);
      });
    });

    const started = Date.now();
    const probe = await probeCloud({ fetchImpl, timeoutMs: 120 });
    const elapsed = Date.now() - started;

    assert.equal(probe.state, "timeout", "a silent cloud must not read as unreachable — different action");
    assert.ok(elapsed < 5_000, `the probe was not bounded: waited ${elapsed}ms`);
    assert.ok(elapsed >= 100, `HARNESS FAILURE: it returned in ${elapsed}ms — it never waited on the deadline`);

    const reach = byName(await cloudChecks({ fetchImpl, timeoutMs: 120 }), "Cloud reachability");
    assert.equal(checkState(reach), "warn");
    assert.match(reach.detail, /NO ANSWER WITHIN 120ms/);
  });

  it("CONTROL — a cloud that answers is the only thing that reads as reachable", async () => {
    // Rule 4. Without this, a `probeCloud` that returned "refused" for every
    // input would satisfy the refusal test and nothing would notice.
    link();
    const fetchImpl = serve(200, { ok: true, plan: "pro" });
    const probe = await probeCloud({ fetchImpl });
    assert.equal(probe.state, "reachable");
    assert.equal(probe.plan, "pro");

    const reach = byName(await cloudChecks({ fetchImpl }), "Cloud reachability");
    assert.equal(checkState(reach), "pass");
    assert.match(reach.detail, /HTTP 200/);

    // Even a SUCCESS must not write: `last_success_at` is the worker's fact to
    // record, not the diagnostic's. A doctor that stamped it would forge the
    // very evidence incident 1 needed.
    const meta = JSON.parse(metaBytes());
    assert.match(meta.last_success_at, /^/);
    assert.ok(Date.now() - Date.parse(meta.last_success_at) > 20_000, "doctor stamped last_success_at itself");
  });

  it("the probe asks the read-only `status` action, with the bearer credential", async () => {
    link();
    const fetchImpl = serve(200, { ok: true });
    await probeCloud({ fetchImpl });
    const { url, init } = fetchImpl.calls[0];
    assert.equal(url, "https://cloud.test/api/functions/report");
    assert.match(init.headers.Authorization, /^Bearer stwin_/);
    const body = JSON.parse(init.body);
    assert.equal(body.action, "status", "doctor must not probe with an action that changes anything");
    assert.equal(body.workspace_id, "ws-live");
  });
});

describe("a check that did not look never shows a tick", () => {
  it("an unlinked machine SKIPS every cloud check, and never touches the network", async () => {
    let called = 0;
    const fetchImpl = async () => { called += 1; throw new Error("unreachable"); };
    const checks = await cloudChecks({ fetchImpl });

    for (const name of ["Cloud link", "Cloud credential", "Cloud last contact", "Cloud auth failures", "Cloud reachability"]) {
      const c = byName(checks, name);
      assert.equal(checkState(c), "skip", `${name} was not skipped on an unlinked machine`);
      assert.equal(c.ok, false, `${name} claimed ok:true without observing anything`);
      assert.ok(c.detail, `${name} skipped without saying why`);
      assert.ok(c.fix, `${name} skipped without naming the way out`);
    }
    assert.equal(called, 0, "an unlinked machine must not be probed");
  });

  it("MORNING_DOCTOR_NO_NETWORK=1 skips the probe by name, and does not fake a pass", async () => {
    link();
    process.env.MORNING_DOCTOR_NO_NETWORK = "1";
    let called = 0;
    const fetchImpl = async () => { called += 1; return new Response("{}", { status: 200 }); };
    const reach = byName(await cloudChecks({ fetchImpl }), "Cloud reachability");
    assert.equal(called, 0);
    assert.equal(checkState(reach), "skip");
    assert.equal(reach.ok, false);
    assert.match(reach.detail, /MORNING_DOCTOR_NO_NETWORK/);
  });

  it("linked metadata with no usable credential FAILS — believing you are linked is the incident", async () => {
    link();
    rmSync(join(home, ".morning", "cli.token.ws-live"));
    let called = 0;
    const fetchImpl = async () => { called += 1; return new Response("{}", { status: 200 }); };

    const checks = await cloudChecks({ fetchImpl });
    const linkCheck = byName(checks, "Cloud link");
    assert.equal(checkState(linkCheck), "fail");
    assert.match(linkCheck.detail, /credential is unusable/i);
    assert.match(linkCheck.fix, /morning link/);
    assert.equal(checkState(byName(checks, "Cloud reachability")), "skip", "a probe with no credential is not a probe");
    assert.equal(called, 0);
  });
});

describe("the credential is warned about before it dies, not after", () => {
  it("near expiry WARNS while the token still works", async () => {
    link({ token_expires_at: new Date(Date.now() + 6 * HOUR).toISOString() });
    const c = byName(await cloudChecks({ fetchImpl: serve(200, { ok: true }) }), "Cloud credential");
    assert.equal(checkState(c), "warn", "6 hours left is a warning, not a pass");
    assert.match(c.detail, /expires in 6h/);
    assert.match(c.fix, /morning link/);
    // And it is a WARNING: the machine still works tonight.
    assert.equal(isLinked(), true);
  });

  it("CONTROL — a token with weeks left passes", async () => {
    link({ token_expires_at: new Date(Date.now() + 20 * 24 * HOUR).toISOString() });
    const c = byName(await cloudChecks({ fetchImpl: serve(200, { ok: true }) }), "Cloud credential");
    assert.equal(checkState(c), "pass");
    assert.match(c.detail, /valid for 20d/);
  });

  it("an expired token FAILS and is not reported as merely near expiry", async () => {
    link({ token_expires_at: new Date(Date.now() - 2 * HOUR).toISOString() });
    const checks = await cloudChecks({ fetchImpl: serve(200, { ok: true }) });
    assert.equal(checkState(byName(checks, "Cloud credential")), "fail");
    assert.match(byName(checks, "Cloud credential").detail, /expired 2h ago/);
    assert.equal(checkState(byName(checks, "Cloud link")), "fail", "an expired credential is not a working link");
  });

  it("no recorded expiry is SKIPPED, not passed — we do not know, and say so", async () => {
    link({ token_expires_at: null });
    const c = byName(await cloudChecks({ fetchImpl: serve(200, { ok: true }) }), "Cloud credential");
    assert.equal(checkState(c), "skip");
    assert.equal(c.ok, false);
    assert.match(c.detail, /cannot say when the token dies/i);
  });

  it("a revoked credential is named with its reason", async () => {
    link({ revoked_at: new Date().toISOString(), revoke_reason: "token revoked by owner" });
    const c = byName(await cloudChecks({ fetchImpl: serve(200, { ok: true }) }), "Cloud link");
    assert.equal(checkState(c), "fail");
    assert.match(c.detail, /revoked/);
    assert.match(c.detail, /token revoked by owner/);
  });
});

describe("the interval between one refusal and a revocation is visible", () => {
  it("an unconfirmed auth failure is reported as exactly that — not as a revocation", async () => {
    link({
      auth_failures: {
        count: 1,
        first_at: new Date(Date.now() - 60_000).toISOString(),
        last_reason: "Unauthorized — service-account token rejected",
      },
    });
    const c = byName(await cloudChecks({ fetchImpl: serve(200, { ok: true }) }), "Cloud auth failures");
    assert.equal(checkState(c), "warn");
    assert.match(c.detail, /1 of 2/);
    assert.match(c.detail, /NOT a revocation yet/i);
    assert.match(c.detail, /service-account token rejected/, "the operator sees what the server actually said");
    assert.match(c.fix, /rate-limiting you, do nothing/i, "the first advice is the one that is usually right");
    assert.equal(isLinked(), true, "doctor must not act on a count it merely read");
  });

  it("CONTROL — a clean machine reports none, and a warning here means something", async () => {
    link();
    const c = byName(await cloudChecks({ fetchImpl: serve(200, { ok: true }) }), "Cloud auth failures");
    assert.equal(checkState(c), "pass");
    assert.match(c.detail, /none recorded/);
  });

  it("a count that aged out of the window is reported as no longer counting", async () => {
    link({
      auth_failures: {
        count: 1,
        first_at: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        last_reason: "Unauthorized",
      },
    });
    const c = byName(await cloudChecks({ fetchImpl: serve(200, { ok: true }) }), "Cloud auth failures");
    assert.equal(checkState(c), "pass");
    assert.match(c.detail, /aged out/);
  });
});

describe("when this machine last actually reached the company", () => {
  it("a machine that has never succeeded says so — the three-day GHA silence", async () => {
    link({ last_success_at: null });
    const c = byName(await cloudChecks({ fetchImpl: serve(200, { ok: true }) }), "Cloud last contact");
    assert.equal(checkState(c), "warn");
    assert.match(c.detail, /no successful cloud call has ever been recorded/i);
    assert.ok(c.fix, "and it names how to find out whether it can reach the cloud at all");
  });

  it("a linked machine silent for days is a warning with the age in it", async () => {
    link({ last_success_at: new Date(Date.now() - 3 * 24 * HOUR).toISOString() });
    const c = byName(await cloudChecks({ fetchImpl: serve(200, { ok: true }) }), "Cloud last contact");
    assert.equal(checkState(c), "warn");
    assert.match(c.detail, /last success 3d ago/);
  });

  it("CONTROL — a machine that reported minutes ago passes", async () => {
    link({ last_success_at: new Date(Date.now() - 5 * 60_000).toISOString() });
    const c = byName(await cloudChecks({ fetchImpl: serve(200, { ok: true }) }), "Cloud last contact");
    assert.equal(checkState(c), "pass");
    assert.match(c.detail, /last success 5m ago/);
  });

  it("the worker records the success doctor reads — the fact exists because report() writes it", async () => {
    // Incident 1's missing datum, end to end: nothing recorded the last time
    // this machine reached the company, so nothing could report on it.
    saveCloudConfig({
      workspace_id: "ws-live",
      token: "stwin_success_recording_token_123456",
      api_base: "https://cloud.test/api/functions",
    });
    const saved = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    try {
      const before = JSON.parse(metaBytes()).last_success_at ?? null;
      assert.equal(before, null, "HARNESS FAILURE: a fresh link already claims a success");
      const res = await report("status", {});
      assert.equal(res.ok, true);
      const after = JSON.parse(metaBytes()).last_success_at;
      assert.ok(after, "a successful cloud call left no trace on this machine");
      assert.ok(Date.now() - Date.parse(after) < 10_000);
    } finally {
      globalThis.fetch = saved;
    }
  });
});

describe("doctorAll joins the two halves without letting the cloud wedge them", () => {
  it("a refused credential fails doctor; a rate limit does not", async () => {
    link();
    const refused = await doctorAll(process.cwd(), { fetchImpl: serve(401, { error: "Unauthorized — token rejected" }) });
    assert.ok(refused.checks.some((c) => c.name === "Cloud reachability"), "cloud checks are not wired into doctorAll");
    assert.equal(refused.ok, false, "a cloud that refuses this machine must not report a healthy doctor");

    const limited = await doctorAll(process.cwd(), { fetchImpl: serve(500, { error: "Rate limit exceeded" }) });
    const reach = byName(limited.checks, "Cloud reachability");
    assert.equal(checkState(reach), "warn");
    // `limited.ok` also carries the LOCAL checks, which vary by machine — the
    // claim under test is only that the rate limit itself did not fail it.
    assert.equal(reach.required, false, "a rate limit was allowed to fail doctor");
  });

  it("the real CLI prints the cloud lines and EXITS — offline, against a dead port", () => {
    // The whole feature is worthless if `morning doctor` itself never reaches it,
    // which is this repository's documented defect class. 127.0.0.1:1 refuses
    // instantly, so this is offline-safe and fast.
    link({ api_base: "http://127.0.0.1:1/api/functions" });
    const repo = mkdtempSync(join(tmpdir(), "morning-doctor-cli-"));
    try {
      const r = spawnSync(process.execPath, [MORNING_BIN, "doctor"], {
        cwd: repo,
        encoding: "utf8",
        timeout: 90_000,
        env: {
          ...process.env,
          HOME: home,
          MORNING_CREDENTIAL_STORE: "file",
          MORNING_DOCTOR_TIMEOUT_MS: "1500",
          STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
          NO_COLOR: "1",
        },
      });
      const out = `${r.stdout || ""}${r.stderr || ""}`;
      assert.equal(r.signal, null, `morning doctor hung and was killed:\n${out}`);
      assert.doesNotMatch(out, /ReferenceError|is not a function|Cannot read properties of (undefined|null)/, out);
      assert.match(out, /Cloud link — workspace ws-live/, `the cloud checks never printed:\n${out}`);
      assert.match(out, /Cloud reachability/, out);
      assert.match(out, /CANNOT REACH THE CLOUD/i, `an unreachable cloud was not named as such:\n${out}`);
      assert.doesNotMatch(out, /✓ Cloud reachability/, "a probe that failed printed a tick");
      assert.match(out, /→ /, "a failing check printed no action to take");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("offline: doctorAll resolves, with no unhandled rejection and no hang", async () => {
    link();
    const rejections = [];
    const onUnhandled = (e) => rejections.push(e);
    process.on("unhandledRejection", onUnhandled);
    try {
      const started = Date.now();
      const d = await doctorAll(process.cwd(), { fetchImpl: networkError("ENOTFOUND"), timeoutMs: 100 });
      assert.ok(Date.now() - started < 60_000, "doctor hung while offline");
      assert.equal(checkState(byName(d.checks, "Cloud reachability")), "warn");
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(rejections, [], "an offline doctor left an unhandled rejection");
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

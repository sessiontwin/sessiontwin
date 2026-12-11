/**
 * THE WORKER PULSE IS THE FOUNDER'S, AND ONLY FOR THEIR OWN COMPANY.
 *
 * `worker_pulse` (workspace action) answers three questions an operator had no
 * door for: how long ago a worker last reported, how many are live for THIS
 * company, and when its machine credential expires — where the plane knows.
 *
 * It is not on /health, on purpose: `health/index.ts` is public and its header
 * (audit F117) is the rule that a liveness answer is not a diagnostic channel.
 * The last describe below holds that line.
 *
 * Two halves: the pure derivation (`_shared/worker-pulse.ts`, executed here
 * under Node) and the handler (`worker-pulse-probe.mjs`, executed under Deno
 * through every principal that could ask).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const REPO_ROOT = join(ROOT, "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "worker-pulse-probe.mjs");
const MODULE = join(ROOT, "functions/_shared/worker-pulse.ts");

let denoAvailable = true;
let r = null;
try {
  const out = execFileSync("deno", ["run", "-A", PROBE], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 120_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  r = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (err?.code === "ENOENT") denoAvailable = false;
  else throw err; // a throw inside the probe is a HARNESS defect, never a pass
}

const NOW = Date.parse("2026-10-07T12:00:00.000Z");
const ago = (s) => new Date(NOW - s * 1000).toISOString();
const ahead = (s) => new Date(NOW + s * 1000).toISOString();

describe("the derivation, executed", () => {
  it("the module exists", () => {
    assert.ok(existsSync(MODULE), "_shared/worker-pulse.ts is missing");
  });

  it("live means reported inside connection_health's own online window, and the newest report sets the age", async () => {
    const { workerPulse } = await import(pathToFileURL(MODULE).href);
    const { ENV_ONLINE_MS } = await import(pathToFileURL(join(ROOT, "functions/_shared/connection-health-edge.ts")).href);
    const p = workerPulse({
      environments: [{ last_seen_at: ago(30) }, { last_seen_at: ago(119) }, { last_seen_at: ago(121) }, { last_seen_at: null }],
      serviceTokens: [],
      cliLinked: false,
      nowMs: NOW,
    });
    assert.equal(p.live_window_s, ENV_ONLINE_MS / 1000);
    assert.equal(p.live_workers, 2);
    assert.equal(p.last_heartbeat_age_s, 30);
    assert.equal(p.last_heartbeat_at, ago(30));
  });

  it("nothing ever reported is UNKNOWN with a reason, never an age of zero", async () => {
    const { workerPulse } = await import(pathToFileURL(MODULE).href);
    const p = workerPulse({ environments: [], serviceTokens: [], cliLinked: false, nowMs: NOW });
    assert.equal(p.last_heartbeat_age_s, null);
    assert.equal(p.last_heartbeat_at, null);
    assert.equal(p.last_heartbeat_absent_because, "no_linked_machine_has_reported");
    assert.equal(p.live_workers, 0);
  });

  it("a read cut while its last row is still live makes the count a floor; cut past the window it is exact", async () => {
    const { workerPulse, WORKER_PULSE_ENV_CAP } = await import(pathToFileURL(MODULE).href);
    const allLive = Array.from({ length: WORKER_PULSE_ENV_CAP + 1 }, () => ({ last_seen_at: ago(10) }));
    const a = workerPulse({ environments: allLive, serviceTokens: [], cliLinked: false, nowMs: NOW });
    assert.equal(a.live_workers, WORKER_PULSE_ENV_CAP);
    assert.equal(a.live_workers_is_floor, true);
    assert.equal(a.machines_truncated, true);
    const tailOld = [{ last_seen_at: ago(10) }, ...Array.from({ length: WORKER_PULSE_ENV_CAP }, () => ({ last_seen_at: ago(3600) }))];
    const b = workerPulse({ environments: tailOld, serviceTokens: [], cliLinked: false, nowMs: NOW });
    assert.equal(b.live_workers, 1);
    assert.equal(b.live_workers_is_floor, false);
  });

  it("the CLI token's expiry is UNKNOWN to the plane and says so; a service token's is read, soonest unexpired first", async () => {
    const { workerPulse } = await import(pathToFileURL(MODULE).href);
    const p = workerPulse({
      environments: [],
      serviceTokens: [
        { token_prefix: "stsa_far…", expires_at: ahead(90 * 86400) },
        { token_prefix: "stsa_near…", expires_at: ahead(3600) },
        { token_prefix: "stsa_gone…", expires_at: ago(60) },
        { token_prefix: "stsa_clock_", expires_at: ahead(60) },
        { token_prefix: "stsa_forever…", expires_at: null },
      ],
      cliLinked: true,
      nowMs: NOW,
    });
    assert.equal(p.credentials.cli_token.linked, true);
    assert.equal(p.credentials.cli_token.expires_at, null);
    assert.equal(p.credentials.cli_token.expires_at_absent_because, "cli_token_has_no_expiry_on_record");
    assert.equal(p.credentials.soonest_expires_at, ahead(3600));
    assert.equal(p.credentials.soonest_expires_in_s, 3600);
    assert.deepEqual(p.credentials.service_tokens.map((t) => t.prefix), ["stsa_far…", "stsa_near…", "stsa_gone…", "stsa_forever…"],
      "the plane's own clock token was reported as a worker credential");
    assert.equal(p.credentials.service_tokens.find((t) => t.prefix === "stsa_gone…").expired, true);
  });

  it("with only expired tokens there is no soonest expiry, and the reason says why", async () => {
    const { workerPulse } = await import(pathToFileURL(MODULE).href);
    const p = workerPulse({ environments: [], serviceTokens: [{ token_prefix: "stsa_gone…", expires_at: ago(60) }], cliLinked: false, nowMs: NOW });
    assert.equal(p.credentials.soonest_expires_at, null);
    assert.equal(p.credentials.soonest_absent_because, "every_token_on_record_has_expired");
  });
});

describe("the handler ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing about the handler");
    assert.ok(r && typeof r === "object", "the probe printed no result");
  });
});

describe("the owner reads their own company's pulse", () => {
  it("company A: two live machines, the stale one and the archived one not counted, last report 30 s ago", () => {
    assert.equal(r.ownerA.status, 200, JSON.stringify(r.ownerA));
    assert.equal(r.ownerA.workspace_id, r.wsA);
    assert.equal(r.ownerA.live_workers, 2);
    assert.equal(r.ownerA.live_workers_is_floor, false);
    assert.equal(r.ownerA.machines_read, 3, "an archived machine was read into the pulse");
    assert.ok(r.ownerA.last_heartbeat_age_s >= 30 && r.ownerA.last_heartbeat_age_s <= 35,
      `age ${r.ownerA.last_heartbeat_age_s} — the archived machine's fresher report leaked in, or the age is wrong`);
  });

  it("company A's credentials: the linked Mac with no expiry on record, the long-lived token's date, no clock token", () => {
    const c = r.ownerA.credentials;
    assert.equal(c.cli_token.linked, true);
    assert.equal(c.cli_token.expires_at, null);
    assert.equal(c.cli_token.expires_at_absent_because, "cli_token_has_no_expiry_on_record");
    assert.deepEqual(c.service_tokens.map((t) => [t.prefix, t.expired]), [["stsa_worker_p…", false], ["stsa_expired_…", true]]);
    assert.ok(c.soonest_expires_in_s > 199 * 86400 && c.soonest_expires_in_s <= 200 * 86400, JSON.stringify(c));
    for (const t of c.service_tokens) {
      assert.deepEqual(Object.keys(t).sort(), ["expired", "expires_at", "expires_in_s", "prefix"], "a token row carries more than its prefix and expiry");
    }
  });

  it("company B's owner reads company B — three live machines, its own token — and nothing of A", () => {
    assert.equal(r.ownerB.status, 200, JSON.stringify(r.ownerB));
    assert.equal(r.ownerB.workspace_id, r.wsB);
    assert.equal(r.ownerB.live_workers, 3);
    assert.ok(r.ownerB.last_heartbeat_age_s >= 5 && r.ownerB.last_heartbeat_age_s <= 10);
    assert.equal(r.ownerB.credentials.cli_token.linked, false);
    assert.deepEqual(r.ownerB.credentials.service_tokens.map((t) => t.prefix), ["stsa_b_token…"]);
  });

  it("an empty company reads UNKNOWN age and zero live, with the reasons named", () => {
    assert.equal(r.ownerC.status, 200);
    assert.equal(r.ownerC.last_heartbeat_age_s, null);
    assert.equal(r.ownerC.last_heartbeat_absent_because, "no_linked_machine_has_reported");
    assert.equal(r.ownerC.live_workers, 0);
    assert.equal(r.ownerC.credentials.soonest_absent_because, "no_service_token_on_record");
  });
});

describe("nobody else reads it", () => {
  const refusedWithNothing = (row, status) => {
    assert.equal(row.status, status, JSON.stringify(row));
    assert.equal(row.live_workers, null);
    assert.equal(row.credentials, null);
    assert.equal(row.last_heartbeat_age_s, null);
  };

  it("company B's owner naming company A's id is refused", () => refusedWithNothing(r.ownerBNamingA, 403));
  it("a member of company A is refused, owner_only", () => {
    refusedWithNothing(r.memberA, 403);
    assert.equal(r.memberA.reason, "owner_only");
  });
  it("company A's own service token is refused — a worker does not read its own report card", () => {
    refusedWithNothing(r.serviceTokenA, 403);
    /* Was "owner_only" until 2026-10-07. Now that `worker_pulse` is in
     * OWNER_ONLY_WORKSPACE_ACTIONS, the plane-wide suite
     * (`the-owner-gate-refuses-and-not-only-appears.test.mjs`) holds every
     * owner-only door to one machine vocabulary; a machine refused by name
     * before the gate says `browser_owner_required`, as delete_account does.
     * Still a 403 that returns nothing — only the reason word changed. */
    assert.equal(r.serviceTokenA.reason, "browser_owner_required");
  });
  it("company A's linked Mac (its CLI token) is refused", () => {
    refusedWithNothing(r.cliTokenA, 403);
    /* Was "owner_only" until 2026-10-07. Now that `worker_pulse` is in
     * OWNER_ONLY_WORKSPACE_ACTIONS, the plane-wide suite
     * (`the-owner-gate-refuses-and-not-only-appears.test.mjs`) holds every
     * owner-only door to one machine vocabulary; a machine refused by name
     * before the gate says `browser_owner_required`, as delete_account does.
     * Still a 403 that returns nothing — only the reason word changed. */
    assert.equal(r.cliTokenA.reason, "browser_owner_required");
  });
  it("a signed-in stranger is refused, with or without naming company A", () => {
    refusedWithNothing(r.stranger, 403);
    refusedWithNothing(r.strangerNamingA, 403);
    assert.equal(r.workspacesAfter, 3, "asking for the pulse opened a company for a stranger");
  });
  it("no credential at all is a 401", () => refusedWithNothing(r.noBearer, 401));
});

describe("an unread table refuses — it does not answer zero", () => {
  it("machines unreadable → 503 environments_read_failed, no count", () => {
    assert.equal(r.envReadFails.status, 503, JSON.stringify(r.envReadFails));
    assert.equal(r.envReadFails.reason, "environments_read_failed");
    assert.equal(r.envReadFails.live_workers, null);
  });
  it("credentials unreadable → 503 service_tokens_read_failed, no expiry", () => {
    assert.equal(r.tokenReadFails.status, 503, JSON.stringify(r.tokenReadFails));
    assert.equal(r.tokenReadFails.reason, "service_tokens_read_failed");
    assert.equal(r.tokenReadFails.credentials, null);
  });
});

describe("/health stays the public door that reveals nothing", () => {
  it("the health handler reads no machine, no credential, and names no pulse field", () => {
    const src = readFileSync(join(ROOT, "functions/health/index.ts"), "utf8");
    for (const word of ["worker_pulse", "workerPulse", "live_workers", "environments", "service_tokens", "cli_token"]) {
      assert.equal(src.includes(word), false, `health/index.ts mentions ${word}`);
    }
  });
});

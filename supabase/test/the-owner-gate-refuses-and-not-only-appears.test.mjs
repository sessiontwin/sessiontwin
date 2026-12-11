/**
 * THE GATE IS WRITTEN. DOES IT REFUSE?
 *
 * On 2026-09-06 one line was changed in place, in `social_post_create`:
 *
 *   -  if (!iam.ok) return json({ error: iam.error, reason: iam.reason }, iam.status);
 *   +  if (!iam.ok) console.log({ error: iam.error, reason: iam.reason }, iam.status);
 *
 * All 406 suites stayed green — supabase 1729/1729, SPA 3684/25, byte-identical
 * to baseline. `social_post_create` is owner-only precisely because it is
 * unrecallable: pg_cron later publishes the row under the company's own
 * connected social accounts with no further human step. An invited teammate's
 * ordinary browser session is a real principal — `invite` writes
 * `member_emails` and `workspaceForEmail` resolves that person into the
 * founder's workspace — and with the refusal gone the user reaches it, as does a
 * service token carrying no scope at all.
 *
 * Nothing caught it because the two suites that name this gate read SOURCE
 * TEXT: that `requireOwnerMutation` appears, and appears before the write. Both
 * see the gate is WRITTEN. Neither sees whether it REFUSES. The same one-line
 * shape applies to all 45 owner-only call sites in that file.
 *
 * So this suite executes the handler. The invariant needs no per-action
 * fixtures, because the gate runs before body validation: for EVERY owner-only
 * action a non-owner member must receive 403. An action that answers 400 has
 * already let their past the gate and into the handler.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { ownerGateProbeResults } from "./lib/owner-gate-probe.mjs";

const { denoAvailable, results } = ownerGateProbeResults();

describe("the probe ran at all", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(
      denoAvailable,
      "deno is not installed — every assertion below is NOT_MEASURED, not passing. "
      + "CI installs it via denoland/setup-deno in the supabase-unit job.",
    );
  });

  it("and it probed a plausible number of owner-only actions", () => {
    // If this collapses to a handful, the action scan broke and every
    // assertion below would pass over an empty set.
    assert.ok(results.probed >= 30, `only ${results.probed} owner-only actions probed`);
  });

  it("the fixture is a working workspace, not one that refuses everyone", () => {
    // Without this control, a broken fake that 403s every caller would make
    // this file look like a perfect gate.
    assert.equal(
      results.owner.ping.status,
      200,
      "the OWNER is being refused too — the probe is measuring a broken fixture, not a gate",
    );
  });
});

describe("every owner-only action refuses a member", () => {
  it("403 owner_only, with no exceptions", () => {
    const wrong = Object.entries(results.member)
      .filter(([, r]) => r.status !== 403 || r.reason !== "owner_only")
      .map(([action, r]) => `${action} -> ${r.status} ${r.reason ?? r.error ?? ""}`);
    assert.deepEqual(
      wrong,
      [],
      "these owner-only actions did not refuse an invited teammate's browser session",
    );
  });
});

/**
 * A `stwin_` CLI TOKEN IS NOT THE FOUNDER. Measured 2026-09-17, before the
 * fix, on this exact probe: every owner-only action answered the CLI token as
 * it answered the owner — `invite` 200 with a human member added, `hire_agent`
 * past the gate, `create_device_pair` minted a pair. `requireOwner` opened
 * with `if (auth.mode === "cli_token") return { ok: true }`. Decision #7
 * (docs/open/DECISIONS-2026-09-06.md) reversed the posture; iam.ts now admits
 * the CLI token to exactly CLI_TOKEN_OWNER_ACTIONS. The mutation that proves
 * this suite is a check: restore that one line — every row below goes red.
 */
describe("every owner-only action outside the CLI set refuses the workspace CLI token", () => {
  const cliOwner = new Set(results.cliOwnerActions);

  it("HARNESS — the CLI owner set is the two doors morning needs, and nothing more", () => {
    assert.deepEqual([...cliOwner].sort(), ["advance", "start_machine_mission"]);
  });

  it("403 owner_only (or the handler's own browser_owner_required), with no exceptions", () => {
    /* Three handlers refuse a machine principal by name BEFORE the owner gate
     * (revoke_cli_token, cancel_mission, delete_workspace) — each a 403 that
     * says why. Every other owner-only door answers with the gate's own word. */
    const allowed = new Set(["owner_only", "browser_owner_required", "machine_cannot_stop_mission"]);
    const wrong = Object.entries(results.cliToken)
      .filter(([action]) => !cliOwner.has(action))
      .filter(([, r]) => r.status !== 403 || !allowed.has(r.reason))
      .map(([action, r]) => `${action} -> ${r.status} ${r.reason ?? r.error ?? ""}`);
    assert.deepEqual(
      wrong,
      [],
      "these owner-only actions did not refuse the workspace CLI token — a worker's credential "
      + "reached a founder-only door (invite / hire / pair / skills / social …)",
    );
  });

  it("the named refusals name the mode, so a worker knows it was its credential", () => {
    for (const [action, r] of Object.entries(results.cliToken)) {
      if (cliOwner.has(action) || r.reason !== "owner_only") continue;
      assert.match(r.error, /cli_token/, `${action}: ${r.error}`);
    }
  });

  it("and the refusal is the gate's, not a failed login", () => {
    const unauthenticated = Object.entries(results.cliToken)
      .filter(([, r]) => r.status === 401)
      .map(([action]) => action);
    assert.deepEqual(unauthenticated, [], "the CLI token never authenticated — the gate was not exercised");
  });

  it("CONTROL — the two doors in the CLI set are still open to it", () => {
    for (const action of cliOwner) {
      const r = results.cliToken[action];
      assert.ok(r, `HARNESS: ${action} was not probed`);
      assert.notEqual(r.status, 403, `${action} refused the CLI token: ${r.reason ?? r.error}`);
      assert.notEqual(r.status, 401, `${action}: the CLI token never authenticated`);
    }
  });

  it("CONTROL — every door the worker reads or mirrors through is still open to it", () => {
    // os · connection_health · list_approvals · create_approval · advance —
    // the morning inventory (iam.ts CLI_TOKEN_SCOPES header). A refusal here
    // would stop a linked Mac and read as a perfect gate above.
    const wrong = Object.entries(results.cliAllowed)
      .filter(([, r]) => r.status === 401 || r.status === 403)
      .map(([action, r]) => `${action} -> ${r.status} ${r.reason ?? r.error ?? ""}`);
    assert.deepEqual(wrong, [], "the fix stranded a door morning actually uses with the linked token");
    assert.equal(results.cliAllowed.os.status, 200);
    assert.equal(results.cliAllowed.connection_health.status, 200);
    assert.equal(results.cliAllowed.list_approvals.status, 200);
    assert.equal(results.cliAllowed.create_approval.status, 200);
  });
});

describe("every owner-only action refuses a scopeless service token", () => {
  it("403, by one of the named service refusals", () => {
    /* `machine_cannot_stop_mission` joined 2026-09-17: cancel_mission now
     * refuses every machine principal by name before the owner gate runs (the
     * order revoke_cli_token already used), so a service token meets that
     * refusal, still a 403, still the handler's own. */
    const allowed = new Set([
      "service_action_denied", "scope_not_granted", "browser_owner_required", "machine_cannot_stop_mission",
    ]);
    const wrong = Object.entries(results.serviceToken)
      .filter(([, r]) => r.status !== 403 || !allowed.has(r.reason))
      .map(([action, r]) => `${action} -> ${r.status} ${r.reason ?? r.error ?? ""}`);
    assert.deepEqual(
      wrong,
      [],
      "these owner-only actions did not refuse a machine token carrying no scope",
    );
  });

  it("and the refusal is the gate's, not a failed login", () => {
    // The first draft of the probe used the `stwin_` CLI prefix for its service
    // token, so every call came back 401 "unknown CLI token" — a column of
    // refusals that LOOKED like the gate working while the principal was never
    // reached. A 401 here means the probe stopped testing what it claims to.
    const unauthenticated = Object.entries(results.serviceToken)
      .filter(([, r]) => r.status === 401)
      .map(([action]) => action);
    assert.deepEqual(unauthenticated, [], "the service token never authenticated — the gate was not exercised");
  });
});

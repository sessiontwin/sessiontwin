/**
 * A DEAD SUPER AGENT MUST NOT LOOK LIKE A PATIENT ONE.
 *
 * The founder's bargain is that the user can close the laptop. The audit of
 * 2026-08-11 found the product could not tell their whether the thing the user is
 * trusting is running: `ObjectiveDetailView` renders `last_tick_at` per
 * objective, and "Never — the Super Agent has not looked at this yet" is what
 * it says for an objective stated ten seconds ago AND for a company whose
 * scheduler died three weeks back. Same words, opposite meanings, no
 * company-level answer anywhere.
 *
 * It matters more here than it would in most products because the scheduler is
 * `.github/workflows/tick.yml` — a GitHub Actions cron outside the product,
 * whose own header says it is best-effort, can be delayed, and is disabled
 * silently on a repository with no commits for 60 days.
 *
 * Two halves, both asserted: the derivation (`managementLiveness`, shared) and
 * the sentence (`managementLine`, the founder's screen).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { managementLiveness, MANAGEMENT_STALE_AFTER_MS } from "../base44/shared/os-brief.js";
import { managementLine } from "../src/lib/super-agent-presentation.js";

const NOW = Date.parse("2026-08-11T12:00:00.000Z");
const ago = (ms) => new Date(NOW - ms).toISOString();
const objective = (over = {}) => ({
  id: "obj-1",
  workspace_id: "ws-1",
  status: "executing",
  last_tick_at: null,
  ...over,
});

describe("managementLiveness — what the rows actually say", () => {
  it("a company with no objectives is idle, not broken", () => {
    // The mirror image of fabricating success: reporting silence as a fault in
    // a company that has asked for nothing.
    for (const rows of [[], null, undefined, [objective({ status: "achieved" })]]) {
      const m = managementLiveness(rows, NOW);
      assert.equal(m.state, "no_objectives", JSON.stringify(rows));
      assert.equal(m.live_objectives, 0);
      assert.equal(m.last_tick_at, null);
      assert.equal(m.age_ms, null);
    }
  });

  it("live objectives and no tick ever is `never` — and says how many are waiting", () => {
    const m = managementLiveness([objective(), objective({ id: "obj-2", status: "planning" })], NOW);
    assert.equal(m.state, "never");
    assert.equal(m.live_objectives, 2);
    assert.equal(m.last_tick_at, null);
  });

  it("a tick inside the budget is `live`, and the newest one wins", () => {
    const m = managementLiveness([
      objective({ id: "old", last_tick_at: ago(20 * 60_000) }),
      objective({ id: "new", last_tick_at: ago(60_000) }),
    ], NOW);
    assert.equal(m.state, "live");
    assert.equal(m.last_tick_at, ago(60_000));
    assert.equal(m.age_ms, 60_000);
  });

  it("past the budget it is `stale` — six missed five-minute ticks", () => {
    assert.equal(MANAGEMENT_STALE_AFTER_MS, 30 * 60 * 1000);
    const m = managementLiveness([objective({ last_tick_at: ago(MANAGEMENT_STALE_AFTER_MS + 1000) })], NOW);
    assert.equal(m.state, "stale");
  });

  it("the boundary is not stale — one second under is still live", () => {
    const m = managementLiveness([objective({ last_tick_at: ago(MANAGEMENT_STALE_AFTER_MS) })], NOW);
    assert.equal(m.state, "live", "the budget itself must not read as expired");
  });

  it("terminal objectives do not keep a dead layer looking busy", () => {
    // A company whose only objectives are finished has nothing being managed.
    // Counting them would make `never` unreachable forever after the first
    // objective closed.
    const m = managementLiveness([
      objective({ id: "a", status: "achieved", last_tick_at: ago(60_000) }),
      objective({ id: "b", status: "failed", last_tick_at: ago(60_000) }),
      objective({ id: "c", status: "cancelled" }),
    ], NOW);
    assert.equal(m.state, "no_objectives");
  });

  it("a tick stamped in the future is not freshness, and not staleness either", () => {
    // Clock disagreement between the cron host and this reader. `leaseIsActive`
    // learned the same lesson from the other direction: never let a skewed
    // stamp decide something irreversible.
    const m = managementLiveness([objective({ last_tick_at: new Date(NOW + 600_000).toISOString() })], NOW);
    assert.equal(m.age_ms, 0);
    assert.equal(m.state, "live");
  });

  it("an unparseable stamp is treated as no stamp", () => {
    const m = managementLiveness([objective({ last_tick_at: "sometime last week" })], NOW);
    assert.equal(m.state, "never");
    assert.equal(m.last_tick_at, null);
  });
});

describe("managementLine — the sentence the founder reads", () => {
  it("each state gets its own words, and only one of them is an alarm", () => {
    const idle = managementLine(managementLiveness([], NOW));
    assert.equal(idle.tone, "idle");
    assert.match(idle.label, /Nothing to manage yet/);
    assert.match(idle.detail, /not evidence/);

    const never = managementLine(managementLiveness([objective()], NOW));
    assert.equal(never.tone, "warn");
    assert.match(never.label, /never run/);
    assert.match(never.detail, /1 open objective\b/);
    assert.equal(never.blocked_on_ops, true);

    const stale = managementLine(managementLiveness(
      [objective({ last_tick_at: ago(3 * 60 * 60_000) })], NOW,
    ));
    assert.equal(stale.tone, "warn");
    assert.match(stale.label, /last ran 3 hours ago/);
    assert.match(stale.detail, /heartbeat/);
    assert.equal(stale.blocked_on_ops, true);

    const live = managementLine(managementLiveness(
      [objective({ last_tick_at: ago(4 * 60_000) })], NOW,
    ));
    assert.equal(live.tone, "ok");
    assert.match(live.label, /ran 4 minutes ago/);
  });

  it("no management section at all reads UNKNOWN — never 'fine'", () => {
    // An older deployment, or a snapshot from before this shipped. A missing
    // field must never render as a green light.
    for (const bad of [null, undefined, {}, "yes", 3]) {
      const line = managementLine(bad);
      assert.equal(line.tone, "unknown", JSON.stringify(bad));
      assert.match(line.label, /UNKNOWN/);
    }
  });

  /* One objective is the common case for a solo founder, so the singular is the
   * sentence most people will read. It was wrong on first write — "1 open
   * objective HAVE been waiting" — and caught by rendering all four states in
   * the running app rather than by reading the code. */
  it("singular and plural both read as English, in every state that counts them", () => {
    const one = managementLine(managementLiveness([objective()], NOW));
    assert.match(one.detail, /1 open objective and/);
    const two = managementLine(managementLiveness([objective(), objective({ id: "o2" })], NOW));
    assert.match(two.detail, /2 open objectives and/);

    const staleOne = managementLine(managementLiveness(
      [objective({ last_tick_at: ago(3 * 60 * 60_000) })], NOW,
    ));
    assert.match(staleOne.detail, /1 open objective has been waiting/);
    const staleTwo = managementLine(managementLiveness([
      objective({ last_tick_at: ago(3 * 60 * 60_000) }),
      objective({ id: "o2", last_tick_at: ago(4 * 60 * 60_000) }),
    ], NOW));
    assert.match(staleTwo.detail, /2 open objectives have been waiting/);

    const liveOne = managementLine(managementLiveness(
      [objective({ last_tick_at: ago(60_000) })], NOW,
    ));
    assert.match(liveOne.detail, /^1 open objective under management\.$/);
    assert.equal(liveOne.blocked_on_ops, false);
  });

  it("stale is an alarm, not patience — the real clock (pg_cron) is named", () => {
    const stale = managementLine(managementLiveness(
      [objective({ last_tick_at: ago(3 * 60 * 60_000) })], NOW,
    ));
    const live = managementLine(managementLiveness(
      [objective({ last_tick_at: ago(4 * 60_000) })], NOW,
    ));
    assert.equal(stale.tone, "warn");
    assert.equal(live.tone, "ok");
    assert.match(stale.detail, /dead Super Agent, not a patient one/);
    // 2026-08-21: the live clock is pg_cron inside the production DB (every 5
    // minutes); the warn copy names it instead of the old BLOCKED-ON-OPS badge.
    assert.match(stale.detail, /pg_cron/);
    assert.doesNotMatch(stale.detail, /BLOCKED-ON-OPS/);
    assert.doesNotMatch(live.detail, /pg_cron|BLOCKED-ON-OPS/);
  });
});

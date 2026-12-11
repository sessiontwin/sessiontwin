/**
 * A CLOSED MISSION STAYS CLOSED ON THE EMPLOYEE CARD TOO (audit F209, second door).
 *
 * `MissionDetailView` got a one-read-at-a-time guard for F209: `mission_detail`
 * can take longer than a poll tick, and without the guard a slow EARLIER
 * "running" answer landed after a newer "completed" one had already stopped
 * the poll — freezing a passed mission as running with nothing left to correct
 * it. `EmployeeDetailView` polls the same action for the same mission and never
 * got the guard, so the employee card a founder opens to see whether them first
 * hire finished could say the mission was still running, forever.
 *
 * This is section C of `test/mission-detail-a-closed-mission-stays-closed.test.js`
 * pointed at the employee card's effect: the REAL effect body sliced out of the
 * view and run with a hand-cranked interval, React-style setters over plain
 * variables, and the REAL mission-liveness helpers.
 *
 * The CONTROL is the in-order case — the mount read answers before the first
 * tick — which proves the harness drives the effect to "completed" and stops
 * the poll, so a red on the race is the race and not the harness.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = join(ROOT, "src/components/os/views/EmployeeDetailView.jsx");

const EFFECT_HEAD = "useEffect(() => {\n    let cancelled = false;\n    let timer = null;";
const EFFECT_TAIL = "}, [client, workspaceId, agent?.mission_id]);";

/**
 * Slice the employee card's mission_detail poll effect out of the view and run
 * it with stubs. Computed inside each test, never in a describe() body (a throw
 * there exits 0 on Node 22).
 */
async function drivePoll(fetchImpl) {
  const src = readFileSync(VIEW, "utf8");
  const at = src.indexOf(EFFECT_HEAD);
  assert.ok(at >= 0, "effect anchor moved: update EFFECT_HEAD");
  const end = src.indexOf(EFFECT_TAIL, at);
  assert.ok(end > at, "effect tail moved: update EFFECT_TAIL");
  const fn = src.slice(at + "useEffect(".length, end + 1);
  const liveness = await import("../src/lib/mission-liveness.js");

  const state = { detail: null, fetchError: "" };
  const set = (key) => (v) => { state[key] = typeof v === "function" ? v(state[key]) : v; };
  const timers = new Map();
  let nextId = 1;
  let calls = 0;
  const deps = {
    setDetail: set("detail"),
    setFetchError: set("fetchError"),
    fetchMissionDetail: () => fetchImpl(++calls),
    missionDetailChanged: liveness.missionDetailChanged,
    shouldPollMission: liveness.shouldPollMission,
    MISSION_POLL_MS: liveness.MISSION_POLL_MS,
    setInterval: (f) => { const id = nextId++; timers.set(id, f); return id; },
    clearInterval: (id) => { timers.delete(id); },
    client: {},
    workspaceId: "ws-1",
    agent: { mission_id: "m-1", name: "Dana" },
  };
  const effect = new Function(...Object.keys(deps), `return (${fn});`)(...Object.values(deps));
  const cleanup = effect();
  const flush = () => new Promise((r) => setImmediate(r));
  return {
    state,
    timers,
    get calls() { return calls; },
    async tick() { for (const f of [...timers.values()]) f(); await flush(); },
    flush,
    cleanup,
  };
}

const running = { mission: { id: "m-1", status: "running" }, steps: [{ seq: 1 }], steps_loaded: true, verdict: null };
const completed = {
  mission: { id: "m-1", status: "completed" },
  steps: [{ seq: 1 }, { seq: 2 }],
  steps_loaded: true,
  verdict: { passed: true },
  verdict_state: "PASS",
};

describe("a slow earlier poll answer cannot overwrite a newer settled one on the employee card (F209)", () => {
  it("CONTROL: answers in order reach completed and stop the poll", async () => {
    const poll = await drivePoll((n) => Promise.resolve(n === 1 ? running : completed));
    await poll.flush();
    for (let i = 0; i < 3 && poll.timers.size; i += 1) await poll.tick();
    assert.equal(poll.state.detail?.mission?.status, "completed");
    assert.equal(poll.timers.size, 0);
    poll.cleanup();
  });

  it("a slow earlier answer does not overwrite the newer settled one and freeze the card", async () => {
    let releaseFirst;
    const first = new Promise((r) => { releaseFirst = () => r(running); });
    const poll = await drivePoll((n) => (n === 1 ? first : Promise.resolve(completed)));
    await poll.tick();          // a tick fires while the mount read is still out
    releaseFirst();             // the slow mount read lands last, saying running
    await poll.flush();
    for (let i = 0; i < 3 && poll.timers.size; i += 1) await poll.tick();
    assert.equal(poll.state.detail?.mission?.status, "completed",
      "the stale running answer overwrote completed after the poll had already stopped");
    assert.equal(poll.timers.size, 0, "a settled mission is still being polled");
    poll.cleanup();
  });

  it("a read that fails while another is out still backs off and keeps the last good read", async () => {
    const poll = await drivePoll((n) => {
      if (n === 2) return Promise.reject(new Error("Failed to fetch"));
      return Promise.resolve(n === 1 ? running : completed);
    });
    await poll.flush();         // mount read: running
    await poll.tick();          // one failed read
    assert.equal(poll.state.detail?.mission?.status, "running", "a failed read erased what was read");
    assert.equal(poll.state.fetchError, "Failed to fetch");
    assert.equal(poll.timers.size, 1, "a failed read stopped the poll");
    poll.cleanup();
  });
});

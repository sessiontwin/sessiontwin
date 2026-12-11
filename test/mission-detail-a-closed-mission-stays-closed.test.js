/**
 * A CLOSED MISSION STAYS CLOSED ON ITS OWN PAGE (audits F207, F209, F208).
 *
 * A · F207. `MissionDetailView` carried a private settled list — completed,
 *     failed, cancelled — beside `SETTLED_MISSION_STATUSES` in
 *     `lib/mission-liveness.js`, which also names refused, inconclusive and
 *     abandoned. A fleet the plane closed as `refused` with no steps and no
 *     verdict row was told "steps appear here as the work writes them" and "a
 *     running mission has not passed anything" — about a mission that can never
 *     write another step. Drawn through react-dom/server with a seeded detail.
 *
 * The CONTROL is `failed`, which the old list already carried: it proves the
 * render path reaches both sentences, so a red on the other three is the list
 * and not the harness.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEW = join(ROOT, "src/components/os/views/MissionDetailView.jsx");

const DETAIL_STATE_LINE = "const [detail, setDetail] = useState(null);";
const SEEDED_STATE_LINE =
  "const [detail, setDetail] = useState(globalThis.__SEEDED_MISSION_DETAIL__ ?? null);";

/** Compile a .jsx file to an importable data: URL (the harness in mission-detail-steps-read-as-narrative). */
async function compile(file, patch = () => null, seen = new Map()) {
  if (seen.has(file)) return seen.get(file);
  const { transformWithOxc } = await import("vite");
  const raw = readFileSync(file, "utf8");
  const source = patch(file, raw) ?? raw;
  const out = await transformWithOxc(source, file.split("/").pop(), {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(file);
  const map = {};
  for (const [, spec] of out.code.matchAll(/from\s+"([^"]+)"/g)) {
    if (spec in map) continue;
    if (spec.startsWith(".")) {
      const abs = join(dir, spec);
      // eslint-disable-next-line no-await-in-loop
      map[spec] = abs.endsWith(".jsx") ? await compile(abs, patch, seen) : pathToFileURL(abs).href;
    } else {
      map[spec] = pathToFileURL(require.resolve(spec)).href;
    }
  }
  const code = out.code.replace(/from\s+"([^"]+)"/g, (_w, spec) => `from "${map[spec]}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  seen.set(file, url);
  return url;
}

const LIVE_STEPS = /steps appear here as the work writes them/;
const LIVE_VERDICT = /a running mission has not passed anything/;
const CLOSED_STEPS = /This mission closed with no steps on record/;
const CLOSED_VERDICT = /This mission closed with no verdict on record/;

describe("A · a mission closed as refused, inconclusive or abandoned reads as closed (F207)", () => {
  let View;
  before(async () => {
    const src = readFileSync(VIEW, "utf8");
    assert.ok(src.includes(DETAIL_STATE_LINE), "seeding anchor moved: update DETAIL_STATE_LINE");
    ({ default: View } = await import(await compile(VIEW, (file, s) =>
      (file === VIEW ? s.replace(DETAIL_STATE_LINE, SEEDED_STATE_LINE) : null))));
  });

  function drawClosed(status) {
    const { createElement } = require("react");
    const { renderToStaticMarkup } = require("react-dom/server");
    globalThis.__SEEDED_MISSION_DETAIL__ = {
      mission: { id: "m-1", title: "Fleet", status },
      steps: [],
      steps_loaded: true,
      verdict: null,
      verdict_state: "UNVERIFIED",
      verdict_state_reason: "no_verdict_row",
    };
    try {
      return renderToStaticMarkup(createElement(View, {
        missionId: "m-1",
        missionSummary: { id: "m-1", title: "Fleet", status },
        client: null,
        workspaceId: "ws-1",
        onBack: () => {},
        team: [],
      }));
    } finally {
      delete globalThis.__SEEDED_MISSION_DETAIL__;
    }
  }

  it("CONTROL: status failed gets the closed wording (the render path reaches both sentences)", () => {
    const h = drawClosed("failed");
    assert.match(h, CLOSED_STEPS);
    assert.match(h, CLOSED_VERDICT);
  });

  for (const status of ["refused", "inconclusive", "abandoned"]) {
    it(`status ${status} gets the closed wording, not the live one`, () => {
      const h = drawClosed(status);
      assert.doesNotMatch(h, LIVE_STEPS, `${status}: live steps wording on a closed mission`);
      assert.doesNotMatch(h, LIVE_VERDICT, `${status}: live verdict wording on a closed mission`);
      assert.match(h, CLOSED_STEPS);
      assert.match(h, CLOSED_VERDICT);
    });
  }
});

/* ── the poll, driven: the real effect body sliced out of the view ───────── */

const EFFECT_HEAD = "useEffect(() => {\n    let cancelled = false;\n    let timer = null;";
const EFFECT_TAIL = "}, [client, workspaceId, missionId]);";

/**
 * Slice the mission_detail poll effect out of the view and run it with stubs:
 * a hand-cranked interval, React-style setters over plain variables, and the
 * REAL mission-liveness helpers. Computed inside each test, never in a
 * describe() body (a throw there exits 0 on Node 22).
 */
async function drivePoll(fetchImpl) {
  const src = readFileSync(VIEW, "utf8");
  const at = src.indexOf(EFFECT_HEAD);
  assert.ok(at >= 0, "effect anchor moved: update EFFECT_HEAD");
  const end = src.indexOf(EFFECT_TAIL, at);
  assert.ok(end > at, "effect tail moved: update EFFECT_TAIL");
  const fn = src.slice(at + "useEffect(".length, end + 1);
  const liveness = await import("../src/lib/mission-liveness.js");

  const state = { detail: null, unavailable: false, fetchError: "", refreshError: "" };
  const set = (key) => (v) => { state[key] = typeof v === "function" ? v(state[key]) : v; };
  const timers = new Map();
  let nextId = 1;
  let calls = 0;
  const deps = {
    setDetail: set("detail"),
    setDetailUnavailable: set("unavailable"),
    setFetchError: set("fetchError"),
    setRefreshError: set("refreshError"),
    fetchMissionDetail: () => fetchImpl(++calls),
    missionDetailChanged: liveness.missionDetailChanged,
    shouldPollMission: liveness.shouldPollMission,
    MISSION_POLL_MS: liveness.MISSION_POLL_MS,
    setInterval: (f) => { const id = nextId++; timers.set(id, f); return id; },
    clearInterval: (id) => { timers.delete(id); },
    client: {},
    workspaceId: "ws-1",
    missionId: "m-1",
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

describe("C · a slow earlier poll answer cannot overwrite a newer settled one (F209)", () => {
  it("a slow earlier answer does not overwrite the newer settled one and freeze the page", async () => {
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
});

describe("B · one failed poll after a good read keeps the mission and keeps asking (F208)", () => {
  it("keeps what it had, does not say the plane lacks the feature, and retries", async () => {
    const poll = await drivePoll((n) => {
      if (n === 2) return Promise.reject(new Error("Failed to fetch"));
      return Promise.resolve(n === 1 ? running : completed);
    });
    await poll.flush();         // the mount read: running
    await poll.tick();          // one blip
    const after = {
      detailKept: poll.state.detail?.mission?.status === "running",
      unavailable: poll.state.unavailable,
      timersLeft: poll.timers.size,
      saidWhy: poll.state.refreshError,
    };
    await poll.tick();          // the next tick recovers
    assert.deepEqual(after, {
      detailKept: true,
      unavailable: false,
      timersLeft: 1,
      saidWhy: "Failed to fetch",
    });
    assert.equal(poll.calls, 3, "nothing retried after the blip");
    assert.equal(poll.state.detail?.mission?.status, "completed");
    assert.equal(poll.state.refreshError, "", "a good read clears the refresh failure");
    poll.cleanup();
  });

  it("CONTROL: a first read that fails still says the detail is unavailable", async () => {
    const poll = await drivePoll(() => Promise.reject(new Error("unknown action: mission_detail")));
    await poll.flush();
    assert.equal(poll.state.detail, null);
    assert.equal(poll.state.unavailable, true);
    poll.cleanup();
  });

  it("the page says a refresh failed, beside what was read before", () => {
    const src = readFileSync(VIEW, "utf8");
    assert.match(src, /\{refreshError && \(/, "the refresh failure is never rendered");
  });
});

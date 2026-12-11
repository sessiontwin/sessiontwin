/**
 * A FIRST READ THAT FAILED IS NOT A MISSING DOOR — ON THE MISSION PAGE.
 *
 * The first verdict is the product. A stranger opens the mission them first
 * agent just finished and the page makes one `mission_detail` read. When that
 * FIRST read threw — a 401 from an expired session, a 5xx, the client's 60 s
 * `EDGE_TIMEOUT_MS` on a cold start — `MissionDetailView` cleared its poll
 * interval for good, printed "Detail is not on this control plane yet." and
 * told them the verdict could not be read from this control plane. Every one of
 * those is false: the Supabase plane serves `mission_detail`
 * (`supabase/functions/workspace/index.ts`, `action === "mission_detail"`), and
 * the page never asked again, so a mission that passed a minute later was never
 * shown. It is the rail's F18 defect (`a-failed-query-is-not-a-missing-door`)
 * on the page that carries the verdict.
 *
 * THE RULE THIS FILE HOLDS. Only a plane that answers `unknown action:
 * mission_detail` lacks the door; it alone earns "not on this control plane
 * yet" and stops the poll. Any other first-read failure is said in the plane's
 * own words ("Mission detail could not be read — …"), keeps asking with
 * EmployeeDetailView's back-off, and offers a Retry that calls the same load().
 *
 * HOW THIS FILE MEASURES. There is no jsdom here, so the effect cannot be
 * mounted. The REAL effect body is sliced out of the view (the harness in
 * `mission-detail-a-closed-mission-stays-closed.test.js`) and driven through
 * the REAL `fetchMissionDetail` (`os-api.js` → `web/api.js`) against a fake
 * `client.functions.invoke`, under node:test's fake `setInterval`. The state it
 * ends in is then seeded into the view and drawn through react-dom/server, so
 * the assertion is on the markup the user would read, not on a variable.
 */
import { describe, it, before, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEW = join(ROOT, "src/components/os/views/MissionDetailView.jsx");

const EFFECT_HEAD = "useEffect(() => {\n    let cancelled = false;\n    let timer = null;";
const EFFECT_TAIL = "}, [client, workspaceId, missionId]);";

const SEEDS = [
  ["const [detail, setDetail] = useState(null);",
    "const [detail, setDetail] = useState(globalThis.__SEED__.detail);"],
  ["const [detailUnavailable, setDetailUnavailable] = useState(false);",
    "const [detailUnavailable, setDetailUnavailable] = useState(globalThis.__SEED__.unavailable);"],
  ["const [fetchError, setFetchError] = useState(\"\");",
    "const [fetchError, setFetchError] = useState(globalThis.__SEED__.fetchError);"],
];

const NO_DOOR = /not on this control plane/;

/** What supabase-os-client.js throws for a non-2xx. */
function planeError(status, body) {
  const err = new Error(body?.error || `Supabase workspace failed (${status})`);
  err.response = { data: body, status };
  return err;
}

const COMPLETED_PASS = {
  mission: { id: "m-1", title: "Fix the signup email", status: "completed" },
  steps: [{ seq: 1, kind: "edit", title: "Edited the template" }, { seq: 2, kind: "test", title: "Ran the tests" }],
  steps_loaded: true,
  verdict: { passed: true },
  verdict_state: "PASS",
};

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

/**
 * Run the view's own poll effect against `invokeImpl` (called with the 1-based
 * call number), with the real os-api / web/api path and the global — here
 * mocked — setInterval. Computed inside each test, never in a describe() body.
 */
async function drivePoll(invokeImpl) {
  const src = readFileSync(VIEW, "utf8");
  const at = src.indexOf(EFFECT_HEAD);
  assert.ok(at >= 0, "HARNESS: effect anchor moved: update EFFECT_HEAD");
  const end = src.indexOf(EFFECT_TAIL, at);
  assert.ok(end > at, "HARNESS: effect tail moved: update EFFECT_TAIL");
  const fn = src.slice(at + "useEffect(".length, end + 1);
  const liveness = await import("../src/lib/mission-liveness.js");
  const { fetchMissionDetail } = await import("../src/lib/os-api.js");

  const state = { detail: null, unavailable: false, fetchError: "", refreshError: "" };
  const set = (key) => (v) => { state[key] = typeof v === "function" ? v(state[key]) : v; };
  let calls = 0;
  const loadRef = { current: null };
  const deps = {
    setDetail: set("detail"),
    setDetailUnavailable: set("unavailable"),
    setFetchError: set("fetchError"),
    setRefreshError: set("refreshError"),
    fetchMissionDetail,
    missionDetailChanged: liveness.missionDetailChanged,
    shouldPollMission: liveness.shouldPollMission,
    MISSION_POLL_MS: liveness.MISSION_POLL_MS,
    setInterval: (...a) => globalThis.setInterval(...a),
    clearInterval: (...a) => globalThis.clearInterval(...a),
    loadRef,
    client: {
      platform: "supabase",
      functions: { invoke: async (name, body) => invokeImpl(++calls, name, body) },
    },
    workspaceId: "ws-1",
    missionId: "m-1",
  };
  const effect = new Function(...Object.keys(deps), `return (${fn});`)(...Object.values(deps));
  const cleanup = effect();
  const flush = () => new Promise((r) => setImmediate(r));
  await flush();
  return {
    state,
    loadRef,
    get calls() { return calls; },
    POLL: liveness.MISSION_POLL_MS,
    /** Advance the fake clock by `ms` one poll at a time, letting each read land. */
    async advance(ms) {
      for (let t = 0; t < ms; t += liveness.MISSION_POLL_MS) {
        mock.timers.tick(liveness.MISSION_POLL_MS);
        // eslint-disable-next-line no-await-in-loop
        await flush();
      }
    },
    flush,
    cleanup,
  };
}

let View;
function draw(state) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  globalThis.__SEED__ = {
    detail: state.detail ?? null,
    unavailable: Boolean(state.unavailable),
    fetchError: state.fetchError || "",
  };
  try {
    return renderToStaticMarkup(createElement(View, {
      missionId: "m-1",
      missionSummary: { id: "m-1", title: "Fix the signup email", status: "running" },
      client: null,
      workspaceId: "ws-1",
      onBack: () => {},
      team: [],
    }));
  } finally {
    delete globalThis.__SEED__;
  }
}

describe("a first mission_detail read that fails is a failure, not a missing door", () => {
  before(async () => {
    const src = readFileSync(VIEW, "utf8");
    for (const [line] of SEEDS) assert.ok(src.includes(line), `HARNESS: seeding anchor moved: ${line}`);
    View = (await import(await compile(VIEW, (file, s) => {
      if (file !== VIEW) return null;
      let out = s;
      for (const [line, seeded] of SEEDS) out = out.replace(line, seeded);
      return out;
    }))).default;
  });
  afterEach(() => { mock.timers.reset(); });

  it("an expired session on the first read keeps asking, and the PASS that lands next is drawn", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const poll = await drivePoll((n) => {
      if (n === 1) throw planeError(401, { error: "JWT expired" });
      return { data: COMPLETED_PASS };
    });
    await poll.advance(poll.POLL * 3);
    assert.ok(poll.calls >= 2, `the page asked ${poll.calls} time(s): it stopped after the first failure`);
    assert.equal(poll.state.unavailable, false, "a 401 was recorded as the plane lacking mission_detail");
    const html = draw(poll.state);
    assert.doesNotMatch(html, NO_DOOR, "a mission the plane graded PASS still reads as a missing door");
    assert.match(html, /<span class="pill[^"]*">PASS<\/span>/, "the PASS verdict never reached the page");
    poll.cleanup();
  });

  it("a cold-start timeout is said in the plane's words with a Retry, never as a missing door", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const poll = await drivePoll(() => { throw new Error("workspace did not answer within 60s"); });
    assert.equal(poll.state.unavailable, false, "a timeout was recorded as the plane lacking mission_detail");
    const html = draw(poll.state);
    assert.doesNotMatch(html, NO_DOOR, `a timeout was drawn as a missing door`);
    assert.match(html, /Mission detail could not be read — workspace did not answer within 60s/);
    assert.match(html, /<button[^>]*>Retry<\/button>/, "no way to ask again from the page");
    await poll.advance(poll.POLL * 3);
    assert.ok(poll.calls >= 2, "the poll gave up after one timeout");
    poll.cleanup();
  });

  it("Retry calls the poll's own load(): one press, one more read", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const poll = await drivePoll((n) => {
      if (n === 1) throw planeError(503, { error: "The company could not be read just now" });
      return { data: COMPLETED_PASS };
    });
    assert.equal(poll.calls, 1);
    assert.equal(typeof poll.loadRef.current, "function", "the effect does not hand its load() to the Retry control");
    await poll.loadRef.current();
    assert.equal(poll.calls, 2, "pressing Retry did not ask the plane again");
    assert.equal(poll.state.detail?.verdict_state, "PASS");
    const src = readFileSync(VIEW, "utf8");
    assert.match(src, /onClick=\{\(\) => loadRef\.current\?\.\(\)\}/, "the Retry button does not call load()");
    poll.cleanup();
  });

  it("CONTROL: only `unknown action: mission_detail` says the door is missing, and stops asking", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const poll = await drivePoll(() => { throw planeError(400, { error: "unknown action: mission_detail" }); });
    assert.equal(poll.state.unavailable, true);
    await poll.advance(poll.POLL * 3);
    assert.equal(poll.calls, 1, "a plane without the door is polled anyway");
    const html = draw(poll.state);
    assert.match(html, /Detail is not on this control plane yet\./);
    assert.doesNotMatch(html, /Mission detail could not be read/);
    poll.cleanup();
  });

  it("an unknown action naming some OTHER door is not this door missing", async () => {
    mock.timers.enable({ apis: ["setInterval"] });
    const poll = await drivePoll(() => { throw planeError(400, { error: "unknown action: founder_query" }); });
    assert.equal(poll.state.unavailable, false);
    assert.doesNotMatch(draw(poll.state), NO_DOOR);
    poll.cleanup();
  });
});

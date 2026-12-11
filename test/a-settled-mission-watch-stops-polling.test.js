/**
 * A SETTLED MISSION IS NOT POLLED AGAIN.
 *
 * People · Chat starts a watch when the user sends work: every MISSION_POLL_MS (5 s)
 * it reads `mission_detail` and turns the newest step into a chat line. It never
 * stopped. When the final line landed — the verdict, a stop, an undecided close
 * — `setWatch` moved `lastText`, the effect re-ran, and a fresh interval kept
 * asking the plane about a mission that could no longer move. A cancelled
 * mission was worse: `formatMissionReport` has no line for it, so the watch
 * never even recorded a final word. Every open Chat tab became a 5 s request
 * loop against the workspace function for as long as it stayed open —
 * `mission-liveness.js` names that "a battery leak and a lie about what the app
 * is doing".
 *
 * The rule tested here: once the watched mission's report is final or its
 * status is settled, the interval is cleared, and the watch does not restart
 * for the same mission id. One exception, pinned below as a CONTROL: a
 * `completed` row with no verdict read yet is still watched, because the plane
 * closes a mission BEFORE verify grades it (`supabase/functions/report/
 * index.ts:17`) and the verdict is the line the user is waiting for.
 *
 * HOW THIS FILE MEASURES. EmployeeChatView.jsx is compiled with vite's
 * transformWithOxc and rendered through react-dom/server; the compile routes
 * the file's `useState` / `useRef` / `useEffect` to a store this test holds,
 * so the component's OWN watch effect runs against a fake plane and a fake
 * clock. "Polls" are `mission_detail` calls the component made. The effect is
 * re-run after every read, as React would when `setWatch` changes its deps.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEW = join(ROOT, "src/components/os/views/EmployeeChatView.jsx");

const REACT_IMPORT = 'import { useCallback, useEffect, useMemo, useRef, useState } from "react";';
const WATCH_STATE = "const [watch, setWatch] = useState(null);";

function patch(raw) {
  assert.ok(raw.includes(REACT_IMPORT), "HARNESS: the react import moved");
  assert.ok(raw.includes(WATCH_STATE), "HARNESS: the watch state line moved");
  return raw
    .replace(REACT_IMPORT, 'import { useCallback, useMemo } from "react";')
    .replace(WATCH_STATE, "const [watch, setWatch] = globalThis.__WATCH__.useWatch();")
    .replace(/\buseState\(/g, "globalThis.__WATCH__.useState(")
    .replace(/\buseRef\(/g, "globalThis.__WATCH__.useRef(")
    .replace(/\buseEffect\(/g, "globalThis.__WATCH__.useEffect(");
}

let compiled = null;
async function compileView() {
  if (compiled) return compiled;
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(patch(readFileSync(VIEW, "utf8")), "EmployeeChatView.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(VIEW);
  const code = out.code.replace(/from\s+"([^"]+)"/g, (whole, spec) => {
    if (spec.startsWith(".")) return `from "${pathToFileURL(join(dir, spec)).href}"`;
    return `from "${pathToFileURL(require.resolve(spec)).href}"`;
  });
  compiled = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  return compiled;
}

const GOAL = "Fix the login redirect";

/** mission_detail answers, keyed by mission id; a test may change them mid-run. */
function plane(details) {
  const reads = [];
  const client = {
    functions: {
      invoke: async (_name, body) => {
        if (body?.action === "mission_detail") {
          reads.push(body.mission_id);
          return { data: details[body.mission_id] };
        }
        if (body?.action === "employee_chat_effect") {
          return { data: { message: { id: `row-${reads.length}`, status: "recorded" } } };
        }
        return { data: {} };
      },
    },
  };
  return { client, reads };
}

async function mount(client, missionId = "m-1") {
  const slots = [];
  let slot = 0;
  let effects = [];
  let watchSlot = null;
  const intervals = new Map();
  let nextId = 1;
  const store = {
    useState(init) {
      const i = slot++;
      if (!(i in slots)) slots[i] = typeof init === "function" ? init() : init;
      return [slots[i], (v) => { slots[i] = typeof v === "function" ? v(slots[i]) : v; }];
    },
    useRef(init) {
      const i = slot++;
      if (!(i in slots)) slots[i] = { current: init };
      return slots[i];
    },
    useEffect(fn) { effects.push(fn); },
    useWatch() {
      const pair = store.useState(() => ({
        agentId: "ag-dana", missionId, lastText: `Queued for Claude on this Mac: “${GOAL}”.`, done: false,
      }));
      watchSlot = slot - 1;
      return pair;
    },
  };
  globalThis.__WATCH__ = store;
  const mod = await compileView();
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const team = [{
    name: "Dana", agent_id: "ag-dana", id: "ag-dana", hired: true,
    executor_uri: "cli://claude-code", repo: "acme/web",
  }];
  const render = () => {
    slot = 0;
    effects = [];
    return renderToStaticMarkup(createElement(mod.default, {
      team, client, workspaceId: "ws-1", snapshot: null, selectedAgentId: "ag-dana",
    }));
  };
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  globalThis.setInterval = (f) => { const id = nextId++; intervals.set(id, f); return id; };
  globalThis.clearInterval = (id) => { intervals.delete(id); };
  const settle = async () => { for (let k = 0; k < 8; k += 1) await new Promise((r) => setImmediate(r)); };
  let cleanup = null;
  /** Render, then run the watch effect the way React would on a deps change. */
  const runWatch = () => {
    render();
    const fn = effects.find((f) => String(f).includes("formatMissionReport"));
    assert.equal(typeof fn, "function", "HARNESS: the watch effect was not captured");
    if (typeof cleanup === "function") cleanup();
    cleanup = fn();
  };
  return {
    runWatch,
    settle,
    intervals,
    /** Five seconds pass: every live interval fires once. */
    async tick() {
      for (const f of [...intervals.values()]) f();
      await this.settle();
    },
    /** One watch round: re-run the effect (deps moved), let its read land. */
    async round() {
      runWatch();
      await settle();
    },
    watchMission(id) {
      slots[watchSlot] = { agentId: "ag-dana", missionId: id, lastText: "", done: false };
    },
    restore() {
      if (typeof cleanup === "function") cleanup();
      globalThis.setInterval = realSet;
      globalThis.clearInterval = realClear;
    },
  };
}

const passed = () => ({
  mission: { id: "m-1", status: "completed", goal: GOAL },
  steps: [{ seq: 4, kind: "edit", title: "Ran the tests" }],
  steps_loaded: true,
  verdict: { passed: true, verdict: "PASS" },
});

/**
 * Let the watch see the mission, then give it every chance a React tab gives
 * it to ask again: the re-run after setWatch, then a minute of interval ticks,
 * then two more re-runs. Returns the reads before and after.
 */
async function afterSettling(chat, reads) {
  await chat.round();
  await chat.round();          // setWatch moved lastText/done → React re-runs the effect
  const settledAt = reads.length;
  for (let k = 0; k < 12; k += 1) await chat.tick();   // one minute at 5 s
  await chat.round();
  await chat.round();
  await chat.tick();
  return { settledAt, after: reads.length };
}

describe("HARNESS: the fake plane and clock drive the component's own watch", () => {
  it("a running mission is read on mount and again on every tick", async () => {
    const running = {
      mission: { id: "m-1", status: "running", goal: GOAL, lease_holder: "mac-1" },
      steps: [{ seq: 3, kind: "edit", title: "Wrote src/pages/Login.jsx" }],
      steps_loaded: true,
      verdict: null,
    };
    const { client, reads } = plane({ "m-1": running });
    const chat = await mount(client);
    try {
      await chat.round();
      assert.equal(reads.length, 1, "HARNESS: the mount read happened");
      await chat.tick();
      await chat.tick();
      assert.equal(reads.length, 3, "HARNESS: ticks reach the plane");
    } finally { chat.restore(); }
  });
});

describe("a settled mission stops the watch", () => {
  const SETTLED = [
    ["a PASS verdict (the report is final)", passed],
    ["a failed close (the report is final)", () => ({
      mission: { id: "m-1", status: "failed", goal: GOAL, last_error: "tests failed" },
      steps: [], steps_loaded: true, verdict: null,
    })],
    ["an inconclusive close (the report is final)", () => ({
      mission: { id: "m-1", status: "inconclusive", goal: GOAL },
      steps: [], steps_loaded: true, verdict: null,
    })],
    ["a cancelled mission (settled status; the report has no line for it)", () => ({
      mission: { id: "m-1", status: "cancelled", goal: GOAL },
      steps: [], steps_loaded: true, verdict: null,
    })],
    ["an abandoned mission (settled status; the report has no line for it)", () => ({
      mission: { id: "m-1", status: "abandoned", goal: GOAL },
      steps: [], steps_loaded: true, verdict: null,
    })],
  ];

  for (const [what, detail] of SETTLED) {
    it(`${what}: the poll count stops growing`, async () => {
      const { client, reads } = plane({ "m-1": detail() });
      const chat = await mount(client);
      try {
        const { settledAt, after } = await afterSettling(chat, reads);
        assert.ok(settledAt >= 1, "HARNESS: the watch read the mission at least once");
        assert.equal(after, settledAt, `a settled mission was polled ${after - settledAt} more times`);
        assert.equal(chat.intervals.size, 0, "an interval is still live for a settled mission");
      } finally { chat.restore(); }
    });
  }

  /* A cancelled mission has no report line, so nothing calls setWatch and
   * React never re-runs the effect: the interval itself has to stop. */
  it("with no effect re-run at all, the interval itself is cleared", async () => {
    const { client, reads } = plane({
      "m-1": { mission: { id: "m-1", status: "cancelled", goal: GOAL }, steps: [], steps_loaded: true, verdict: null },
    });
    const chat = await mount(client);
    try {
      await chat.round();
      const seen = reads.length;
      assert.equal(seen, 1, "HARNESS: the mount read happened");
      for (let k = 0; k < 12; k += 1) await chat.tick();
      assert.equal(reads.length, seen, `the interval polled a cancelled mission ${reads.length - seen} more times`);
      assert.equal(chat.intervals.size, 0);
    } finally { chat.restore(); }
  });

  it("a mission that settles mid-watch stops on the read that saw it settle", async () => {
    const details = {
      "m-1": {
        mission: { id: "m-1", status: "running", goal: GOAL, lease_holder: "mac-1" },
        steps: [{ seq: 3, kind: "edit", title: "Wrote src/pages/Login.jsx" }],
        steps_loaded: true,
        verdict: null,
      },
    };
    const { client, reads } = plane(details);
    const chat = await mount(client);
    try {
      await chat.round();
      await chat.tick();
      const whileRunning = reads.length;
      assert.ok(whileRunning >= 2, "HARNESS: a running mission is polled");
      details["m-1"] = passed();
      await chat.tick();                   // this read sees the verdict
      const seen = reads.length;
      const { after } = await afterSettling(chat, reads);
      assert.equal(after - seen, 0, `polled ${after - seen} more times after the verdict landed`);
    } finally { chat.restore(); }
  });

  it("a NEW mission id after a settled one is watched again", async () => {
    const { client, reads } = plane({
      "m-1": passed(),
      "m-2": {
        mission: { id: "m-2", status: "running", goal: "Second job", lease_holder: "mac-1" },
        steps: [{ seq: 1, kind: "edit", title: "Opened the repo" }],
        steps_loaded: true,
        verdict: null,
      },
    });
    const chat = await mount(client);
    try {
      await afterSettling(chat, reads);
      const before = reads.filter((id) => id === "m-2").length;
      assert.equal(before, 0);
      chat.watchMission("m-2");
      await chat.round();
      await chat.tick();
      assert.equal(reads.filter((id) => id === "m-2").length, 2, "the next mission must still be watched");
    } finally { chat.restore(); }
  });
});

describe("CONTROLS: what is not settled keeps being watched", () => {
  it("a completed row with no verdict read yet is still polled — verify grades after the close", async () => {
    const { client, reads } = plane({
      "m-1": { mission: { id: "m-1", status: "completed", goal: GOAL }, steps: [], steps_loaded: true, verdict: null },
    });
    const chat = await mount(client);
    try {
      await chat.round();
      const first = reads.length;
      await chat.tick();
      await chat.tick();
      assert.equal(reads.length, first + 2, "the verdict is still to come; the watch must keep asking");
    } finally { chat.restore(); }
  });

  it("a failed read is not a settled mission: the watch asks again", async () => {
    const { client, reads } = plane({ "m-1": undefined });
    const chat = await mount(client);
    try {
      await chat.round();
      await chat.tick();
      await chat.tick();
      assert.equal(reads.length, 3);
    } finally { chat.restore(); }
  });
});

describe("the decision, as a pure function", () => {
  it("chatWatchSettled agrees with the component on every case above", async () => {
    const { chatWatchSettled } = await import("../src/lib/employee-chat-context.js");
    const { formatMissionReport } = await import("../src/lib/employee-work-order.js");
    const decide = (d) => chatWatchSettled(d, formatMissionReport(d));
    assert.equal(decide(passed()), true);
    for (const status of ["failed", "refused", "inconclusive", "cancelled", "abandoned"]) {
      assert.equal(decide({ mission: { status, goal: GOAL }, steps: [], verdict: null }), true, status);
    }
    for (const status of ["running", "claimed", "verifying", "", "some-new-word"]) {
      assert.equal(decide({ mission: { status, goal: GOAL }, steps: [], verdict: null }), false, status || "(empty)");
    }
    assert.equal(decide({ mission: { status: "completed", goal: GOAL }, steps: [], verdict: null }), false);
    assert.equal(decide({ mission: { status: "completed", goal: GOAL }, verdicts_loaded: false, verdict: null }), false);
    assert.equal(chatWatchSettled(null, null), false);
    assert.equal(chatWatchSettled({ error: "boom" }, null), false);
  });
});

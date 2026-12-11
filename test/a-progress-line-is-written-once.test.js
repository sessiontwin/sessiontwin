/**
 * ONE NEW STEP IS ONE BUBBLE AND ONE ROW, HOWEVER THE POLLS OVERLAP.
 *
 * Audit F21 (2026-09-29). The employee-chat mission watch fires `tick` every
 * MISSION_POLL_MS (5 s) whether or not the previous `mission_detail` read has
 * returned, and a read may take up to the client's 60 s timeout. The dedupe
 * compared against `watch.lastText` in the effect's closure, which only moved
 * after `await persistEffect(...)`, a `setWatch` and a re-render — so two reads
 * that landed with the same new step both passed it. Both appended the bubble
 * and both called `employee_chat_effect`, writing two identical
 * `employee_chat_messages` rows that are still in the thread when the user reopens
 * it. A re-run of the effect while a write was in flight (its dependencies
 * change whenever the parent hands down a new callback) did the same.
 *
 * HOW THIS FILE MEASURES. EmployeeChatView.jsx is compiled with vite's
 * transformWithOxc and rendered through react-dom/server; the compile routes
 * the file's `useState` / `useRef` / `useEffect` to a store this test holds,
 * so the component's OWN watch effect runs against a fake plane and a fake
 * clock. Bubbles are counted in the re-rendered thread; rows are counted as
 * `employee_chat_effect` calls the component made.
 */
import { describe, it } from "node:test";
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
    .replace(WATCH_STATE, "const [watch, setWatch] = useState(globalThis.__CHAT__.initialWatch);")
    .replace(/\buseState\(/g, "globalThis.__CHAT__.useState(")
    .replace(/\buseRef\(/g, "globalThis.__CHAT__.useRef(")
    .replace(/\buseEffect\(/g, "globalThis.__CHAT__.useEffect(");
}

async function compileView() {
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(patch(readFileSync(VIEW, "utf8")), "EmployeeChatView.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(VIEW);
  const code = out.code.replace(/from\s+"([^"]+)"/g, (whole, spec) => {
    if (spec.startsWith(".")) return `from "${pathToFileURL(join(dir, spec)).href}"`;
    return `from "${pathToFileURL(require.resolve(spec)).href}"`;
  });
  return import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
}

const STEP = "Wrote src/pages/Login.jsx";
const DETAIL = {
  mission: { id: "m-1", status: "running", goal: "Add a /login page", lease_holder: "mac-1" },
  steps: [{ seq: 3, kind: "edit", title: STEP }],
  steps_loaded: true,
  verdict: null,
};

/**
 * Mount the chat with a watch already on mission m-1. Every mission_detail
 * read and every employee_chat_effect write is HELD until the test releases
 * it, so overlap is decided by the test, not by timing.
 */
async function mount() {
  const slots = [];
  let slot = 0;
  let effects = [];
  const intervals = new Map();
  let nextId = 1;
  const reads = [];
  const writes = [];
  const held = { on: false, writes: [] };
  globalThis.__CHAT__ = {
    initialWatch: {
      agentId: "ag-1", missionId: "m-1", lastText: "Queued for Claude Code on this Mac.", done: false,
    },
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
  };
  const mod = await compileView();
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const client = {
    functions: {
      invoke: (_name, body) => new Promise((resolve) => {
        if (body?.action === "mission_detail") reads.push(() => resolve({ data: DETAIL }));
        else if (body?.action === "employee_chat_effect") {
          writes.push(body);
          const done = () => resolve({ data: { message: { id: `row-${writes.length}`, status: "recorded" } } });
          if (held.on) held.writes.push(done);
          else done();
        } else resolve({ data: {} });
      }),
    },
  };
  const team = [{
    name: "Sarah Chen", agent_id: "ag-1", id: "ag-1", hired: true,
    executor_uri: "cli://claude-code", repo: "acme/web",
  }];
  const render = () => {
    slot = 0;
    effects = [];
    return renderToStaticMarkup(createElement(mod.default, {
      team, client, workspaceId: "ws-1", snapshot: null, selectedAgentId: "ag-1",
    }));
  };
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  globalThis.setInterval = (f) => { const id = nextId++; intervals.set(id, f); return id; };
  globalThis.clearInterval = (id) => { intervals.delete(id); };
  const settle = async () => { for (let k = 0; k < 5; k += 1) await new Promise((r) => setImmediate(r)); };
  /** Render, then run the watch effect the way React would on a deps change. */
  let cleanup = null;
  const runWatch = () => {
    render();
    const fn = effects.find((f) => String(f).includes("formatMissionReport"));
    assert.equal(typeof fn, "function", "HARNESS: the watch effect was not captured");
    if (typeof cleanup === "function") cleanup();
    cleanup = fn();
  };
  return {
    runWatch,
    reads,
    writes,
    held,
    settle,
    tick() { for (const f of [...intervals.values()]) f(); },
    bubbles() { return render().split(STEP).length - 1; },
    restore() {
      if (typeof cleanup === "function") cleanup();
      globalThis.setInterval = realSet;
      globalThis.clearInterval = realClear;
    },
  };
}

describe("the chat watch writes a new step once", () => {
  it("two overlapping polls that land with the same step append one bubble and persist one row", async () => {
    const chat = await mount();
    try {
      chat.runWatch();           // the effect's immediate tick: read #1 in flight
      chat.tick();               // 5 s later the interval fires while #1 is still out
      chat.reads.splice(0).forEach((release) => release());
      await chat.settle();
      const bubbles = chat.bubbles();
      assert.deepEqual(
        { bubbles, rows: chat.writes.length },
        { bubbles: 1, rows: 1 },
        `one new step, ${bubbles} bubbles / ${chat.writes.length} persisted rows`,
      );
    } finally { chat.restore(); }
  });

  it("an effect re-run while the first write is out does not write the step again", async () => {
    const chat = await mount();
    try {
      chat.held.on = true;       // the first write is slow to come back
      chat.runWatch();
      chat.reads.splice(0).forEach((release) => release());
      await chat.settle();
      assert.equal(chat.writes.length, 1, "HARNESS: the first read started its write");
      /* React re-runs the effect before that write returns (a new callback from
       * the parent is enough): `watch` in the new closure still holds the old
       * lastText, because setWatch runs only after the write. The next read
       * lands with the same step. */
      chat.runWatch();
      chat.reads.splice(0).forEach((release) => release());
      await chat.settle();
      chat.held.on = false;
      chat.held.writes.splice(0).forEach((done) => done());
      await chat.settle();
      assert.equal(chat.writes.length, 1, `the same step was persisted ${chat.writes.length} times`);
      assert.equal(chat.bubbles(), 1);
    } finally { chat.restore(); }
  });

  it("HARNESS: a step with a new seq is still new work", async () => {
    const chat = await mount();
    try {
      chat.runWatch();
      chat.reads.splice(0).forEach((release) => release());
      await chat.settle();
      DETAIL.steps = [...DETAIL.steps, { seq: 4, kind: "edit", title: STEP }];
      chat.runWatch();
      chat.reads.splice(0).forEach((release) => release());
      await chat.settle();
      assert.equal(chat.writes.length, 2);
    } finally {
      DETAIL.steps = DETAIL.steps.slice(0, 1);
      chat.restore();
    }
  });
});

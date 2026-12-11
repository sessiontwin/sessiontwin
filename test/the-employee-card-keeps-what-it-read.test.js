/**
 * A FAILED RE-READ DOES NOT ERASE WHAT THE EMPLOYEE CARD ALREADY READ.
 *
 * Audit F19 (2026-09-29). The employee card polls `mission_detail` every 5 s
 * while the mission can move. When one poll threw — a 503, the client's 60 s
 * timeout — the catch set `detail` to null and cleared the interval. The steps
 * already on screen were discarded, the Verdict row disappeared, and the
 * Progress panel fell to its "no read at all" branch: "Nothing has run yet." —
 * a claim about their employee's work made over a read that failed, and never
 * corrected, because polling had stopped for good.
 *
 * HOW THIS FILE MEASURES. EmployeeDetailView.jsx is compiled with vite's
 * transformWithOxc and rendered through react-dom/server. The compile patches
 * the file's `useState` and its one `useEffect` to a store this test holds,
 * so the component's own load effect runs against a fake `functions.invoke`
 * and a fake clock, and the card is re-rendered from what that effect wrote.
 * Nothing about the card is re-implemented here.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const CARD = join(ROOT, "src/components/os/views/EmployeeDetailView.jsx");

const RIVE_STUB = "data:text/javascript;base64," + Buffer.from(
  "export class Rive {} export const Alignment = {}; export const Fit = {}; export class Layout {}",
).toString("base64");

/** The card's hooks, routed to `globalThis.__CARD__` (this file only). */
function patch(file, raw) {
  if (file !== CARD) return null;
  const effects = raw.match(/\buseEffect\(/g) || [];
  assert.equal(effects.length, 1, "HARNESS: expected exactly one effect, the load");
  assert.ok(raw.includes('import { useEffect, useState } from "react";'), "HARNESS: the react import moved");
  return raw
    .replace('import { useEffect, useState } from "react";', "")
    .replace(/\buseState\(/g, "globalThis.__CARD__.useState(")
    .replace(/\buseEffect\(\(\)/, "globalThis.__CARD__.useEffect(()");
}

async function compile(file, seen = new Map()) {
  if (seen.has(file)) return seen.get(file);
  const { transformWithOxc } = await import("vite");
  const raw = readFileSync(file, "utf8");
  const out = await transformWithOxc(patch(file, raw) ?? raw, file.split("/").pop(), {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(file);
  const map = {};
  for (const [, spec] of out.code.matchAll(/from\s+"([^"]+)"/g)) {
    if (spec in map) continue;
    if (spec.startsWith(".")) {
      const abs = join(dir, spec);
      // eslint-disable-next-line no-await-in-loop
      map[spec] = abs.endsWith(".jsx") ? await compile(abs, seen) : pathToFileURL(abs).href;
    } else if (spec === "@rive-app/canvas") {
      map[spec] = RIVE_STUB;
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
 * A card on a fake clock. `reads` is the sequence of answers mission_detail
 * gives, one per call: an object is a payload, an Error is thrown.
 */
async function mountCard(reads) {
  const slots = [];
  let slot = 0;
  let effect = null;
  const intervals = new Map();
  let nextId = 1;
  let calls = 0;
  globalThis.__CARD__ = {
    useState(init) {
      const i = slot++;
      if (!(i in slots)) slots[i] = typeof init === "function" ? init() : init;
      return [slots[i], (v) => { slots[i] = typeof v === "function" ? v(slots[i]) : v; }];
    },
    useEffect(fn) { if (!effect) effect = fn; },
  };
  const mod = await import(await compile(CARD));
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const agent = {
    agent_id: "ag-1", name: "Sarah", mission_id: "m-1", mission: "Add a /login page",
    status: "running", executor_uri: "cli://claude-code",
  };
  const client = {
    functions: {
      invoke: async () => {
        const r = reads[Math.min(calls, reads.length - 1)];
        calls += 1;
        if (r instanceof Error) throw r;
        return { data: r };
      },
    },
  };
  const render = () => {
    slot = 0;
    return renderToStaticMarkup(createElement(mod.default, { agent, client, workspaceId: "ws-1" }));
  };
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  globalThis.setInterval = (f) => { const id = nextId++; intervals.set(id, f); return id; };
  globalThis.clearInterval = (id) => { intervals.delete(id); };
  render();
  assert.equal(typeof effect, "function", "HARNESS: the load effect was not captured");
  effect();
  const settle = () => new Promise((r) => setImmediate(r));
  await settle();
  return {
    render,
    polling: () => intervals.size > 0,
    calls: () => calls,
    /** Fire the poll `n` times and let each read land. */
    async tick(n = 1) {
      for (let k = 0; k < n; k += 1) {
        for (const f of [...intervals.values()]) f();
        // eslint-disable-next-line no-await-in-loop
        await settle();
      }
    },
    restore() {
      globalThis.setInterval = realSet;
      globalThis.clearInterval = realClear;
    },
  };
}

const GOOD = {
  mission: { id: "m-1", status: "running", goal: "Add a /login page" },
  steps: [{ seq: 1, kind: "note", title: "Read the repo" }, { seq: 2, kind: "edit", title: "Wrote src/pages/Login.jsx" }],
  steps_loaded: true,
  verdict: null,
};
const FAILED = new Error("The mission could not be read just now");
const NOTHING_RAN = /Nothing has run yet/;

describe("the employee card after a read fails", () => {
  it("HARNESS: a good read renders its steps", async () => {
    const card = await mountCard([GOOD]);
    try {
      assert.match(card.render(), /Wrote src\/pages\/Login\.jsx/);
    } finally { card.restore(); }
  });

  it("a failed poll after a good read keeps the steps and never says nothing ran", async () => {
    const card = await mountCard([GOOD, FAILED]);
    try {
      await card.tick();
      const html = card.render();
      assert.doesNotMatch(html, NOTHING_RAN,
        "a transient read failure replaced a loaded ledger — the card now says 'Nothing has run yet'");
      assert.match(html, /Wrote src\/pages\/Login\.jsx/, "the steps already read were discarded");
      assert.match(html, /could not be read just now/, "the failure is not on the card");
    } finally { card.restore(); }
  });

  it("a first read that fails says the read failed, not that nothing ran", async () => {
    const card = await mountCard([FAILED]);
    try {
      const html = card.render();
      assert.doesNotMatch(html, NOTHING_RAN, "a failed first read was told as 'Nothing has run yet'");
      assert.match(html, /could not be read just now/);
    } finally { card.restore(); }
  });

  it("a failed poll does not stop the card asking again, and a later good read clears the failure", async () => {
    const card = await mountCard([GOOD, FAILED, GOOD]);
    try {
      await card.tick();
      assert.ok(card.polling(), "polling stopped for good after one failed read");
      const before = card.calls();
      await card.tick(20);
      assert.ok(card.calls() > before, "the card never read again after a failure");
      const html = card.render();
      assert.doesNotMatch(html, /could not be read just now/, "a recovered read still shows the failure");
      assert.match(html, /Wrote src\/pages\/Login\.jsx/);
    } finally { card.restore(); }
  });
});

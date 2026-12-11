/**
 * START QUEUES THE GOAL ON RECORD, NEVER AN INVENTED ONE.
 *
 * Audit F16 (2026-09-29). The employee card's Start button sent
 * `goal: agent.primary_mission_goal || agent.mission || `${agent.name} first work``.
 * On the Supabase plane the card is built by `teamFromAgents`
 * (supabase/functions/_shared/os-snapshot.ts), which never copied
 * `primary_mission_goal` off the agent row — so an employee with no mission
 * in the snapshot (hired while the Mac was offline) had the goal the user wrote at
 * hire dropped, and `start_machine_mission` reserved a run for
 * "Jordan first work". The deep-link placeholder card queued
 * "Employee first work". dev-client.js carries the field, so the local
 * preview hid it.
 *
 * Two halves, both run: the plane's own card builder must carry the goal, and
 * the view must never synthesise one — no goal on record means Start is
 * disabled and says why. The view is compiled with vite's transformWithOxc and
 * rendered through react-dom/server (the recipe
 * `a-founder-ruling-is-a-human-act-with-a-subject.test.js` uses).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { teamFromAgents } from "../supabase/functions/_shared/os-snapshot.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEW = join(ROOT, "src/components/os/views/EmployeeDetailView.jsx");

/* AgentCharacter.jsx imports the Rive canvas runtime, a browser-only CommonJS
 * bundle whose named exports Node cannot link. The portrait is not under test;
 * the four names it takes are stubbed and nothing else is. */
const RIVE_STUB = "data:text/javascript;base64," + Buffer.from(
  "export class Rive {} export const Alignment = {}; export const Fit = {}; export class Layout {}",
).toString("base64");

/**
 * Compile a .jsx file to an importable data: URL, relative `.jsx` imports
 * compiled recursively — the helper `mission-detail-steps-read-as-narrative.test.js`
 * uses, because this view imports AgentCharacter.jsx and MissionDetailView.jsx.
 */
async function compile(file, seen = new Map()) {
  if (seen.has(file)) return seen.get(file);
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(readFileSync(file, "utf8"), file.split("/").pop(), {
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

async function loadView() {
  return import(await compile(VIEW));
}

async function render(agent) {
  const mod = await loadView();
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(mod.default, {
    agent, client: null, workspaceId: "ws-1", starting: false, onStartMachine: () => {},
  }));
}

/** The <button> whose label is Start / Queue on machine, as markup. */
function startButton(html) {
  const m = html.match(/<button[^>]*>(?:Start|Queue on machine)<\/button>/);
  assert.ok(m, "HARNESS: no Start button rendered");
  return m[0];
}

const ROW = {
  id: "ag-1", display_name: "Jordan", status: "active", hire_phase: "ready",
  executor_uri: "cli://claude-code", department_id: "engineering",
  primary_mission_goal: "Own the billing page and its tests",
};

describe("the Start button queues the goal the user wrote, or nothing", () => {
  it("the plane's card carries the hire's primary_mission_goal", () => {
    const [card] = teamFromAgents([ROW], []);
    assert.equal(card.primary_mission_goal, ROW.primary_mission_goal);
    const [none] = teamFromAgents([{ ...ROW, primary_mission_goal: null }], []);
    assert.equal(none.primary_mission_goal, null);
  });

  it("Start's goal is the one on record — for a mission-less employee, their hire goal", async () => {
    const { startMachineGoal } = await loadView();
    assert.equal(typeof startMachineGoal, "function", "HARNESS: startMachineGoal is exported");
    const [card] = teamFromAgents([ROW], []);
    assert.equal(startMachineGoal(card), ROW.primary_mission_goal);
  });

  it("with no goal on record there is no goal — never '<name> first work'", async () => {
    const { startMachineGoal } = await loadView();
    const [card] = teamFromAgents([{ ...ROW, primary_mission_goal: null }], []);
    assert.equal(startMachineGoal(card), null);
    assert.equal(startMachineGoal({ name: "Employee", agent_id: "ag-x" }), null);
  });

  it("the rendered Start is disabled when there is no goal, and says so", async () => {
    const [card] = teamFromAgents([{ ...ROW, primary_mission_goal: null }], []);
    const html = await render(card);
    assert.match(startButton(html), /disabled=""/, "Start is clickable with no goal on record");
    assert.match(html, /No goal on record/);
  });

  it("the rendered card shows the goal Start will queue", async () => {
    const [card] = teamFromAgents([ROW], []);
    const html = await render(card);
    assert.doesNotMatch(startButton(html), /disabled=""/);
    assert.match(html, /Own the billing page and its tests/);
  });
});

/**
 * PEOPLE · CHAT OFFERS ONLY THE PEOPLE PEOPLE LISTS.
 *
 * Audit F17 (2026-09-29). The `os` snapshot re-reads archived agents that a
 * mission in the window still names (`briefAgentRows`), and `teamFromAgents`
 * marks them `hired: false`. People filters on `hiredEmployees()`; Chat and
 * the ⌘K picker built their roster from the whole `team`, so a retired
 * "Smoke Hire" was someone the user could pick and instruct — the thread then
 * failed to load ("agent is not active") and build work typed to them reached
 * `start_machine_mission`. The plane half (no run reserved for a retired
 * employee) is `supabase/test/a-retired-employee-takes-no-work.test.mjs`.
 *
 * RUN, not read: the team is built by the plane's own `briefAgentRows` and
 * `teamFromAgents`, and both views are compiled with vite's transformWithOxc
 * and rendered through react-dom/server.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { teamFromAgents } from "../supabase/functions/_shared/os-snapshot.ts";
import { briefAgentRows } from "../supabase/functions/_shared/os-brief-edge.ts";
import { hiredEmployees } from "../src/lib/honest-display.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

/* AgentCharacter.jsx imports the Rive canvas runtime, a browser-only CommonJS
 * bundle whose named exports Node cannot link. The portrait is not under test. */
const RIVE_STUB = "data:text/javascript;base64," + Buffer.from(
  "export class Rive {} export const Alignment = {}; export const Fit = {}; export class Layout {}",
).toString("base64");

/** Compile a .jsx file to a data: URL, relative .jsx imports compiled recursively. */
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

async function draw(rel, props) {
  const mod = await import(await compile(join(ROOT, rel)));
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(mod.default, props));
}

/** Sarah is live; Smoke Hire was retired and a mission in the window still names them. */
function snapshotTeam() {
  const live = [{ id: "ag-live", display_name: "Sarah", status: "active", hire_phase: "ready", executor_uri: "cli://claude-code" }];
  const named = [{ id: "ag-retired", display_name: "Smoke Hire", status: "archived", hire_phase: "retired", executor_uri: "cli://claude-code" }];
  const missions = [{ id: "m1", agent_id: "ag-retired", goal: "smoke", created_at: "2026-09-28T10:00:00Z" }];
  const { rows } = briefAgentRows({ live, named, cap: 80 });
  return teamFromAgents(rows, missions);
}

describe("Chat's roster is the hired team", () => {
  it("HARNESS: the snapshot carries the retired row and People hides it", () => {
    const team = snapshotTeam();
    assert.deepEqual(team.map((e) => e.name).sort(), ["Sarah", "Smoke Hire"]);
    assert.deepEqual(hiredEmployees(team).map((e) => e.name), ["Sarah"]);
  });

  it("People · Chat does not list a retired employee", async () => {
    const html = await draw("src/components/os/views/EmployeeChatView.jsx", {
      team: snapshotTeam(), client: null, workspaceId: "ws-1", snapshot: null,
    });
    assert.match(html, /Sarah/, "HARNESS: the live employee renders");
    assert.doesNotMatch(html, /Smoke Hire/, "Chat offers a retired employee to instruct");
  });

  it("a deep link to a retired employee does not open their thread", async () => {
    const html = await draw("src/components/os/views/EmployeeChatView.jsx", {
      team: snapshotTeam(), client: null, workspaceId: "ws-1", snapshot: null,
      selectedAgentId: "ag-retired",
    });
    assert.doesNotMatch(html, /Smoke Hire/);
  });

  it("the ⌘K picker does not list a retired employee", async () => {
    const html = await draw("src/components/os/EmployeeChatPersonPicker.jsx", {
      open: true, team: snapshotTeam(),
    });
    assert.match(html, /Sarah/, "HARNESS: the live employee renders");
    assert.doesNotMatch(html, /Smoke Hire/, "the picker offers a retired employee");
  });
});

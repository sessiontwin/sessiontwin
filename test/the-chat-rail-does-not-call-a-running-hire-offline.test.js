/**
 * THE CHAT RAIL AND THE ⌘K PICKER DO NOT CALL A RUNNING HIRE OFFLINE.
 *
 * `test/a-stateless-roster-card-is-not-offline.test.js` taught People, the
 * employee card, the Chat header and the Overview to say Unknown for a card
 * that reported no state — every card the Supabase plane's `teamFromAgents`
 * builds. Two Chat surfaces on the same screen were left behind:
 *
 *   - the right-rail context panel (`EmployeeContextPanel`, fed by
 *     `employeeContextFacts`) printed `State: Offline` from
 *     `missionHonestyLine`, which falls back exactly as `employeeState` does;
 *   - the ⌘K picker printed the same `Offline` run line and coloured its dot
 *     with `employeeState`'s fallback ("waiting").
 *
 * So while Dana's first mission ran, the Chat header said Unknown and the rail
 * beside it said Offline — two claims about one hire on one screen, and the
 * second one nobody measured (§38).
 *
 * The rule is now one function in `src/lib/os-presentation.js`
 * (`cardReportedState`), and Chat re-exports it as `chatCardReported` so the
 * existing pin to the Brief's guard still resolves.
 *
 * RUN, not read: the team is the plane's own `teamFromAgents` output and both
 * components are compiled with vite's transformWithOxc and drawn through
 * react-dom/server. Every block has a CONTROL — a card that DID report a state
 * — so a green here cannot be a render path that prints no state at all.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { teamFromAgents } from "../supabase/functions/_shared/os-snapshot.ts";
import { employeeContextFacts } from "../src/lib/employee-chat-context.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

/* AgentCharacter.jsx loads the Rive canvas runtime, a browser-only bundle. The
 * portrait is not under test. */
const RIVE_STUB = "data:text/javascript;base64," + Buffer.from(
  "export class Rive {} export const Alignment = {}; export const Fit = {}; export class Layout {}",
).toString("base64");

/** Compile a .jsx file (and its relative .jsx imports) to a data: URL. */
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

/** The words a reader sees: tags dropped, attributes (class names) gone. */
function visible(html) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

const FALLBACK_WORDS = /\b(Offline|Waiting)\b/;

/** The plane's own cards: Dana's first mission is running, Noa has none yet. */
function planeTeam() {
  return teamFromAgents(
    [
      { id: "ag-dana", display_name: "Dana", status: "active", hire_phase: "ready", executor_uri: "cli://claude-code" },
      { id: "ag-noa", display_name: "Noa", status: "active", hire_phase: "ready", executor_uri: "cli://claude-code" },
    ],
    [{ id: "m-1", agent_id: "ag-dana", goal: "Fix the login redirect", status: "running", created_at: "2026-10-08T09:00:00Z" }],
  );
}
const dana = () => planeTeam()[0];
const noa = () => planeTeam()[1];

/** A card that DID report: the producer stamped run_state. */
function reportedCard() {
  return { ...dana(), id: "ag-ron", agent_id: "ag-ron", name: "Ron", display_name: "Ron", run_state: "working" };
}

describe("HARNESS: the plane's cards report no state", () => {
  it("teamFromAgents writes neither run_state nor activity, and Dana carries their running mission", () => {
    const [d, n] = planeTeam();
    for (const card of [d, n]) {
      assert.equal(card.run_state, undefined);
      assert.equal(card.activity, undefined);
      assert.equal(card.needs_founder, false);
    }
    assert.equal(d.mission, "Fix the login redirect");
    assert.equal(d.mission_id, "m-1");
    assert.equal(n.mission_id, null);
  });
});

describe("the chat rail's context facts (employeeContextFacts)", () => {
  for (const [who, card] of [["Dana (mission running)", dana], ["Noa (no mission)", noa]]) {
    it(`${who}: the State fact is Unknown — not Offline, not Waiting`, () => {
      const ctx = employeeContextFacts(card());
      const state = ctx.facts.find((f) => f.label === "State");
      assert.ok(state, "the rail must still say something about state — an absence named, not hidden");
      assert.equal(state.value, "Unknown");
      assert.doesNotMatch(JSON.stringify(ctx.facts), FALLBACK_WORDS, `the rail invented a state: ${JSON.stringify(ctx.facts)}`);
    });
  }

  it("CONTROL: a card that reported a state still gets its run line", () => {
    const state = employeeContextFacts(reportedCard()).facts.find((f) => f.label === "State");
    assert.ok(state);
    assert.notEqual(state.value, "Unknown");
    assert.match(state.value, /Working/);
  });
});

describe("the chat rail drawn (EmployeeContextPanel)", () => {
  for (const [who, card] of [["Dana", dana], ["Noa", noa]]) {
    it(`${who}: the rail prints Unknown and no fallback word`, async () => {
      const text = visible(await draw("src/components/os/EmployeeContextPanel.jsx", { agent: card() }));
      assert.match(text, new RegExp(who), "HARNESS: the rail rendered");
      assert.doesNotMatch(text, FALLBACK_WORDS, `the rail invented a state: ${text.match(FALLBACK_WORDS)?.[0]}`);
      assert.match(text, /State Unknown/);
    });
  }

  it("Dana's rail still names their mission — Unknown is about state, not a blank card", async () => {
    const text = visible(await draw("src/components/os/EmployeeContextPanel.jsx", { agent: dana() }));
    assert.match(text, /Mission Fix the login redirect/);
  });

  it("CONTROL: a card that reported a state still prints it", async () => {
    const text = visible(await draw("src/components/os/EmployeeContextPanel.jsx", { agent: reportedCard() }));
    assert.match(text, /State Working/);
  });
});

describe("the ⌘K picker (EmployeeChatPersonPicker)", () => {
  function rows(html) {
    const out = {};
    for (const m of html.matchAll(/<button[^>]*class="employee-chat-picker-row[^"]*"[^>]*>([\s\S]*?)<\/button>/g)) {
      const who = visible(m[1]).match(/\b(Dana|Noa|Ron)\b/)?.[1];
      if (who) out[who] = m[1];
    }
    return out;
  }

  it("neither Dana nor Noa reads Offline or Waiting; each run line is Unknown and each dot is the unknown dot", async () => {
    const html = await draw("src/components/os/EmployeeChatPersonPicker.jsx", { open: true, team: planeTeam() });
    const r = rows(html);
    assert.deepEqual(Object.keys(r).sort(), ["Dana", "Noa"], "HARNESS: both picker rows rendered");
    for (const [who, row] of Object.entries(r)) {
      const text = visible(row);
      assert.doesNotMatch(text, FALLBACK_WORDS, `${who}'s picker row invented a state: ${text}`);
      assert.match(text, /· Unknown\b/, `${who}'s run line must say Unknown: ${text}`);
      assert.match(row, /class="st unknown"/, `${who}'s dot is coloured by a fallback state`);
      assert.doesNotMatch(row, /class="st (waiting|offline)"/);
    }
    assert.match(visible(r.Dana), /Fix the login redirect/, "HARNESS: Dana's mission rendered");
  });

  it("CONTROL: a card that reported a state keeps its run line and its dot", async () => {
    const html = await draw("src/components/os/EmployeeChatPersonPicker.jsx", { open: true, team: [reportedCard()] });
    const row = rows(html).Ron;
    assert.ok(row, "HARNESS: Ron's row rendered");
    assert.match(visible(row), /Working/);
    assert.match(row, /class="st working"/);
  });
});

describe("one rule, one home", () => {
  it("Chat's chatCardReported is the lib's cardReportedState, re-exported — not a second copy", async () => {
    const lib = await import("../src/lib/os-presentation.js");
    assert.equal(typeof lib.cardReportedState, "function", "os-presentation.js must export the rule");
    const chat = await import(await compile(join(ROOT, "src/components/os/views/EmployeeChatView.jsx")));
    assert.equal(chat.chatCardReported, lib.cardReportedState);
  });

  it("the rule: a card reported a state iff it carries run_state, activity or needs_founder", async () => {
    const { cardReportedState } = await import("../src/lib/os-presentation.js");
    assert.equal(cardReportedState(null), false);
    assert.equal(cardReportedState(undefined), false);
    assert.equal(cardReportedState({}), false);
    assert.equal(cardReportedState(dana()), false);
    assert.equal(cardReportedState({ run_state: "working" }), true);
    assert.equal(cardReportedState({ activity: "typing" }), true);
    assert.equal(cardReportedState({ needs_founder: true }), true);
  });
});

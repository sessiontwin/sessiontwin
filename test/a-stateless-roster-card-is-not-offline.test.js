/**
 * A ROSTER CARD THAT REPORTED NO STATE IS UNKNOWN — NOT OFFLINE, NOT WAITING.
 *
 * On the Supabase plane the team is built by `teamFromAgents`
 * (`supabase/functions/_shared/os-snapshot.ts`), and that card carries no
 * `run_state` and no `activity`. `employeeState` FALLS BACK when both are
 * absent: a hire with a mission reads "waiting", a hire without one reads
 * "offline". Nobody measured either. People, the employee card, the Chat header
 * and the Overview activity row printed that fallback as a fact, so a stranger
 * whose first mission was running — or had already passed — read that their hire
 * was Offline or Waiting. And the Overview headline counted the same fallback
 * as "waiting" and said "Waiting for machine" over an operational Mac.
 *
 * `cardReportedState` (DailyBriefView.jsx) is the guard the Brief already uses
 * for the same fallback: a card reported a state only if it carries
 * `run_state`, `activity` or `needs_founder`. Every surface here now asks it
 * first and says Unknown (§38) when the card reported nothing.
 *
 * RUN, not read: the team is the plane's own `teamFromAgents` output, and every
 * view is compiled with vite's transformWithOxc and drawn through
 * react-dom/server. The CONTROL in each block is a card that DID report a state,
 * so a green here cannot be a render path that prints no state at all.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { teamFromAgents } from "../supabase/functions/_shared/os-snapshot.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEWS = join(ROOT, "src/components/os/views");

/* AgentCharacter.jsx loads the Rive canvas runtime, a browser-only bundle. The
 * portrait is not under test. */
const RIVE_STUB = "data:text/javascript;base64," + Buffer.from(
  "export class Rive {} export const Alignment = {}; export const Fit = {}; export class Layout {}",
).toString("base64");

/** Compile a .jsx file (and its relative .jsx imports) to a data: URL. */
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

async function draw(name, props, patch) {
  const mod = await import(await compile(join(VIEWS, `${name}.jsx`), patch));
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(mod.default, props));
}

/** The words a reader sees: tags dropped, attributes (class names) gone. */
function visible(html) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

const FALLBACK_WORDS = /\b(Offline|Waiting)\b/;

/**
 * The plane's own card: Dana's first mission is running, Noa has none yet.
 * Neither card carries run_state or activity — that is the shape, not a fixture
 * choice; `teamFromAgents` writes neither field.
 */
function planeTeam() {
  return teamFromAgents(
    [
      { id: "ag-dana", display_name: "Dana", status: "active", hire_phase: "ready", executor_uri: "cli://claude-code" },
      { id: "ag-noa", display_name: "Noa", status: "active", hire_phase: "ready", executor_uri: "cli://claude-code" },
    ],
    [{ id: "m-1", agent_id: "ag-dana", goal: "Fix the login redirect", status: "running", created_at: "2026-10-08T09:00:00Z" }],
  );
}

/** A card that DID report: the producer stamped run_state. */
function reportedCard() {
  return {
    ...planeTeam()[0],
    id: "ag-ron",
    agent_id: "ag-ron",
    name: "Ron",
    display_name: "Ron",
    run_state: "working",
  };
}

const OPERATIONAL = {
  workspace: {
    cli_linked: true,
    worker_online: true,
    claude_code_connected: true,
    repos_registered: 1,
    watched_repos: ["acme/app"],
    work_claimable: true,
  },
};

describe("HARNESS: the plane's card reports no state", () => {
  it("teamFromAgents writes neither run_state nor activity", () => {
    for (const card of planeTeam()) {
      assert.equal(card.run_state, undefined);
      assert.equal(card.activity, undefined);
      assert.equal(card.needs_founder, false);
    }
  });
});

describe("People (EmployeesView)", () => {
  it("prints Unknown for a card that reported nothing — never Offline or Waiting", async () => {
    const text = visible(await draw("EmployeesView", { team: planeTeam(), onOpenEmployee: () => {} }));
    assert.match(text, /Dana/, "HARNESS: the roster rendered");
    assert.doesNotMatch(text, FALLBACK_WORDS, `People invented a state: ${text.match(FALLBACK_WORDS)?.[0]}`);
    assert.match(text, /Unknown/, "an unreported state must be said to be unknown");
  });

  it("CONTROL: a card that reported a state still prints it", async () => {
    const text = visible(await draw("EmployeesView", { team: [reportedCard()], onOpenEmployee: () => {} }));
    assert.match(text, /Working/);
  });
});

describe("the employee card (EmployeeDetailView)", () => {
  const VIEW = join(VIEWS, "EmployeeDetailView.jsx");
  const DETAIL_STATE_LINE = "const [detail, setDetail] = useState(null);";
  const SEEDED = "const [detail, setDetail] = useState(globalThis.__SEEDED_EMPLOYEE_DETAIL__ ?? null);";
  const seed = (file, s) => (file === VIEW ? s.replace(DETAIL_STATE_LINE, SEEDED) : null);

  function props(agent) {
    return { agent, client: null, workspaceId: "ws-1", onBack: () => {} };
  }

  it("before the mission read answers, Status is Unknown — not Waiting", async () => {
    const text = visible(await draw("EmployeeDetailView", props(planeTeam()[0])));
    assert.match(text, /Fix the login redirect/, "HARNESS: the card rendered");
    assert.doesNotMatch(text, FALLBACK_WORDS);
    assert.match(text, /Status Unknown/);
  });

  it("an employee with no mission is Unknown, not Offline", async () => {
    const text = visible(await draw("EmployeeDetailView", props(planeTeam()[1])));
    assert.doesNotMatch(text, FALLBACK_WORDS);
    assert.match(text, /Status Unknown/);
  });

  it("once the mission is read, Status is the mission's own word: a passed mission is Done", async () => {
    assert.ok(readFileSync(VIEW, "utf8").includes(DETAIL_STATE_LINE), "seeding anchor moved: update DETAIL_STATE_LINE");
    globalThis.__SEEDED_EMPLOYEE_DETAIL__ = {
      mission: { id: "m-1", goal: "Fix the login redirect", status: "completed" },
      steps: [{ seq: 1, title: "Ran the tests" }],
      steps_loaded: true,
      verdict: { passed: true },
      verdict_state: "PASS",
    };
    try {
      const text = visible(await draw("EmployeeDetailView", props(planeTeam()[0]), seed));
      assert.doesNotMatch(text, FALLBACK_WORDS, "a passed mission's employee read as waiting");
      assert.match(text, /Status Done/);
    } finally {
      delete globalThis.__SEEDED_EMPLOYEE_DETAIL__;
    }
  });

  it("CONTROL: a card that reported a state still prints it", async () => {
    const text = visible(await draw("EmployeeDetailView", props(reportedCard())));
    assert.match(text, /Status Working/);
  });
});

describe("People · Chat (EmployeeChatView)", () => {
  function chat(team, selectedAgentId) {
    return draw("EmployeeChatView", { team, client: null, workspaceId: "ws-1", snapshot: null, selectedAgentId });
  }

  it("the header says Unknown and the roster dot is not dressed as a state", async () => {
    const html = await chat(planeTeam(), "ag-dana");
    const text = visible(html);
    assert.match(text, /Dana/, "HARNESS: the chat rendered");
    assert.doesNotMatch(text, FALLBACK_WORDS);
    assert.match(text, /Unknown/);
    assert.doesNotMatch(html, /class="st (waiting|offline)"/, "a dot coloured by the fallback state");
  });

  it("CONTROL: a card that reported a state still prints it", async () => {
    const card = reportedCard();
    const text = visible(await chat([card], card.agent_id));
    assert.match(text, /Working/);
  });

  /* Chat carries its own copy of the guard (its doc comment says why: two
   * suites compile it alone and cannot follow a .jsx import). A copy is a
   * second opinion waiting to happen, so it is held to the Brief's original
   * over every combination of the three fields, plus the empty cases. */
  it("Chat's copy of the guard agrees with the Brief's cardReportedState on every field combination", async () => {
    const chatMod = await import(await compile(join(VIEWS, "EmployeeChatView.jsx")));
    const briefMod = await import(await compile(join(VIEWS, "DailyBriefView.jsx")));
    assert.equal(typeof chatMod.chatCardReported, "function", "Chat no longer exports its guard");
    const cards = [null, undefined, {}];
    for (const run_state of [undefined, "", "working"]) {
      for (const activity of [undefined, "", "typing"]) {
        for (const needs_founder of [undefined, false, true]) {
          cards.push({ run_state, activity, needs_founder });
        }
      }
    }
    for (const card of cards) {
      assert.equal(chatMod.chatCardReported(card), briefMod.cardReportedState(card), JSON.stringify(card));
    }
  });
});

describe("Overview — the headline and the activity row count only what reported", () => {
  function overview(team, health) {
    return draw("OverviewView", {
      brief: { stats: {} },
      team,
      missions: [],
      judgment: { items: [] },
      health,
      onOpenEmployee: () => {},
      onOpenEmployees: () => {},
    });
  }
  const heading = (html) => {
    const m = html.match(/<div class="section" data-question="what-is-happening">[\s\S]*?<h2 class="section-title">([\s\S]*?)<\/h2>/);
    assert.ok(m, "HARNESS: the activity heading rendered");
    return m[1];
  };

  /* A zero counted over cards that never reported is not a count (audit F122;
   * the Brief prints "Who is on this Mac is unknown." over the same team). So
   * the staffing heading over plane cards is Unknown, not "Nobody is working
   * right now" — which is what it said while "What happens next" on the same
   * page said a mission keeps running. */
  it("an operational Mac with plane cards is not 'Waiting for machine', and not 'Nobody is working' either", async () => {
    const html = await overview(planeTeam(), OPERATIONAL);
    assert.notEqual(heading(html), "Waiting for machine");
    assert.notEqual(heading(html), "Nobody is working right now");
    assert.match(heading(html), /Unknown/);
  });

  it("the verifier's probe: a running mission on the same page cannot sit under 'Nobody is working right now'", async () => {
    const html = await draw("OverviewView", {
      brief: { stats: { running: 1 }, organization_running: false },
      team: planeTeam(),
      missions: [],
      judgment: { items: [] },
      health: OPERATIONAL,
      onOpenEmployee: () => {},
      onOpenEmployees: () => {},
    });
    assert.match(visible(html), /1 mission keeps running without you\./, "HARNESS: the next-line rendered from stats.running");
    assert.doesNotMatch(heading(html), /Nobody is working/);
    assert.match(heading(html), /Unknown/);
  });

  it("CONTROL: an operational Mac whose hire REPORTED a finished run still says nobody is working", async () => {
    const done = { ...reportedCard(), run_state: "completed" };
    const html = await overview([done], OPERATIONAL);
    assert.equal(heading(html), "Nobody is working right now");
  });

  it("an unmeasured Mac with plane cards says the machine is Unknown, not 'Waiting for machine'", async () => {
    const html = await overview(planeTeam(), null);
    assert.notEqual(heading(html), "Waiting for machine");
    assert.match(heading(html), /Unknown/);
  });

  it("the activity row for a card with a mission does not print the fallback state", async () => {
    const html = await overview(planeTeam(), OPERATIONAL);
    const list = html.slice(html.indexOf('class="activity-list"'));
    assert.match(visible(list), /Fix the login redirect/, "HARNESS: the activity row rendered");
    assert.doesNotMatch(visible(list), FALLBACK_WORDS);
  });

  it("CONTROL: a card that reported working still heads the list as working", async () => {
    const html = await overview([reportedCard()], OPERATIONAL);
    assert.equal(heading(html), "Your company is working");
  });
});

/* THE MACHINE BEFORE THE STAFFING WORDS. A card that DID report waiting (run
 * state "ready") is a real count, but "Waiting for machine" is a claim about the
 * machine — and when the machine layer has already answered paused, unlinked,
 * degraded or unmeasured, that answer is the heading. Checked the other way
 * round (the order on base), every one of these said "Waiting for machine". */
describe("Overview — a reported waiting card does not outrank the machine layer", () => {
  const waitingCard = () => ({ ...reportedCard(), run_state: "ready" });
  const MACS = [
    ["paused", { workspace: { cli_linked: true, worker_online: false } }, /^Worker off shift$/],
    ["not_connected", { workspace: { cli_linked: false } }, /^No connected machine$/],
    ["degraded", { workspace: { cli_linked: true, worker_online: true, repos_registered: 1 } }, /^Worker degraded$/],
    ["unknown", null, /Unknown/],
  ];
  const heading = (html) => {
    const m = html.match(/<div class="section" data-question="what-is-happening">[\s\S]*?<h2 class="section-title">([\s\S]*?)<\/h2>/);
    assert.ok(m, "HARNESS: the activity heading rendered");
    return m[1];
  };
  function overview(health) {
    return draw("OverviewView", {
      brief: { stats: {} },
      team: [waitingCard()],
      missions: [],
      judgment: { items: [] },
      health,
      onOpenEmployee: () => {},
      onOpenEmployees: () => {},
    });
  }

  it("HARNESS: the card reports waiting and the health shapes are what they claim", async () => {
    const { employeeState } = await import("../src/lib/os-presentation.js");
    const { companyMacState } = await import("../src/lib/company-mac-state.js");
    assert.equal(employeeState(waitingCard()), "waiting");
    for (const [id, health] of MACS) assert.equal(companyMacState(health).id, id);
  });

  for (const [id, health, want] of MACS) {
    it(`a ${id} Mac heads the list with the machine's word, not "Waiting for machine"`, async () => {
      const h = heading(await overview(health));
      assert.notEqual(h, "Waiting for machine");
      assert.match(h, want);
    });
  }

  it("CONTROL: over an operational Mac the reported waiting card still reads 'Waiting for machine'", async () => {
    assert.equal(heading(await overview(OPERATIONAL)), "Waiting for machine");
  });
});

/* COMPANY AT A GLANCE COUNTS ONLY WHAT REPORTED. The Overview's people tile
 * reads `overviewEmployeeGlance(team).detail` — "N working · N waiting · N
 * offline" — and on base it counted the SAME fallback the headline did: the
 * plane's two cards read "0 working · 1 waiting · 1 offline" while Dana's first
 * mission ran. A card that reported nothing is named as unknown, never folded
 * into a staffing count (§38). */
describe("Overview — 'Company at a glance' counts only cards that reported", () => {
  const INVENTED = /\b[1-9]\d* (waiting|offline)\b/;

  async function glance(team) {
    const { overviewEmployeeGlance } = await import("../src/lib/os-presentation.js");
    return overviewEmployeeGlance(team);
  }
  function tile(html) {
    const at = html.indexOf('class="glance"');
    assert.ok(at >= 0, "HARNESS: the glance grid rendered");
    const m = html.slice(at).match(/<p class="n">[^<]*<\/p>\s*<p class="l">employees<\/p>\s*<p class="d">([\s\S]*?)<\/p>/);
    assert.ok(m, "HARNESS: the people tile rendered");
    return visible(m[1]).trim();
  }
  const overview = (team) => draw("OverviewView", {
    brief: { stats: {} },
    team,
    missions: [],
    judgment: { items: [] },
    health: OPERATIONAL,
    onOpenEmployee: () => {},
    onOpenEmployees: () => {},
  });

  it("the plane's cards are not counted as waiting or offline; the tile says Unknown", async () => {
    const g = await glance(planeTeam());
    assert.equal(g.count, 2, "HARNESS: both hires counted as headcount");
    assert.doesNotMatch(g.detail, INVENTED, `the glance invented a state: ${g.detail}`);
    assert.match(g.detail, /Unknown/);
  });

  it("drawn: the Overview people tile over plane cards has no invented waiting/offline", async () => {
    const d = tile(await overview(planeTeam()));
    assert.doesNotMatch(d, INVENTED, `the tile invented a state: ${d}`);
    assert.match(d, /Unknown/);
  });

  it("a mixed team: the reported card is counted, the unreported ones are named unknown", async () => {
    const g = await glance([reportedCard(), ...planeTeam()]);
    assert.match(g.detail, /\b1 working\b/);
    assert.doesNotMatch(g.detail, INVENTED, `the glance invented a state: ${g.detail}`);
    assert.match(g.detail, /\b2\b[^·]*Unknown/);
  });

  /* The lib cannot import the .jsx guard, so it repeats the predicate. Held to
   * the Brief's cardReportedState over every combination of the three fields:
   * a one-card team is counted iff the Brief's guard says it reported. */
  it("the glance's predicate agrees with the Brief's cardReportedState on every field combination", async () => {
    const briefMod = await import(await compile(join(VIEWS, "DailyBriefView.jsx")));
    for (const run_state of [undefined, "", "working"]) {
      for (const activity of [undefined, "", "typing"]) {
        for (const needs_founder of [undefined, false, true]) {
          const card = { ...planeTeam()[0], run_state, activity, needs_founder };
          const counted = !(await glance([card])).detail.startsWith(`State Unknown`);
          assert.equal(counted, briefMod.cardReportedState(card), JSON.stringify({ run_state, activity, needs_founder }));
        }
      }
    }
  });

  it("CONTROL: a team that reported states is counted as before", async () => {
    const waiting = { ...reportedCard(), id: "ag-w", agent_id: "ag-w", name: "Wes", run_state: "ready" };
    const g = await glance([reportedCard(), waiting]);
    assert.equal(g.detail, "1 working · 1 waiting · 0 offline");
  });
});

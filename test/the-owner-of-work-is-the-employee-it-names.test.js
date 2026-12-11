/**
 * THE OWNER OF A MISSION IS THE EMPLOYEE ITS ROW NAMES, NOT THE TOOL THAT RAN IT.
 *
 * Measured 2026-10-29 (COS-E2E, E2): a mission whose `missions.agent_id` is Dana
 * rendered with the header UNASSIGNED and "Owner: script", and a Needs You card
 * about that mission had no "Talk to" button. Two layers, two causes:
 *
 *   PLANE  `mission_cards` and the Needs You items carried no `agent_id`, so the
 *          office could only guess the owner by matching an employee's LATEST
 *          mission (`team[].mission_id`). Any older mission of theirs matched
 *          nobody.
 *   VIEW   MissionDetailView put the executor label ("script", "Claude") in the
 *          Owner row ahead of the employee, and the header fell back to
 *          "Unassigned" whenever the card had no department.
 *
 * The distinguishing observables: the Owner row says "Dana Levi" (not
 * "script"); the header kicker is not "Unassigned"; the Needs You card shows
 * "Talk to Dana"; the plane's card and item carry `agent_id: "ag-dana"`.
 *
 * Every fixture gives Dana a DIFFERENT latest mission (`mission_id: "m-newer"`)
 * from the one on screen, which is the shape the walk hit: the old match by
 * mission_id finds nobody, so only `agent_id` can name them.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

async function compile(file, patch = () => null, seen = new Map()) {
  if (seen.has(file)) return seen.get(file);
  const { transformWithOxc } = await import("vite");
  const raw = readFileSync(file, "utf8");
  const source = patch(file, raw) ?? raw;
  const out = await transformWithOxc(source, file.split("/").pop(), { jsx: { runtime: "automatic" } });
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

async function render(rel, props, patch) {
  const mod = await import(await compile(join(ROOT, rel), patch));
  return renderToStaticMarkup(createElement(mod.default, props));
}

const DANA = Object.freeze({
  id: "ag-dana", agent_id: "ag-dana", name: "Dana Levi", display_name: "Dana Levi",
  role: "Backend Engineer", department_id: "engineering", hired: true,
  executor_uri: "cli://claude-code", mission_id: "m-newer",
});
const SOMEONE_ELSE = Object.freeze({
  id: "ag-omer", agent_id: "ag-omer", name: "Omer Katz", display_name: "Omer Katz",
  role: "Designer", department_id: "design", hired: true, mission_id: "m-other",
});
const TEAM = [SOMEONE_ELSE, DANA];

const text = (html) => html.replace(/<[^>]+>/g, "\n").split("\n").map((s) => s.trim()).filter(Boolean);
function ddAfter(html, dt) {
  const at = html.indexOf(`<dt>${dt}</dt>`);
  assert.ok(at > -1, `no <dt>${dt}</dt> row on the page`);
  const m = /<dd>([\s\S]*?)<\/dd>/.exec(html.slice(at));
  return m ? m[1].replace(/<[^>]+>/g, "") : null;
}

describe("plane: the card and the Needs You item carry the mission's agent_id", () => {
  it("judgmentFromApprovals names the employee whose mission the approval is about", async () => {
    const { judgmentFromApprovals } = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/judgment.ts")).href);
    const j = judgmentFromApprovals(
      [{ id: "a1", mission_id: "m1", question: "may Dana push the divide() fix to main?", answered: false }],
      [{ id: "m1", agent_id: "ag-dana", goal: "divide() must refuse zero" }],
    );
    assert.equal(j.items.length, 1, "HARNESS: the approval did not become a Needs You item");
    assert.equal(j.items[0].agent_id, "ag-dana");
  });

  it("an approval with no mission names nobody (null, never a guess)", async () => {
    const { judgmentFromApprovals } = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/judgment.ts")).href);
    const j = judgmentFromApprovals([{ id: "a2", question: "pay the domain?", answered: false }], []);
    assert.equal(j.items.length, 1, "HARNESS: the approval did not become a Needs You item");
    assert.equal(j.items[0].agent_id, null);
  });

  it("buildOsBriefSnapshot's mission_cards carry agent_id", async () => {
    const { buildOsBriefSnapshot } = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/os-brief-edge.ts")).href);
    const snap = buildOsBriefSnapshot({
      missions: [{ id: "m1", agent_id: "ag-dana", status: "completed", goal: "divide()", executor: "cli://script" }],
      agents: [{ id: "ag-dana", display_name: "Dana Levi", status: "active" }],
    });
    assert.ok(Array.isArray(snap.mission_cards) && snap.mission_cards.length === 1,
      "HARNESS: no mission card was built");
    assert.equal(snap.mission_cards[0].agent_id, "ag-dana");
  });
});

describe("view: Needs You offers Talk to the mission's owner", () => {
  const judgment = {
    count: 1,
    items: [{
      id: "approval:a1", kind: "approval", approval_id: "a1", mission_id: "m1", agent_id: "ag-dana",
      title: "E2E talk: may Dana push the divide() fix to main?", options: ["approve", "deny"], evidence: {},
    }],
  };

  it("a card whose mission belongs to Dana shows Talk to Dana", async () => {
    const html = await render("src/components/os/views/DecisionsView.jsx", {
      judgment, team: TEAM, approving: null, onApprove() {}, onReview() {}, onAskElena() {},
      onChatEmployee() {}, onClarifyObjective() {}, onOpenCustomers() {}, onOpenConnections() {},
    });
    assert.ok(html.includes("may Dana push"), "HARNESS: the decision card did not render");
    assert.ok(text(html).includes("Talk to Dana"), `no Talk to Dana: ${text(html).filter((t) => /Talk|Review|Ask/.test(t)).join(" | ")}`);
    assert.ok(!text(html).includes("Talk to Omer"), "the card offered the wrong employee");
  });

  /* RENDER-LEVEL, not a grep of the source (2026-10-29 polish): the guard here
   * used to assert only that DailyBriefView's text contains `ownerOfWork(` —
   * which stays true if the call is left in a dead helper, or its result
   * thrown away. These render the Brief and read who it shows. */
  const NOW_ISO = new Date().toISOString();
  const brief = {
    schema: "os.brief",
    judgment,
    // Each card is NOT its employee's latest mission (Dana's is m-newer,
    // Omer's m-other), so only the card's agent_id can name the owner.
    mission_cards: [
      { id: "m-dana-old", agent_id: "ag-dana", executor: "cli://script", status: "completed",
        goal: "divide() must refuse zero", verdict_source: "verdict", verified_line: "PASS", verified: true, updated_at: NOW_ISO },
      { id: "m-omer-old", agent_id: "ag-omer", executor: "cli://claude-code", status: "completed",
        goal: "the logo has two sizes", verdict_source: "verdict", verified_line: "PASS", verified: true, updated_at: NOW_ISO },
    ],
  };
  const briefProps = {
    brief, team: TEAM, founderName: "Noa", approving: null, onApprove() {}, onOpenHref() {},
    onOpenDecisions() {}, onAskElena() {}, onChatEmployee() {},
  };
  const nowRows = (html) => {
    const at = html.indexOf("<h2>Now</h2>");
    assert.ok(at > -1, "HARNESS: the Brief rendered no Now section");
    return [...html.slice(at).matchAll(/<img src="([^"]*)" alt=""\/><div><p class="who">([^<]*)<\/p>/g)]
      .map((m) => ({ src: m[1], title: m[2] }));
  };

  it("the Brief's Needs You card offers Talk to the mission's owner, by agent_id", async () => {
    const html = await render("src/components/os/views/DailyBriefView.jsx", briefProps);
    assert.ok(html.includes('<article class="card decision">') && text(html).includes("Approve"),
      "HARNESS: the Brief's decision card did not render");
    assert.ok(text(html).includes("Dana is waiting."), "the Brief's card did not name Dana as the one waiting");
    assert.ok(text(html).includes("Talk to Dana"),
      `the Brief did not resolve Dana as the owner: ${text(html).filter((t) => /Talk|Review|Ask/.test(t)).join(" | ")}`);
    assert.ok(!text(html).includes("Talk to Omer"), "the Brief offered the wrong employee");
  });

  it("the Brief's Now rows show the employee each card names, whatever ran it (script, Claude)", async () => {
    const { lookPortraitSrc } = await import(pathToFileURL(join(ROOT, "src/lib/look-portrait.js")).href);
    const dana = lookPortraitSrc(DANA);
    const omer = lookPortraitSrc(SOMEONE_ELSE);
    const nobody = lookPortraitSrc(null);
    assert.ok(new Set([dana, omer, nobody]).size === 3,
      "HARNESS: Dana, Omer and the no-owner fallback share a portrait, so the row cannot tell them apart");
    const rows = nowRows(await render("src/components/os/views/DailyBriefView.jsx", briefProps));
    const row = (title) => rows.find((r) => r.title === title);
    assert.ok(row("divide() must refuse zero") && row("the logo has two sizes"),
      `HARNESS: the mission cards did not reach the Now rows: ${JSON.stringify(rows)}`);
    assert.equal(row("divide() must refuse zero").src, dana, "the script-run mission Dana owns shows someone else");
    assert.equal(row("the logo has two sizes").src, omer, "the Claude-run mission Omer owns shows someone else");
  });
});

describe("view: the mission page names the employee as Owner, the executor apart", () => {
  const summary = {
    id: "m1", mission_id: "m1", agent_id: "ag-dana", status: "completed",
    goal: "divide() must refuse to divide by zero", executor: "cli://script", source: "cli",
  };
  const props = {
    missionId: "m1", missionSummary: summary, client: null, workspaceId: "ws-1",
    onBack() {}, onOpenEmployee() {}, onChatEmployee() {}, team: TEAM,
  };

  it("Owner reads Dana Levi, not the executor, and the header is not Unassigned", async () => {
    const html = await render("src/components/os/views/MissionDetailView.jsx", props);
    assert.ok(html.includes("divide() must refuse"), "HARNESS: the mission page did not render");
    assert.equal(ddAfter(html, "Owner"), "Dana Levi");
    const kicker = /<p class="page-kicker">([^<]*)<\/p>/.exec(html);
    assert.ok(kicker, "HARNESS: no header kicker rendered");
    assert.notEqual(kicker[1], "Unassigned", "the header says Unassigned for a mission Dana owns");
    assert.ok(text(html).includes("Chat with Dana"), "no Chat with Dana on their own mission");
  });

  it("the executor is its own row, never the Owner", async () => {
    const html = await render("src/components/os/views/MissionDetailView.jsx", props);
    const runsOn = ddAfter(html, "Runs on");
    assert.ok(runsOn && runsOn !== "Dana Levi" && !/cli:\/\//.test(runsOn), `Runs on read ${JSON.stringify(runsOn)}`);
  });

  it("a deep link with no card still finds them from the detail row's agent_id", async () => {
    const seed = (file, raw) => (file.endsWith("MissionDetailView.jsx")
      ? raw.replace("const [detail, setDetail] = useState(null);",
        "const [detail, setDetail] = useState({ mission: { id: \"m1\", agent_id: \"ag-dana\", status: \"completed\", goal: \"divide() must refuse to divide by zero\" } });")
      : null);
    const html = await render("src/components/os/views/MissionDetailView.jsx",
      { ...props, missionSummary: null }, seed);
    assert.ok(html.includes("divide() must refuse"), "HARNESS: the seeded detail did not render — the seed anchor moved");
    assert.equal(ddAfter(html, "Owner"), "Dana Levi");
  });

  it("with no agent_id and no matching employee, Owner does not invent one", async () => {
    const html = await render("src/components/os/views/MissionDetailView.jsx", {
      ...props, missionSummary: { ...summary, agent_id: null },
    });
    assert.ok(html.includes("divide() must refuse"), "HARNESS: the mission page did not render");
    const owner = ddAfter(html, "Owner");
    assert.ok(owner !== "Dana Levi" && owner !== "Omer Katz", `Owner invented ${owner}`);
  });
});

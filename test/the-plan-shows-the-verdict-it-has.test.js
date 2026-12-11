/**
 * THE PLAN SHOWS THE VERDICT IT HAS.
 *
 * The objective page printed "1 of 2 verified" in its key facts and, a few
 * lines below, a plan in which every step read "Unverified", a revision that
 * read Unknown, and — for an objective with no stored plan — a sentence saying
 * the plan "was not part of the snapshot". All three came from one cause.
 * PlanPanel read only the base44 payload shape (`step.status`,
 * `step.mission_id`, `plan_revision`, `mission_ids`), and ObjectiveDetailView
 * never handed it the mission evidence the rest of the page already used.
 *
 * The live plane carries none of those fields. Its `objectives.plan` steps are
 * `{ goal, title, done_when }` with no status; it has no `plan_revision` and no
 * `mission_ids` column (src/lib/objective-presentation.js, the "live plane"
 * section). A step's standing there is RECONSTRUCTED from Mission rows plus PASS
 * verdicts — `objectiveStanding` — and the page's own progress line already
 * reads it. So the first PASS verdict a stranger earns was contradicted on the
 * one page that should show it.
 *
 * And `plan: null` on the live plane is not an unread plan: the column was read
 * and holds nothing, so the server runs the whole objective as one unit.
 *
 * EXECUTED, NOT GREPPED. ObjectiveDetailView (which renders PlanPanel) is
 * compiled with vite's transformWithOxc and rendered through react-dom/server
 * with a Supabase-shaped objective and the same `missionEvidence` object
 * OS.runtime.jsx builds (`{ missions, missionCards, truncated }`).
 *
 * The base44 shape is held too, so the fix cannot be a rewrite that drops it.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { UNKNOWN } from "../src/lib/honest-display.js";
import { objectiveProgress } from "../src/lib/objective-presentation.js";
import { publicObjective } from "../base44/shared/public-sanitize.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEW = join(ROOT, "src/components/os/views/ObjectiveDetailView.jsx");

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
    } else {
      map[spec] = pathToFileURL(require.resolve(spec)).href;
    }
  }
  const code = out.code.replace(/from\s+"([^"]+)"/g, (_w, spec) => `from "${map[spec]}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  seen.set(file, url);
  return url;
}

let viewPromise = null;
async function render(props) {
  viewPromise ||= compile(VIEW).then((url) => import(url));
  const mod = await viewPromise;
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(mod.default, {
    team: [],
    onBack: () => {},
    onOpenMission: () => {},
    ...props,
  }));
}

/** The plan section alone: from its heading to the Evidence heading. */
function planSection(html) {
  const start = html.indexOf(">The plan<");
  const end = html.indexOf(">Evidence<");
  assert.ok(start > 0 && end > start, "the page renders a plan section before Evidence");
  return html.slice(start, end);
}

/** Each rendered step: its class list and its inner text-ish HTML. */
function steps(section) {
  return section.split('<div class="prog-step').slice(1).map((chunk) => {
    const cls = chunk.slice(0, chunk.indexOf('"'));
    return { cls, html: chunk };
  });
}

const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

/* ── a Supabase-shaped objective, exactly the columns the migrations create ── */

const liveObjective = (over = {}) => ({
  id: "obj-1",
  workspace_id: "ws-1",
  statement: "Billing works for a stranger",
  target: "The billing tests pass on main",
  horizon: null,
  department_id: "engineering",
  owner_agent_id: null,
  owner_super_agent: "super-agent://engineering",
  status: "executing",
  plan: [
    { goal: "Write the billing tests", title: "Write the tests", done_when: "npm-test" },
    { goal: "Make the billing tests pass", title: "Make them pass", done_when: "npm-test" },
  ],
  outcome_summary: null,
  outcome_evidence: null,
  created_at: "2026-10-01T09:00:00Z",
  ...over,
});

const passedMission = {
  id: "m-1",
  objective_id: "obj-1",
  kind: "machine_queue",
  status: "completed",
  title: "Write the billing tests",
  created_at: "2026-10-01T10:00:00Z",
};

const evidence = (missions = [passedMission], cards = [{ mission_id: "m-1", status: "completed", verdict_label: "PASS" }]) => ({
  missions,
  missionCards: cards,
  truncated: false,
});

describe("a live-plane plan reads the verdict the page already has", () => {
  it("the page's own progress line says 1 of 2 — the plan must agree with it", () => {
    // Precondition, green on base: the reconstruction exists and is right.
    assert.equal(objectiveProgress(liveObjective(), evidence()).text, "1 of 2 verified");
  });

  it("step 1 reads Verified with a way to open the work; step 2 is the current step", async () => {
    const html = await render({ objective: liveObjective(), missionEvidence: evidence() });
    assert.match(text(html), /1 of 2 verified/, "the key facts carry the verdict");
    const rendered = steps(planSection(html));
    assert.equal(rendered.length, 2, "both plan steps render");

    const [one, two] = rendered;
    assert.match(one.cls, /\bdone\b/, `step 1 carries the done marker: "${one.cls}"`);
    assert.match(text(one.html), /\bVerified\b/, `step 1: ${text(one.html)}`);
    assert.doesNotMatch(text(one.html), /Unverified/, `step 1 must not read Unverified: ${text(one.html)}`);
    assert.match(text(one.html), /Open the work/, "a verified step links to the work that proved it");

    assert.match(two.cls, /\bcurrent\b/, `step 2 is where the plan is now: "${two.cls}"`);
    assert.doesNotMatch(two.cls, /\bdone\b/, "step 2 has not been verified");
    assert.doesNotMatch(text(two.html), /\bVerified\b|Unverified/,
      `step 2 has no mission yet, so it is neither verified nor unverified: ${text(two.html)}`);
  });

  it("no Unknown in the plan: a plane with no revision column shows no revision", async () => {
    const section = planSection(await render({ objective: liveObjective(), missionEvidence: evidence() }));
    assert.doesNotMatch(text(section), new RegExp(`\\b${UNKNOWN}\\b`),
      `nothing on this plan was unread: ${text(section)}`);
    assert.doesNotMatch(text(section), /revision/i, "no revision field exists on this plane, so none is shown");
    assert.doesNotMatch(text(section), /not part of the snapshot/);
  });

  it("the work it created lists the real mission, not an unread plan", async () => {
    const section = planSection(await render({ objective: liveObjective(), missionEvidence: evidence() }));
    const work = section.slice(section.indexOf("Work it created"));
    assert.match(text(work), /Write the billing tests/, `the mission is named: ${text(work)}`);
    assert.match(text(work), /Open the work/);
    assert.doesNotMatch(text(work), /without the plan, what it created cannot be read/);
  });

  it("without mission evidence a step's standing is Unknown — never Unverified", async () => {
    const section = planSection(await render({
      objective: liveObjective(),
      missionEvidence: { missions: null, missionCards: null, truncated: false },
    }));
    for (const s of steps(section)) {
      assert.doesNotMatch(text(s.html), /Unverified|\bVerified\b/,
        `nobody read the missions, so no verdict can be stated: ${text(s.html)}`);
      assert.match(text(s.html), new RegExp(`\\b${UNKNOWN}\\b`));
    }
  });
});

describe("a live-plane objective with no plan runs as one unit", () => {
  it("plan: null does not say the plan was not part of the snapshot", async () => {
    const objective = liveObjective({ plan: null });
    const html = await render({ objective, missionEvidence: evidence() });
    const section = planSection(html);
    assert.doesNotMatch(text(section), /not part of the snapshot/,
      "the column was read and holds nothing — that is a fact, not an unread plan");
    assert.match(text(section), /one unit/i, `say what the server does with no plan: ${text(section)}`);
    assert.doesNotMatch(text(section), new RegExp(`\\b${UNKNOWN}\\b`), text(section));
    const work = section.slice(section.indexOf("Work it created"));
    assert.match(text(work), /Write the billing tests/, "the missions it created are listed");
    assert.match(text(work), /Open the work/);
  });
});

describe("the base44 shape still reads its own stated answer", () => {
  it("a read plan with a verified step and revision 0 renders as before", async () => {
    const objective = publicObjective(
      { id: "o-b", statement: "s", target: "t", status: "executing", plan_id: "p1" },
      {
        id: "p1",
        revision: 0,
        mission_ids: ["mb-1"],
        revisions: [],
        steps: [
          { order: 1, goal: "g1", title: "First", status: "verified", mission_id: "mb-1" },
          { order: 2, goal: "g2", title: "Second", status: "pending" },
        ],
      },
    );
    const section = planSection(await render({ objective, missionEvidence: evidence([], []) }));
    const [one, two] = steps(section);
    assert.match(text(one.html), /\bVerified\b/);
    assert.match(text(two.html), /Not started/);
    assert.match(text(section), /revision 0/);
  });

  it("an unread base44 plan is still Unknown, and says so", async () => {
    const objective = publicObjective({ id: "o-u", statement: "s", target: "t", plan_id: "p1" }, null);
    const section = planSection(await render({ objective, missionEvidence: evidence([], []) }));
    assert.match(text(section), /not part of the snapshot/);
  });
});

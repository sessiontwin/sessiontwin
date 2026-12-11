/**
 * A STEP A WORKER-ATTESTED PASS MOVED PAST IS PASSED, NOT VERIFIED
 * (audit v2 2026-10-20, F4 — the verifier's point 2 on cc79069).
 *
 * The plane now says, on every mission card, whether a PASS may be called
 * verified (`verified: false` and `verified_line: "PASS · worker-attested"`
 * when only the worker's own credential vouches for it). Two founder surfaces
 * still said "Verified" over such a PASS:
 *
 *   · the objective page's plan — a step its PASS moved past read "Verified",
 *     drawn done, and the key facts said "1 of 2 verified";
 *   · the Twin's "Verified work" — a line per verdict that printed the bare
 *     word PASS, read from a fold that never carried who vouched.
 *
 * The step pointer still moves on that PASS, exactly as the server's close
 * does — refusing it would stall every real run — so the step is PASSED and
 * says it is worker-attested.
 *
 * DRAWN, NOT GREPPED: ObjectiveDetailView (which renders PlanPanel) is compiled
 * with vite's transformWithOxc and rendered through react-dom/server, as
 * test/the-plan-shows-the-verdict-it-has.test.js does. The distinguishing
 * observable is step 1's status text and its `done` class: "Passed ·
 * worker-attested" and no `done` for a card with `verified: false`, "Verified"
 * and `done` for a card with `verified: true`.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { objectiveProgress, objectiveWaitingOn } from "../src/lib/objective-presentation.js";
import { verifiedLine } from "../src/lib/twin-presentation.js";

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

const views = new Map();
async function renderView(file, props) {
  if (!views.has(file)) views.set(file, compile(file).then((url) => import(url)));
  const mod = await views.get(file);
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(mod.default, props));
}
const render = (props) => renderView(VIEW, { team: [], onBack: () => {}, onOpenMission: () => {}, ...props });

const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

function planSteps(html) {
  const start = html.indexOf(">The plan<");
  const end = html.indexOf(">Evidence<");
  assert.ok(start > 0 && end > start, "HARNESS: the page rendered no plan section before Evidence");
  return html.slice(start, end).split('<div class="prog-step').slice(1)
    .map((chunk) => ({ cls: chunk.slice(0, chunk.indexOf('"')), html: chunk }));
}

/* The "Work it created" list: one row per mission, its marker drawn from
 * `data-state` (os-cursor.css draws a check for "verified" only). */
function workRows(html) {
  const start = html.indexOf(">Work it created<");
  assert.ok(start > 0, "HARNESS: the page rendered no 'Work it created' section");
  const rest = html.slice(start);
  const end = rest.indexOf("</ul>");
  assert.ok(end > 0, "HARNESS: the work section rendered no list");
  return [...rest.slice(0, end).matchAll(/<li data-state="([^"]*)">([\s\S]*?)<\/li>/g)]
    .map(([, state, inner]) => ({ state, text: text(inner) }));
}

const objective = {
  id: "obj-1", workspace_id: "ws-1", statement: "Billing works for a stranger",
  target: "The billing tests pass on main", horizon: null, department_id: "engineering",
  owner_agent_id: null, owner_super_agent: "super-agent://engineering", status: "executing",
  plan: [
    { goal: "Write the billing tests", title: "Write the tests", done_when: "npm-test" },
    { goal: "Make the billing tests pass", title: "Make them pass", done_when: "npm-test" },
  ],
  outcome_summary: null, outcome_evidence: null, created_at: "2026-10-01T09:00:00Z",
};
const mission = (id, created_at) => ({
  id, objective_id: "obj-1", kind: "machine_queue", status: "completed", title: id, created_at,
});
/* The two cards company_state emits for a PASS (os-brief-edge `gradeMission`). */
const workerAttestedCard = (id) => ({
  mission_id: id, status: "completed", verdict_label: "PASS", verified: false,
  verdict_source: "verdict", verified_line: "PASS · worker-attested",
});
const independentCard = (id) => ({
  mission_id: id, status: "completed", verdict_label: "PASS", verified: true,
  verdict_source: "verdict", verified_line: "PASS",
});
const evidence = (missions, cards) => ({ missions, missionCards: cards, truncated: false });

describe("the objective page: a worker-attested PASS moves the step, and is not called verified", () => {
  const one = evidence([mission("m-1", "2026-10-01T10:00:00Z")], [workerAttestedCard("m-1")]);

  it("step 1 reads 'Passed · worker-attested', is not drawn done, and the key facts do not say verified", async () => {
    const html = await render({ objective, missionEvidence: one });
    const [first, second] = planSteps(html);
    assert.ok(first && second, "HARNESS: the plan rendered no steps");
    assert.match(text(first.html), /Passed · worker-attested/, text(first.html));
    assert.doesNotMatch(text(first.html), /\bVerified\b/, `step 1 still reads Verified: ${text(first.html)}`);
    assert.doesNotMatch(first.cls, /\bdone\b/, "a worker-attested step was drawn done");
    assert.match(text(html), /1 of 2 passed — 1 worker-attested, not independently verified/);
    assert.doesNotMatch(text(html), /1 of 2 verified/);
    assert.match(text(second.html), /Next/, "step 2 is still where the pointer stands");
  });

  it("the work row of a worker-attested PASS is not drawn with the verified check", async () => {
    /* M25 on dae1ab6: the row's words said worker-attested while its marker
     * was drawn as verified, and no test looked at the marker. */
    const rows = workRows(await render({ objective, missionEvidence: one }));
    assert.equal(rows.length, 1, `HARNESS: expected one work row, got ${JSON.stringify(rows)}`);
    assert.match(rows[0].text, /worker-attested/, rows[0].text);
    assert.notEqual(rows[0].state, "verified", "a worker-attested PASS was drawn with the verified check");
    assert.notEqual(rows[0].state, "failed", "a PASS was drawn as failed");
  });

  it("CONTROL: the work row of a distinct-credential PASS is drawn verified", async () => {
    const ok = evidence([mission("m-1", "2026-10-01T10:00:00Z")], [independentCard("m-1")]);
    const rows = workRows(await render({ objective, missionEvidence: ok }));
    assert.equal(rows.length, 1, `HARNESS: expected one work row, got ${JSON.stringify(rows)}`);
    assert.equal(rows[0].state, "verified");
    assert.doesNotMatch(rows[0].text, /worker-attested/, rows[0].text);
  });

  it("the progress words: the pointer moved, the verified count did not", () => {
    const p = objectiveProgress(objective, one);
    assert.equal(p.verified, 0);
    assert.equal(p.text, "1 of 2 passed — 1 worker-attested, not independently verified");
  });

  it("every step passed on worker-attested PASSes is not 'every step is verified'", () => {
    const both = evidence(
      [mission("m-1", "2026-10-01T10:00:00Z"), mission("m-2", "2026-10-01T11:00:00Z")],
      [workerAttestedCard("m-1"), independentCard("m-2")],
    );
    const said = objectiveWaitingOn(objective, both);
    assert.doesNotMatch(said, /Every step is verified/, said);
    assert.match(said, /1 worker-attested/, said);
    assert.equal(objectiveProgress(objective, both).text, "2 of 2 passed — 1 worker-attested, not independently verified");
  });

  it("CONTROL: a PASS whose card says verified still reads Verified, drawn done", async () => {
    const ok = evidence([mission("m-1", "2026-10-01T10:00:00Z")], [independentCard("m-1")]);
    const html = await render({ objective, missionEvidence: ok });
    const [first] = planSteps(html);
    assert.match(text(first.html), /\bVerified\b/);
    assert.match(first.cls, /\bdone\b/);
    assert.match(text(html), /1 of 2 verified/);
    assert.equal(objectiveProgress(objective, ok).verified, 1);
  });

  it("an unplanned objective counts its worker-attested missions apart", () => {
    const unplanned = { ...objective, plan: null };
    const p = objectiveProgress(unplanned, evidence([mission("m-1", "2026-10-01T10:00:00Z")], [workerAttestedCard("m-1")]));
    assert.equal(p.verified, 0);
    assert.match(p.text, /^1 of 1 mission\(s\) passed \(1 worker-attested, not independently verified\)/);
  });
});

describe("the label beside the progress words does not say Verified over a worker-attested PASS", () => {
  /* The verifier's point 5 on dae1ab6: the values said "1 of 2 passed — 1
   * worker-attested, not independently verified", but the label above them
   * still read "Verified work" / "Verified" on three founder surfaces. The
   * observable is the label element rendered immediately before the progress
   * value. */
  const one = evidence([mission("m-1", "2026-10-01T10:00:00Z")], [workerAttestedCard("m-1")]);
  const PROGRESS = "1 of 2 passed — 1 worker-attested, not independently verified";
  const labelBefore = (html, value) => {
    const at = html.indexOf(value);
    assert.ok(at > 0, `HARNESS: the progress value was not rendered: ${text(html).slice(0, 400)}`);
    const labels = [...html.slice(0, at).matchAll(/<(dt|span)>([^<]*)<\/\1>/g)];
    assert.ok(labels.length, "HARNESS: no label element precedes the progress value");
    return labels[labels.length - 1][2];
  };

  it("the objective page's key facts", async () => {
    const label = labelBefore(await render({ objective, missionEvidence: one }), PROGRESS);
    assert.doesNotMatch(label, /verified/i, `labelled "${label}"`);
  });

  it("the objectives list", async () => {
    const html = await renderView(join(ROOT, "src/components/os/views/ObjectivesView.jsx"), {
      objectives: [objective], judgment: null, missionEvidence: one, dataLimits: null,
      onOpenObjective: () => {}, onCreateObjective: () => {}, creating: false,
    });
    const label = labelBefore(html, PROGRESS);
    assert.doesNotMatch(label, /verified/i, `labelled "${label}"`);
  });

  it("a Super Agent's outcomes", async () => {
    const html = await renderView(join(ROOT, "src/components/os/views/SuperAgentDetailView.jsx"), {
      superAgent: {
        objectives: [objective], departmentLabel: "Engineering", name: "Engineering lead", doing: "Managing",
        open: 1, owned: 1, progress: { started: false, text: "Not started" }, needsYou: 0, lastPassAt: null,
        employees: [], unresolvedAssignees: 0,
      },
      missionEvidence: one, onBack: () => {},
    });
    const label = labelBefore(html, PROGRESS);
    assert.doesNotMatch(label, /verified/i, `labelled "${label}"`);
  });
});

describe("the Twin's graded work names a worker-attested PASS", () => {
  const entry = (over) => ({
    verdict: "PASS", department_id: "engineering", department_source: "objective",
    evidence_count: 1, head_authenticated: false, ...over,
  });

  it("worker_attested, or no attestation at all, prints 'PASS · worker-attested'", () => {
    for (const attestation of ["worker_attested", null, undefined, "independent"]) {
      assert.match(verifiedLine(entry({ attestation })), /^PASS · worker-attested · /, `attestation ${JSON.stringify(attestation)}`);
    }
  });

  it("CONTROL: a distinct credential, or an authenticated head, prints a plain PASS; FAIL is untouched", () => {
    assert.match(verifiedLine(entry({ attestation: "distinct_credential" })), /^PASS · engineering/);
    assert.match(verifiedLine(entry({ head_authenticated: true })), /^PASS · engineering/);
    assert.match(verifiedLine(entry({ verdict: "FAIL", attestation: "worker_attested" })), /^FAIL · engineering/);
  });
});

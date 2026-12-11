/**
 * A PLANE STEP WITH NO STATE IS NOT QUEUED.
 *
 * The Supabase `mission_steps` table has no `state` column
 * (supabase/migrations/20260812194500_steps_and_advance.sql), and the Edge's
 * `mission_detail` selects `id, seq, kind, title, detail, payload, created_at`
 * (supabase/functions/workspace/index.ts). `settledStepCount` counts rows whose
 * `state` is done/failed/abandoned, so on every row this plane sends it counts
 * zero. Both rails then pinned row 0 as current: the employee card printed
 * "In progress · Queued · Queued" over a mission that had COMPLETED, and the
 * mission page painted its first row as the one being worked on. A finished
 * verification step labelled "Queued" says the check has not happened yet.
 *
 * THE RULE (one helper, `stepRail` in src/lib/os-ui.js, used by both views):
 *   · no row carries `state`, mission settled  → every recorded row is Complete;
 *   · no row carries `state`, mission running  → rows read "Recorded", none is
 *     In progress or Queued, and a note says per-step state is not reported;
 *   · rows that DO carry `state` (base44 Step.json) → unchanged.
 *
 * HOW THIS FILE MEASURES. Both views are compiled with vite's transformWithOxc
 * and drawn through react-dom/server, with `detail` seeded by replacing the one
 * `useState(null)` line (asserted present first, so a rename fails loudly
 * rather than drawing an empty page). The helper is imported dynamically inside
 * each test so that on a tree without it the RENDER cases still run and fail
 * on what the founder would read.
 */
import { it, before } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const EMPLOYEE = join(ROOT, "src/components/os/views/EmployeeDetailView.jsx");
const MISSION = join(ROOT, "src/components/os/views/MissionDetailView.jsx");
const OS_UI = join(ROOT, "src/lib/os-ui.js");

const DETAIL_STATE_LINE = "const [detail, setDetail] = useState(null);";
const SEEDED_STATE_LINE =
  "const [detail, setDetail] = useState(globalThis.__SEEDED_DETAIL__ ?? null);";

const RIVE_STUB = "data:text/javascript;base64," + Buffer.from(
  "export class Rive {} export const Alignment = {}; export const Fit = {}; export class Layout {}",
).toString("base64");

function seed(file, raw) {
  if (file !== EMPLOYEE && file !== MISSION) return null;
  assert.ok(raw.includes(DETAIL_STATE_LINE), `seeding anchor moved in ${file}`);
  return raw.replace(DETAIL_STATE_LINE, SEEDED_STATE_LINE);
}

async function compile(file, seen = new Map()) {
  if (seen.has(file)) return seen.get(file);
  const { transformWithOxc } = await import("vite");
  const raw = readFileSync(file, "utf8");
  const out = await transformWithOxc(seed(file, raw) ?? raw, file.split("/").pop(), {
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

function draw(Component, props, detail) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  globalThis.__SEEDED_DETAIL__ = detail;
  try {
    return renderToStaticMarkup(createElement(Component, props));
  } finally {
    delete globalThis.__SEEDED_DETAIL__;
  }
}

/* Exactly the row shape `mission_detail` sends from the Supabase plane: no
 * `state`, because the table has no such column. */
const planeRows = () => [
  { id: "s1", seq: 1, kind: "plan", title: "Plan the change", detail: null, payload: {}, created_at: "2026-10-09T10:00:00Z" },
  { id: "s2", seq: 2, kind: "file.write", title: "file.write src/login.jsx", detail: null, payload: { target: { path: "src/login.jsx" } }, created_at: "2026-10-09T10:01:00Z" },
  { id: "s3", seq: 3, kind: "verify", title: "Verify: npm test", detail: null, payload: {}, created_at: "2026-10-09T10:02:00Z" },
];

/* base44 Step.json rows, which DO carry `state`. */
const stepJsonRows = (states) => states.map((state, i) => ({
  seq: i + 1, kind: "file.write", title: `Step ${i + 1}`, state,
}));

const detailFor = (status, steps) => ({
  mission: { id: "m-1", status, title: "Add a /login page" },
  steps,
  steps_loaded: true,
  verdict: null,
});

let Employee;
let Mission;
before(async () => {
  ({ default: Employee } = await import(await compile(EMPLOYEE)));
  ({ default: Mission } = await import(await compile(MISSION)));
});

const employeeProps = (status) => ({
  agent: {
    agent_id: "ag-1", name: "Sarah", mission_id: "m-1", mission: "Add a /login page",
    status, executor_uri: "cli://claude-code",
  },
  client: null,
  workspaceId: "ws-1",
});
const missionProps = (status) => ({
  missionId: "m-1",
  missionSummary: { id: "m-1", title: "Add a /login page", status },
  client: null,
  workspaceId: "ws-1",
  onBack: () => {},
  team: [],
});

/** As react-dom/server escapes text. */
function escapeHtml(t) {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
}

/** The three hints on the employee card's rail, in order. */
function employeeHints(html) {
  const progress = html.slice(html.indexOf('class="progress"'));
  return [...progress.matchAll(/<div class="hint">([^<]*)<\/div>/g)].map((m) => m[1]);
}
/** The class list of each row on a rail. */
function railClasses(html) {
  return [...html.matchAll(/class="prog-step([^"]*)"/g)].map((m) => m[1].trim());
}

describe("the employee card's Progress rail on a plane that sends no step state", () => {
  it("a COMPLETED mission's three recorded rows read Complete — no Queued, no In progress", () => {
    const h = draw(Employee, employeeProps("completed"), detailFor("completed", planeRows()));
    assert.match(h, /class="progress"/, "HARNESS: the rail was not drawn");
    assert.equal(railClasses(h).length, 3, "HARNESS: expected three rows");
    assert.doesNotMatch(h, /Queued/);
    assert.doesNotMatch(h, /In progress/);
    assert.deepEqual(employeeHints(h), ["Complete", "Complete", "Complete"]);
    assert.deepEqual(railClasses(h), ["done", "done", "done"]);
  });

  it("a FAILED mission is settled too: its recorded rows are not waiting for anything", () => {
    const h = draw(Employee, employeeProps("failed"), detailFor("failed", planeRows()));
    assert.doesNotMatch(h, /Queued|In progress/);
  });

  it("a RUNNING mission's rows read Recorded, nothing is called current, and the gap is said", async () => {
    const { STEP_STATE_NOT_REPORTED } = await import(pathToFileURL(OS_UI).href);
    assert.equal(typeof STEP_STATE_NOT_REPORTED, "string");
    const h = draw(Employee, employeeProps("running"), detailFor("running", planeRows()));
    assert.doesNotMatch(h, /Queued|In progress/);
    assert.deepEqual(employeeHints(h), ["Recorded", "Recorded", "Recorded"]);
    assert.deepEqual(railClasses(h), ["", "", ""]);
    assert.ok(h.includes(escapeHtml(STEP_STATE_NOT_REPORTED)), "the note that per-step state is not reported is missing");
  });

  it("base44 Step.json rows that carry state keep their old reading", () => {
    const a = draw(Employee, employeeProps("running"), detailFor("running", stepJsonRows(["done", "proposed", "proposed"])));
    assert.deepEqual(employeeHints(a), ["Complete", "In progress", "Queued"]);
    const b = draw(Employee, employeeProps("completed"), detailFor("completed", stepJsonRows(["done", "done", "done"])));
    // The clamp is unchanged: the last row of a whole, all-settled list is current.
    assert.deepEqual(employeeHints(b), ["Complete", "Complete", "In progress"]);
  });
});

describe("the mission page's Progress rail on a plane that sends no step state", () => {
  it("a COMPLETED mission paints every recorded row done and none current", () => {
    const h = draw(Mission, missionProps("completed"), detailFor("completed", planeRows()));
    assert.match(h, /class="progress"/, "HARNESS: the rail was not drawn");
    assert.deepEqual(railClasses(h), ["done", "done", "done"]);
  });

  it("a RUNNING mission paints no row current and says per-step state is not reported", async () => {
    const { STEP_STATE_NOT_REPORTED } = await import(pathToFileURL(OS_UI).href);
    const h = draw(Mission, missionProps("running"), detailFor("running", planeRows()));
    assert.deepEqual(railClasses(h), ["", "", ""]);
    assert.ok(h.includes(escapeHtml(STEP_STATE_NOT_REPORTED)), "the note is missing from the mission page");
  });

  it("base44 Step.json rows that carry state keep their old reading", () => {
    const h = draw(Mission, missionProps("running"), detailFor("running", stepJsonRows(["done", "proposed", "proposed"])));
    assert.deepEqual(railClasses(h), ["done", "current", ""]);
  });
});

describe("stepRail — the one derivation both rails use", () => {
  it("both views import it, and neither computes the index from settledStepCount itself", () => {
    for (const file of [EMPLOYEE, MISSION]) {
      const src = readFileSync(file, "utf8");
      assert.match(src, /import \{[^}]*\bstepRail\b[^}]*\} from "\.\.\/\.\.\/\.\.\/lib\/os-ui\.js";/, `${file} does not import stepRail`);
      assert.match(src, /\bstepRail\(/, `${file} never calls stepRail`);
      assert.doesNotMatch(src, /settledStepCount\(/, `${file} still derives the rail index on its own`);
    }
  });

  it("no state + settled → every row Complete; no state + running → Recorded with a note", async () => {
    const { stepRail, STEP_STATE_NOT_REPORTED } = await import(pathToFileURL(OS_UI).href);
    const done = stepRail(planeRows(), { missionSettled: true });
    assert.equal(done.stepIdx, 3);
    assert.equal(done.note, null);
    assert.deepEqual([0, 1, 2].map(done.hint), ["Complete", "Complete", "Complete"]);
    const live = stepRail(planeRows(), { missionSettled: false });
    assert.equal(live.stepIdx, -1);
    assert.equal(live.note, STEP_STATE_NOT_REPORTED);
    assert.deepEqual([0, 1, 2].map(live.hint), ["Recorded", "Recorded", "Recorded"]);
  });

  it("rows carrying state: unchanged index, clamp on a whole list, unclamped on a cut one", async () => {
    const { stepRail } = await import(pathToFileURL(OS_UI).href);
    const rows = stepJsonRows(["done", "done", "done"]);
    assert.equal(stepRail(rows, { missionSettled: true }).stepIdx, 2);
    assert.equal(stepRail(rows, { missionSettled: true, cut: true }).stepIdx, 3);
    const mid = stepRail(stepJsonRows(["done", "proposed", "proposed"]), { missionSettled: false });
    assert.equal(mid.stepIdx, 1);
    assert.equal(mid.note, null);
    assert.deepEqual([0, 1, 2].map(mid.hint), ["Complete", "In progress", "Queued"]);
  });

  it("an empty or missing list marks nothing", async () => {
    const { stepRail } = await import(pathToFileURL(OS_UI).href);
    for (const rows of [[], null, undefined]) {
      const r = stepRail(rows, { missionSettled: true });
      assert.equal(r.stepIdx, -1);
      assert.equal(r.note, null);
    }
  });
});

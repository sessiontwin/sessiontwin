/**
 * EVERY VERDICT PILL SAYS WHERE A PASS WAS CHECKED.
 *
 * Founder's ruling 2026-09-23 (test/a-pass-says-where-it-was-checked.test.js):
 * the verdict behind a mission is decided on the company's own Mac, the cloud
 * records it, and a bare green PASS reads as "SessionTwin verified this". The
 * mission page got the caption on both of its pills. The employee card draws
 * the same pill from the same `verdictStateOf` and never got it, so the screen
 * a founder opens to see whether their hire's work passed still said a bare PASS.
 *
 * HOW THIS FILE MEASURES. It draws the views; it does not count source
 * matches. EmployeeDetailView and MissionDetailView are compiled with vite's
 * transformWithOxc and rendered through react-dom/server with `detail` seeded
 * (the one `useState(null)` line, asserted present first). Every pill on the
 * drawn page that reads PASS must be followed, immediately, by the caption —
 * the same string the mission page exports, imported, not copied. A FAIL pill
 * must carry no caption: the caption is about where a PASS was checked, and
 * hanging it on everything would teach the reader to skip it.
 */
import { it, before } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const EMPLOYEE = join(ROOT, "src/components/os/views/EmployeeDetailView.jsx");
const MISSION = join(ROOT, "src/components/os/views/MissionDetailView.jsx");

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

const detailWith = (verdictState) => ({
  mission: { id: "m-1", status: "completed", title: "Add a /login page" },
  steps: [],
  steps_loaded: true,
  verdict_state: verdictState,
  verdict: { passed: verdictState === "PASS", label: verdictState },
});

const employeeProps = {
  agent: {
    agent_id: "ag-1", name: "Sarah", mission_id: "m-1", mission: "Add a /login page",
    status: "completed", executor_uri: "cli://claude-code",
  },
  client: null,
  workspaceId: "ws-1",
};
const missionProps = {
  missionId: "m-1",
  missionSummary: { id: "m-1", title: "Add a /login page", status: "completed" },
  client: null,
  workspaceId: "ws-1",
  onBack: () => {},
  team: [],
};

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
}

/** Every pill on the page and the markup that immediately follows it. */
function pills(html) {
  return [...html.matchAll(/<span class="pill[^"]*">([^<]*)<\/span>/g)].map((m) => ({
    word: m[1],
    after: html.slice(m.index + m[0].length, m.index + m[0].length + 400),
  }));
}

let CAPTION;
let Employee;
let Mission;
before(async () => {
  const mission = await import(await compile(MISSION));
  Mission = mission.default;
  CAPTION = mission.PASS_WHERE_CHECKED;
  ({ default: Employee } = await import(await compile(EMPLOYEE)));
});

function assertEveryPassCaptioned(html, where, expectedPasses) {
  assert.equal(typeof CAPTION, "string", "PASS_WHERE_CHECKED is not exported");
  const caption = `<small class="verdict-where"> ${escapeHtml(CAPTION)}</small>`;
  const passes = pills(html).filter((p) => p.word === "PASS");
  assert.equal(passes.length, expectedPasses, `HARNESS: expected ${expectedPasses} PASS pill(s) on ${where}`);
  for (const p of passes) {
    assert.ok(p.after.startsWith(caption), `a PASS pill on ${where} is bare: ${p.after.slice(0, 120)}`);
  }
}

describe("a PASS pill carries its caption on every view in this territory", () => {
  it("the employee card's verdict pill says where the PASS was checked", () => {
    assertEveryPassCaptioned(draw(Employee, employeeProps, detailWith("PASS")), "the employee card", 1);
  });

  it("the mission page's two verdict pills still say it (control)", () => {
    assertEveryPassCaptioned(draw(Mission, missionProps, detailWith("PASS")), "the mission page", 2);
  });

  it("a FAIL pill carries no caption on either view", () => {
    for (const [View, props] of [[Employee, employeeProps], [Mission, missionProps]]) {
      const h = draw(View, props, detailWith("FAIL"));
      assert.ok(pills(h).some((p) => p.word === "FAIL"), "HARNESS: no FAIL pill drawn");
      assert.doesNotMatch(h, /verdict-where/);
    }
  });
});

describe("one caption, one home", () => {
  it("the employee card imports PASS_WHERE_CHECKED from the mission page rather than copying it", () => {
    const src = readFileSync(EMPLOYEE, "utf8");
    assert.match(src, /import \{[^}]*\bPASS_WHERE_CHECKED\b[^}]*\} from "\.\/MissionDetailView\.jsx";/);
  });

  it("the caption's words are written once in src/", () => {
    const needle = "SessionTwin records the result, it does not re-run it";
    const hits = [];
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(jsx?|mjs)$/.test(e.name) && readFileSync(p, "utf8").includes(needle)) hits.push(p);
      }
    };
    walk(join(ROOT, "src"));
    assert.deepEqual(hits, [MISSION]);
  });
});

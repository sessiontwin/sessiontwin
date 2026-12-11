/**
 * A WORKER-ATTESTED PASS SAYS SO BESIDE THE PILL (audit v2 2026-10-20, F4).
 *
 * The plane now stores, on every verdict row, whose credential vouches for it
 * (`verdicts.attestation`). A PASS is called verified only when the row says
 * `distinct_credential` or its ledger head is authenticated; anything else —
 * including a row with no attestation at all — is worker-attested. The two
 * screens that draw a verdict pill from `mission_detail` (the mission page,
 * twice, and the employee card) must say so beside every PASS, and must not
 * say it beside a PASS a distinct credential wrote.
 *
 * HOW THIS FILE MEASURES: it DRAWS the views, the way
 * test/every-verdict-pill-says-where-a-pass-was-checked.test.js does (vite's
 * transformWithOxc + react-dom/server, `detail` seeded at the one
 * `useState(null)` line) — it does not count source matches. The distinguishing
 * observable is the `verdict-attestation` note after a PASS pill: present for a
 * row with `attestation: "worker_attested"` or none, absent for
 * `"distinct_credential"`.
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
const { PASS_WORKER_ATTESTED } = await import(pathToFileURL(join(ROOT, "src/lib/os-presentation.js")).href);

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

/** A mission_detail payload whose verdict row PASSed, with the given attestation. */
const passDetail = (attestation) => ({
  mission: { id: "m-1", status: "completed", title: "Add a /login page" },
  steps: [],
  steps_loaded: true,
  verdict_state: "PASS",
  verdict: {
    passed: true, verdict: "PASS", label: "PASS", head_authenticated: false,
    ...(attestation === undefined ? {} : { attestation }),
  },
});

/** Every PASS pill on the page and the markup that immediately follows it. */
function passPills(html) {
  return [...html.matchAll(/<span class="pill[^"]*">PASS<\/span>/g)].map((m) =>
    html.slice(m.index + m[0].length, m.index + m[0].length + 600)
  );
}

let Employee;
let Mission;
before(async () => {
  ({ default: Mission } = await import(await compile(MISSION)));
  ({ default: Employee } = await import(await compile(EMPLOYEE)));
});

const VIEWS = [
  ["the mission page", () => Mission, missionProps, 2],
  ["the employee card", () => Employee, employeeProps, 1],
];

describe("a worker-attested PASS says so beside every PASS pill", () => {
  it("the note's words name it worker-attested and claim no checker", () => {
    assert.match(PASS_WORKER_ATTESTED, /^worker-attested\b/);
    assert.doesNotMatch(PASS_WORKER_ATTESTED, /\bverified\b|independent/i);
  });

  for (const [where, View, props, expected] of VIEWS) {
    for (const attestation of ["worker_attested", undefined]) {
      it(`${where}: a PASS whose row says ${JSON.stringify(attestation ?? "nothing")} carries the note`, () => {
        const after = passPills(draw(View(), props, passDetail(attestation)));
        assert.equal(after.length, expected, `HARNESS: expected ${expected} PASS pill(s) on ${where}`);
        for (const a of after) {
          assert.match(a, /<small class="verdict-attestation"> worker-attested/, `a PASS pill on ${where} is not marked worker-attested`);
        }
      });
    }

    it(`${where}: a PASS a distinct credential wrote carries no note (control)`, () => {
      const html = draw(View(), props, passDetail("distinct_credential"));
      assert.equal(passPills(html).length, expected, `HARNESS: expected ${expected} PASS pill(s) on ${where}`);
      assert.doesNotMatch(html, /verdict-attestation/);
    });
  }
});

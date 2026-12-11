/**
 * NOTHING KEEPS RUNNING WITHOUT A MAC.
 *
 * Overview's "What happens next" said "N missions keep running without you."
 * from the bare running count, whatever the machine layer said. On this product
 * a mission moves only while a Mac with a worker on shift claims it — so with
 * the Mac paused, unlinked or degraded, that sentence promised progress nothing
 * was making, on the screen a founder reads to learn whether the product works.
 * With the Mac's state unmeasured, it asserted a fact nobody had (§38).
 *
 * `whatHappensNext` now takes the `companyMacState` id. Operational keeps the
 * sentence (`test/finished-is-not-verified-on-the-home-screen.test.js` pins it);
 * every other state says the missions are open and what they are waiting on,
 * and an unmeasured Mac says Unknown.
 *
 * The function is lifted out of the view the way
 * `test/policies-view-memory-honesty.test.js` lifts its functions, and the view
 * itself is drawn through react-dom/server with a paused Mac so a call site
 * that forgets to pass the state goes red too.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { UNKNOWN } from "../src/lib/honest-display.js";
import { isTerminalMission } from "../src/lib/machine-claim.js";
import { companyMacState } from "../src/lib/company-mac-state.js";
import { missionHonestyWords } from "../src/lib/os-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEW = join(ROOT, "src/components/os/views/OverviewView.jsx");

function extractFn(src, name) {
  const start = src.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} is not exported from OverviewView.jsx`);
  const end = src.indexOf("\n}\n", start);
  assert.ok(end > start, `${name} has no top-level close brace`);
  return src.slice(start, end + 2).replace(/^export /, "");
}

function loadWhatHappensNext() {
  const src = readFileSync(VIEW, "utf8");
  const deps = { missionHonestyWords, isTerminalMission, companyMacState, UNKNOWN };
  const keys = Object.keys(deps);
  return new Function(...keys, `${extractFn(src, "whatHappensNext")}\nreturn whatHappensNext;`)(
    ...keys.map((k) => deps[k]),
  );
}

const PROMISE = /running without you/;

describe("whatHappensNext reads the machine before it promises progress", () => {
  it("a paused Mac: three running missions do not keep running without you", () => {
    const lines = loadWhatHappensNext()({ running: 3, runningMeasured: true, mac: "paused" });
    assert.doesNotMatch(lines.join("\n"), PROMISE);
    assert.match(lines[0], /^3 missions are open/);
    assert.match(lines[0], /until a machine is online/);
  });

  it("an unlinked Mac and a degraded Mac do not promise progress either", () => {
    const next = loadWhatHappensNext();
    for (const mac of ["not_connected", "degraded"]) {
      const lines = next({ running: 1, runningMeasured: true, mac });
      assert.doesNotMatch(lines.join("\n"), PROMISE, mac);
      assert.match(lines[0], /^1 mission is open/, mac);
    }
  });

  it("an unmeasured Mac: whether they move is Unknown", () => {
    const lines = loadWhatHappensNext()({ running: 2, runningMeasured: true, mac: "unknown" });
    assert.doesNotMatch(lines.join("\n"), PROMISE);
    assert.match(lines[0], new RegExp(UNKNOWN));
  });

  it("CONTROL: an operational Mac keeps the sentence", () => {
    const lines = loadWhatHappensNext()({ running: 2, runningMeasured: true, mac: "operational" });
    assert.equal(lines[0], "2 missions keep running without you.");
  });

  it("if_nothing clauses are still quoted after the machine line", () => {
    const lines = loadWhatHappensNext()({
      running: 2, runningMeasured: true, mac: "paused", ifNothing: ["the deploy stalls"],
    });
    assert.equal(lines[1], "If you do nothing: the deploy stalls");
  });
});

/* ── the view, drawn: the call site must hand the machine state over ───────── */

const RIVE_STUB = "data:text/javascript;base64," + Buffer.from(
  "export class Rive {} export const Alignment = {}; export const Fit = {}; export class Layout {}",
).toString("base64");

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

async function drawOverview(health) {
  const { default: OverviewView } = await import(await compile(VIEW));
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(OverviewView, {
    brief: { stats: { running: 3, completed: 0 } },
    team: [],
    missions: [],
    judgment: { items: [] },
    health,
    onOpenEmployee: () => {},
    onOpenEmployees: () => {},
  }));
}

function nextSection(html) {
  const at = html.indexOf("What happens next");
  assert.ok(at >= 0, "HARNESS: the What happens next section rendered");
  return html.slice(at, at + 600).replace(/<[^>]+>/g, " ");
}

describe("Overview, drawn: the page says what the machine allows", () => {
  it("a linked Mac with no worker on shift: the page does not say missions keep running", async () => {
    const paused = { workspace: { cli_linked: true, worker_online: false } };
    assert.equal(companyMacState(paused).id, "paused");
    const text = nextSection(await drawOverview(paused));
    assert.doesNotMatch(text, PROMISE);
    assert.match(text, /3 missions are open/);
  });

  it("an unmeasured Mac: the page says Unknown", async () => {
    const text = nextSection(await drawOverview(null));
    assert.doesNotMatch(text, PROMISE);
    assert.match(text, new RegExp(UNKNOWN));
  });

  it("CONTROL: an operational Mac still says they keep running", async () => {
    const online = {
      workspace: {
        cli_linked: true,
        worker_online: true,
        claude_code_connected: true,
        repos_registered: 1,
        watched_repos: ["acme/app"],
        work_claimable: true,
      },
    };
    assert.equal(companyMacState(online).id, "operational");
    const text = nextSection(await drawOverview(online));
    assert.match(text, /3 missions keep running without you/);
  });
});

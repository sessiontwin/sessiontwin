/**
 * AN OBJECTIVES LIST THAT WAS NOT READ IS NEITHER "null" NOR ZERO.
 *
 * Audit F20 (2026-09-29). When the objectives read fails, `workspace/index.ts`
 * deliberately sends `management.live_objectives: null` — Unknown, not zero.
 * `managementLine` interpolated it straight into its sentence, so Overview and
 * Super Agents printed "null open objectives under management.", "...so null
 * open objectives have been waiting." and "null open objectives and no tick
 * has ever reached one." — the same four-letter word the producer's own
 * comment fixed for `age_ms`. On the same page a hired lead's card, built from
 * zero objectives because the read failed, printed "Outcomes 0 open of 0":
 * measured-looking zeros about a read that did not come back.
 *
 * The sentence is the real `managementLine`; the card is the real
 * `buildSuperAgents` rendered by the real SuperAgentsView (compiled with vite's
 * transformWithOxc, rendered through react-dom/server).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { buildSuperAgents, managementLine } from "../src/lib/super-agent-presentation.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEW = join(ROOT, "src/components/os/views/SuperAgentsView.jsx");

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

const NOW = Date.now();
const UNREAD = [
  { state: "live", live_objectives: null, age_ms: 60_000, last_tick_at: new Date(NOW - 60_000).toISOString() },
  { state: "stale", live_objectives: null, age_ms: 3_600_000 },
  { state: "never", live_objectives: null, age_ms: null },
];

describe("managementLine over an objectives read that failed", () => {
  for (const m of UNREAD) {
    it(`${m.state}: never prints "null", and says the count is Unknown`, () => {
      const line = managementLine(m);
      assert.doesNotMatch(`${line.label} ${line.detail}`, /\bnull\b|\bundefined\b|\bNaN\b/, `${m.state}: "${line.detail}"`);
      assert.match(line.detail, /Unknown/, `${m.state}: "${line.detail}"`);
      assert.match(line.detail, /objectives read failed/);
    });
  }

  it("a measured count still reads as a count", () => {
    assert.match(managementLine({ ...UNREAD[0], live_objectives: 2 }).detail, /^2 open objectives under management\.$/);
    assert.match(managementLine({ ...UNREAD[2], live_objectives: 1 }).detail, /^1 open objective and no tick/);
  });
});

describe("a lead's card over an objectives read that failed", () => {
  const team = [{
    agent_id: "ag-1", name: "Maya", display_name: "Maya", hired: true,
    outcome_owner: true, leads_department_id: "social", role_title: "Social lead",
  }];

  async function page(dataLimits) {
    const mod = await import(await compile(VIEW));
    const { createElement } = require("react");
    const { renderToStaticMarkup } = require("react-dom/server");
    // os-brief-edge omits `objectives` when the read failed.
    const superAgents = buildSuperAgents({ objectives: undefined, judgment: null, team });
    assert.equal(superAgents.length, 1, "HARNESS: the hired lead gets a card");
    return renderToStaticMarkup(createElement(mod.default, {
      superAgents, unmanaged: [], management: UNREAD[0], dataLimits,
    }));
  }

  it("prints Unknown for what the lead owns, never '0 open of 0' or 'Nothing open'", async () => {
    const html = await page({ objectives_read: false });
    assert.doesNotMatch(html, /0 open of 0/, "lead card over an unread objectives list printed '0 open of 0'");
    assert.doesNotMatch(html, /Nothing open/);
    assert.match(html, /Outcomes<\/span><strong>Unknown<\/strong>/);
    assert.doesNotMatch(html, /\bnull\b/);
  });

  it("a read that came back still prints the measured zero", async () => {
    const html = await page({ objectives_read: true, objectives_loaded: 0 });
    assert.match(html, /0 open of 0/);
  });
});

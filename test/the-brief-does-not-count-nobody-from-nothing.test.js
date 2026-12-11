/**
 * AUDIT F122 — "Nobody is on this Mac." was a count taken from absent fields.
 *
 * On the Supabase plane `teamFromAgents` (supabase/functions/_shared/os-snapshot.ts)
 * builds every card with no `run_state`, no `activity` and `needs_founder: false`,
 * so `cardReportedState` is false for every card. `floorHeadline` already turns
 * that into "The floor is unknown." (its `stateReported` guard). The sub-line one
 * sentence below took a zero from the same absent fields and printed "Nobody is on
 * this Mac." — beside an operational Mac and a running mission, under a header
 * that says Running. §38: an UNKNOWN may not be promoted into a count.
 *
 * THE PROPERTY: when no hired card reported a state, the brief does not say how
 * many are on this Mac. When cards did report, it still counts them.
 *
 * It renders the real view with the real producer's cards (same technique as
 * `test/a-failed-read-is-not-a-measured-zero.test.js`). `useEffect` does not run
 * under `renderToStaticMarkup`, so nothing here reaches the network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

const dataUrlCache = new Map();

async function jsxDataUrl(file) {
  if (dataUrlCache.has(file)) return dataUrlCache.get(file);
  const { transformWithOxc } = await import(pathToFileURL(require.resolve("vite")).href);
  const out = await transformWithOxc(readFileSync(file, "utf8"), "View.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(file);
  const specs = [...out.code.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  const resolved = new Map();
  for (const spec of specs) {
    if (resolved.has(spec)) continue;
    if (!spec.startsWith(".")) {
      resolved.set(spec, pathToFileURL(require.resolve(spec)).href);
      continue;
    }
    const abs = join(dir, spec);
    resolved.set(spec, abs.endsWith(".jsx")
      ? await jsxDataUrl(abs)
      : pathToFileURL(abs).href);
  }
  const code = out.code.replace(/from\s+"([^"]+)"/g, (whole, spec) => `from "${resolved.get(spec)}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  dataUrlCache.set(file, url);
  return url;
}

async function renderBrief(props) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const mod = await import(await jsxDataUrl(join(ROOT, "src/components/os/views/DailyBriefView.jsx")));
  return renderToStaticMarkup(createElement(mod.default, props));
}

function subLine(html) {
  const m = html.match(/<p class="page-sub">([\s\S]*?)<\/p>/);
  assert.ok(m, `no page-sub rendered — this guard is measuring nothing: ${html.slice(0, 400)}`);
  return m[1];
}

function headline(html) {
  const m = html.match(/<h1 class="page-title">([\s\S]*?)<\/h1>/);
  return m ? m[1] : "";
}

/** An operational Mac: linked, online, Claude Code advertised, a watched repo. */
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

const BRIEF = { items: [], judgment: { items: [] } };

test("the plane's own cards (no run_state, no activity) do not become 'Nobody is on this machine.'", async () => {
  const { teamFromAgents } = await import(
    pathToFileURL(join(ROOT, "supabase/functions/_shared/os-snapshot.ts")).href
  );
  const team = teamFromAgents(
    [{ id: "a1", display_name: "Maya", status: "active", hire_phase: "ready" }],
    [{ id: "m1", agent_id: "a1", goal: "Ship the thing", status: "running", created_at: "2026-09-29T08:00:00Z" }],
  );
  assert.equal(team[0].hired, true, "the fixture must be a hired card, or this measures nothing");
  assert.ok(team[0].mission_id, "the fixture must carry a mission, the case the header calls Running");
  const html = await renderBrief({ brief: BRIEF, health: OPERATIONAL, team });
  const sub = subLine(html);
  assert.doesNotMatch(
    sub,
    /Nobody is on this machine/,
    `headline "${headline(html)}" beside sub "${sub}" — a zero counted from fields the card never sent`,
  );
  assert.match(sub, /unknown/i, `the sub must say the count is unknown: "${sub}"`);
});

test("cards that did report a state are still counted, so the guard is not a blanket Unknown", async () => {
  const team = [
    { id: "a1", agent_id: "a1", name: "Maya", hired: true, activity: "reading", mission_id: "m1" },
    { id: "a2", agent_id: "a2", name: "Noa", hired: true, activity: "idle" },
  ];
  const html = await renderBrief({ brief: BRIEF, health: OPERATIONAL, team });
  assert.match(subLine(html), /One is on this machine\./);
});

test("reported cards with nobody working still read 'Nobody is on this machine.'", async () => {
  const team = [{ id: "a2", agent_id: "a2", name: "Noa", hired: true, activity: "idle" }];
  const html = await renderBrief({ brief: BRIEF, health: OPERATIONAL, team });
  assert.match(subLine(html), /Nobody is on this machine\./);
});

test("an unread roster stays unknown", async () => {
  const html = await renderBrief({ brief: BRIEF, health: OPERATIONAL, team: undefined });
  assert.match(subLine(html), /Who is on this machine is unknown\./);
});

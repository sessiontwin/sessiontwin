/**
 * THE HONEST VIEWS RENDER WHAT THE PAYLOAD SAYS — measured at the component.
 *
 * QA-04 (audit 2026-11-13): honesty was guarded at the helper, never at the
 * component a founder actually reads. Two plants proved it, each with every
 * suite green:
 *
 *   · Plant 1 — `MemoryView` stops calling `memorySurface()` and always draws
 *     the empty library ("No earned memory yet"). 897/897 green across the 55
 *     files that mention memory: they test `memorySurface` (sliced out of the
 *     source with `new Function`) and grep the .jsx, so the component itself
 *     was never run.
 *   · Plant 2 — `ConnectionsView` hands `workerRowsFor` a `statusFor` that
 *     drops `last_seen_at` (`(w, e) => executionWorkerStatus(w, e && {status:
 *     e.status})`), the original "your Mac is offline" bug re-introduced at the
 *     view layer. An online worker with a fresh heartbeat reads "Paused · Work
 *     paused — this machine is offline". 152/152 green.
 *
 * So every claim below renders the REAL component through React with a given
 * payload, and asserts on the text a founder would read. No source regex, no
 * sliced helper. The rendering technique is the one
 * `test/a-failed-read-is-not-a-measured-zero.test.js` already uses: transform
 * the .jsx with vite's oxc, rewrite its imports to absolute URLs, import from a
 * data: URL, `renderToStaticMarkup`. `useEffect` does not run there, so nothing
 * reaches a network.
 *
 * THE DISTINGUISHING OBSERVABLES (rule 4):
 *   · Memory: with two loaded rows the rendered text contains both row titles
 *     and NOT "No earned memory yet". Plant 1 renders the empty library: the
 *     titles are absent and the sentence is present.
 *   · Connections: with `worker_online: true` and a `last_seen_at` ten seconds
 *     old, the machine's row reads "Operational" and contains neither "Paused"
 *     nor "offline". Plant 2 renders that same row "Paused … offline".
 *
 * THE CONTROLS: each honest-looking assertion is paired with a payload where
 * the opposite text is CORRECT (an empty library; a machine last seen 30 days
 * ago), and that text is asserted present. A "not offline" check that could
 * not see the word "offline" at all would pass hardest when it was broken.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

const dataUrlCache = new Map();

/** A .jsx file as an importable module; its own .jsx imports are transformed too. */
async function jsxDataUrl(file) {
  if (dataUrlCache.has(file)) return dataUrlCache.get(file);
  const { transformWithOxc } = await import(pathToFileURL(require.resolve("vite")).href);
  const out = await transformWithOxc(readFileSync(file, "utf8"), "View.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(file);
  /* Only module specifiers: a line that opens an import/export (or closes a
   * multi-line one). A bare `from "` would also match JSX text such as
   * MemoryView's `{" · from "}`. */
  const SPEC = /^((?:import|export)\b[^\n]*?\bfrom\s+|\}\s*from\s+|import\s+)"([^"]+)"/gm;
  const specs = [...out.code.matchAll(SPEC)].map((m) => m[2]);
  const resolved = new Map();
  for (const spec of specs) {
    if (resolved.has(spec)) continue;
    if (!spec.startsWith(".")) {
      resolved.set(spec, pathToFileURL(require.resolve(spec)).href);
      continue;
    }
    const abs = join(dir, spec);
    resolved.set(spec, abs.endsWith(".jsx") ? await jsxDataUrl(abs) : pathToFileURL(abs).href);
  }
  const code = out.code.replace(SPEC, (_whole, head, spec) => `${head}"${resolved.get(spec)}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  dataUrlCache.set(file, url);
  return url;
}

async function renderView(rel, props) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const mod = await import(await jsxDataUrl(join(ROOT, rel)));
  return renderToStaticMarkup(createElement(mod.default, props));
}

/** The words on the page, tags removed and entities for quotes/ampersands decoded. */
function textOf(html) {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/* ── Memory ──────────────────────────────────────────────────────────────── */

const MEMORY_VIEW = "src/components/os/views/MemoryView.jsx";
const EMPTY_LIBRARY = "No earned memory yet";

const MEMORY_ROWS = [
  {
    title: "Refunds under $50 are approved without asking",
    description: "Founder approved three in a row.",
    kind: "precedent",
    provenance: {
      formed_at: "2026-11-01T09:30:00Z",
      decided_by: "founder",
      source_type: "approval",
      source_id: "apr-17",
    },
  },
  {
    title: "Release notes go out on Thursdays",
    kind: "outcome",
    provenance: {
      formed_at: "2026-11-05T14:00:00Z",
      decided_by: "founder",
      source_type: "mission",
      source_id: "m-42",
    },
  },
];

describe("MemoryView, rendered: a loaded library is shown, never replaced by the empty one", () => {
  it("two loaded memories (as a prop): both titles render, the empty-library sentence does not", async () => {
    const text = textOf(await renderView(MEMORY_VIEW, { memory: MEMORY_ROWS }));
    assert.ok(text.includes("What it keeps."), `harness failure: MemoryView did not render its title. Got: ${text.slice(0, 300)}`);
    for (const row of MEMORY_ROWS) {
      assert.ok(text.includes(row.title), `the loaded memory "${row.title}" was not rendered. Got: ${text.slice(0, 600)}`);
    }
    assert.equal(
      text.includes(EMPTY_LIBRARY),
      false,
      `a library with ${MEMORY_ROWS.length} memories told the founder "${EMPTY_LIBRARY}"`,
    );
    assert.ok(text.includes("2 memories"), `the count line does not say 2 memories. Got: ${text.slice(0, 600)}`);
    assert.ok(text.includes("decided by founder"), "a row's provenance line was not rendered");
  });

  it("two loaded memories (in the snapshot, as OS.runtime mounts it): same rows, no empty library", async () => {
    const html = await renderView(MEMORY_VIEW, { snapshot: { memory: MEMORY_ROWS }, team: [] });
    const text = textOf(html);
    for (const row of MEMORY_ROWS) assert.ok(text.includes(row.title), `"${row.title}" missing from the snapshot path`);
    assert.equal(text.includes(EMPTY_LIBRARY), false, "the snapshot path drew the empty library over loaded rows");
    assert.match(html, /data-memory-state="ready"/);
  });

  it("CONTROL — an empty library that WAS read says so: the empty-library sentence and 0 memories", async () => {
    const text = textOf(await renderView(MEMORY_VIEW, { memory: [] }));
    assert.ok(text.includes(EMPTY_LIBRARY), `a measured empty library lost its sentence. Got: ${text.slice(0, 600)}`);
    assert.ok(text.includes("0 memories"), `a measured empty library lost its zero. Got: ${text.slice(0, 600)}`);
    for (const row of MEMORY_ROWS) assert.equal(text.includes(row.title), false, "an empty payload rendered an invented row");
  });

  it("CONTROL — a library that was never loaded is Unknown, not empty", async () => {
    const html = await renderView(MEMORY_VIEW, { snapshot: { brief: {} } });
    const text = textOf(html);
    assert.ok(text.includes("Unknown"), `an unloaded library did not say Unknown. Got: ${text.slice(0, 600)}`);
    assert.equal(text.includes(EMPTY_LIBRARY), false, "an unread collection was called an empty library");
    assert.equal(/\b0 memories\b/.test(text), false, "an unread collection was counted as zero");
    assert.match(html, /data-memory-state="unknown"/);
  });
});

/* ── Connections ─────────────────────────────────────────────────────────── */

const CONNECTIONS_VIEW = "src/components/os/views/ConnectionsView.jsx";
const MACHINE = "Ada's MacBook";

/** connection_health as the plane sends it for a linked, on-shift worker. */
function healthFor({ online }) {
  return {
    workspace: {
      cli_linked: true,
      worker_online: online,
      worker_stale: false,
      claude_code_connected: true,
      repos_registered: 1,
      watched_repos: ["acme/app"],
      work_claimable: true,
    },
  };
}

/** An environment row exactly as `workspace{action:"os"}` selects it — no `status` column. */
function envSeen(msAgo) {
  return {
    id: "env-1",
    machine_fingerprint: "fp-1",
    label: MACHINE,
    tools: [],
    last_seen_at: new Date(Date.now() - msAgo).toISOString(),
  };
}

/** The rendered text of the one `.conn-row` whose heading is `name`. */
function rowText(html, name) {
  const chunks = html.split('<div class="conn-row"').slice(1).map((c) => textOf("<div" + c));
  const hits = chunks.filter((t) => t.startsWith(name));
  assert.equal(hits.length, 1, `harness failure: expected one row for "${name}", found ${hits.length}. Rows: ${JSON.stringify(chunks.map((c) => c.slice(0, 80)))}`);
  return hits[0];
}

describe("ConnectionsView, rendered: an online worker with a fresh heartbeat is not called offline", () => {
  it("worker_online:true and last_seen_at 10s ago → the machine's row reads Operational, never Paused or offline", async () => {
    const html = await renderView(CONNECTIONS_VIEW, {
      health: healthFor({ online: true }),
      environments: [envSeen(10_000)],
      platform: "supabase",
      repositories: [],
    });
    const row = rowText(html, MACHINE);
    assert.ok(row.includes("Operational"), `an on-shift machine did not read Operational. Row: ${row}`);
    assert.ok(row.includes("This machine is online"), `an on-shift machine's detail does not say online. Row: ${row}`);
    assert.equal(/paused/i.test(row), false, `an online worker with a fresh heartbeat reads Paused. Row: ${row}`);
    assert.equal(/offline/i.test(row), false, `an online worker with a fresh heartbeat reads offline. Row: ${row}`);
    assert.equal(/Work paused/i.test(textOf(html)), false, "somewhere on the page an on-shift worker is called paused");
  });

  it("CONTROL — a machine last seen 30 days ago with worker_online:false reads Paused · offline", async () => {
    const html = await renderView(CONNECTIONS_VIEW, {
      health: healthFor({ online: false }),
      environments: [envSeen(30 * 24 * 60 * 60 * 1000)],
      platform: "supabase",
      repositories: [],
    });
    const row = rowText(html, MACHINE);
    assert.ok(/Paused/.test(row), `a 30-day-silent machine did not read Paused — this file cannot see the word it guards against. Row: ${row}`);
    assert.ok(/offline/i.test(row), `a 30-day-silent machine did not say offline. Row: ${row}`);
    assert.equal(row.includes("Operational"), false, `a 30-day-silent machine read Operational. Row: ${row}`);
  });

  /* THE MIXED CASES — the row's own heartbeat decides, not the workspace flag.
   * `companyMacState(health, env)` reads `online` from the environment row when
   * one is given (`fromEnvironment` → `environmentPresence(last_seen_at)`:
   * online ≤ 2 min, stale ≤ 15 min, else offline) and reads `worker_online`
   * ONLY when there is no row. The two cases above move the flag and the
   * heartbeat together, so a view that dropped the row and graded the flag
   * (`statusFor = (w) => executionWorkerStatus(w, null)`) passed both. These
   * two pull them apart, so only a view that reads the row's heartbeat passes. */
  it("MIXED — worker_online:false but this row was seen 10s ago → Operational: the row's heartbeat is read", async () => {
    const html = await renderView(CONNECTIONS_VIEW, {
      health: healthFor({ online: false }),
      environments: [envSeen(10_000)],
      platform: "supabase",
      repositories: [],
    });
    const row = rowText(html, MACHINE);
    assert.ok(row.includes("Operational"), `a machine that reported 10s ago was not Operational — its own heartbeat was ignored. Row: ${row}`);
    assert.equal(/paused|offline/i.test(row), false, `a machine that reported 10s ago reads paused/offline. Row: ${row}`);
  });

  it("MIXED — worker_online:true but this row was last seen 30 days ago → Paused · offline: the flag does not vouch for this machine", async () => {
    const html = await renderView(CONNECTIONS_VIEW, {
      health: healthFor({ online: true }),
      environments: [envSeen(30 * 24 * 60 * 60 * 1000)],
      platform: "supabase",
      repositories: [],
    });
    const row = rowText(html, MACHINE);
    assert.ok(/Paused/.test(row), `a machine silent for 30 days was not Paused — the workspace flag spoke for it. Row: ${row}`);
    assert.ok(/offline/i.test(row), `a machine silent for 30 days did not say offline. Row: ${row}`);
    assert.equal(row.includes("Operational"), false, `a machine silent for 30 days read Operational. Row: ${row}`);
  });
});

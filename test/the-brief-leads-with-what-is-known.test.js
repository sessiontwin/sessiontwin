/**
 * TRUTH-CHECK 2026-10-12, row 8 — the Brief opened on what it did not know.
 *
 * A stranger opened /os in a real browser and the first three sentences of the
 * founder's home were "The floor is unknown. 7 need you. Who is on this Mac is
 * unknown." Every word was honest (§38) and the screen still read as broken: the
 * largest type on it was the one thing the read could not say, and the measured
 * count — seven decisions waiting on them — sat in small type behind it.
 *
 * THE PROPERTY: what IS known opens the headline (who needs them, then the floor,
 * then who is on this Mac); every unknown is still said, after the knowns, and
 * is followed by its reason; when nothing is known the opening says the read came
 * back incomplete — it never invents a value and never opens with "unknown".
 *
 * Three layers, so the guard is not only on the component:
 *   1. the pure composer (src/lib/brief-headline.js): all known, some unknown,
 *      all unknown, and a cut queue read;
 *   2. the real DailyBriefView rendered with the real producer's cards — red on
 *      main, where the h1 was "The floor is unknown.";
 *   3. the built bundle (dist/assets/*.js), which is what a stranger is served —
 *      guard-the-artifact-not-the-component.
 *
 * The composer is imported dynamically inside its own tests so that, on a base
 * without the module, layers 2 and 3 still run and fail for their own reason.
 *
 * Mutations that must turn this file red: put `floorHeadline(...)` back in the h1;
 * order the facts unknown-first; drop a reason sentence; print "Nothing needs
 * you." for a cut queue read that listed nothing.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { DIST, readBuilt } from "./built-dist.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const LIB = join(ROOT, "src/lib/brief-headline.js");

const loadLib = () => import(pathToFileURL(LIB).href);

// ── 1. the composer ──────────────────────────────────────────────────────────

describe("the composer — known facts lead, unknowns follow with their reason", () => {
  it("all known: the needs-you count opens, the floor and the Mac follow, nothing says unknown", async () => {
    const { composeBriefHeadline, needsYouFact, floorFact, macFact } = await loadLib();
    const h = composeBriefHeadline([
      needsYouFact(7),
      floorFact({ text: "The floor is moving.", rosterRead: true, hiredCount: 2, stateReported: true }),
      macFact({ rosterRead: true, hiredCount: 2, anyReported: true, onMac: 1 }),
    ]);
    assert.equal(h.title, "7 need you.");
    assert.equal(h.lead, "needs_you");
    assert.equal(h.sub, "The floor is moving. One is on this machine. Elena is listening.");
    assert.deepEqual(h.unknown, []);
    assert.doesNotMatch(`${h.title} ${h.sub}`, /unknown/i);
  });

  it("some unknown (the truth-check screen): the known count leads, each unknown follows with its reason", async () => {
    const { composeBriefHeadline, needsYouFact, floorFact, macFact, NO_STATE_REPORTED } = await loadLib();
    const h = composeBriefHeadline([
      needsYouFact(7),
      floorFact({ text: "The floor is unknown.", rosterRead: true, hiredCount: 1, stateReported: false }),
      macFact({ rosterRead: true, hiredCount: 1, anyReported: false, onMac: 0 }),
    ]);
    assert.equal(h.title, "7 need you.", "the measured count must open the headline");
    assert.doesNotMatch(h.title, /unknown/i);
    assert.equal(
      h.sub,
      `The floor is unknown. Who is on this machine is unknown. ${NO_STATE_REPORTED} Elena is listening.`,
      "both unknowns are still said, and their shared cause is said once, after them",
    );
    assert.doesNotMatch(h.sub, /Nobody is on this machine/, "a zero counted from unreported cards is not a count");
  });

  it("some unknown, the other way round: an unread queue does not open; a known floor does, and the queue's reason is said", async () => {
    const { composeBriefHeadline, needsYouFact, floorFact, macFact, QUEUE_NOT_IN_READ } = await loadLib();
    const h = composeBriefHeadline([
      needsYouFact(null),
      floorFact({ text: "The floor is moving.", rosterRead: true, hiredCount: 1, stateReported: true }),
      macFact({ rosterRead: true, hiredCount: 1, anyReported: true, onMac: 1 }),
    ]);
    assert.equal(h.title, "The floor is moving.");
    assert.equal(h.lead, "floor");
    assert.equal(h.sub, `One is on this machine. How many need you is unknown. ${QUEUE_NOT_IN_READ} Elena is listening.`);
    assert.doesNotMatch(h.sub, /Nothing needs you|Inbox clear/, "an unread queue is never an all-clear");
  });

  it("all unknown: the opening says the read came back incomplete, no value is invented, every unknown carries its reason", async () => {
    const lib = await loadLib();
    const { composeBriefHeadline, needsYouFact, floorFact, macFact } = lib;
    const h = composeBriefHeadline([
      needsYouFact(null),
      floorFact({ text: "The floor is unknown.", rosterRead: false, hiredCount: 0, stateReported: false }),
      macFact({ rosterRead: false, hiredCount: 0, anyReported: false, onMac: 0 }),
    ]);
    assert.equal(h.title, lib.INCOMPLETE_TITLE);
    assert.equal(h.lead, null);
    assert.doesNotMatch(h.title, /unknown/i, "the opening words may not be an unknown");
    assert.equal(
      h.sub,
      `How many need you is unknown. ${lib.QUEUE_NOT_IN_READ} The floor is unknown. Who is on this machine is unknown. ${lib.ROSTER_UNREAD} Elena is listening.`,
    );
    assert.doesNotMatch(`${h.title} ${h.sub}`, /\d|Nothing needs you|Nobody is on this machine|not staffed/i,
      "an all-unknown read printed a value it never measured");
  });

  it("an unknown with no reason still says that none came — the slot is never silently dropped", async () => {
    const { composeBriefHeadline, NO_REASON } = await loadLib();
    const h = composeBriefHeadline([{ key: "x", known: false, text: "Something is unknown." }], { closing: null });
    assert.equal(h.title.includes("unknown"), false);
    assert.equal(h.sub, `Something is unknown. ${NO_REASON}`);
  });

  it("a cut queue read is a floor: 'At least', and a cut read that listed nothing is not an empty inbox", async () => {
    const { needsYouFact, QUEUE_CUT_EMPTY } = await loadLib();
    assert.deepEqual(needsYouFact(7, { atLeast: true }), { key: "needs_you", known: true, text: "At least 7 need you.", reason: null });
    assert.equal(needsYouFact(1, { atLeast: true }).text, "At least one needs you.");
    const cutEmpty = needsYouFact(0, { atLeast: true });
    assert.equal(cutEmpty.known, false);
    assert.equal(cutEmpty.reason, QUEUE_CUT_EMPTY);
    assert.equal(needsYouFact(0).text, "Nothing needs you.");
    assert.equal(needsYouFact(1).text, "One needs you.");
  });
});

// ── 2. the real view ─────────────────────────────────────────────────────────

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
    resolved.set(spec, abs.endsWith(".jsx") ? await jsxDataUrl(abs) : pathToFileURL(abs).href);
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

const decode = (s) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

function headline(html) {
  const m = html.match(/<h1 class="page-title">([\s\S]*?)<\/h1>/);
  assert.ok(m, `no h1 rendered — this guard is measuring nothing: ${html.slice(0, 400)}`);
  return decode(m[1]);
}

function subLine(html) {
  const m = html.match(/<p class="page-sub">([\s\S]*?)<\/p>/);
  assert.ok(m, `no page-sub rendered — this guard is measuring nothing: ${html.slice(0, 400)}`);
  return decode(m[1].replace(/<!-- -->/g, ""));
}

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

const seven = () => Array.from({ length: 7 }, (_, i) => ({ id: `j${i}`, title: `Decision ${i}`, tier: "needs_founder" }));

describe("the real Brief opens on what it knows", () => {
  it("THE TRUTH-CHECK SCREEN: 7 decisions, the plane's stateless cards — the h1 is the count, not 'The floor is unknown.'", async () => {
    const { teamFromAgents } = await import(
      pathToFileURL(join(ROOT, "supabase/functions/_shared/os-snapshot.ts")).href
    );
    const team = teamFromAgents(
      [{ id: "a1", display_name: "Maya", status: "active", hire_phase: "ready" }],
      [{ id: "m1", agent_id: "a1", goal: "Ship the thing", status: "running", created_at: "2026-09-29T08:00:00Z" }],
    );
    assert.equal(team[0].hired, true, "fixture must be a hired card");
    assert.equal(Boolean(team[0].run_state || team[0].activity), false, "fixture must be the plane's stateless card");
    const html = await renderBrief({ brief: { items: [], judgment: { items: seven() } }, health: OPERATIONAL, team });
    const h1 = headline(html);
    const sub = subLine(html);
    assert.equal(h1, "7 need you.", `the measured count must lead; the h1 was "${h1}"`);
    assert.doesNotMatch(h1, /unknown/i);
    assert.match(sub, /The floor is unknown\./, "the unknown floor must still be said");
    assert.match(sub, /Who is on this machine is unknown\./, "the unknown Mac count must still be said");
    assert.match(sub, /Who is on this machine is unknown\. No employee has reported what they are doing\./,
      "the unknowns must be followed by why they are unknown");
  });

  it("all known: the count leads and the floor and Mac follow in the sub", async () => {
    const team = [
      { id: "a1", agent_id: "a1", name: "Maya", hired: true, activity: "reading", mission_id: "m1" },
      { id: "a2", agent_id: "a2", name: "Noa", hired: true, activity: "idle" },
    ];
    const html = await renderBrief({ brief: { items: [], judgment: { items: seven().slice(0, 2) } }, health: OPERATIONAL, team });
    assert.equal(headline(html), "2 need you.");
    assert.match(subLine(html), /^The floor is moving\. One is on this machine\. Elena is listening\.$/);
  });

  it("a cut queue read prints a floor, not a count", async () => {
    const team = [{ id: "a2", agent_id: "a2", name: "Noa", hired: true, activity: "idle" }];
    const html = await renderBrief({
      brief: { items: [], judgment: { items: seven(), truncated: true } },
      health: OPERATIONAL,
      team,
    });
    assert.equal(headline(html), "At least 7 need you.");
  });

  it("all unknown: the h1 says the read came back incomplete; every unknown is in the sub with its reason; nothing is invented", async () => {
    const html = await renderBrief({ brief: { items: [] }, health: OPERATIONAL, team: undefined });
    const h1 = headline(html);
    const sub = subLine(html);
    assert.equal(h1, "This read came back incomplete.");
    assert.match(sub, /How many need you is unknown\. The decision queue was not in this read\./);
    assert.match(sub, /The floor is unknown\. Who is on this machine is unknown\. Employees could not be read\./);
    assert.doesNotMatch(`${h1} ${sub}`, /\d|Nothing needs you|Nobody is on this machine/);
  });
});

// ── 3. the artifact ──────────────────────────────────────────────────────────

describe("the built bundle ships the composer, not only the source", () => {
  it("dist/assets carries the known-first headline's sentences in the Brief's own chunk", () => {
    readBuilt("onboarding/index.html", { settled: (t) => /\/assets\/[^"]+\.js/.test(t) });
    const names = readdirSync(join(DIST, "assets")).filter((n) => n.endsWith(".js"));
    assert.ok(names.length >= 1, "dist/assets holds no JS — the scan would grade nothing");
    const chunks = names.map((n) => ({ n, text: readBuilt(`assets/${n}`) }));
    const brief = chunks.filter((c) => c.text.includes("brief-page") && c.text.includes("brief-decide"));
    assert.ok(brief.length >= 1, "no built chunk renders the Brief (brief-page / brief-decide) — this guard grades nothing");
    const needles = [
      "This read came back incomplete.",
      "The decision queue was not in this read.",
      "No employee has reported what they are doing.",
      "How many need you is unknown.",
    ];
    const carrying = brief.filter((c) => needles.every((s) => c.text.includes(s)));
    assert.ok(
      carrying.length >= 1,
      `the Brief's built chunk (${brief.map((c) => c.n).join(", ")}) does not carry the known-first composer: missing `
        + needles.filter((s) => !brief.some((c) => c.text.includes(s))).map((s) => JSON.stringify(s)).join(", "),
    );
  });
});

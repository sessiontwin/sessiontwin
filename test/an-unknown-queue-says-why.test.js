/**
 * AN UNKNOWN QUEUE SAYS WHY. §38 — the page where the user unblocks their company.
 *
 * When the plane cannot read the Needs You queue, os/brief already names the
 * cause: `judgment: { omitted: true, reason }` with reason one of
 * `approvals_table_missing`, `approvals_query_failed`, `objectives_query_failed`
 * (supabase/functions/workspace/index.ts, the `const judgment =` beside
 * `judgment_source`). Both views used to render a bare "Unknown" over that, so
 * the user saw that the queue was unreadable and never what to do about it.
 *
 * THE PROPERTY: the count stays Unknown, and one sentence beside it names the
 * cause and the remedy the plane named. A reason the view does not know is
 * still Unknown, plus "reason not recognised", never a remedy guessed for it.
 *
 * Renders the real views (same technique as
 * test/the-brief-does-not-count-nobody-from-nothing.test.js). `useEffect` does
 * not run under `renderToStaticMarkup`, so nothing here reaches the network.
 *
 * Mutation: drop the reason sentence from either view, or map an unknown code
 * to one of the three remedies, and this file goes red.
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
const VIEWS = join(ROOT, "src/components/os/views");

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

async function render(file, props) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const mod = await import(await jsxDataUrl(join(VIEWS, file)));
  return renderToStaticMarkup(createElement(mod.default, props));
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

/** The Needs You block of each view, so a match elsewhere on the page cannot pass it. */
function decisionsPanel(html) {
  const m = html.match(/<div class="panel">([\s\S]*)<\/div>\s*$/);
  assert.ok(m, `no Needs You panel rendered — this guard is measuring nothing: ${html.slice(0, 400)}`);
  return m[1];
}

function briefDecide(html) {
  const m = html.match(/<section class="section brief-decide">([\s\S]*?)<\/section>/);
  assert.ok(m, `no brief-decide section rendered — this guard is measuring nothing: ${html.slice(0, 400)}`);
  return m[1];
}

const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ").trim();

async function needsYouBlocks(judgment, extraBrief = {}) {
  const decisions = text(decisionsPanel(await render("DecisionsView.jsx", { judgment, team: [] })));
  const brief = text(briefDecide(await render("DailyBriefView.jsx", {
    brief: { items: [], judgment, ...extraBrief },
    health: OPERATIONAL,
    team: [],
  })));
  return { decisions, brief };
}

const CASES = [
  {
    reason: "approvals_table_missing",
    says: [/approvals migration/i, /not on this (company's )?plane/i],
    mustNot: [/reload/i],
  },
  {
    reason: "approvals_query_failed",
    says: [/approvals/i, /reload/i],
    mustNot: [/migration/i],
  },
  {
    reason: "objectives_query_failed",
    says: [/objective/i, /reload/i],
    mustNot: [/migration/i],
  },
];

describe("the plane named the cause; Needs You says it, and the count stays Unknown", () => {
  for (const c of CASES) {
    it(`{omitted:true, reason:'${c.reason}'} renders Unknown plus the cause and remedy, in both views`, async () => {
      const blocks = await needsYouBlocks({ omitted: true, reason: c.reason });
      for (const [view, block] of Object.entries(blocks)) {
        assert.match(block, /\bUnknown\b/, `${view}: the count must stay Unknown: "${block}"`);
        for (const re of c.says) assert.match(block, re, `${view}: no ${re} in "${block}"`);
        for (const re of c.mustNot) assert.doesNotMatch(block, re, `${view}: a remedy for another cause in "${block}"`);
        assert.doesNotMatch(block, /not recognised/i, `${view}: a known reason reported as unrecognised: "${block}"`);
        assert.doesNotMatch(block, /Nothing needs you|Inbox clear/i, `${view}: an unread queue rendered as an all-clear`);
      }
    });
  }

  it("an unrecognised reason is Unknown plus 'reason not recognised', never a guessed remedy", async () => {
    const blocks = await needsYouBlocks({ omitted: true, reason: "approvals_on_fire" });
    for (const [view, block] of Object.entries(blocks)) {
      assert.match(block, /\bUnknown\b/, `${view}: "${block}"`);
      assert.match(block, /reason not recognised/i, `${view}: "${block}"`);
      assert.doesNotMatch(block, /reload|migration/i, `${view}: a remedy guessed for a code nobody mapped: "${block}"`);
    }
  });

  it("the brief falls back to judgment_source when the judgment object carries no reason", async () => {
    const html = await render("DailyBriefView.jsx", {
      brief: { items: [], judgment_source: "approvals_table_missing" },
      health: OPERATIONAL,
      team: [],
    });
    const block = text(briefDecide(html));
    assert.match(block, /\bUnknown\b/);
    assert.match(block, /approvals migration/i, `"${block}"`);
  });

  it("judgment_source 'approvals' is the healthy source, not a reason, so it is never shown as one", async () => {
    const html = await render("DailyBriefView.jsx", {
      brief: { items: [], judgment_source: "approvals" },
      health: OPERATIONAL,
      team: [],
    });
    const block = text(briefDecide(html));
    assert.match(block, /\bUnknown\b/);
    assert.doesNotMatch(block, /reload|migration|not recognised/i, `"${block}"`);
  });

  it("a read queue is unchanged: an empty one is still an all-clear, with no reason line", async () => {
    const blocks = await needsYouBlocks({ items: [] });
    assert.match(blocks.decisions, /Nothing needs you\./);
    assert.match(blocks.brief, /Inbox clear\./);
    for (const [view, block] of Object.entries(blocks)) {
      assert.doesNotMatch(block, /\bUnknown\b|not recognised|reload|migration/i, `${view}: "${block}"`);
    }
  });
});

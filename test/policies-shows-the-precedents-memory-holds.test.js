/**
 * "NOTHING YET" OVER THREE PRECEDENTS THE USER MADE.
 *
 * Policies → "What the company has learned" chose its rows with a keyword
 * regex, /policy|precedent|auto-?approv|deploy/i, over title + description.
 * The producer that fills `snapshot.memory` on the Edge plane,
 * `organizationMemory` (supabase/functions/_shared/os-brief-edge.ts), writes a
 * precedent as
 *
 *     { type: "Precedent", title: <the question the user was asked>,
 *       description: 'You answered "approve".' }
 *
 * — none of those words. So three answered approvals rendered "Nothing yet. As
 * you approve and refuse work, precedents will appear here." over three
 * precedents the user made, and an unrelated `Outcome verified` row whose title
 * happened to say "deploy" was badged as one. A false absence and a false
 * presence on the same panel (§38).
 *
 * The row says what it is in `type`. This file feeds the view the exact rows
 * the real producers emit — not a fixture of what they are believed to emit —
 * and holds the selection to `type`.
 *
 * Mutation: restore the keyword regex → the three Edge precedents read
 * "Nothing yet" and the deploy outcome is counted → red.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { buildOrganizationMemory } from "../base44/shared/os-brief.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const VIEW = "src/components/os/views/PoliciesView.jsx";

/** THE REAL PRODUCER on the Edge plane. */
const edge = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/os-brief-edge.ts")).href
);

/** Same technique as test/a-failed-read-is-not-a-measured-zero.test.js. */
const dataUrlCache = new Map();
async function jsxDataUrl(file) {
  if (dataUrlCache.has(file)) return dataUrlCache.get(file);
  const { transformWithOxc } = await import(pathToFileURL(require.resolve("vite")).href);
  const out = await transformWithOxc(readFileSync(file, "utf8"), "View.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(file);
  /* Only real import/export specifiers: this view's own copy says "from" in
   * prose, and a bare `from "` search would rewrite a string literal. */
  const SPEC = /(^|\n)(import\s[^;]*?from\s+|import\s+|export\s[^;]*?from\s+)"([^"]+)"/g;
  const specs = [...out.code.matchAll(SPEC)].map((m) => m[3]);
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
  const code = out.code.replace(SPEC, (whole, lead, head, spec) => `${lead}${head}"${resolved.get(spec)}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  dataUrlCache.set(file, url);
  return url;
}

const mod = await import(await jsxDataUrl(join(ROOT, VIEW)));
const { learnedPrecedents } = mod;

function render(props) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(mod.default, props));
}

/* Three questions the user answered "approve". Not one of them says policy,
 * precedent, auto-approve or deploy — the words the old regex needed. */
const APPROVALS = [
  { id: "ap1", question: "Merge the README typo fix into main?", answer: "approve" },
  { id: "ap2", question: "Rename the billing settings tab?", answer: "approve" },
  { id: "ap3", question: "Reply to the support thread from Dana?", answer: "approve" },
].map((a, i) => ({
  ...a,
  answered: true,
  answered_by: "human",
  answered_by_email: "founder@example.test",
  answered_at: `2026-10-0${i + 1}T09:00:00.000Z`,
  mission_id: `m${i + 1}`,
}));

const OUTCOME = { type: "Outcome verified", title: "deploy pipeline achieved", description: "The deploy pipeline objective was verified." };

describe("the precedents organizationMemory writes are the precedents Policies shows", () => {
  const memory = edge.organizationMemory(APPROVALS, []);

  it("HARNESS: the real producer emits three Precedent rows beside its fold row", () => {
    assert.equal(memory.filter((m) => m.type === "Precedent").length, 3);
    assert.equal(memory.filter((m) => m.type === "Organization").length, 1);
    for (const m of memory.filter((r) => r.type === "Precedent")) {
      assert.doesNotMatch(`${m.title} ${m.description}`, /policy|precedent|auto-?approv|deploy/i,
        "HARNESS: the fixture must not lean on the old keywords");
    }
  });

  it("three answered approvals → ready, three rows, the questions the user was asked", () => {
    const learned = learnedPrecedents(memory);
    assert.equal(learned.loaded, true);
    assert.equal(learned.state, "ready", "three precedents read as Nothing yet");
    assert.equal(learned.rows.length, 3);
    assert.deepEqual(
      learned.rows.map((r) => r.title).sort(),
      APPROVALS.map((a) => a.question).sort(),
    );
    for (const r of learned.rows) assert.equal(r.description, 'You answered "approve".');
  });

  it("the fold row is a count of decisions, not a fourth precedent", () => {
    const learned = learnedPrecedents(memory);
    assert.ok(!learned.rows.some((r) => r.type === "Organization"));
  });

  it("a verified outcome that says 'deploy' is not a precedent", () => {
    const learned = learnedPrecedents([...memory, OUTCOME]);
    assert.equal(learned.rows.length, 3);
    assert.ok(!learned.rows.some((r) => r.title === OUTCOME.title));

    const alone = learnedPrecedents([OUTCOME]);
    assert.equal(alone.loaded, true);
    assert.equal(alone.state, "empty");
    assert.equal(alone.rows.length, 0);
  });

  it("the rendered panel lists the questions and never says Nothing yet", () => {
    const html = render({
      policies: [],
      snapshot: { memory: [...memory, OUTCOME] },
      onCreatePolicy: async () => ({}),
      onRetirePolicy: () => {},
      busy: false,
    });
    assert.doesNotMatch(html, /Nothing yet/);
    for (const a of APPROVALS) assert.ok(html.includes(a.question), a.question);
    assert.ok(!html.includes(OUTCOME.title), "the deploy outcome was badged From memory as a precedent");
    assert.match(html, /data-memory-state="ready"/);
  });
});

describe("the base44 plane's precedent rows are precedents too", () => {
  it("Policy learned / Precedent forming rows from buildOrganizationMemory are shown", () => {
    const memory = buildOrganizationMemory(APPROVALS.map((a) => ({ ...a, question: "Merge this fix into main?" })), []);
    const typed = memory.filter((m) => m.type === "Policy learned" || m.type === "Precedent forming");
    assert.ok(typed.length >= 1, "HARNESS: base44 producer emitted no precedent row");
    const learned = learnedPrecedents(memory);
    assert.equal(learned.state, "ready");
    assert.equal(learned.rows.length, typed.length);
    assert.ok(!learned.rows.some((r) => r.type === "Organization"));
  });
});

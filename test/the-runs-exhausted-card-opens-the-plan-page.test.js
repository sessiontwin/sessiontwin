/**
 * THE RUNS-EXHAUSTED CARD'S YES OPENS THE PLAN PAGE.
 *
 * When a free company spends every run, `advance` writes one payment card
 * (pattern `billing: runs_exhausted`, options approve/deny). Needs You
 * rendered its approve as a button that called `answer` — and `answer` can
 * raise nothing: every approve came back `limit_raised: false`. The one yes
 * on the billing moment was a button that did nothing.
 *
 * Now the affirmative option on THIS card is a link to /settings#plan, where
 * subscribing is the thing that restarts work. No approve answer is sent, so
 * none can come back `limit_raised: false`.
 *
 * WHY THIS RENDERS: the real `DecisionsView.jsx`, fed the real queue builder
 * (`judgmentFromApprovals` from `supabase/functions/_shared/judgment.ts`) over
 * a card row shaped like the one `advance` writes, rendered through React.
 * Assertions are on markup a founder's browser would get.
 *
 * CONTROLS, because a guard that also fires on these has distinguished
 * nothing:
 *   · the card's deny is still an answer button (Deny records "Left stopped");
 *   · an ordinary payment card with any other pattern still renders Approve as
 *     a button that answers, and links nowhere.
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

const judgment = await import(
  pathToFileURL(join(ROOT, "supabase/functions/_shared/judgment.ts")).href
);

const dataUrlCache = new Map();
/** Same technique as test/a-failed-read-is-not-a-measured-zero.test.js. */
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

async function renderDecisions(approvalRows) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const mod = await import(await jsxDataUrl(join(ROOT, "src/components/os/views/DecisionsView.jsx")));
  const queue = judgment.judgmentFromApprovals(approvalRows, []);
  return renderToStaticMarkup(createElement(mod.default, {
    judgment: queue,
    team: [],
    approving: null,
    onApprove: () => {},
    onReview: () => {},
  }));
}

const card = (over = {}) => ({
  id: "card-1",
  workspace_id: "ws-1",
  mission_id: null,
  objective_id: null,
  question: "Your company has used every run on its plan for this period.",
  options: ["approve", "deny"],
  risk: "high",
  kind: "payment",
  pattern: judgment.BILLING_EXHAUSTED_PATTERN,
  answered: false,
  ...over,
});

/** Every <a …>…</a> and <button …>…</button> in the markup, with its text. */
function controls(html) {
  const out = [];
  for (const m of html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const href = /href="([^"]*)"/.exec(m[2])?.[1] ?? null;
    out.push({ tag: m[1], href, text: m[3].replace(/<[^>]+>/g, "").trim() });
  }
  return out;
}

describe("the runs-exhausted card", () => {
  it("HARNESS — the queue builder surfaces it as one approval carrying its pattern", () => {
    const q = judgment.judgmentFromApprovals([card()], []);
    assert.equal(q.items.length, 1);
    assert.equal(q.items[0].kind, "approval");
    assert.equal(q.items[0].pattern, "billing: runs_exhausted");
  });

  it("its affirmative control is a link to /settings#plan", async () => {
    const html = await renderDecisions([card()]);
    const links = controls(html).filter((c) => c.tag === "a" && c.href === "/settings#plan");
    assert.equal(links.length, 1, `no single link to the Plan page in: ${html}`);
    assert.match(links[0].text, /Plan/, `the link does not say where it goes: ${links[0].text}`);
  });

  it("and is NOT an Approve button that sends an answer", async () => {
    const html = await renderDecisions([card()]);
    const approveButtons = controls(html).filter((c) => c.tag === "button" && /^Approve$/i.test(c.text));
    assert.equal(approveButtons.length, 0, "an Approve button still answers a card nothing can approve");
  });

  it("CONTROL — its deny is still an answer button", async () => {
    const html = await renderDecisions([card()]);
    const deny = controls(html).filter((c) => c.tag === "button" && /^Deny$/i.test(c.text));
    assert.equal(deny.length, 1, "the card's deny vanished");
  });
});

describe("CONTROL — any other payment card", () => {
  it("still renders Approve as an answer button, and links to no Plan page", async () => {
    const html = await renderDecisions([card({ pattern: "payment: something else", question: "Pay the invoice?" })]);
    const approve = controls(html).filter((c) => c.tag === "button" && /^Approve$/i.test(c.text));
    assert.equal(approve.length, 1, "an ordinary payment card lost its Approve");
    assert.equal(controls(html).filter((c) => c.href === "/settings#plan").length, 0);
  });
});

/**
 * "NOTHING HERE HAS GONE OUT" ABOVE A CARD THAT SAYS "OPEN THE POST".
 *
 * SocialView printed "Publishing needs a connected account. Nothing here has
 * gone out." whenever `accounts` held no row with status "connected" — and it
 * derived that from accounts alone. A post that went out and later lost its
 * account (disconnected, needs reconnect), or an account list the runtime never
 * managed to read (OS.runtime initialises `socialAccounts` to [] and a failed
 * read never replaces it), produced that sentence on the same screen as a
 * `status: "live"` card with a permalink and an "Open the post" button. The
 * first half may be true; the second is a false absence over present data
 * (§38) about posts under their own name.
 *
 * Whether anything went out is a fact about posts, so the sentence is derived
 * from posts: "nothing has gone out" only when no post is live or was sent.
 *
 * Mutation: derive the sentence from `connectedCount` alone again → red.
 * The existing sentence for a calendar of drafts is pinned by
 * test/social-calendar-view.test.js and stays.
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
const VIEW = "src/components/os/views/SocialView.jsx";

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

function render(props) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(mod.default, {
    now: NOW,
    lead: { display_name: "Noa", role_title: "Social lead" },
    onSchedule: async () => ({}),
    onReschedule: async () => ({}),
    ...props,
  }));
}

// Tue 2026-08-25 10:00Z; every post below sits in the week that is rendered.
const NOW = "2026-08-25T10:00:00.000Z";
const LIVE = {
  id: "p-live",
  body: "We shipped the receipt page.",
  scheduled_at: "2026-08-24T09:00:00Z",
  status: "live",
  permalink: "https://www.linkedin.com/feed/update/urn:li:activity:1",
};
const DRAFT = { id: "p-next", body: "Thursday's post.", scheduled_at: "2026-08-27T09:00:00Z", status: "scheduled" };
const SENT_UNCONFIRMED = { id: "p-unk", body: "Sent, no answer.", scheduled_at: "2026-08-24T12:00:00Z", status: "unknown" };

describe("Social does not say nothing went out over a post that did", () => {
  it("HARNESS: the live card renders its Open the post link", () => {
    const html = render({ accounts: [], posts: [LIVE] });
    assert.match(html, /Open the post/);
    assert.ok(html.includes(LIVE.permalink));
  });

  it("no connected account + one live post → 'Nothing here has gone out' is absent", () => {
    const html = render({ accounts: [], posts: [LIVE, DRAFT] });
    assert.doesNotMatch(html, /Nothing here has gone out/);
    assert.match(html, /Open the post/);
  });

  it("a live post whose account now needs reconnecting: paused, and the live post stays up", () => {
    const html = render({
      accounts: [{ network: "linkedin", status: "needs_reconnect", configured: true }],
      posts: [LIVE],
    });
    assert.doesNotMatch(html, /Nothing here has gone out/);
    assert.match(html, /paused until an account is reconnected/i);
    assert.match(html, /stays? up/i);
  });

  it("a post sent with no confirmation back is not 'nothing has gone out' either", () => {
    const html = render({ accounts: [], posts: [SENT_UNCONFIRMED] });
    assert.doesNotMatch(html, /Nothing here has gone out/);
  });

  it("no connected account + only scheduled posts → the existing sentence still renders", () => {
    const html = render({ accounts: [], posts: [DRAFT] });
    assert.match(html, /Publishing needs a connected account\. Nothing here has gone out\./);
  });

  it("no connected account + no posts → the existing sentence still renders", () => {
    const html = render({ accounts: [], posts: [] });
    assert.match(html, /Publishing needs a connected account\. Nothing here has gone out\./);
  });

  it("a connected account prints none of these sentences", () => {
    const html = render({
      accounts: [{ network: "linkedin", status: "connected", configured: true }],
      posts: [LIVE, DRAFT],
    });
    assert.doesNotMatch(html, /Nothing here has gone out/);
    assert.doesNotMatch(html, /paused until an account is reconnected/i);
  });
});

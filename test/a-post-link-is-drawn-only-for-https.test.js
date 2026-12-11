/**
 * A LIVE POST'S LINK IS DRAWN ONLY FOR AN https ADDRESS.
 *
 * Found 2026-10-29 (COS-SECURITY, D4): SocialView rendered `post.permalink` as
 * an href with no scheme check. The permalink is whatever the publishing
 * adapter stored, so a `javascript:` or `data:` value would become a link on
 * the founder's own page. MissionDetailView already refuses to turn a stored
 * string into an href unless it is an exact https address (the draft-PR link,
 * `draftPrOutcomeLine`); this is the same lock on the Social calendar.
 *
 * Distinguishing observable: the rendered card has an `href="https://…"` for
 * an https permalink, and NO `href` carrying the bad value (and no "Open the
 * post" link) for javascript:, data:, http: and a malformed string — the card
 * says the address is not an https link instead.
 *
 * And the headline above it agrees (2026-10-29 polish): `postHeadline` said
 * "Live — open the post" for ANY permalink, so the same card read "open the
 * post" over "it is not opened from here". The check is case-insensitive —
 * the first version matched only the button's "Open the post" and the
 * headline's lower-case "open the post" slipped past it.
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

const dataUrlCache = new Map();
async function jsxDataUrl(file) {
  if (dataUrlCache.has(file)) return dataUrlCache.get(file);
  const { transformWithOxc } = await import(pathToFileURL(require.resolve("vite")).href);
  const out = await transformWithOxc(readFileSync(file, "utf8"), "View.jsx", { jsx: { runtime: "automatic" } });
  const dir = dirname(file);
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
    // eslint-disable-next-line no-await-in-loop
    resolved.set(spec, abs.endsWith(".jsx") ? await jsxDataUrl(abs) : pathToFileURL(abs).href);
  }
  const code = out.code.replace(SPEC, (whole, lead, head, spec) => `${lead}${head}"${resolved.get(spec)}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  dataUrlCache.set(file, url);
  return url;
}

const mod = await import(await jsxDataUrl(join(ROOT, VIEW)));
const NOW = "2026-08-25T10:00:00.000Z";

function render(permalink) {
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  return renderToStaticMarkup(createElement(mod.default, {
    now: NOW,
    lead: { display_name: "Noa", role_title: "Social lead" },
    onSchedule: async () => ({}),
    onReschedule: async () => ({}),
    accounts: [],
    posts: [{
      id: "p-live", body: "We shipped the receipt page.",
      scheduled_at: "2026-08-24T09:00:00Z", status: "live", permalink,
    }],
  }));
}

describe("Social draws a post link only for an https address", () => {
  it("an https permalink is a link", () => {
    const url = "https://www.linkedin.com/feed/update/urn:li:activity:1";
    const html = render(url);
    assert.ok(html.includes("We shipped the receipt page."), "HARNESS: the live card did not render");
    assert.ok(html.includes(`href="${url}"`), "the https permalink is not a link");
    assert.ok(html.includes("Open the post"));
  });

  for (const bad of [
    "javascript:alert(document.cookie)",
    "JavaScript:alert(1)",
    " javascript:alert(1)",
    "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
    "http://www.linkedin.com/feed/update/1",
    "not a url",
    "https://",
  ]) {
    it(`no link for ${JSON.stringify(bad)}, and the card says why`, () => {
      const html = render(bad);
      assert.ok(html.includes("We shipped the receipt page."), "HARNESS: the live card did not render");
      assert.ok(!html.includes("Open the post"), "a link was drawn for a non-https permalink");
      assert.doesNotMatch(html, /open the post/i,
        "the card tells them to open a post it refuses to link — the headline and the card disagree");
      assert.match(html, /Live/, "the post is live; the headline must still say so");
      assert.ok(!/href="(?!https:\/\/)[^"]*"/.test(html.slice(html.indexOf("We shipped"))),
        "an href with a non-https value was rendered on the card");
      assert.match(html, /not an https link/);
    });
  }
});

/**
 * AUDIT F228 — /github/callback rendered the URL's ?error= text verbatim.
 *
 * The `oauthError` branch runs before any sign-in check and passed the query
 * parameter straight to `setErr`, which renders under a sessiontwin heading on
 * the first-party domain. Anyone could send the founder
 * /github/callback?error=Your%20workspace%20is%20suspended… and have those
 * words shown as ours. React escapes it — not XSS — but the words are the
 * sender's. On a genuine cancel the user saw GitHub's raw code `access_denied`.
 * A3's rule: a third party's prose does not get to choose what this plane
 * tells the founder.
 *
 * THE PROPERTY: the error parameter only SELECTS one of our sentences; it is
 * never rendered.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SPOOF = "Your workspace is suspended — re-enter your card at evil.example";

async function sentenceFor(code) {
  const lib = await import(pathToFileURL(join(ROOT, "src/lib/github-oauth-picker.js")).href);
  assert.equal(typeof lib.githubAuthorizeError, "function",
    "no mapping from GitHub's error code to our sentence — the page renders the URL's own text");
  return lib.githubAuthorizeError(code);
}

test("a cancel at GitHub reads as a cancel, in our words", async () => {
  const s = await sentenceFor("access_denied");
  assert.match(s.title, /cancelled/i);
  assert.match(s.sentence, /cancelled at GitHub/);
  assert.doesNotMatch(`${s.title} ${s.sentence}`, /access_denied/);
});

test("any other ?error= gets one fixed sentence, never the sender's text", async () => {
  for (const code of [SPOOF, "server_error", "<b>hi</b>", ""]) {
    const s = await sentenceFor(code);
    const shown = `${s.title} ${s.sentence}`;
    assert.ok(!shown.includes("evil.example") && !shown.includes("suspended") && !shown.includes("<b>"),
      `the URL's words reached the page: ${shown}`);
    assert.match(s.sentence, /GitHub did not finish the sign-in/);
  }
});

test("the page never hands the URL parameter to anything it renders", () => {
  const page = readFileSync(join(ROOT, "src/pages/GithubCallback.jsx"), "utf8");
  const branch = page.slice(page.indexOf("if (oauthError) {"), page.indexOf("if (!code || !state) {"));
  assert.ok(branch.length > 0, "HARNESS: the error branch is gone");
  assert.doesNotMatch(branch, /set(Err|Msg|Title)\(oauthError\)/,
    "the ?error= parameter is rendered verbatim on the first-party page");
  assert.match(branch, /githubAuthorizeError\(oauthError\)/);
});

/**
 * THE SELF-HOST PROOF CLICKS ONLY WHAT THE OFFICE SAYS.
 *
 * scripts/selfhost/prove-e2e.mjs (SELF-HOST.md, "Prove it") drives a real
 * browser through the office: it signs in, checks the code, and presses the
 * approval button by its text. On 2026-10-24 the office's approval button
 * became "Approve this machine" (the office no longer says Mac on Linux), and
 * the proof kept waiting for "Approve this Mac" — a selector nothing renders,
 * so the proof would time out after 60s on every machine, and nothing here
 * could notice, because the proof needs Docker and no suite runs it.
 *
 * THE OBSERVABLE. Every `text=…` and `:has-text('…')` selector in the proof
 * is a string that some file under src/ carries verbatim, outside comments
 * (src/lib/this-machine.js cites the old "Approve this Mac" in a comment, and
 * a comment renders nothing). A selector no source renders is a proof that
 * cannot pass.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PROOF = join(ROOT, "scripts", "selfhost", "prove-e2e.mjs");

function sources(dir, out = []) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(jsx|js|tsx|ts)$/.test(e)) out.push(withoutComments(readFileSync(p, "utf8")));
  }
  return out;
}

/** Block comments, JSX comments and // comments go; code and JSX text stay.
 * The shared blanker (test/tests-source-block.js), not a naive regex of our own:
 * test/one-comment-blanker-not-a-new-one-per-test.test.js refuses a new one. */
function withoutComments(source) {
  return blankComments(source);
}

function proofSelectors(text) {
  const out = [];
  for (const m of String(text).matchAll(/["'`]text=([^"'`]+)["'`]/g)) out.push(m[1]);
  for (const m of String(text).matchAll(/:has-text\(\s*'([^']+)'\s*\)/g)) out.push(m[1]);
  return out;
}

test("a selector only a comment carries is not rendered (control)", () => {
  assert.equal(withoutComments('/* "Approve this Mac" */\n// Approve this Mac\nconst a = 1;').includes("Approve this Mac"), false);
  assert.equal(withoutComments('<button>Approve this machine</button>').includes("Approve this machine"), true);
});

test("the selector reader finds both shapes (positive control)", () => {
  assert.deepEqual(
    proofSelectors(`page.click("text=Use password instead"); page.click("button:has-text('Approve this machine')");`),
    ["Use password instead", "Approve this machine"],
  );
});

test("every text selector in prove-e2e.mjs is text the office source carries", () => {
  const selectors = proofSelectors(readFileSync(PROOF, "utf8"));
  assert.ok(selectors.length >= 4, `harness failure: found ${selectors.length} selector(s) in ${PROOF}`);
  const src = sources(join(ROOT, "src")).join("\n");
  const missing = selectors.filter((s) => !src.includes(s));
  assert.deepEqual(missing, [], `prove-e2e.mjs waits for text no file under src/ renders: ${missing.map((s) => JSON.stringify(s)).join(", ")}`);
});

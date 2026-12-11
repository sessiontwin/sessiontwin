/**
 * A BROKEN PAGE ASSERTION STILL FAILS ON A FALLBACK BROWSER — the wire check.
 *
 * test/chromium-build.js lets the harness launch a chromium build other than
 * the one the pinned playwright expects (named FALLBACK in every run). The
 * risk that opens: a build that "launches" yet renders nothing, or a harness
 * that turns every launch into a pass, would make a fallback run a green that
 * measured nothing — the check that ceased to exist.
 *
 * So this suite runs two real browser suites as child `node --test` processes,
 * through the real harness, on whatever build this machine gives it:
 *   · GREEN asserts what the page actually renders (text and laid-out width)
 *     → exit 0, one pass;
 *   · RED is the same suite with one deliberately wrong expectation
 *     → exit non-zero, one FAILED test (not cancelled, not skipped), and the
 *     failure is the page assertion's own message.
 * Both print the BROWSER BUILD line, and it is the build this process got.
 *
 * It imports the browser harness, so it IS a browser suite: with no chromium
 * at all it is NOT MEASURED by product-check and red in its `before` hook
 * here — never a silent pass.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { launchBrowser, launchedBuild, ROOT } from "./browser-harness.js";

const HARNESS_URL = pathToFileURL(join(ROOT, "test", "browser-harness.js")).href;

const suite = (expected) => `import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { launchBrowser } from ${JSON.stringify(HARNESS_URL)};
let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });
test("the page shows what it rendered", async () => {
  const page = await browser.newPage();
  await page.setContent('<main><h1 id="who">Elena</h1><div id="box" style="width:123px;height:7px"></div></main>');
  assert.equal(await page.textContent("#who"), ${JSON.stringify(expected)}, "the heading is not what the page rendered");
  const box = await page.locator("#box").boundingBox();
  assert.equal(Math.round(box.width), 123, "the laid-out width is not what the page rendered");
});
`;

function runChild(dir, name, expected) {
  const file = join(dir, name);
  writeFileSync(file, suite(expected));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ["--test", file], { cwd: dir, env, encoding: "utf8", timeout: 120_000 });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
}

describe("a deliberately broken page assertion still fails under the build the harness chose", () => {
  let browser;
  let dir;
  let green;
  let red;
  before(async () => {
    browser = await launchBrowser(); // a HARNESS FAILURE here is this suite's NOT_MEASURED, loudly
    dir = mkdtempSync(join(tmpdir(), "fallback-wire-"));
    green = runChild(dir, "green.test.mjs", "Elena");
    red = runChild(dir, "red.test.mjs", "Not Elena");
  });
  after(async () => {
    await browser?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("this process got a named build — PINNED or FALLBACK, with a build number", () => {
    assert.ok(launchedBuild, "launchBrowser() resolved without recording which build it launched");
    assert.ok(["pinned", "fallback"].includes(launchedBuild.kind), `unexpected build kind ${launchedBuild.kind}`);
  });

  it("the correct assertion passes", () => {
    assert.equal(green.status, 0, `the green suite did not pass:\n${green.out.slice(-1500)}`);
    assert.match(green.out, /# pass 1\b/);
    assert.match(green.out, /# fail 0\b/);
  });

  it("the broken assertion FAILS — exit non-zero, one failed test, none cancelled, the page assertion's own message", () => {
    assert.notEqual(red.status, 0, "a deliberately wrong page assertion passed on this browser build");
    assert.match(red.out, /# fail 1\b/, `the red suite did not record one failure:\n${red.out.slice(-1500)}`);
    assert.match(red.out, /# cancelled 0\b/, "the red suite was cancelled, not failed — the browser never measured it");
    assert.match(red.out, /the heading is not what the page rendered/);
    assert.match(red.out, /Not Elena/);
  });

  it("both child suites printed the build they ran on, and it is the build this process got", () => {
    const kind = launchedBuild.kind.toUpperCase();
    const rev = launchedBuild.revision == null ? "UNKNOWN" : String(launchedBuild.revision);
    for (const [name, r] of [["green", green], ["red", red]]) {
      assert.match(r.out, /BROWSER BUILD: chromium (PINNED|FALLBACK) build \S+/, `${name} never named its build`);
      assert.ok(r.out.includes(`BROWSER BUILD: chromium ${kind} build ${rev} `), `${name} ran on a different build than ${kind} ${rev}`);
    }
  });
});

/**
 * THE BROWSER JOURNEY GRADED SOMEBODY ELSE'S APPLICATION AND CALLED IT OURS.
 *
 * `waitForServer` returned true for ANY status greater than zero. A 404 from an
 * unrelated server counted as "our app is up", so vite was never spawned and the
 * journey drove whatever happened to be on port 8787.
 *
 * On 2026-08-24 that was `node app/server/start.js 8787`, from a different
 * repository, run by a different Claude session on the same machine. `/os`
 * returned "not found", `.nav-item` never appeared, and the journey reported a
 * product failure. It was believed for hours — and an A/B in commit c6721f6
 * attributed it to free disk, which was at best a coincidence and at worst a
 * confound. The product was green the whole time; it passes on a free port.
 *
 * The first check made it worse rather than catching it:
 * `ck("loaded /os", /\/os/.test(page.url()))` passed, because navigating to a
 * 404 still leaves you at that URL. A test that verifies the ADDRESS rather than
 * the TENANT will grade a stranger's app and sign your name to the verdict.
 *
 * This pins the refusal: something answering that is not us is a HARNESS
 * FAILURE, named and exited, never a product verdict. Same discipline as
 * `accept.sh`, which reports a run that produced no TAP summary as a harness
 * failure rather than as a pass.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const JOURNEY = join(ROOT, "bin", "os-browser-journey.mjs");

/**
 * A server that answers, and is not us — IN ITS OWN PROCESS.
 *
 * The first draft ran it in this process and every case timed out. `spawnSync`
 * blocks the event loop, so the stranger could not answer the request the
 * journey was making, and the journey sat waiting for a server that was
 * paralysed by the test measuring it. The product was fine; the harness had
 * deadlocked itself. Worth the note: it is the same shape as the defect under
 * test — a test that misreads the thing it is standing on.
 */
function foreignServer(body, status = 404) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", `
      const { createServer } = require("node:http");
      const srv = createServer((_q, r) => {
        r.writeHead(${status}, { "content-type": "text/html" });
        r.end(${JSON.stringify(body)});
      });
      srv.listen(0, "127.0.0.1", () => console.log(srv.address().port));
    `], { stdio: ["ignore", "pipe", "ignore"] });
    const t = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("stranger never started")); }, 15_000);
    child.stdout.once("data", (d) => {
      clearTimeout(t);
      resolve({ port: Number(String(d).trim()), close: () => { try { child.kill("SIGKILL"); } catch { /* gone */ } } });
    });
  });
}

const runJourney = (port) => spawnSync("node", [JOURNEY], {
  cwd: ROOT,
  encoding: "utf8",
  timeout: 120_000,
  env: { ...process.env, OS_E2E_PORT: String(port) },
});

describe("a stranger on the port is refused, not graded", () => {
  test("it exits 2 — a harness failure, never a product verdict", async () => {
    const { close, port } = await foreignServer("not found");
    try {
      const r = runJourney(port);
      assert.equal(
        r.status, 2,
        `exit ${r.status}: a foreign server was either graded as the product, or the `
        + `refusal used a product-verdict exit code.\n${r.stdout}\n${r.stderr}`,
      );
      assert.match(r.stderr + r.stdout, /HARNESS FAILURE/);
    } finally { close(); }
  });

  test("and it names who is holding the port, not just that it is held", async () => {
    const { close, port } = await foreignServer("not found");
    try {
      const out = runJourney(port);
      const said = out.stderr + out.stdout;
      assert.match(said, /holder:/, '"in use" is not actionable; a name and a pid are');
      assert.match(said, /OS_E2E_PORT/, "the way out is not named");
    } finally { close(); }
  });

  test("a page that answers 200 but is not this app is still a stranger", async () => {
    // The status code was never the signal. The tenant is.
    const { close, port } = await foreignServer("<html><body>somebody else</body></html>", 200);
    try {
      assert.equal(runJourney(port).status, 2, "a 200 from an unrelated app was accepted as ours");
    } finally { close(); }
  });
});

describe("the check that let it through is gone", () => {
  const src = readFileSync(JOURNEY, "utf8");

  test("liveness is no longer 'any status greater than zero'", () => {
    assert.doesNotMatch(
      src, /if \(res\.status > 0\) return true;/,
      "a 404 from anyone still counts as our app being up",
    );
  });

  test("there is a marker only this app serves", () => {
    assert.match(src, /const OURS = /);
    assert.match(src, /whoIsServing/);
    // And it must actually match what this app serves.
    assert.match(readFileSync(join(ROOT, "index.html"), "utf8"), /<title>\s*sessiontwin\s*<\/title>|id="root"/);
  });

  /* The refusal used to sit BEHIND `loadPlaywright()`. On a machine whose
   * egress denies cdn.playwright.dev the install threw, the process died with
   * exit 1 — the product-verdict code — and the stranger on the port was
   * never named. The one HTTP request that decides "is this us" must come
   * before the download that decides "can we grade at all". */
  test("the stranger is refused before a browser is even installed", () => {
    const refusal = src.indexOf('if (serving === "foreign")');
    const install = src.indexOf("await loadPlaywright()");
    assert.ok(refusal > 0 && install > 0, "HARNESS: a marker this test anchors on has moved");
    assert.ok(refusal < install,
      "the browser is installed before the port is checked — a locked-down machine dies fetching Chromium and never says who was on the port");
  });

  test("a browser that cannot be installed is a harness failure, exit 2 — never exit 1", () => {
    const fn = src.slice(src.indexOf("async function loadPlaywright"), src.indexOf("async function main"));
    assert.ok(fn.length > 0, "HARNESS: loadPlaywright not found");
    assert.match(fn, /HARNESS FAILURE/);
    assert.match(fn, /process\.exit\(2\)/);
    assert.doesNotMatch(fn, /process\.exit\(1\)/, "an install failure reported as a product failure");
  });
});

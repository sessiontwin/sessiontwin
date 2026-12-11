/**
 * THE /os JOURNEY DIED ON A MISSING BROWSER AND CALLED IT A PRODUCT FAILURE.
 *
 * Measured 2026-10-08 on the gate machine, base 8f339d5: `npm run
 * e2e:os-browser` on a free port spawned vite, then asked playwright for its
 * pinned chromium (build 1187). The machine has only build 1234. Playwright
 * threw "Executable doesn't exist", nothing caught it, and the process died
 * with exit 1 — the code this journey reserves for "the product failed" —
 * printing an uncaught `browserType.launch` stack and the "npx playwright
 * install" banner. The vite it had spawned was left listening on the port
 * with no parent. The only end-to-end walk of the surface a stranger lands on
 * after signup was unmeasured, and mislabelled as measured-and-failed.
 *
 * The rule this pins (the same one every browser suite and product-check keep,
 * through test/chromium-build.js):
 *   (a) no chromium build at all is a HARNESS FAILURE — NOT_MEASURED, exit 2,
 *       no stack, no install advice that downloads anything, and the browser is
 *       asked for before vite, so nothing is left listening;
 *   (b) a run that does get a browser names the build it measured on, before
 *       any check is printed — pinned, or FALLBACK with both build numbers.
 *
 * Never triggers an install: if node_modules/playwright cannot be resolved,
 * the journey's loadPlaywright() would `npm install` it, so these cases are
 * skipped as NOT_MEASURED instead.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawn, execSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { browsersDirectory, chooseChromium, pinnedRevision } from "./chromium-build.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const JOURNEY = join(ROOT, "bin", "os-browser-journey.mjs");

function playwrightResolvable() {
  try {
    createRequire(import.meta.url).resolve(join(ROOT, "node_modules", "playwright"));
    return true;
  } catch {
    return false;
  }
}
const NO_PLAYWRIGHT = playwrightResolvable()
  ? false
  : "NOT_MEASURED: node_modules/playwright does not resolve, and running the journey would install it";

/** A port nobody is listening on right now. 19234 is never handed out. */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => (port === 19234 ? freePort().then(resolve, reject) : resolve(port)));
    });
  });
}

function listeners(port) {
  try {
    return execSync(`lsof -nP -iTCP:${port} -sTCP:LISTEN 2>/dev/null || true`, { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

/**
 * Clean up after a journey that leaked its vite (the base-commit behaviour).
 * Only a process listening on THIS test's port whose command line is this
 * repository's `vite --port <port>` is touched — something this test caused.
 */
function reapLeakedVite(port) {
  let pids = [];
  try {
    pids = execSync(`lsof -nP -t -iTCP:${port} -sTCP:LISTEN 2>/dev/null || true`, { encoding: "utf8" })
      .split(/\s+/).filter(Boolean);
  } catch { /* nothing */ }
  for (const pid of pids) {
    let cmd = "";
    try { cmd = execSync(`ps -o command= -p ${pid}`, { encoding: "utf8" }); } catch { continue; }
    if (cmd.includes(`vite --port ${port}`) && cmd.includes(ROOT)) {
      try { process.kill(Number(pid), "SIGKILL"); } catch { /* gone */ }
    }
  }
}

/** Run the journey to completion, asynchronously (a stub server may need the event loop). */
function runJourney(env, ms = 150_000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [JOURNEY], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const t = setTimeout(() => child.kill("SIGKILL"), ms);
    child.on("close", (status, signal) => {
      clearTimeout(t);
      resolve({ status, signal, out });
    });
  });
}

/** Every line that looks like a JS stack frame or an uncaught rejection. */
const STACK = /^\s+at .+\(.+:\d+:\d+\)\s*$|triggerUncaughtException/m;

describe("(a) no chromium build is NOT_MEASURED, exit 2 — never a product verdict", () => {
  test("an empty browsers directory: exit 2, labelled, no stack, no install, no server left behind",
    { skip: NO_PLAYWRIGHT, timeout: 180_000 }, async () => {
      const empty = mkdtempSync(join(tmpdir(), "no-chromium-"));
      const port = await freePort();
      try {
        assert.equal(listeners(port), "", `HARNESS: port ${port} was taken before the run`);
        const r = await runJourney({ PLAYWRIGHT_BROWSERS_PATH: empty, OS_E2E_PORT: String(port) });
        const said = r.out;
        assert.equal(r.status, 2,
          `exit ${r.status}${r.signal ? ` (${r.signal})` : ""}: a missing browser must be a harness failure (2), `
          + `never the product verdict (1)\n${said}`);
        assert.match(said, /HARNESS FAILURE — NOT_MEASURED: no chromium build/);
        assert.match(said, /no chromium build — playwright [\d.]+ expects build (\d+|UNKNOWN); none is installed/,
          "the label does not say which build was expected and where it looked");
        assert.doesNotMatch(said, /browserType\.launch/, "playwright's raw launch error leaked through");
        assert.doesNotMatch(said, STACK, "an uncaught stack is not a verdict");
        assert.doesNotMatch(said, /npm install/, "the journey tried (or told them) to npm install");
        assert.doesNotMatch(said, /playwright install/, "the journey tried (or told them) to download a browser");
        assert.doesNotMatch(said, /· start — vite/,
          "vite was spawned before the browser was asked for — an absent browser should cost nothing");
        assert.equal(listeners(port), "", `something is still listening on ${port} after the journey exited`);
      } finally {
        reapLeakedVite(port);
        rmSync(empty, { recursive: true, force: true });
      }
    });
});

/* For (b) a real chromium is needed: whatever this machine's playwright reads.
 * None at all is NOT_MEASURED here, not a pass. */
const installed = (() => {
  const choice = chooseChromium({ browsersPath: browsersDirectory({ root: ROOT }), pinned: pinnedRevision(ROOT) });
  return choice.kind !== "none";
})();
const NO_CHROMIUM = NO_PLAYWRIGHT
  || (installed ? false : "NOT_MEASURED: no chromium build is installed for this playwright");

/**
 * A stand-in for the app that answers the journey's "is this us" probe once
 * with this app's marker, then stops listening — so no vite is spawned, the
 * browser is launched for real, and the journey ends fast on a page that is
 * gone instead of walking a whole product.
 */
function oneShotMarker() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", `
      const { createServer } = require("node:http");
      const srv = createServer((_q, r) => {
        r.writeHead(200, { "content-type": "text/html", connection: "close" });
        r.end('<!doctype html><title>sessiontwin</title><div id="root"></div>');
        srv.close();
        srv.closeAllConnections?.();
      });
      srv.listen(0, "127.0.0.1", () => console.log(srv.address().port));
    `], { stdio: ["ignore", "pipe", "ignore"] });
    const t = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("stand-in never started")); }, 15_000);
    child.stdout.once("data", (d) => {
      clearTimeout(t);
      resolve({ port: Number(String(d).trim()), close: () => { try { child.kill("SIGKILL"); } catch { /* gone */ } } });
    });
  });
}

describe("(b) a run names the chromium build it measured on", () => {
  test("the build line is printed, before any check", { skip: NO_CHROMIUM, timeout: 180_000 }, async () => {
    const stub = await oneShotMarker();
    try {
      const r = await runJourney({
        OS_E2E_PORT: String(stub.port),
        OS_E2E_BASE: `http://127.0.0.1:${stub.port}`,
      });
      const said = r.out;
      const build = said.search(/· browser — chromium (PINNED|FALLBACK) build \d+/);
      assert.ok(build >= 0, `exit ${r.status}: the journey ran without naming its chromium build\n${said}`);
      for (const later of [/^\s+[✓✗] /m, /FAIL — journey threw/, /· server — /]) {
        const at = said.search(later);
        if (at >= 0) assert.ok(build < at, `${later} was printed before the build line\n${said}`);
      }
      if (/FALLBACK/.test(said.slice(build, build + 200))) {
        assert.match(said, /expects build (\d+|UNKNOWN), which is not installed/,
          "a fallback run must say which build it stood in for");
      }
      assert.doesNotMatch(said, STACK, "an uncaught stack is not a verdict");
      assert.ok(r.status === 0 || r.status === 1, `exit ${r.status}: the journey did not reach its verdict\n${said}`);
    } finally {
      stub.close();
    }
  });
});

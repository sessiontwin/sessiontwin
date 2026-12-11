/**
 * THE OS JOURNEY NAMES THE OPT-IN IT NEEDS.
 *
 * `npm run e2e:os-browser` (bin/os-browser-journey.mjs) signs in with the
 * service bearer `/__local_live` injects. Since E1 (2026-10-29) a dev server
 * serves that only when started with SESSIONTWIN_LOCAL_LIVE=1 — and the
 * journey's header still said "requires: npm run dev". Measured 2026-10-29 on
 * that header's journey, with no plane named and no opt-in: it started vite,
 * walked the SIMULATED local preview (fixture sample data) and printed
 * "ALL PASSED ... 0 not covered", exit 0 — a green for a company that is not
 * theirs. With a plane named, a signed-out /os lands on /login instead. Now it
 * refuses BY NAME, as a harness failure (exit 2):
 *
 *   · no server on the port and SESSIONTWIN_LOCAL_LIVE is not "1" here — the
 *     vite it would start inherits that, so it is not started;
 *   · a server already up that answers `/__local_live` with vite.config.js's
 *     404 "refused on this dev server".
 *
 * DISTINGUISHING OBSERVABLES (rule 4): the exit code (2, not 0/1 and not a
 * timeout), the sentence naming SESSIONTWIN_LOCAL_LIVE=1, and whether a vite
 * was started (the "· start — vite" line, and a listener on the port after).
 * POSITIVE CONTROL: a server whose `/__local_live` does NOT refuse is not
 * refused — so the refusal is a decision, not an unconditional exit.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { browsersDirectory, chooseChromium, pinnedRevision } from "./chromium-build.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const JOURNEY = join(ROOT, "bin", "os-browser-journey.mjs");

/* The refusal comes after the browser launch (an absent browser is its own,
 * earlier, NOT_MEASURED — test/an-os-journey-names-the-browser-it-measured-on).
 * So a run here needs playwright and a chromium; without them this is
 * NOT_MEASURED, not a pass. */
const NOT_MEASURED = (() => {
  try {
    createRequire(import.meta.url).resolve(join(ROOT, "node_modules", "playwright"));
  } catch {
    return "NOT_MEASURED: node_modules/playwright does not resolve, and running the journey would install it";
  }
  const choice = chooseChromium({ browsersPath: browsersDirectory({ root: ROOT }), pinned: pinnedRevision(ROOT) });
  return choice.kind === "none" ? "NOT_MEASURED: no chromium build is installed for this playwright" : false;
})();

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** true when something accepts a TCP connection on 127.0.0.1:port. */
function listening(port) {
  return new Promise((resolve) => {
    const s = connect({ port, host: "127.0.0.1" });
    s.once("connect", () => { s.destroy(); resolve(true); });
    s.once("error", () => resolve(false));
    s.setTimeout(2_000, () => { s.destroy(); resolve(false); });
  });
}

function runJourney(env, ms = 150_000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [JOURNEY], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const t = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ } }, ms);
    child.on("close", (status, signal) => {
      clearTimeout(t);
      // Anything the journey started is in its own group; nothing outside it is touched.
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
      resolve({ status, signal, out });
    });
  });
}

/**
 * A stand-in for the app on its own port: `/os` carries this app's marker,
 * `/__local_live` answers what `localLive` says. It stops listening after
 * `/__local_live` is asked, so a journey that goes on ends fast on a page
 * that is gone instead of walking a whole product.
 */
function standIn(localLive) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", `
      const { createServer } = require("node:http");
      const mode = ${JSON.stringify(localLive)};
      let asked = 0;
      const srv = createServer((q, r) => {
        const path = String(q.url).split("?")[0];
        if (path === "/__local_live") {
          asked++;
          if (mode === "refused") {
            r.writeHead(404, { "content-type": "text/plain", connection: "close" });
            r.end("/__local_live is refused on this dev server: off unless SESSIONTWIN_LOCAL_LIVE=1\\n");
          } else {
            r.writeHead(200, { "content-type": "text/html", connection: "close" });
            r.end("<!doctype html><title>Local live</title>");
          }
          srv.close(); srv.closeAllConnections?.();
          return;
        }
        r.writeHead(200, { "content-type": "text/html", connection: "close" });
        r.end('<!doctype html><title>sessiontwin</title><div id="root"></div>');
      });
      srv.listen(0, "127.0.0.1", () => console.log(srv.address().port));
    `], { stdio: ["ignore", "pipe", "ignore"] });
    const t = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("HARNESS FAILURE — stand-in never started")); }, 15_000);
    child.stdout.once("data", (d) => {
      clearTimeout(t);
      resolve({ port: Number(String(d).trim()), close: () => { try { child.kill("SIGKILL"); } catch { /* gone */ } } });
    });
  });
}

const REFUSAL = /HARNESS FAILURE — NOT_MEASURED: this journey requires SESSIONTWIN_LOCAL_LIVE=1/;

describe("e2e:os-browser names SESSIONTWIN_LOCAL_LIVE=1 as its requirement", () => {
  test("its header says SESSIONTWIN_LOCAL_LIVE=1, not a bare `npm run dev`", () => {
    const head = readFileSync(JOURNEY, "utf8").split("*/")[0];
    assert.match(head, /requires:\s*SESSIONTWIN_LOCAL_LIVE=1/, "the journey's stated requirement does not name the opt-in it needs");
    assert.doesNotMatch(head, /requires:\s*npm run dev\b/, "the journey still says a plain `npm run dev` is enough");
  });

  test("no server, opt-in absent: refused by name, exit 2, and no vite started",
    { skip: NOT_MEASURED, timeout: 180_000 }, async () => {
      const port = await freePort();
      assert.equal(await listening(port), false, `HARNESS: port ${port} was taken before the run`);
      const r = await runJourney({ OS_E2E_PORT: String(port), OS_E2E_BASE: "", SESSIONTWIN_LOCAL_LIVE: "" });
      assert.ok(/· browser — chromium/.test(r.out) || REFUSAL.test(r.out),
        `HARNESS FAILURE — the journey never got as far as its browser (exit ${r.status}${r.signal ? `, ${r.signal}` : ""}):\n${r.out.slice(-1500)}`);
      assert.equal(r.status, 2, `exit ${r.status}${r.signal ? ` (${r.signal})` : ""}: without the opt-in the journey must refuse as a harness failure\n${r.out.slice(-1500)}`);
      assert.match(r.out, REFUSAL);
      assert.doesNotMatch(r.out, /· start — vite/, "a vite was started that could only have sent the journey to /login");
      assert.equal(await listening(port), false, `something is listening on ${port} after the refusal`);
    });

  test("a server already up that refuses /__local_live: refused by name, exit 2",
    { skip: NOT_MEASURED, timeout: 180_000 }, async () => {
      const stub = await standIn("refused");
      try {
        const r = await runJourney({ OS_E2E_PORT: String(stub.port), OS_E2E_BASE: `http://127.0.0.1:${stub.port}`, SESSIONTWIN_LOCAL_LIVE: "1" });
        assert.equal(r.status, 2, `exit ${r.status}: a dev server that refuses the injection was graded\n${r.out.slice(-1500)}`);
        assert.match(r.out, REFUSAL);
        assert.match(r.out, /was not started with it: \/__local_live is refused on this dev server/, "the refusal does not quote what the server said");
      } finally {
        stub.close();
      }
    });

  test("POSITIVE CONTROL: a server whose /__local_live does not refuse is not refused", { skip: NOT_MEASURED, timeout: 180_000 }, async () => {
    const stub = await standIn("serves");
    try {
      const r = await runJourney({ OS_E2E_PORT: String(stub.port), OS_E2E_BASE: `http://127.0.0.1:${stub.port}`, SESSIONTWIN_LOCAL_LIVE: "" });
      assert.doesNotMatch(r.out, REFUSAL, "the journey refused a server that serves /__local_live — the refusal is unconditional");
      assert.match(r.out, /· server — /, `the journey did not go on to the server (exit ${r.status})\n${r.out.slice(-1500)}`);
    } finally {
      stub.close();
    }
  });
});

/**
 * A real browser against a real Vite, for the tests that measure what a
 * founder's phone actually renders. Not a test file itself (no `.test.js`),
 * so `node --test test/*.test.js` never runs it directly.
 *
 * The rules it keeps, all learned in bin/os-browser-journey.mjs:
 *
 *   · The port is free and ours. Vite is spawned on a port this harness
 *     picked by listening on 0, with `--strictPort`, and "up" means the
 *     app's own marker answered at `/os` — not any status > 0 from whoever
 *     is there.
 *   · A browser that cannot be found is a HARNESS FAILURE, thrown, so the
 *     test that needed it goes red and says why. It never resolves to a
 *     silent skip: a phone guarantee that is quietly not measured is the
 *     "check that ceased to exist" this repository keeps re-learning.
 *   · Chromium is never downloaded here. `PLAYWRIGHT_BROWSERS_PATH` is
 *     honoured when set; `/opt/pw-browsers` is used when it exists.
 *   · The pinned chromium build is launched when it is installed. When it is
 *     not, another installed chromium build is launched by explicit
 *     executablePath — and every launch PRINTS which (PINNED or FALLBACK, with
 *     both build numbers), so a fallback run is measured but never silently
 *     equal to a pinned one. The choice lives in test/chromium-build.js, the
 *     same module bin/product-check.js probes with.
 */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { launchChromium, describeBuild } from "./chromium-build.js";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OURS = /<title>\s*sessiontwin\s*<\/title>|id="root"/;

export function freePort() {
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

async function whoIsServing(url) {
  try {
    const res = await fetch(url, { redirect: "manual" });
    if (res.status <= 0) return false;
    const body = await res.text().catch(() => "");
    return OURS.test(body) ? true : "foreign";
  } catch {
    return false;
  }
}

/**
 * Spawn `vite` (dev server by default; `preview` serves dist/) and resolve
 * once it answers with this app's marker. `env` is merged over process.env —
 * `VITE_*` keys are how a test points the door at a fake backend.
 */
export async function startVite({ env = {}, mode = "dev", timeoutMs = 60_000 } = {}) {
  const port = await freePort();
  const base = `http://localhost:${port}`;
  // vite 8.4 refuses a second server in the same project while one runs
  // (`vite:command-lock`), and the browser tests run in parallel, each with its
  // own server on its own port. Every server here is this harness's own child,
  // killed by process group, so the lock guards nothing the harness needs.
  const args = mode === "preview"
    ? ["vite", "preview", "--port", String(port), "--strictPort", "--bypass-lock"]
    : ["vite", "--port", String(port), "--strictPort", "--bypass-lock"];
  // `npx` forks `sh -c vite` which forks node: killing only npx leaves two
  // orphans holding the port and the pipes, and a `node --test` process that
  // never exits. The server is its own process group, and the group is killed.
  const child = spawn("npx", args, {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
    detached: true,
  });
  const killAll = () => {
    try { process.kill(-child.pid, "SIGKILL"); } catch { /* gone */ }
    try { child.kill("SIGKILL"); } catch { /* gone */ }
    child.stdout?.destroy();
    child.stderr?.destroy();
  };
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const who = await whoIsServing(`${base}/os`);
    if (who === true) break;
    if (who === "foreign") {
      killAll();
      throw new Error(`HARNESS FAILURE — port ${port} answered and it is not this app`);
    }
    if (child.exitCode !== null) {
      throw new Error(`HARNESS FAILURE — vite exited ${child.exitCode} before it served /os:\n${log.slice(-800)}`);
    }
    await sleep(250);
  }
  if (await whoIsServing(`${base}/os`) !== true) {
    killAll();
    throw new Error(`HARNESS FAILURE — vite did not serve /os within ${timeoutMs}ms:\n${log.slice(-800)}`);
  }
  return {
    base,
    port,
    close: killAll,
    log: () => log,
  };
}

/**
 * The build the last launchBrowser() in this process ran on, as
 * test/chromium-build.js describes it: `{ kind: "pinned" | "fallback", revision,
 * pinned, ... }`. null before a launch. A suite that wants to assert on the
 * build reads it here; every launch also PRINTS it, so a fallback run can
 * never be read as a pinned one.
 */
export let launchedBuild = null;

/**
 * Playwright's chromium — the pinned build, or a named FALLBACK build when the
 * pinned one is not installed (test/chromium-build.js) — or a HARNESS FAILURE
 * that names the fix.
 */
export async function launchBrowser() {
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH && existsSync("/opt/pw-browsers")) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = "/opt/pw-browsers";
  }
  process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
  const require = createRequire(import.meta.url);
  let playwright;
  try {
    playwright = require(join(ROOT, "node_modules/playwright"));
  } catch (e) {
    throw new Error(
      "HARNESS FAILURE — playwright is not in node_modules, so nothing here was measured. "
      + "Install playwright (the version package.json pins) + chromium by hand (never inside this test). "
      + String(e?.message || e).split("\n")[0],
    );
  }
  try {
    const { browser, build } = await launchChromium(playwright, { root: ROOT });
    launchedBuild = build;
    console.log(`BROWSER BUILD: ${describeBuild(build)}`);
    return browser;
  } catch (e) {
    if (e?.build) console.log(`BROWSER BUILD: ${describeBuild(e.build)}`);
    throw new Error(
      "HARNESS FAILURE — chromium could not be launched, so nothing here was measured (NOT_MEASURED). "
      + "Set PLAYWRIGHT_BROWSERS_PATH to a directory that holds it. "
      + String(e?.message || e).split("\n")[0],
    );
  }
}

/** iPhone-class viewport. 390×844 is the audit's phone. */
export const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
export const DESKTOP = { viewport: { width: 1280, height: 900 } };

/** WCAG relative luminance → contrast ratio, from two CSS rgb()/rgba() strings. */
export function contrastRatio(fg, bg) {
  const lum = (css) => {
    const [r, g, b] = css.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const a = lum(fg);
  const b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/**
 * Evaluate in the page: the computed colour of each element matching `sel`
 * and the background actually behind it — translucent layers (the door pill
 * track is rgba(22,16,10,.043)) are composited onto the first opaque
 * ancestor rather than skipped or taken at face value. A closure-free
 * function, so `page.evaluate(COLOUR_PROBE, sel)` ships its source to the
 * browser and runs it there, not here.
 */
export const COLOUR_PROBE = (sel) => {
  const parse = (css) => {
    const m = css.match(/[\d.]+/g) || [];
    return { r: +m[0] || 0, g: +m[1] || 0, b: +m[2] || 0, a: m.length > 3 ? +m[3] : 1 };
  };
  const bg = (el) => {
    const layers = [];
    let e = el;
    while (e) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c.a > 0) layers.push(c);
      if (c.a >= 1) break;
      e = e.parentElement;
    }
    let out = { r: 255, g: 255, b: 255 };
    const body = parse(getComputedStyle(document.body).backgroundColor);
    if (body.a > 0) out = body;
    for (const l of layers.reverse()) {
      out = { r: l.r * l.a + out.r * (1 - l.a), g: l.g * l.a + out.g * (1 - l.a), b: l.b * l.a + out.b * (1 - l.a) };
    }
    return "rgb(" + Math.round(out.r) + ", " + Math.round(out.g) + ", " + Math.round(out.b) + ")";
  };
  return [...document.querySelectorAll(sel)]
    .filter((el) => el.getClientRects().length > 0)
    .map((el) => ({
      text: el.textContent.trim().slice(0, 40),
      color: getComputedStyle(el).color,
      bg: bg(el),
    }));
};

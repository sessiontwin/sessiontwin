/**
 * WHICH CHROMIUM A BROWSER SUITE RAN ON — pinned or fallback, by build number.
 *
 * Not a test file itself (no `.test.js`). One module, read by BOTH
 * test/browser-harness.js (every browser suite) and bin/product-check.js (the
 * gate's browser probe), so "the build the gate probed" and "the build the
 * suites launched" are one function and never two copies that drift.
 *
 * THE DEFECT (measured 2026-10-07). The pinned playwright (1.55.0) launches
 * only `chromium_headless_shell-1187`. This machine has
 * `chromium-1234` / `chromium_headless_shell-1234` and no 1187, so every
 * browser suite was cancelled in its `before` hook and product-check exited 3
 * NOT_MEASURED — while a verifier showed the same suites pass against 1234
 * through a PLAYWRIGHT_BROWSERS_PATH shim.
 *
 * THE RULE:
 *   · The pinned build is tried first, by playwright's own resolution (no
 *     executablePath). If it launches, the run is labelled PINNED.
 *   · Only when that launch fails because the executable is ABSENT is the
 *     browsers directory scanned for another installed chromium build; one is
 *     chosen and launched by explicit executablePath, and the run is labelled
 *     FALLBACK with both build numbers. A fallback run is measured, and it is
 *     never printed as if it were a pinned one.
 *   · No chromium at all → the absence stands, and the caller reports
 *     NOT_MEASURED (product-check exits 3). A binary that is there and crashes
 *     is not an absence: no fallback is tried and the error is rethrown.
 *   · Nothing is downloaded here, ever.
 *
 * Only the ONE browsers directory playwright itself reads is scanned
 * (PLAYWRIGHT_BROWSERS_PATH, else /opt/pw-browsers when it exists, else the
 * per-OS cache) — a build somewhere else on the disk is not "installed" for
 * this playwright, and scanning one directory keeps a test hermetic: it plants
 * its own and points PLAYWRIGHT_BROWSERS_PATH at it.
 */
import { accessSync, constants, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The words playwright uses when the binary is not on disk. */
export const ABSENT_EXECUTABLE = /Executable doesn't exist|executable doesn.t exist|ENOENT/i;

/** The browsers directory playwright reads — the same precedence its registry uses. */
export function browsersDirectory({ env = process.env, platform = process.platform, home = homedir(), root, exists = existsSync } = {}) {
  const set = env.PLAYWRIGHT_BROWSERS_PATH;
  if (set === "0") return root ? join(root, "node_modules", "playwright-core", ".local-browsers") : null;
  if (set) return set;
  if (exists("/opt/pw-browsers")) return "/opt/pw-browsers";
  if (platform === "darwin") return join(home, "Library", "Caches", "ms-playwright");
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "ms-playwright");
  return join(env.XDG_CACHE_HOME || join(home, ".cache"), "ms-playwright");
}

/**
 * The chromium-headless-shell revision the installed playwright pins, from
 * playwright-core's own browsers.json. null when it cannot be read — the
 * label then says UNKNOWN, never a guessed number.
 */
export function pinnedRevision(root) {
  for (const p of [
    join(root, "node_modules", "playwright-core", "browsers.json"),
    join(root, "node_modules", "playwright", "node_modules", "playwright-core", "browsers.json"),
  ]) {
    try {
      const { browsers } = JSON.parse(readFileSync(p, "utf8"));
      const shell = browsers.find((b) => b.name === "chromium-headless-shell");
      const full = browsers.find((b) => b.name === "chromium");
      const rev = Number((shell || full)?.revision);
      if (Number.isInteger(rev) && rev > 0) return rev;
    } catch { /* try the next location */ }
  }
  return null;
}

/** The pinned playwright's version, for the label. null when unreadable. */
export function playwrightVersion(root) {
  try { return JSON.parse(readFileSync(join(root, "node_modules", "playwright", "package.json"), "utf8")).version || null; }
  catch { return null; }
}

function isExecutableFile(p) {
  try {
    if (!statSync(p).isFile()) return false;
    if (process.platform !== "win32") accessSync(p, constants.X_OK);
    return true;
  } catch { return false; }
}

const SHELL_NAMES = ["chrome-headless-shell", "chrome-headless-shell.exe", "headless_shell", "headless_shell.exe"];
const FULL_NAMES = ["chrome", "chrome.exe"];

/**
 * The executable inside one build directory, whichever layout that build
 * used (1187: chrome-mac/headless_shell; 1234:
 * chrome-headless-shell-mac-arm64/chrome-headless-shell; full chromium: an
 * .app bundle on macOS, chrome / chrome.exe elsewhere). null when none.
 */
export function executableIn(buildDir, kind) {
  let subs;
  try { subs = readdirSync(buildDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); }
  catch { return null; }
  for (const sub of subs) {
    const names = kind === "headless-shell" ? SHELL_NAMES : FULL_NAMES;
    for (const n of names) {
      const p = join(buildDir, sub, n);
      if (isExecutableFile(p)) return p;
    }
    if (kind === "chromium") {
      let apps = [];
      try { apps = readdirSync(join(buildDir, sub)).filter((n) => n.endsWith(".app")).sort(); } catch { /* none */ }
      for (const app of apps) {
        const p = join(buildDir, sub, app, "Contents", "MacOS", app.slice(0, -4));
        if (isExecutableFile(p)) return p;
      }
    }
  }
  return null;
}

/**
 * Every COMPLETE chromium build in `dir`: playwright writes
 * INSTALLATION_COMPLETE last, so a half-unpacked download is not a build.
 */
export function installedChromiumBuilds(dir) {
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    const m = /^(chromium_headless_shell|chromium)-(\d+)$/.exec(name);
    if (!m) continue;
    const buildDir = join(dir, name);
    if (!existsSync(join(buildDir, "INSTALLATION_COMPLETE"))) continue;
    const kind = m[1] === "chromium" ? "chromium" : "headless-shell";
    const executablePath = executableIn(buildDir, kind);
    if (!executablePath) continue;
    out.push({ name, kind, revision: Number(m[2]), dir: buildDir, executablePath });
  }
  return out;
}

/**
 * PURE (over the directory it is handed): which chromium a headless launch
 * gets here.
 *
 *   { kind: "pinned",   revision, name, executablePath }  — the build playwright pins is installed
 *   { kind: "fallback", revision, name, executablePath, pinned } — it is not; this other build is
 *   { kind: "none",     pinned }                            — no complete chromium build at all
 *
 * Fallback preference: a headless shell over a full chromium (headless: true
 * runs the shell when pinned, so it is the nearer stand-in); then the nearest
 * build at or above the pinned revision (playwright speaks a protocol at
 * least that new); then the newest below it.
 */
export function chooseChromium({ browsersPath, pinned }) {
  const builds = browsersPath ? installedChromiumBuilds(browsersPath) : [];
  const exact = builds.find((b) => b.kind === "headless-shell" && b.revision === pinned);
  if (exact) return { kind: "pinned", revision: exact.revision, name: exact.name, executablePath: exact.executablePath, pinned };
  if (!builds.length) return { kind: "none", pinned };
  const p = Number.isInteger(pinned) ? pinned : 0;
  const rank = (b) => [
    b.kind === "headless-shell" ? 0 : 1,
    b.revision >= p ? 0 : 1,
    b.revision >= p ? b.revision - p : p - b.revision,
  ];
  const best = [...builds].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i];
    return a.name.localeCompare(b.name);
  })[0];
  return { kind: "fallback", revision: best.revision, name: best.name, executablePath: best.executablePath, pinned };
}

/** The one sentence every browser suite and product-check print about the build. */
export function describeBuild(build) {
  const pin = build.pinned == null ? "UNKNOWN" : String(build.pinned);
  const pw = build.playwright ? `playwright ${build.playwright}` : "playwright";
  const ver = build.browserVersion ? `, chromium ${build.browserVersion}` : "";
  if (build.kind === "pinned") {
    return `chromium PINNED build ${build.revision ?? pin} (the build ${pw} expects${ver})`;
  }
  if (build.kind === "fallback") {
    return `chromium FALLBACK build ${build.revision} (${build.name}${ver}) — ${pw} expects build ${pin}, which is not installed; `
      + `launched by explicit executablePath ${build.executablePath}. Measured on a build other than the pinned one.`;
  }
  return `no chromium build — ${pw} expects build ${pin}; none is installed${build.browsersPath ? ` in ${build.browsersPath}` : ""}`;
}

/**
 * Launch headless chromium the way every browser suite does: pinned first,
 * the scanned fallback only on an absent pinned executable. Resolves
 * `{ browser, build }`; rejects with the launch error otherwise —
 * `error.absent === true` when no chromium build could be found at all
 * (the caller's NOT_MEASURED), and `error.build` describing what was tried.
 */
export async function launchChromium(playwright, { root, env = process.env, launchOptions = { headless: true } } = {}) {
  const pinned = pinnedRevision(root);
  const meta = { pinned, playwright: playwrightVersion(root) };
  const version = (b) => { try { return typeof b?.version === "function" ? b.version() : null; } catch { return null; } };
  let pinnedError;
  try {
    const browser = await playwright.chromium.launch(launchOptions);
    return { browser, build: { ...meta, kind: "pinned", revision: pinned, browserVersion: version(browser) } };
  } catch (e) {
    pinnedError = e;
  }
  const firstLine = (e) => String(e?.message || e).split("\n")[0];
  if (!ABSENT_EXECUTABLE.test(firstLine(pinnedError))) throw pinnedError;

  const browsersPath = browsersDirectory({ env, root });
  const choice = chooseChromium({ browsersPath, pinned });
  if (choice.kind !== "fallback") {
    const err = new Error(`${firstLine(pinnedError)} — and no other chromium build is installed in ${browsersPath ?? "UNKNOWN"}`);
    err.absent = true;
    err.build = { ...meta, kind: "none", browsersPath };
    throw err;
  }
  const build = { ...meta, ...choice, browsersPath };
  try {
    const browser = await playwright.chromium.launch({ ...launchOptions, executablePath: choice.executablePath });
    return { browser, build: { ...build, browserVersion: version(browser) } };
  } catch (e) {
    const err = new Error(`pinned: ${firstLine(pinnedError)}; fallback ${choice.name}: ${firstLine(e)}`);
    err.absent = ABSENT_EXECUTABLE.test(firstLine(e));
    err.build = build;
    throw err;
  }
}

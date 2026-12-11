/**
 * A FALLBACK BROWSER IS MEASURED, AND NAMED — never silently equal to a pinned one.
 *
 * THE DEFECT (measured 2026-10-07). playwright 1.55.0 launches only
 * `chromium_headless_shell-1187`. This machine holds `chromium-1234` and
 * `chromium_headless_shell-1234`, so every browser suite was cancelled in its
 * `before` hook (29 tests in test:ci) and `npm run product-check` exited 3
 * NOT_MEASURED — while the same suites pass 62/62 on build 1234.
 *
 * THE FIX (test/chromium-build.js, shared by test/browser-harness.js and
 * bin/product-check.js): pinned first; only on an ABSENT pinned executable,
 * another installed chromium build by explicit executablePath; every launch
 * names which — PINNED or FALLBACK, with both build numbers. No chromium at
 * all stays NOT_MEASURED.
 *
 * Everything here runs on PLANTED directories and a fake playwright, so it is
 * the same on a machine with no browser, with 1187, or with 1234: it is not a
 * browser suite (it imports no browser harness) and needs no chromium.
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED:
 *   · chooseChromium ignores the pinned build when it is present → "pinned present" red
 *   · launchChromium never falls back (rethrows the absence) → "only another build" red
 *   · launchChromium falls back on ANY error, a crash included → "a crash is not an absence" red
 *   · describeBuild prints a fallback without the word FALLBACK or its build numbers → label red
 *   · product-check's probe stops using launchChromium → the seam's browserBuild is null → red
 *   · a half-unpacked build (no INSTALLATION_COMPLETE) counts as installed → "none" red
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  browsersDirectory, chooseChromium, describeBuild, installedChromiumBuilds, launchChromium, pinnedRevision,
} from "./chromium-build.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHECK = join(ROOT, "bin", "product-check.js");

const LAYOUT = {
  // the 1187 layout playwright 1.55's registry names
  shellOld: ["chrome-mac", "headless_shell"],
  // the 1234 layout actually on this machine
  shellNew: ["chrome-headless-shell-mac-arm64", "chrome-headless-shell"],
  fullApp: ["chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"],
  fullLinux: ["chrome-linux64", "chrome"],
};

/** Plant one build directory the way `playwright install` leaves it. */
function plant(dir, name, rel, { complete = true, executable = true } = {}) {
  const exe = join(dir, name, ...rel);
  mkdirSync(dirname(exe), { recursive: true });
  writeFileSync(exe, "#!/bin/sh\nexit 0\n");
  chmodSync(exe, executable ? 0o755 : 0o644);
  if (complete) writeFileSync(join(dir, name, "INSTALLATION_COMPLETE"), "");
  return exe;
}

function tmp(prefix) { return mkdtempSync(join(tmpdir(), prefix)); }

/** A root whose node_modules says which build the pinned playwright wants. */
function plantedRoot(pinned = 1187) {
  const root = tmp("chromium-root-");
  mkdirSync(join(root, "node_modules", "playwright-core"), { recursive: true });
  mkdirSync(join(root, "node_modules", "playwright"), { recursive: true });
  writeFileSync(join(root, "node_modules", "playwright-core", "browsers.json"), JSON.stringify({
    browsers: [
      { name: "chromium", revision: String(pinned) },
      { name: "chromium-headless-shell", revision: String(pinned) },
    ],
  }));
  writeFileSync(join(root, "node_modules", "playwright", "package.json"), '{"version":"1.55.0"}\n');
  return root;
}

/** A fake playwright: absent unless `exists(opts)` says the binary is there. */
function fakePlaywright({ pinnedThrows = "browserType.launch: Executable doesn't exist at /x/chromium_headless_shell-1187/chrome-mac/headless_shell", fallbackThrows = null } = {}) {
  const calls = [];
  return {
    calls,
    chromium: {
      async launch(opts = {}) {
        calls.push(opts);
        if (!opts.executablePath && pinnedThrows) throw new Error(pinnedThrows);
        if (opts.executablePath && fallbackThrows) throw new Error(fallbackThrows);
        return { version: () => "151.0.0.0", async close() {} };
      },
    },
  };
}

describe("chooseChromium — the selection, as a pure function over planted directories", () => {
  it("pinned present → PINNED, even with a newer build beside it", () => {
    const dir = tmp("pw-browsers-");
    try {
      const exe = plant(dir, "chromium_headless_shell-1187", LAYOUT.shellOld);
      plant(dir, "chromium_headless_shell-1234", LAYOUT.shellNew);
      plant(dir, "chromium-1234", LAYOUT.fullApp);
      const c = chooseChromium({ browsersPath: dir, pinned: 1187 });
      assert.equal(c.kind, "pinned");
      assert.equal(c.revision, 1187);
      assert.equal(c.executablePath, exe);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("only another build (this machine's shape: 1234 shell + 1234 full) → FALLBACK to the 1234 headless shell", () => {
    const dir = tmp("pw-browsers-");
    try {
      const shell = plant(dir, "chromium_headless_shell-1234", LAYOUT.shellNew);
      plant(dir, "chromium-1234", LAYOUT.fullApp);
      plant(dir, "ffmpeg-1011", ["ffmpeg-mac"]);
      const c = chooseChromium({ browsersPath: dir, pinned: 1187 });
      assert.equal(c.kind, "fallback");
      assert.equal(c.revision, 1234);
      assert.equal(c.name, "chromium_headless_shell-1234");
      assert.equal(c.executablePath, shell);
      assert.equal(c.pinned, 1187);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("only a full chromium build → FALLBACK to it, through its .app bundle or chrome binary", () => {
    for (const layout of [LAYOUT.fullApp, LAYOUT.fullLinux]) {
      const dir = tmp("pw-browsers-");
      try {
        const exe = plant(dir, "chromium-1234", layout);
        const c = chooseChromium({ browsersPath: dir, pinned: 1187 });
        assert.equal(c.kind, "fallback");
        assert.equal(c.executablePath, exe);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });

  it("a full chromium of the PINNED revision is still a fallback — a headless launch runs the shell, not it", () => {
    const dir = tmp("pw-browsers-");
    try {
      plant(dir, "chromium-1187", LAYOUT.fullApp);
      const c = chooseChromium({ browsersPath: dir, pinned: 1187 });
      assert.equal(c.kind, "fallback");
      assert.equal(c.name, "chromium-1187");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("several other builds → the nearest at or above the pinned one; else the newest below", () => {
    const dir = tmp("pw-browsers-");
    try {
      plant(dir, "chromium_headless_shell-1100", LAYOUT.shellOld);
      plant(dir, "chromium_headless_shell-1300", LAYOUT.shellNew);
      plant(dir, "chromium_headless_shell-1234", LAYOUT.shellNew);
      assert.equal(chooseChromium({ browsersPath: dir, pinned: 1187 }).revision, 1234);
      assert.equal(chooseChromium({ browsersPath: dir, pinned: 1400 }).revision, 1300);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("none → NONE: a missing directory, an empty one, a half-unpacked build, a non-executable file, other browsers", () => {
    assert.equal(chooseChromium({ browsersPath: join(tmpdir(), "no-such-browsers-dir-" + process.pid), pinned: 1187 }).kind, "none");
    assert.equal(chooseChromium({ browsersPath: null, pinned: 1187 }).kind, "none");
    const dir = tmp("pw-browsers-");
    try {
      assert.equal(chooseChromium({ browsersPath: dir, pinned: 1187 }).kind, "none");
      plant(dir, "chromium_headless_shell-1234", LAYOUT.shellNew, { complete: false });
      plant(dir, "chromium-1234", LAYOUT.fullApp, { executable: false });
      plant(dir, "firefox-1490", ["firefox", "Nightly.app", "Contents", "MacOS", "firefox"]);
      plant(dir, "webkit-2203", ["pw_run.sh"]);
      assert.deepEqual(installedChromiumBuilds(dir), []);
      const c = chooseChromium({ browsersPath: dir, pinned: 1187 });
      assert.equal(c.kind, "none");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("browsersDirectory — the one directory playwright itself reads", () => {
  const never = () => false;
  it("PLAYWRIGHT_BROWSERS_PATH wins; \"0\" means playwright-core's .local-browsers", () => {
    assert.equal(browsersDirectory({ env: { PLAYWRIGHT_BROWSERS_PATH: "/p" }, exists: never }), "/p");
    assert.equal(browsersDirectory({ env: { PLAYWRIGHT_BROWSERS_PATH: "0" }, root: "/r", exists: never }),
      join("/r", "node_modules", "playwright-core", ".local-browsers"));
  });
  it("/opt/pw-browsers when it exists, else the per-OS cache", () => {
    assert.equal(browsersDirectory({ env: {}, exists: (p) => p === "/opt/pw-browsers" }), "/opt/pw-browsers");
    assert.equal(browsersDirectory({ env: {}, platform: "darwin", home: "/h", exists: never }), join("/h", "Library", "Caches", "ms-playwright"));
    assert.equal(browsersDirectory({ env: {}, platform: "linux", home: "/h", exists: never }), join("/h", ".cache", "ms-playwright"));
    assert.equal(browsersDirectory({ env: { XDG_CACHE_HOME: "/x" }, platform: "linux", home: "/h", exists: never }), join("/x", "ms-playwright"));
  });
  it("the pinned revision is read from playwright-core's browsers.json, and is null — UNKNOWN — when it cannot be", () => {
    const root = plantedRoot(1187);
    try {
      assert.equal(pinnedRevision(root), 1187);
      assert.equal(pinnedRevision(join(root, "nowhere")), null);
    } finally { rmSync(root, { recursive: true, force: true }); }
    const at = pinnedRevision(ROOT);
    assert.ok(at === null || Number.isInteger(at), "this tree's pinned revision is neither a build number nor null");
  });
});

describe("launchChromium — pinned first, the fallback only on an absent pinned executable", () => {
  it("pinned launches → PINNED, one launch, no executablePath", async () => {
    const root = plantedRoot(1187);
    const pw = fakePlaywright({ pinnedThrows: null });
    try {
      const { build } = await launchChromium(pw, { root, env: { PLAYWRIGHT_BROWSERS_PATH: join(root, "none") } });
      assert.equal(build.kind, "pinned");
      assert.equal(build.revision, 1187);
      assert.equal(pw.calls.length, 1);
      assert.equal(pw.calls[0].executablePath, undefined);
      assert.match(describeBuild(build), /^chromium PINNED build 1187 /);
      assert.doesNotMatch(describeBuild(build), /FALLBACK/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("pinned absent, another build installed → FALLBACK by explicit executablePath, labelled with both numbers", async () => {
    const root = plantedRoot(1187);
    const dir = join(root, "browsers");
    const exe = plant(dir, "chromium_headless_shell-1234", LAYOUT.shellNew);
    const pw = fakePlaywright();
    try {
      const { build } = await launchChromium(pw, { root, env: { PLAYWRIGHT_BROWSERS_PATH: dir } });
      assert.equal(pw.calls.length, 2);
      assert.equal(pw.calls[0].executablePath, undefined, "the pinned build was not tried first");
      assert.equal(pw.calls[1].executablePath, exe);
      assert.equal(pw.calls[1].headless, true);
      assert.equal(build.kind, "fallback");
      assert.equal(build.revision, 1234);
      const label = describeBuild(build);
      assert.match(label, /^chromium FALLBACK build 1234 /);
      assert.match(label, /expects build 1187/);
      assert.match(label, /playwright 1\.55\.0/);
      assert.ok(label.includes(exe), "the label does not name the binary that ran");
      assert.doesNotMatch(label, /PINNED/, "a fallback run is labelled as if it were pinned");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("pinned absent, no chromium at all → rejected as ABSENT (the caller's NOT_MEASURED)", async () => {
    const root = plantedRoot(1187);
    const dir = join(root, "browsers");
    mkdirSync(dir);
    plant(dir, "firefox-1490", ["firefox", "firefox"]);
    const pw = fakePlaywright();
    try {
      await assert.rejects(launchChromium(pw, { root, env: { PLAYWRIGHT_BROWSERS_PATH: dir } }), (e) => {
        assert.equal(e.absent, true);
        assert.equal(e.build.kind, "none");
        assert.match(describeBuild(e.build), /^no chromium build — playwright 1\.55\.0 expects build 1187/);
        return true;
      });
      assert.equal(pw.calls.length, 1, "something was launched with no chromium installed");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("a crash is not an absence → the pinned error is rethrown, no fallback is tried", async () => {
    const root = plantedRoot(1187);
    const dir = join(root, "browsers");
    plant(dir, "chromium_headless_shell-1234", LAYOUT.shellNew);
    const pw = fakePlaywright({ pinnedThrows: "browserType.launch: Target crashed" });
    try {
      await assert.rejects(launchChromium(pw, { root, env: { PLAYWRIGHT_BROWSERS_PATH: dir } }), /Target crashed/);
      assert.equal(pw.calls.length, 1, "a crashing pinned build was papered over with a fallback");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("a fallback that crashes is a failure, not an absence", async () => {
    const root = plantedRoot(1187);
    const dir = join(root, "browsers");
    plant(dir, "chromium_headless_shell-1234", LAYOUT.shellNew);
    const pw = fakePlaywright({ fallbackThrows: "browserType.launch: Protocol error (Browser.getVersion)" });
    try {
      await assert.rejects(launchChromium(pw, { root, env: { PLAYWRIGHT_BROWSERS_PATH: dir } }), (e) => {
        assert.equal(e.absent, false);
        assert.equal(e.build.kind, "fallback");
        assert.match(e.message, /fallback chromium_headless_shell-1234: .*Protocol error/);
        return true;
      });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("product-check probes with the same function, and names the build", () => {
  /* A fake playwright on disk: absent unless launched by explicit executablePath. */
  const FAKE = `module.exports = { chromium: { async launch(o = {}) {
    if (!o.executablePath) throw new Error("browserType.launch: Executable doesn't exist at /x/chromium_headless_shell-1187/chrome-mac/headless_shell");
    return { version: () => "151.0.0.0", async close() {} }; } } };\n`;
  function tree() {
    const dir = plantedRoot(1187);
    writeFileSync(join(dir, "package.json"), '{"type":"module"}\n');
    writeFileSync(join(dir, "node_modules", "playwright", "package.json"), '{"version":"1.55.0","main":"index.js"}\n');
    writeFileSync(join(dir, "node_modules", "playwright", "index.js"), FAKE);
    mkdirSync(join(dir, "test"));
    writeFileSync(join(dir, "test", "desk-graders.txt"), "");
    writeFileSync(join(dir, "test", "browser-harness.js"), "export const x = 1;\n");
    writeFileSync(join(dir, "test", "c-phone.test.js"),
      'import { x } from "./browser-harness.js";\nimport { test } from "node:test";\ntest("phone", () => {});\n');
    return dir;
  }
  function select(root, browsers) {
    const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsers };
    delete env.NODE_TEST_CONTEXT;
    const out = execFileSync(process.execPath, [CHECK, "--list-test-selection", "--root", root], { encoding: "utf8", env, timeout: 60_000 });
    return JSON.parse(out.trim().split("\n").pop());
  }

  it("only another build → the browser suite RUNS, and the selection names the FALLBACK build", () => {
    const dir = tree();
    try {
      const exe = plant(join(dir, "browsers"), "chromium_headless_shell-1234", LAYOUT.shellNew);
      const sel = select(dir, join(dir, "browsers"));
      assert.deepEqual(sel.browserNotMeasured, []);
      assert.ok(sel.run.includes("test/c-phone.test.js"), "a suite with a fallback browser was not run");
      assert.ok(sel.browserBuild, "product-check did not report which build its probe launched");
      assert.equal(sel.browserBuild.kind, "fallback");
      assert.equal(sel.browserBuild.revision, 1234);
      assert.equal(sel.browserBuild.pinned, 1187);
      assert.equal(sel.browserBuild.executablePath, exe);
      assert.match(sel.browserBuild.label, /^chromium FALLBACK build 1234 /);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("no chromium at all → still NOT MEASURED, the suite not run", () => {
    const dir = tree();
    try {
      mkdirSync(join(dir, "browsers"));
      const sel = select(dir, join(dir, "browsers"));
      assert.deepEqual(sel.browserNotMeasured, ["test/c-phone.test.js"]);
      assert.ok(!sel.run.includes("test/c-phone.test.js"));
      assert.match(sel.browserReason, /no browser binary/);
      assert.equal(sel.browserBuild?.kind, "none");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("the gate prints the build before the chain and in its summary, and labels a fallback PRODUCT READY", () => {
    const src = readFileSync(CHECK, "utf8");
    assert.match(src, /browser suites: .*BROWSER BUILD: \$\{browserBuildLine\}/, "no build line before the chain");
    assert.match(src, /if \(browserBuildLine\) console\.log\(`  BROWSER BUILD: /, "no build line in the summary");
    assert.match(src, /PRODUCT READY\$\{onFallback\}/, "PRODUCT READY does not carry the fallback label");
  });
});

describe("every browser suite launches through the harness, so every one prints its build", () => {
  const TEST = join(ROOT, "test");
  const files = readdirSync(TEST).filter((f) => f.endsWith(".js"));
  const suites = files.filter((f) => f.endsWith(".test.js") && /^import.*browser-harness/m.test(readFileSync(join(TEST, f), "utf8")));

  it("at least one browser suite exists", () => {
    assert.ok(suites.length >= 1);
  });

  it("each browser suite calls launchBrowser (directly or through visitor-footprint.js)", () => {
    for (const f of suites) {
      assert.match(readFileSync(join(TEST, f), "utf8"), /launchBrowser/, `${f} imports the harness but never launches through it`);
    }
  });

  it("nothing under test/ but chromium-build.js calls chromium.launch itself — a launch that bypasses the label", () => {
    for (const f of files) {
      if (f === "chromium-build.js" || f === "a-fallback-browser-is-measured-and-named.test.js") continue;
      const src = readFileSync(join(TEST, f), "utf8");
      assert.doesNotMatch(src, /chromium\s*\.\s*launch\s*\(/, `${f} launches chromium without the harness, so its build is never named`);
    }
  });
});

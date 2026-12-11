/**
 * AN UNINSTALLABLE WORKER IS NOT THE USER'S FAULT.
 *
 * Measured 2026-08-21, in the shipped double-click helper
 * (sessiontwin/public/helper/Connect This Mac.command, lines 161–170 at the
 * time). When the upward walk finds no morning/bin/morning.js and
 * `command -v morning` fails, the helper's last dialog said:
 *
 *     "SessionTwin could not find morning on this Mac. Open the helper from
 *      your SessionTwin folder, or use Classic setup."
 *
 * Both suggestions are fiction everywhere but the founder's monorepo checkout.
 * There is no "SessionTwin folder" to open the helper from — the worker is not
 * packaged, not published, not installable — and no Classic setup a stranger
 * could perform. On every Mac that matters (the ones we do not own) this
 * branch IS the product, and the product's last words told the user they had
 * done something wrong that they could fix. They had not, and they cannot.
 *
 * This test runs the SHIPPED helper the way a stranger's Mac would run it: from
 * a directory with no monorepo above it, with a PATH that cannot resolve
 * `morning`, and asserts the failure is honest — it says the worker is not yet
 * installable outside the development machine, and it does not send the user
 * hunting for software that does not exist.
 *
 * UPDATED 2026-09-23. The worker is now installable: Install downloads one
 * folder holding the helper and the worker tarball, and the helper installs
 * the tarball before it would refuse (sessiontwin/bin/bundle-worker.js, proved
 * by execution in sessiontwin's
 * a-stranger-mac-installs-the-worker-from-the-download.test.js). This branch —
 * no worker installed, none beside the helper — now means the user opened a helper
 * copied out of its folder. "Not yet installable" became false, so the test now
 * asserts what is true: what was missing, where to get it, and that it is still
 * not their fault. The two pieces of old fiction stay forbidden.
 *
 * Note the helper is a BUILD OUTPUT: scripts/build-macos-helper.sh copies
 * helpers/macos/connect.sh over it. If a rebuild from an un-fixed source ever
 * clobbers the honest dialog back to the scavenger hunt, this test is the
 * thing that says so.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, copyFileSync, symlinkSync, existsSync, statSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { siblingPath, siblingSkip } from "./helpers/sibling.mjs";

let SHIPPED_HELPER; // sessiontwin/public/helper/Connect This Mac.command, found in before()

let box;      // sandbox root
let script;   // the helper, copied OUTSIDE the monorepo so find_root cannot win
let bareBin;  // a PATH with everything the script needs and nothing it must not find
let repoDir;  // STWIN_REPO, so choose_repo never opens an osascript folder picker

/* The helper ships from sessiontwin. Without it every test here is a HARNESS
 * failure — or, only in a run that declared the siblings absent, a named skip. */
const HELPER = ["public", "helper", "Connect This Mac.command"];
const HELPER_SKIP = siblingSkip(...HELPER);

/* PRECONDITION: NO SESSIONTWIN WORKSPACE ABOVE THE SANDBOX.
 *
 * The helper's `find_root` walks UP from its own folder and execs the first
 * development checkout it meets: a folder holding packages/morning/bin/morning.js
 * AND packages/stwin/ AND public/helper/Connect This Mac.command (a development
 * checkout of the one repository, since 2026-10-30; before, morning/ +
 * sessiontwin/ + stwin/ side by side). This
 * test copies the helper under the temp directory and assumed the walk finds
 * nothing there. That held for a temp directory in the usual place and failed
 * the moment TMPDIR sat inside the workspace — measured 2026-10-29 as
 * stwintest, `env -i`, TMPDIR=<root>/tmp with the siblings at
 * <root>/{morning,sessiontwin,stwin}: the walk found <root>, the helper ran the
 * REAL companion, and two tests failed on its "no plane is configured" line
 * while the exit-1 test passed for the wrong reason. Not a product defect: on a
 * stranger's Mac there is no workspace above the download.
 *
 * So the sandbox is placed where the walk provably finds nothing — tmpdir()
 * first, then /tmp and /var/tmp — and when no candidate qualifies every test
 * fails HARNESS naming the workspace it found. The walk is mirrored here over
 * EVERY ancestor (the helper stops at ten), so the check is never looser than
 * the helper. */
function workspaceAbove(dir) {
  const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
  for (const start of new Set([dir, realpathSync(dir)])) {
    let d = start;
    for (;;) {
      if (existsSync(join(d, "packages", "morning", "bin", "morning.js")) && isDir(join(d, "packages", "stwin"))
        && existsSync(join(d, "public", "helper", "Connect This Mac.command"))) {
        return d;
      }
      const up = dirname(d);
      if (up === d) break;
      d = up;
    }
  }
  return null;
}

let harness = null; // why no clean sandbox could be made, or null

before(() => {
  if (HELPER_SKIP) return;
  SHIPPED_HELPER = siblingPath(...HELPER);
  const refused = [];
  for (const base of new Set([tmpdir(), "/tmp", "/var/tmp"])) {
    if (!isWritableDir(base)) { refused.push(`${base}: not a writable directory`); continue; }
    const candidate = mkdtempSync(join(base, "stwin-helper-honesty-"));
    const found = workspaceAbove(candidate);
    if (!found) { box = candidate; break; }
    rmSync(candidate, { recursive: true, force: true });
    refused.push(`${base}: the helper's upward walk would find the workspace at ${found}`);
  }
  if (!box) {
    harness = "HARNESS: no temp directory without a SessionTwin development checkout (packages/morning + packages/stwin + public/helper) "
      + "above it, so the helper would run the real companion instead of reaching the dialog under test — "
      + refused.join("; ");
    return;
  }

  /* The helper walks UP from its own directory looking for
   * morning/bin/morning.js. Run in place it would find this monorepo and exec
   * the real companion — so the stranger's Mac is simulated by copying the
   * script under tmpdir, where ten dirnames reach / without meeting a repo. */
  script = join(box, "Connect This Mac.command");
  copyFileSync(SHIPPED_HELPER, script);

  /* A PATH built by hand, because on this machine `morning` IS on PATH (nvm
   * global) and would turn the not-found branch into the found one. The script
   * needs: dirname/basename (externals), node (find_node also probes
   * /opt/homebrew and /usr/local, so we pin it here for machines with
   * neither), and deliberately NOT morning, NOT osascript (no GUI dialog from
   * a test run — fail_dialog guards it and falls back to stderr), NOT xattr
   * (is_quarantined guards it). */
  bareBin = join(box, "bin");
  mkdirSync(bareBin);
  for (const tool of ["dirname", "basename"]) {
    symlinkSync(join("/usr/bin", tool), join(bareBin, tool));
  }
  symlinkSync(process.execPath, join(bareBin, "node"));

  repoDir = join(box, "company-repo");
  mkdirSync(repoDir);
});
after(() => {
  if (box) rmSync(box, { recursive: true, force: true });
});

function isWritableDir(p) {
  try {
    if (!statSync(p).isDirectory()) return false;
    rmSync(mkdtempSync(join(p, "stwin-helper-probe-")), { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function runHelper() {
  assert.ok(!harness, harness);
  assert.ok(box, "HARNESS: before() made no sandbox");
  const r = runHelperRaw();
  /* Rule 5: the helper must have reached the branch under test. Its own line
   * names the other branch, so a run that took it is a harness failure, never
   * a product verdict either way. */
  assert.ok(r.status !== null && !r.error, `HARNESS: the helper did not run to an exit: ${r.error || r.signal}`);
  assert.doesNotMatch(r.stdout + r.stderr, /running the worker from the development checkout/,
    `HARNESS: the helper found a development checkout above ${box} and ran the real companion:\n${r.stderr}`);
  return r;
}

function runHelperRaw() {
  /* A minimal env, built rather than inherited: the parent env carries
   * STWIN_ROOT/STWIN_LAST_REPO on developer machines, and either one would
   * route around the branch under test. */
  return spawnSync("/bin/bash", [script], {
    cwd: box,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      PATH: bareBin,
      HOME: box,
      STWIN_REPO: repoDir,
    },
  });
}

describe("the helper's morning-not-found dialog is honest about who is at fault", { skip: HELPER_SKIP }, () => {
  it("fails closed (exit 1) instead of pretending a connection happened", () => {
    const r = runHelper();
    assert.equal(r.status, 1, `expected the honest refusal, got status ${r.status}\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  });

  it("says what was missing — the worker that ships beside the helper — and where to get it", () => {
    const r = runHelper();
    assert.match(
      r.stderr,
      /none beside this helper/i,
      `the dialog must name what was missing:\n${r.stderr}`,
    );
    assert.match(
      r.stderr,
      /Download Connect again/i,
      `the dialog must say how to get the folder that carries the worker:\n${r.stderr}`,
    );
  });

  it("does not blame the user or promise them a fix", () => {
    const r = runHelper();
    assert.match(
      r.stderr,
      /not something you did wrong/i,
      `the user did nothing wrong and must be told so in words:\n${r.stderr}`,
    );
    /* The two pieces of fiction the old dialog sold. "Classic setup" also
     * appears in the missing-Node dialog earlier in the script — that branch
     * is not under test here, and this run never reaches it (node is on the
     * bare PATH), so stderr is scoped to exactly the dialog being measured. */
    assert.doesNotMatch(
      r.stderr,
      /Classic setup/i,
      `there is no Classic setup a stranger can perform:\n${r.stderr}`,
    );
    assert.doesNotMatch(
      r.stderr,
      /Open the helper from your SessionTwin folder/i,
      `there is no SessionTwin folder on a stranger's Mac:\n${r.stderr}`,
    );
  });
});

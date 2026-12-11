/**
 * THE HELPER RUNS THE WORKER IT CAME WITH, NOT A `morning/` IT WALKED INTO.
 *
 * Audit F262. Before any other worker, the Connect helper walked up to ten
 * parent folders and exec'd the first `morning/bin/morning.js` it found. A
 * stranger who unzipped Connect into ~/Downloads/SessionTwin Connect/ and also
 * had a ~/morning (an unrelated project with that generic name, an old clone)
 * had THAT file run with `companion --repo <their repo>`: the checksummed worker
 * beside the helper was never installed, and nothing said which code ran.
 *
 * The fix has two mechanisms and each has a case here that only it can pass:
 *
 * SEC-08 (2026-11-13): the walk is gone from the download's helper (a
 * development checkout is named with STWIN_ROOT), the tarball is the exact
 * file the bundler writes and must match the sha256 the bundler wrote into the
 * helper, and npm installs it with --ignore-scripts. The cases below that
 * proved the walk's bounds now prove there is none. History:
 *
 *   - a sessiontwin-worker*.tgz beside the helper ENDS THE WALK. Case "a HOME
 *     that is itself a full workspace clone" holds morning/ + sessiontwin/ +
 *     stwin/ in ~ — plausible, the three repos were public contest submissions
 *     — so the ancestor rule below accepts ~ and only the tarball guard stops
 *     ~/morning from running. Delete the guard and that case goes red.
 *   - the walk accepts only an ancestor holding packages/morning/bin/morning.js
 *     AND packages/stwin/ AND public/helper/Connect This Mac.command — a
 *     development checkout of this repository (one repository since
 *     2026-10-30; before, morning/ + sessiontwin/ + stwin/ side by side).
 *     Case "no worker beside it" has only a morning (in both shapes) in ~.
 *
 * Every copy of the helper that exists is run: the download strangers get
 * (public/helper/Connect This Mac.command, always), and, when this checkout
 * sits in the workspace, helpers/macos/connect.sh and the .app binary. Each run
 * gets a throwaway HOME, a PATH holding only node, a fake npm that "installs" a
 * worker which announces itself, and an osascript shim, so no dialog reaches a
 * real screen.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { CHECKSUM_PLACEHOLDER, WORKER_TGZ, withWorkerChecksum } from "../bin/bundle-worker.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PARENT = join(ROOT, "..");

/** Every copy of the helper present in this checkout, by the name a failure prints. */
const COPIES = [
  ["the download (public/helper/Connect This Mac.command)", join(ROOT, "public", "helper", "Connect This Mac.command")],
  ["helpers/macos/connect.sh", join(PARENT, "helpers", "macos", "connect.sh")],
  ["the .app binary", join(PARENT, "helpers", "macos", "SessionTwinConnect.app", "Contents", "MacOS", "connect")],
].filter(([, p], i) => i === 0 || existsSync(p));

const FAKE_NPM = `#!/bin/bash
echo "npm called with: $*"
prefix=""
while [[ $# -gt 0 ]]; do [[ "$1" == "--prefix" ]] && prefix="$2"; shift; done
mkdir -p "$prefix/node_modules/@sessiontwin/morning/bin"
printf 'console.log("BUNDLED worker ran")\\n' > "$prefix/node_modules/@sessiontwin/morning/bin/morning.js"
`;

/**
 * A morning.js that says who it is, so the output names the code that ran —
 * written where a project named morning sits (morning/) AND where this
 * repository keeps it (packages/morning/), so a lone morning in either shape
 * is the thing that must not run.
 */
function fakeMorning(dir, label) {
  for (const at of [["morning"], ["packages", "morning"]]) {
    mkdirSync(join(dir, ...at, "bin"), { recursive: true });
    writeFileSync(
      join(dir, ...at, "bin", "morning.js"),
      `console.log(${JSON.stringify(label)} + " ran with " + JSON.stringify(process.argv.slice(2)))\n`,
    );
  }
}

/** packages/morning + packages/stwin + public/helper/Connect This Mac.command — a development checkout of this repository. */
function fullWorkspace(dir, label) {
  fakeMorning(dir, label);
  mkdirSync(join(dir, "packages", "stwin"), { recursive: true });
  mkdirSync(join(dir, "public", "helper"), { recursive: true });
  writeFileSync(join(dir, "public", "helper", "Connect This Mac.command"), "#!/bin/bash\n");
}

/**
 * How many folders the helper's walk looks at: `for i in 1 2 ... N` in the
 * copy being run. Read from the source, not restated, so a longer walk
 * deepens the box below with it.
 */
function walkLength(source) {
  const m = readFileSync(source, "utf8").match(/^\s*for i in ((?:\d+ )*\d+); do\s*\n\s*if \[\[ -f "\$d\/packages\/morning\/bin\/morning\.js"/m);
  // SEC-08 (2026-11-13): the download's helper no longer walks at all. The box
  // stays sealed at the old walk's depth, so a walk that came back without
  // its loop shape still could not leave it.
  return m ? m[1].split(" ").length : 11;
}

/**
 * Lay the helper copy at `helperAt` inside a fresh box and run it.
 *
 * The box sits `walkLength` folders below its temp directory, so the walk
 * ends inside it. Measured 2026-10-29: with the box directly in tmpdir()
 * and TMPDIR inside a folder holding morning/ + sessiontwin/ + stwin/ (the
 * side-by-side layout CONTRIBUTING.md asks for, with its temp dir beside the
 * three), the walk left the box, found that real layout, and ran ITS
 * morning: "with no worker beside it" and "a morning found on PATH" failed
 * on a correct helper.
 */
function runScenario(t, source, { helperAt, tarball, tarballName = WORKER_TGZ, checksum = true, setup, env: extra = {}, shims: moreShims = {} }) {
  const outer = mkdtempSync(join(tmpdir(), "f262-"));
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  const box = join(outer, ...Array.from({ length: walkLength(source) }, (_, i) => `seal${i}`));
  mkdirSync(box, { recursive: true });
  const home = join(box, "home");
  const repo = join(home, "repo");
  const shims = join(box, "shims");
  const helperDir = join(box, helperAt);
  for (const d of [home, repo, shims, helperDir]) mkdirSync(d, { recursive: true });
  const helper = join(helperDir, "Connect This Mac.command");
  // As bin/bundle-worker.js builds the download (SEC-08): the tarball under its
  // exact name, and its sha256 written into the helper's placeholder line.
  // `tarball: "tampered"` ships a tarball other than the one checksummed;
  // `checksum: false` ships the source helper, with no checksum.
  const TGZ = "fake tarball\n";
  let text = readFileSync(source, "utf8");
  if (checksum && text.includes(CHECKSUM_PLACEHOLDER)) {
    text = withWorkerChecksum(text, createHash("sha256").update(TGZ).digest("hex"));
  }
  writeFileSync(helper, text);
  chmodSync(helper, 0o755);
  if (tarball) writeFileSync(join(helperDir, tarballName), tarball === "tampered" ? "another tarball\n" : TGZ);
  symlinkSync(process.execPath, join(shims, "node"));
  const scripts = { npm: FAKE_NPM, osascript: "#!/bin/sh\nexit 0\n", ...moreShims };
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(join(shims, name), body);
    chmodSync(join(shims, name), 0o755);
  }
  setup?.(box);
  const r = spawnSync("/bin/bash", [helper], {
    env: {
      HOME: home,
      PATH: `${shims}:/usr/bin:/bin`,
      STWIN_REPO: repo,
      ...(typeof extra === "function" ? extra(box) : extra),
    },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { out: `${r.stdout}${r.stderr}`, status: r.status };
}

for (const [label, source] of COPIES) {
  test(`${label}: a download with its worker beside it runs that worker, not an unrelated ~/morning`, (t) => {
    const { out } = runScenario(t, source, {
      helperAt: "home/Downloads/SessionTwin Connect",
      tarball: true,
      setup: (box) => fakeMorning(join(box, "home"), "UNRELATED ~/morning project"),
    });
    assert.doesNotMatch(out, /UNRELATED ~\/morning project ran/, `the helper ran a ~/morning it walked into:\n${out}`);
    assert.match(out, /BUNDLED worker ran/, `the worker beside the helper did not run:\n${out}`);
    assert.match(out, /running the worker installed in /, `the helper did not say which worker it ran:\n${out}`);
  });

  test(`${label}: a HOME that is itself a full workspace clone does not outrank the worker beside the helper`, (t) => {
    const { out } = runScenario(t, source, {
      helperAt: "home/Downloads/SessionTwin Connect",
      tarball: true,
      setup: (box) => fullWorkspace(join(box, "home"), "CLONED ~/morning in a workspace-shaped HOME"),
    });
    assert.doesNotMatch(out, /CLONED ~\/morning in a workspace-shaped HOME ran/,
      `a download with its worker beside it walked up into ~ and ran the clone there:\n${out}`);
    assert.match(out, /BUNDLED worker ran/, `the worker beside the helper did not run:\n${out}`);
  });

  test(`${label}: with no worker beside it, a ~/morning that is not the workspace still does not run`, (t) => {
    const { out, status } = runScenario(t, source, {
      helperAt: "home/Downloads/SessionTwin Connect",
      tarball: false,
      setup: (box) => fakeMorning(join(box, "home"), "UNRELATED ~/morning project"),
    });
    assert.doesNotMatch(out, /UNRELATED ~\/morning project ran/, `the helper ran a ~/morning it walked into:\n${out}`);
    assert.equal(status, 1, out);
    assert.match(out, /Nothing was connected/, out);
  });

  /* SEC-08 (2026-11-13): this case was "a development checkout … still runs
   * its worker": the helper walked up to ten folders and ran the first
   * checkout-shaped morning it found. The walk is removed from the download's
   * helper; a developer names their checkout with STWIN_ROOT (case below). A
   * copy that still walks (the workspace's connect.sh until it is mirrored)
   * fails here — that is the point. */
  test(`${label}: a development checkout ABOVE the helper is not walked into and run (SEC-08)`, (t) => {
    const { out, status } = runScenario(t, source, {
      helperAt: "ws/helpers/macos",
      tarball: false,
      setup: (box) => fullWorkspace(join(box, "ws"), "DEV checkout worker"),
    });
    assert.doesNotMatch(out, /DEV checkout worker ran/, `the helper walked up into a checkout and ran it:\n${out}`);
    assert.equal(status, 1, out);
    assert.match(out, /Nothing was connected/, `harness failure: the helper did not reach its refusal:\n${out}`);
  });

  test(`${label}: a tarball other than the one checksummed is not installed (SEC-08)`, (t) => {
    const { out, status } = runScenario(t, source, {
      helperAt: "home/Downloads/SessionTwin Connect",
      tarball: "tampered",
    });
    assert.doesNotMatch(out, /BUNDLED worker ran/, `a tampered tarball was installed and run:\n${out}`);
    assert.doesNotMatch(out, /npm called with/, `npm was run on a tampered tarball:\n${out}`);
    assert.equal(status, 1, out);
    assert.match(out, /checksum mismatch/, out);
  });

  // Verifier round 2: putting the old `sessiontwin-worker*.tgz` glob back
  // left the suite green. A tarball that matches the checksum but not the
  // exact name the bundler writes is not the bundle's, and is not installed.
  test(`${label}: only the exact file the bundler writes is installed, not anything matching sessiontwin-worker*.tgz (SEC-08)`, (t) => {
    const { out, status } = runScenario(t, source, {
      helperAt: "home/Downloads/SessionTwin Connect",
      tarball: true,
      tarballName: "sessiontwin-worker-9.9.9.tgz",
    });
    assert.doesNotMatch(out, /npm called with/, `npm installed a tarball the bundler did not name:\n${out}`);
    assert.doesNotMatch(out, /BUNDLED worker ran/, out);
    assert.equal(status, 1, out);
    assert.match(out, /Nothing was connected/, `harness failure: the helper did not reach its refusal:\n${out}`);
  });

  test(`${label}: a helper with no checksum installs no tarball (SEC-08)`, (t) => {
    const { out, status } = runScenario(t, source, {
      helperAt: "home/Downloads/SessionTwin Connect",
      tarball: true,
      checksum: false,
    });
    assert.doesNotMatch(out, /npm called with/, `npm was run with no checksum to check:\n${out}`);
    assert.equal(status, 1, out);
    assert.match(out, /carries no checksum/, out);
  });

  test(`${label}: the worker is installed with its lifecycle scripts switched off (SEC-08)`, (t) => {
    const { out } = runScenario(t, source, {
      helperAt: "home/Downloads/SessionTwin Connect",
      tarball: true,
    });
    assert.match(out, /npm called with: install [^\n]*--ignore-scripts/, `npm ran the tarball's lifecycle scripts:\n${out}`);
    assert.match(out, /BUNDLED worker ran/, `harness failure: the worker did not run:\n${out}`);
  });

  test(`${label}: no dialog answered "Allow", so the companion is started with no grant (SEC-05)`, (t) => {
    const { out } = runScenario(t, source, {
      helperAt: "home/Downloads/SessionTwin Connect",
      tarball: false,
      shims: { morning: '#!/bin/sh\necho "PATH morning ran with $*"\n' },
    });
    assert.match(out, /PATH morning ran with companion --repo \S+\s*$/m, `the companion was granted something nobody allowed:\n${out}`);
  });

  test(`${label}: "Allow" on this Mac is what passes the grant to the companion (SEC-05)`, (t) => {
    const { out } = runScenario(t, source, {
      helperAt: "home/Downloads/SessionTwin Connect",
      tarball: false,
      shims: {
        morning: '#!/bin/sh\necho "PATH morning ran with $*"\n',
        osascript: "#!/bin/sh\necho Allow\n",
      },
    });
    assert.match(out, /PATH morning ran with companion --repo \S+ --run-as-my-user --keep-online/, out);
  });

  // Each of the three markers is required on its own (verifier finding 4,
  // 2026-10-30: dropping only the packages/stwin check left this file green;
  // only dropping two together turned it red). A folder that has two of the
  // three is not a development checkout, so with no worker beside the helper
  // nothing runs. The observable: no "development checkout" line, the dev
  // worker's own line absent, exit 1 with the refusal.
  const MARKERS = [
    ["packages/morning/bin/morning.js", (dir, label) => {
      mkdirSync(join(dir, "morning", "bin"), { recursive: true });
      writeFileSync(join(dir, "morning", "bin", "morning.js"), `console.log(${JSON.stringify(label)} + " ran")\n`);
      mkdirSync(join(dir, "packages", "stwin"), { recursive: true });
      mkdirSync(join(dir, "public", "helper"), { recursive: true });
      writeFileSync(join(dir, "public", "helper", "Connect This Mac.command"), "#!/bin/bash\n");
    }],
    ["packages/stwin", (dir, label) => {
      fakeMorning(dir, label);
      mkdirSync(join(dir, "public", "helper"), { recursive: true });
      writeFileSync(join(dir, "public", "helper", "Connect This Mac.command"), "#!/bin/bash\n");
    }],
    ["public/helper/Connect This Mac.command", (dir, label) => {
      fakeMorning(dir, label);
      mkdirSync(join(dir, "packages", "stwin"), { recursive: true });
      mkdirSync(join(dir, "public", "helper"), { recursive: true });
    }],
  ];
  for (const [missing, lay] of MARKERS) {
    test(`${label}: a checkout without ${missing} is not a development checkout, and its morning does not run`, (t) => {
      const { out, status } = runScenario(t, source, {
        helperAt: "ws/helpers/macos",
        tarball: false,
        setup: (box) => lay(join(box, "ws"), "NEAR-CHECKOUT worker"),
      });
      assert.doesNotMatch(out, /NEAR-CHECKOUT worker ran/, `the helper ran a checkout missing ${missing}:\n${out}`);
      assert.doesNotMatch(out, /running the worker from the development checkout at /, `a checkout missing ${missing} was taken for a development checkout:\n${out}`);
      assert.equal(status, 1, out);
      assert.match(out, /Nothing was connected/, `harness failure: the helper did not reach its refusal, so this proves nothing:\n${out}`);
    });
  }

  // The packages/morning marker was also checked where the walk stopped. With
  // no walk (SEC-08) a nested checkout is not run either; kept as a case.
  test(`${label}: nested checkouts above the helper are not walked into (SEC-08)`, (t) => {
    const { out, status } = runScenario(t, source, {
      helperAt: "ws/inner/helpers/macos",
      tarball: false,
      setup: (box) => {
        fullWorkspace(join(box, "ws"), "DEV checkout worker");
        MARKERS[0][1](join(box, "ws", "inner"), "NEAR-CHECKOUT worker");
      },
    });
    assert.doesNotMatch(out, /NEAR-CHECKOUT worker ran/, out);
    assert.doesNotMatch(out, /DEV checkout worker ran/, `the helper walked up into a checkout and ran it:\n${out}`);
    assert.equal(status, 1, out);
  });

  test(`${label}: an explicit STWIN_ROOT is still honoured first`, (t) => {
    const { out } = runScenario(t, source, {
      helperAt: "home/Downloads/SessionTwin Connect",
      tarball: true,
      setup: (box) => fakeMorning(join(box, "chosen"), "STWIN_ROOT worker"),
      env: (box) => ({ STWIN_ROOT: join(box, "chosen") }),
    });
    assert.match(out, /STWIN_ROOT worker ran with \["companion","--repo",/, out);
    assert.doesNotMatch(out, /BUNDLED worker ran/, out);
  });

  test(`${label}: a morning found on PATH is the last resort, and the helper says that is what ran`, (t) => {
    const { out } = runScenario(t, source, {
      helperAt: "home/Downloads/SessionTwin Connect",
      tarball: false,
      shims: { morning: '#!/bin/sh\necho "PATH morning ran with $*"\n' },
    });
    assert.match(out, /PATH morning ran with companion --repo /, out);
    assert.match(out, /running the morning found on PATH at /, out);
  });
}

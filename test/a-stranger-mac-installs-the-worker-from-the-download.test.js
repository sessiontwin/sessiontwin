/**
 * A STRANGER'S MAC CAN INSTALL THE WORKER FROM WHAT INSTALL DOWNLOADS.
 *
 * Until 2026-09-23 the helper looked for `morning` up-tree or on PATH and, on
 * any Mac but the founder's, ended with "there is no installer to run yet".
 * No stranger could connect a Mac by any route.
 *
 * Install now downloads one zipped folder — the helper beside the worker
 * tarball (bin/bundle-worker.js) — and the helper installs that tarball into
 * ~/.sessiontwin/worker with `npm install --offline`, then starts it.
 *
 * The executed half builds the real zip, unpacks it where no `morning` exists
 * up-tree, gives the helper an empty HOME and a PATH holding only node and the
 * system, and waits for the companion to listen. It needs macOS (the helper's
 * shape) and the sibling `morning` repository (what gets packed); without
 * either it is skipped and says which. The static half runs everywhere.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync, chmodSync, unlinkSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleWorker, BUNDLE_DIR, BUNDLE_ZIP, HELPER_NAME, WORKER_TGZ } from "../bin/bundle-worker.js";
import { HELPER_DOWNLOAD_HREF } from "../src/lib/macos-helper.js";
import { packageDir } from "../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = readFileSync(join(ROOT, "public", "helper", HELPER_NAME), "utf8");
/** The helper with its comment lines removed, so no assertion can match prose. */
const HELPER_CODE = HELPER.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
const MORNING = packageDir("morning", ROOT);

describe("what Install downloads", () => {
  it("is the zipped folder, not the bare helper", () => {
    assert.equal(HELPER_DOWNLOAD_HREF, `/helper/${BUNDLE_ZIP}`);
  });

  it("the helper installs the worker beside it BEFORE it refuses", () => {
    const install = HELPER.indexOf('install_bundled_worker "$BUNDLE"');
    const refusal = HELPER.indexOf("Nothing was connected.\"\n", HELPER.lastIndexOf("fail_dialog"));
    assert.ok(install > 0, "the helper no longer installs the bundled worker");
    assert.ok(refusal > install, "the final refusal comes before the install attempt");
    assert.doesNotMatch(HELPER, /there is no installer to run yet/);
  });

  it("installs into their own folder, offline, never as root and never globally", () => {
    assert.match(HELPER_CODE, /\$HOME\/\.sessiontwin\/worker/);
    assert.match(HELPER_CODE, /install --offline/);
    assert.doesNotMatch(HELPER_CODE, /\bsudo\b/);
    assert.doesNotMatch(HELPER_CODE, /npm[^\n]*\s-g\b|--global/);
  });
});

const canRun = process.platform === "darwin" && existsSync(join(MORNING, "package.json"));

describe("executed: a clean HOME, the real zip, no morning anywhere", { skip: canRun ? false : `needs macOS and ${MORNING}` }, () => {
  it("installs once, starts the companion, and does not reinstall the same tarball", async (t) => {
    const T = mkdtempSync(join(tmpdir(), "stranger-"));
    t.after(() => rmSync(T, { recursive: true, force: true }));
    const dist = join(T, "dist");
    // The download names its worker's plane (bin/bundle-worker.js); a loopback one here, so
    // the companion starts with nothing configured exactly as on their Mac, and nothing is called.
    const zip = bundleWorker({ root: ROOT, dist, morningDir: MORNING, required: true, plane: "http://127.0.0.1:9/functions/v1", office: "http://127.0.0.1:9" });
    const dl = join(T, "Downloads");
    mkdirSync(dl);
    execFileSync("/usr/bin/ditto", ["-x", "-k", zip, dl]);
    const folder = join(dl, BUNDLE_DIR);
    assert.ok(existsSync(join(folder, WORKER_TGZ)), "the zip carries no worker");

    const home = join(T, "home");
    const repo = join(T, "repo");
    mkdirSync(home);
    mkdirSync(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });
    // PATH holds node and npm ONLY — not the directory they live in, which on a
    // developer's Mac also holds a globally linked `morning` (measured: the
    // control below connected through it). And an osascript shim, so a refusal
    // cannot put a real dialog on the screen of whoever runs the suite.
    const shims = join(T, "shims");
    mkdirSync(shims);
    symlinkSync(process.execPath, join(shims, "node"));
    symlinkSync(realpathSync(join(dirname(process.execPath), "npm")), join(shims, "npm"));
    writeFileSync(join(shims, "osascript"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(shims, "osascript"), 0o755);
    const env = {
      HOME: home,
      PATH: `${shims}:/usr/bin:/bin`,
      STWIN_REPO: repo,
    };

    const runHelper = () => new Promise((resolve) => {
      const p = spawn("/bin/bash", [join(folder, HELPER_NAME)], { env });
      let out = "";
      const done = (why) => { p.kill(); resolve({ out, why }); };
      const timer = setTimeout(() => done("timeout"), 90_000);
      for (const s of [p.stdout, p.stderr]) {
        s.on("data", (d) => {
          out += d;
          if (/listening on http:\/\/127\.0\.0\.1/.test(out)) { clearTimeout(timer); done("listening"); }
        });
      }
      p.on("exit", () => { clearTimeout(timer); resolve({ out, why: "exited" }); });
    });

    const first = await runHelper();
    assert.equal(first.why, "listening", `first run did not reach the companion:\n${first.out}`);
    assert.match(first.out, /installing the worker into/);
    const installed = join(home, ".sessiontwin", "worker", "node_modules", "@sessiontwin", "morning", "bin", "morning.js");
    assert.ok(existsSync(installed), "the worker is not where the helper runs it from");

    const second = await runHelper();
    assert.equal(second.why, "listening", `second run did not reach the companion:\n${second.out}`);
    assert.doesNotMatch(second.out, /installing the worker/, "the same tarball was installed twice");

    // CONTROL: the same folder without the worker, and nothing installed yet,
    // must refuse — so the PASS above is the tarball's doing and not a stray
    // `morning` this machine happened to have.
    rmSync(join(home, ".sessiontwin"), { recursive: true, force: true });
    unlinkSync(join(folder, WORKER_TGZ));
    const control = await runHelper();
    assert.equal(control.why, "exited", `with no worker beside it the helper still connected:\n${control.out}`);
    assert.match(control.out, /Nothing was connected/);
  });
});

/* Installing is half of connecting. On a stranger's Mac the worker then stops at
 * participant isolation unless the user has chosen to let the agent run as their own
 * macOS user — the founder's ruling of 2026-09-23 is that the user chooses it on this
 * page, in words, and that nothing else chooses it for them. The companion side
 * (morning/test/a-worker-runs-as-their-user-only-when-the-user-said-so.test.js) proves
 * the watch gets the grant only when `/pair` carries `run_as_my_user: true`. */
describe("the connect page asks before the agent runs as their user", () => {
  const DOOR = readFileSync(join(ROOT, "src", "components", "ConnectWorkspacePreview.jsx"), "utf8");

  it("says what the user gives up, in words, beside the box", () => {
    assert.match(DOOR, /the agent runs as my own user on this machine, so it can read any file I can/);
    assert.match(DOOR, /still goes through this company's policy and my approvals/);
  });

  it("sends the consent only as the box's own boolean, never a default", () => {
    assert.match(DOOR, /run_as_my_user: runAsMe === true/);
    assert.match(DOOR, /const \[runAsMe, setRunAsMe\] = useState\(false\)/);
  });

  it("Confirm stays disabled on a new Mac until the user ticks it", () => {
    assert.match(DOOR, /disabled=\{pairing \|\| !isOwner \|\| \(!computerOk && \(!companion\?\.ok \|\| !runAsMe\)\)\}/);
  });
});

/* Review 2026-09-24. */
describe("what the review found in the install path", () => {
  it("an upgrade restarts a launchd worker running from this install, and only those", () => {
    assert.match(HELPER_CODE, /restart_workers_on_shift\n\}/, "install_bundled_worker no longer restarts workers after installing");
    assert.match(HELPER_CODE, /grep -qF "\$WORKER_HOME\/" "\$plist" \|\| continue/);
    assert.match(HELPER_CODE, /launchctl kickstart -k "gui\/\$\(id -u\)\/\$label"/);
  });
  it("every deploy script that publishes dist/ requires the bundle", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
    for (const [name, cmd] of Object.entries(pkg)) {
      if (!/^deploy/.test(name) || !/bin\/prepare\.js/.test(cmd)) continue;
      assert.match(cmd, /prepare\.js (--stamp|--require-worker-bundle)/, `${name} can publish a dead Install link`);
    }
  });
  it("a failing npm pack is a refusal, not a crash of the build", () => {
    const src = readFileSync(join(ROOT, "bin", "bundle-worker.js"), "utf8");
    assert.match(src, /return refuse\(`npm pack in \$\{morningDir\} failed: /);
  });
  it("the quarantine command points at where the helper now arrives", () => {
    const door = readFileSync(join(ROOT, "src", "components", "ConnectWorkspacePreview.jsx"), "utf8");
    assert.match(door, /~\/Downloads\/"SessionTwin Connect\/Connect This Mac\.command"/);
  });
});

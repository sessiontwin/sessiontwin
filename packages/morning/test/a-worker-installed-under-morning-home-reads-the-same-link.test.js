/**
 * MORNING_HOME TRAVELS WITH THE WORKER, AND EVERY MESSAGE NAMES THE FILE THAT
 * IS REALLY THERE.
 *
 * test/morning-home-keeps-the-real-home-untouched.test.js proved every
 * morning-owned path follows MORNING_HOME inside one process. Two things did
 * not, and a verifier found both on 2026-10-07:
 *
 *   · `morning watch install` checked the link in MORNING_HOME and then wrote
 *     a launchd plist / systemd unit WITHOUT it — so the worker it put on
 *     shift read $HOME/.morning: a different link, or none. The CLI's
 *     installEnv now carries it, presence-gated and resolved by
 *     lib/paths.js morningHome() (so a relative or in-repo value is refused
 *     before any plist is written), and the launchd install passes that same
 *     installEnv. The systemd install passes the same installEnv; since
 *     2026-10-07 MORNING_HOME is on the reviewed SYSTEMD_FORWARDABLE_ENV
 *     list, so the unit carries it too (before that, `--systemd` under
 *     MORNING_HOME was refused rather than written without it).
 *   · `morning connect` / `morning link`, the allowlist refusal, the run log
 *     and the fleet same-uid remedy all said `~/.morning/…` while the files
 *     were under MORNING_HOME, sending the operator to the wrong file.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MORNING = join(ROOT, "bin", "morning.js");
const LIB = (f) => JSON.stringify(join(ROOT, "lib", f));

function scratch() {
  return realpathSync(mkdtempSync(join(tmpdir(), "morning-home-svc-")));
}

/** Run `code` (an ES module body that prints `OUT <json>`) under `env`. */
function inChild(code, env, cwd = tmpdir()) {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd, env, encoding: "utf8", timeout: 60_000 });
  const line = String(r.stdout || "").split("\n").find((l) => l.startsWith("OUT "));
  assert.ok(line, `the child did not report (exit ${r.status}):\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(line.slice(4));
}

function baseEnv(home) {
  return { HOME: home, PATH: process.env.PATH, USER: process.env.USER || "", TMPDIR: tmpdir(), NO_COLOR: "1", MORNING_CREDENTIAL_STORE: "file" };
}

test("the CLI's install env carries MORNING_HOME presence-gated and resolved, and the launchd install passes that env", () => {
  const cli = readFileSync(MORNING, "utf8");
  const block = cli.match(/const installEnv = \{[\s\S]*?\n {6}\};/)?.[0] || "";
  assert.ok(block, "bin/morning.js no longer builds installEnv in one literal");
  assert.match(block, /\.\.\.\(process\.env\.MORNING_HOME \? \{ MORNING_HOME: morningHome\(\) \} : \{\}\)/,
    "installEnv must carry MORNING_HOME only when set, and resolved by morningHome() so a bad value is refused, not written");
  assert.match(cli, /installWatchAgent\(\{[\s\S]*?\n\s+env: installEnv,\n\s+\}\);/,
    "the launchd install does not pass installEnv — MORNING_HOME would not reach the plist");
});

test("what that env renders: the plist carries the resolved MORNING_HOME; a relative one is refused before a plist exists", () => {
  const base = scratch();
  try {
    const home = join(base, "home");
    const mh = join(base, "isolated");
    mkdirSync(home);
    const code = `
      const p = await import(${LIB("paths.js")});
      const w = await import(${LIB("watch.js")});
      const env = process.env.MORNING_HOME ? { MORNING_HOME: p.morningHome() } : {};
      const plist = w.renderWatchAgentPlist({ repo: "/tmp/r", node: "/n", cli: "/c", logPath: "/l", path: "/bin", home: process.env.HOME, env });
      let refused = null;
      try { p.morningHome({ env: { MORNING_HOME: "relative/dir" } }); } catch (e) { refused = String(e.message); }
      console.log("OUT " + JSON.stringify({ plist, refused }));`;
    const o = inChild(code, { ...baseEnv(home), MORNING_HOME: mh });
    assert.match(o.plist, new RegExp(`<key>MORNING_HOME</key>\\n\\s*<string>${mh.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</string>`));
    assert.match(o.refused || "", /MORNING_HOME must be an absolute path/);
    const none = inChild(code, baseEnv(home));
    assert.doesNotMatch(none.plist, /MORNING_HOME/, "an unset MORNING_HOME must not be minted into the plist");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a systemd unit carries MORNING_HOME as the launchd plist does — the CLI passes installEnv and no longer refuses", () => {
  /* Until 2026-10-07 MORNING_HOME was not on SYSTEMD_FORWARDABLE_ENV and the
   * CLI refused `--systemd` under it. It is on the reviewed list now (a
   * directory name, like HOME; a-worker-that-stays-on-is-a-systemd-unit.test.js
   * pins the list and its secret refusals), so the assertion here moved from
   * "refused" to "carried" — the change this pin's own message asked for. */
  const base = scratch();
  try {
    const mh = join(base, "isolated");
    const code = `
      const w = await import(${LIB("watch.js")});
      const unit = w.renderSystemdUnit({ repo: "/r", node: "/n", cli: "/c", logPath: "/l", path: "/bin", home: "/h", env: { MORNING_HOME: ${JSON.stringify(mh)} } });
      console.log("OUT " + JSON.stringify({ unit, allow: w.SYSTEMD_FORWARDABLE_ENV }));`;
    const o = inChild(code, baseEnv(base));
    assert.ok(o.allow.includes("MORNING_HOME"));
    assert.match(o.unit, new RegExp(`^Environment="MORNING_HOME=${mh.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"$`, "m"));
    const cli = readFileSync(MORNING, "utf8");
    assert.doesNotMatch(cli, /if \(installEnv\.MORNING_HOME\) \{/, "the CLI still refuses --systemd under MORNING_HOME");
    assert.match(cli, /installSystemdWatchUnit\(\{[\s\S]*?\n\s+env: installEnv,\n\s+\}\);/,
      "the systemd install does not pass installEnv — MORNING_HOME would not reach the unit");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("`morning link` names the credential file where it really is: MORNING_HOME when set, ~/.morning when not", () => {
  const base = scratch();
  try {
    const home = join(base, "home");
    const mh = join(base, "isolated");
    mkdirSync(home);
    const link = (env) => spawnSync(process.execPath, [MORNING, "link", "--token", "stwin_0123456789abcdef0123456789abcdef",
      "--workspace", "ws-say", "--api", "http://127.0.0.1:9/functions/v1"],
    { cwd: home, env: { ...env, MORNING_CLOUD_TIMEOUT_MS: "1500" }, encoding: "utf8", timeout: 60_000 });
    const set = link({ ...baseEnv(home), MORNING_HOME: mh });
    assert.equal(set.status, 0, `${set.stdout}\n${set.stderr}`);
    // The store cloud.json recorded (file: forced here), named as the exact file
    // the token is in — no longer a static "Keychain on macOS" (loop backlog #17).
    assert.match(set.stdout, new RegExp(`credential store · ${mh.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/cli\\.token\\.ws-say \\(file, 0600\\)`));
    assert.doesNotMatch(set.stdout, /~\/\.morning/, "with MORNING_HOME set, `morning link` still points the operator at ~/.morning");
    const unset = link(baseEnv(home));
    assert.equal(unset.status, 0, `${unset.stdout}\n${unset.stderr}`);
    assert.match(unset.stdout, /credential store · ~\/\.morning\/cli\.token\.ws-say \(file, 0600\)/,
      "the default must still read ~/.morning, and must not print the account's home path");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("the allowlist refusal and the fleet same-uid remedy name the file under MORNING_HOME", () => {
  const base = scratch();
  try {
    const home = join(base, "home");
    const mh = join(base, "isolated");
    mkdirSync(home);
    mkdirSync(mh, { mode: 0o700 });
    writeFileSync(join(mh, "allowed-commands"), "npm test\n");
    chmodSync(join(mh, "allowed-commands"), 0o666); // anyone may write it: the reader must refuse
    const code = `
      const dw = await import(${LIB("done-when.js")});
      const fc = await import(${LIB("fleet-claim.js")});
      const r = dw.resolveClaimedDoneWhen("npm run something-not-in-the-vocabulary", {});
      console.log("OUT " + JSON.stringify({ ok: r.ok, missing: r.blocked?.missing, svc: fc.serviceEnvFileForDisplay() }));`;
    const o = inChild(code, { ...baseEnv(home), MORNING_HOME: mh });
    assert.equal(o.ok, false, "a world-writable allowlist must refuse");
    assert.equal(o.missing, `a trustworthy ${join(mh, "allowed-commands")}`);
    assert.equal(o.svc, join(mh, "sessiontwin-service.env"));
    const d = inChild(`
      const dw = await import(${LIB("done-when.js")});
      const fc = await import(${LIB("fleet-claim.js")});
      const p = await import(${LIB("paths.js")});
      console.log("OUT " + JSON.stringify({ svc: fc.serviceEnvFileForDisplay(), allowed: p.morningPathForDisplay("allowed-commands") }));`, baseEnv(home));
    assert.deepEqual(d, { svc: "~/.morning/sessiontwin-service.env", allowed: "~/.morning/allowed-commands" });
    const runSrc = readFileSync(join(ROOT, "lib", "run.js"), "utf8");
    assert.doesNotMatch(runSrc, /authorised by ~\/\.morning/, "run.js still prints ~/.morning for the allowlist");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

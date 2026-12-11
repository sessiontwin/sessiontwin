/**
 * `morning watch install --systemd`: the launchd worker's posture, on a Linux
 * box that does not sleep.
 *
 * Every worker this product has put on shift is a launchd agent on a MacBook,
 * and a MacBook sleeps. The unit below is held byte for byte, because its whole
 * value is that it says exactly what the plist says — restart forever with a
 * 30s throttle, SIGTERM the worker alone and give it 60s to hand back its
 * claim, one log file, and an environment that carries posture and never a
 * credential.
 *
 * systemd itself is not on the machine this was written on, so systemctl is a
 * recorded fake here: these tests hold what morning WRITES and what it ASKS,
 * not what a real systemd does with it.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  renderSystemdUnit,
  installSystemdWatchUnit,
  uninstallSystemdWatchUnit,
  systemdUnitStatus,
  systemdUnitName,
  systemdUserUnitDir,
  systemdPlatformRefusal,
  unlinkedRefusalText,
  workerChecks,
  SYSTEMD_FORWARDABLE_ENV,
} from "../lib/watch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const EXPECTED_UNIT = `# Written by \`morning watch install --systemd\`. Remove it with
# \`morning watch uninstall --systemd\` — that also hands back a held claim.
[Unit]
Description=morning worker for /srv/acme repo
Wants=network-online.target
After=network-online.target
# launchd never gives up on a KeepAlive job; neither does this.
StartLimitIntervalSec=0

[Service]
Type=simple
WorkingDirectory=/srv/acme repo
ExecStart="/usr/bin/node" "/opt/morning/bin/morning.js" "watch" "--repo" "/srv/acme repo" "--interval" "15"
Environment="PATH=/usr/local/bin:/usr/bin:/bin"
Environment="HOME=/home/op"
Environment="NO_COLOR=1"
Environment="MORNING_CREDENTIAL_STORE=file"
Restart=always
# Bounds a restart storm, as ThrottleInterval 30 does for launchd.
RestartSec=30
# SIGTERM reaches the worker alone; its handler releases the claim. 60s, as
# ExitTimeOut 60 in the launchd agent, before anything left is killed.
KillSignal=SIGTERM
KillMode=mixed
TimeoutStopSec=60
StandardOutput=append:/home/op/.local/state/morning/watch-acme.log
StandardError=append:/home/op/.local/state/morning/watch-acme.log

[Install]
WantedBy=default.target
`;

const FIXED = {
  repo: "/srv/acme repo",
  node: "/usr/bin/node",
  cli: "/opt/morning/bin/morning.js",
  logPath: "/home/op/.local/state/morning/watch-acme.log",
  path: "/usr/local/bin:/usr/bin:/bin",
  home: "/home/op",
  env: { MORNING_CREDENTIAL_STORE: "file" },
  intervalSec: 15,
};

/** A systemctl that remembers what it was asked and holds one unit's state. */
function fakeSystemctl({ startsAlive = true, unavailable = false } = {}) {
  const calls = [];
  let active = false;
  const fn = (args) => {
    calls.push(args.join(" "));
    if (unavailable) return { ok: false, status: 1, stdout: "", stderr: "", unavailable: true };
    const verb = args[1];
    if (verb === "restart" && startsAlive) active = true;
    if (verb === "disable") active = false;
    if (verb === "show") {
      return {
        ok: true,
        status: 0,
        stderr: "",
        unavailable: false,
        stdout: active
          ? `LoadState=loaded\nActiveState=active\nSubState=running\nMainPID=${process.pid}\nUnitFileState=enabled\n`
          : "LoadState=loaded\nActiveState=inactive\nSubState=dead\nMainPID=0\nUnitFileState=disabled\n",
      };
    }
    return { ok: true, status: 0, stdout: "", stderr: "", unavailable: false };
  };
  fn.calls = calls;
  return fn;
}

const noLinger = () => ({ ok: true, status: 0, stdout: "no\n", stderr: "", unavailable: false });
const WORKABLE = { verdict: "workable", findings: [] };

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "morning-systemd-"));
  const repo = join(root, "repo");
  mkdirSync(repo);
  return {
    root,
    repo,
    unitDir: join(root, "config", "systemd", "user"),
    logPath: join(root, "state", "morning", "watch.log"),
  };
}

describe("a worker that stays on is a systemd unit with the launchd posture", () => {
  test("the unit is byte-for-byte the launchd posture", () => {
    assert.equal(renderSystemdUnit(FIXED), EXPECTED_UNIT);
  });

  test("rendering is deterministic — install can say 'unchanged' truthfully", () => {
    assert.equal(renderSystemdUnit(FIXED), renderSystemdUnit(FIXED));
  });

  test("a key that is not posture is refused, whatever the installing shell holds", () => {
    /* MORNING_HOME joined on 2026-10-07 — a reviewed, named widening: it is a
     * directory name (as HOME, already in every unit is), its value is held to
     * lib/paths.js morningHome() and to the credential-value check at render
     * time, and without it a unit installed under MORNING_HOME read another
     * link. Every key below is still refused; the list of refused keys grew. */
    assert.deepEqual([...SYSTEMD_FORWARDABLE_ENV].sort(), [
      "MORNING_CREDENTIAL_STORE",
      "MORNING_HOME",
      "STWIN_ALLOW_SAME_UID_PARTICIPANT",
      "STWIN_PARTICIPANT_SAME_UID",
    ]);
    // No forwardable NAME is secret-shaped. (CREDENTIAL_STORE names a store kind, never a credential.)
    for (const key of SYSTEMD_FORWARDABLE_ENV) {
      assert.doesNotMatch(key.replace(/^MORNING_CREDENTIAL_STORE$/, ""), /KEY|TOKEN|SECRET|PASS|AUTH|CRED|COOKIE|SESSION|PRIVATE/,
        `${key} is on the systemd allowlist and its name reads like a secret`);
    }
    for (const key of [
      "ANTHROPIC_API_KEY", "MORNING_CLI_TOKEN", "OPENAI_API_KEY",
      "SUPABASE_SERVICE_ROLE_KEY", "GITHUB_TOKEN", "GH_TOKEN", "AWS_SECRET_ACCESS_KEY",
      "STWIN_TOKEN", "MORNING_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "NPM_TOKEN", "DATABASE_URL",
    ]) {
      assert.throws(
        () => renderSystemdUnit({ ...FIXED, env: { [key]: "anything" } }),
        new RegExp(`refusing to put ${key} in a systemd unit`),
      );
    }
  });

  test("a credential-shaped value is refused under any key", () => {
    assert.throws(
      () => renderSystemdUnit({ ...FIXED, env: { MORNING_CREDENTIAL_STORE: "sk-ant-api03-abcdefghijklmnop" } }),
      /looks like a credential/,
    );
    assert.throws(
      () => renderSystemdUnit({ ...FIXED, path: "/bin:/stwin_0123456789abcdef0123" }),
      /looks like a credential/,
    );
  });

  test("a secret in the installing process's environment never reaches the unit", () => {
    const prior = process.env.ANTHROPIC_API_KEY;
    const planted = "sk-ant-planted-NEVER-IN-A-UNIT-0000";
    process.env.ANTHROPIC_API_KEY = planted;
    try {
      const { path: _p, ...rest } = FIXED;
      const unit = renderSystemdUnit({ ...rest, path: "/usr/bin:/bin" });
      assert.ok(!unit.includes(planted));
      assert.ok(!unit.includes("ANTHROPIC_API_KEY"));
    } finally {
      if (prior === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prior;
    }
  });

  test("a value cannot end its directive and start another", () => {
    assert.throws(
      () => renderSystemdUnit({ ...FIXED, repo: "/srv/x\nExecStartPre=/bin/rm -rf /" }),
      /line break or NUL/,
    );
    assert.throws(() => renderSystemdUnit({ ...FIXED, repo: "relative/repo" }), /absolute path/);
  });

  test("specifiers, $ and quotes are neutralised in the command line", () => {
    const unit = renderSystemdUnit({ ...FIXED, repo: '/srv/100% "q" $HOME' });
    assert.match(unit, /^ExecStart=.* "--repo" "\/srv\/100%% \\"q\\" \$\$HOME" /m);
    assert.match(unit, /^WorkingDirectory=\/srv\/100%% "q" \$HOME$/m);
  });

  test("on macOS --systemd refuses with a sentence that names launchd — lib and CLI", () => {
    assert.match(systemdPlatformRefusal("darwin"), /--systemd is for Linux; this machine is darwin .*launchd/);
    assert.match(systemdPlatformRefusal("win32"), /needs Linux with systemd; this machine is win32/);
    assert.equal(systemdPlatformRefusal("linux"), null);
    const s = sandbox();
    try {
      const r = installSystemdWatchUnit({ repo: s.repo, platform: "darwin", unitDir: s.unitDir, logPath: s.logPath, target: WORKABLE });
      assert.equal(r.ok, false);
      assert.equal(r.action, "refused");
      assert.ok(!existsSync(s.unitDir), "a refused install wrote something");
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  });

  test("the CLI refuses `watch install --systemd` on this Mac before asking anything else",
    { skip: process.platform !== "darwin" && "the refusal is the darwin path" }, () => {
      const home = mkdtempSync(join(tmpdir(), "morning-systemd-cli-"));
      try {
        const r = spawnSync(process.execPath, [join(ROOT, "bin", "morning.js"), "watch", "install", "--systemd", "--repo", home], {
          encoding: "utf8",
          env: { PATH: process.env.PATH, HOME: home, MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1" },
          timeout: 30_000,
        });
        assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
        assert.match(r.stderr, /--systemd is for Linux; this machine is darwin/);
        assert.doesNotMatch(r.stdout + r.stderr, /not linked/, "the platform refusal must come before the link check");
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });

  test("install writes the unit, asks systemd to reload, enable and restart, then waits for a live pid", () => {
    const s = sandbox();
    try {
      const systemctl = fakeSystemctl();
      const r = installSystemdWatchUnit({
        repo: s.repo, platform: "linux", systemctl, loginctl: noLinger,
        unitDir: s.unitDir, logPath: s.logPath, target: WORKABLE,
        node: "/usr/bin/node", cli: "/opt/morning/bin/morning.js", path: "/usr/bin:/bin", home: "/home/op",
        env: { MORNING_CREDENTIAL_STORE: "file" },
      });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.action, "installed");
      assert.equal(r.pid, process.pid);
      assert.equal(r.linger, false, "linger off must be reported, not assumed on");
      const unit = systemdUnitName(s.repo);
      const writes = systemctl.calls.filter((c) => !c.includes(" show "));
      assert.deepEqual(writes, ["--user daemon-reload", `--user enable ${unit}`, `--user restart ${unit}`]);
      const written = readFileSync(join(s.unitDir, unit), "utf8");
      assert.match(written, /^Restart=always$/m);
      assert.match(written, /^Environment="MORNING_CREDENTIAL_STORE=file"$/m);

      // Second install of the same unit with a live worker: nothing written, nothing restarted.
      const before = systemctl.calls.length;
      const again = installSystemdWatchUnit({
        repo: s.repo, platform: "linux", systemctl, loginctl: noLinger,
        unitDir: s.unitDir, logPath: s.logPath, target: WORKABLE,
        node: "/usr/bin/node", cli: "/opt/morning/bin/morning.js", path: "/usr/bin:/bin", home: "/home/op",
        env: { MORNING_CREDENTIAL_STORE: "file" },
      });
      assert.equal(again.action, "unchanged");
      assert.deepEqual(systemctl.calls.slice(before).filter((c) => !c.includes(" show ")), []);
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  });

  test("install refuses a forwarded secret before writing anything", () => {
    const s = sandbox();
    try {
      const systemctl = fakeSystemctl();
      const r = installSystemdWatchUnit({
        repo: s.repo, platform: "linux", systemctl, loginctl: noLinger,
        unitDir: s.unitDir, logPath: s.logPath, target: WORKABLE,
        env: { ANTHROPIC_API_KEY: "sk-ant-api03-abcdefghijklmnop" },
      });
      assert.equal(r.ok, false);
      assert.equal(r.action, "refused");
      assert.ok(!existsSync(join(s.unitDir, systemdUnitName(s.repo))));
      assert.deepEqual(systemctl.calls.filter((c) => !c.includes(" show ")), []);
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  });

  test("systemctl that cannot be run is a failed install that says the unit is written — not a success", () => {
    const s = sandbox();
    try {
      const r = installSystemdWatchUnit({
        repo: s.repo, platform: "linux", systemctl: fakeSystemctl({ unavailable: true }), loginctl: noLinger,
        unitDir: s.unitDir, logPath: s.logPath, target: WORKABLE, settle: { budgetMs: 0 },
      });
      assert.equal(r.ok, false);
      assert.equal(r.action, "failed");
      assert.match(r.error, /systemctl could not be run .* is written, and nothing started it/);
      const st = systemdUnitStatus({ repo: s.repo, systemctl: fakeSystemctl({ unavailable: true }), unitDir: s.unitDir, logPath: s.logPath });
      assert.equal(st.installed, true);
      assert.equal(st.running, false);
      assert.equal(st.systemctl_unavailable, true, "unavailable must be UNKNOWN on the status, never a plain 'not running'");
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  });

  test("uninstall stops and disables first, then removes the unit and reloads", async () => {
    const s = sandbox();
    try {
      const systemctl = fakeSystemctl();
      installSystemdWatchUnit({
        repo: s.repo, platform: "linux", systemctl, loginctl: noLinger,
        unitDir: s.unitDir, logPath: s.logPath, target: WORKABLE,
      });
      const mark = systemctl.calls.length;
      const r = await uninstallSystemdWatchUnit({ repo: s.repo, platform: "linux", systemctl, unitDir: s.unitDir, logPath: s.logPath });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.action, "removed");
      const unit = systemdUnitName(s.repo);
      assert.deepEqual(
        systemctl.calls.slice(mark).filter((c) => !c.includes(" show ")),
        [`--user disable --now ${unit}`, "--user daemon-reload"],
      );
      assert.ok(!existsSync(join(s.unitDir, unit)));
      const refused = await uninstallSystemdWatchUnit({ repo: s.repo, platform: "darwin", systemctl, unitDir: s.unitDir });
      assert.equal(refused.action, "refused");
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  });

  test("the unit lives where systemd looks for user units", () => {
    assert.equal(systemdUserUnitDir({ env: {}, home: "/home/op" }), "/home/op/.config/systemd/user");
    assert.equal(systemdUserUnitDir({ env: { XDG_CONFIG_HOME: "/x" }, home: "/home/op" }), "/x/systemd/user");
  });

  test("doctor on Linux asks systemd about an installed unit instead of saying nothing supervises it", () => {
    const s = sandbox();
    const launchctl = () => ({ ok: false, status: 1, stdout: "", stderr: "", unavailable: false });
    try {
      const none = workerChecks(s.repo, { platform: "linux", agents: [], launchctl, systemd: { unitDir: s.unitDir, systemctl: fakeSystemctl() } });
      const noneRow = none.find((c) => c.name === "Worker on shift");
      assert.equal(noneRow.state, "warn");
      assert.match(noneRow.detail, /runs only while a terminal window is open/);
      assert.match(noneRow.detail, /no systemd unit for this repo either .*`morning watch install --systemd`/, "on Linux the supervisor that exists must be named");

      const systemctl = fakeSystemctl();
      installSystemdWatchUnit({ repo: s.repo, platform: "linux", systemctl, loginctl: noLinger, unitDir: s.unitDir, logPath: s.logPath, target: WORKABLE });
      const on = workerChecks(s.repo, { platform: "linux", agents: [], launchctl, systemd: { unitDir: s.unitDir, systemctl } });
      const onRow = on.find((c) => c.name === "Worker on shift");
      assert.equal(onRow.state, "pass", onRow.detail);
      assert.match(onRow.detail, new RegExp(`pid ${process.pid} alive`));

      const dead = fakeSystemctl({ startsAlive: false });
      const off = workerChecks(s.repo, { platform: "linux", agents: [], launchctl, systemd: { unitDir: s.unitDir, systemctl: dead } });
      const offRow = off.find((c) => c.name === "Worker on shift");
      assert.equal(offRow.state, "warn");
      assert.match(offRow.detail, /installed but NO LIVE PROCESS/);
      assert.match(offRow.fix, new RegExp(`systemctl --user restart ${systemdUnitName(s.repo).replace(/\./g, "\\.")}`));
    } finally {
      rmSync(s.root, { recursive: true, force: true });
    }
  });
});

describe("an unlinked or expired worker is told the truth about its own platform", () => {
  const expired = { credential: { state: "expired", expires_at: "2026-09-11T00:00:00Z" }, error: "the cloud credential expired on 2026-09-11" };
  const never = { error: "not linked" };

  test("Linux --systemd install: no Mac, and the next command is the one that works there", () => {
    for (const r of [expired, never]) {
      const text = unlinkedRefusalText(r, { install: true, systemd: true, platform: "linux" });
      assert.doesNotMatch(text, /Mac|launchd/, text);
      assert.match(text, /morning watch install --systemd(?![\w-])/, text);
    }
  });

  test("Linux foreground worker with an expired credential: restarted by systemd, not launchd", () => {
    const text = unlinkedRefusalText(expired, { install: false, platform: "linux" });
    assert.doesNotMatch(text, /Mac|launchd/, text);
    assert.match(text, /on this machine/);
    assert.match(text, /morning watch install --systemd. is restarted by systemd/);
  });

  test("another platform names no supervisor it does not have", () => {
    const text = unlinkedRefusalText(expired, { install: false, platform: "win32" });
    assert.doesNotMatch(text, /Mac|launchd|systemd/, text);
  });

  test("the Mac keeps its own words", () => {
    const text = unlinkedRefusalText(expired, { install: true, platform: "darwin" });
    assert.match(text, /on this Mac/);
    assert.match(text, /then: morning watch install$/);
    assert.match(unlinkedRefusalText(expired, { platform: "darwin" }), /restarted by launchd/);
  });

  test("the bin's systemd install branch asks for the systemd words (wiring)", () => {
    const src = readFileSync(join(ROOT, "bin", "morning.js"), "utf8");
    const branch = src.slice(src.indexOf("if (systemd) {", src.indexOf('sub === "install" || sub === "uninstall"')), src.indexOf("const t = assessWatchTarget(repo);"));
    assert.match(branch, /refuseUnlinked\(repo, \{ install: true, systemd: true \}\)/, "the --systemd install refuses with the launchd sentence");
    assert.match(src, /die\(unlinkedRefusalText\(r, \{ install, systemd, platform: process\.platform \}\)\)/);
  });
});

/**
 * `npm run selfhost` (bin/selfhost.mjs) refuses loudly, and only for a reason.
 *
 * THE OBSERVABLE. For each missing piece — Docker not installed, Docker's
 * daemon not answering, Claude Code not installed — the command exits 3 and
 * prints a line naming that piece and its fix. The SAME command with every
 * piece present exits 0 with "preflight: ok". Both runs must print the
 * preflight banner, which proves the script started: a CLI that never ran and
 * a CLI that refused would otherwise both look like "exit non-zero, no ok"
 * (stwin CLAUDE.md rule 5). `--preflight-only` is the user-facing flag that
 * makes this testable without starting Docker; it runs the same preflight
 * `up` runs.
 *
 * The machine is simulated with shims on PATH: a `docker` that answers
 * `docker info` (or fails it), a `claude` that answers `--version`, `git` and
 * `npm`. Node is the one running this test (process.execPath), so the Node
 * refusal is covered by the unit half below, including NaN.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeSignedIn, nextSteps, preflightRefusals, nodeMajor } from "../scripts/selfhost/lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "selfhost.mjs");
const BANNER = "selfhost: preflight — checking this machine before anything is started";

function shimDir({ docker = "ok", claude = true, morning = "ok", git = true, auth = "in" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "selfhost-shims-"));
  const put = (name, body) => {
    const p = join(dir, name);
    writeFileSync(p, `#!/bin/sh\n${body}\n`);
    chmodSync(p, 0o755);
  };
  if (git) put("git", "exit 0");
  put("npm", "exit 0");
  if (docker === "ok") put("docker", 'if [ "$1" = info ]; then echo 29.0.0; exit 0; fi; exit 0');
  if (docker === "daemon-down") put("docker", 'if [ "$1" = info ]; then echo "Cannot connect to the Docker daemon" >&2; exit 1; fi; exit 0');
  // `claude auth status --json`: "in"/"out" print what Claude Code 2.1 prints;
  // "old" is a Claude Code without the command (usage text, exit 1).
  const status = {
    in: 'echo \'{"loggedIn": true, "authMethod": "oauth_token"}\'; exit 0',
    out: 'echo \'{"loggedIn": false, "authMethod": "none"}\'; exit 0',
    old: 'echo "error: unknown command auth" >&2; exit 1',
  }[auth];
  if (claude) put("claude", `if [ "$1" = --version ]; then echo "9.9.9 (Claude Code)"; exit 0; fi; if [ "$1" = auth ] && [ "$2" = status ]; then ${status}; fi; exit 0`);
  if (morning === "ok") put("morning", 'if [ "$1" = --help ]; then echo "morning — the worker (fixture)"; exit 0; fi; exit 0');
  if (morning === "broken") put("morning", 'echo "Error: Cannot find module" >&2; exit 1');
  return dir;
}

function preflightOnly(shims) {
  const r = spawnSync(process.execPath, [BIN, "up", "--preflight-only"], {
    cwd: ROOT, encoding: "utf8", timeout: 60_000,
    // SESSIONTWIN_MORNING_DIR names a checkout that does not exist, so a real
    // ../morning beside this repository cannot answer for the fixture.
    env: { PATH: shims, HOME: shims, SESSIONTWIN_MORNING_DIR: join(shims, "no-morning-checkout") },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, error: r.error };
}

function harnessRan(r) {
  assert.equal(r.error, undefined, `harness failure: the CLI could not be spawned (${r.error})`);
  assert.ok(r.out.includes(BANNER), `harness failure: bin/selfhost.mjs never reached its preflight:\n${r.out}`);
}

test("POSITIVE CONTROL: with docker, its daemon, claude, morning, git and npm present, preflight passes and nothing starts", () => {
  const shims = shimDir();
  try {
    const r = preflightOnly(shims);
    harnessRan(r);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /preflight: ok — nothing was started/);
    assert.doesNotMatch(r.out, /✗/);
  } finally {
    rmSync(shims, { recursive: true, force: true });
  }
});

test("no docker on PATH: exit 3, names Docker and how to install it, starts nothing", () => {
  const shims = shimDir({ docker: "absent" });
  try {
    const r = preflightOnly(shims);
    harnessRan(r);
    assert.equal(r.code, 3, r.out);
    assert.match(r.out, /✗ docker — Docker is not installed/);
    assert.match(r.out, /Install Docker Desktop/);
    assert.match(r.out, /NOT STARTED/);
    assert.doesNotMatch(r.out, /preflight: ok/);
  } finally {
    rmSync(shims, { recursive: true, force: true });
  }
});

test("docker installed but its daemon is down: exit 3, says the daemon is not answering, not that Docker is missing", () => {
  const shims = shimDir({ docker: "daemon-down" });
  try {
    const r = preflightOnly(shims);
    harnessRan(r);
    assert.equal(r.code, 3, r.out);
    assert.match(r.out, /✗ docker — Docker is installed but its daemon is not answering \(`docker info` exited 1\)/);
    assert.doesNotMatch(r.out, /Docker is not installed/);
  } finally {
    rmSync(shims, { recursive: true, force: true });
  }
});

test("no claude on PATH: exit 3, names Claude Code and the subscription it runs on", () => {
  const shims = shimDir({ claude: false });
  try {
    const r = preflightOnly(shims);
    harnessRan(r);
    assert.equal(r.code, 3, r.out);
    assert.match(r.out, /✗ claude — Claude Code is not on PATH/);
    assert.match(r.out, /your subscription/);
  } finally {
    rmSync(shims, { recursive: true, force: true });
  }
});

test("claude installed but signed out (`claude auth status` loggedIn false): exit 3, names the sign-in and how to do it", () => {
  const shims = shimDir({ auth: "out" });
  try {
    const r = preflightOnly(shims);
    harnessRan(r);
    assert.equal(r.code, 3, r.out);
    assert.match(r.out, /✗ claude — Claude Code is installed but not signed in/);
    assert.match(r.out, /claude auth login/);
    assert.doesNotMatch(r.out, /preflight: ok/);
  } finally {
    rmSync(shims, { recursive: true, force: true });
  }
});

test("a sign-in that cannot be read is said to be NOT checked, with how to check it — not passed as signed in", () => {
  for (const auth of ["old", "in"]) {
    const shims = shimDir({ auth });
    try {
      const r = preflightOnly(shims);
      harnessRan(r);
      assert.equal(r.code, 0, r.out);
      if (auth === "old") {
        assert.match(r.out, /claude sign-in: NOT checked .* check it yourself: `claude auth status`/);
        assert.doesNotMatch(r.out, /\(signed in\)/);
      } else {
        assert.match(r.out, /claude 9\.9\.9 \(Claude Code\) \(signed in\)/);
        assert.doesNotMatch(r.out, /NOT checked/);
      }
    } finally {
      rmSync(shims, { recursive: true, force: true });
    }
  }
});

test("no morning on PATH and no morning checkout: exit 3, names the worker and where to get it", () => {
  const shims = shimDir({ morning: "absent" });
  try {
    const r = preflightOnly(shims);
    harnessRan(r);
    assert.equal(r.code, 3, r.out);
    assert.match(r.out, /✗ morning — the worker `morning` is not on PATH/);
    assert.match(r.out, /Get the worker/);
    // The no-link path leads: `npm link` fails with EACCES (exit 243) for a non-root user.
    assert.match(r.out, /npm ci --prefix packages\/morning/);
    assert.match(r.out, /node packages\/morning\/bin\/morning\.js/);
    assert.doesNotMatch(r.out, /npm ci && npm link/);
    assert.ok(r.out.indexOf("npm ci --prefix packages/morning") < r.out.indexOf("npm link"), r.out);
    assert.doesNotMatch(r.out, /preflight: ok/);
  } finally {
    rmSync(shims, { recursive: true, force: true });
  }
});

test("a morning whose --help exits non-zero is not a worker: exit 3, says it did not run", () => {
  const shims = shimDir({ morning: "broken" });
  try {
    const r = preflightOnly(shims);
    harnessRan(r);
    assert.equal(r.code, 3, r.out);
    assert.match(r.out, /✗ morning — .*`morning --help` exited 1/);
  } finally {
    rmSync(shims, { recursive: true, force: true });
  }
});

/* PROSE IS CODE (stwin CLAUDE.md rule 9). SELF-HOST.md's "What you need" table
 * gives a check command for each thing the command checks, under the sentence
 * that says the command checks them. Each row's check is graded here by the
 * behaviour it claims: with that program missing from PATH, preflight exits 3
 * and names it. A row whose program the command does not check fails this
 * test, whatever the table looks like. Node is the one program a PATH cannot
 * take away (the test runs bin/selfhost.mjs with process.execPath), so it is
 * graded by the unit half above. */
test("SELF-HOST.md claims only checks the command makes: each 'What you need' check, removed, is refused by name", () => {
  const doc = readFileSync(join(ROOT, "SELF-HOST.md"), "utf8");
  const section = doc.split(/^## What you need\s*$/m)[1]?.split(/^## /m)[0] || "";
  const checks = [...section.matchAll(/^\|[^\n]*\|\s*`([a-z][\w-]*)\b[^`]*`\s*\|\s*$/gm)].map((m) => m[1]);
  assert.ok(checks.length >= 5, `harness failure: found ${checks.length} check command(s) in SELF-HOST.md's "What you need" table: ${checks.join(", ")}`);
  assert.ok(checks.includes("morning"), "SELF-HOST.md no longer lists the worker's check");
  assert.match(section, /checks\s+(each|all)\s+of\s+(these|the\s+rows)\s+that\s+(name|have)\s+a\s+check/i, "the sentence under the table must say which rows are checked");
  for (const program of checks.filter((c) => c !== "node")) {
    const shims = shimDir({ docker: program === "docker" ? "absent" : "ok", claude: program !== "claude", morning: program === "morning" ? "absent" : "ok", git: program !== "git" });
    try {
      const r = preflightOnly(shims);
      harnessRan(r);
      assert.equal(r.code, 3, `SELF-HOST.md says the command checks \`${program}\`, but with it missing preflight exited ${r.code}:\n${r.out}`);
      assert.match(r.out, new RegExp(`✗ ${program} — `), `with ${program} missing, preflight did not name it:\n${r.out}`);
    } finally {
      rmSync(shims, { recursive: true, force: true });
    }
  }
});

test("an unknown argument is a usage error (2), never read as a run", () => {
  const r = spawnSync(process.execPath, [BIN, "up", "--frobnicate"], { cwd: ROOT, encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /unknown argument "--frobnicate"/);
});

const HEALTHY = {
  nodeVersion: "v22.22.0", npm: { found: true }, git: { found: true },
  docker: { found: true, daemon: true, detail: "server 29" }, claude: { found: true, detail: "2.1" },
  morning: { found: true, detail: "morning on PATH" },
};

test("unit: a healthy machine has no refusals; each missing piece is exactly one refusal naming it", () => {
  assert.deepEqual(preflightRefusals(HEALTHY), []);
  const whats = (p) => preflightRefusals({ ...HEALTHY, ...p }).map((r) => r.what);
  assert.deepEqual(whats({ docker: { found: false } }), ["docker"]);
  assert.deepEqual(whats({ docker: { found: true, daemon: false, detail: "exited 1" } }), ["docker"]);
  assert.deepEqual(whats({ claude: { found: false } }), ["claude"]);
  assert.deepEqual(whats({ git: { found: false } }), ["git"]);
  assert.deepEqual(whats({ npm: { found: false } }), ["npm"]);
  assert.deepEqual(whats({ nodeVersion: "v20.11.0" }), ["node"]);
  assert.deepEqual(whats({ morning: { found: false } }), ["morning"]);
  assert.deepEqual(whats({ morning: undefined }), ["morning"]);
  assert.deepEqual(whats({ claude: { found: true, signedIn: false } }), ["claude"]);
  assert.deepEqual(whats({ claude: { found: true, signedIn: null } }), [], "an unread sign-in is said, not refused");
});

test("unit: a Node version that cannot be read is refused, not waved through (NaN is not >= 22)", () => {
  assert.ok(Number.isNaN(nodeMajor("banana")));
  for (const v of ["", "banana", undefined, null, "vX.1.2"]) {
    assert.deepEqual(preflightRefusals({ ...HEALTHY, nodeVersion: v }).map((r) => r.what), ["node"], `nodeVersion ${v}`);
  }
  // A daemon state that is anything but `true` is not a running daemon.
  for (const daemon of [undefined, null, "yes", 1]) {
    assert.deepEqual(preflightRefusals({ ...HEALTHY, docker: { found: true, daemon } }).map((r) => r.what), ["docker"]);
  }
  // No probe at all is every refusal, not none.
  assert.equal(preflightRefusals(undefined).length, 6);
});

test("unit: claude's sign-in is read from `claude auth status --json`; anything else is unknown (null), never true", () => {
  assert.equal(claudeSignedIn('{"loggedIn": true, "authMethod": "oauth_token"}\n'), true);
  assert.equal(claudeSignedIn('{"loggedIn": false}'), false);
  for (const junk of ["", undefined, null, "Login method: Claude API account", '{"loggedIn": "yes"}', '{}', "[true]"]) {
    assert.equal(claudeSignedIn(junk), null, String(junk));
  }
});

test("unit: the next steps, without a worker in the checkout, lead with the no-link path", () => {
  const lines = nextSteps({ officeUrl: "http://localhost:8787", functionsUrl: "http://127.0.0.1:54321/functions/v1", founderEmail: "f@example.com", passwordFile: ".selfhost/founder-password", morningBin: null }).join("\n");
  assert.match(lines, /npm ci --prefix packages\/morning`, then run it as `node packages\/morning\/bin\/morning\.js`/);
  assert.doesNotMatch(lines, /npm ci && npm link/);
});

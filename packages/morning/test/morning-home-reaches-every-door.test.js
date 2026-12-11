/**
 * MORNING_HOME REACHES EVERY DOOR — THE GAPS LEFT AFTER THE LANE.
 *
 * test/morning-home-keeps-the-real-home-untouched.test.js proved the paths
 * inside one process follow MORNING_HOME; test/a-worker-installed-under-
 * morning-home-reads-the-same-link.test.js proved the launchd worker and the
 * link / allowlist / fleet messages do. On 2026-10-07 four things still did not:
 *
 *   · scripts/skills-ab.js read `join(homedir(), ".morning", …)` for the
 *     service-role env and the link check — a second resolver beside
 *     lib/paths.js, pairing one state dir's link with another's service key.
 *   · messages still printed `~/.morning/…` whatever MORNING_HOME said:
 *     skills-ab's three, doctor's same-uid disclosure, the shared-credential
 *     disclosure, and the legacy claim-state tombstone.
 *   · `morning watch install --systemd` under MORNING_HOME was REFUSED: the
 *     unit's reviewed env allowlist did not hold MORNING_HOME. It now does — a
 *     directory name, like HOME — and the allowlist still refuses every
 *     secret-shaped key (a-worker-that-stays-on-is-a-systemd-unit.test.js pins
 *     the list and the refusals).
 *   · `npm test` inherited the operator's MORNING_HOME. Measured: with it
 *     exported, two credential suites wrote `cloud.json` and a `cli.token.*`
 *     into it — the operator's live link overwritten by a test fixture. The
 *     test script now blanks it ("" is read as unset), so every suite that
 *     fakes HOME resolves inside that fake HOME.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MOD = (f) => JSON.stringify(join(ROOT, f));

function scratch() {
  return realpathSync(mkdtempSync(join(tmpdir(), "morning-home-doors-")));
}

function inChild(code, env, cwd = tmpdir()) {
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd, env, encoding: "utf8", timeout: 60_000 });
  const line = String(r.stdout || "").split("\n").find((l) => l.startsWith("OUT "));
  assert.ok(line, `the child did not report (exit ${r.status}):\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(line.slice(4));
}

function baseEnv(home) {
  return { HOME: home, PATH: process.env.PATH, USER: process.env.USER || "", TMPDIR: tmpdir(), NO_COLOR: "1", MORNING_CREDENTIAL_STORE: "file" };
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every tracked-shape source file outside test/, vendor/, node_modules/. */
function sources() {
  const out = [];
  for (const dir of ["lib", "bin", "scripts"]) {
    const walk = (d) => {
      for (const n of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, n.name);
        if (n.isDirectory()) walk(p);
        else if (/\.(m?js|cjs)$/.test(n.name)) out.push(p);
      }
    };
    walk(join(ROOT, dir));
  }
  return out;
}

/** Source lines that are code, not comment. */
function codeLines(text) {
  return text.split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => !/^\s*(\*|\/\/|\/\*)/.test(l));
}

test("no second resolver: nothing outside lib/paths.js builds a path from \".morning\"", () => {
  const offenders = [];
  for (const f of sources()) {
    if (f === join(ROOT, "lib", "paths.js")) continue;
    for (const [n, l] of codeLines(readFileSync(f, "utf8"))) {
      if (/["'`]\.morning["'`]/.test(l)) offenders.push(`${relative(ROOT, f)}:${n}: ${l.trim()}`);
    }
  }
  assert.deepEqual(offenders, [], "a morning-owned path joined by hand ignores MORNING_HOME — use lib/paths.js morningHome()");
});

test("no message names ~/.morning regardless: every one goes through morningPathForDisplay()", () => {
  /* The one line that may say it: the refusal that tells them what UNSETTING
   * MORNING_HOME gives them — which is ~/.morning, whatever is set now. */
  const allowed = new Set(["lib/paths.js"]);
  const offenders = [];
  for (const f of sources()) {
    if (allowed.has(relative(ROOT, f))) continue;
    for (const [n, l] of codeLines(readFileSync(f, "utf8"))) {
      if (/~\/\.morning/.test(l)) offenders.push(`${relative(ROOT, f)}:${n}: ${l.trim()}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("skills-ab reads the service env and the link under MORNING_HOME, and says so", () => {
  const base = scratch();
  try {
    const home = join(base, "home");
    const mh = join(base, "isolated");
    mkdirSync(join(home, ".morning"), { recursive: true });
    mkdirSync(mh);
    // The decoy in $HOME/.morning must never be the one read.
    writeFileSync(join(home, ".morning", "sessiontwin-supabase.env"), "SUPABASE_URL=http://decoy\nSUPABASE_SERVICE_ROLE_KEY=decoy\n");
    writeFileSync(join(mh, "sessiontwin-supabase.env"), "SUPABASE_URL=http://real\nSUPABASE_SERVICE_ROLE_KEY=real\n");
    const code = `
      const ab = await import(${MOD("scripts/skills-ab.js")});
      const cloud = await import(${MOD("lib/cloud.js")});
      console.log("OUT " + JSON.stringify({ path: ab.supabaseEnvPath(), shown: ab.supabaseEnvForDisplay(),
        url: ab.loadSupabaseEnv()?.SUPABASE_URL ?? null, link: cloud.cloudConfigPath() }));`;
    const set = inChild(code, { ...baseEnv(home), MORNING_HOME: mh });
    assert.equal(set.path, join(mh, "sessiontwin-supabase.env"));
    assert.equal(set.shown, join(mh, "sessiontwin-supabase.env"));
    assert.equal(set.url, "http://real", "skills-ab read the $HOME/.morning decoy under MORNING_HOME");
    assert.equal(set.link, join(mh, "cloud.json"));
    const unset = inChild(code, baseEnv(home));
    assert.equal(unset.path, join(home, ".morning", "sessiontwin-supabase.env"));
    assert.equal(unset.shown, "~/.morning/sessiontwin-supabase.env", "the default must not print the account's home");
    assert.equal(unset.url, "http://decoy");
    const src = readFileSync(join(ROOT, "scripts", "skills-ab.js"), "utf8");
    assert.match(src, /existsSync\(cloudConfigPath\(\)\)/, "the link check must ask lib/cloud.js where the link is");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("doctor's same-uid disclosure and the shared-credential disclosure name MORNING_HOME when set", () => {
  const base = scratch();
  try {
    const home = join(base, "home");
    const mh = join(base, "isolated");
    mkdirSync(home);
    const code = `
      const d = await import(${MOD("lib/doctor.js")});
      const w = await import(${MOD("lib/watch.js")});
      const iso = d.isolationCheck(
        { require: false, status: "incomplete", participant_user: null, user_source: "none" },
        { ok: true, reason: null });
      const agents = [{ label: "a", repo: "/r/a", running: true }, { label: "b", repo: "/r/b", running: true }];
      const checks = w.workerChecks("/r/a", { platform: "darwin", agents,
        launchctl: () => ({ ok: true, status: 0, stdout: "state = running\\npid = 4242\\n", stderr: "" }) });
      const shared = checks.find((c) => c.name === "Workers on this machine");
      console.log("OUT " + JSON.stringify({ iso: iso.detail, shared: shared?.detail ?? null }));`;
    const set = inChild(code, { ...baseEnv(home), MORNING_HOME: mh });
    assert.match(set.iso, new RegExp(`including ~/\\.stwin and ${esc(mh)};`));
    assert.doesNotMatch(set.iso, /~\/\.morning/);
    assert.ok(set.shared, "the shared-credential disclosure did not render");
    assert.match(set.shared, new RegExp(`\\(${esc(join(mh, "cloud.json"))} \\+ one keychain entry\\)`));
    const unset = inChild(code, baseEnv(home));
    assert.match(unset.iso, /including ~\/\.stwin and ~\/\.morning;/);
    assert.match(unset.shared, /\(~\/\.morning\/cloud\.json \+ one keychain entry\)/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a systemd unit carries MORNING_HOME when set, and only then", () => {
  const base = scratch();
  try {
    const mh = join(base, "isolated");
    const repoDir = join(base, "repo");
    mkdirSync(join(repoDir, ".git"), { recursive: true });
    const code = `
      const w = await import(${MOD("lib/watch.js")});
      const fixed = { repo: "/srv/r", node: "/n", cli: "/c", logPath: "/l", path: "/bin", home: "/h" };
      const tryRender = (env) => { try { return { unit: w.renderSystemdUnit({ ...fixed, env }) }; } catch (e) { return { error: String(e.message) }; } };
      console.log("OUT " + JSON.stringify({
        with: tryRender({ MORNING_CREDENTIAL_STORE: "file", MORNING_HOME: ${JSON.stringify(mh)} }),
        without: tryRender({ MORNING_CREDENTIAL_STORE: "file" }),
        relative: tryRender({ MORNING_HOME: "relative/dir" }),
        inRepo: tryRender({ MORNING_HOME: ${JSON.stringify(join(repoDir, "state"))} }),
        empty: tryRender({ MORNING_HOME: "" }),
        unresolved: tryRender({ MORNING_HOME: ${JSON.stringify(`${mh}/../isolated`)} }),
        secret: tryRender({ MORNING_HOME: "/srv/stwin_0123456789abcdef0123" }),
      }));`;
    const o = inChild(code, baseEnv(base));
    assert.equal(o.with.error, undefined, o.with.error);
    assert.match(o.with.unit, new RegExp(`^Environment="MORNING_HOME=${esc(mh)}"$`, "m"));
    assert.equal(o.without.error, undefined, o.without.error);
    assert.doesNotMatch(o.without.unit, /MORNING_HOME/, "an unset MORNING_HOME must not be minted into the unit");
    assert.match(o.relative.error || "", /MORNING_HOME must be an absolute path/);
    assert.match(o.inRepo.error || "", /inside the git repository/);
    assert.match(o.empty.error || "", /empty MORNING_HOME/);
    assert.match(o.unresolved.error || "", /not the resolved absolute path/);
    assert.match(o.secret.error || "", /looks like a credential/, "MORNING_HOME passes the same credential-value check as every forwarded value");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("`installSystemdWatchUnit` writes MORNING_HOME into the unit on disk, and the CLI no longer refuses it", () => {
  const base = scratch();
  try {
    const mh = join(base, "isolated");
    const repo = join(base, "repo");
    mkdirSync(repo);
    const unitDir = join(base, "cfg", "systemd", "user");
    const code = `
      const w = await import(${MOD("lib/watch.js")});
      let active = false;
      const systemctl = (args) => {
        if (args[1] === "restart") active = true;
        if (args[1] === "show") return { ok: true, status: 0, stderr: "", unavailable: false,
          stdout: active ? "LoadState=loaded\\nActiveState=active\\nSubState=running\\nMainPID=" + process.pid + "\\nUnitFileState=enabled\\n"
                         : "LoadState=loaded\\nActiveState=inactive\\nSubState=dead\\nMainPID=0\\nUnitFileState=disabled\\n" };
        return { ok: true, status: 0, stdout: "", stderr: "", unavailable: false };
      };
      const r = w.installSystemdWatchUnit({ repo: ${JSON.stringify(repo)}, platform: "linux", systemctl,
        loginctl: () => ({ ok: true, status: 0, stdout: "no\\n", stderr: "", unavailable: false }),
        unitDir: ${JSON.stringify(unitDir)}, logPath: ${JSON.stringify(join(base, "log", "w.log"))},
        target: { verdict: "workable", findings: [] },
        node: "/usr/bin/node", cli: "/opt/morning/bin/morning.js", path: "/usr/bin:/bin", home: "/home/op",
        env: { MORNING_CREDENTIAL_STORE: "file", MORNING_HOME: ${JSON.stringify(mh)} } });
      console.log("OUT " + JSON.stringify({ ok: r.ok, error: r.error ?? null, unit_path: r.unit_path }));`;
    const o = inChild(code, baseEnv(base));
    assert.equal(o.ok, true, o.error);
    assert.ok(existsSync(o.unit_path));
    assert.match(readFileSync(o.unit_path, "utf8"), new RegExp(`^Environment="MORNING_HOME=${esc(mh)}"$`, "m"));
    const cli = readFileSync(join(ROOT, "bin", "morning.js"), "utf8");
    assert.doesNotMatch(cli, /a systemd unit cannot carry it yet/, "the CLI still refuses --systemd under MORNING_HOME");
    assert.match(cli, /installSystemdWatchUnit\(\{[\s\S]*?\n\s+env: installEnv,\n\s+\}\);/,
      "the systemd install does not pass installEnv — MORNING_HOME would not reach the unit");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("`npm test` blanks MORNING_HOME, so no suite writes into the operator's state dir", () => {
  const script = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts.test;
  assert.match(script, /^MORNING_HOME= /, "an exported MORNING_HOME reaches every suite that fakes HOME — and their fixtures land in their real link");
  assert.ok(!process.env.MORNING_HOME,
    `this suite is running with MORNING_HOME=${process.env.MORNING_HOME} — every test that fakes HOME is writing there. Run it through \`npm test\`.`);
});

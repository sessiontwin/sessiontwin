/**
 * A FIRST `stwin run` WITHOUT HOOKS NAMES THE WAY OUT THAT EXISTS.
 *
 * The quickstart is init → start → hooks install → run. A stranger who skips
 * `hooks install` meets this, measured through the CLI before this test:
 *
 *   stwin run           ✗ ABANDONED — no participant could be handed the mission
 *                         → stwin hooks install --claude
 *   stwin hooks install   "mission is ABANDONED — hooks govern only during
 *                         EXECUTING; `stwin run` takes it there"      ← false
 *   stwin run           ✗ ABANDONED — terminal
 *   stwin start "…"     ✗ a mission already exists here — `stwin status` or
 *                         delete .stwin                               ← and deleting
 *                         .stwin deletes .stwin/hooks/ with it
 *
 * Nothing takes an ABANDONED mission back to EXECUTING; the mission is over and
 * the way on is a new one. So:
 *   - `hooks install` over a terminal phase says the mission is over and names
 *     `stwin start`, and never says `stwin run` takes it there;
 *   - the start refusal over a live mission says that deleting .stwin deletes
 *     .stwin/hooks/, so `stwin hooks install` has to be re-run after `stwin start`;
 *   - and, end to end, an ABANDONED mission → hooks install → start → run now
 *     LAUNCHES the participant. The participant is a stub `claude` on PATH that
 *     leaves a marker outside the repository and exits; no real agent runs, no
 *     real HOME, keychain or key store is touched.
 *
 * CHANGED 2026-10-20 BY D11 (spec/decisions/B3.json): the first run without
 * hooks no longer ABANDONS. It refuses before any launch, exits 12, and leaves
 * the mission EXECUTING — so the journey above shortened to init → start → run
 * (refused) → hooks install → run, with no second `stwin start`. That is the
 * first test below. The ABANDONED branch of `hooks install` is still reachable
 * (a cancelled run abandons) and is still asserted, word for word, by the second.
 * CONTROL: over an EXECUTING mission, `hooks install` keeps its own sentence.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

function repo(prefix) {
  const dir = scratch(prefix);
  const home = scratch(prefix + "home-");
  const keys = scratch(prefix + "keys-");
  const bin = scratch(prefix + "bin-");
  const out = scratch(prefix + "out-");
  const marker = join(out, "participant-ran");
  // A stub `claude`: what `governed()` keys on is the binary's NAME, so this is
  // refused for missing hooks exactly as the real one is, and launched exactly
  // as the real one is once they exist. It does no work.
  writeFileSync(join(bin, "claude"),
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "0.0.0 (stub)"; exit 0; fi\necho ran >> '${marker}'\nexit 0\n`,
    { mode: 0o755 });
  const g = (...a) => {
    const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `harness failure — git ${a.join(" ")}: ${r.stderr}`);
    return r;
  };
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "f.txt"), "x\n");
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = scrubbedStwinEnv({
    HOME: home, STWIN_KEY_HOME: keys, STWIN_REPO: dir, NO_COLOR: "1",
    MORNING_HOME: join(home, ".morning"),
    PATH: `${bin}:${process.env.PATH}`,
  });
  const cli = (...args) => spawnSync(process.execPath, [CLI, ...args],
    { cwd: dir, encoding: "utf8", env, timeout: 180000, stdio: ["ignore", "pipe", "pipe"] });
  const must = (what, ...args) => {
    const r = cli(...args);
    assert.equal(r.status, 0, `harness failure — ${what} exited ${r.status}\n${plain(r.stdout)}\n${plain(r.stderr)}`);
    return r;
  };
  const runOnce = () => cli("run", "--failover", "claude-code", "--max-launches", "1");
  return { dir, g, cli, must, runOnce, marker };
}

function startedWithoutHooks(m) {
  m.must("stwin init", "init", "--done-when", "test -f README.md");
  m.g("add", "-A"); m.g("commit", "-q", "-m", "contract");
  m.must("stwin start", "start", "write a readme");
}

describe("a run without hooks names the real way out", () => {
  // D11 changed this journey: the run without hooks used to end ABANDONED and
  // need a second `stwin start`. Every assertion that the refusal names the fix
  // and that the participant did not run is kept; what changed is the phase it
  // leaves behind and the command that goes on.
  test("init → start → run (no hooks) refuses without abandoning → hooks install → run launches", () => {
    const m = repo("stwin-nohooks-journey-");
    startedWithoutHooks(m);

    const first = m.runOnce();
    const firstOut = plain(first.stdout) + plain(first.stderr);
    assert.match(firstOut, /refused before any launch — no participant could be handed the mission/,
      `harness failure — the first run was supposed to refuse for missing hooks:\n${firstOut}`);
    assert.match(firstOut, /stwin hooks install --claude/, "harness failure — this is not the missing-hooks refusal");
    assert.ok(!existsSync(m.marker), "harness failure — the participant ran without hooks");
    assert.equal(first.status, 12, `a refusal before any launch must exit 12, got ${first.status}:\n${firstOut}`);
    assert.doesNotMatch(firstOut, /ABANDONED/, `the missing-hooks refusal still abandoned the mission:\n${firstOut}`);

    const hooks = m.must("stwin hooks install", "hooks", "install");
    const hooksOut = plain(hooks.stdout);
    assert.match(hooksOut, /the mission here is EXECUTING — these hooks govern it from the next tool call/,
      `after a refused run the mission must still be live, and hooks install must say they govern it:\n${hooksOut}`);
    assert.doesNotMatch(hooksOut, /is over/, `hooks install called a live mission over:\n${hooksOut}`);

    const again = m.runOnce();
    const againOut = plain(again.stdout) + plain(again.stderr);
    assert.ok(existsSync(m.marker),
      `with hooks installed, the SAME mission's run still did not launch the participant:\n${againOut}`);
    assert.doesNotMatch(againOut, /ABANDONED — terminal/, "the re-run met a terminal mission");
  });

  test("an ABANDONED mission → hooks install names `stwin start` → start → run launches", () => {
    const m = repo("stwin-nohooks-abandoned-");
    startedWithoutHooks(m);
    // A cancel pending at the next start is the human decision `* → ABANDONED`
    // asks for, and it is checked before any participant is looked for — so it
    // abandons whether or not the hooks are there.
    m.must("stwin cancel", "cancel", "--reason", "stop");
    const first = m.runOnce();
    const firstOut = plain(first.stdout) + plain(first.stderr);
    assert.match(firstOut, /ABANDONED/, `harness failure — the cancelled run did not abandon:\n${firstOut}`);
    assert.ok(!existsSync(m.marker), "harness failure — the participant ran on a cancelled mission");

    const hooks = m.must("stwin hooks install", "hooks", "install");
    const hooksOut = plain(hooks.stdout);
    assert.doesNotMatch(hooksOut, /`stwin run` takes it there/,
      `hooks install told the operator \`stwin run\` takes an ABANDONED mission back to EXECUTING:\n${hooksOut}`);
    assert.match(hooksOut, /ABANDONED/, `hooks install did not name the phase:\n${hooksOut}`);
    assert.match(hooksOut, /over/, `hooks install did not say the mission is over:\n${hooksOut}`);
    assert.match(hooksOut, /stwin start/, `hooks install did not name the way on — a new mission:\n${hooksOut}`);

    const second = m.cli("start", "write a readme");
    assert.equal(second.status, 0,
      `the new mission the hooks message names was refused (exit ${second.status}):\n${plain(second.stderr)}`);
    assert.ok(existsSync(join(m.dir, ".stwin", "hooks", "pre-tool.mjs")), "starting the next mission removed the hooks");

    const again = m.runOnce();
    const againOut = plain(again.stdout) + plain(again.stderr);
    assert.ok(existsSync(m.marker),
      `with hooks installed and a new mission, the run still did not launch the participant:\n${againOut}`);
    assert.doesNotMatch(againOut, /ABANDONED — terminal/, "the run met the old terminal mission, not the new one");
  });

  test("the start refusal says deleting .stwin deletes the hooks, and what to re-run", () => {
    const m = repo("stwin-nohooks-delete-");
    startedWithoutHooks(m);
    m.must("stwin hooks install", "hooks", "install");
    const again = m.cli("start", "second");
    const err = plain(again.stderr);
    assert.notEqual(again.status, 0, "harness failure — a second mission was started over a live one");
    // The existing message is pinned elsewhere and stays a prefix.
    assert.match(err, /a mission already exists here — `stwin status` or delete \.stwin/);
    assert.match(err, /\.stwin\/hooks/, `the refusal did not say that deleting .stwin deletes the hooks:\n${err}`);
    assert.match(err, /stwin hooks install[^\n]*after[^\n]*stwin start/,
      `the refusal did not say to re-run \`stwin hooks install\` after \`stwin start\`:\n${err}`);
  });

  test("CONTROL: over an EXECUTING mission, hooks install keeps its own sentence", () => {
    const m = repo("stwin-nohooks-control-");
    startedWithoutHooks(m);
    const hooks = m.must("stwin hooks install", "hooks", "install");
    assert.match(plain(hooks.stdout), /the mission here is EXECUTING — these hooks govern it from the next tool call/);
    assert.doesNotMatch(plain(hooks.stdout), /is over/);
  });
});

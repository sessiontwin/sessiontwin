// A tool morning calls ready is one stwin can hand over to.
//
// `which()` searches beyond PATH on purpose — beside the running node and in
// $HOME/.local/bin — so a launchd worker whose PATH is the launchd default
// (/usr/bin:/bin:/usr/sbin:/sbin) still finds `codex` or `claude`. But the stwin
// child morning spawns asked its own question: participant.js available() runs
// `command -v` against PATH only. So morning advertised cli://codex, said it was
// "on PATH", claimed the mission — and stwin refused it at handover: "codex is
// not on PATH". executor-ready.js was rewritten once to close exactly that
// failure; the beyond-PATH search reopened it. Audit F259.
//
// The spawner now sees the directories the probe searched: the env morning
// hands every stwin child carries them on PATH. This test asks both questions
// in a child with launchd's default PATH, the second one through a real stwin
// child spawned by lib/stwin.js.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LAUNCHD_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
let home;

before(() => {
  home = mkdtempSync(join(tmpdir(), "morning-handover-"));
  mkdirSync(join(home, ".local", "bin"), { recursive: true });
  const fake = join(home, ".local", "bin", "codex");
  writeFileSync(fake, "#!/bin/sh\necho codex 1.0\n");
  chmodSync(fake, 0o755);
});

after(() => rmSync(home, { recursive: true, force: true }));

test("under launchd's PATH, morning's 'ready' and stwin's available() agree", () => {
  const participant = join(dirname(createRequire(import.meta.url).resolve("stwin/package.json")), "src", "participant.js");
  // What stwin itself asks, run as the stwin child morning would spawn.
  const probe = join(home, "stwin-available-probe.mjs");
  writeFileSync(probe, [
    `const p = await import(${JSON.stringify(pathToFileURL(participant).href)});`,
    'const a = p.DEFAULT_ADAPTERS.find((x) => x.id === "codex");',
    "console.log(JSON.stringify(p.available(a)));",
  ].join("\n"));
  const src = `
    const er = await import(${JSON.stringify(pathToFileURL(join(ROOT, "lib", "executor-ready.js")).href)});
    const st = await import(${JSON.stringify(pathToFileURL(join(ROOT, "lib", "stwin.js")).href)});
    const child = await st.stwinAsync([], { repo: ${JSON.stringify(home)}, inherit: false, bin: ${JSON.stringify(probe)} });
    console.log(JSON.stringify({
      morning_on_path: er.executorOnPath("cli://codex"),
      stwin_available: JSON.parse(child.stdout.trim().split("\\n").pop()),
    }));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", src], {
    env: { PATH: LAUNCHD_PATH, HOME: home }, encoding: "utf8", timeout: 60_000,
  });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout.trim().split("\n").pop());
  // Guards the guard: the probe does find the tool beyond PATH.
  assert.equal(o.morning_on_path.ok, true, JSON.stringify(o));
  assert.equal(o.stwin_available.ok, o.morning_on_path.ok,
    `morning says cli://codex is ${o.morning_on_path.detail}; stwin says: ${JSON.stringify(o.stwin_available)}`);
});

/**
 * launchd `morning watch` failed doctor ("no production CLI tools on PATH")
 * while the same PATH in a terminal listed `claude`. The old `which()` spawned
 * `/usr/bin/which` (a csh script) and that miss under no-TTY is how a live
 * worker went off shift.
 *
 * Distinguishing pair: PATH contains only a scratch dir with an executable
 * named `claude` — so `spawnSync("which")` cannot even find `/usr/bin/which`.
 * Walking PATH returns the scratch binary. A name that is not there is null.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { which } from "../lib/which.js";

test("which walks PATH and does not need the which(1) binary", () => {
  const dir = join(tmpdir(), `morning-which-${process.pid}`);
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, "claude");
  writeFileSync(bin, "#!/bin/sh\nexit 0\n");
  chmodSync(bin, 0o755);
  const prev = process.env.PATH;
  process.env.PATH = dir;
  try {
    assert.equal(which("claude"), bin);
    assert.equal(which("no-such-bin"), null);
    assert.equal(which("../escape"), null);
  } finally {
    process.env.PATH = prev;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("which still finds node when launchd PATH is only /usr/bin:/bin", () => {
  const prev = process.env.PATH;
  process.env.PATH = "/no-such-launchd-path";
  try {
    assert.equal(which("node"), process.execPath);
    assert.equal(which("no-such-bin"), null);
  } finally {
    process.env.PATH = prev;
  }
});

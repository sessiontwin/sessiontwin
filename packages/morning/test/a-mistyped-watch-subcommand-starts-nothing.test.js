/**
 * A mistyped `morning watch` subcommand starts nothing (F264).
 *
 * `morning watch` dispatched only install / uninstall / status; any other word
 * was ignored and the FOREGROUND worker started in the current directory. So
 * `morning watch uninstal` — typed to take the worker off shift — put one ON
 * shift, claiming real missions in whatever directory the terminal was in, with
 * none of the assessWatchTarget checks `install` runs. `morning watch
 * ~/code/app` likewise ignored the path and watched cwd.
 *
 * Unlinked temp HOME: before the fix each of these reached the foreground
 * branch's "not linked" gate; a linked Mac went on past it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "morning.js");

function watch(t, args) {
  const home = mkdtempSync(join(tmpdir(), "f264-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const r = spawnSync(process.execPath, [BIN, "watch", ...args], {
    env: { ...process.env, HOME: home, MORNING_CREDENTIAL_STORE: "file" },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

for (const word of ["uninstal", "statu", "/some/other/repo"]) {
  test(`\`morning watch ${word}\` is refused by name and never reaches the foreground worker`, (t) => {
    const { code, out } = watch(t, [word]);
    assert.notEqual(code, 0);
    assert.match(out, new RegExp(`unknown watch subcommand "${word.replace(/[/.]/g, "\\$&")}"`),
      `an unknown word was not refused:\n${out}`);
    assert.doesNotMatch(out, /not linked|Morning watch — claiming/, `it went on to the foreground worker:\n${out}`);
    assert.match(out, /--repo <path>/, "the refusal says how to name a repo");
  });
}

test("CONTROL: a bare `morning watch` still means the foreground worker", (t) => {
  const { code, out } = watch(t, []);
  assert.notEqual(code, 0);
  assert.match(out, /not linked/, "an unlinked Mac is refused at the foreground gate, as before");
});

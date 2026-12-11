// An unreachable plane does not crash the CLI.
//
// A linked Mac whose plan cache is stale (or never written) refreshes it
// before `morning usage`, `morning watch` and `morning run`. cloudPost rethrows
// every non-timeout fetch error, and maybeRefreshCloudPlan did not catch it —
// so an offline laptop, a DNS failure, or a refused connection ended all three
// with a raw undici stack: `usage` could not answer from the cache, `run
// --no-cloud` never ran, and `watch` started at boot before Wi-Fi died and was
// relaunched by launchd every 30 s. `connect` and `link` already caught the same
// refresh ("(link kept)"). Audit F258.
//
// The plane here is 127.0.0.1:9 — connection refused on loopback, no network.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PARTICIPANT_ENV } from "./helpers/participant-env.mjs";
// PARTICIPANT_ENV: `morning run`'s isolation gate comes before init and before
// the meter. Without it the run gets past the gate only where an isolated
// participant user resolves on its own (`stwin-agent`, provisioned on the
// author's Mac); on a CI runner it is refused at the gate, before anything this
// file looks at (test/helpers/participant-env.mjs).

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "morning.js");
let w;

function morning(args) {
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: "utf8",
    timeout: 60_000,
    env: {
      ...PARTICIPANT_ENV,
      HOME: join(w, "home"),
      PATH: `${join(w, "bin")}:/usr/bin:/bin`,
      MORNING_CREDENTIAL_STORE: "file",
    },
  });
}

before(() => {
  w = mkdtempSync(join(tmpdir(), "morning-offline-"));
  for (const d of ["home", "bin", "repo"]) mkdirSync(join(w, d));
  writeFileSync(join(w, "bin", "codex"), "#!/bin/sh\necho codex-fake 1.0\n");
  chmodSync(join(w, "bin", "codex"), 0o755);
  execFileSync("git", ["init", "-q", join(w, "repo")]);
  const linked = morning(["link", "--token", "stwin_fakefakefake", "--workspace", "w1", "--api", "http://127.0.0.1:9"]);
  assert.equal(linked.status, 0, `link failed — the premise:\n${linked.stderr}`);
});

after(() => rmSync(w, { recursive: true, force: true }));

test("`morning usage` answers from the cache when the plane is unreachable", () => {
  const r = morning(["usage"]);
  assert.doesNotMatch(r.stderr, /TypeError: fetch failed/, r.stderr);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /runs this month|unlimited/);
  assert.match(r.stderr, /plan refresh failed/, "the failure must be said, not swallowed");
});

test("`morning run --no-cloud` is not killed by the plan refresh", () => {
  const r = morning(["run", "fix it", "--repo", join(w, "repo"), "--executor", "cli://codex", "--no-cloud"]);
  assert.doesNotMatch(r.stderr, /TypeError: fetch failed/, r.stderr);
  assert.match(r.stdout, /◆ Morning run/, `the run never started:\n${r.stderr}`);
});

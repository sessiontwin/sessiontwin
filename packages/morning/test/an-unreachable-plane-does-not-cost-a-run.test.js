// An unreachable plane does not cost a run.
//
// `cloudPost` (lib/cloud.js) answers a timeout with `{ok:false, timedOut}` but
// rethrows every other transport error — a refused connection, a DNS failure,
// a dropped Wi-Fi. `cloudStart` passed that throw straight through, and
// neither of its callers catches it:
//
//   · lib/run.js `runMission` — the `cloudStart` call in the fresh, non-claimed
//     branch. `bin/morning.js` has already called `recordRun()`, and the refund
//     beside `runMission` runs only on a RETURNED result, so the throw left
//     through `main().catch(die)` as a raw undici stack and the free run stayed
//     spent. run.js's own comment under that call promises the opposite: "a
//     network error ... keeps its long-standing 'continue locally' behaviour".
//   · lib/fleet.js `runFleet` — after `stwin fleet init` has already written the
//     fleet's opening events, so the throw left a half-initialised fleet repo.
//
// Both callers already treat `{ok:false}` (not skipped) as "continue locally"
// — run.js prints "cloud start failed: … (continuing locally)", fleet.js runs
// with no mission id. The fix is in `cloudStart` alone; `cloudPost`'s contract
// for every other caller is unchanged.
//
// Measured on main before the fix (2026-10-08): `morning run` against a link
// to 127.0.0.1:1 printed `TypeError: fetch failed` with four `    at ` frames,
// exited 1 through `die`, and `morning usage` afterwards read "1/3 runs".
//
// The plane is 127.0.0.1:1 — connection refused on loopback, no network.
// Every HOME is a temp dir and the credential store is a file (PROMPT.md §3).

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PARTICIPANT_ENV } from "./helpers/participant-env.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, "..", "bin", "morning.js");
const DEAD_PLANE = "http://127.0.0.1:1";
const TOKEN = "stwin_" + "a".repeat(40);

let w;
const saved = {};

before(() => {
  w = mkdtempSync(join(tmpdir(), "morning-plane-down-"));
  for (const d of ["unit-home", "home", "bin", "repo"]) mkdirSync(join(w, d));
  for (const k of ["HOME", "MORNING_HOME", "MORNING_CREDENTIAL_STORE"]) saved[k] = process.env[k];
});

after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(w, { recursive: true, force: true });
});

test("cloudStart answers a refused connection with {ok:false, network:true} instead of throwing", async () => {
  process.env.HOME = join(w, "unit-home");
  process.env.MORNING_HOME = join(w, "unit-home", ".morning");
  process.env.MORNING_CREDENTIAL_STORE = "file";
  const { saveCloudConfig, cloudStart, isLinked } = await import("../lib/cloud.js");
  saveCloudConfig({ token: TOKEN, workspace_id: "ws1", api_base: DEAD_PLANE });
  assert.equal(isLinked(), true, "premise: the temp machine is linked, so cloudStart really posts");

  let remote;
  try {
    remote = await cloudStart({ goal: "g", repo: "r" });
  } catch (e) {
    assert.fail(`cloudStart threw instead of answering — ${e?.message || e}`);
  }
  assert.equal(remote.ok, false);
  assert.equal(remote.network, true, JSON.stringify(remote));
  // Not `skipped`: run.js prints a skipped start as nothing at all, and a
  // failed start must be said ("cloud start failed: … (continuing locally)").
  assert.equal(remote.skipped, false, JSON.stringify(remote));
  assert.equal(typeof remote.error, "string");
  assert.match(remote.error, /fetch failed|ECONNREFUSED/, remote.error);
  assert.notEqual(remote.timedOut, true, "a refusal is not a timeout — cloudPost owns that shape");
});

function morning(args) {
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: "utf8",
    timeout: 120_000,
    env: {
      HOME: join(w, "home"),
      PATH: `${join(w, "bin")}:${dirname(process.execPath)}:/usr/bin:/bin`,
      MORNING_CREDENTIAL_STORE: "file",
      // This file tests the cloud start, not isolation: the fake participant
      // runs same-uid, so the launch never reaches `sudo -n -u stwin-agent`.
      ...PARTICIPANT_ENV,
    },
  });
}

test("`morning run` against an unreachable plane continues locally — no stack trace, no die path", () => {
  writeFileSync(join(w, "bin", "codex"), "#!/bin/sh\necho codex-fake 1.0\n");
  chmodSync(join(w, "bin", "codex"), 0o755);
  execFileSync("git", ["init", "-q", join(w, "repo")]);
  const linked = morning(["link", "--token", TOKEN, "--workspace", "ws1", "--api", DEAD_PLANE]);
  assert.equal(linked.status, 0, `link failed — the premise:\n${linked.stderr}`);

  const r = morning(["run", "g", "--repo", join(w, "repo"), "--executor", "cli://codex", "--done-when", "true"]);
  assert.notEqual(r.status, null, `morning run was killed (signal ${r.signal}) — no exit code to read`);
  assert.match(r.stdout, /◆ Morning run/, `the run never started — the premise:\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /TypeError: fetch failed/, r.stderr);
  assert.doesNotMatch(r.stderr, /^ {4}at /m, `a stack trace reached the operator:\n${r.stderr}`);
  // The start failure is SAID, in run.js's own continue-locally words.
  assert.match(r.stderr, /cloud start failed: .*\(continuing locally\)/, r.stderr);
  // Whatever the local run then did, it ended through runMission's returned
  // result — the path that can refund — never through main().catch(die).
  if (r.status !== 0) {
    assert.match(r.stderr, /✗ stopped at \S+/, `exit ${r.status} did not come from a returned result:\n${r.stderr}`);
  }
});

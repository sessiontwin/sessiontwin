// A missing repo path is named.
//
// `stwin()` and `stwinAsync()` in lib/stwin.js spawn the stwin CLI with
// `cwd: repo`. When that directory does not exist the spawn itself fails —
// spawnSync sets `r.error` (ENOENT) and writes nothing to stdout or stderr —
// and both wrappers dropped that error. So a first-hour typo in the project
// path, `morning run "…" --repo ~/projcet`, printed `✗ stopped at init` and
// nothing after it, and `morning report --repo /nonexistent` printed nothing
// at all and exited 1. The same empty string is what a claimed mission sends
// to Mission Control as its reason.
//
// The bar: the failure names the path and says it does not exist, and stays
// a failure (ok:false, non-zero status). A path that exists but is a file is
// named as not a directory. A spawn that fails for a reason other than the
// cwd (a node binary that is gone) is not mislabelled as a missing directory.
//
// HOME and MORNING_HOME are temp dirs, the credential store is a file, and the
// child env is built from nothing (PROMPT.md §3). Nothing here gets past init,
// so no participant launches.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import * as S from "../lib/stwin.js";

const { stwin, stwinAsync } = S;

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, "..", "bin", "morning.js");

let w;
let home;
let missing;

before(() => {
  w = mkdtempSync(join(tmpdir(), "morning-missing-repo-"));
  home = join(w, "home");
  mkdirSync(home);
  missing = `/does-not-exist-${randomBytes(6).toString("hex")}`;
});

after(() => rmSync(w, { recursive: true, force: true }));

function morning(args) {
  const env = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home,
    MORNING_HOME: join(home, ".morning"),
    MORNING_CREDENTIAL_STORE: "file",
    STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
    STWIN_PARTICIPANT_SAME_UID: "1",
    NO_COLOR: "1",
    TMPDIR: tmpdir(),
  };
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd: w,
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
}

test("morning run --repo <missing> names the path and says it does not exist", () => {
  const r = morning(["run", "g", "--executor", "cli://script", "--repo", missing]);
  const out = `${r.stdout}\n${r.stderr}`;
  assert.notEqual(r.status, 0, out);
  assert.ok(r.stderr.includes(missing), `stderr does not name ${missing}:\n${r.stderr}`);
  assert.match(r.stderr, /does not exist/, r.stderr);
  assert.match(r.stderr, /--repo/, "the way out names --repo");
});

test("morning report --repo <missing> names the path instead of printing nothing", () => {
  const r = morning(["report", "--repo", missing]);
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes(missing), `stderr does not name ${missing}:\n${r.stderr}`);
  assert.match(r.stderr, /does not exist/, r.stderr);
});

test("stwin() returns the spawn error in stderr, and stays a failure", () => {
  const r = stwin(["report"], { repo: missing });
  assert.equal(r.ok, false);
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.length > 0, "stderr is empty");
  assert.ok(r.stderr.includes(missing), r.stderr);
  assert.match(r.stderr, /ENOENT/, r.stderr);
  assert.match(r.stderr, /does not exist/, r.stderr);
});

test("stwinAsync() returns the same named reason", async () => {
  const r = await stwinAsync(["report"], { repo: missing, inherit: false });
  assert.equal(r.ok, false);
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes(missing), r.stderr);
  assert.match(r.stderr, /does not exist/, r.stderr);
});

test("a repo path that is a file is named as not a directory", () => {
  const file = join(w, "not-a-dir.txt");
  writeFileSync(file, "x");
  const r = stwin(["report"], { repo: file });
  assert.equal(r.ok, false);
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes(file), r.stderr);
  assert.match(r.stderr, /not a directory/, r.stderr);
  assert.doesNotMatch(r.stderr, /does not exist/, r.stderr);
});

test("a spawn error with an existing repo and a missing node is not called a missing directory", () => {
  assert.equal(typeof S.describeSpawnError, "function", "lib/stwin.js exports describeSpawnError");
  const err = Object.assign(new Error("spawnSync /gone/node ENOENT"), { code: "ENOENT" });
  const msg = S.describeSpawnError(err, { repo: w, exe: join(w, "gone", "node") });
  assert.ok(msg.includes(w), msg);
  assert.match(msg, /ENOENT/);
  assert.match(msg, /node/);
  assert.ok(msg.includes(join(w, "gone", "node")), msg);
  assert.doesNotMatch(msg, /does not exist; pass --repo/, msg);
});

test("a run that succeeds carries no spawn-error text", () => {
  const r = stwin(["--version"], { repo: w });
  assert.doesNotMatch(r.stderr, /could not run stwin/);
});

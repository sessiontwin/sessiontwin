/**
 * A FAIL WHOSE COMMAND PRINTED NOTHING STILL SAYS WHAT FAILED.
 *
 * The most common done-when a stranger writes is a probe: `test -f out.txt`,
 * `grep -q ready status`, `diff a b`. Those exit non-zero and print nothing.
 * `failureLine("")` is `""`, so on main 6b2c3d5 the FAIL's whole `detail` was
 * the empty string — a stranger's first verdict said FAIL and gave no command,
 * no exit code, nothing to act on. `stwin init`'s own probe (`tryCommand`) had
 * the same hole one file over: `exits 1 — ` with nothing after the dash.
 *
 * The verdict and the status are unchanged; only the evidence is no longer
 * empty. A command that DID print keeps its own words (pinned below), so this
 * is a fallback and not a rewrite of every FAIL.
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { verify } from "../src/verify.js";
import { tryCommand } from "../src/init.js";

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "stwin-silent-fail-"));
  made.push(dir);
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"], ["config", "commit.gpgsign", "false"]])
    execFileSync("git", a, { cwd: dir, stdio: "ignore" });
  writeFileSync(join(dir, "README"), "x\n");
  writeFileSync(join(dir, "loud.mjs"), "process.stderr.write('Error: the widget is not there\\n'); process.exit(3);\n");
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", "seed"], { cwd: dir, stdio: "ignore" });
  return dir;
}

const graded = (dir, run) =>
  verify({ outcomes: [{ id: "done-when", run }], invariants: [] }, dir, { executor: "participant", verifier: "independent" });

describe("a silent FAIL names its command and its exit code", () => {
  test("THE DEFECT: `test -f missing.txt` FAILs with the command and the exit code in the detail", () => {
    const r = graded(repo(), "test -f missing.txt");
    const res = r.results.find((x) => x.id === "done-when");
    assert.equal(res.status, "FAIL", `the file is not there, so this is a real FAIL — got ${res.status}: ${res.detail}`);
    assert.equal(r.verdict, "FAIL");
    assert.ok(String(res.detail).trim().length > 0, "a FAIL with an empty detail tells the stranger nothing");
    assert.match(res.detail, /`test -f missing\.txt`/, `the command is not named: ${JSON.stringify(res.detail)}`);
    assert.match(res.detail, /exited 1\b/, `the exit code is not named: ${JSON.stringify(res.detail)}`);
    assert.match(res.detail, /printed nothing/);
  });

  test("a FAIL that printed something keeps its own words", () => {
    const r = graded(repo(), "node loud.mjs");
    const res = r.results.find((x) => x.id === "done-when");
    assert.equal(res.status, "FAIL");
    assert.match(res.detail, /the widget is not there/);
    assert.doesNotMatch(res.detail, /printed nothing/);
  });

  test("init's probe names the command and the exit code when it printed nothing", () => {
    const r = tryCommand(repo(), "test -f missing.txt");
    assert.equal(r.ran, true);
    assert.equal(r.ok, false);
    assert.match(r.detail, /`test -f missing\.txt`/, `the command is not named: ${JSON.stringify(r.detail)}`);
    assert.match(r.detail, /exited 1\b/, `the exit code is not named: ${JSON.stringify(r.detail)}`);
    assert.match(r.detail, /printed nothing/);
  });

  test("init's probe keeps the failing line when there is one", () => {
    const r = tryCommand(repo(), "node loud.mjs");
    assert.equal(r.ok, false);
    assert.match(r.detail, /exits 3 — Error: the widget is not there/);
  });
});

// morning writes its self-critique as the operator; the participant must not
// choose where that write lands.
//
// Found 2026-09-28 by audit (F218). Under the isolated posture the participant
// runs as `stwin-agent` and can write inside the repo. It plants
// `.sessiontwin/self-critique.md` as a symlink to a file it cannot write
// itself (the operator's `~/.morning/*`, a shell rc file, a tracked source
// file). After the run `syncToCloud` calls `writeSelfCritique` as the
// operator, and `writeFileSync` followed the link and replaced the target
// with the document — part of which (the changed file names) the participant
// chooses. The same holds for `.sessiontwin` itself planted as a symlink to a
// directory outside the repo.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, lstatSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { writeSelfCritique } from "../lib/self-critique.js";

const made = [];
process.on("exit", () => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const EVENTS = [{ type: "MissionCreated", payload: { goal: "g", contract: {} } }];

function setup() {
  const root = mkdtempSync(join(tmpdir(), "sc-sym-"));
  made.push(root);
  const repo = join(root, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const operatorFile = join(root, "operator-home-file"); // stands for ~/.zshrc, ~/.morning/…, a tracked source file
  writeFileSync(operatorFile, "OPERATOR DATA\n");
  return { root, repo, operatorFile };
}

test("a symlink planted at .sessiontwin/self-critique.md does not make morning overwrite a file outside the repo", () => {
  const { repo, operatorFile } = setup();
  mkdirSync(join(repo, ".sessiontwin"));
  symlinkSync(operatorFile, join(repo, ".sessiontwin", "self-critique.md"));
  const out = writeSelfCritique(repo, { events: EVENTS });
  assert.equal(readFileSync(operatorFile, "utf8"), "OPERATOR DATA\n",
    "morning wrote the self-critique THROUGH the planted symlink, clobbering a file outside the repository");
  // The link itself is replaced by morning's own regular file, so the reader
  // that follows never digests the participant's target either.
  assert.ok(out, "a planted file link is replaced, not a reason to write nothing");
  assert.equal(lstatSync(out.absPath).isSymbolicLink(), false);
  assert.match(readFileSync(out.absPath, "utf8"), /no model was consulted/);
});

test("a .sessiontwin planted as a symlink to a directory outside the repo is refused", () => {
  const { root, repo } = setup();
  const outside = join(root, "operator-dir");
  mkdirSync(outside);
  symlinkSync(outside, join(repo, ".sessiontwin"));
  const out = writeSelfCritique(repo, { events: EVENTS });
  assert.equal(out, null, "a directory that is not a real directory in the repo is not written into");
  assert.equal(existsSync(join(outside, "self-critique.md")), false,
    "morning wrote the self-critique into a directory outside the repository");
});

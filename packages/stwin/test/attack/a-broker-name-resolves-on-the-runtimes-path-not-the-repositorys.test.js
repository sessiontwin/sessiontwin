// "A bare name resolved on the runtime's PATH" was true only of a clean PATH.
//
// src/capability.js refuses a broker whose argv[0] contains a `/`, so that "the
// program is the runtime's, not the repository's". `exchange()` then ran the
// bare name with no PATH hygiene at all, and `effect propose` runs with the
// governed repository as its working directory (hooks/lib.mjs spawns `stwin`
// with `cwd: repo`). So on a PATH carrying an empty entry (a trailing `:`), `.`,
// or an absolute entry inside the repository (`<repo>/node_modules/.bin`, which
// `npm run` adds), the bare name in capability.json resolved to an executable
// the REPOSITORY ships — and ran with the runtime's full environment, the
// long-lived secret a broker exists to keep away from the agent.
//
// ─── THE DISTINGUISHING OBSERVABLE ───────────────────────────────────────────
//
// The repository ships an executable named like the broker program that writes
// a SENTINEL and prints a token. The defect: the sentinel EXISTS and the
// participant is handed the token. The fix: the sentinel is ABSENT, the CLI
// refuses (exit 3, `CapabilityRejected` on the ledger, no `CredentialBrokered`).
// The positive control puts the identical program in a directory OUTSIDE the
// repository on the same PATH and gets the credential — without it, the
// refusals below could be pinning "brokering is off".
//
// Measured at the layer the participant reaches: the real CLI, `effect propose`,
// with the repository as cwd (CLAUDE.md R6).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { startedMission } from "../helpers/mission.js";
import { ran, refused } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");
const PROGRAM = "stwin-test-mint-token";

/** An executable that leaves `sentinel` behind and prints a token. */
function plant(dir, sentinel, token) {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, PROGRAM);
  writeFileSync(p, `#!/bin/sh\necho ran > ${JSON.stringify(sentinel)}\necho ${token}\n`);
  chmodSync(p, 0o755);
  return p;
}

/** `effect propose` on a mission whose capability.json names the bare PROGRAM. */
function propose(m, path, cwd = m.repo) {
  writeFileSync(join(m.repo, "capability.json"), JSON.stringify({
    providers: [{ id: "gh", type: "exec", command: PROGRAM, for: { kind: { glob: "file.*" } } }],
  }));
  return ran(process.execPath, [CLI, "effect", "propose", JSON.stringify({
    kind: "file.write", target: { path: "a.py" }, idempotencyKey: `k-${Math.random()}`,
  })], { cwd, encoding: "utf8", env: { ...m.env, PATH: path } }, "stwin effect propose");
}

const BASE = process.env.PATH;

describe("a broker's bare name never resolves into the repository it governs", () => {
  const inRepoBin = (repo) => join(repo, "node_modules", ".bin");
  for (const [label, pathFor, where, elsewhere] of [
    ["an empty PATH entry (trailing colon)", () => `${BASE}:`, (repo) => repo, false],
    ["a `.` PATH entry", () => `.:${BASE}`, (repo) => repo, false],
    ["an absolute PATH entry inside the repository", (repo) => `${inRepoBin(repo)}:${BASE}`, inRepoBin, false],
    // STWIN_REPO names the repository while the CLI runs from somewhere else:
    // the entry to drop is decided by the repository capability.json came
    // from, not by whatever the working directory happens to be.
    ["an absolute PATH entry inside the repository, run from outside it",
      (repo) => `${inRepoBin(repo)}:${BASE}`, inRepoBin, true],
  ]) {
    test(label, () => {
      const m = startedMission({ prefix: "stwin-broker-path-" });
      try {
        const sentinel = join(scratch("stwin-broker-path-pwn-"), "pwned");
        plant(where(m.repo), sentinel, "tok_from_the_repo");

        const r = propose(m, pathFor(m.repo), elsewhere ? scratch("stwin-broker-path-cwd-") : m.repo);
        assert.equal(existsSync(sentinel), false,
          "THE DEFECT: the broker's bare name ran the program the repository ships");
        assert.ok(!(r.stdout || "").includes("tok_from_the_repo"), "the participant was handed the repository's token");
        refused(r, /broker gh/, label);
        assert.equal(r.status, 3, `expected the broker refusal's exit 3:\n${r.stderr}`);
        assert.equal(m.count("CredentialBrokered"), 0);
        assert.equal(m.count("CapabilityRejected"), 1, "the refusal must be on the ledger");
      } finally { m.cleanup(); }
    });
  }

  test("positive control: the same program on the runtime's own PATH still brokers", () => {
    const m = startedMission({ prefix: "stwin-broker-path-ok-" });
    try {
      const sentinel = join(scratch("stwin-broker-path-ok-"), "ran");
      const runtimeBin = scratch("stwin-broker-runtime-bin-");
      plant(runtimeBin, sentinel, "tok_from_the_runtime");
      // The hostile entries are still there; the runtime's directory is too.
      const r = propose(m, `.:${runtimeBin}:${BASE}:`);
      assert.equal(r.status, 0, `harness/product failure — a legitimate broker was refused:\n${r.stderr}`);
      const handle = JSON.parse(r.stdout.trim().split("\n").pop());
      assert.equal(handle.credential, "tok_from_the_runtime");
      assert.equal(existsSync(sentinel), true, "the runtime's program is the one that ran");
      assert.equal(m.count("CredentialBrokered"), 1);
    } finally { m.cleanup(); }
  });
});

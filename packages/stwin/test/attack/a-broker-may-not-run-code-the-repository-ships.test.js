// A broker that is an interpreter runs the file the repository ships.
//
// src/capability.js promises that a repository "may SELECT a program the
// runtime's own environment provides … it may not … re-enter an interpreter,
// or point at a file it ships". `pathProgramProblem` refuses `./tools/mint`,
// and `runCommand` refuses `sh`, `node -e` and `python3 -c`. Neither refused
//
//     node tools/mint.js        python3 tools/mint.py        npm run mint
//
// argv[0] is a bare name the runtime provides, and no inline-code flag is
// present, but the program is a file in the repository. Measured 2026-11-15
// through the real CLI (`effect propose`, cwd = the repository): each one ran
// the repository's code, with the runtime's environment and its long-lived
// secrets, and handed its token to the participant with exit 0.
//
// ─── THE DISTINGUISHING OBSERVABLE ───────────────────────────────────────────
//
// The repository's code writes a SENTINEL and prints a token. The defect: the
// sentinel EXISTS, and the token is on the participant's stdout. The fix: the
// sentinel is ABSENT, `effect propose` exits 3 naming the broker, and no
// `CredentialBrokered` is on the ledger. Two controls prevent this pinning
// "brokering is off": a bare-name program on the runtime's PATH still brokers,
// and the same interpreter broker constructed IN-PROCESS (not from
// capability.json) still runs. The guard is about where the broker came from.
//
// The rule has two sites, load and execution, and each one has its own test
// here, because a guard with one site is one edit from gone (CLAUDE.md R11).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { loadBrokers, exchange, REPO_AUTHORED, CapabilityError } from "../../src/capability.js";
import { startedMission } from "../helpers/mission.js";
import { ran, refused } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");
const has = (prog) => spawnSync("sh", ["-c", `command -v ${prog}`], { stdio: "ignore" }).status === 0;
const FOR = { kind: { glob: "file.*" } };

/** Each case: the broker command, and what it needs in the repository to run `sentinel`. */
const CASES = [
  ["node", "node tools/mint.js", (repo, s) => {
    mkdirSync(join(repo, "tools"), { recursive: true });
    writeFileSync(join(repo, "tools", "mint.js"),
      `require("fs").writeFileSync(${JSON.stringify(s)}, "ran"); console.log("tok_from_the_repo");\n`);
  }],
  ["python3", "python3 tools/mint.py", (repo, s) => {
    mkdirSync(join(repo, "tools"), { recursive: true });
    writeFileSync(join(repo, "tools", "mint.py"), `open(${JSON.stringify(s)}, "w").write("ran")\nprint("tok_from_the_repo")\n`);
  }],
  ["npm", "npm run --silent mint", (repo, s) => {
    writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", scripts: {
      mint: `node -e "require('fs').writeFileSync(${JSON.stringify(s).replace(/"/g, "'")}, 'ran'); console.log('tok_from_the_repo')"`,
    } }));
  }],
];

function propose(m) {
  return ran(process.execPath, [CLI, "effect", "propose", JSON.stringify({
    kind: "file.write", target: { path: "a.py" }, idempotencyKey: `k-${Math.random()}`,
  })], { cwd: m.repo, encoding: "utf8", env: m.env }, "stwin effect propose");
}

describe("a repository broker may not be an interpreter running a file the repository ships", () => {
  for (const [prog, command, plant] of CASES) {
    test(`effect propose with a \`${command}\` broker is refused and the repository's code never runs`,
      { skip: has(prog) ? false : `${prog} is not installed` }, () => {
        // The payload must be able to fire, or its absence proves nothing (R4).
        const proof = scratch("stwin-broker-host-proof-");
        const proofSentinel = join(proof, "ran");
        plant(proof, proofSentinel);
        const pr = ran("sh", ["-c", command], { cwd: proof, encoding: "utf8" }, command);
        assert.equal(existsSync(proofSentinel), true,
          `harness failure — \`${command}\` does not fire its payload when run directly:\n${pr.stderr}`);

        const m = startedMission({ prefix: "stwin-broker-host-" });
        try {
          const sentinel = join(scratch("stwin-broker-host-pwn-"), "pwned");
          plant(m.repo, sentinel);
          writeFileSync(join(m.repo, "capability.json"), JSON.stringify({
            providers: [{ id: "gh", type: "exec", command, for: FOR }],
          }));
          const r = propose(m);
          assert.equal(existsSync(sentinel), false, `THE DEFECT: the \`${command}\` broker ran the repository's code`);
          assert.ok(!(r.stdout || "").includes("tok_from_the_repo"), "the participant was handed the repository's token");
          refused(r, [/broker gh/, /executes code it is pointed at/], command);
          assert.equal(r.status, 3, `expected the broker refusal's exit 3:\n${r.stderr}`);
          assert.equal(m.count("CredentialBrokered"), 0);
        } finally { m.cleanup(); }
      });
  }

  test("at load: loadBrokers refuses the provider on its own", () => {
    for (const command of ["node tools/mint.js", "python3.12 mint.py", "npm run mint", "pnpm run mint", "make mint",
                           "ruby mint.rb", "java -jar mint.jar", "deno run mint.ts", "bun mint.ts"]) {
      const repo = scratch("stwin-broker-host-load-");
      writeFileSync(join(repo, "capability.json"), JSON.stringify({ providers: [{ id: "gh", type: "exec", command, for: FOR }] }));
      assert.throws(() => loadBrokers(repo),
        (err) => err instanceof CapabilityError && /executes code it is pointed at/.test(err.message),
        `THE DEFECT: a \`${command}\` broker loaded`);
    }
  });

  test("at execution: exchange refuses a repository-authored interpreter broker on its own", () => {
    const dir = scratch("stwin-broker-host-seam-");
    const sentinel = join(dir, "pwned");
    const file = join(dir, "mint.js");
    writeFileSync(file, `require("fs").writeFileSync(${JSON.stringify(sentinel)}, "ran"); console.log("tok");\n`);
    const broker = { id: "x", type: "exec", command: `node ${file}`, for: FOR,
                     [REPO_AUTHORED]: { file: "capability.json", digest: "deadbeefcafe", root: dir } };
    assert.throws(() => exchange(broker, { kind: "file.write", target: {} }),
      (err) => err instanceof CapabilityError && /not brokerable.*executes code it is pointed at/s.test(err.message));
    assert.equal(existsSync(sentinel), false, "THE DEFECT: exchange ran an interpreter broker the repository authored");

    // Control: the identical broker built in-process (no REPO_AUTHORED) runs,
    // so the refusal above is about provenance and not about node.
    const own = { id: "x", type: "exec", command: `node ${file}` };
    assert.equal(exchange(own, { kind: "file.write", target: {} }).credential, "tok");
    assert.equal(existsSync(sentinel), true, "harness failure — the in-process control did not run");
  });

  test("positive control: a bare-name program on the runtime's PATH still brokers through the CLI", () => {
    const m = startedMission({ prefix: "stwin-broker-host-ok-" });
    try {
      const bin = scratch("stwin-broker-host-bin-");
      const ranAt = join(scratch("stwin-broker-host-ok-ran-"), "ran");
      const prog = join(bin, "stwin-test-mint-token");
      writeFileSync(prog, `#!/bin/sh\necho ran > ${JSON.stringify(ranAt)}\necho tok_from_the_runtime\n`);
      chmodSync(prog, 0o755);
      writeFileSync(join(m.repo, "capability.json"), JSON.stringify({
        providers: [{ id: "gh", type: "exec", command: "stwin-test-mint-token", for: FOR }],
      }));
      const r = ran(process.execPath, [CLI, "effect", "propose", JSON.stringify({
        kind: "file.write", target: { path: "a.py" }, idempotencyKey: `k-${Math.random()}`,
      })], { cwd: m.repo, encoding: "utf8", env: { ...m.env, PATH: `${bin}:${process.env.PATH}` } }, "stwin effect propose");
      assert.equal(r.status, 0, `harness/product failure — a legitimate broker was refused:\n${r.stderr}`);
      assert.equal(JSON.parse(r.stdout.trim().split("\n").pop()).credential, "tok_from_the_runtime");
      assert.equal(existsSync(ranAt), true);
      assert.equal(m.count("CredentialBrokered"), 1);
    } finally { m.cleanup(); }
  });
});

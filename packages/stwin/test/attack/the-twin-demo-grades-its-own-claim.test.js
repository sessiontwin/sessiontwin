// `npm run twin` exited 0 whatever the product did.
//
// test/ready-check.sh R10 certifies "demo, night and twin all reach a verified
// end", and for the twin leg the only evidence it had was the exit code of
// `demo/twin.sh`. That script never checked one: no `set -e`, every `stwin`
// call's status discarded, "approved (nN)" printed unconditionally, and a last
// line — `if [ -f … ]; then rm …; fi` — that yields 0. Measured 2026-10-01 on a
// copy of the runtime:
//
//   the Twin planted to never approve   night 10 printed "queued for decision"
//                                        — the README's headline moment did
//                                        not happen — exit 0
//   bin/stwin.js replaced by `exit 1`    "approved (n2)" … "approved (n9)"
//                                        printed over a dead runtime — exit 0
//
// So the gate could not fail for any product defect. The claim the script makes
// is narrow and checkable: nine human approvals were recorded, and the tenth
// identical question was answered by the Twin, not queued. These cases assert
// the script grades exactly that, with a healthy control first — a plant that
// fails is only evidence if the unplanted script passes on the same machine.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Copy the runtime without the demo's mutable scratch trees, so a previous
 *  run's finished mission is not inherited. Same reasoning as demo-kill-scope. */
function copyRuntime(to) {
  mkdirSync(to, { recursive: true });
  for (const d of ["bin", "src", "demo", "hooks"]) cpSync(join(ROOT, d), join(to, d), { recursive: true });
  cpSync(join(ROOT, "package.json"), join(to, "package.json"));  // "type":"module" — Node 18 does not guess
  for (const scratch of ["repo", "twin-repo"]) rmSync(join(to, "demo", scratch), { recursive: true, force: true });
}

/** Run the real demo/twin.sh in a copy, after `plant` has had its way with it. */
function twin(plant) {
  const base = mkdtempSync(join(tmpdir(), "stwin-twin-grade-"));
  try {
    const copy = join(base, "stwin");
    copyRuntime(copy);
    plant(copy);
    const r = ran("bash", [join(copy, "demo", "twin.sh")], {
      cwd: copy, encoding: "utf8", timeout: 240000,
      env: { ...scrubbedStwinEnv(), STWIN_KEY_HOME: join(base, "keys") },
    }, "demo/twin.sh");
    return { status: r.status, out: (r.stdout || "") + (r.stderr || "") };
  } finally { rmSync(base, { recursive: true, force: true }); }
}

/** Replace exactly one occurrence, and fail as a HARNESS error if it is not
 *  there — a plant that silently did not apply would make the red cases below
 *  pass for a script that never saw a defect. */
function plantIn(file, from, to) {
  const src = readFileSync(file, "utf8");
  assert.equal(src.split(from).length, 2,
    `harness failure — the plant site ${JSON.stringify(from)} is not in ${file} exactly once`);
  writeFileSync(file, src.replace(from, to));
}

describe("demo/twin.sh grades its own claim, so R10's exit code means something", () => {
  test("control: the unplanted demo reaches the Twin's answer and exits 0", () => {
    const r = twin(() => {});
    assert.equal(r.status, 0,
      `the healthy demo must pass, or the red cases below prove nothing:\n${r.out.slice(-1200)}`);
    assert.match(r.out, /twin approved/,
      "the healthy demo must show the Twin answering night 10 itself");
  });

  test("a Twin that never approves turns the demo red", () => {
    const r = twin((copy) => plantIn(join(copy, "src", "twin.js"),
      `if (choice === "approve" && !may.includes(rev)) {`,
      `if (choice === "approve") {`));
    assert.doesNotMatch(r.out, /twin approved/,
      "harness failure — the plant did not stop the Twin approving, so this case exercises nothing");
    assert.notEqual(r.status, 0,
      `night 10 was queued for a human instead of answered by the Twin, and twin.sh exited 0 — ` +
      `the demo's one claim did not happen and the gate that runs it saw success:\n${r.out.slice(-1200)}`);
  });

  test("a runtime that fails every call turns the demo red, and no approval is printed", () => {
    const r = twin((copy) => writeFileSync(join(copy, "bin", "stwin.js"),
      `#!/usr/bin/env node\nconsole.error("PLANTED: runtime broken"); process.exit(1);\n`));
    assert.match(r.out, /PLANTED: runtime broken/,
      "harness failure — the planted runtime never ran, so this case exercises nothing");
    assert.doesNotMatch(r.out, /approved \(n\d\)/,
      `twin.sh printed a human approval that the runtime never recorded:\n${r.out.slice(0, 1200)}`);
    assert.notEqual(r.status, 0,
      `every stwin call exited 1 and twin.sh exited 0:\n${r.out.slice(-1200)}`);
  });
});

// A GRADED PYTHON RUN READS NO BYTECODE THE VERIFIER DID NOT MAKE FOR IT.
//
// MEASURED 2026-09-27 on the founder's Mac: Apple's /usr/bin/python3 sets
// sys.pycache_prefix = ~/Library/Caches/com.apple.python whenever HOME is set,
// and reads cached bytecode from there — a directory any same-uid process can
// write. PYTHONDONTWRITEBYTECODE stops writes, not reads. The verifier now gives
// every graded command PYTHONPYCACHEPREFIX = a directory created for that run
// (0700, empty) and removes it afterwards (src/verify.js withFreshPyCache), and
// disables user site-packages (PYTHONNOUSERSITE=1, src/command.js).
//
// DISTINGUISHING OBSERVABLE, asked from INSIDE a real graded command (the only
// place the environment that matters exists): the check passes only if the
// interpreter's cache prefix is a fresh `stwin-pyc-` directory, owner-only and
// empty, and user site-packages are off. Broken → the check exits 1 → FAIL.
// And after verify() returns, that directory no longer exists.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { must } from "../helpers/spawn.js";
import { scratch, scratchInAHole } from "../helpers/scratch.js";
import { verify } from "../../src/verify.js";

const PY = spawnSync("python3", ["-c", "import sys; print(sys.version_info[0])"], { encoding: "utf8" });
const HAVE_PY = PY.status === 0 && PY.stdout.trim() === "3";

// Records what it saw to a file OUTSIDE the checkout (the checkout must stay
// unmodified), then exits 0 only if every property holds.
function probeRepo(outFile) {
  const repo = scratch("stwin-pyc-probe-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]])
    must("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "probe.py"), [
    "import sys, os, stat, json",
    "p = sys.pycache_prefix",
    "ok_prefix = bool(p) and os.path.basename(p).startswith('stwin-pyc-')",
    "st = os.stat(p) if p and os.path.isdir(p) else None",
    "owner_only = bool(st) and stat.S_IMODE(st.st_mode) == 0o700",
    "empty = bool(st) and os.listdir(p) == []",
    "no_user_site = bool(sys.flags.no_user_site)",
    `open(${JSON.stringify(outFile)}, 'w').write(json.dumps({'prefix': p, 'ok_prefix': ok_prefix, 'owner_only': owner_only, 'empty': empty, 'no_user_site': no_user_site}))`,
    "sys.exit(0 if (ok_prefix and owner_only and empty and no_user_site) else 1)",
    "",
  ].join("\n"));
  must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  must("git", ["-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "probe"], { cwd: repo, stdio: "ignore" });
  return repo;
}

describe("the graded interpreter gets a cache nobody else has seen", { skip: HAVE_PY ? false : "NOT_MEASURED: no python3 on this host" }, () => {
  test("fresh, owner-only, empty prefix and no user site — PASS; and the prefix is gone afterwards", () => {
    const out = join(scratchInAHole("stwin-pyc-out-"), "seen.json");
    const repo = probeRepo(out);
    // Round 4 (src/exam.js): the scratch repo's HEAD, which holds probe.py, is the base.
    const r = verify({ outcomes: [{ id: "probe", run: "python3 probe.py" }], invariants: [] }, repo,
      { executor: "participant", verifier: "independent", baseRev: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim() });
    assert.ok(existsSync(out), `HARNESS: the probe never ran (verdict ${r.verdict})`);
    const seen = JSON.parse(readFileSync(out, "utf8"));
    assert.deepEqual({ ok_prefix: seen.ok_prefix, owner_only: seen.owner_only, empty: seen.empty, no_user_site: seen.no_user_site },
      { ok_prefix: true, owner_only: true, empty: true, no_user_site: true }, `the graded interpreter saw ${JSON.stringify(seen)}`);
    assert.equal(r.verdict, "PASS");
    assert.equal(existsSync(seen.prefix), false, `the per-run cache ${seen.prefix} was left behind`);
  });
});

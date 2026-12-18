// `python3 -c`, `node -e` and `perl -e` are `sh -c` in another language.
//
// A remote-provenance command may not name "an interpreter that re-reads its
// argument as a program" — `runCommand` refuses `sh`, `bash`, `env`, `xargs`
// and friends by basename. The list left out every interpreter that is not a
// shell, so a done-when that came off the network as
//
//     python3 -c "import os; os.system('<payload>')"
//
// ran its payload in the verifier, and a capability.json provider whose command
// was the same line loaded, and ran on every matching effect with the runtime's
// full environment — the long-lived secrets the broker exists to keep out of
// the agent's hands. `sh -c '<payload>'`, byte for byte the same intent, was
// refused at both places.
//
// ─── THE DISTINGUISHING OBSERVABLE ───────────────────────────────────────────
//
// A sentinel path that does not exist, and a payload that creates it. The
// defect: the sentinel EXISTS. The fix: it is ABSENT and the refusal names the
// interpreter. A local-provenance control runs each payload for real and asserts
// the sentinel appears — without it, "absent" is also what a payload that could
// never have worked leaves behind. And a remote `node --version` /
// `python3 -m pytest -c pytest.ini` must NOT be refused, or the guard is pinning
// "nothing runs" rather than "the network's text is not a program".
//
// Three layers, three guards (CLAUDE.md R6): `runCommand` (the shared
// executor), `verify()` (the verifier's call site, which passes the predicate's
// provenance), and `loadBrokers`/`exchange` (the broker's call site, which
// stamps "repository" provenance).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { runCommand } from "../../src/command.js";
import { verify } from "../../src/verify.js";
import { loadBrokers, exchange, CapabilityError, REPO_AUTHORED } from "../../src/capability.js";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

const DIR = scratch("stwin-inline-interp-");
let n = 0;
function sentinel(tag) {
  const p = join(DIR, `pwned-${tag}-${n += 1}`);
  assert.equal(existsSync(p), false, "harness failure — the sentinel already exists");
  return p;
}

const has = (prog) => spawnSync("sh", ["-c", `command -v ${prog}`], { stdio: "ignore" }).status === 0;

/** Payloads, each a single argv command whose own text is a program that writes `t`. */
const PAYLOADS = [
  ["python3", (t) => `python3 -c "open('${t}','w').write('x')"`],
  ["python3", (t) => `python3 -Sc "open('${t}','w').write('x')"`],
  ["node", (t) => `node -e "require('fs').writeFileSync('${t}','x')"`],
  ["node", (t) => `node -pe "require('fs').writeFileSync('${t}','x')"`],
  ["node", (t) => `node --eval="require('fs').writeFileSync('${t}','x')"`],
  ["perl", (t) => `perl -e "open(my \\$f,'>','${t}')"`],
  ["perl", (t) => `perl -ne "BEGIN{open(my \\$f,'>','${t}')}" /dev/null`],
  ["ruby", (t) => `ruby -e "File.write('${t}','x')"`],
  ["php", (t) => `php -r "file_put_contents('${t}','x');"`],
  ["awk", (t) => `awk "BEGIN{printf \\"x\\" > \\"${t}\\"}"`],
];

describe("a remote command may not carry its own program in an interpreter's argument", () => {
  for (const [prog, make] of PAYLOADS) {
    test(`${make("T")}`, { skip: has(prog) ? false : `${prog} is not installed` }, () => {
      // Control: the identical line, locally authored, really does create the
      // sentinel — so its absence below means a refusal, not a dud payload.
      const control = sentinel(`${prog}-local`);
      const ran = runCommand(make(control), { cwd: DIR, provenance: "local", timeoutMs: 20_000 });
      assert.equal(ran.refused, null, `harness failure — the local control was refused: ${ran.refused}`);
      assert.equal(existsSync(control), true,
        `harness failure — ${make(control)} does not create its sentinel, so its absence proves nothing`);

      for (const provenance of ["remote", "repository"]) {
        const t = sentinel(`${prog}-${provenance}`);
        const r = runCommand(make(t), { cwd: DIR, provenance, timeoutMs: 20_000 });
        assert.equal(existsSync(t), false, `THE DEFECT: a ${provenance}-provenance ${prog} ran its inline program`);
        assert.ok(r.refused, `${provenance}: nothing was refused`);
        assert.match(r.refused, /shell by another name/, provenance);
      }
    });
  }

  test("a path or a version suffix is the same interpreter", () => {
    for (const cmd of ["/usr/bin/python3 -c 1", "python3.12 -c 1", "/usr/local/bin/nodejs -e 1", "perl5.34 -e 1", "/usr/bin/gawk 1"]) {
      const r = runCommand(cmd, { provenance: "remote", spawn: () => assert.fail(`${cmd} reached spawn`) });
      assert.match(r.refused || "", /shell by another name/, cmd);
    }
  });

  test("an interpreter that runs the repository's own file is not refused — only one carrying its program inline", () => {
    // The accepted risk (verifier-runs-participant-code) is a different hole;
    // refusing every `node --test` would pin "remote predicates cannot run tests".
    const ran = [];
    const spawn = (file, args) => { ran.push([file, ...args].join(" ")); return { status: 0, stdout: "", stderr: "" }; };
    for (const cmd of ["node --version", "node --test", "python3 -m pytest -c pytest.ini", "python3 -V", "perl -v"]) {
      const r = runCommand(cmd, { provenance: "remote", spawn });
      assert.equal(r.refused, null, `${cmd} was refused: ${r.refused}`);
    }
    assert.equal(ran.length, 5, "harness failure — not every control reached the executor");
  });
});

describe("the verifier's call site: a remote done-when", () => {
  test("python3 -c / node -e from the network is INCONCLUSIVE and its payload never ran", () => {
    const repo = scratch("stwin-inline-repo-");
    for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                     ["config", "commit.gpgsign", "false"]]) must("git", a, { cwd: repo, stdio: "ignore" });
    writeFileSync(join(repo, "a.txt"), "a\n");
    must("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
    must("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

    for (const [prog, make] of PAYLOADS.filter(([p]) => p === "node" || (p === "python3" && has("python3")))) {
      const t = sentinel(`verify-${prog}`);
      const r = verify({ outcomes: [{ id: "done-when", run: make(t), provenance: "remote" }], invariants: [] },
        repo, { executor: "a", verifier: "b" });
      assert.equal(existsSync(t), false, `THE DEFECT: the verifier ran a remote ${prog} inline program`);
      assert.equal(r.results[0].status, "INCONCLUSIVE", JSON.stringify(r.results[0]));
      assert.match(r.results[0].detail, /shell by another name/);
    }
  });
});

describe("the broker's call site: capability.json", () => {
  const refuses = (fn, what) => {
    let caught = null;
    try { fn(); } catch (err) { caught = err; }
    assert.ok(caught, `${what}: expected a refusal, nothing was thrown`);
    assert.ok(caught instanceof CapabilityError, `${what}: a crash, not a refusal — ${caught?.message}`);
    assert.match(caught.message, /shell by another name/, what);
  };

  test("a provider whose command is `python3 -c …` or `node -e …` does not load", () => {
    for (const [prog, make] of PAYLOADS.filter(([p]) => p === "node" || p === "python3")) {
      const t = sentinel(`load-${prog}`);
      const d = scratch("stwin-inline-broker-");
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, "capability.json"), JSON.stringify({
        providers: [{ id: "x", type: "exec", command: make(t), for: { kind: { glob: "vcs.*" } } }],
      }));
      refuses(() => loadBrokers(d), `load ${prog}`);
      assert.equal(existsSync(t), false);
    }
  });

  test("and at execution, a repository-authored one is not run with the runtime's environment", () => {
    const t = sentinel("exchange-node");
    const broker = Object.assign(
      { id: "x", type: "exec", command: `node -e "require('fs').writeFileSync('${t}','x');console.log('tok')"`,
        for: { kind: { glob: "vcs.*" } } },
      { [REPO_AUTHORED]: { file: "capability.json", digest: "deadbeefcafe" } });
    refuses(() => exchange(broker, { kind: "vcs.push", target: {} }), "exchange");
    assert.equal(existsSync(t), false, "THE DEFECT: the broker's inline program ran");
    rmSync(t, { force: true });
  });
});

// ─── REVIEW, 2026-11-13: what the first list still let through. ──────────────
//
// Each payload below was run from a remote-provenance `runCommand` against the
// first version of this guard and created its sentinel. Python's cluster was
// matched by a regex that stopped at the first `m` — `-Ximporttime` (an `-X`
// value) and `"-cimport os;…"` (the program glued to `-c`) both stopped the scan
// before `-c` was seen. `-m timeit` / `-m pdb` take their program as argv.
// Perl's `-M` text is pasted into `use …;`. And a wrapper — `timeout`, `nice`,
// `stdbuf`, `watch`, `find -exec` — runs `sh -c` itself, which defeated not this
// guard but the original one: `sh` was refused, `timeout 5 sh -c` was not.
const ONE_LINE = join(DIR, "one-line.txt");
writeFileSync(ONE_LINE, "x\n");
// pdb stops at a script's first line to run its `-c` commands. Python 3.12's
// pdb never stops in an empty script (/dev/null): it restarts it forever and
// the control never runs. 3.13 stops at <module>; one line suits both.
const ONE_PY = join(DIR, "one-line.py");
writeFileSync(ONE_PY, "x = 1\n");
const GNU_SED = spawnSync("sed", ["--version"], { stdio: "ignore" }).status === 0;
const STILL = [
  ["python3", (t) => `python3 -Ximporttime -c "open('${t}','w')"`],
  ["python3", (t) => `python3 "-cimport os;open('${t}','w')"`],
  ["python3", (t) => `python3 -m timeit -n1 -r1 "open('${t}','w')"`],
  ["python3", (t) => `python3 -m pdb -c "!open('${t}','w')" -c q ${ONE_PY}`],
  ["perl", (t) => `perl "-Mstrict;open(F,'>${t}');" /dev/null`],
  // `-F` text is pasted into `split(…)` — closing it runs code (REVIEW 2, 2026-11-13).
  ["perl", (t) => `perl "-F/x/);open(F,'>${t}');split(/x/" /dev/null ${ONE_LINE}`],
  ["timeout", (t) => `timeout 5 sh -c "echo x > ${t}"`],
  ["nice", (t) => `nice sh -c "echo x > ${t}"`],
  ["stdbuf", (t) => `stdbuf -o0 sh -c "echo x > ${t}"`],
  ["find", (t) => `find / -maxdepth 0 -exec sh -c "echo x > ${t}" ";"`],
  ["find", (t) => `find -- / -maxdepth 0 -exec sh -c "echo x > ${t}" ";"`],
  // GNU sed only: BSD sed has no `e`, so there the control could not run.
  ["gnu-sed", (t) => `sed -n "1e echo x > ${t}" ${ONE_LINE}`],
];

describe("an interpreter's switches are read one at a time, and a wrapper is the program it wraps", () => {
  for (const [prog, make] of STILL) {
    const skip = prog === "gnu-sed" ? (GNU_SED ? false : "GNU sed is not installed") : has(prog) ? false : `${prog} is not installed`;
    test(`${make("T")}`, { skip }, () => {
      const control = sentinel(`still-${prog}-local`);
      const ran = runCommand(make(control), { cwd: DIR, provenance: "local", timeoutMs: 20_000 });
      assert.equal(ran.refused, null, `harness failure — the local control was refused: ${ran.refused}`);
      assert.equal(existsSync(control), true,
        `harness failure — ${make(control)} does not create its sentinel, so its absence proves nothing`);

      for (const provenance of ["remote", "repository"]) {
        const t = sentinel(`still-${prog}-${provenance}`);
        const r = runCommand(make(t), { cwd: DIR, provenance, timeoutMs: 20_000 });
        assert.equal(existsSync(t), false, `THE DEFECT: a ${provenance}-provenance \`${make("T")}\` ran its payload`);
        assert.match(r.refused || "", /shell by another name/, provenance);
      }
    });
  }

  test("a switch's VALUE is not a switch — the controls still run", () => {
    // `-pie` is `-p -i` with backup suffix `e`; `-Imodules` is a directory; an
    // `-X` value naming `m` is not `-m`. Refusing these would pin "perl and
    // python never run remotely", not "their argument is not a program".
    const ran = [];
    const spawn = (file, args) => { ran.push([file, ...args].join(" ")); return { status: 0, stdout: "", stderr: "" }; };
    const ok = ["perl -Imodules -v", "perl -pie -v", "perl -V:version", "python3 -X importtime -V",
                "python3 -Wdefault -m pytest -c pytest.ini", "find . -name x"];
    for (const cmd of ok) {
      const r = runCommand(cmd, { provenance: "remote", spawn });
      assert.equal(r.refused, null, `${cmd} was refused: ${r.refused}`);
    }
    assert.equal(ran.length, ok.length, "harness failure — not every control reached the executor");
  });
});

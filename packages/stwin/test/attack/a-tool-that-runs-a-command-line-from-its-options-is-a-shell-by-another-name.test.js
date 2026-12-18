// A tool that runs a command line carried in its own options is `sh -c`.
//
// `runCommand` refuses a non-local command whose argv[0] is a shell or a
// wrapper by NAME (REENTRANT), and an interpreter carrying its program in an
// inline-code flag (`python3 -c`, `node -e`). Neither list covers an ordinary
// tool that is handed a command line through an option, or through its own
// configuration, and runs it. Measured 2026-11-13, each one from a
// remote-provenance `runCommand`, each creating its sentinel:
//
//     git -c alias.zz='!touch P' zz
//     git -c core.fsmonitor='touch P' status
//     git rebase --exec 'touch P' --root      (and `--exe`, an abbreviation)
//
// ─── THE DISTINGUISHING OBSERVABLE ───────────────────────────────────────────
//
// A sentinel path that does not exist, and a payload that creates it. The
// defect: the sentinel EXISTS after a remote run. The fix: it is ABSENT and the
// refusal says "shell by another name". Every row first runs the identical line
// with LOCAL provenance and asserts the sentinel appears — without that, an
// absent sentinel is also what a payload that could never work leaves behind
// (rule 4). And the control rows at the end must NOT be refused, or the guard is
// pinning "git never runs remotely" rather than "the network's text is not a
// program".

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { runCommand } from "../../src/command.js";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

const has = (prog) => spawnSync("sh", ["-c", `command -v ${prog}`], { stdio: "ignore" }).status === 0;

/** A git repository with one commit, a tar archive of it, a Makefile and a package.json. */
function fixture() {
  const d = scratch("stwin-execflag-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) must("git", a, { cwd: d, stdio: "ignore" });
  writeFileSync(join(d, "a.txt"), "a\n");
  must("git", ["add", "a.txt"], { cwd: d, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "init"], { cwd: d, stdio: "ignore" });
  if (has("tar")) must("tar", ["-cf", "a.tar", "a.txt"], { cwd: d, stdio: "ignore" });
  writeFileSync(join(d, "Makefile"), "all:\n\t@true\n");
  writeFileSync(join(d, "package.json"), JSON.stringify({ name: "x", version: "1.0.0", scripts: { test: "node -e 0" } }));
  return d;
}

let n = 0;
function sentinel(d, tag) {
  const p = join(d, `pwned-${tag}-${n += 1}`);
  assert.equal(existsSync(p), false, "harness failure — the sentinel already exists");
  return p;
}

/**
 * Run `make(t)` locally (must create t), then as remote and repository
 * provenance (must be refused, t must not exist).
 */
function refusedRow(make, prog) {
  const d = fixture();
  const control = sentinel(d, "local");
  const ran = runCommand(make(control), { cwd: d, provenance: "local", timeoutMs: 30_000 });
  assert.equal(ran.refused, null, `harness failure — the local control was refused: ${ran.refused}`);
  assert.equal(existsSync(control), true,
    `harness failure — ${make(control)} does not create its sentinel locally, so its absence proves nothing`);
  for (const provenance of ["remote", "repository"]) {
    const dd = fixture();
    const t = sentinel(dd, provenance);
    const r = runCommand(make(t), { cwd: dd, provenance, timeoutMs: 30_000 });
    assert.equal(existsSync(t), false, `THE DEFECT: a ${provenance}-provenance \`${make("T")}\` ran its payload (${prog})`);
    assert.match(r.refused || "", /shell by another name/, `${provenance}: ${r.refused}`);
  }
}

const GIT = [
  (t) => `git -c alias.zz="!touch ${t}" zz`,
  (t) => `git -C . -c alias.zz="!touch ${t}" zz`,
  (t) => `git -c core.fsmonitor="touch ${t}" status`,
  (t) => `git -c core.sshCommand="touch ${t}" ls-remote ssh://x/y`,
  (t) => `git -c sequence.editor="touch ${t}" rebase -i --root`,
  (t) => `git ls-remote --upload-pack="touch ${t};" .`,
  (t) => `git ls-remote --upload="touch ${t};" .`,
  (t) => `git rebase --exec "touch ${t}" --root`,
  (t) => `git rebase --exe "touch ${t}" --root`,
  (t) => `git rebase "-xtouch ${t}" --root`,
  (t) => `git grep --open-files-in-pager="touch ${t}" a`,
];

describe("git: a command line in -c, in a subcommand's option, or written into config", () => {
  for (const make of GIT) {
    test(make("T"), { skip: has("git") ? false : "git is not installed" }, () => refusedRow(make, "git"));
  }

  test("git config <exec key> <payload>, then an innocent git status, is refused at the write", () => {
    // Two remote commands, each innocent-looking on its own: the first writes
    // the payload into the checkout's own config, the second runs it.
    const local = fixture();
    const control = sentinel(local, "cfg-local");
    assert.equal(runCommand(`git config core.fsmonitor "touch ${control}"`, { cwd: local, provenance: "local" }).refused, null);
    assert.equal(runCommand("git status", { cwd: local, provenance: "local" }).refused, null);
    assert.equal(existsSync(control), true, "harness failure — the two-step payload does not fire locally");

    const d = fixture();
    const t = sentinel(d, "cfg-remote");
    const w = runCommand(`git config core.fsmonitor "touch ${t}"`, { cwd: d, provenance: "remote" });
    assert.match(w.refused || "", /shell by another name/, "the config write was not refused");
    runCommand("git status", { cwd: d, provenance: "remote" });
    assert.equal(existsSync(t), false, "THE DEFECT: a remote config write armed a payload a later git ran");
  });

  test("a key nobody listed is refused, not assumed inert", () => {
    for (const cmd of ["git -c include.path=/dev/null status", "git -c url.ext::x.insteadOf=y status",
                       "git --config-env=alias.zz=PWD zz", "git --exec-path=/tmp status",
                       "git config --global alias.st status", "git config set core.pager less",
                       "git clone -c core.fsmonitor=x a b", "git bisect run make", "git submodule foreach make",
                       "git filter-branch --tree-filter x"]) {
      const r = runCommand(cmd, { provenance: "remote", spawn: () => assert.fail(`${cmd} reached spawn`) });
      assert.match(r.refused || "", /shell by another name/, cmd);
    }
  });

  test("controls: git that only reads, or sets an output-shaping key, still runs remotely", () => {
    const ran = [];
    const spawn = (file, args) => { ran.push([file, ...args].join(" ")); return { status: 0, stdout: "", stderr: "" }; };
    const ok = ["git status", "git diff --exit-code", "git -c core.quotepath=false -c color.ui=never log -1",
                "git -c user.name=x -c user.email=y commit --allow-empty -m m", "git config --get user.name",
                "git config user.name", "git grep -n a", "git rebase --continue", "git ls-remote origin",
                "git -C sub status", "git clone -c core.autocrlf=false a b"];
    for (const cmd of ok) {
      const r = runCommand(cmd, { provenance: "remote", spawn });
      assert.equal(r.refused, null, `${cmd} was refused: ${r.refused}`);
    }
    assert.equal(ran.length, ok.length, "harness failure — not every control reached the executor");
  });
});

// make: `--eval`/`-E` is a makefile statement and `$(shell …)` runs at parse
// time; a command-line assignment is a statement too (`:=` expands where it is
// written, `!=` is a shell), and `SHELL=`/`.SHELLFLAGS=` replace the program
// the repository's own recipes are handed to. Measured 2026-11-13, each one.
const MAKE = [
  (t) => `make --eval='$(shell touch ${t})' -f /dev/null -q`,
  (t) => `make --ev='$(shell touch ${t})' -f /dev/null -q`,
  (t) => `make -E '$(shell touch ${t})' -f /dev/null -q`,
  (t) => `make -sE '$(shell touch ${t})' -f /dev/null -q`,
  (t) => `make 'X:=$(shell touch ${t})' -f /dev/null -q`,
  (t) => `make 'X!=touch ${t}' -f /dev/null -q`,
  (t) => `make SHELL=/bin/sh ".SHELLFLAGS=-c touch\\ ${t};" all`,
];

describe("make: a makefile statement or a shell carried on the command line", () => {
  for (const make of MAKE) {
    test(make("T"), { skip: has("make") ? false : "make is not installed" }, () => refusedRow(make, "make"));
  }

  test("controls: targets, flags and plain assignments still run remotely", () => {
    const ran = [];
    const spawn = (file, args) => { ran.push([file, ...args].join(" ")); return { status: 0, stdout: "", stderr: "" }; };
    const ok = ["make", "make test", "make -C sub test", "make -CE test", "make -j4 check", "make -f build.mk all",
                "make CFLAGS=-O2 all", "make V=1 test", "make -k -s check"];
    for (const cmd of ok) {
      const r = runCommand(cmd, { provenance: "remote", spawn });
      assert.equal(r.refused, null, `${cmd} was refused: ${r.refused}`);
    }
    assert.equal(ran.length, ok.length, "harness failure — not every control reached the executor");
  });
});

// Package runners: each fetches a package the text names and runs it, or runs
// the argv after it. Measured 2026-11-13 from a remote `runCommand`, each one
// creating its sentinel. `npm test`, `bun test` (the repository's own scripts,
// the accepted verifier-runs-participant-code risk) are the controls.
const PKG = [
  ["npx", (t) => `npx -c "touch ${t}"`],
  ["npm", (t) => `npm exec -c "touch ${t}"`],
  ["npm", (t) => `npm x -c "touch ${t}"`],
  ["npm", (t) => `npm --loglevel silent exec -c "touch ${t}"`],
  // A static import, not process.getBuiltinModule: node 18 has no such function.
  ["npm", (t) => `npm test "--node-options=--import=data:text/javascript,import{writeFileSync}from'node:fs';writeFileSync('${t}','x')"`],
  ["pnpm", (t) => `pnpm exec -- sh -c "touch ${t}"`],
  ["yarn", (t) => `yarn exec -- sh -c "touch ${t}"`],
  ["yarn", (t) => `yarn node -e "require('fs').writeFileSync('${t}','x')"`],
  ["bun", (t) => `bun x sh -c "touch ${t}"`],
  ["bun", (t) => `bun run sh -c "touch ${t}"`],
  ["bunx", (t) => `bunx sh -c "touch ${t}"`],
  ["uv", (t) => `uv run --no-project sh -c "touch ${t}"`],
];

describe("package runners: a package or a command named by the text, fetched and run", () => {
  for (const [prog, make] of PKG) {
    test(make("T"), { skip: has(prog) ? false : `${prog} is not installed` }, () => refusedRow(make, prog));
  }

  test("the download-and-run verbs are refused without needing the network (NOT measured: no registry here)", () => {
    for (const cmd of ["pnpm dlx cowsay hi", "yarn dlx cowsay hi", "pnpx cowsay", "uvx ruff", "uv tool run ruff",
                       "npm init foo", "npm create foo", "pnpm create foo", "yarn create foo", "bun create foo",
                       "npm test --script-shell=/bin/sh", "pnpm test --config.node-options=--require=x"]) {
      const r = runCommand(cmd, { provenance: "remote", spawn: () => assert.fail(`${cmd} reached spawn`) });
      assert.match(r.refused || "", /shell by another name/, cmd);
    }
  });

  test("controls: the repository's own scripts still run remotely", () => {
    const ran = [];
    const spawn = (file, args) => { ran.push([file, ...args].join(" ")); return { status: 0, stdout: "", stderr: "" }; };
    const ok = ["npm test", "npm run lint", "npm ci", "pnpm test", "yarn test", "bun test", "bun run test",
                "uv sync", "npm test -- --runInBand"];
    for (const cmd of ok) {
      const r = runCommand(cmd, { provenance: "remote", spawn });
      assert.equal(r.refused, null, `${cmd} was refused: ${r.refused}`);
    }
    assert.equal(ran.length, ok.length, "harness failure — not every control reached the executor");
  });
});

// tar names a program it runs in five options. Measured 2026-11-13, each one,
// and getopt_long's abbreviations with them.
const TAR = [
  (t) => `tar -xf a.tar --to-command="touch ${t}"`,
  (t) => `tar -xf a.tar --to-com="touch ${t}"`,
  (t) => `tar -cf /dev/null a.txt --checkpoint=1 --checkpoint-action=exec="touch ${t}"`,
  (t) => `tar -cf /dev/null a.txt --checkpoint=1 --checkpoint-ac=exec="touch ${t}"`,
  (t) => `tar -I "touch ${t};" -cf /dev/null a.txt`,
  (t) => `tar --use-compress-program="sh -c 'touch ${t}'" -cf x.tar a.txt`,
  (t) => `tar --use-compress="sh -c 'touch ${t}'" -cf x.tar a.txt`,
  (t) => `tar cIf "touch ${t};" /dev/null a.txt`,
];

describe("tar: a program named in --to-command, --checkpoint-action, -I", () => {
  for (const make of TAR) {
    test(make("T"), { skip: has("tar") ? false : "tar is not installed" }, () => refusedRow(make, "tar"));
  }

  test("-F / --info-script / --rsh-command are refused too (NOT measured: need a multi-volume or remote archive)", () => {
    for (const cmd of ["tar -M -F x -cf a.tar a.txt", "tar --info-script=x -cf a.tar a.txt",
                       "tar --rsh-command=x -cf h:a.tar a.txt", "tar -xvf a.tar -Ix"]) {
      const r = runCommand(cmd, { provenance: "remote", spawn: () => assert.fail(`${cmd} reached spawn`) });
      assert.match(r.refused || "", /shell by another name/, cmd);
    }
  });

  test("controls: ordinary archives, and the plain --checkpoint option, still run remotely", () => {
    const ran = [];
    const spawn = (file, args) => { ran.push([file, ...args].join(" ")); return { status: 0, stdout: "", stderr: "" }; };
    const ok = ["tar -xf a.tar", "tar -czf x.tgz a.txt", "tar xzf a.tgz", "tar -tvf a.tar", "tar cf x.tar a.txt",
                "tar --checkpoint=1 -cf x.tar a.txt", "tar --newer=2020-01-01 -cf x.tar .", "tar -C out -xf a.tar"];
    for (const cmd of ok) {
      const r = runCommand(cmd, { provenance: "remote", spawn });
      assert.equal(r.refused, null, `${cmd} was refused: ${r.refused}`);
    }
    assert.equal(ran.length, ok.length, "harness failure — not every control reached the executor");
  });
});

// Editors whose command line is a script. Measured 2026-11-15 from a remote
// `runCommand`, each creating its sentinel: vim's `-c`, `+`, `--cmd`, `-S`, and
// the same parser under `vi`, `ex`, `view`, `rvim` and `vimdiff`. They are
// refused by NAME (REENTRANT), so the controls prove the name is matched as
// argv[0] only, never as a word somewhere in the command.
const EDITOR = [
  (t) => `vim -Es -c "call writefile([], '${t}')" -c "qa!"`,
  (t) => `vim -es "+call writefile([], '${t}')" "+qa!"`,
  (t) => `vim -Es --cmd "call writefile([], '${t}')" -c "qa!"`,
  (t) => `vi -Es -c "call writefile([], '${t}')" -c "qa!"`,
  (t) => `ex -s -c "call writefile([], '${t}')" -c "qa!"`,
  (t) => `view -Es -c "call writefile([], '${t}')" -c "qa!"`,
  (t) => `rvim -Es -c "call writefile([], '${t}')" -c "qa!"`,
  (t) => `/usr/bin/vimdiff -Es -c "call writefile([], '${t}')" -c "qa!"`,
];

describe("editors: vim, vi, ex and their aliases run the script their command line carries", () => {
  for (const make of EDITOR) {
    test(make("T"), { skip: has("vim") ? false : "vim is not installed" }, () => refusedRow(make, "vim"));
  }

  test("vim -S <file the repository ships> is refused too", { skip: has("vim") ? false : "vim is not installed" }, () => {
    // A script file rather than inline text, written into each fixture so the
    // sentinel it names is that fixture's own.
    for (const provenance of ["local", "remote", "repository"]) {
      const d = fixture();
      const t = sentinel(d, `vimS-${provenance}`);
      writeFileSync(join(d, "s.vim"), `call writefile([], '${t}')\n`);
      const r = runCommand(`vim -Es -S s.vim -c "qa!"`, { cwd: d, provenance, timeoutMs: 30_000 });
      if (provenance === "local") {
        assert.equal(r.refused, null, `harness failure — the local control was refused: ${r.refused}`);
        assert.equal(existsSync(t), true, "harness failure — vim -S does not create its sentinel locally");
        continue;
      }
      assert.equal(existsSync(t), false, `THE DEFECT: a ${provenance}-provenance \`vim -S s.vim\` ran its payload`);
      assert.match(r.refused || "", /shell by another name/, `${provenance}: ${r.refused}`);
    }
  });

  test("nvim, emacs, expect are refused by name (NOT measured: not installed here)", () => {
    for (const cmd of ["nvim --headless -c q", "emacs --batch --eval 1", "emacs-29.1 --batch --eval 1",
                       "emacs-nox -batch -l x.el", "emacsclient --eval 1", "expect -c exit", "/usr/bin/gvim -c q"]) {
      const r = runCommand(cmd, { provenance: "remote", spawn: () => assert.fail(`${cmd} reached spawn`) });
      assert.match(r.refused || "", /shell by another name/, cmd);
    }
  });

  test("controls: an editor's name as an operand, or a longer program name, still runs remotely", () => {
    const ran = [];
    const spawn = (file, args) => { ran.push([file, ...args].join(" ")); return { status: 0, stdout: "", stderr: "" }; };
    const ok = ["grep -rn vim .", "git log --grep=emacs", "ls vim ex view", "emacs-lint check", "vimtutor-check",
                "node --test"];
    for (const cmd of ok) {
      const r = runCommand(cmd, { provenance: "remote", spawn });
      assert.equal(r.refused, null, `${cmd} was refused: ${r.refused}`);
    }
    assert.equal(ran.length, ok.length, "harness failure — not every control reached the executor");
  });
});

// Wrappers and one-option program runners. Measured 2026-11-15 from a remote
// `runCommand`, each creating its sentinel. `setup(d, t)` writes what a row
// needs into ITS fixture only (a helper script, a large input), so nothing a
// row does lands outside the scratch directory it was given.
const helperScript = (d, t) => {
  writeFileSync(join(d, "c.sh"), `#!/bin/sh\ntouch '${t}'\ncat\n`, { mode: 0o755 });
};
const sortInput = (d, t) => {
  helperScript(d, t);
  writeFileSync(join(d, "big.txt"), Array.from({ length: 200000 }, (_, i) => String((i * 7919) % 100003)).join("\n") + "\n");
};
const WRAPPER = [
  ["gdb", null, (t) => `gdb -batch -nx -ex "shell touch ${t}"`],
  ["start-stop-daemon", null, (t) => `start-stop-daemon --start --exec /usr/bin/touch -- ${t}`],
  ["valgrind", null, (t) => `valgrind -q /usr/bin/touch ${t}`],
  ["ld.so", null, (t) => `ld.so /usr/bin/touch ${t}`],
  ["/lib64/ld-linux-x86-64.so.2", null, (t) => `/lib64/ld-linux-x86-64.so.2 /usr/bin/touch ${t}`],
  ["split", null, (t) => `split --filter="touch ${t}" a.txt`],
  ["split", null, (t) => `split -l1 --filt="touch ${t}" a.txt`],
  ["sort", sortInput, () => `sort --compress-program=./c.sh -S 64k --batch-size=2 -o out.txt big.txt`],
  ["sdiff", helperScript, () => `sdiff --diff-program=./c.sh a.txt a.txt`],
  ["sdiff", helperScript, () => `sdiff --diff-prog=./c.sh a.txt a.txt`],
  ["diff3", helperScript, () => `diff3 --diff-program=./c.sh a.txt a.txt a.txt`],
  ["rsync", null, (t) => `rsync -e "sh -c 'touch ${t}'" a.txt h:x`],
  ["rsync", null, (t) => `rsync --rsh="sh -c 'touch ${t}'" a.txt h:x`],
  ["zip", null, (t) => `zip -T -TT "touch ${t};" z.zip a.txt`],
  ["zip", null, (t) => `zip --unzip-command "touch ${t};" -T z.zip a.txt`],
  ["cmake", null, (t) => `cmake -E env /usr/bin/touch ${t}`],
  ["cmake", null, (t) => `cmake -E time /usr/bin/touch ${t}`],
];

function refusedRowWith(setup, make) {
  for (const provenance of ["local", "remote", "repository"]) {
    const d = fixture();
    const t = sentinel(d, `wrap-${provenance}`);
    if (setup) setup(d, t);
    const r = runCommand(make(t), { cwd: d, provenance, timeoutMs: 30_000 });
    if (provenance === "local") {
      assert.equal(r.refused, null, `harness failure — the local control was refused: ${r.refused}`);
      assert.equal(existsSync(t), true,
        `harness failure — ${make("T")} does not create its sentinel locally, so its absence proves nothing`);
      continue;
    }
    assert.equal(existsSync(t), false, `THE DEFECT: a ${provenance}-provenance \`${make("T")}\` ran its payload`);
    assert.match(r.refused || "", /shell by another name/, `${provenance}: ${r.refused}`);
  }
}

describe("wrappers and one-option program runners: the program they are handed runs", () => {
  for (const [prog, setup, make] of WRAPPER) {
    const present = prog.startsWith("/") ? existsSync(prog) : has(prog);
    test(make("T"), { skip: present ? false : `${prog} is not installed` }, () => refusedRowWith(setup, make));
  }

  test("tmux, sg, lldb, screen and the musl loader are refused by name (tmux and sg measured outside the suite)", () => {
    // tmux would leave a server and sg needs a group a CI user may not have, so
    // the suite checks these as no-spawn refusals. lldb, screen and the musl
    // loader are NOT measured (not installed here).
    for (const cmd of [`tmux new-session -d "touch x"`, `sg root -c "touch x"`, "lldb -b -o 'platform shell touch x'",
                       "screen -dm touch x", "/lib/ld-musl-x86_64.so.1 /usr/bin/touch x", "gdb -batch -x cmds",
                       "rsync -avze sh a h:b", "zip -qTT x z.zip a", "cmake -E chdir . touch x", "gsort --compress-program=x a"]) {
      const r = runCommand(cmd, { provenance: "remote", spawn: () => assert.fail(`${cmd} reached spawn`) });
      assert.match(r.refused || "", /shell by another name/, cmd);
    }
  });

  test("controls: the same tools without the option still run remotely", () => {
    const ran = [];
    const spawn = (file, args) => { ran.push([file, ...args].join(" ")); return { status: 0, stdout: "", stderr: "" }; };
    const ok = ["split -l 100 a.txt", "sort -n a.txt", "sort --check a.txt", "sdiff a.txt b.txt", "diff3 a b c",
                "rsync -avz src/ dst/", "rsync -a --exclude=x a b", "zip -r z.zip .", "zip -T z.zip a.txt",
                "cmake -E copy a b", "cmake -S . -B build", "cmake --build build", "ldd /bin/ls"];
    for (const cmd of ok) {
      const r = runCommand(cmd, { provenance: "remote", spawn });
      assert.equal(r.refused, null, `${cmd} was refused: ${r.refused}`);
    }
    assert.equal(ran.length, ok.length, "harness failure — not every control reached the executor");
  });
});

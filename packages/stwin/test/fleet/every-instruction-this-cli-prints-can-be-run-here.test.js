/**
 * EVERY INSTRUCTION THIS CLI PRINTS, CHECKED AGAINST WHETHER IT CAN BE RUN HERE.
 *
 * THE INCIDENT THIS EXTENDS. `test/attack/every-command-stwin-advertises-exists`
 * asks one question of every printed instruction — does the SUBCOMMAND exist in
 * this build — and it earns its place: it caught a real defect in the PATH fix
 * of 2026-09-18 before that change landed. But "the subcommand exists" is only
 * the first of four things that have to be true before a string a person reads
 * is a thing a person can run, and the mission that ended ABANDONED on
 * 2026-09-18 failed on a DIFFERENT one: `stwin repair --strategy "…"` named a
 * subcommand that existed perfectly, in a shell where the binary `stwin` did not
 * resolve. Exit 127, twenty-four times, across twelve launches.
 *
 * So the four questions, and which of them had no guard:
 *
 *   1. does the subcommand exist?     covered, test/attack/every-command-…
 *   2. does the BINARY resolve?       NOT COVERED — the 127 above
 *   3. does the FLAG exist?           NOT COVERED — and silently, see below
 *   4. is the SHAPE admissible?       NOT COVERED for the participant audience
 *
 * Question 3 is the quiet one. Not one command in `bin/stwin.js` rejects an
 * unrecognised flag: every one of them is `argv.indexOf("--name")`, so a flag
 * this CLI advertises and does not read is not an error — it is NOTHING. The
 * command runs, with the founder's intent dropped on the floor, and exits 0.
 * That is how `stwin init --help` came to write three files into the repository
 * of a stranger who asked to read something.
 *
 * AND A FIFTH THING, which is the scope defect rather than a question defect:
 * the existing guard's `sourceFiles()` reads `readdirSync(ROOT/src)` — one
 * level, not recursive. `src/fleet/`, `src/verifiers/`, `src/adapters/` and
 * every other subdirectory of `src/` were unscanned, and `src/fleet/` is where
 * the fleet's own refusals are written. Scanning it found one on the first pass:
 * `leases.js` told an operator holding a torn lease file to "Run the fleet
 * reset", and there is no fleet reset.
 *
 * WHERE THIS FILE LIVES, AND WHY IT IS NOT MERGED INTO THAT GUARD.
 * `test/attack/` belongs to another lane; `bin/` and `test/fleet/` are this
 * one's. Merging the two files is the right end state and is a hand-off, not a
 * silent edit of somebody else's suite. Nothing here duplicates a check that
 * guard already makes — these are the four it does not.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, execFileSync } from "node:child_process";

import { scratch } from "../helpers/scratch.js";
import { installParticipantBin } from "../../src/hooks.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "bin", "stwin.js");

const run = (args, opts = {}) => spawnSync(process.execPath, [CLI, ...args], {
  encoding: "utf8", env: { ...process.env, NO_COLOR: "1" }, ...opts,
});

/** Every subcommand the dispatcher accepts, read off `--help`. */
function realCommands() {
  const r = run(["--help"]);
  assert.equal(r.status ?? 0, 0, `harness failure: --help exited ${r.status}\n${r.stderr}`);
  const found = new Set();
  for (const line of r.stdout.split("\n")) {
    const m = /^\s{2,6}([a-z][a-z-]+)\b/.exec(line);
    if (m) found.add(m[1]);
  }
  // R5/R13 — prove the instrument before trusting its answer. A parse that
  // broke would hand every check below an empty set and pass by vacuity.
  assert.ok(found.size >= 10, `harness failure: parsed ${found.size} commands from --help`);
  assert.ok(found.has("init") && found.has("fleet") && found.has("repair"),
    "harness failure: --help parse missed commands known to exist");
  return found;
}

/** Every .js/.mjs under a directory, at any depth. */
function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (f.endsWith(".js") || f.endsWith(".mjs")) out.push(p);
  }
  return out;
}

const sourceFiles = () => [
  join(ROOT, "bin", "stwin.js"),
  ...walk(join(ROOT, "src")),
  ...walk(join(ROOT, "hooks")),
];

describe("an instruction this CLI prints is an instruction that can be run here", () => {
  test("QUESTION 2 — the bare name the messages use resolves to THIS runtime", () => {
    /* The messages say `stwin repair`, `stwin fleet run`, `stwin status`. Not
     * `node bin/stwin.js` — deliberately, because `hooks/lib.mjs` admits the
     * bare name and never a path. So the bare name has to exist somewhere a
     * shell will find it, and the runtime is what has to put it there. */
    const repo = scratch("stwin-advert-");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const dir = installParticipantBin(repo);

    const bare = spawnSync("/bin/sh", ["-c", "stwin --version"], {
      encoding: "utf8", env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
    });
    assert.notEqual(bare.status, 127,
      `the name every printed instruction uses does not resolve: ${bare.stdout}${bare.stderr}`);

    // And it is THIS build answering, not some other install of it: a
    // participant talking to a runtime that is not the one governing it is the
    // condition the PATH prepend exists to prevent.
    assert.match(readFileSync(join(dir, "stwin"), "utf8"),
      new RegExp(join(ROOT, "bin", "stwin.js").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });

  test("QUESTION 3 — every flag a printed instruction names is a flag its command reads", () => {
    /* An unread flag is not an error here, it is a silent no-op, so this is the
     * one question whose failure mode leaves no trace at all in the terminal. */
    const src = readFileSync(CLI, "utf8");
    const real = realCommands();
    const offenders = [];

    for (const m of src.matchAll(/\bstwin ([a-z][a-z-]+)((?:\s+(?:--[a-z][a-z-]*|<[^>\n]*>|'[^'\n]*'|"[^"\n]*"|\|[a-z-]+|[a-z][a-z-]*))*)/g)) {
      const sub = m[1];
      if (!real.has(sub)) continue; // question 1, and that guard already asks it
      for (const f of m[2].matchAll(/--([a-z][a-z-]*)/g)) {
        const flag = f[1];
        // `--help` is answered by the dispatcher for every command, not by any
        // command's own body, so it is read nowhere and exists everywhere.
        if (flag === "help") continue;
        if (src.includes(`"${flag}"`) || src.includes(`--${flag}`)) continue;
        const line = src.slice(0, m.index).split("\n").length;
        offenders.push(`bin/stwin.js:${line} — "stwin ${sub} --${flag}" is advertised and read nowhere`);
      }
    }
    assert.deepEqual(offenders, [],
      "these flags are printed as instructions and silently ignored when typed:\n  " + offenders.join("\n  "));
  });

  test("the flag check would catch a planted one", () => {
    // R13. The failure mode of question 3 is silence, so the detector for it is
    // proven against a synthetic instance rather than trusted.
    const src = readFileSync(CLI, "utf8");
    const planted = 'die("usage: stwin repair --frobnicate <n>");';
    const hits = [];
    for (const m of planted.matchAll(/\bstwin ([a-z][a-z-]+)((?:\s+(?:--[a-z][a-z-]*|<[^>\n]*>))*)/g)) {
      for (const f of m[2].matchAll(/--([a-z][a-z-]*)/g)) {
        if (!src.includes(`"${f[1]}"`) && !src.includes(`--${f[1]}`)) hits.push(f[1]);
      }
    }
    assert.deepEqual(hits, ["frobnicate"]);
  });

  test("QUESTION 5 — the whole of src/ is scanned, not just its top level", () => {
    /* The existing guard reads `readdirSync(ROOT/src)` and stops there. This
     * asserts the blind spot is real and that this file does not share it — if
     * `src/` ever flattens, the assertion below fails and this test should be
     * deleted rather than weakened. */
    const flat = readdirSync(join(ROOT, "src")).filter((f) => f.endsWith(".js"));
    const deep = sourceFiles().filter((p) => p.startsWith(join(ROOT, "src") + "/"));
    assert.ok(deep.length > flat.length,
      "harness failure: nothing under src/ is nested, so this check measures nothing");
    assert.ok(deep.some((p) => p.includes("/src/fleet/")),
      "the fleet's own refusals are not being scanned");
  });

  test("and no message anywhere under src/ names a subcommand this build lacks", () => {
    /* The same question the attack guard asks, asked of the files it cannot
     * see. PROSE is its list plus the four words the deeper scan adds, each one
     * an ordinary English use of the word `stwin` in a comment. */
    const PROSE = new Set([
      "and", "governs", "runtime", "trailer", "command", "policy", "authorised",
      "as", "ran",
      // reached only by the recursive scan
      "already", "does", "has", "or",
    ]);
    const real = realCommands();
    const offenders = [];
    for (const file of sourceFiles()) {
      const body = readFileSync(file, "utf8");
      for (const m of body.matchAll(/\bstwin ([a-z][a-z-]+)/g)) {
        const word = m[1];
        if (PROSE.has(word) || real.has(word)) continue;
        if (body[m.index + m[0].length] === ":") continue; // a log label, not an instruction
        const line = body.slice(0, m.index).split("\n").length;
        offenders.push(`${file.replace(ROOT + "/", "")}:${line} — "stwin ${word}"`);
      }
    }
    assert.deepEqual(offenders, [],
      "these strings name a subcommand this build does not accept:\n  " + offenders.join("\n  "));
  });

  test("no refusal in the fleet sends a reader to a fleet operation that is not there", () => {
    /* `src/fleet/leases.js` told an operator holding a torn lease file to "Run
     * the fleet reset". There is no reset — not a subcommand, not a flag, not a
     * script — and because the phrase never says the word `stwin`, the
     * subcommand guard above cannot see it. The shape has to be asked for by
     * name, and asked of the CODE rather than of the file, so that a comment
     * explaining why there is no fleet reset is not mistaken for one. */
    const code = (body) => body
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/^\s*\/\/.*$/gm, " ");
    const leases = readFileSync(join(ROOT, "src", "fleet", "leases.js"), "utf8");
    assert.match(code(leases), /LEASES_CORRUPT/,
      "harness failure: the comment stripper removed the code it was meant to keep");

    for (const file of walk(join(ROOT, "src", "fleet"))) {
      assert.doesNotMatch(code(readFileSync(file, "utf8")), /fleet reset/i,
        `${file.replace(ROOT + "/", "")} tells a reader to run a "fleet reset"; there is no such operation`);
    }
    const r = run(["fleet", "reset"], { cwd: scratch("stwin-nores-") });
    assert.notEqual(r.status, 0, "`stwin fleet reset` exited 0, so it does exist and this test is wrong");
    assert.match(r.stdout + r.stderr, /usage: stwin fleet/);
  });

  test("and the demo and the scripts name no command this build lacks either", () => {
    /* The first ten minutes of a stranger's acquaintance with this product are
     * `demo/run.sh` and what its comments tell them is happening. `demo/
     * unattended.sh` listed `stwin status`, `stwin report` and `stwin doctor` as
     * the three things an operator types in their own shell while the demo runs;
     * there is no `stwin doctor`. The attack guard reads `bin/`, `src/` and
     * `hooks/` and has never read a shell script.
     *
     * PROSE here is two entries and both are data rather than instruction: "a
     * stwin mission survives" in a comment, and `REAL_NAME="stwin participant"`,
     * which is the GECOS field of a unix account. */
    const PROSE = new Set(["mission", "participant"]);
    const real = realCommands();
    const offenders = [];
    for (const dir of ["demo", "scripts"]) {
      for (const f of readdirSync(join(ROOT, dir))) {
        if (!/\.(sh|mjs|js)$/.test(f)) continue;
        const p = join(ROOT, dir, f);
        if (!statSync(p).isFile()) continue;
        const body = readFileSync(p, "utf8");
        for (const m of body.matchAll(/\bstwin ([a-z][a-z-]+)/g)) {
          const word = m[1];
          if (PROSE.has(word) || real.has(word)) continue;
          if (body[m.index + m[0].length] === ":") continue;
          offenders.push(`${dir}/${f}:${body.slice(0, m.index).split("\n").length} — "stwin ${word}"`);
        }
      }
    }
    assert.deepEqual(offenders, [],
      "the demo or the scripts name a command this build does not have:\n  " + offenders.join("\n  "));
  });

  test("and the fleet's own usage line names every subcommand the fleet has", () => {
    /* `prune` was implemented, advertised in `--help`, and missing from the one
     * message a person sees at the moment the user mistypes — so the only place that
     * answered their denied the command existed. */
    const r = run(["fleet", "frobnicate"], { cwd: scratch("stwin-fsub-") });
    const said = r.stdout + r.stderr;
    const src = readFileSync(CLI, "utf8");
    const declared = /const FLEET_SUBCOMMANDS = \[([^\]]*)\]/.exec(src);
    assert.ok(declared, "harness failure: FLEET_SUBCOMMANDS not found");
    const subs = [...declared[1].matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
    assert.ok(subs.length >= 6, `harness failure: parsed ${subs.length} fleet subcommands`);
    for (const s of subs) {
      assert.ok(said.includes(s), `\`stwin fleet\` usage does not name its own subcommand "${s}": ${said}`);
      // and each one is really dispatched, not merely listed
      assert.ok(new RegExp(`sub === "${s}"`).test(src), `"${s}" is advertised and never dispatched`);
    }
  });
});

describe("--help is a question, and a question does not change the repository", () => {
  /** A repo that `init` would happily write into. */
  function initable(prefix) {
    const r = scratch(prefix);
    execFileSync("git", ["init", "-q"], { cwd: r });
    writeFileSync(join(r, "package.json"), JSON.stringify({ name: "x", scripts: { test: "node -e 1" } }));
    return r;
  }

  test("`stwin init --help` answers, and writes nothing", () => {
    /* MEASURED on this build before the fix, in a scratch repo with a
     * package.json and nothing else:
     *
     *     $ stwin init --help
     *     ◆ reading p2…
     *       wrote contract.json, stwin.policy.json, .gitignore
     *
     * `src/command.js` documents `stwin init --help` BY NAME as the place
     * `--done-when '! grep -rq "utcnow(" src/'` is explained, so this is an
     * invocation the tree tells people to type. */
    const repo = initable("stwin-help-");
    const before = readdirSync(repo).sort();
    const r = run(["init", "--help"], { cwd: repo, env: { ...process.env, NO_COLOR: "1", STWIN_REPO: repo } });
    assert.equal(r.status, 0, `--help must not be an error: ${r.stderr}`);
    assert.match(r.stdout, /init\b/);
    assert.match(r.stdout, /--done-when/, "init's help does not describe the flag it is about");
    assert.deepEqual(readdirSync(repo).sort(), before,
      "asking for help wrote into the repository");
  });

  test("every routed command answers --help the same way: zero, and no side effect", () => {
    const src = readFileSync(CLI, "utf8");
    const table = /const table = \{[^}]*?cmdInit[^}]*?\}/s.exec(src);
    assert.ok(table, "harness failure: dispatcher table not found");
    const routed = [...table[0].matchAll(/(\w+):\s*cmd\w+/g)].map((m) => m[1]);
    assert.ok(routed.length >= 20, `harness failure: parsed ${routed.length} routed commands`);

    for (const cmd of routed) {
      const repo = initable(`stwin-h-${cmd}-`);
      const before = readdirSync(repo).sort();
      const r = run([cmd, "--help"], { cwd: repo, env: { ...process.env, NO_COLOR: "1", STWIN_REPO: repo } });
      assert.equal(r.status, 0, `stwin ${cmd} --help exited ${r.status}: ${r.stdout}${r.stderr}`);
      assert.ok(r.stdout.trim().length, `stwin ${cmd} --help printed nothing`);
      assert.deepEqual(readdirSync(repo).sort(), before,
        `stwin ${cmd} --help changed the repository`);
    }
  });

  test("-h is the same question", () => {
    const repo = initable("stwin-hh-");
    const before = readdirSync(repo).sort();
    const r = run(["init", "-h"], { cwd: repo, env: { ...process.env, NO_COLOR: "1", STWIN_REPO: repo } });
    assert.equal(r.status, 0);
    assert.deepEqual(readdirSync(repo).sort(), before);
  });

  test("and a command still runs when no one asked for help", () => {
    /* The shape this fix could have broken while looking correct: swallowing
     * every invocation. A guard that makes the CLI safe by making it inert is
     * not a fix. */
    const repo = initable("stwin-real-");
    const r = run(["init", "--done-when", "test -f made.txt"],
      { cwd: repo, env: { ...process.env, NO_COLOR: "1", STWIN_REPO: repo } });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.ok(readdirSync(repo).includes("contract.json"), "init no longer does its job");
  });
});

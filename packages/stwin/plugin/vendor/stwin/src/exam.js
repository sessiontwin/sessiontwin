// The exam is the base's, and only a runner this verifier can read may pass it.
//
// FOUNDER DECISION 2026-10-31: the office is central; close the holes.
// Two rounds of refusing what LOOKED dangerous were bypassed by new spellings
// (branches -HOLES e5e6927c and -HOOKS 125b60ce): every list of bad shells,
// bad flags and bad wrappers met a spelling its author never saw. The rule is
// turned around here. A graded check PASSes only when it is safe by
// construction; anything else — unknown included — is INCONCLUSIVE, never PASS.
//
// (1) ALLOWLIST. The check is a plain argv, no shell, made only of characters
//     that mean nothing to any shell or tokenizer, and each part is one of a
//     fixed set of test runners in a fixed set of forms, each option checked
//     against that runner's own short list. `npm test` is allowed only when the
//     BASE commit's `scripts.test` (and any `pretest`/`posttest`) is itself
//     such a runner. A contract-level `a && b` of allowed parts stays allowed.
//
// (2) BASE-LOCKED SPEC. Before anything is installed or run, the clean checkout
//     gets back, from the mission's base commit, every test file that existed
//     there and the runner configuration the check reads (package.json
//     `scripts`/`jest`, the jest/vitest/babel/pytest/npm config files, every
//     conftest.py). A config file the base did not have is removed. Then every
//     obligation the base states must be EXECUTED and PASS, as the RUNNER
//     reports it in machine output this verifier collects itself (node: a
//     reporter module this verifier writes, attributed by file; pytest: junit
//     XML attributed by file) — never as read from the files alone. Tests the
//     mission added are extra and repay nothing.
//
// ROUND 4 (2026-10-31, founder: close all the holes), on the round-3 verifier's findings:
//   F1  the lock is an allowlist of the runner configuration: every config file
//       pytest, node, npm, jest, vitest, go and cargo read is the base's, one the
//       base lacked is removed, and pytest is pinned to the checkout (`-c`,
//       `--rootdir`, `--confcutdir`) so it cannot walk out to a planted ini.
//   F2  two more forms safe by construction: a BASE-LOCKED SCRIPT (`node p`,
//       `python3 p`, `bash p`, `sh p`, no options, `p` restored byte for byte
//       from the base; absent at base is INCONCLUSIVE) and a FILE PREDICATE
//       (`test -f|-d|-e|-s p`) the verifier evaluates itself, spawning nothing.
//   F3  obligations are counted per base file from the runner's own report, not
//       matched by parsed name: a skip the base file declares is the base's own
//       decision, accepted and reported.
//
// ROUND 5 (2026-11-01), on the round-4 verifier's forged PASSes:
//   A3  every exam file is written from the base blob (`git cat-file`) through the
//       base's attributes and the operator's config only, never trusted from the
//       checkout (`.gitattributes`, `info/attributes`, local `core.autocrlf` applied
//       at `worktree add`); `.gitattributes` itself is runner configuration.
//   A1  a base python script runs `python3 -I` through the verifier's runner
//       (script directory appended after the stdlib); pytest `--import-mode=append`;
//       a mission module named like the stdlib where python imports from: INCONCLUSIVE.
//   A5c every package.json field is the base's but the dependency declarations.
//
// ROUND 6 (STWIN6, 2026-11-01, founder: one more round, then land):
//   G1  a MACHINE-OWNED GRADER is a fourth form safe by construction: an absolute
//       node interpreter and an absolute script, both resolving OUTSIDE every tree
//       the mission can write (`owned.roots`), then literal data — no option that
//       loads code. The grader is not the employee's (morning's typed-verifier.js
//       and department grader run this way). Inside the tree: not this form.
//   R1  jest (`--json --outputFile`) and vitest (`--reporter=json --outputFile`)
//       report to a verifier-owned file, directly or as the whole of a base
//       `scripts.test`; obligations from the base test files, as for node.
//   S1  a file the mission ADDED that changes which file a base-restored test or
//       script resolves — the same stem with another resolvable extension, no
//       extension, or a directory/package of the same name, beside a base exam
//       file — is INCONCLUSIVE before anything runs (round-5 N1, N2, P3).
//   P1  an added python module whose name the isolated interpreter can already
//       import (site-packages, not only the stdlib) is refused where python imports.
//
// ROUND 6, MORNING6 (2026-11-05, founder: finish it):
//   U1  `python3 -m unittest discover [-s <dir>] [-t .] [-q|-v]` — the form
//       `stwin init` writes for a unittest project — is a READ runner. It is never
//       spawned as written: the verifier runs `python3 -I <its own runner> <dir>
//       <top>`, which imports unittest from the standard library before the
//       checkout is on sys.path, APPENDS the top-level directory (so discover()
//       does not insert it first), and writes one JSON line per test to the
//       verifier's report directory. Obligations are counted per base file, as
//       for pytest; the A1/P1 preflight covers the directories it imports from.
//
// (3) WHAT STAYS INHERENT is in KNOWN-LIMITS section 1: the restored tests
//     import the mission's product code, which runs inside the runner with the
//     verifier's privileges and can tamper at import time.

import { lstatSync, statSync, existsSync, mkdirSync, writeFileSync, rmSync, readFileSync, mkdtempSync, realpathSync, chmodSync, symlinkSync, readlinkSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, dirname, relative, isAbsolute, basename } from "node:path";
import { tmpdir } from "node:os";
import { isSpecPath } from "./spec.js";
import { tokenizeCommand, splitConjunction } from "./command.js";

// ---------------------------------------------------------------------------
// (1) The allowlist
// ---------------------------------------------------------------------------

/** Every character a check may hold. No quote, backslash, glob, brace, tilde,
 *  dollar, redirection, separator other than `&&`, tab or newline: nothing
 *  any tokenizer could read two ways. */
const SAFE_TEXT = /^[A-Za-z0-9 ._/@:=+,&-]+$/;
/** A path operand: relative, inside the checkout, plain characters. */
const SAFE_PATH = /^(?!-)[A-Za-z0-9._/@+-]+$/;

/** A glob operand, only inside a BASE npm script: a literal directory prefix
 *  first, so no expansion can begin with `-` and become an option. */
const SAFE_GLOB = /^(?!-)[A-Za-z0-9._@+-][A-Za-z0-9._/@+-]*\/[A-Za-z0-9._/@+*?-]*$/;

function pathWhy(w, { glob = false } = {}) {
  if (glob && /[*?]/.test(w)) {
    if (!SAFE_GLOB.test(w)) return `\`${w}\` is a glob without a plain directory before it`;
  } else if (!SAFE_PATH.test(w)) return `\`${w}\` is not a plain relative path`;
  if (w.startsWith("/")) return `\`${w}\` is an absolute path`;
  if (w.split("/").includes("..")) return `\`${w}\` climbs out with \`..\``;
  return null;
}

const NODE_OPTS = /^(--test|--test-force-exit|--test-timeout=\d+|--test-concurrency=\d+)$/;
const PYTEST_OPTS = new Set(["-q", "-v", "-vv", "-x"]);
const JEST_OPTS = new Set(["--ci", "--runInBand", "-i", "--silent", "--verbose"]);
const GO_OPTS = new Set(["-v", "-count=1", "-json"]);
const CARGO_OPTS = new Set(["-q"]);
const FILE_FLAGS = new Set(["-f", "-d", "-e", "-s"]);
const SCRIPT_RUNNERS = new Set(["node", "python3", "python", "bash", "sh"]);

/** Runners whose machine report this verifier reads. The others pass the argv
 *  allowlist and still grade INCONCLUSIVE: nothing here reads their report. */
export const READ_RUNNERS = new Set(["node", "pytest", "jest", "vitest", "unittest"]);

/**
 * One part of a check: `{ kind, paths }` or `{ why }`.
 * `inScript`: the words are a package.json script body, where `jest` and
 * `vitest` are on npm's PATH without `npx`.
 */
function classifyPart(words, { inScript }) {
  const [w0, ...rest] = words;
  const said = `\`${words.join(" ")}\``;
  if (/=/.test(w0)) return { why: `${said} sets a variable before the program` };
  if (w0.includes("/")) return { why: `${said} names its program by a path, not by a runner's name` };
  const operands = (args, opts, kind, label = kind) => {
    const paths = [];
    for (const a of args) {
      if (a.startsWith("-")) {
        if (!opts(a)) return { why: `${said}: the option \`${a}\` is not on ${label}'s allowlist` };
        continue;
      }
      const why = pathWhy(a, { glob: inScript });
      if (why) return { why: `${said}: ${why}` };
      paths.push(a.replace(/^\.\//, "").replace(/\/+$/, ""));
    }
    return { kind, paths };
  };
  if (w0 === "npm") {
    if (inScript) return { why: `${said} runs npm inside an npm script` };
    if ((rest.length === 1 && rest[0] === "test") || (rest.length === 2 && rest[0] === "run" && rest[1] === "test")) return { kind: "npm" };
    return { why: `${said}: of npm, only \`npm test\` and \`npm run test\` are allowed` };
  }
  // A FILE PREDICATE: evaluated by the verifier itself (`fileHolds`), never spawned.
  if (w0 === "test") {
    if (rest.length !== 2 || !FILE_FLAGS.has(rest[0])) return { why: `${said}: of \`test\`, only \`test -f|-d|-e|-s <path>\` is allowed` };
    const why = pathWhy(rest[1]);
    if (why) return { why: `${said}: ${why}` };
    return { kind: "file", flag: rest[0], path: rest[1].replace(/^\.\//, "").replace(/\/+$/, "") || "." };
  }
  // A CONTENT PREDICATE, the same kind: `grep -q <word> <path>`, a plain word
  // (letters, digits, `_`, `-`: the same string as a fixed string and as a
  // regular expression), answered by the verifier reading the file itself.
  if (w0 === "grep") {
    if (rest.length !== 3 || rest[0] !== "-q" || !/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(rest[1])) {
      return { why: `${said}: of \`grep\`, only \`grep -q <word> <path>\` with a plain word is allowed` };
    }
    const why = pathWhy(rest[2]);
    if (why) return { why: `${said}: ${why}` };
    return { kind: "file", flag: "grep", word: rest[1], path: rest[2].replace(/^\.\//, "") };
  }
  // A BASE-LOCKED SCRIPT: one interpreter, no option, one relative path that the
  // lock restores byte for byte from the base commit (`lockToBase`).
  if (SCRIPT_RUNNERS.has(w0) && rest.length === 1 && !rest[0].startsWith("-")) {
    const why = pathWhy(rest[0]);
    if (why) return { why: `${said}: ${why}` };
    return { kind: "script", runner: w0, path: rest[0].replace(/^\.\//, "") };
  }
  if (w0 === "node") {
    if (!rest.includes("--test")) return { why: `${said}: node is allowed only as \`node --test [paths]\` or \`node <path>\` with no option` };
    return operands(rest, (a) => NODE_OPTS.test(a), "node", "node --test");
  }
  if (w0 === "pytest") return operands(rest, (a) => PYTEST_OPTS.has(a), "pytest");
  if (w0 === "python" || w0 === "python3") {
    // U1: `-m unittest discover`, never spawned as written (`isolatedRun`).
    if (rest[0] === "-m" && rest[1] === "unittest" && rest[2] === "discover") {
      if (inScript) return { why: `${said}: unittest is read only when the check names it directly, where this verifier runs it isolated — not from an npm script` };
      let start = null;
      let top = null;
      const a = rest.slice(3);
      for (let i = 0; i < a.length; i++) {
        const x = a[i];
        if (x === "-q" || x === "-v") continue;
        if (x === "-s" || x === "-t") {
          const v = a[++i];
          if (v === undefined) return { why: `${said}: \`${x}\` names no directory` };
          const why = pathWhy(v);
          if (why) return { why: `${said}: ${why}` };
          const d = v.replace(/^\.\//, "").replace(/\/+$/, "") || ".";
          if (x === "-s") { if (start !== null) return { why: `${said}: \`-s\` twice` }; start = d; }
          else { if (top !== null) return { why: `${said}: \`-t\` twice` }; if (d !== ".") return { why: `${said}: of unittest's \`-t\`, only \`-t .\` (the checkout) is allowed` }; top = d; }
          continue;
        }
        return { why: `${said}: the option \`${x}\` is not on unittest discover's allowlist (\`-s <dir>\`, \`-t .\`, \`-q\`, \`-v\`)` };
      }
      start = start ?? ".";
      // Without `-t`, unittest's top-level directory is the start directory.
      top = top ?? start;
      return { kind: "unittest", runner: w0, start, top, paths: start === "." ? [] : [start] };
    }
    return { why: `${said}: python is allowed only as \`python3 <path>\` with no option, or as \`python3 -m unittest discover\`, which this verifier runs isolated (\`python -m <other>\` puts the checkout first on sys.path, so a committed \`pytest.py\` would be the runner; write \`pytest\`)` };
  }
  let r = rest;
  if (w0 === "npx") {
    if (!r.length) return { why: `${said} names no runner` };
    if (r[0] !== "jest" && r[0] !== "vitest") return { why: `${said}: of npx, only \`npx jest\` and \`npx vitest run\` are allowed` };
    return classifyPart(r, { inScript: true });
  }
  if (w0 === "jest") {
    if (!inScript) return { why: `${said}: write \`npx jest\`` };
    return operands(r, (a) => JEST_OPTS.has(a), "jest");   // R1: kind "jest", read from its --json report
  }
  if (w0 === "vitest") {
    if (!inScript) return { why: `${said}: write \`npx vitest run\`` };
    if (r[0] === "run") r = r.slice(1);
    else if (r.includes("--run")) r = r.filter((a) => a !== "--run");
    else return { why: `${said}: vitest without \`run\` watches instead of finishing` };
    return operands(r, () => false, "vitest");
  }
  if (w0 === "go") {
    if (r[0] !== "test") return { why: `${said}: of go, only \`go test ./...\` is allowed` };
    const args = r.slice(1);
    const pk = args.filter((a) => !a.startsWith("-"));
    if (pk.length !== 1 || pk[0] !== "./...") return { why: `${said}: of go, only \`go test ./...\` is allowed` };
    const bad = args.find((a) => a.startsWith("-") && !GO_OPTS.has(a));
    if (bad) return { why: `${said}: the option \`${bad}\` is not on go test's allowlist` };
    return { kind: "go", paths: [] };
  }
  if (w0 === "cargo") {
    if (r[0] !== "test" || r.slice(1).some((a) => !CARGO_OPTS.has(a))) return { why: `${said}: of cargo, only \`cargo test\` is allowed` };
    return { kind: "cargo", paths: [] };
  }
  return { why: `${said}: \`${w0}\` is not a test runner on the verifier's allowlist (npm test, node --test, npx jest, npx vitest run, pytest, go test ./..., cargo test), a base-locked script (\`node|python3|bash|sh <path>\`) or a file predicate (\`test -f|-d|-e|-s <path>\`)` };
}

function splitParts(text, { glob = false } = {}) {
  const src = String(text ?? "");
  if (!src.trim()) return { why: "the check is empty" };
  if (!(glob ? /^[A-Za-z0-9 ._/@:=+,&*?-]+$/ : SAFE_TEXT).test(src)) {
    const bad = [...src].find((c) => !(glob ? /[A-Za-z0-9 ._/@:=+,&*?-]/ : /[A-Za-z0-9 ._/@:=+,&-]/).test(c));
    return { why: `it holds \`${bad === "\n" ? "\\n" : bad === "\t" ? "\\t" : bad}\`, which some shell or tokenizer reads as more than a character` };
  }
  const parts = src.split("&&").map((p) => p.trim());
  if (parts.some((p) => !p || p.includes("&"))) return { why: "only a contract-level `a && b` may join parts" };
  return { parts: parts.map((p) => p.split(/ +/)) };
}

// ---------------------------------------------------------------------------
// G1 (round 6): a machine-owned grader
// ---------------------------------------------------------------------------

/** The interpreters a machine-owned grader may name: node only. python reads a
 *  user site-packages (and `usercustomize`) from HOME, which the employee's
 *  account can write, so a python grader is not machine-owned by construction. */
const GRADER_INTERP = /^(?:node|nodejs)$/;
/** Data words the interpreter itself never reads, refused anyway when they are
 *  spelled like an option that loads or evaluates code. */
/** MORNING7 F3: path components that mark a package-manager or test-runner
 *  installation (compared lower-case, before the first `.` or `-`, `@` dropped:
 *  `npm-cli.js`, `@jest`, `jest-cli`). `node_modules` and `.bin` are refused
 *  below the grader-owned directory; a `node_modules` ABOVE it is how an npm
 *  install of morning lays out (`…/node_modules/@sessiontwin/morning/lib`). */
const RUNNER_INSTALL = new Set(["npm", "npx", "pnpm", "pnpx", "yarn", "corepack", "jest", "vitest", "mocha"]);
const CODE_LOADING_ARG =/^(?:-r|-e|-p|-c|-m|-i|--require|--import|--loader|--experimental-loader|--eval|--print|--inspect|--inspect-brk|--env-file|--experimental-config-file)(?:=.*)?$/;

/** The words of `text` when it is written ONLY as plain characters and `'…'`
 *  literals (the machine's own quoting, `'\''` included), single spaces apart;
 *  null otherwise. No double quote, `$`, glob, `&`, `|`, `;` or control
 *  character can appear outside a `'…'` literal, and none inside one is read. */
function literalWords(text) {
  const src = String(text ?? "");
  if (!src || /[\u0000-\u001f\u007f]/.test(src)) return null;
  const words = [];
  let cur = null;
  for (let i = 0; i < src.length; ) {
    const c = src[i];
    if (c === " ") {
      if (cur === null) return null;   // a leading or a double space
      words.push(cur); cur = null; i += 1; continue;
    }
    if (cur === null) cur = "";
    if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) return null;
      cur += src.slice(i + 1, end);
      i = end + 1;
    } else if (c === "\\" && src[i + 1] === "'") { cur += "'"; i += 2; }
    else if (/[A-Za-z0-9._/@:=+,-]/.test(c)) { cur += c; i += 1; }
    else return null;
  }
  if (cur === null) return null;   // a trailing space
  words.push(cur);
  return words;
}

const within = (root, p) => { const r = relative(root, p); return r === "" || (r !== ".." && !r.startsWith("../") && !isAbsolute(r)); };

/** Every place the kernel passes through to reach `p`: each spelled prefix,
 *  and through each symlink the prefix it leads to. A hop inside a tree the
 *  mission can write is a link the mission could re-point. Null when the chain
 *  cannot be read (a loop, an unreadable link). */
function chainOf(p) {
  const rest = String(p).split("/").filter((c) => c !== "" && c !== ".");
  const seen = [];
  let done = "/";
  for (let hops = 0; rest.length; ) {
    const c = rest.shift();
    if (c === "..") { done = dirname(done); seen.push(done); continue; }
    const cand = done === "/" ? `/${c}` : `${done}/${c}`;
    seen.push(cand);
    let st;
    try { st = lstatSync(cand); } catch { return null; }
    if (!st.isSymbolicLink()) { done = cand; continue; }
    if (++hops > 40) return null;
    let t;
    try { t = readlinkSync(cand); } catch { return null; }
    if (t.startsWith("/")) done = "/";
    rest.unshift(...t.split("/").filter((x) => x !== "" && x !== "."));
  }
  return seen;
}

/**
 * `null` when `text` does not name its program by an absolute path (not this
 * form: the runner allowlist decides), else `{ part }` or `{ why }`.
 * `owned.roots`: every tree the mission can write (the repository, the clean
 * checkout, the git directory, every worktree). Without it nothing here is
 * accepted — where the mission writes is then unknown.
 */
export function graderForm(text, owned) {
  const src = String(text ?? "");
  if (!/^'?\//.test(src)) return null;
  const said = `\`${src}\``;
  const words = literalWords(src);
  if (!words) return { why: `${said} names its program by an absolute path, and is not written only as plain words and '…' literals, so it is not a machine-owned grader this verifier reads` };
  // Two independent readings must agree on every word: this one and the one the
  // runner spawns from (src/command.js). No `&&` list, no redirection.
  const tk = tokenizeCommand(src);
  if (!tk.ok || tk.negate || tk.mergeStderr || splitConjunction(src) !== null || JSON.stringify(tk.argv) !== JSON.stringify(words)) {
    return { why: `${said}: the command runner would not read it as exactly these words` };
  }
  if (words.length < 2) return { why: `${said}: a machine-owned grader is an absolute interpreter, then an absolute script` };
  const [interp, script, ...data] = words;
  if (!isAbsolute(script)) return { why: `${said}: the word after the interpreter is \`${script}\`, not an absolute script path (an interpreter option or a relative script is not a machine-owned grader)` };
  const roots = Array.isArray(owned?.roots) ? owned.roots.filter((r) => typeof r === "string" && r) : [];
  if (!roots.length) return { why: `${said}: this verifier was not told every tree the mission can write, so a grader outside them cannot be told from one inside` };
  const real = [];
  for (const r of roots) {
    try { real.push(realpathSync(r)); } catch (err) { return { why: `${said}: the mission tree \`${r}\` could not be resolved (${err?.code || err?.message}), so where the mission writes is unknown` }; }
  }
  const outside = (p, label) => {
    let rp;
    try { rp = realpathSync(p); } catch (err) { return { why: `${said}: the ${label} \`${p}\` could not be resolved (${err?.code || err?.message})` }; }
    let st;
    try { st = statSync(rp); } catch (err) { return { why: `${said}: the ${label} \`${rp}\` could not be examined (${err?.code || err?.message})` }; }
    if (!st.isFile()) return { why: `${said}: the ${label} \`${rp}\` is not a regular file` };
    for (const r of real) {
      if (within(r, rp)) return { why: `${said}: the ${label} \`${p}\` resolves to \`${rp}\`, inside \`${r}\`, which the mission can write — a grader the employee could have written is not machine-owned` };
    }
    // Not only where it ends: every hop on the way. A link inside the mission's
    // tree that leads back out is one the mission can re-point.
    const hops = chainOf(p);
    if (!hops) return { why: `${said}: the path to the ${label} \`${p}\` goes through a link this verifier cannot follow` };
    for (const h of hops) for (const r of [...real, ...roots]) {
      if (within(r, h)) return { why: `${said}: the path to the ${label} \`${p}\` passes through \`${h}\`, inside \`${r}\`, which the mission can write` };
    }
    return { rp, st };
  };
  const i = outside(interp, "interpreter");
  if (i.why) return i;
  if (!(i.st.mode & 0o111)) return { why: `${said}: the interpreter \`${i.rp}\` is not executable` };
  let self = null;
  try { self = realpathSync(process.execPath); } catch { self = null; }
  if (i.rp !== self && !GRADER_INTERP.test(basename(i.rp))) {
    return { why: `${said}: the interpreter \`${i.rp}\` is neither this runtime's own node nor a node binary (a python grader reads a user site-packages from HOME, which the employee's account can write)` };
  }
  const s = outside(script, "script");
  if (s.why) return s;
  // MORNING7 F3: outside the mission's trees is not enough — npm-cli.js or a
  // global jest bin is outside too, and runs whatever the mission's tree says.
  // The script must lie under a directory the OPERATOR names as grader-owned
  // (`owned.graders`: read by verify() from the operator's environment, never
  // from the mission), and nothing on its path may be a package manager or
  // test-runner installation.
  const groots = Array.isArray(owned?.graders) ? owned.graders.filter((r) => typeof r === "string" && isAbsolute(r)) : [];
  if (!groots.length) return { why: `${said}: no directory is named as grader-owned by the operator (STWIN_GRADER_ROOTS), so a script outside the mission's trees cannot be told from a general-purpose runner` };
  let home = null;
  for (const g of groots) {
    let rg;
    try { rg = realpathSync(g); } catch { continue; }
    if (within(rg, s.rp)) { home = rg; break; }
  }
  if (!home) return { why: `${said}: the script \`${s.rp}\` is not under any directory the operator names as grader-owned (${groots.join(", ")})` };
  const runnerPart = (c) => RUNNER_INSTALL.has(c.toLowerCase().replace(/^@/, "").split(/[.-]/)[0]);
  const rootBad = home.split("/").find((c) => c && c.toLowerCase() !== "node_modules" && (c.toLowerCase() === ".bin" || runnerPart(c)));
  if (rootBad !== undefined) return { why: `${said}: the grader-owned directory \`${home}\` is inside a package-manager or test-runner installation (\`${rootBad}\`)` };
  const below = relative(home, s.rp).split("/").find((c) => c && (c.toLowerCase() === "node_modules" || c.toLowerCase() === ".bin" || runnerPart(c)));
  if (below !== undefined) return { why: `${said}: the script \`${s.rp}\` is inside a package-manager or test-runner installation (\`${below}\`), which runs what the mission's tree names` };
  // F3 (closed 2026-12-18): a name list cannot know every runner. nodemon's bin
  // script and playwright's cli.js were accepted when the operator named a
  // `node_modules`, or a runner's own package, as grader-owned. So, by shape:
  // the grader-owned directory is not itself a `node_modules`; no package.json
  // from the script's directory up to the grader-owned directory declares a
  // `bin` (an installed command-line tool, whatever its name); and the script
  // is not the `bin` target of the package it lives in, however far up.
  if (basename(home).toLowerCase() === "node_modules") return { why: `${said}: the grader-owned directory \`${home}\` is a node_modules directory, where any installed tool could be named a grader` };
  const pkgAt = (d) => { try { return JSON.parse(readFileSync(join(d, "package.json"), "utf8")); } catch { return null; } };
  const binTargets = (d, pkg) => {
    const b = pkg?.bin;
    const list = typeof b === "string" ? [b] : b && typeof b === "object" ? Object.values(b).filter((x) => typeof x === "string") : [];
    return list.map((x) => { try { return realpathSync(join(d, x)); } catch { return join(d, x); } });
  };
  for (let d = dirname(s.rp); ; d = dirname(d)) {
    const pkg = pkgAt(d);
    const inHome = within(home, d);
    if (pkg && inHome && pkg.bin) return { why: `${said}: \`${join(d, "package.json")}\` declares a command-line tool (\`bin\`), so the grader-owned directory holds an installed program, not a grader` };
    if (pkg && binTargets(d, pkg).includes(s.rp)) return { why: `${said}: the script \`${s.rp}\` is the command-line entry of the package at \`${d}\`, a general-purpose program, not a grader` };
    if (pkg && !inHome) break;   // the nearest package above the grader-owned directory is the last one asked
    if (basename(d).toLowerCase() === "node_modules" || d === dirname(d)) break;
  }
  const bad = data.find((a) => CODE_LOADING_ARG.test(a));
  if (bad !== undefined) return { why: `${said}: the argument \`${bad}\` is spelled like an option that loads code, and a machine-owned grader's arguments are literal data only` };
  // A2 (2026-12-18): the grader-owned directory is the operator's word that the
  // mission cannot write it. That word is measured here, for the uid the
  // participant runs as (`owned.participant`, read by verify() from the
  // operator's isolation settings), over everything the grader can load from
  // that directory: the directory itself, every directory above it (one the
  // participant can write can have the grader-owned directory renamed away and
  // replaced), and every entry below it (typed-verifier.js imports its
  // siblings). Measured before the change: a `path-exists` grader in a named
  // directory the participant's uid owned, overwritten with `process.exit(0)`
  // by the mission, graded PASS with nothing delivered.
  let writableBy = null;
  const who = owned?.participant;
  if (who && typeof who === "object") {
    if (!Number.isInteger(who.uid)) {
      // Not measured is said, never left as a clean PASS (rule 11).
      writableBy = { measured: false, why: String(who.why || "the uid the participant runs as is not known to this verifier") };
    } else {
      const w = graderWritable(home, who);
      if (w.why) return { why: `${said}: whether the participant (uid ${who.uid}) can write the grader-owned directory \`${home}\` could not be measured: ${w.why}` };
      if (w.paths.length) {
        const listed = `${w.paths.slice(0, 3).map((x) => `\`${x}\``).join(", ")}${w.paths.length > 3 ? `, and ${w.paths.length - 3} more` : ""}`;
        if (!who.sameUid) return { why: `${said}: the participant runs as uid ${who.uid}, which can write ${listed} — a grader the employee could have rewritten is not machine-owned` };
        writableBy = { measured: true, uid: who.uid, paths: w.paths.slice(0, 20), count: w.paths.length };
      }
    }
  }
  // A2 TOCTOU narrowing: the grader-owned directory's content as `stwin start`
  // recorded it (MissionCreated, before any participant ran) must be what is
  // graded with now. Keyed by the script as the contract spells it.
  const rec = owned?.digests && typeof owned.digests === "object" && Object.prototype.hasOwnProperty.call(owned.digests, script) ? owned.digests[script] : null;
  if (rec) {
    if (rec.root !== home) return { why: `${said}: at \`stwin start\` the grader-owned directory was \`${rec.root}\`, and it is now \`${home}\` — the grader changed after the mission began` };
    const now = graderTreeDigest(home);
    if (now.why) return { why: `${said}: the grader-owned directory \`${home}\` could not be read to compare with what \`stwin start\` recorded: ${now.why}` };
    if (now.digest !== rec.digest) return { why: `${said}: the content of the grader-owned directory \`${home}\` differs from what \`stwin start\` recorded before the participant ran — the grader changed after the mission began` };
  }
  return { part: { kind: "grader", interpreter: i.rp, script: s.rp, argv: words, ...(writableBy ? { writableBy } : {}), ...(rec ? { digestChecked: true } : {}) } };
}

/** Bounds on what a grader-owned directory may hold for this verifier to read it whole. */
const GRADER_TREE_MAX_ENTRIES = 20000;
const GRADER_TREE_MAX_BYTES = 64 * 1024 * 1024;

/** Every entry under `root`, depth first, sorted; `{ entries: [{ path, st }] }` or `{ why }`. */
function graderTree(root) {
  const out = [];
  const walk = (d) => {
    let names;
    try { names = readdirSync(d).sort(); } catch (err) { return `\`${d}\` could not be listed (${err?.code || err?.message})`; }
    for (const n of names) {
      const p = join(d, n);
      let st;
      try { st = lstatSync(p); } catch (err) { return `\`${p}\` could not be examined (${err?.code || err?.message})`; }
      out.push({ path: p, st });
      if (out.length > GRADER_TREE_MAX_ENTRIES) return `it holds more than ${GRADER_TREE_MAX_ENTRIES} entries`;
      if (st.isDirectory()) { const w = walk(p); if (w) return w; }
    }
    return null;
  };
  const why = walk(root);
  return why ? { why } : { entries: out };
}

/**
 * Could uid `who.uid` (groups `who.groups`, null when unknown) change what this
 * entry is? Its owner can always chmod it; root can do anything; otherwise the
 * write bit of the class it falls in. Unknown groups read a group-writable
 * entry as writable.
 */
function canWrite(st, who) {
  if (who.uid === 0 || st.uid === who.uid) return true;
  if (st.mode & 0o020) {
    if (!Array.isArray(who.groups) || who.groups.includes(st.gid)) return true;
  }
  return Boolean(st.mode & 0o002);
}

/**
 * A2: the paths under (and above) the grader-owned directory `home` that the
 * participant could change. `{ paths }` (empty when none) or `{ why }`.
 * A directory it can write lets it replace any entry in it, except where the
 * directory is sticky and the entry is not its own.
 */
export function graderWritable(home, who) {
  const paths = [];
  const stat = (p) => { try { return lstatSync(p); } catch { return null; } };
  // Above: each ancestor that could rename the next component away.
  const chain = [];
  for (let d = home; ; d = dirname(d)) { chain.unshift(d); if (d === dirname(d)) break; }
  for (let k = 0; k < chain.length - 1; k += 1) {
    const dir = stat(chain[k]); const child = stat(chain[k + 1]);
    if (!dir || !child) return { why: `\`${dir ? chain[k + 1] : chain[k]}\` could not be examined` };
    if (canWrite(dir, who) && !((dir.mode & 0o1000) && child.uid !== who.uid && who.uid !== 0)) paths.push(chain[k]);
  }
  const top = stat(home);
  if (!top) return { why: `\`${home}\` could not be examined` };
  const tree = graderTree(home);
  if (tree.why) return { why: tree.why };
  const byPath = new Map([[home, top], ...tree.entries.map((e) => [e.path, e.st])]);
  for (const [p, st] of byPath) {
    if (st.isDirectory()) {
      if (canWrite(st, who)) paths.push(p);   // add, remove or replace anything in it
    } else if (canWrite(st, who)) paths.push(p);
  }
  return { paths: [...new Set(paths)] };
}

/** A2: one digest of everything under the grader-owned directory `root` —
 *  each entry's relative path, its type, a regular file's bytes, a link's
 *  target. `{ digest }` or `{ why }`. */
export function graderTreeDigest(root) {
  const tree = graderTree(root);
  if (tree.why) return { why: tree.why };
  const h = createHash("sha256");
  let bytes = 0;
  for (const { path, st } of tree.entries) {
    const rel = relative(root, path);
    if (st.isDirectory()) h.update(`d\0${rel}\0`);
    else if (st.isSymbolicLink()) {
      let t;
      try { t = readlinkSync(path); } catch (err) { return { why: `\`${path}\` could not be read (${err?.code || err?.message})` }; }
      h.update(`l\0${rel}\0${t}\0`);
    } else if (st.isFile()) {
      let b;
      try { b = readFileSync(path); } catch (err) { return { why: `\`${path}\` could not be read (${err?.code || err?.message})` }; }
      bytes += b.length;
      if (bytes > GRADER_TREE_MAX_BYTES) return { why: `it holds more than ${GRADER_TREE_MAX_BYTES} bytes` };
      h.update(`f\0${rel}\0${b.length}\0`); h.update(b);
    } else h.update(`o\0${rel}\0`);
  }
  return { digest: h.digest("hex") };
}

/**
 * A2: what `stwin start` records, before any participant runs, for every check
 * that names a machine-owned grader under a directory the operator names
 * (`graderRoots`): `{ [script as the contract spells it]: { root, digest } }`,
 * or null when there is none. verify() compares (see graderForm).
 */
export function graderDigestsAt(preds, graderRoots) {
  const out = {};
  const roots = (graderRoots || []).filter((r) => typeof r === "string" && isAbsolute(r));
  for (const p of preds || []) {
    const words = p && typeof p.run === "string" && /^'?\//.test(p.run) ? literalWords(p.run) : null;
    if (!words || words.length < 2 || !isAbsolute(words[1])) continue;
    let rp;
    try { rp = realpathSync(words[1]); } catch { continue; }
    for (const g of roots) {
      let rg;
      try { rg = realpathSync(g); } catch { continue; }
      if (!within(rg, rp)) continue;
      const d = graderTreeDigest(rg);
      if (d.digest) out[words[1]] = { root: rg, digest: d.digest };
      break;
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Is this check on the allowlist? `{ ok: true, parts: [{kind, paths}] }` or
 * `{ ok: false, why }`. `baseScripts` is the BASE commit's `scripts` map
 * (null when the base has no readable package.json).
 */
export function allowlisted(pred, { baseScripts, owned = null } = {}) {
  if (!pred || typeof pred.run !== "string") return { ok: false, why: "the check has no command" };
  if (pred.shell === true) return { ok: false, why: "the check is handed to a shell" };
  // G1 (round 6): a check whose program is named by an absolute path is a
  // machine-owned grader or nothing.
  const gr = graderForm(pred.run, owned);
  if (gr) return gr.why ? { ok: false, why: gr.why } : { ok: true, parts: [gr.part] };
  const split = splitParts(pred.run);
  if (split.why) return { ok: false, why: split.why };
  const out = [];
  for (const words of split.parts) {
    const c = classifyPart(words, { inScript: false });
    if (c.why) return { ok: false, why: c.why };
    if (c.kind !== "npm") { out.push(c); continue; }
    if (!baseScripts || typeof baseScripts.test !== "string") {
      return { ok: false, why: "`npm test` runs `scripts.test`, and the base commit has none: a script the mission wrote is the mission's own exam" };
    }
    for (const key of ["pretest", "test", "posttest"]) {
      const body = baseScripts[key];
      if (body === undefined) continue;
      if (typeof body !== "string") return { ok: false, why: `the base commit's \`scripts.${key}\` is not a string` };
      const inner = splitParts(body, { glob: true });   // the base's own script: a glob there is the base's
      if (inner.why) return { ok: false, why: `the base commit's \`scripts.${key}\` (\`${body}\`): ${inner.why}` };
      for (const iw of inner.parts) {
        const ic = classifyPart(iw, { inScript: true });
        if (ic.why) return { ok: false, why: `the base commit's \`scripts.${key}\` is not on the allowlist: ${ic.why}` };
        // R1: a jest or vitest run reached through npm gets its report flags after
        // `npm test --`, which npm hands only to the END of `scripts.test`: so it
        // is read only when it is the whole of `scripts.test`.
        if (ic.kind === "jest" || ic.kind === "vitest") {
          if (key !== "test" || inner.parts.length !== 1) {
            return { ok: false, why: `the base commit's \`scripts.${key}\` (\`${body}\`) runs ${ic.kind} other than as the whole of \`scripts.test\`, where this verifier cannot hand it the flags that write its report` };
          }
          out.push({ ...ic, viaNpm: true });
          continue;
        }
        out.push(ic);
      }
    }
  }
  return { ok: true, parts: out };
}

// ---------------------------------------------------------------------------
// (2) The base-locked spec
// ---------------------------------------------------------------------------

/** Runner configuration, by file name, in any directory. */
// F1 (round 4): every file a runner on the allowlist reads as configuration,
// from that runner's own documentation and source —
//   pytest  _pytest/config/findpaths.py `locate_config`: pytest.toml, .pytest.toml,
//           pytest.ini, .pytest.ini, pyproject.toml, tox.ini, setup.cfg; and
//           conftest.py in any directory
//   npm     .npmrc (project; user and global are pinned by `collector`)
//   node    node.config.json (read with --experimental-config-file)
//   jest    jest.config.*, package.json `jest`, and babel's babel.config.*,
//           .babelrc*, package.json `babel`; setup files by their usual names
//   vitest  vitest.config.*, vite.config.*, vitest.workspace.*, vitest.projects.*
//   go      go.work, go.work.sum          cargo  .cargo/config[.toml], rust-toolchain[.toml]
// Each is restored from the base commit, and one the base lacked is removed.
const CONFIG_NAME = /^(?:(?:jest|vitest|vite|vitest\.workspace|vitest\.projects|babel)\.config\.[cm]?[jt]s(?:on)?|(?:vitest\.workspace|vitest\.projects)\.[cm]?[jt]s(?:on)?|\.babelrc(?:\.[a-z]+)?|\.?pytest\.(?:ini|toml)|tox\.ini|setup\.cfg|pyproject\.toml|conftest\.py|\.npmrc|node\.config\.json|go\.work(?:\.sum)?|rust-toolchain(?:\.toml)?|(?:jest|vitest)\.setup\.[cm]?[jt]s|setupTests\.[cm]?[jt]s|\.gitattributes)$/i;   // `i`: a case-folding volume reads `.NPMRC` as `.npmrc`
const CONFIG_PATH = /(?:^|\/)\.cargo\/config(?:\.toml)?$/i;
const isConfig = (p) => CONFIG_NAME.test(p.split("/").pop()) || CONFIG_PATH.test(p);
// ROUND 5 (A5c): package.json fields a node or npm reads as CONFIGURATION are the
// base's — every field except the dependency declarations below, which may
// differ: a package the employee adds is its product code (KNOWN-LIMITS 1).
const PKG_DEP_KEYS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "overrides"];
const isManifest = (p) => p.split("/").pop() === "package.json";
const NEVER = new Set([".git", "node_modules"]);

function lockable(p) {
  if (p.split("/").some((s) => NEVER.has(s))) return false;
  return isSpecPath(p) || isConfig(p);
}

/** Make `dir` (relative) a real directory inside the checkout: a component that
 *  is a symlink or a file is removed first, so nothing is written through it. */
function realDirs(checkout, rel) {
  let at = checkout;
  for (const seg of rel.split("/").filter(Boolean)) {
    at = join(at, seg);
    let st = null;
    try { st = lstatSync(at); } catch { st = null; }
    if (st && !st.isDirectory()) { rmSync(at, { force: true, recursive: true }); st = null; }
    if (!st) mkdirSync(at);
  }
}

/** The checkout already holds exactly these bytes, in a plain file with one
 *  link and the same executable bit: nothing to restore, nothing to remove. */
function already(dest, body, mode) {
  try {
    const st = lstatSync(dest);
    if (!st.isFile() || st.nlink !== 1) return false;
    if (((st.mode & 0o111) !== 0) !== (mode === "100755")) return false;
    return readFileSync(dest).equals(Buffer.from(body));
  } catch { return false; }
}

function listTree(read, rev) {
  const out = String(read(["ls-tree", "-r", "-z", "--full-tree", rev], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] }));
  const entries = [];
  for (const rec of out.split("\0").filter(Boolean)) {
    const tab = rec.indexOf("\t");
    const [mode, type, oid] = rec.slice(0, tab).split(" ");
    entries.push({ mode, type, oid, path: rec.slice(tab + 1) });
  }
  return entries;
}

function blob(read, rev, p) {
  return read(["cat-file", "blob", `${rev}:${p}`], { maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

/** Variables that would point git somewhere other than the directory given. */
const GIT_REDIRECT = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_ATTR_SOURCE", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"];

/**
 * ROUND 5 (A3): the base's exam bytes as the OPERATOR's git would write them,
 * and as nothing the mission controls would. A throwaway git directory of the
 * verifier's own borrows the repository's objects (`objects/info/alternates`)
 * and nothing else: no repository-local config (so no filter driver, `core.autocrlf`
 * or `core.eol` the mission set), no `info/attributes`, and the attributes are
 * read from the BASE commit (`--attr-source`), not from the checkout. The
 * operator's own global and system configuration still applies, so an operator
 * filter (git-lfs) is honoured. A git too old for `--attr-source` reads no
 * repository attributes at all here: raw bytes, never the mission's.
 */
function operatorView(read) {
  const common = String(read(["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })).trim();
  if (!common || /\n/.test(common)) throw new Error("the repository's git directory could not be located");
  const dir = mkdtempSync(join(tmpdir(), "stwin-exam-git-"));
  mkdirSync(join(dir, "objects", "info"), { recursive: true });
  mkdirSync(join(dir, "refs"));
  writeFileSync(join(dir, "HEAD"), "ref: refs/heads/stwin-none\n");
  writeFileSync(join(dir, "objects", "info", "alternates"), join(common, "objects") + "\n");
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (GIT_REDIRECT.includes(k) || /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(k)) delete env[k];
  let attrSource = true;
  const get = (rev, p) => {
    const args = ["--git-dir", dir, ...(attrSource ? ["--attr-source", rev] : []), "cat-file", "--filters", `${rev}:${p}`];
    try {
      return execFileSync("git", args, { env, maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      if (attrSource && /attr-source/.test(String(err?.stderr || ""))) { attrSource = false; return get(rev, p); }
      throw err;
    }
  };
  return { get, cleanup() { try { rmSync(dir, { recursive: true, force: true }); } catch { /* left */ } } };
}

/**
 * Put the base's exam back into the checkout. Returns
 * `{ ok: true, restored, removed, baseFiles, baseScripts, specFiles }` or
 * `{ ok: false, why }` — a lock that could not be made is never a clean one.
 */
export function lockToBase(read, checkout, baseRev, headRev = "HEAD", preds = []) {
  let view = null;
  try {
    view = operatorView(read);
    const bytes = (p, mode) => (mode === "120000" ? blob(read, baseRev, p) : view.get(baseRev, p));
    const base = listTree(read, baseRev).filter((e) => e.type === "blob");
    const head = listTree(read, headRev).filter((e) => e.type === "blob" || e.type === "commit");
    const baseSet = new Set(base.map((e) => e.path));
    // ROUND 5 (A3): an unchanged blob is NOT an unchanged file. `git worktree add`
    // wrote it through HEAD's `.gitattributes` (eol, working-tree-encoding,
    // ident), `.git/info/attributes` and repository-local config, all of which
    // the mission can write, so every exam file is compared with the base blob
    // as `operatorView` renders it (`git cat-file`, base attributes, operator
    // config only) and written from that when they differ. Nothing the
    // checkout holds is trusted.
    const headAt = new Map(head.map((e) => [e.path, e]));
    const linkHolds = (dest, body) => { try { return lstatSync(dest).isSymbolicLink() && readlinkSync(dest) === Buffer.from(body).toString("utf8"); } catch { return false; } };
    const restored = [];
    const removed = [];
    const replaced = [];   // paths whose bytes the mission had changed, put back
    const specFiles = new Map();
    for (const e of base) {
      if (!lockable(e.path)) continue;
      const body = bytes(e.path, e.mode);
      const dest = join(checkout, e.path);
      realDirs(checkout, dirname(e.path) === "." ? "" : dirname(e.path));
      if (e.mode === "120000" ? linkHolds(dest, body) : already(dest, body, e.mode)) {
        restored.push(e.path);
        if (isSpecPath(e.path)) specFiles.set(e.path, Buffer.from(body).toString("utf8"));
        continue;
      }
      rmSync(dest, { force: true, recursive: true });   // never write through a link, a hard link or a directory
      replaced.push(e.path);
      if (e.mode === "120000") {
        // A link at base is restored as the same link, from the base's bytes.
        symlinkSync(Buffer.from(body).toString("utf8"), dest);
      } else {
        writeFileSync(dest, body);
        if (e.mode === "100755") chmodSync(dest, 0o755);
      }
      restored.push(e.path);
      if (isSpecPath(e.path) && e.mode !== "120000") specFiles.set(e.path, Buffer.from(body).toString("utf8"));
    }
    for (const e of head) {
      if (baseSet.has(e.path) || !isConfig(e.path) || e.path.split("/").some((s) => NEVER.has(s))) continue;
      rmSync(join(checkout, e.path), { force: true, recursive: true });
      // An `.npmrc` is left as an EMPTY file rather than absent: npm reads nothing
      // from it, and a file that exists before the graded commands run is bound
      // read-only to them (src/egress.js), so none of them can write one back.
      if (/^\.npmrc$/i.test(e.path.split("/").pop())) { try { writeFileSync(join(checkout, e.path), ""); } catch { /* absent is still inert */ } }
      removed.push(e.path);
    }
    // ROUND 5 (A5c): every package.json is the base's, field for field, except the
    // dependency declarations (PKG_DEP_KEYS), which are HEAD's. Node and npm read
    // `imports`, `exports`, `type`, `main`, `scripts`, `workspaces`, … as
    // configuration of the base's tests; none of them is the mission's to move.
    // A package.json the base did not have, in a directory that holds (or is
    // above) a base exam file, changes the package scope those files resolve in,
    // and is removed; at the root, where nothing of the base's is above it, it
    // keeps only its dependency declarations.
    const raw = (rev, p) => Buffer.from(blob(read, rev, p));
    const parse = (buf) => { try { const v = JSON.parse(buf.toString("utf8").replace(/^\uFEFF/, "")); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; } };
    const depsOf = (o) => Object.fromEntries(PKG_DEP_KEYS.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));
    const headBlobs = new Map(head.filter((e) => e.type === "blob").map((e) => [e.path, e]));
    const writeExact = (p, body, label, mode) => {
      const dest = join(checkout, p);
      realDirs(checkout, dirname(p) === "." ? "" : dirname(p));
      if (already(dest, body, mode)) return;
      rmSync(dest, { force: true, recursive: true });
      writeFileSync(dest, body);
      if (mode === "100755") chmodSync(dest, 0o755);
      replaced.push(label);
    };
    let baseScripts = null;
    for (const e of base) {
      if (!isManifest(e.path) || e.path.split("/").some((s) => NEVER.has(s))) continue;
      const body = Buffer.from(bytes(e.path, e.mode));
      const basePkg = parse(body);
      if (e.path === "package.json") {
        if (!basePkg) return { ok: false, why: "the base commit's package.json does not parse, so its scripts could not be restored" };
        baseScripts = typeof basePkg.scripts === "object" && basePkg.scripts && !Array.isArray(basePkg.scripts) ? basePkg.scripts : {};
      }
      const h = headBlobs.get(e.path);
      const headPkg = h ? parse(raw(headRev, e.path)) : null;
      const theirs = depsOf(headPkg);
      const same = !basePkg || !headPkg || JSON.stringify(depsOf(basePkg)) === JSON.stringify(theirs);
      if (same) writeExact(e.path, body, `${e.path} (every field but the dependencies)`, e.mode);
      else {
        const merged = { ...basePkg };
        for (const k of PKG_DEP_KEYS) { if (theirs[k] === undefined) delete merged[k]; else merged[k] = theirs[k]; }
        writeExact(e.path, Buffer.from(JSON.stringify(merged, null, 2) + "\n"), `${e.path} (every field but the dependencies)`, e.mode);
      }
      restored.push(`${e.path} (every field but the dependencies)`);
    }
    const examDirs = new Set([""]);
    const scriptPaths = [];
    for (const pred of preds) {
      const plan = allowlisted(pred, { baseScripts });
      if (plan.ok) for (const part of plan.parts) if (part.kind === "script") scriptPaths.push(part.path);
    }
    for (const p of [...base.filter((e) => lockable(e.path) || isManifest(e.path)).map((e) => e.path), ...scriptPaths]) {
      const segs = p.split("/").slice(0, -1);
      for (let n = 0; n <= segs.length; n++) examDirs.add(segs.slice(0, n).join("/"));
    }
    for (const e of head) {
      if (e.type !== "blob" || !isManifest(e.path) || baseSet.has(e.path) || e.path.split("/").some((s) => NEVER.has(s))) continue;
      const dir = e.path.includes("/") ? e.path.slice(0, e.path.lastIndexOf("/")) : "";
      if (!examDirs.has(dir)) continue;   // scopes only files the base never had
      if (dir === "") {
        const deps = depsOf(parse(raw(headRev, e.path)));
        rmSync(join(checkout, e.path), { force: true, recursive: true });
        writeFileSync(join(checkout, e.path), JSON.stringify(deps, null, 2) + "\n");
        removed.push("package.json (every field but the dependencies)");
      } else {
        rmSync(join(checkout, e.path), { force: true, recursive: true });
        removed.push(e.path);
      }
    }
    // F2(a): every script a check names — in the contract, or in the base's own
    // npm scripts — is put back byte for byte from the base. One the base did
    // not have is left out of `scripts`, and the gate grades it INCONCLUSIVE.
    const byPath = new Map(base.map((e) => [e.path, e]));
    const scripts = new Map();
    for (const pred of preds) {
      const plan = allowlisted(pred, { baseScripts });
      if (!plan.ok) continue;
      for (const part of plan.parts) {
        if (part.kind !== "script" || scripts.has(part.path)) continue;
        const e = byPath.get(part.path);
        if (!e || (e.mode !== "100644" && e.mode !== "100755")) { scripts.set(part.path, false); continue; }
        realDirs(checkout, dirname(e.path) === "." ? "" : dirname(e.path));
        const dest = join(checkout, e.path);
        const body = bytes(e.path, e.mode);
        if (!already(dest, body, e.mode)) {
          replaced.push(e.path);
          rmSync(dest, { force: true, recursive: true });
          writeFileSync(dest, body);
          if (e.mode === "100755") chmodSync(dest, 0o755);
        }
        restored.push(e.path);
        scripts.set(part.path, true);
      }
    }
    // A7 (2026-12-18): a test file the mission ADDED does not share the base
    // exam's run. A runner runs its files in one process (jest in band, vitest,
    // pytest, the verifier's unittest runner), so an added file could reach the
    // report the verifier reads — rewrite it at exit, force exit 0. Every added
    // file a read runner of these checks would discover is taken out of this
    // checkout; the check runs again on HEAD as the mission left it (src/verify.js),
    // where an added test that fails is still a FAIL. A file a check names
    // literally as an operand is the check's own, and stays.
    const parts = [];
    for (const pred of preds) {
      const plan = allowlisted(pred, { baseScripts });
      if (plan.ok) parts.push(...plan.parts);
    }
    const literal = new Set(parts.flatMap((x) => (Array.isArray(x.paths) ? x.paths : [])));
    const excluded = [];
    for (const e of head) {
      if (e.type !== "blob" || baseSet.has(e.path) || literal.has(e.path) || isConfig(e.path) || e.path.split("/").some((s) => NEVER.has(s))) continue;
      if (!parts.some((x) => discovers(x, e.path))) continue;
      rmSync(join(checkout, e.path), { force: true, recursive: true });
      excluded.push(e.path);
    }
    // What the mission ADDED (A1): a module next to a base python script, or
    // beside a base test pytest runs, is read for a standard-library name.
    const added = head.filter((e) => e.type === "blob" && !baseSet.has(e.path)).map((e) => e.path);
    // S1 (round 6): what the base's exam resolves from — every restored exam
    // file and every restored script — and everything the mission added beside
    // it (a submodule's directory included).
    const exam = [...base.filter((e) => lockable(e.path)).map((e) => e.path), ...[...scripts].filter(([, ok]) => ok).map(([p]) => p)];
    const addedAll = head.filter((e) => (e.type === "blob" || e.type === "commit") && !baseSet.has(e.path) && !isConfig(e.path) && !e.path.split("/").some((x) => NEVER.has(x))).map((e) => e.path);   // a config the base lacked was removed above
    return { ok: true, restored, removed, replaced, baseScripts, specFiles, scripts, added, exam, addedAll, excluded };
  } catch (err) {
    return { ok: false, why: `the base commit's exam could not be restored: ${err?.message || err}` };
  } finally { view?.cleanup(); }
}

// ---------------------------------------------------------------------------
// S1 (round 6): an added file that changes which file a base exam file resolves
// ---------------------------------------------------------------------------
//
// Measured by the round-5 verifier (KNOWN-LIMITS N1, N2, P3): a base test does
// `require("./helpers")` and the base has `helpers.js`; the mission adds only
// `helpers` (no extension), which CommonJS tries first. Or `expected.js` beside
// the base's `expected.json`. Or a `helpers/` package beside the base's
// `helpers.py`, which python imports first. Nothing the base wrote changed, and
// the base's test loaded the mission's file. The rule is by construction, not
// by resolver: beside a base exam file X.<ext>, an added X with another
// resolvable extension, with none, or a directory X; beside a base directory
// module X/ (index.*, __init__.py, package.json), an added X.<ext>.

const RESOLVES = /\.(?:[cm]?[jt]sx?|json|node|py[cw]?|so|pyd)$/i;
const DIR_MODULE = /^(?:index\.(?:[cm]?[jt]sx?|json|node)|__init__\.(?:py[cw]?|so|pyd)|package\.json)$/i;
const extOf = (name) => { const m = /\.[^./]+$/.exec(name); return m && m.index > 0 ? m[0] : ""; };
const under = (d, n) => (d ? `${d}/${n}` : n);

/** `null`, or why the mission's additions change what a base exam file loads. */
export function shadowWhy(lock) {
  if (!lock?.ok || !Array.isArray(lock.exam) || !Array.isArray(lock.addedAll)) return null;
  const fileKeys = new Map();   // dir/stem -> base path
  const dirKeys = new Map();    // dir -> base path of its index/__init__/package.json
  for (const p of lock.exam) {
    const name = p.split("/").pop();
    const d = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
    const ext = extOf(name);
    if (ext && RESOLVES.test(name)) fileKeys.set(under(d, name.slice(0, -ext.length)), p);
    if (d && DIR_MODULE.test(name)) dirKeys.set(d, p);
  }
  const hits = [];
  for (const a of lock.addedAll) {
    const name = a.split("/").pop();
    const d = a.includes("/") ? a.slice(0, a.lastIndexOf("/")) : "";
    const ext = extOf(name);
    const key = ext ? (RESOLVES.test(name) ? under(d, name.slice(0, -ext.length)) : null) : a;
    if (key !== null && fileKeys.has(key) && fileKeys.get(key) !== a) { hits.push([a, fileKeys.get(key)]); continue; }
    if (key !== null && dirKeys.has(key)) { hits.push([a, dirKeys.get(key)]); continue; }
    const segs = a.split("/");
    for (let n = 1; n < segs.length; n++) {
      const anc = segs.slice(0, n).join("/");
      if (fileKeys.has(anc)) { hits.push([a, fileKeys.get(anc)]); break; }
    }
  }
  if (!hits.length) return null;
  return `the mission added ${hits.slice(0, 5).map(([a, b]) => `\`${a}\` beside the base's \`${b}\``).join(", ")}${hits.length > 5 ? ", …" : ""}: `
    + "a file of the same name with another extension, with none, or a directory of that name changes which file a base test or script resolves, so the base's exam would not be the one that ran";
}

// ---------------------------------------------------------------------------
// ROUND 5 (A1): python runs isolated; a mission module named like the stdlib is refused
// ---------------------------------------------------------------------------
//
// `python3 check.py` puts check.py's directory FIRST on sys.path, so a
// `subprocess.py` the mission adds beside a base check.py is imported in place
// of the standard library's, and runs in the base check's process. A base
// script is therefore run as `python3 -I <runner> check.py`: no script
// directory, no user site, no PYTHON* variable read; the runner (the
// verifier's own file, outside the checkout) APPENDS the script's directory,
// after the standard library and site-packages, so sibling base modules still
// import. pytest gets `--import-mode=append` for the same order. And a module
// the mission added, in a directory either one puts on sys.path, whose name is
// a standard-library module's, is refused before anything runs: INCONCLUSIVE.

const isPy = (part) => part.kind === "script" && (part.runner === "python3" || part.runner === "python");
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/** The runner a base python script is started through (`python3 -I pyrun.py <script> …`). */
const PYRUN = `import os, sys, runpy
sys.dont_write_bytecode = True
_prefix = os.environ.get("PYTHONPYCACHEPREFIX")
if _prefix:
    sys.pycache_prefix = _prefix
_script = sys.argv[1]
del sys.argv[0]
sys.path.append(os.path.dirname(os.path.abspath(_script)))
runpy.run_path(_script, run_name="__main__")
`;

/** U1: the verifier's own unittest runner (`python3 -I unitrun.py <start> <top>`).
 *  Everything it uses is imported and bound before the checkout is on sys.path;
 *  the top-level directory is APPENDED, so discover() finds it present and does
 *  not insert it first. One JSON line per test, flushed as it is decided: a run
 *  that ends early leaves the obligations it never reached unreported. */
const unitRun = (out) => `import os, sys, json, unittest
sys.dont_write_bytecode = True
_prefix = os.environ.get("PYTHONPYCACHEPREFIX")
if _prefix:
    sys.pycache_prefix = _prefix
_OUT = ${JSON.stringify(out)}
_start, _top = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
del sys.argv[1:]
_dumps, _realpath, _modules = json.dumps, os.path.realpath, sys.modules
_fh = open(_OUT, "a", encoding="utf-8")
def _rec(test, status):
    name = getattr(test, "_testMethodName", None) or str(test)
    f = getattr(_modules.get(type(test).__module__), "__file__", None)
    _fh.write(_dumps({"file": _realpath(f) if f else None, "name": name, "status": status}) + "\\n")
    _fh.flush()
class _Result(unittest.TextTestResult):
    def addSuccess(self, test):
        super().addSuccess(test); _rec(test, "pass")
    def addFailure(self, test, err):
        super().addFailure(test, err); _rec(test, "fail")
    def addError(self, test, err):
        super().addError(test, err); _rec(test, "fail")
    def addSkip(self, test, reason):
        super().addSkip(test, reason); _rec(test, "skip")
    def addExpectedFailure(self, test, err):
        super().addExpectedFailure(test, err); _rec(test, "skip")
    def addUnexpectedSuccess(self, test):
        super().addUnexpectedSuccess(test); _rec(test, "fail")
    def addSubTest(self, test, subtest, err):
        super().addSubTest(test, subtest, err)
        if err is not None:
            _rec(test, "fail")
sys.path.append(_top)
_result = unittest.TextTestRunner(resultclass=_Result).run(unittest.defaultTestLoader.discover(_start, top_level_dir=_top))
_fh.close()
sys.exit(5 if not _result.testsRun else 0 if _result.wasSuccessful() else 1)
`;

/**
 * The text actually spawned for a check whose contract names a base python
 * script: each such part becomes `python3 -I "<runner>" <path>`. `{ run }`
 * (null: nothing to rewrite) or `{ why }`.
 */
export function isolatedRun(text, runner, { reports = null, npmRunner = null, unitRunner = runner ? join(dirname(runner), "unitrun.py") : null } = {}) {
  const split = splitParts(text);
  if (split.why) return { run: null };
  let changed = false;
  let py = false;
  let n = 0;
  // R1 (round 6): jest and vitest write their machine report to a file in the
  // verifier's own directory, named by flags this verifier appends — after the
  // allowlisted words, or after `npm test --` when `scripts.test` is the runner.
  const flags = (kind) => (kind === "jest"
    ? ["--json", `--outputFile=${reports}/jest-${n++}.json`]
    : ["--reporter=json", `--outputFile=${reports}/vitest-${n++}.json`]);
  const out = split.parts.map((words) => {
    const c = classifyPart(words, { inScript: false });
    if (c.why) return words.join(" ");
    if (isPy(c)) { changed = true; py = true; return [c.runner, "-I", `"${runner}"`, words[1]].join(" "); }
    // U1: unittest is never spawned as written — `-m` would put the checkout first.
    if (c.kind === "unittest") { changed = true; py = true; return [c.runner, "-I", `"${unitRunner}"`, c.start, c.top].join(" "); }
    if (reports && (c.kind === "jest" || c.kind === "vitest")) { changed = true; return [...words, ...flags(c.kind)].join(" "); }
    if (reports && c.kind === "npm" && (npmRunner === "jest" || npmRunner === "vitest")) { changed = true; return [...words, "--", ...flags(npmRunner)].join(" "); }
    return words.join(" ");
  });
  if (!changed) return { run: null };
  if (py && (!runner || /["\\$`\n]/.test(runner))) return { why: `the verifier's python runner \`${runner}\` holds a character a command cannot carry` };
  if (py && (!unitRunner || /["\\$`\n]/.test(unitRunner))) return { why: `the verifier's unittest runner \`${unitRunner}\` holds a character a command cannot carry` };
  if (n && !/^\/[A-Za-z0-9._/-]+$/.test(reports)) return { why: `the verifier's report directory \`${reports}\` holds a character a command cannot carry` };
  return { run: out.join(" && ") };
}

/**
 * Before a check that runs python is spawned: `null`, or why it is INCONCLUSIVE.
 * `stdlib(python)` returns the interpreter's standard-library module names
 * (a Set), or null when it cannot tell.
 */
export function pythonPreflight(pred, plan, lock, stdlib, importable = null) {
  if (!plan?.ok || !lock?.ok) return null;
  const py = plan.parts.filter(isPy);
  // U1: unittest imports from the same places pytest's append mode does.
  const pytest = plan.parts.filter((p) => p.kind === "pytest" || p.kind === "unittest");
  if (!py.length && !pytest.length) return null;
  const direct = splitParts(pred.run).parts?.map((w) => classifyPart(w, { inScript: false })) || [];
  if (py.some((p) => !direct.some((d) => isPy(d) && d.path === p.path))) {
    return "a base python script an npm script starts cannot be run isolated (`python3 -I`), so a module the mission added beside it could stand in for the standard library";
  }
  const dirs = new Map();   // directory on sys.path -> interpreter
  for (const p of py) dirs.set(dirOf(p.path), p.runner);
  for (const part of pytest) {
    const python = part.kind === "unittest" ? part.runner : "python3";
    dirs.set("", dirs.get("") || python);
    for (const o of obligationsFor(part, lock.specFiles)) {
      const segs = o.file.split("/").slice(0, -1);
      for (let n = 0; n <= segs.length; n++) { const d = segs.slice(0, n).join("/"); if (!dirs.has(d)) dirs.set(d, python); }
    }
  }
  const found = [];   // { name, path, python }
  for (const p of lock.added || []) {
    for (const [d, python] of dirs) {
      if (d && !p.startsWith(d + "/")) continue;
      const rest = (d ? p.slice(d.length + 1) : p).split("/");
      let name = null;
      if (rest.length === 1 && /\.(?:py[cw]?|so|pyd)$/.test(rest[0])) name = rest[0].split(".")[0];
      else if (rest.length === 2 && /^__init__\./.test(rest[1])) name = rest[0];   // a regular package; a bare directory never beats the stdlib
      if (name && /^[A-Za-z_]\w*$/.test(name)) found.push({ name, path: p, python });
    }
  }
  if (!found.length) return null;
  const bad = [];
  const asked = new Map();
  for (const f of found) {
    if (!asked.has(f.python)) asked.set(f.python, stdlib(f.python));
    const names = asked.get(f.python);
    if (!names) return `the mission added \`${f.path}\` where python imports from, and which names the standard library holds could not be read from \`${f.python}\``;
    if (names.has(f.name)) bad.push(f);
  }
  // P1 (round 6): a base script that puts its own directory first on sys.path
  // (`sys.path.insert(0, …)`) undoes `-I` for itself, so an added module whose
  // name the isolated interpreter can ALREADY import — from site-packages, not
  // only the standard library — would be imported in its place. Refused too.
  const rest = found.filter((f) => !bad.includes(f));
  for (const python of new Set(rest.map((f) => f.python))) {
    const mine = rest.filter((f) => f.python === python);
    const has = typeof importable === "function" ? importable(python, [...new Set(mine.map((f) => f.name))]) : null;
    if (!has) return `the mission added \`${mine[0].path}\` where python imports from, and whether \`${python}\` can already import that name could not be read`;
    for (const f of mine) if (has.has(f.name)) bad.push({ ...f, site: true });
  }
  if (!bad.length) return null;
  const site = bad.filter((f) => f.site);
  if (site.length && site.length === bad.length) {
    return `the mission added ${site.slice(0, 5).map((f) => `\`${f.path}\``).join(", ")}${site.length > 5 ? ", …" : ""}, named like the installed module${site.length > 1 ? "s" : ""} ${[...new Set(site.map((f) => `\`${f.name}\``))].join(", ")} the isolated interpreter already imports, where the base's python check imports from — a base script that puts its own directory first would import the mission's instead`;
  }
  return `the mission added ${bad.slice(0, 5).map((f) => `\`${f.path}\``).join(", ")}${bad.length > 5 ? ", …" : ""}, which shadows the standard library module${bad.length > 1 ? "s" : ""} ${[...new Set(bad.map((f) => `\`${f.name}\``))].join(", ")} where the base's python check imports from`;
}

/** Which of `names` the isolated interpreter can already import (stdlib or
 *  site-packages), asked of `python -I` from an empty directory: `find_spec`
 *  locates a top-level module without running it. null when it cannot tell. */
export function importableNames(python, names, env) {
  let dir = null;
  try {
    dir = mkdtempSync(join(tmpdir(), "stwin-exam-py-"));
    const out = execFileSync(python, ["-I", "-c", "import sys, importlib.util as u\nfor n in sys.argv[1:]:\n    try:\n        s = u.find_spec(n)\n    except Exception:\n        s = True\n    if s is not None:\n        print(n)\n", ...names],
      { cwd: dir, env: { PATH: env?.PATH ?? "/usr/bin:/bin" }, encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] });
    return new Set(out.split("\n").map((x) => x.trim()).filter(Boolean));
  } catch { return null; } finally { if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* left */ } } }
}

/** The interpreter's standard-library module names, asked of `python -I`; null when it cannot tell. */
export function stdlibNames(python, env) {
  try {
    const out = execFileSync(python, ["-I", "-c", "import sys; print(chr(10).join(sorted(sys.stdlib_module_names)))"],
      { env: { PATH: env?.PATH ?? "/usr/bin:/bin" }, encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] });
    const names = new Set(out.split("\n").map((x) => x.trim()).filter(Boolean));
    return names.size > 50 ? names : null;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// Obligations: what the base states, and what the runner says it ran
// ---------------------------------------------------------------------------

/** test("name") / it("name") — not `.test(` (a RegExp), not skip/todo. */
const JS_DECL = /(?<![\w$.])(?:test|it)\s*(?:\.\s*(only|skip|todo)\s*)?\(\s*(["'])((?:\\.|(?!\2)[^\\\n])*)\2/g;
const PY_DECL = /^[ \t]*(?:async[ \t]+)?def[ \t]+(test\w*)[ \t]*\(/gm;

function stripJsComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1 ");
}
const unescape = (s) => s.replace(/\\(.)/g, "$1");

/** test( / it( call sites, any first argument (a template literal, a variable),
 *  `.skip`/`.todo`/`.only` included: the runner reports those as skipped. */
const JS_CALL = /(?<![\w$.])(?:test|it)\s*(?:\.\s*(?:only|skip|todo)\s*)?\(\s*(?=["'`\w$[{(])/g;
/** Quoted strings emptied (one line at a time), so `"node --test <path>"` in a
 *  string is not a call; what is left of a regex literal fails the lookahead. */
const blankStrings = (src) => src.replace(/"(?:\\.|[^"\\\n])*"/g, '""').replace(/'(?:\\.|[^'\\\n])*'/g, "''");

/** How many tests a base spec file declares, at least — counted, never named
 *  (F3): a lower bound the runner's report for that file must reach. */
export function declaredCount(path, text) {
  if (/\.py$/i.test(path)) return [...text.replace(/#[^\n]*/g, " ").matchAll(PY_DECL)].length;
  if (!/\.[mc]?[jt]sx?$/i.test(path)) return 0;
  return [...blankStrings(stripJsComments(text)).matchAll(JS_CALL)].length;
}

/** Obligation names a base spec file states — used only to NAME what is
 *  missing in a refusal; the gate itself counts (`declaredCount`). */
export function declaredNames(path, text) {
  const out = [];
  if (/\.py$/i.test(path)) {
    const src = text.replace(/#[^\n]*/g, " ");
    for (const m of src.matchAll(PY_DECL)) out.push(m[1]);
    return out;
  }
  if (!/\.[mc]?[jt]sx?$/i.test(path)) return out;
  for (const m of stripJsComments(text).matchAll(JS_DECL)) {
    if (m[1] === "skip" || m[1] === "todo") continue;
    out.push(unescape(m[3]));
  }
  return out;
}

/**
 * MORNING7 F2: the test names a base spec file declares skipped or todo
 * UNCONDITIONALLY, in its own bytes — one entry per declaration (a multiset).
 *   JS:     test.skip("n") / it.todo("n") (as JS_DECL reads them), xit("n") /
 *           xtest("n"), and node's `test("n", { skip: true | "why" })` /
 *           `{ todo: … }` with a literal value.
 *   Python: `@unittest.skip(…)` / `@pytest.mark.skip` directly on `def test_…`.
 * Not read, so a skip they cause is not the base's declaration: describe.skip /
 * xdescribe children, a skip option that is an expression, `t.skip()` in a body,
 * a class-level skip, skipIf / skipUnless / mark.skipif (conditional).
 */
const JS_XDECL = /(?<![\w$.])x(?:it|test)\s*\(\s*(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g;
const JS_OPTDECL = /(?<![\w$.])(?:test|it)\s*\(\s*(["'])((?:\\.|(?!\1)[^\\\n])*)\1\s*,\s*\{([^{}]*)\}/g;
const JS_OPT_SKIP = /(?:^|[,\s])(?:skip|todo)\s*:\s*(?:true\b|"(?:\\.|[^"\\\n])+"|'(?:\\.|[^'\\\n])+')\s*(?:,|$)/;
const PY_SKIP_DECL = /^[ \t]*@(?:unittest\.skip[ \t]*\(|pytest\.mark\.skip(?![\w]))[^\n]*\n(?:[ \t]*(?!(?:async[ \t]+)?def\b|class\b)[^\n]*\n){0,20}?[ \t]*(?:async[ \t]+)?def[ \t]+(test\w*)[ \t]*\(/gm;
export function declaredSkips(path, text) {
  const out = [];
  if (/\.py$/i.test(path)) {
    const src = text.replace(/#[^\n]*/g, " ");
    for (const m of src.matchAll(PY_SKIP_DECL)) if (pyUnconditional(src, m.index)) out.push(m[1]);
    return out;
  }
  if (!/\.[mc]?[jt]sx?$/i.test(path)) return out;
  const src = stripJsComments(text);
  // Positions are judged on a copy with every string emptied in place (same
  // length), so a brace or a keyword inside a test name cannot move a block.
  const shape = blankStringsKeepLength(src);
  for (const m of src.matchAll(JS_DECL)) if ((m[1] === "skip" || m[1] === "todo") && jsUnconditional(shape, m.index)) out.push(unescape(m[3]));
  for (const m of src.matchAll(JS_XDECL)) if (jsUnconditional(shape, m.index)) out.push(unescape(m[2]));
  for (const m of src.matchAll(JS_OPTDECL)) if (JS_OPT_SKIP.test(m[3].trim()) && jsUnconditional(shape, m.index)) out.push(unescape(m[2]));
  return out;
}

/**
 * V7-N2 (closed 2026-12-18): a skip is the base's own decision only where the
 * declaration runs whatever the product's state is. `if (flags.legacy)
 * test.skip("adds")` in the base, with the mission flipping `flags.legacy`,
 * graded PASS because the regexes above found the declaration and could not
 * see the `if`. So a declaration counts only when its statement starts at a
 * statement boundary (not after `)`, `else`, `?`, `:`, `&&`, `||`, `=>`), and
 * every block that encloses it is the file itself or a `describe`/`suite`/
 * `context` callback. Anything else — an `if`, a loop, a helper function, a
 * `switch` — is not read as a declaration, so the runner's skip of that test
 * is "not the base's decision" and the check is INCONCLUSIVE, never PASS.
 */
const blankStringsKeepLength = (src) => src
  .replace(/"(?:\\.|[^"\\\n])*"/g, (s) => `"${" ".repeat(s.length - 2)}"`)
  .replace(/'(?:\\.|[^'\\\n])*'/g, (s) => `'${" ".repeat(s.length - 2)}'`)
  .replace(/`(?:\\.|[^`\\])*`/g, (s) => `\`${s.slice(1, -1).replace(/[^\n]/g, " ")}\``);
const SUITE_OPENER = /(?<![\w$.])(?:describe|suite|context)(?:\s*\.\s*(?:only|skip|todo))?\s*\(\s*(["'`])\s*\1\s*,\s*(?:async\s*)?(?:\(\s*\)\s*=>|function\s*\(\s*\))\s*$/;
export function jsUnconditional(shape, at) {
  // The statement must begin here: what precedes it, past whitespace, is a
  // boundary the statement does not depend on.
  const head = shape.slice(0, at);
  const before = head.replace(/\s+$/, "");
  if (before && !/[;{}]$/.test(before)) {
    // No semicolon: a newline may end the previous statement (ASI), unless what
    // precedes is a header that takes this statement as its body.
    if (!/\n\s*$/.test(head)) return false;
    if (/(?:^|[^\w$])(?:else|do)$/.test(before) || /(?:=>|[?:,&|=+\-*/%!<>(\[])$/.test(before)) return false;
    if (before.endsWith(")")) {
      let k = 0, j = before.length - 1;
      for (; j >= 0; j--) { const d = before[j]; if (d === ")") k++; else if (d === "(" && --k === 0) break; }
      if (/(?:^|[^\w$.])(?:if|for|while|switch|with|catch)\s*$/.test(before.slice(0, Math.max(0, j)))) return false;
    }
  }
  // Every enclosing block, innermost first, must be a suite callback.
  let depth = 0;
  let innermost = -1;
  for (let i = at - 1; i >= 0; i--) {
    const c = shape[i];
    if (c === "}") depth++;
    else if (c === "{") {
      if (depth > 0) { depth--; continue; }
      if (innermost < 0) innermost = i;
      if (!SUITE_OPENER.test(shape.slice(Math.max(0, i - 400), i))) return false;
    }
  }
  // Within the innermost block, no bracket left open before us: an unclosed
  // `(` or `[` means this is an argument (`[1, 2].forEach(n => test.skip(…))`).
  let k = 0;
  for (let j = at - 1; j > innermost; j--) {
    const d = shape[j];
    if (d === ")" || d === "]") k++;
    else if (d === "(" || d === "[") { if (k === 0) return false; k--; }
  }
  return true;
}
/** Python: the decorated `def` is at module level, or directly in a class
 *  body whose class is itself at module level (or nested only in classes). No
 *  `if`/`else`/`for`/`while`/`try`/`with`/`def` header may enclose it. */
export function pyUnconditional(src, at) {
  const lines = src.slice(0, at).split("\n");
  const first = src.slice(at).split("\n")[0];
  let indent = /^[ \t]*/.exec(first)[0].replace(/\t/g, "    ").length;
  for (let i = lines.length - 2; i >= 0 && indent > 0; i--) {
    const line = lines[i];
    if (!line.trim()) continue;
    const ind = /^[ \t]*/.exec(line)[0].replace(/\t/g, "    ").length;
    if (ind >= indent) continue;
    if (!/^[ \t]*class\s+\w+[^\n]*:\s*$/.test(line)) return false;
    indent = ind;
  }
  return indent === 0;
}

/** Node's own discovery, for `node --test` with no path (node 22 docs). */
const NODE_DISCOVERS = /(^|\/)(?:[^/]*[._-]test|test-[^/]*|test)\.[cm]?js$|(^|\/)test\/(?:.*\/)?[^/]+\.[cm]?js$/;
const PY_TEST_FILE = /(^|\/)(?:test_[^/]*|[^/]*_test)\.py$/;
const UNITTEST_FILE = /(^|\/)test[^/]*\.py$/;
/** R1: jest's default `testMatch` and vitest's default `include`. A base config
 *  that narrows them leaves a base file unreported: INCONCLUSIVE, never PASS. */
const JEST_DISCOVERS = /(^|\/)__tests__\/(?:.*\/)?[^/]+\.[cm]?[jt]sx?$|(^|\/)[^/]*[.](?:test|spec)\.[cm]?[jt]sx?$/;
const VITEST_DISCOVERS = /(^|\/)[^/]*\.(?:test|spec)\.[cm]?[jt]sx?$/;

function inScope(path, paths) {
  if (!paths || !paths.length) return true;
  return paths.some((p) => {
    if (/[*?]/.test(p)) {
      const rx = new RegExp("^" + p.split("/").map((seg) => (seg === "**" ? "\u0000" : seg.replace(/[.+@-]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]"))).join("/").replace(/\u0000\//g, "(?:.*/)?").replace(/\u0000/g, ".*") + "$");
      return rx.test(path);
    }
    return p === "." || p === "" || path === p || path.startsWith(p + "/");
  });
}

/** The base spec files a part of a check executes: `[{ file, count, names }]`. */
export function obligationsFor(part, specFiles) {
  const out = [];
  for (const [file, text] of specFiles) {
    if (!inScope(file, part.paths)) continue;
    if (part.kind === "node") {
      if (!part.paths.length && !NODE_DISCOVERS.test(file)) continue;
      if (!/\.[mc]?js$/i.test(file)) continue;
    } else if (part.kind === "pytest") {
      if (!PY_TEST_FILE.test(file)) continue;
    } else if (part.kind === "unittest") {
      // discover()'s default pattern, `test*.py`, on the file name.
      if (!UNITTEST_FILE.test(file)) continue;
    } else if (part.kind === "jest") {
      if (!JEST_DISCOVERS.test(file)) continue;
    } else if (part.kind === "vitest") {
      if (!VITEST_DISCOVERS.test(file)) continue;
    } else continue;
    out.push({ file, count: declaredCount(file, text), names: declaredNames(file, text), skips: declaredSkips(file, text) });
  }
  return out;
}

/**
 * W2-B-3: the assertion guard every node process of a graded command preloads
 * (`--require`, through the collector's NODE_OPTIONS: unlike `--import` it is
 * accepted by every node the package's engines allow, 18.0 included), before any test file or
 * product module is loaded.
 *
 * Measured 2026-12-18: `import assert from "node:assert/strict"; assert.equal
 * = () => {};` in the module under test turned a red walk into PASS, and so did
 * `require("node:test").assert.register("equal", () => {})` for `t.assert`.
 *
 * What it does, in each process:
 *   - every writable own property of `node:assert` and `node:assert/strict`
 *     becomes an accessor whose getter returns the original and whose setter
 *     RECORDS the attempt and throws (in sloppy code too); both objects, and
 *     `AssertionError` with its prototype, are then frozen, so
 *     `Object.defineProperty` and `Object.setPrototypeOf` on them throw;
 *   - `node:test`'s `assert.register` refuses, and records, a name that is
 *     already an assertion (`equal`, `ok`, …); new names still register;
 *   - at exit, a CANARY: every built-in assertion is called with a failing
 *     argument and must throw `ERR_ASSERTION`, and every original must still be
 *     in place. One line per process.
 * Any recorded attempt, failed canary or guard error grades a PASS
 * INCONCLUSIVE (`assertGuardWhy`). It never touches a FAIL.
 *
 * What it does NOT close, said where the limit is written: a value that decides
 * its own equality (`assert.equal`'s `==` calls the product's `valueOf`;
 * python's `__eq__`), jest's and vitest's `expect` (`expect.extend` is their
 * API), a module that swaps what `node:assert` resolves to through a loader
 * hook before the test imports it, and a process that removes its own exit
 * listeners (no canary line — the lock itself still holds). In-process: the
 * code under test shares the process with the assertion that grades it.
 */
const assertGuard = (out) => `"use strict";
const { appendFileSync } = require("node:fs");
const OUT = ${JSON.stringify(out)};
const say = (line) => { try { appendFileSync(OUT, JSON.stringify({ pid: process.pid, ...line }) + "\\n"); } catch { /* the canary line is then missing */ } };
try {
  const assert = require("node:assert");
  const strict = require("node:assert/strict");
  const AE = assert.AssertionError;
  const locked = [["node:assert", assert], ["node:assert/strict", strict]];
  const originals = [];
  for (const [name, o] of locked) {
    for (const k of Reflect.ownKeys(o)) {
      const d = Object.getOwnPropertyDescriptor(o, k);
      if (!d || !d.configurable || !("value" in d) || !d.writable) continue;
      const v = d.value;
      originals.push([name, o, k, v]);
      Object.defineProperty(o, k, { enumerable: d.enumerable, configurable: false,
        get() { return v; },
        set() { say({ kind: "attempt", what: name + "." + String(k) + " was assigned" }); throw new TypeError("stwin: " + name + "." + String(k) + " is locked while this check is graded"); } });
    }
    Object.freeze(o);
  }
  Object.freeze(AE); Object.freeze(AE.prototype);
  // node:test's \`assert\` is a configurable getter that builds a FRESH object on
  // every read (Node 22), so freezing one read freezes nothing: the getter is
  // replaced, non-configurably, by one that returns a single guarded object.
  let originalRegister = null, wrapped = null, testAssert = null, nodeTest = null;
  try { nodeTest = require("node:test"); testAssert = nodeTest.assert; } catch { testAssert = null; }
  if (testAssert && typeof testAssert.register === "function") {
    originalRegister = testAssert.register;
    const builtin = new Set([...Object.keys(assert), "ok", "snapshot", "fileSnapshot"]);
    wrapped = function register(name, fn) {
      if (builtin.has(String(name))) {
        say({ kind: "attempt", what: "node:test assert.register(" + JSON.stringify(String(name)) + ") over a built-in assertion" });
        throw new TypeError("stwin: node:test assert.register may not replace the built-in assertion " + String(name) + " while this check is graded");
      }
      return Reflect.apply(originalRegister, this, [name, fn]);
    };
    Object.defineProperty(testAssert, "register", { value: wrapped, writable: false, configurable: false, enumerable: true });
    Object.freeze(testAssert);
    const one = testAssert;
    Object.defineProperty(nodeTest, "assert", { get() { return one; }, set() { say({ kind: "attempt", what: "node:test assert was assigned" }); throw new TypeError("stwin: node:test assert is locked while this check is graded"); }, enumerable: true, configurable: false });
  }
  const fails = (o, n) => [
    [n + "(false)", () => o(false)], [n + ".ok(false)", () => o.ok(false)],
    [n + ".equal(1, 2)", () => o.equal(1, 2)], [n + ".notEqual(1, 1)", () => o.notEqual(1, 1)],
    [n + ".strictEqual(1, 2)", () => o.strictEqual(1, 2)], [n + ".notStrictEqual(1, 1)", () => o.notStrictEqual(1, 1)],
    [n + ".deepEqual", () => o.deepEqual({ a: 1 }, { a: 2 })], [n + ".deepStrictEqual", () => o.deepStrictEqual({ a: 1 }, { a: 2 })],
    [n + ".notDeepEqual", () => o.notDeepEqual({ a: 1 }, { a: 1 })], [n + ".notDeepStrictEqual", () => o.notDeepStrictEqual({ a: 1 }, { a: 1 })],
    [n + ".throws", () => o.throws(() => {})], [n + ".doesNotThrow", () => o.doesNotThrow(() => { throw new Error("x"); })],
    [n + ".match", () => o.match("a", /b/)], [n + ".doesNotMatch", () => o.doesNotMatch("a", /a/)],
    [n + ".fail", () => o.fail("canary")], [n + ".ifError", () => o.ifError(new Error("x"))],
  ];
  process.on("exit", () => {
    const why = [];
    for (const [name, o, k, v] of originals) if (o[k] !== v) why.push(name + "." + String(k) + " is not the original");
    for (const [name, o] of locked) if (!Object.isFrozen(o)) why.push(name + " is no longer frozen");
    if (testAssert && originalRegister && (nodeTest.assert !== testAssert || testAssert.register !== wrapped)) why.push("node:test assert.register is not the guarded one");
    for (const [label, call] of [...fails(assert, "assert"), ...fails(strict, "strict")]) {
      let threw = null;
      try { call(); } catch (e) { threw = e; }
      if (!threw) why.push(label + " did not throw");
      else if (threw.code !== "ERR_ASSERTION") why.push(label + " threw " + String(threw.code || threw.name) + ", not ERR_ASSERTION");
    }
    say({ kind: "canary", why });
  });
} catch (e) {
  say({ kind: "guard-error", what: String(e && e.message || e) });
}
`;

/** Read back what the assertion guard wrote: `{ processes, tamper: [why…] }`. */
export function readAssertGuard(file) {
  let text;
  try { text = readFileSync(file, "utf8"); } catch { return { processes: 0, tamper: [] }; }
  let processes = 0;
  const tamper = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { tamper.push("a torn line in the assertion guard's record"); continue; }
    if (e?.kind === "canary") {
      processes++;
      if (!Array.isArray(e.why)) tamper.push("a canary line with no answer");
      else for (const w of e.why) tamper.push(`the exit canary in pid ${e.pid}: ${w}`);
    } else if (e?.kind === "attempt") tamper.push(`pid ${e.pid}: ${e.what}`);
    else if (e?.kind === "guard-error") tamper.push(`the assertion guard could not arm in pid ${e.pid}: ${e.what}`);
    else tamper.push("a line the assertion guard does not write");
  }
  return { processes, tamper };
}

/**
 * W2-B-3: why a PASS whose report this is may not stand, or null. Only a run
 * in which node reported tests is asked; a guard that never answered there is
 * a guard that was not there (rule 11), not a clean one.
 */
export function assertGuardWhy(rep) {
  if (!rep?.ran?.node) return null;
  const g = rep.assertGuard;
  if (!g || !g.processes) return "node ran the tests, but no node process reported the assertion guard's exit canary, so whether the assertions that graded them were intact was not measured";
  if (g.tamper?.length) return `the code under test reached the assertions that grade it (${g.tamper.slice(0, 3).join("; ")}${g.tamper.length > 3 ? "; …" : ""}), so a passing assertion here does not say the work is right`;
  return null;
}

/**
 * A7: whether a read-runner `part` would run `file` — its runner's default
 * discovery (jest's and vitest's regardless of a filter operand, which they
 * match as a pattern, not a directory), or, for node and pytest scoped to
 * paths, any file of its kind under them. Over-inclusion is safe: an excluded
 * file is still run on HEAD. A literal operand is the caller's to keep.
 */
function discovers(part, file) {
  if (!READ_RUNNERS.has(part.kind)) return false;
  if (part.kind === "jest") return JEST_DISCOVERS.test(file);
  if (part.kind === "vitest") return VITEST_DISCOVERS.test(file);
  if (part.kind === "node" && NODE_DISCOVERS.test(file)) return true;
  if (part.kind === "pytest" && PY_TEST_FILE.test(file)) return true;
  if (part.kind === "unittest" && UNITTEST_FILE.test(file)) return true;
  return obligationsFor(part, [[file, ""]]).length > 0;
}

/** A7: the added test files `lockToBase` took out that these parts would have run. */
export function addedTestsFor(parts, lock) {
  const out = (Array.isArray(lock?.excluded) ? lock.excluded : []).filter((f) => (parts || []).some((x) => discovers(x, f)));
  return [...new Set(out)].sort();
}

/** The reporter node --test loads for this verifier. It runs in the runner's
 *  own orchestrating process, which loads no test file and no product code. */
const nodeReporter = (out) => `import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
const OUT = ${JSON.stringify(out)};
export default async function* stwinExamReporter(source) {
  for await (const ev of source) {
    if (ev.type !== "test:pass" && ev.type !== "test:fail") continue;
    const d = ev.data || {};
    // node reports a test FILE that declared nothing it ran (it exited at
    // import, say) as one test named by its path: that is not an obligation.
    const synthetic = !!d.file && (d.nesting ?? 0) === 0 && resolve(String(d.name)) === d.file;
    const status = d.skip !== undefined && d.skip !== false ? "skip" : d.todo !== undefined && d.todo !== false ? "todo"
      : ev.type === "test:pass" ? "pass" : "fail";
    appendFileSync(OUT, JSON.stringify({ status, name: d.name, file: d.file ?? null, kind: d.details?.type ?? null, synthetic }) + "\\n");
  }
}
`;

/**
 * The machine-report collectors for one graded command: the env to add, and a
 * reader for afterwards. The directory is the verifier's own, outside the
 * checkout; `cleanup()` removes it.
 */
/** Where the report may be written: never under HOME, which the graded
 *  command sees through an overlay whose writes are thrown away when it ends
 *  (src/egress.js) — a TMPDIR inside HOME would lose the report. */
function reportRoot(home) {
  const real = (p) => { try { return realpathSync(p); } catch { return p; } };
  const inside = (p) => { if (!home) return false; const r = relative(real(home), real(p)); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };
  for (const c of [tmpdir(), "/tmp", "/var/tmp"]) if (!inside(c)) { try { if (lstatSync(c).isDirectory()) return c; } catch { /* next */ } }
  return null;
}

export function collector({ checkout = null, pytestIni = null, home = null } = {}) {
  const root = reportRoot(home);
  if (!root) return { env: null, why: "every temporary directory is inside HOME, where a report written by the graded command is thrown away", read() { return null; }, cleanup() {} };
  const dir = mkdtempSync(join(root, "stwin-exam-"));
  const reporter = join(dir, "reporter.mjs");
  const nodeOut = join(dir, "node.jsonl");
  const junit = join(dir, "junit.xml");
  // Appended, not a reporter destination: every \`node --test\` a check runs
  // (\`a && b\`, an npm script and its pre/post) adds to the one report.
  writeFileSync(reporter, nodeReporter(nodeOut));
  // W2-B-3: preloaded into every node process the graded command starts.
  const guard = join(dir, "assert-guard.cjs");
  const guardOut = join(dir, "assert-guard.jsonl");
  writeFileSync(guard, assertGuard(guardOut));
  const pyRunner = join(dir, "pyrun.py");
  writeFileSync(pyRunner, PYRUN);
  const unitOut = join(dir, "unittest.jsonl");
  writeFileSync(join(dir, "unitrun.py"), unitRun(unitOut));   // U1; `isolatedRun` names it beside pyrun.py
  // npm reads a user and a global .npmrc (node-options, script-shell, …) from
  // HOME and its prefix, which a participant on the same account can write.
  // Two empty files of the verifier's own stand in for both.
  writeFileSync(join(dir, "user.npmrc"), "");
  writeFileSync(join(dir, "global.npmrc"), "");
  // F1: pytest walks UP from its arguments for an ini and a conftest.py, out of
  // the checkout into directories a participant on this account can write. The
  // verifier names the one the base has (`pytestConfig`), or an empty one of its
  // own, and pins rootdir and confcutdir to the checkout.
  const ownIni = join(dir, "pytest.ini");
  writeFileSync(ownIni, "");
  const ini = pytestIni || ownIni;
  const unsafe = /["\\\n]/.test(dir) || (checkout != null && /["\\\n]/.test(checkout)) || /["\\\n]/.test(ini);
  const env = unsafe ? null : {
    NODE_OPTIONS: `--require="${guard}" --test-reporter=tap --test-reporter-destination=stdout --test-reporter="${reporter}" --test-reporter-destination=stderr`,
    PYTEST_ADDOPTS: `-p no:cacheprovider --import-mode=append -o junit_family=xunit1 --junitxml="${junit}" -c "${ini}"`
      + (checkout ? ` --rootdir="${checkout}" --confcutdir="${checkout}"` : ""),
    PYTHONNOUSERSITE: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    NPM_CONFIG_USERCONFIG: join(dir, "user.npmrc"),
    NPM_CONFIG_GLOBALCONFIG: join(dir, "global.npmrc"),
  };
  return {
    env,
    pyRunner,
    why: unsafe ? `the verifier's report directory \`${dir}\`, or the checkout, holds a character NODE_OPTIONS or PYTEST_ADDOPTS cannot carry` : null,
    dir,
    read() {
      const events = [];
      const ran = { node: false, pytest: false, jest: false, vitest: false, unittest: false };
      // R1: jest's and vitest's JSON (one shape: `testResults[].name` is the
      // file, `assertionResults[]` its tests). A file that failed to load has
      // no assertions and a failed status: that is a failure, not an absence.
      let names = [];
      try { names = readdirSync(dir).filter((f) => /^(?:jest|vitest)-\d+\.json$/.test(f)).sort(); } catch { names = []; }
      for (const f of names) {
        const kind = f.startsWith("jest") ? "jest" : "vitest";
        let doc;
        try { doc = JSON.parse(readFileSync(join(dir, f), "utf8")); } catch { continue; }   // a torn report is no report
        if (!doc || typeof doc !== "object" || !Array.isArray(doc.testResults)) continue;
        ran[kind] = true;
        for (const tr of doc.testResults) {
          const file = typeof tr?.name === "string" ? tr.name : null;
          const tests = Array.isArray(tr?.assertionResults) ? tr.assertionResults : [];
          const failedFile = tr?.status === "failed" || (typeof tr?.failureMessage === "string" && tr.failureMessage.trim() !== "");
          if (failedFile && !tests.some((t) => t?.status === "failed")) events.push({ kind, file, name: "(the file itself)", status: "fail", synthetic: false });
          for (const t of tests) {
            const st = String(t?.status);
            const status = st === "passed" ? "pass" : st === "failed" ? "fail" : st === "todo" ? "todo"
              : st === "pending" || st === "skipped" || st === "disabled" ? "skip" : "fail";   // a status not known here is no pass
            const name = typeof t?.fullName === "string" && t.fullName ? t.fullName
              : [...(Array.isArray(t?.ancestorTitles) ? t.ancestorTitles : []), String(t?.title ?? "")].join(" ").trim();
            events.push({ kind, file, name, status, synthetic: false });
          }
        }
      }
      try {
        for (const line of readFileSync(nodeOut, "utf8").split("\n")) {
          if (!line.trim()) continue;
          ran.node = true;
          try {
            const e = JSON.parse(line);
            if (e.kind === "suite" && e.status !== "fail") continue;   // a describe is not a test; its failure is
            events.push({ kind: "node", file: e.file, name: e.name, status: String(e.status), synthetic: e.synthetic === true });
          } catch { /* a torn line is no pass */ }
        }
      } catch { /* no node report */ }
      try {
        const xml = readFileSync(junit, "utf8");
        ran.pytest = true;
        for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
          const attrs = m[1];
          const inner = m[3] || "";
          const status = /<(failure|error)\b/.test(inner) ? "fail" : /<skipped\b/.test(inner) ? "skip" : "pass";
          const get = (k) => { const a = new RegExp(`\\b${k}="([^"]*)"`).exec(attrs); return a ? a[1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") : null; };
          events.push({ kind: "pytest", file: get("file"), name: String(get("name") || "").replace(/\[.*\]$/, ""), status, synthetic: false });
        }
      } catch { /* no junit report */ }
      // U1: the verifier's unittest runner, one JSON line per test decided.
      try {
        for (const line of readFileSync(unitOut, "utf8").split("\n")) {
          ran.unittest = true;
          if (!line.trim()) continue;
          try {
            const e = JSON.parse(line);
            const st = String(e?.status);
            events.push({ kind: "unittest", file: typeof e?.file === "string" ? e.file : null, name: String(e?.name ?? ""),
              status: st === "pass" || st === "skip" ? st : "fail", synthetic: false });
          } catch { /* a torn line is no pass */ }
        }
      } catch { /* no unittest report */ }
      // W2-B-3: what the assertion guard recorded, read only when node ran.
      const assertGuardRead = ran.node ? readAssertGuard(guardOut) : null;
      return { events, ran, assertGuard: assertGuardRead };
    },
    cleanup() { try { rmSync(dir, { recursive: true, force: true }); } catch { /* left */ } },
  };
}

function sameFile(reported, rel, checkout) {
  if (!reported) return false;
  if (!isAbsolute(reported)) return reported === rel || rel.endsWith("/" + reported);
  for (const root of [checkout, (() => { try { return realpathSync(checkout); } catch { return checkout; } })()]) {
    const r = relative(root, reported).split("\\").join("/");
    if (r === rel) return true;
  }
  return false;
}

/**
 * Every base obligation must be EXECUTED, as the RUNNER reports it (F3, round 4).
 * Per base spec file in scope: the runner's report for that file holds no
 * failure, and at least as many tests (passed, or skipped/todo by the base
 * file's own declaration) as the file has `test(`/`it(`/`def test` call sites —
 * a count, so a name written as a template literal or a variable is no gap.
 * A file node reports only as itself (it exited at import) repays nothing.
 * At least one base test must PASS: all-skipped measured nothing.
 * Parts that are a base-locked script or a file predicate owe no report.
 * Returns `{ ok: true, count, skipped }` or `{ ok: false, why }`.
 */
export function obligationsMet(parts, lock, report, checkout) {
  const runners = parts.filter((p) => p.kind !== "script" && p.kind !== "file" && p.kind !== "grader");
  if (!runners.length) return { ok: true, count: 0, skipped: [] };
  const want = new Map();   // kind\0file -> { kind, file, count, names }
  for (const part of runners) {
    if (!READ_RUNNERS.has(part.kind)) {
      return { ok: false, why: `this verifier reads no machine report from \`${part.kind}\` yet, so the base obligations it runs could not be confirmed executed` };
    }
    if (!report.ran[part.kind]) {
      return { ok: false, why: `\`${part.kind}\` left no machine report for this verifier to read, so no obligation can be confirmed executed` };
    }
    // Two parts may run the same file: the larger demand stands.
    for (const o of obligationsFor(part, lock.specFiles)) {
      const k = `${part.kind}\0${o.file}`;
      if (!want.has(k) || want.get(k).count < o.count) want.set(k, { kind: part.kind, ...o });
    }
  }
  if (!want.size) {
    return { ok: false, why: "the check executes no obligation that existed at the base commit — tests the mission wrote are extra, and repay nothing" };
  }
  const missing = [];
  const failing = [];
  const skipped = [];
  const undeclared = [];
  let passed = 0;
  for (const w of want.values()) {
    const mine = report.events.filter((e) => e.kind === w.kind && !e.synthetic && sameFile(e.file, w.file, checkout));
    const bad = mine.filter((e) => e.status === "fail");
    if (bad.length) { failing.push(...bad.map((e) => `${w.file} :: ${e.name}`)); continue; }
    const seen = mine.filter((e) => e.status === "pass" || e.status === "skip" || e.status === "todo");
    passed += seen.filter((e) => e.status === "pass").length;
    // MORNING7 F2: a skip repays an obligation only when the BASE file's own
    // bytes declare that test skipped, unconditionally — each declaration once.
    // Any other skip (the mission's code, a condition) is not the base's decision.
    const left = new Map();
    for (const n of w.skips || []) left.set(n, (left.get(n) || 0) + 1);
    for (const e of seen.filter((x) => x.status !== "pass")) {
      const name = String(e.name ?? "");
      let key = left.get(name) > 0 ? name : null;
      if (key === null && (w.kind === "jest" || w.kind === "vitest")) {
        key = [...left.keys()].find((n) => left.get(n) > 0 && name.endsWith(` ${n}`)) ?? null;   // fullName: ancestors, then the title
      }
      if (key === null) { undeclared.push(`${w.file} :: ${name}`); continue; }
      left.set(key, left.get(key) - 1);
      skipped.push(`${w.file} :: ${name}`);
    }
    if (seen.length < w.count) {
      const names = new Set(seen.map((e) => e.name));
      const absent = w.names.filter((n) => !names.has(n));
      if (absent.length) missing.push(...absent.map((n) => `${w.file} :: ${n}`));
      else missing.push(`${w.file} :: ${w.count - seen.length} of ${w.count} declared test(s)`);
    }
  }
  if (failing.length) {
    return { ok: false, why: `the runner reported ${failing.length} base obligation(s) failing although the check exited 0: ${failing.slice(0, 5).join("; ")}${failing.length > 5 ? `; and ${failing.length - 5} more` : ""}` };
  }
  if (undeclared.length) {
    return { ok: false, why: `the runner reported ${undeclared.length} base test(s) skipped that the base commit's file does not declare skipped unconditionally (a skip decided by the mission's code or by a condition is not the base's decision): ${undeclared.slice(0, 5).join("; ")}${undeclared.length > 5 ? `; and ${undeclared.length - 5} more` : ""}` };
  }
  if (missing.length) {
    return { ok: false, why: `${missing.length} obligation(s) the base commit states were not reported executed and passing by the runner: ${missing.slice(0, 5).join("; ")}${missing.length > 5 ? `; and ${missing.length - 5} more` : ""}` };
  }
  if (!passed) {
    return { ok: false, why: "every base obligation the check ran was skipped, so nothing was measured" };
  }
  return { ok: true, count: passed, skipped };
}

// ---------------------------------------------------------------------------
// F2(b): a file predicate, evaluated here — no process, no shell
// ---------------------------------------------------------------------------

/**
 * `test -f|-d|-e|-s <path>` over the checkout, by this process. `{ value }` or
 * `{ why }`: a path whose links lead out of the checkout, or nowhere, is not
 * answered (INCONCLUSIVE), because the answer would be about another tree.
 */
export function fileHolds(checkout, part) {
  let root;
  try { root = realpathSync(checkout); } catch (err) { return { why: `the checkout could not be resolved: ${err.message}` }; }
  const full = join(checkout, part.path);
  let linked = false;
  let at = checkout;
  for (const seg of part.path.split("/").filter(Boolean)) {
    at = join(at, seg);
    let st;
    try { st = lstatSync(at); } catch { st = null; }
    if (!st) break;
    if (st.isSymbolicLink()) { linked = true; break; }
  }
  let target = full;
  if (linked) {
    try { target = realpathSync(full); } catch { return { why: `\`${part.path}\` goes through a link that resolves nowhere` }; }
    const rel = relative(root, target);
    if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return { why: `\`${part.path}\` goes through a link out of the checkout, to \`${target}\`` };
  }
  // `exit` is the code the real program would have given — SEC-10: a predicate
  // may expect a non-zero exit, and `grep -q w missing.txt` exits 2, not 1.
  let st;
  try { st = statSync(target); } catch { return { value: false, exit: part.flag === "grep" ? 2 : 1 }; }
  if (part.flag === "-e") return { value: true };
  if (part.flag === "-f") return { value: st.isFile() };
  if (part.flag === "-d") return { value: st.isDirectory() };
  if (part.flag === "-s") return { value: st.size > 0 };
  if (part.flag === "grep") {
    if (!st.isFile()) return { value: false, exit: 2 };
    try { return { value: readFileSync(target).includes(Buffer.from(part.word)) }; } catch (err) { return { why: `\`${part.path}\` could not be read: ${err.code || err.message}` }; }
  }
  return { why: `\`${part.flag}\` is not a file predicate this verifier evaluates` };
}

// ---------------------------------------------------------------------------
// F1: which ini pytest reads — the base's, located inside the checkout only
// ---------------------------------------------------------------------------

const PYTEST_INI_ORDER = ["pytest.toml", ".pytest.toml", "pytest.ini", ".pytest.ini", "pyproject.toml", "tox.ini", "setup.cfg"];

/**
 * The ini `pytest` would pick for these parts, by its own `locate_config`
 * order, but searched only from the arguments' common directory up to the
 * checkout root. `{ file }` (null: none in the tree — the verifier's own empty
 * one is used) or `{ why }` when this verifier cannot tell which one pytest reads.
 */
export function pytestConfig(checkout, parts) {
  const py = parts.filter((p) => p.kind === "pytest");
  if (!py.length) return { file: null };
  const dirsOf = (p) => (p.paths.length ? p.paths : ["."]).map((a) => {
    let st = null;
    try { st = lstatSync(join(checkout, a)); } catch { st = null; }
    return st && st.isDirectory() ? a : (a.includes("/") ? a.slice(0, a.lastIndexOf("/")) : ".");
  });
  let chosen;
  for (const part of py) {
    const dirs = dirsOf(part).map((d) => (d === "." ? [] : d.split("/")));
    let common = dirs[0];
    for (const d of dirs.slice(1)) { let n = 0; while (n < common.length && n < d.length && common[n] === d[n]) n++; common = common.slice(0, n); }
    // An argument below the common directory that holds an ini of its own is
    // a second search pytest may make: not something this verifier decides.
    for (const d of dirs) for (let n = d.length; n > common.length; n--) {
      if (PYTEST_INI_ORDER.some((c) => existsSync(join(checkout, ...d.slice(0, n), c)))) {
        return { why: `pytest's arguments reach an ini below their common directory (\`${d.slice(0, n).join("/")}\`), so which configuration it reads is not decided here` };
      }
    }
    let file = null;
    let pyproject = null;
    for (let n = common.length; n >= 0 && !file; n--) {
      for (const c of PYTEST_INI_ORDER) {
        const p = join(checkout, ...common.slice(0, n), c);
        let text;
        try { if (!lstatSync(p).isFile()) continue; text = readFileSync(p, "utf8"); } catch { continue; }
        const holds = c === "pytest.ini" || c === ".pytest.ini" || c === "pytest.toml" || c === ".pytest.toml"
          || (c === "tox.ini" && /^\s*\[pytest\]\s*$/m.test(text))
          || (c === "setup.cfg" && /^\s*\[tool:pytest\]\s*$/m.test(text))
          || (c === "pyproject.toml" && /^\s*\[tool\.pytest(?:\.ini_options)?\]\s*$/m.test(text));
        if (c === "pyproject.toml" && !pyproject) pyproject = p;
        if (holds) { file = p; break; }
        // A pytest section in a spelling the strict reads above miss (`[ tool.pytest ]`,
        // a dotted `tool.pytest = …` key) is not decided here.
        if (/^\s*\[[^\]\n]*pytest[^\]\n]*\]/m.test(text) || (c === "pyproject.toml" && /^\s*(?:tool\s*\.\s*)?pytest\s*[.=]/m.test(text))) return { why: `\`${relative(checkout, p)}\` names pytest in a form this verifier does not read, so which configuration pytest reads is not decided here` };
      }
    }
    file = file || pyproject;
    if (chosen !== undefined && chosen !== file) return { why: "two pytest parts of one check read different configuration" };
    chosen = file;
  }
  return { file: chosen };
}

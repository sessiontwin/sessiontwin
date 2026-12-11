// The public README (the repository's README.md since W2.3) and the launch
// copy (still drafts) make promises to a stranger: paste this and it works. So every shell
// block runs here, in a scratch HOME with no git identity of its own and no
// STWIN_* variables, against the package as `npm pack` builds it, and must exit
// 0. Two markers, each on the line just before a block's fence, are the only
// ways out:
//
//   <!-- does-not-run: <reason> -->   not run; the reason is printed
//   <!-- expect-exit: <N> -->         run; must exit exactly N (N > 0). For a
//                                     block that shows a refusal, so the
//                                     refusal is checked, not just printed
//
// The launch drafts still say `{{NAME}}`; README.md says the package's own
// name (`stwin` until D2 decides otherwise; the founder may rename it). Either
// way, `npx <name>` runs as `npx --package=<the packed tgz> stwin`, and
// `npm install -g <name>` installs the packed tgz into a scratch prefix whose
// bin/ is first on PATH. Any other `{{NAME}}` becomes `stwin`.
//
// The run prints how many blocks ran (exit 0), ran expecting a refusal, and
// did not run. A block in a fence with no language, or a language this test
// does not know, fails: an unlabelled block would otherwise be a command
// nobody runs.
//
// While package.json is "private": true (stwin is not on npm; `npm view
// stwin` was E404 on 2026-10-29), the README's blocks start in a clone of this
// repository, its first instruction, and none of them may reach the registry:
// the tgz substitution above would hide a command a stranger cannot run.
//
// Before the portable demo (W1.3) is in this tree, `npx {{NAME}} demo` cannot
// run, so the run test is skipped and says NOT_MEASURED. The skip is narrow:
// it applies only while the python fixture is still here. Once the fixture is
// JavaScript, a missing src/demo.js, or a tarball that does not carry the demo,
// fails the test instead.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, cpSync, rmSync, readdirSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { loadManifest } from "../tools/release/leak-scan.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LAUNCH = join(ROOT, "docs", "launch");
// W2.3: the README left docs/launch/README.public.md for the repository root.
const README = "README.md";
// The launch drafts (SHOW-HN.md, POST.md, DEMO-SCRIPT.md) were internal and
// are not part of this repository; only the README is checked here.
const DRAFTS = [];
const DOCS = [README, ...DRAFTS];
const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

const RUN_LANGS = new Set(["bash", "sh", "shell"]);
const SHOWN_LANGS = new Set(["text", "json"]);
const DNR = /^<!--\s*does-not-run:\s*(.*?)\s*-->$/;
const EXPECT = /^<!--\s*expect-exit:\s*(\d+)\s*-->$/;

/** Every fenced block in a markdown file, with the marker on the line above it. */
export function parseBlocks(md, file = "<md>") {
  const lines = md.split("\n");
  const blocks = [];
  const problems = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^```(.*)$/.exec(lines[i]);
    if (!open) {
      if (DNR.test(lines[i].trim()) || EXPECT.test(lines[i].trim())) {
        let j = i + 1;
        while (j < lines.length && lines[j].trim() === "") j++;
        if (j >= lines.length || !/^```(bash|sh|shell)\s*$/.test(lines[j])) {
          problems.push(`${file}:${i + 1}: a run marker that is not followed by a shell block`);
        }
      }
      continue;
    }
    const lang = open[1].trim();
    let k = i + 1;
    while (k < lines.length && !/^```\s*$/.test(lines[k])) k++;
    if (k >= lines.length) { problems.push(`${file}:${i + 1}: a fence that never closes`); break; }
    let p = i - 1;
    while (p >= 0 && lines[p].trim() === "") p--;
    const above = p >= 0 ? lines[p].trim() : "";
    const dnr = DNR.exec(above);
    const exp = EXPECT.exec(above);
    blocks.push({
      file, line: i + 1, lang, body: lines.slice(i + 1, k).join("\n"),
      doesNotRun: dnr ? dnr[1] : null,
      expectExit: exp ? Number(exp[1]) : 0,
    });
    if (!RUN_LANGS.has(lang) && !SHOWN_LANGS.has(lang)) {
      problems.push(`${file}:${i + 1}: fence language "${lang}" — use bash/sh/shell (run) or text/json (shown)`);
    }
    if (dnr && dnr[1].length < 3) problems.push(`${file}:${i + 1}: does-not-run with no reason`);
    if (exp && Number(exp[1]) === 0) problems.push(`${file}:${i + 1}: expect-exit 0 is the default; drop the marker`);
    i = k;
  }
  return { blocks, problems };
}

const pathOf = (f) => (f === README ? join(ROOT, README) : join(LAUNCH, f));
const read = (f) => readFileSync(pathOf(f), "utf8");
const shellBlocks = (f) => parseBlocks(read(f), f).blocks.filter((b) => RUN_LANGS.has(b.lang));

test("the launch copy exists, every fence is labelled, and every marker sits on a shell block", () => {
  for (const f of DOCS) {
    assert.ok(existsSync(pathOf(f)), `${f === README ? "" : "docs/launch/"}${f} is missing`);
    const { problems } = parseBlocks(read(f), f);
    assert.deepEqual(problems, [], problems.join("\n"));
  }
});

test("the copy says {{NAME}}, not stwin, wherever a reader types the product's name", () => {
  for (const f of DRAFTS) {
    const md = read(f);
    assert.match(md, /\{\{NAME\}\}/, `${f} never uses {{NAME}}`);
    for (const b of shellBlocks(f)) {
      // STWIN_* variables and the .stwin/ directory keep their names; the command does not.
      const bare = /(^|[\s;&|(`])stwin(?=\s|$)/m.exec(b.body);
      assert.equal(bare, null, `${f}:${b.line}: the command is spelled "stwin" — write {{NAME}}`);
    }
  }
});

// W2.3: the README ships, so it says the name, never the placeholder. Both
// directions: no `{{` survives anywhere in it, and its shell blocks run the
// command package.json installs.
test("the README says the package's own name, and no placeholder survives in it", () => {
  const md = read(README);
  const left = /\{\{[^}]*\}\}/.exec(md);
  assert.equal(left, null, `README.md still carries the placeholder "${left && left[0]}"`);
  assert.ok(Object.keys(PKG.bin || {}).includes(PKG.name),
    `package.json installs no bin named ${PKG.name}, so the README's command would not exist`);
  const name = new RegExp(`(^|[\\s;&|(\`])${PKG.name}(?=\\s|$)`, "m");
  const named = shellBlocks(README).filter((b) => name.test(b.body));
  assert.ok(named.length >= 3, `only ${named.length} README shell blocks run \`${PKG.name}\``);
});

test("every relative link in the README resolves inside this repository", () => {
  // No link up and out of the repository (into the private workspace), and no
  // link a public clone cannot follow.
  const md = read(README);
  const links = [...md.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1])
    .filter((l) => !/^(?:[a-z]+:|#)/i.test(l));
  assert.ok(links.length >= 3, `HARNESS: found only ${links.length} relative links in README.md`);
  const bad = links.filter((l) => l.startsWith("../") || l.startsWith("/") || !existsSync(join(ROOT, l.split("#")[0])));
  assert.deepEqual(bad, [], `README.md links that a clone of this repository cannot follow: ${bad.join(", ")}`);
});

test("no private clone URL, and nothing the leak scan forbids, appears in the launch copy", (t) => {
  // The leak scan's own patterns (W1.8), so there is one list and not two. Its
  // allowlist and its per-path scoping are not applied: nothing in the launch
  // copy may need either.
  //
  // The private patterns' values never ship (tools/release/private-patterns.json
  // is on the drop list), so in the public tree they are not loaded. Each one
  // is then named NOT_MEASURED here, and the public patterns still run.
  const { patterns, notMeasured } = loadManifest();
  for (const p of notMeasured) {
    t.diagnostic(`NOT_MEASURED: leak pattern ${p.id} is private and its value is not in this tree, so the launch copy was not checked against it`);
  }
  const forbidden = [
    ...patterns.map((p) => [p.id, p.re]),
    ["ssh clone URL", /git@github\.com:/i],
    ["a clone URL naming this repository", /github\.com\/[^\s)<>]*\/stwin\b/i],
    ["a workspace path", /\/home\/user\b/],
  ];
  assert.ok(forbidden.length > 3, "the leak scan's manifest gave no patterns");
  for (const f of DOCS) {
    const md = read(f);
    for (const [id, re] of forbidden) {
      const m = new RegExp(re.source, re.flags.replace("g", "")).exec(md);
      assert.equal(m, null, `${f}: ${id} matched "${m && m[0]}"`);
    }
  }
});

test("the README's limits section names every limit the launch must disclose", () => {
  const md = read(README);
  const start = md.indexOf("\n## Limits\n");
  assert.ok(start >= 0, "README.md has no '## Limits' section");
  const rest = md.slice(start + 1);
  const next = rest.indexOf("\n## ", 3);
  const section = next < 0 ? rest : rest.slice(0, next);
  const required = [
    ["the same-uid default", /same-uid default/i],
    ["no sandbox", /\bno sandbox\b/i],
    ["plugin hooks run unsandboxed", /plugin hooks run unsandboxed/i],
    ["the open verifier finding", /docs\/FINDING-2026-08-25-verifier-executes-participant-code\.md/],
    ["tamper-evident, not tamper-proof", /tamper-evident, not tamper-proof/i],
    ["crash recovery unverified for live agents", /crash recovery is UNVERIFIED for live agents/i],
    ["only Node 22 measured", /only Node 22 measured/i],
    ["Windows NOT_MEASURED", /Windows is `?NOT_MEASURED`?/],
    ["the default policy allows vcs.push", /`vcs\.push`/],
    ["the default policy allows pkg.install", /`pkg\.install`/],
    // W2.3: the open hook-layer issues (W2.1, W2.12), measured on this tree.
    ["the hook fail-open inventory", /Hook fail-open inventory/],
    ["the hook passes non-JSON input through with exit 0", /not JSON[^]*?exits 0/],
    ["a hook that cannot load exits 1, which does not block", /exits 1[^]*?only on exit 2/],
    ["the plugin bundles no hooks yet", /plugin's hooks are not bundled yet/i],
    ["a plugin's cached hook copy is not protected", /cached outside the repository/i],
    ["a plugin hook plus hooks install proposes twice", /propose every effect twice/i],
  ];
  // Prose wraps (CLAUDE.md rule 9): match the meaning, not where the line broke.
  const flat = section.replace(/\s+/g, " ");
  const missing = required.filter(([, re]) => !re.test(flat)).map(([name]) => name);
  assert.deepEqual(missing, [], `the limits section does not name: ${missing.join(", ")}`);
});

test("the commands a reader must be able to run are never excused from running", () => {
  // W2.3: name-agnostic, so the README's `stwin` and the drafts' `{{NAME}}`
  // are both held to it.
  const NAME = `(?:\\{\\{NAME\\}\\}|${PKG.name})`;
  const mustRun = [new RegExp(`npx ${NAME} demo\\b`), new RegExp(`node bin/${PKG.name}\\.js demo\\b`),
    new RegExp(`${NAME} init\\b`), new RegExp(`${NAME} verify\\b`)];
  for (const f of DOCS) {
    for (const b of shellBlocks(f)) {
      if (b.doesNotRun === null) continue;
      for (const re of mustRun) {
        assert.ok(!re.test(b.body), `${f}:${b.line}: "${re.source}" is marked does-not-run`);
      }
    }
  }
  const runnable = shellBlocks(README).filter((b) => b.doesNotRun === null);
  if (PKG.private === true) {
    // 2026-10-29: `npm view stwin` is E404. The run below substitutes the
    // packed tgz for the registry, so a README block that reaches the registry
    // would pass here and fail for every stranger. While the package is not
    // published, no runnable README block may reach it, and the demo must run
    // from a clone (the README's first instruction; the run starts there).
    const registry = new RegExp(`npx ${PKG.name}(?=\\s|$)|npm (?:install|i) -g ${PKG.name}(?=\\s|$)`, "m");
    const reach = runnable.filter((b) => registry.test(b.body)).map((b) => `README.md:${b.line}`);
    assert.deepEqual(reach, [], `package.json is private (not on npm), and these README blocks reach the registry: ${reach.join(", ")}`);
    assert.ok(runnable.some((b) => new RegExp(`^node bin/${PKG.name}\\.js demo\\b`, "m").test(b.body)),
      `the README has no runnable \`node bin/${PKG.name}.js demo\` block for a clone`);
  } else {
    assert.ok(runnable.some((b) => new RegExp(`npx ${PKG.name} demo\\b`).test(b.body)),
      `the README has no runnable \`npx ${PKG.name} demo\` block`);
  }
});

// ---------------------------------------------------------------------------

function demoState() {
  const driver = existsSync(join(ROOT, "src", "demo.js"));
  const fixture = join(ROOT, "demo", "fixture");
  const walk = (d) => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]) : []);
  const pythonFixture = walk(fixture).some((p) => p.endsWith(".py"));
  return { driver, pythonFixture };
}

function readerEnv(scratch, prefix, cache) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^STWIN_/.test(k) || /^npm_/i.test(k) || /^GIT_/.test(k) || /^NODE_TEST/.test(k)) continue;
    env[k] = v;
  }
  const home = join(scratch, "home");
  return Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    PATH: `${join(prefix, "bin")}:${process.env.PATH}`,
    npm_config_cache: cache,
    npm_config_prefix: prefix,
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
    // A reader's own git identity, which the README's one `git commit` needs.
    GIT_AUTHOR_NAME: "A Reader", GIT_AUTHOR_EMAIL: "reader@example.invalid",
    GIT_COMMITTER_NAME: "A Reader", GIT_COMMITTER_EMAIL: "reader@example.invalid",
  });
}

/** What a reader brings: a git repository with one-command tests, and (for audit) Claude Code transcripts. */
function scaffold(home) {
  mkdirSync(home, { recursive: true });
  const proj = join(home, "your-project");
  mkdirSync(join(proj, "src"), { recursive: true });
  mkdirSync(join(proj, "test"), { recursive: true });
  writeFileSync(join(proj, "package.json"), JSON.stringify({
    name: "your-project", version: "1.0.0", type: "module", scripts: { test: "node --test" },
  }, null, 2) + "\n");
  writeFileSync(join(proj, "src", "calc.js"), "export const add = (a, b) => a + b;\n");
  writeFileSync(join(proj, "test", "add.test.js"),
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\n'
    + 'import { add } from "../src/calc.js";\ntest("adds", () => assert.equal(add(1, 2), 3));\n');
  const git = (...a) => spawnSync("git", a, { cwd: proj, encoding: "utf8", env: {
    ...process.env, HOME: home, GIT_AUTHOR_NAME: "A Reader", GIT_AUTHOR_EMAIL: "reader@example.invalid",
    GIT_COMMITTER_NAME: "A Reader", GIT_COMMITTER_EMAIL: "reader@example.invalid" } });
  assert.equal(git("init", "-q").status, 0);
  assert.equal(git("add", "-A").status, 0);
  assert.equal(git("commit", "-qm", "a project with tests").status, 0);
  cpSync(join(ROOT, "test", "fixtures", "audit", "projects"), join(home, ".claude", "projects"), { recursive: true });
}

/** What a clone of this repository holds: every tracked file, as it is on disk. */
function cloneInto(dest) {
  const ls = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(ls.status, 0, `HARNESS: git ls-files failed, so there is no clone to start the README in:\n${ls.stderr}`);
  const files = ls.stdout.split("\0").filter((p) => p && existsSync(join(ROOT, p)));
  assert.ok(files.includes("bin/stwin.js") && files.includes("package.json"),
    `HARNESS: the clone would not carry bin/stwin.js and package.json (${files.length} tracked files)`);
  for (const p of files) {
    mkdirSync(dirname(join(dest, p)), { recursive: true });
    cpSync(join(ROOT, p), join(dest, p));
  }
  return dest;
}

function substitute(body, tgz) {
  const name = PKG.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const out = body
    .replace(/\{\{NAME\}\}/g, PKG.name)
    .replace(new RegExp(`npx ${name}(?=\\s|$)`, "gm"), `npx --yes --package=${tgz} ${PKG.name}`)
    .replace(new RegExp(`npm install -g ${name}(?=\\s|$)`, "gm"), `npm install -g ${tgz}`);
  assert.ok(!out.includes("{{"), `a placeholder survived substitution:\n${out}`);
  return out;
}

test("every shell block in the launch copy runs, or says why it does not", { timeout: 600_000 }, (t) => {
  const { driver, pythonFixture } = demoState();
  if (!driver && pythonFixture) {
    t.diagnostic("NOT_MEASURED: src/demo.js is not in this tree and demo/fixture is still python "
      + "(W1.3 unmerged), so `npx {{NAME}} demo` cannot run here. No block was run.");
    t.skip("NOT_MEASURED until the portable demo (W1.3) is in this tree");
    return;
  }
  assert.ok(driver, "demo/fixture is no longer python but src/demo.js is missing: `npx {{NAME}} demo` cannot run");
  const npm = spawnSync("npm", ["--version"], { encoding: "utf8" });
  if (npm.status !== 0) {
    t.diagnostic("NOT_MEASURED: npm is not on PATH, so the package cannot be packed");
    t.skip("NOT_MEASURED: no npm");
    return;
  }

  const scratch = mkdtempSync(join(tmpdir(), "public-readme-"));
  try {
    const cache = join(scratch, "npm-cache");
    const packEnv = { ...process.env, npm_config_cache: cache, npm_config_update_notifier: "false" };
    const pack = spawnSync("npm", ["pack", "--json", "--pack-destination", scratch],
      { cwd: ROOT, encoding: "utf8", env: packEnv });
    assert.equal(pack.status, 0, `npm pack failed:\n${pack.stderr}`);
    const [packed] = JSON.parse(pack.stdout);
    const files = new Set(packed.files.map((f) => f.path));
    assert.ok(files.has("src/demo.js"), "the tarball does not carry src/demo.js: `npx {{NAME}} demo` would fail");
    assert.ok([...files].some((p) => p.startsWith("demo/fixture/")),
      "the tarball does not carry demo/fixture/ (package.json `files`, W1.6): the demo has nothing to copy");
    const tgz = join(scratch, packed.filename);

    const counts = { ran: 0, refused: 0, doesNotRun: 0 };
    const failures = [];
    for (const f of DOCS) {
      const docDir = join(scratch, f.replace(/\W+/g, "-"));
      const prefix = join(docDir, "prefix");
      mkdirSync(join(prefix, "bin"), { recursive: true });
      scaffold(join(docDir, "home"));
      const env = readerEnv(docDir, prefix, cache);
      const cwdFile = join(docDir, ".cwd");
      let cwd = env.HOME;
      if (f === README && PKG.private === true) {
        // "Clone this repository, and in your clone run:" is the README's first
        // instruction while the package is not on npm, so its blocks start in a
        // clone: the files `git ls-files` names, as they are on disk here.
        cwd = cloneInto(join(env.HOME, PKG.name));
      }
      for (const b of shellBlocks(f)) {
        if (b.doesNotRun !== null) {
          counts.doesNotRun++;
          t.diagnostic(`${f}:${b.line}  does-not-run: ${b.doesNotRun}`);
          continue;
        }
        const script = `trap 'pwd > "${cwdFile}"' EXIT\n${substitute(b.body, tgz)}\n`;
        const r = spawnSync("bash", ["-e", "-o", "pipefail", "-c", script],
          { cwd, env, encoding: "utf8", timeout: 240_000 });
        if (existsSync(cwdFile)) cwd = readFileSync(cwdFile, "utf8").trim();
        const status = r.status ?? `signal ${r.signal}`;
        if (status === b.expectExit) {
          if (b.expectExit === 0) counts.ran++; else counts.refused++;
          t.diagnostic(`${f}:${b.line}  exit ${status}${b.expectExit ? " (expected)" : ""}`);
        } else {
          const tail = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "").split("\n").slice(-15).join("\n");
          failures.push(`${f}:${b.line}: exit ${status}, expected ${b.expectExit}\n--- block\n${b.body}\n`
            + `--- stdout (tail)\n${tail(r.stdout)}\n--- stderr (tail)\n${tail(r.stderr)}`);
        }
      }
    }
    const summary = `shell blocks: ${counts.ran} ran with exit 0, ${counts.refused} ran and were refused `
      + `with the exit their marker names, ${counts.doesNotRun} marked does-not-run, ${failures.length} failed`;
    t.diagnostic(summary);
    console.log(summary);
    assert.deepEqual(failures, [], failures.join("\n\n"));
    assert.ok(counts.ran > 0, "no shell block ran: a check that ran nothing proved nothing");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

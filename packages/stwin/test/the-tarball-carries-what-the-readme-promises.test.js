// The README's first instruction is `npm run demo`. A stranger who installs
// this package gets the tarball, not the clone, so the promise is only as good
// as what `npm pack` puts in it. This suite asks npm itself, on a copy of this
// checkout, and never publishes anything.
//
// THE SCARS IT GRADES (open-source plan W1.6, measured by the critique on a
// scratch copy before this file existed):
//
//   · adding "demo/" to `files` packed 37 demo files, 16 of them from the
//     git-ignored scratch repository `demo/repo/` — a finished demo run, ledger
//     and all, shipped to everyone. `files` is an allowlist and npm does not
//     read the root .gitignore against it.
//   · `demo/fixture/.gitignore` was silently dropped: npm never ships a file
//     named `.gitignore`, so the fixture arrived without the line that keeps
//     `.stwin/` out of its first commit. The fixture now carries it as
//     `gitignore`, and `src/demo.js` restores the dot when it copies it.
//   · `npm publish --dry-run` printed "npm auto-corrected some errors in your
//     package.json" for `bin`. A manifest the registry rewrites on the way in
//     is not the manifest that was reviewed.
//
// WHAT IT CANNOT SAY. It proves what the tarball CONTAINS, not that the demo
// runs from it (that is test/the-demo-runs-without-python.test.js, from the
// checkout). Without an `npm` on PATH every test here skips and says so; a
// skip is NOT_MEASURED, never a pass.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const README = readFileSync(join(ROOT, "README.md"), "utf8");
const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

// The two scratch repositories the demos build and mutate. Both are git-ignored
// (.gitignore) and both sit inside a directory `files` ships wholesale.
const SCRATCH = ["demo/repo/", "demo/twin-repo/"];

// README commands that run something under test/, which the tarball does not
// ship by design: they are for a clone. Each is named, with what it runs, so
// this list cannot quietly grow into "anything that fails".
const CLONE_ONLY = {
  live: "test/live.sh",
  "product-check": "test/product-check.sh",
};

const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const haveNpm = (() => {
  const r = spawnSync(NPM, ["--version"], { encoding: "utf8", shell: process.platform === "win32" });
  return !r.error && r.status === 0;
})();
const skip = haveNpm ? false : "NOT_MEASURED: no npm on PATH, so nothing asked npm what it would pack";

function npm(cwd, args) {
  // npm_config_* inherited from an `npm test` parent would steer the child
  // (a dry-run flag, a different registry); the copy is graded with defaults.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)));
  const r = spawnSync(NPM, args, {
    cwd, env, encoding: "utf8", timeout: 120_000, maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === "win32",
  });
  assert.equal(r.error, undefined, `npm ${args.join(" ")} could not run: ${r.error?.message}`);
  assert.equal(r.status, 0, `npm ${args.join(" ")} exited ${r.status}:\n${r.stderr}`);
  return r;
}

/** Tracked files under demo/, from git, so a dropped one cannot hide. */
function trackedDemoFiles() {
  const r = spawnSync("git", ["ls-files", "-z", "--", "demo"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ls-files failed: ${r.stderr}`);
  return r.stdout.split("\0").filter(Boolean);
}

/** The relative files a package script runs: `node x.js`, `bash y.sh`. */
function scriptTargets(cmd) {
  return cmd.split(/\s+/).filter((t) => /^[\w./-]+\.(?:m?js|sh)$/.test(t) && !t.startsWith("/"));
}

describe("the tarball carries what the README promises", { skip }, () => {
  let stage, packed;

  before(() => {
    // A copy of this checkout, so the scratch repositories can be planted
    // without touching the working tree. Everything else is copied as it is,
    // because that is what `npm pack` would see here.
    const work = mkdtempSync(join(tmpdir(), "stwin-tarball-"));
    stage = join(work, "pkg");
    const skipTop = new Set([".git", "node_modules", ".stwin", ...SCRATCH.map((s) => s.slice(0, -1))]);
    cpSync(ROOT, stage, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (src) => !skipTop.has(relative(ROOT, src).split(sep).join("/")),
    });
    // A finished demo leaves a whole repository here, ledger included. Plant one
    // file in each so "nothing under demo/repo/" is a statement about something.
    for (const s of SCRATCH) {
      mkdirSync(join(stage, s, ".stwin"), { recursive: true });
      writeFileSync(join(stage, s, "PLANTED-must-not-ship.txt"), "a finished demo run\n");
      writeFileSync(join(stage, s, ".stwin", "events.jsonl"), "{}\n");
    }
    const r = npm(stage, ["pack", "--dry-run", "--json", "--ignore-scripts"]);
    const [report] = JSON.parse(r.stdout);
    packed = new Set(report.files.map((f) => f.path));
  });

  after(() => { if (stage) rmSync(dirname(stage), { recursive: true, force: true }); });

  test("the planted scratch repositories really are there to be leaked", () => {
    // R11: without this, a copy that skipped them makes the next test vacuous.
    for (const s of SCRATCH) assert.ok(existsSync(join(stage, s, "PLANTED-must-not-ship.txt")), `${s} was not planted`);
    assert.ok(packed.size > 0, "npm reported an empty tarball");
  });

  test("nothing under a demo scratch repository is packed", () => {
    const leaked = [...packed].filter((p) => SCRATCH.some((s) => p.startsWith(s)));
    assert.deepEqual(leaked, [],
      "a finished demo run would ship to every installer:\n  " + leaked.join("\n  "));
  });

  test("every tracked demo file is packed, under its own name", () => {
    // A file npm refuses by name (`.gitignore`, `.npmrc`) is dropped without a
    // word. Graded against git, so a dropped file is a missing line here.
    const tracked = trackedDemoFiles();
    assert.ok(tracked.length > 10, `only ${tracked.length} tracked files under demo/ — the premise moved`);
    const missing = tracked.filter((f) => !packed.has(f));
    assert.deepEqual(missing, [], "tracked demo files the tarball does not carry:\n  " + missing.join("\n  "));
  });

  test("the fixture's ignore file ships as `gitignore`, and the driver restores the dot", () => {
    // Both halves of this arrive with W1.3 (the rename and src/demo.js). On a
    // branch where W1.3 has not merged, say that first, rather than ENOENT.
    assert.ok(existsSync(join(ROOT, "src", "demo.js")) && existsSync(join(ROOT, "demo", "fixture", "gitignore")),
      "src/demo.js or demo/fixture/gitignore does not exist: W1.3 has not merged, and W1.6 must merge after it");
    assert.ok(packed.has("demo/fixture/gitignore"),
      "demo/fixture/gitignore is not in the tarball — the fixture's first commit would take .stwin/ with it");
    const driver = readFileSync(join(ROOT, "src", "demo.js"), "utf8");
    assert.match(driver, /renameSync\(join\(repo, "gitignore"\), join\(repo, "\.gitignore"\)\)/,
      "src/demo.js no longer renames gitignore to .gitignore when it copies the fixture");
  });

  test("every `npm run` the README names exists, and what it runs is in the tarball", () => {
    const named = [...new Set([...README.matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]))];
    for (const must of ["demo", "night"]) {
      assert.ok(named.includes(must), `the README no longer names \`npm run ${must}\` — the premise moved`);
    }
    const problems = [];
    for (const name of named) {
      const cmd = PKG.scripts?.[name];
      if (!cmd) { problems.push(`npm run ${name}: no such script`); continue; }
      const targets = scriptTargets(cmd);
      if (!targets.length) problems.push(`npm run ${name}: runs no file this test can find (${cmd})`);
      if (name in CLONE_ONLY) {
        if (!targets.includes(CLONE_ONLY[name]) || targets.some((t) => !t.startsWith("test/"))) {
          problems.push(`npm run ${name}: listed as clone-only for ${CLONE_ONLY[name]}, but runs ${cmd}`);
        }
        continue;
      }
      for (const t of targets) if (!packed.has(t)) problems.push(`npm run ${name}: ${t} is not in the tarball`);
    }
    assert.deepEqual(problems, [], problems.join("\n"));
  });

  test("the demo scripts run the Node driver, not the shell one", () => {
    // `npm run demo` is the stranger's first command; bash is not on every
    // machine npm is (W1.3). `night` and `twin` still run shell scripts.
    assert.deepEqual(scriptTargets(PKG.scripts.demo), ["src/demo.js"], `demo runs: ${PKG.scripts.demo}`);
    assert.deepEqual(scriptTargets(PKG.scripts["demo:fast"]), ["src/demo.js"], `demo:fast runs: ${PKG.scripts["demo:fast"]}`);
    assert.match(PKG.scripts["demo:fast"], /--fast\b/, "demo:fast does not ask the driver to be fast");
  });

  // The plan (W1.6) says `night` moves to src/demo.js too. It has not: W1.3's
  // driver takes --fast, --repo and --help, and has no supervised mode, so
  // pointing `night` at it would swap the README's "one human action, then
  // nobody touches the keyboard" `stwin run` loop for the attended demo under
  // the same name. This is the open half of the task, kept as a TODO that runs
  // its real assertion every time: it reports red-as-todo until a supervised
  // mode exists and `night` uses it, and then it reports green. It is not a
  // pass, and it is not deleted to make the file look finished.
  test("`night` runs the Node driver too", {
    todo: "PLAN DEVIATION, open: src/demo.js has no unattended mode yet, so `night` still runs bash demo/unattended.sh",
  }, () => {
    assert.deepEqual(scriptTargets(PKG.scripts.night), ["src/demo.js"], `night runs: ${PKG.scripts.night}`);
  });

  test("the bin ships, and npm has nothing to auto-correct in this manifest", () => {
    // `npm publish` applies the same normaliser as `npm pkg fix` and warns
    // "auto-corrected" when it changes anything. Run fix on the copy: a
    // manifest it leaves alone is one the registry would not rewrite.
    for (const target of Object.values(PKG.bin)) {
      assert.ok(packed.has(target.replace(/^\.\//, "")), `bin ${target} is not in the tarball`);
    }
    const before = JSON.parse(readFileSync(join(stage, "package.json"), "utf8"));
    npm(stage, ["pkg", "fix"]);
    const after = JSON.parse(readFileSync(join(stage, "package.json"), "utf8"));
    assert.deepEqual(after, before, "`npm pkg fix` changed package.json, so `npm publish` would auto-correct it");
  });

  test("still private, and Apache-2.0: the license is D1's, the publish is D14's", () => {
    // D1 and the publish itself are the founder's. This file must not be the
    // place either changes by accident. W2.2 applied D1's recommended default
    // (Apache-2.0); `private` stays true until the maintainers' go (D14, W3.2).
    assert.equal(PKG.private, true);
    assert.equal(PKG.license, "Apache-2.0");
  });

  test("the license and its NOTICE are in the tarball", () => {
    // npm always packs LICENSE, but not NOTICE: Apache-2.0 section 4(d) makes
    // a NOTICE file part of what every redistribution must carry, so a tarball
    // without it hands a stranger a package they cannot lawfully pass on as-is.
    assert.ok(packed.has("LICENSE"), "LICENSE is not in the tarball");
    assert.ok(packed.has("NOTICE"), "NOTICE is not in the tarball");
  });
});

// The license text itself, graded without npm: the describe above skips when
// npm is absent, and a license nobody checked is not a license decision.
describe("LICENSE is the Apache License 2.0, unaltered but for its copyright line (D1)", () => {
  const LICENSE = readFileSync(join(ROOT, "LICENSE"), "utf8");
  const COPYRIGHT = "   Copyright 2026 SessionTwin";

  test("the terms are the canonical text, byte for byte", () => {
    // sha256 of https://www.apache.org/licenses/LICENSE-2.0.txt. Only the
    // appendix's boilerplate line is filled in; put the placeholder back and
    // the file must be the canonical one. Any edit to the terms (a rider, a
    // dropped section, a re-wrapped paragraph) changes this hash.
    const lines = LICENSE.split("\n");
    const at = lines.indexOf(COPYRIGHT);
    assert.ok(at >= 0, `LICENSE has no line ${JSON.stringify(COPYRIGHT)}`);
    assert.equal(lines.filter((l) => /^\s*Copyright\b/.test(l)).length, 1,
      "LICENSE carries more than one copyright line");
    lines[at] = "   Copyright [yyyy] [name of copyright owner]";
    const sha = createHash("sha256").update(lines.join("\n")).digest("hex");
    assert.equal(sha, "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
      "LICENSE is not the canonical Apache-2.0 text with one copyright line filled in");
  });

  test("nothing closed survives the flip", () => {
    // Meaning, not formatting (rule 9): case and whitespace are folded before
    // matching, so a re-wrapped restatement of the old notice is still caught.
    const flat = LICENSE.replace(/\s+/g, " ").toLowerCase();
    for (const closed of ["propr" + "ietary", "all rights reserved", "confidential", "no license, express or implied"]) {
      assert.ok(!flat.includes(closed), `LICENSE still says ${JSON.stringify(closed)}`);
    }
  });

  test("NOTICE names the holder the LICENSE names", () => {
    const notice = readFileSync(join(ROOT, "NOTICE"), "utf8");
    assert.match(notice, /^Copyright 2026 SessionTwin$/m);
    assert.match(notice, /Apache License, Version 2\.0/);
  });
});

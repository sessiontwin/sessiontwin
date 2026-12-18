/**
 * HOUSEKEEPING MAY NOT OVERRULE A VERDICT.
 *
 * `verify()` grades a clean `git worktree` checkout of HEAD and removes it in a
 * `finally`. When `git worktree remove --force` failed, `dropCheckout` fell back
 * to a bare `rmSync(dir, { recursive: true, force: true })` — which throws
 * EACCES on a directory that is read-only and not empty. A graded test that
 * leaves exactly that behind (`mkdir ro; touch ro/x.txt; chmod 0555 ro`) is
 * ordinary: build tools, caches and fixtures do it all the time.
 *
 * A throw from a `finally` replaces the `return` it surrounds. So the PASS
 * `verify()` had already computed was discarded, and through the registry
 * (`decideSync("code.contract.v1")`) the founder was told
 *
 *   INCONCLUSIVE — the clean checkout of HEAD could not be graded: EACCES
 *
 * about work that had been graded, and had passed. The checkout directory was
 * left behind in $TMPDIR as well. The product's one deliverable is the verdict;
 * a temp-directory permission is not allowed to take it away.
 *
 * The fix: removal makes the tree owner-writable and retries, and a directory
 * that still cannot be removed is recorded as a non-fatal `cleanup` note on the
 * result — said, not thrown.
 *
 * Every arm runs with a PRIVATE $TMPDIR, so "the checkout is gone" is a count of
 * this file's own directories and not of the other lanes sharing the machine.
 *
 * AS ROOT. Root removes a non-empty 0555 directory, so as root `git worktree
 * remove` never fails and none of the arms reaches the code it guards: the
 * first two pass with the fix reverted, the third cannot be set up. So as root
 * the arms are not run in this process. They run, unchanged, in a child
 * `node --test` of this file spawned as an unprivileged uid that was measured
 * to be refused a 0000 file (test/helpers/unprivileged.js), and the parent
 * requires each arm's name to come back `ok`. No such uid: HARNESS, never a pass.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { mkdtempSync, writeFileSync, readdirSync, existsSync, lstatSync, chmodSync, rmSync, realpathSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

import { verify } from "../src/verify.js";
import { decideSync } from "../src/verifiers/index.js";
import { handTo, unprivileged } from "./helpers/unprivileged.js";

const ARMS = [
  "THE DEFECT: a graded test that leaves a read-only directory still gets its PASS, and the checkout is removed",
  "through the registry the founder reads PASS, not 'could not be graded: EACCES'",
  "removal made impossible: still PASS, and the leftover directory is SAID on the result, never thrown",
];
const WHO = unprivileged();
// Set only on the child this file spawns as an unprivileged uid; no product code reads it.
const IS_CHILD = process.env.STWIN_TEST_UNPRIVILEGED_CHILD === "1";
if (IS_CHILD && !WHO.already) throw new Error("STWIN_TEST_UNPRIVILEGED_CHILD: this child is root, so it would measure nothing");

const savedTmp = process.env.TMPDIR;
let privateTmp = null;

/** chmod u+rwx every directory under `p` (never through a symlink), then remove it. */
function forceRemove(p) {
  const open = (dir) => {
    let st;
    try { st = lstatSync(dir); } catch { return; }
    if (!st.isDirectory()) return;
    try { chmodSync(dir, (st.mode & 0o7777) | 0o700); } catch { /* best effort */ }
    let names = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) open(join(dir, n));
  };
  open(p);
  rmSync(p, { recursive: true, force: true });
}

function leftBehind() {
  return readdirSync(privateTmp).filter((n) => n.startsWith("stwin-verify-"));
}

/** A repository whose committed test leaves a 0555 directory holding a file, and prints ok. */
function roRepo() {
  const dir = mkdtempSync(join(privateTmp, "fixture-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "t.js"), [
    'const fs = require("fs");',
    'fs.mkdirSync("ro", { recursive: true });',
    'fs.writeFileSync("ro/x.txt", "x\\n");',
    'fs.chmodSync("ro", 0o555);',
    'console.log("ok");',
    "",
  ].join("\n"));
  git("add", "-A");
  git("commit", "-q", "-m", "work");
  return dir;
}

const contract = { outcomes: [{ id: "t", run: "node t.js" }] };
// Round 4 (src/exam.js): no base revision means no exam to lock, so nothing can PASS.
// The scratch repo's HEAD is the base here — the check is the one the repo already had,
// which is the claim this file makes about the verifier; nothing else changes.
const who = { executor: "a", verifier: "b" };

if (!WHO.already) describe("cleanup cannot overrule a verdict", () => {
  test(`as root, every arm runs as an unprivileged uid, where a 0555 directory is one git cannot remove`, () => {
    assert.ok(!WHO.refused, `HARNESS: running as root, and no uid for which permissions hold could be had, so no arm here measures anything: ${WHO.refused}`);
    const home = mkdtempSync(join(tmpdir(), "stwin-cleanup-verdict-home-"));
    try {
      handTo(home, WHO);
      const env = { ...process.env, STWIN_TEST_UNPRIVILEGED_CHILD: "1", HOME: home, TMPDIR: home, XDG_CONFIG_HOME: join(home, ".config") };
      // NODE_TEST_CONTEXT is how node:test recognises its own child; without
      // dropping it the nested run refuses to run the file at all.
      delete env.NODE_TEST_CONTEXT;
      const out = spawnSync(process.execPath, ["--test", "--test-reporter=tap", fileURLToPath(import.meta.url)], {
        uid: WHO.uid, gid: WHO.gid, cwd: home, encoding: "utf8", env, timeout: 300_000,
      });
      const tail = `${out.stdout}\n${out.stderr}`.slice(-3000);
      assert.equal(out.error, undefined, `harness failure — the nested node --test did not start as ${WHO.name}: ${out.error?.message}`);
      for (const name of ARMS) {
        const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        assert.match(out.stdout, new RegExp(`^\\s*(?:not )?ok \\d+ - ${esc}$`, "m"),
          `harness failure, not a product failure — the nested run as ${WHO.name} never reached "${name}":\n${tail}`);
        assert.match(out.stdout, new RegExp(`^\\s*ok \\d+ - ${esc}$`, "m"), `as ${WHO.name} (uid ${WHO.uid}): "${name}" failed:\n${tail}`);
      }
      assert.equal(out.status, 0, tail);
      assert.match(out.stdout, /^# pass 3$/m, `all three arms ran and passed as ${WHO.name}:\n${tail}`);
      assert.match(out.stdout, /^# fail 0$/m, tail);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

if (WHO.already) describe("cleanup cannot overrule a verdict", () => {
  before(() => {
    // realpath: on macOS $TMPDIR sits behind /var -> /private/var.
    privateTmp = realpathSync(mkdtempSync(join(tmpdir(), "stwin-cleanup-verdict-")));
    process.env.TMPDIR = privateTmp;
  });

  after(() => {
    if (savedTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = savedTmp;
    if (privateTmp) forceRemove(privateTmp);
  });

  test("THE DEFECT: a graded test that leaves a read-only directory still gets its PASS, and the checkout is removed", () => {
    const repo = roRepo();
    let r;
    assert.doesNotThrow(() => { r = verify(contract, repo, { ...who, baseRev: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim() }); },
      "verify() threw from its cleanup — the computed verdict was replaced by a temp-directory error");
    assert.equal(r.verdict, "PASS", `the graded command printed ok and exited 0; got ${r.verdict}: ${r.reason}`);
    assert.equal(r.results.find((x) => x.id === "t")?.status, "PASS");
    assert.deepEqual(leftBehind(), [], "the clean checkout was left behind in $TMPDIR");
    assert.equal(r.cleanup, undefined, "the checkout WAS removed, so there is nothing to note");
  });

  test("through the registry the founder reads PASS, not 'could not be graded: EACCES'", () => {
    const repo = roRepo();
    const d = decideSync("code.contract.v1", { contract: { version: 1, ...contract }, repo, ...who, baseRev: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim() });
    assert.equal(d.verdict, "PASS",
      `a computed PASS was reported as ${d.verdict}: ${d.reason ?? d.result?.results?.[0]?.detail}`);
    assert.deepEqual(leftBehind(), [], "the clean checkout was left behind in $TMPDIR");
  });

  test("removal made impossible: still PASS, and the leftover directory is SAID on the result, never thrown", () => {
    const repo = roRepo();
    const inCheckout = (p) => String(p).startsWith(join(privateTmp, "stwin-verify-"));
    const real = { rmSync: fs.rmSync, chmodSync: fs.chmodSync };
    const refuse = (name) => (p, ...rest) => {
      if (inCheckout(p)) {
        const e = new Error(`EPERM: operation not permitted (stubbed), ${name} '${p}'`);
        e.code = "EPERM";
        throw e;
      }
      return real[name](p, ...rest);
    };
    fs.rmSync = refuse("rmSync");
    fs.chmodSync = refuse("chmodSync");
    syncBuiltinESMExports();
    let r;
    try {
      assert.doesNotThrow(() => { r = verify(contract, repo, { ...who, baseRev: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim() }); },
        "a directory that cannot be removed made verify() throw");
    } finally {
      fs.rmSync = real.rmSync;
      fs.chmodSync = real.chmodSync;
      syncBuiltinESMExports();
    }
    assert.equal(r.verdict, "PASS", `cleanup changed the verdict to ${r.verdict}: ${r.reason}`);
    assert.ok(r.cleanup && typeof r.cleanup === "object", "a directory left behind must be noted on the result");
    assert.equal(r.cleanup.removed, false);
    assert.ok(inCheckout(r.cleanup.path), `the note names the checkout it left behind, got ${r.cleanup.path}`);
    assert.ok(existsSync(r.cleanup.path), "the note says the directory is there — and it is");
    assert.match(String(r.cleanup.why), /EPERM/, "the note carries the reason the removal failed");
    assert.deepEqual(leftBehind(), [r.cleanup.path.slice(privateTmp.length + 1)],
      "exactly the noted directory is what was left behind");
  });
});

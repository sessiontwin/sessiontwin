/**
 * THE BYTECODE CACHE'S CLEANUP MAY NOT OVERRULE A VERDICT EITHER.
 *
 * Every graded command runs with PYTHONPYCACHEPREFIX pointed at a fresh 0700
 * directory (`withFreshPyCache` in src/verify.js), removed in a `finally`. That
 * removal was a bare `rmSync(dir, { recursive: true, force: true })`, which
 * throws EACCES on a directory that is read-only and not empty — and the
 * graded command owns that directory for the length of its run. A committed
 * test that leaves `ro/` at 0555 holding a file inside the cache prefix is all
 * it takes.
 *
 * A throw from a `finally` replaces the value it surrounds. The predicate had
 * run and exited 0; what left verify() was an exception, not the PASS. It is
 * the same defect `dropCheckout` was fixed for one layer up
 * (test/cleanup-cannot-overrule-a-verdict.test.js), on the one cleanup that was
 * still bare. Housekeeping overruling a verdict works in either direction.
 *
 * The fix is dropCheckout's: on failure make the tree owner-writable and retry
 * with maxRetries; a directory still there is a non-fatal note on the result
 * (`pycacheCleanup`), said and never thrown.
 *
 * Every arm runs with a PRIVATE $TMPDIR, so "no stwin-pyc-* is left" counts this
 * file's own directories and not the other lanes sharing the machine.
 *
 * AS ROOT. Root removes a non-empty 0555 directory, so as root the first rmSync
 * never fails and THE DEFECT arm passed with the fix reverted. As root the arms
 * run unchanged in a child `node --test` of this file as an unprivileged uid
 * measured to be refused a 0000 file (test/helpers/unprivileged.js), and each
 * arm's name must come back ok. No such uid: HARNESS, never a pass.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { mkdtempSync, writeFileSync, readdirSync, existsSync, lstatSync, chmodSync, rmSync, realpathSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { verify } from "../src/verify.js";
import { isUnprivilegedChild, runArmsAs, unprivileged } from "./helpers/unprivileged.js";

const ARMS = [
  "THE DEFECT: a graded command that leaves a read-only dir in its cache still gets its PASS, and the cache is removed",
  "removal made impossible: still PASS, and the leftover cache is SAID on the result, never thrown",
];
const WHO = unprivileged();
isUnprivilegedChild(); // throws if the child spawned below came up as root

const savedTmp = process.env.TMPDIR;
let privateTmp = null;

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

const pycLeft = () => readdirSync(privateTmp).filter((n) => n.startsWith("stwin-pyc-"));
const checkoutsLeft = () => readdirSync(privateTmp).filter((n) => n.startsWith("stwin-verify-"));

/** A repository whose committed t.js leaves a 0555 directory holding a file under PYTHONPYCACHEPREFIX, and exits 0. */
function roCacheRepo() {
  const dir = mkdtempSync(join(privateTmp, "fixture-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "t.js"), [
    'const fs = require("fs");',
    'const path = require("path");',
    "const prefix = process.env.PYTHONPYCACHEPREFIX;",
    'if (!prefix) { console.error("no PYTHONPYCACHEPREFIX"); process.exit(1); }',
    'const ro = path.join(prefix, "ro");',
    "fs.mkdirSync(ro, { recursive: true });",
    'fs.writeFileSync(path.join(ro, "x.pyc"), "x");',
    "fs.chmodSync(ro, 0o555);",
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

if (!WHO.already) describe("the bytecode cache's cleanup cannot overrule a verdict", () => {
  test("as root, every arm runs as an unprivileged uid, where a 0555 directory is one rmSync cannot remove", () => {
    runArmsAs(WHO, import.meta.url, ARMS);
  });
});

if (WHO.already) describe("the bytecode cache's cleanup cannot overrule a verdict", () => {
  before(() => {
    privateTmp = realpathSync(mkdtempSync(join(tmpdir(), "stwin-pyc-verdict-")));
    process.env.TMPDIR = privateTmp;
  });

  after(() => {
    if (savedTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = savedTmp;
    if (privateTmp) forceRemove(privateTmp);
  });

  test("THE DEFECT: a graded command that leaves a read-only dir in its cache still gets its PASS, and the cache is removed", () => {
    const repo = roCacheRepo();
    let r;
    assert.doesNotThrow(() => { r = verify(contract, repo, { ...who, baseRev: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim() }); },
      "verify() threw from the bytecode cache's cleanup — the computed verdict was replaced by a temp-directory error");
    assert.equal(r.verdict, "PASS", `the graded command printed ok and exited 0; got ${r.verdict}: ${r.reason}`);
    assert.equal(r.results.find((x) => x.id === "t")?.status, "PASS");
    assert.deepEqual(pycLeft(), [], "a stwin-pyc-* cache directory was left behind in $TMPDIR");
    assert.deepEqual(checkoutsLeft(), [], "the clean checkout was left behind in $TMPDIR");
    assert.equal(r.pycacheCleanup, undefined, "the cache WAS removed, so there is nothing to note");
  });

  test("removal made impossible: still PASS, and the leftover cache is SAID on the result, never thrown", () => {
    const repo = roCacheRepo();
    const inCache = (p) => String(p).startsWith(join(privateTmp, "stwin-pyc-"));
    const real = { rmSync: fs.rmSync, chmodSync: fs.chmodSync };
    // The verifier creates the cache and chmods it 0700 while it is still
    // empty; that is let through. What is refused is everything that would let
    // it be removed once the graded command has written into it.
    const refuse = (name) => (p, ...rest) => {
      const s = String(p);
      if (inCache(s) && (name === "rmSync" || s.endsWith("/ro") || existsSync(join(s, "ro")))) {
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
        "a cache directory that cannot be removed made verify() throw");
    } finally {
      fs.rmSync = real.rmSync;
      fs.chmodSync = real.chmodSync;
      syncBuiltinESMExports();
    }
    assert.equal(r.verdict, "PASS", `cleanup changed the verdict to ${r.verdict}: ${r.reason}`);
    assert.ok(Array.isArray(r.pycacheCleanup) && r.pycacheCleanup.length === 1,
      `a cache directory left behind must be noted on the result, got ${JSON.stringify(r.pycacheCleanup)}`);
    const note = r.pycacheCleanup[0];
    assert.equal(note.removed, false);
    assert.ok(inCache(note.path), `the note names the cache it left behind, got ${note.path}`);
    assert.ok(existsSync(note.path), "the note says the directory is there — and it is");
    assert.match(String(note.why), /EPERM/, "the note carries the reason the removal failed");
    assert.deepEqual(pycLeft(), [note.path.slice(privateTmp.length + 1)],
      "exactly the noted directory is what was left behind");
  });
});

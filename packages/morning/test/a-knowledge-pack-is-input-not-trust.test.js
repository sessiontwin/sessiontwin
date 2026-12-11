/**
 * A KNOWLEDGE PACK IS INPUT, NOT TRUST.
 *
 * A pack is the founder's own method handed to an employee, and it lands in a
 * git repository that an agent is about to run in WITH TOOLS. That makes it
 * the classic shape of local-and-therefore-trusted input, so the interesting
 * assertions here are the refusals, not the happy path.
 *
 * What is NOT proven here (rule 10): nothing below shows Claude reading a pack
 * or acting differently because of one. It shows that the right bytes land in
 * the place Claude already reads, that nothing lands anywhere else, and that a
 * pack which is absent or empty is refused instead of silently applying
 * nothing while a mission reports the founder's method was used.
 */
import { it, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  isValidPackName,
  readPack,
  readPackFiles,
  packDigest,
  materializePack,
  packTargetDir,
  packsRoot,
  knowledgePackLine,
} from "../lib/knowledge-pack.js";

const dirs = [];
function tmp(p) {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
}
after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A packs root holding one pack of the given files. */
function packsWith(name, files) {
  const root = tmp("packs-");
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, body);
  }
  return { root, dir };
}

const METHOD = {
  "SKILL.md": "# Tamar's landing method\n\n1. One sentence above the fold.\n",
  "templates/hero.html": "<h1>{{promise}}</h1>",
};

describe("resolving a pack", () => {
  it("HARNESS — a real pack resolves, so the refusals below mean something", () => {
    // Rule 5: if resolution never succeeded, every "is refused" assertion
    // would pass for the wrong reason.
    const { root } = packsWith("landing", METHOD);
    const pack = readPack("landing", { root });
    assert.equal(pack.ok, true, pack.error);
    assert.equal(pack.files.length, 2);
    assert.match(pack.digest, /^sha256:[0-9a-f]{64}$/);
  });

  it("a missing pack is refused BY NAME, with the way out", () => {
    const { root } = packsWith("landing", METHOD);
    const pack = readPack("does-not-exist", { root });
    assert.equal(pack.ok, false);
    assert.equal(pack.reason, "missing");
    assert.match(pack.error, /does-not-exist/);
    assert.match(pack.fix, /does-not-exist/, "rule 7 — the refusal names the way out");
  });

  it("THE TRAP: an empty pack is refused, never a silent pass", () => {
    // `[].every()` is true. A pack of nothing must not read as a pack that
    // applied — the mission would claim the founder's method and have none.
    const root = tmp("packs-");
    mkdirSync(join(root, "hollow"), { recursive: true });
    const pack = readPack("hollow", { root });
    assert.equal(pack.ok, false);
    assert.equal(pack.reason, "empty");
  });

  it("a pack name is one segment — traversal is refused before the filesystem", () => {
    for (const bad of ["../escape", "a/b", "/abs", "..", ".", "", null, "x".repeat(65)]) {
      assert.equal(isValidPackName(bad), false, `accepted ${JSON.stringify(bad)}`);
      const pack = readPack(bad, { root: tmp("packs-") });
      assert.equal(pack.ok, false);
      assert.equal(pack.reason, "bad_name", `${JSON.stringify(bad)} reached the filesystem`);
    }
    assert.equal(isValidPackName("landing"), true);
    assert.equal(isValidPackName("founder_method-2"), true);
  });

  it("a symlink is never read and never copied", () => {
    // The founder's machine is exactly where a link to ~/.ssh is readable.
    const { root, dir } = packsWith("linky", { "SKILL.md": "# real\n" });
    const secret = join(tmp("secret-"), "id_ed25519");
    writeFileSync(secret, "PRIVATE KEY");
    symlinkSync(secret, join(dir, "stolen.md"));

    const { files, rejected } = readPackFiles(dir);
    assert.deepEqual(files.map((f) => f.rel), ["SKILL.md"]);
    assert.ok(rejected.some((r) => r.why === "symlink"), JSON.stringify(rejected));

    const pack = readPack("linky", { root });
    const repo = tmp("repo-");
    const out = materializePack(pack, repo);
    assert.equal(out.ok, true);
    assert.equal(existsSync(join(packTargetDir(repo, "linky"), "stolen.md")), false,
      "a symlinked secret was materialized into the repo");
  });
});

describe("the digest identifies which knowledge was in effect", () => {
  it("same bytes and names → same digest", () => {
    const a = packsWith("m", METHOD);
    const b = packsWith("m", METHOD);
    assert.equal(readPack("m", { root: a.root }).digest, readPack("m", { root: b.root }).digest);
  });

  it("changed content → changed digest", () => {
    const a = packsWith("m", METHOD);
    const b = packsWith("m", { ...METHOD, "SKILL.md": "# a different method\n" });
    assert.notEqual(readPack("m", { root: a.root }).digest, readPack("m", { root: b.root }).digest);
  });

  it("same bytes under a different name → different digest", () => {
    // An agent reads by name; renaming is a different instruction.
    const a = packsWith("m", { "SKILL.md": "x" });
    const b = packsWith("m", { "OTHER.md": "x" });
    assert.notEqual(readPack("m", { root: a.root }).digest, readPack("m", { root: b.root }).digest);
  });
});

describe("materializing into the repo Claude already reads", () => {
  it("lands in .claude/skills/<name>/, preserving structure", () => {
    const { root } = packsWith("landing", METHOD);
    const repo = tmp("repo-");
    const out = materializePack(readPack("landing", { root }), repo);
    assert.equal(out.ok, true, out.error);
    const target = packTargetDir(repo, "landing");
    assert.equal(readFileSync(join(target, "SKILL.md"), "utf8"), METHOD["SKILL.md"]);
    assert.equal(readFileSync(join(target, "templates/hero.html"), "utf8"), METHOD["templates/hero.html"]);
  });

  it("the cited digest is of what LANDED, and matches the source", () => {
    const { root } = packsWith("landing", METHOD);
    const repo = tmp("repo-");
    const pack = readPack("landing", { root });
    const out = materializePack(pack, repo);
    assert.equal(out.digest, pack.digest);
    assert.equal(out.matches_source, true);
  });

  it("a shrunk pack does not leave last run's instructions behind", () => {
    // Still-read leftovers attributed to a digest that no longer contains them
    // is the same lie as an unreported gap: the evidence would not describe
    // what the agent actually saw.
    const repo = tmp("repo-");
    const big = packsWith("m", { "SKILL.md": "# v1\n", "extra/old.md": "stale guidance" });
    materializePack(readPack("m", { root: big.root }), repo);
    assert.equal(existsSync(join(packTargetDir(repo, "m"), "extra/old.md")), true);

    const small = packsWith("m", { "SKILL.md": "# v2\n" });
    const out = materializePack(readPack("m", { root: small.root }), repo);
    assert.equal(out.ok, true);
    assert.equal(existsSync(join(packTargetDir(repo, "m"), "extra/old.md")), false,
      "stale guidance survived and is still being read");
    assert.equal(out.files.length, 1);
  });

  it("an unresolved pack materializes nothing", () => {
    const repo = tmp("repo-");
    const out = materializePack(readPack("nope", { root: tmp("packs-") }), repo);
    assert.equal(out.ok, false);
    assert.equal(existsSync(join(repo, ".claude", "skills")), false);
  });
});

describe("what the operator is told", () => {
  it("no pack asked for says nothing at all", () => {
    assert.equal(knowledgePackLine(null), null);
  });

  it("a refusal is visible, not swallowed", () => {
    const line = knowledgePackLine({ ok: false, error: 'pack "landing" is not on this machine' });
    assert.match(line, /refused/);
    assert.match(line, /landing/);
  });

  it("an applied pack names its digest", () => {
    const line = knowledgePackLine({ ok: true, name: "landing", files: ["SKILL.md"], digest: `sha256:${"a".repeat(64)}` });
    assert.match(line, /landing/);
    assert.match(line, /sha256:/);
  });
});

describe("packsRoot", () => {
  it("is overridable, and otherwise lives under HOME", () => {
    assert.equal(packsRoot({ MORNING_PACKS_DIR: "/tmp/x" }), "/tmp/x");
    assert.match(packsRoot({ HOME: "/Users/t" }), /^\/Users\/t\/\.morning\/packs$/);
  });
});

/**
 * A PACK DIGEST RECOMPUTED IN SHELL SORTS THE WAY MORNING DOES.
 *
 * `scripts/local-plane/recompute-digest.sh` is the second implementation of
 * morning's `packDigest()`: sha256 over (rel-path NUL bytes NUL) for every file
 * of a `.claude/skills` tree, in sorted order. `scripts/local-plane/chain.js`
 * asserts the two agree — on a tree whose names never tell the two orders
 * apart.
 *
 * Morning sorts with `a.rel.localeCompare(b.rel)`
 * (`morning/lib/knowledge-pack.js`, `readPackFiles`). The script sorted with
 * `LC_ALL=C sort`, bytewise. Every skill directory holds a `SKILL.md`, and
 * bytewise `S` (0x53) sorts before every lowercase letter while
 * `localeCompare` puts `reference.md` before `SKILL.md`. So the first skill
 * with a lowercase file beside its SKILL.md made the two implementations hash
 * the same bytes in a different order, and the check printed a mismatch that
 * reads as tampering. The script's own header said such a set "would show up
 * as a DIGEST MISMATCH"; it is the normal shape of a skill, not an edge case.
 *
 * Two arms:
 *   - standalone: the algorithm restated here (localeCompare order) — runs in
 *     a clone of this repository alone;
 *   - parity: morning's own `readPackFiles` + `packDigest`, imported from the
 *     sibling checkout, when it is beside this one. When it is not, the arm is
 *     skipped as NOT_MEASURED, never passed.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageDir } from "../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "local-plane", "recompute-digest.sh");
const MORNING_PACK = join(packageDir("morning", ROOT), "lib", "knowledge-pack.js");

const hasShasum = spawnSync("sh", ["-c", "command -v shasum"]).status === 0;

/* The tree that tells the orders apart, plus a second skill so the cross-
 * directory order is exercised as well. Content is deliberately distinct per
 * file, so any reordering changes the digest. */
const TREE = {
  "x/SKILL.md": "---\nname: x\n---\nThe skill.\n",
  "x/reference.md": "A reference the skill reads by name.\n",
  "x/Zeta.md": "Upper-case after lower-case under localeCompare.\n",
  "y-two/SKILL.md": "---\nname: y-two\n---\n",
  "y_one/notes.md": "underscore and hyphen order differently bytewise\n",
};

let repo;
let skills;

before(() => {
  repo = mkdtempSync(join(tmpdir(), "pack-order-"));
  skills = join(repo, ".claude", "skills");
  for (const [rel, body] of Object.entries(TREE)) {
    mkdirSync(dirname(join(skills, rel)), { recursive: true });
    writeFileSync(join(skills, rel), body);
  }
});
after(() => {
  if (repo) rmSync(repo, { recursive: true, force: true });
});

function runScript() {
  const out = execFileSync("bash", [SCRIPT, repo], { encoding: "utf8" });
  return JSON.parse(out);
}

/** morning's algorithm, restated: localeCompare order, rel NUL bytes NUL. */
function restated() {
  const rels = Object.keys(TREE).sort((a, b) => a.localeCompare(b));
  const h = createHash("sha256");
  for (const rel of rels) {
    h.update(rel, "utf8");
    h.update("\0");
    h.update(readFileSync(join(skills, rel)));
    h.update("\0");
  }
  return { rels, digest: `sha256:${h.digest("hex")}` };
}

describe("recompute-digest.sh orders a pack the way morning does", () => {
  it("the tree is one where bytewise and localeCompare order disagree", () => {
    const rels = Object.keys(TREE);
    const bytewise = [...rels].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const locale = [...rels].sort((a, b) => a.localeCompare(b));
    assert.notDeepEqual(bytewise, locale, "this fixture would not catch the defect");
  });

  it("the files it lists are in localeCompare order", (t) => {
    if (!hasShasum) return t.skip("NOT_MEASURED: shasum is not on PATH");
    const got = runScript();
    assert.deepEqual(got.files, restated().rels.map((r) => `.claude/skills/${r}`));
  });

  it("its pack_digest equals the algorithm restated in localeCompare order", (t) => {
    if (!hasShasum) return t.skip("NOT_MEASURED: shasum is not on PATH");
    assert.equal(runScript().pack_digest, restated().digest);
  });

  it("its pack_digest equals morning's packDigest(readPackFiles(dir).files)", async (t) => {
    if (!hasShasum) return t.skip("NOT_MEASURED: shasum is not on PATH");
    if (!existsSync(MORNING_PACK)) {
      return t.skip("NOT_MEASURED: morning/lib/knowledge-pack.js is not beside this checkout; the restated arm carries the order");
    }
    const { readPackFiles, packDigest } = await import(pathToFileURL(MORNING_PACK).href);
    const { files, rejected } = readPackFiles(skills);
    assert.deepEqual(rejected, [], "morning refused part of the fixture");
    assert.equal(files.length, Object.keys(TREE).length);
    assert.equal(runScript().pack_digest, packDigest(files));
  });
});

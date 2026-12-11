// A key store with a mint and no reaper, and why the reaper needed attribution.
//
// Found 2026-08-21 by audit; the shape was already `FINDINGS.md` S10, open.
// Measured on a maintainer's machine: 12,301 capability keys, one per repository
// path ever seen — including every temp directory any test run ever created —
// with a peak of 4,082 minted in a single day. Filenames are
// `sha256(realpath(repo))[0:16]`, which cannot be reversed, so before this there
// was no way to answer the only question that licenses deleting a secret:
// whose is it, and is it still needed? The safe action was no action, forever.
//
// The fix is a sidecar naming the owner. The guarantee these tests hold it to is
// the conservative half: a key that cannot be attributed is NEVER removed by the
// default path, because a secret you cannot identify may still be sealing
// precedent for a repository that is merely not mounted today.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, existsSync, readdirSync, utimesSync } from "node:fs";
import { join } from "node:path";

import {
  keyIdFor, keyPath, keyMetaPath, recordKeyMeta,
  listKeys, keyStoreStatus, pruneKeys,
} from "../../src/keys.js";
import { scratch } from "../helpers/scratch.js";

/** A key store with `attributed` keys pointing at real dirs, and `legacy` bare ones. */
function store({ attributedLive = 0, attributedDead = 0, legacy = 0, legacyAgeDays = 0 } = {}) {
  const root = scratch("stwin-keys-");
  const dir = join(root, "keys");
  mkdirSync(dir, { recursive: true });

  for (let i = 0; i < attributedLive; i++) {
    const repo = join(root, `live-repo-${i}`);
    mkdirSync(repo, { recursive: true });
    const id = keyIdFor(repo);
    writeFileSync(keyPath(dir, id), "s".repeat(64));
    recordKeyMeta(dir, id, repo);
  }
  for (let i = 0; i < attributedDead; i++) {
    // Named, and the repository is gone — the only provably dead case.
    const repo = join(root, `deleted-repo-${i}`);
    const id = keyIdFor(repo);
    writeFileSync(keyPath(dir, id), "s".repeat(64));
    recordKeyMeta(dir, id, repo);
  }
  for (let i = 0; i < legacy; i++) {
    // Exactly what the 12,301 look like: a bare .key and nothing else.
    writeFileSync(keyPath(dir, `legacy${String(i).padStart(4, "0")}aaaa`), "s".repeat(64));
  }
  if (legacy && legacyAgeDays) {
    const when = new Date(Date.now() - legacyAgeDays * 86_400_000);
    for (const f of readdirSync(dir)) utimesSync(join(dir, f), when, when);
  }
  return dir;
}

describe("a secret nobody can name is never deleted", () => {
  test("a key minted today names the repository it belongs to", () => {
    const dir = store({ attributedLive: 1 });
    const [k] = listKeys(dir);

    assert.equal(k.attributable, true);
    assert.equal(k.repo_exists, true);
  });

  test("a legacy key is reported as unattributable, not as dead", () => {
    const dir = store({ legacy: 3 });

    for (const k of listKeys(dir)) {
      assert.equal(k.attributable, false);
      // `null`, never `false`. Reporting "its repo is missing" about a key whose
      // repo we never recorded is the exact inference that would license
      // deleting all 12,301.
      assert.equal(k.repo_exists, null);
    }
  });

  test("status counts the four things an operator acts on", () => {
    const s = keyStoreStatus(store({ attributedLive: 2, attributedDead: 3, legacy: 5 }));

    assert.equal(s.total, 10);
    assert.equal(s.attributable, 5);
    assert.equal(s.unattributable, 5);
    assert.equal(s.dead, 3);
  });

  test("prune says what it would do and touches nothing", () => {
    const dir = store({ attributedDead: 4, attributedLive: 1 });

    const r = pruneKeys(dir, { dryRun: true });

    assert.equal(r.would_remove.length, 4);
    assert.equal(r.removed.length, 0);
    assert.equal(listKeys(dir).length, 5, "a dry run removed nothing");
  });

  test("prune removes exactly the keys whose repository is gone", () => {
    const dir = store({ attributedDead: 4, attributedLive: 2 });

    const r = pruneKeys(dir, { dryRun: false });

    assert.equal(r.removed.length, 4);
    const left = listKeys(dir);
    assert.equal(left.length, 2);
    assert.ok(left.every((k) => k.repo_exists === true), "only live repositories kept their key");
  });

  test("prune removes the sidecar with the key, never one without the other", () => {
    const dir = store({ attributedDead: 1 });
    const id = listKeys(dir)[0].id;

    pruneKeys(dir, { dryRun: false });

    assert.equal(existsSync(keyPath(dir, id)), false);
    assert.equal(existsSync(keyMetaPath(dir, id)), false, "an orphaned sidecar is a new leak");
  });

  // ── the conservative half, which is the whole point ─────────────────────────

  test("the default path NEVER removes an unattributable key, at any age", () => {
    const dir = store({ legacy: 6, legacyAgeDays: 3650 });

    const r = pruneKeys(dir, { dryRun: false });

    assert.equal(r.removed.length, 0);
    assert.equal(listKeys(dir).length, 6, "ten-year-old anonymous secrets survived a prune");
    assert.equal(r.kept_unattributable, 6);
  });

  test("--orphans is opt-in, age-bounded, and still spares the recent ones", () => {
    const old = store({ legacy: 4, legacyAgeDays: 90 });
    assert.equal(pruneKeys(old, { dryRun: false, orphans: true }).removed.length, 4);

    const recent = store({ legacy: 4, legacyAgeDays: 2 });
    assert.equal(
      pruneKeys(recent, { dryRun: false, orphans: true }).removed.length, 0,
      "a key minted this week is not an orphan",
    );
  });

  test("a live repository's key survives --orphans, because it is named", () => {
    const dir = store({ attributedLive: 2, legacy: 2, legacyAgeDays: 90 });

    pruneKeys(dir, { dryRun: false, orphans: true });

    const left = listKeys(dir);
    assert.equal(left.length, 2);
    assert.ok(left.every((k) => k.attributable), "the named, live keys are what remained");
  });

  test("re-recording an existing key is a no-op, so it is free to call on every command", () => {
    const dir = store({ attributedLive: 1 });
    const k = listKeys(dir)[0];
    const before = listKeys(dir)[0].created_at;

    recordKeyMeta(dir, k.id, k.repo, new Date(Date.now() + 60_000));

    assert.equal(listKeys(dir)[0].created_at, before, "an unchanged owner did not rewrite the file");
  });
});

// The capability key store, and the reason it could not be cleaned.
//
// Every mission mints a capability secret keyed by the repository's real path:
// `~/.stwin/keys/<sha256(realpath(repo))[0:16]>.key`. That key mints
// capabilities and seals precedent, so it has to outlive `.stwin/` — which is
// why it lives in the home directory and not in the tree.
//
// What nobody built was the other end of its life. Measured on the founder's
// machine 2026-08-21:
//
//     12,301 .key files · peak 4,082 minted in one day (08-10)
//
// The number that matters is the COUNT, not the size: 64 bytes each is 0.8 MB of
// key material, though the directory occupies ~51 MB of disk because twelve
// thousand tiny files each take a block. Twelve thousand live secrets with no
// expiry is the finding; the disk was never the problem.
//
// One per repository path EVER seen, including every temp directory any test run
// ever created. `stwin/FINDINGS.md` S10 recorded the shape — "never removed,
// rotated or expired; filenames are path hashes with no reverse map, so nothing
// is attributable and nothing can be cleaned up safely" — and the second half is
// what made it unfixable rather than merely untidy. A SHA-256 prefix cannot be
// reversed, so given twelve thousand files there was no way to answer the only
// question that matters before deleting a secret: *whose is this, and is it
// still needed?* The safe action was therefore no action, forever, and the pile
// grew.
//
// THE FIX IS ATTRIBUTION, NOT DELETION. Every key minted from now on writes a
// sidecar `<id>.json` naming the repository it belongs to and when it was made.
// A key whose repository no longer exists on disk is provably dead — the path
// that derives its name cannot come back except by being recreated, which would
// mint the same id again anyway. That is a deletion an operator can check.
//
// The 12,301 already on disk have no sidecar and never will. They are reported
// as `unattributable` and are never removed by the safe path, because removing a
// secret you cannot identify is how precedent silently becomes inadmissible.
// `--orphans` exists for an operator who accepts that, and it says so.

import {
  existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync,
} from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { writeFileAtomicSync } from "./atomic.js";

/** Where the secrets live. `STWIN_KEY_HOME` is what the tests move. */
export function keyStoreDir(env = process.env) {
  return join(env.STWIN_KEY_HOME || join(homedir(), ".stwin"), "keys");
}

/**
 * The filename stem for a repository. Unchanged, deliberately: every key already
 * on disk was named this way, and changing it would strand all of them.
 */
export function keyIdFor(repoRealPath) {
  return createHash("sha256").update(repoRealPath).digest("hex").slice(0, 16);
}

export function keyPath(dir, id) { return join(dir, `${id}.key`); }
export function keyMetaPath(dir, id) { return join(dir, `${id}.json`); }

/**
 * Record what a key belongs to, at the moment it is minted.
 *
 * Best-effort on purpose: a metadata write that fails must never stop a mission
 * from starting. The cost of failure here is one unattributable key, which is
 * the status quo this replaces — not a lost mission.
 */
export function recordKeyMeta(dir, id, repoRealPath, now = new Date()) {
  try {
    // Called on every mission command so that keys minted before this existed
    // become attributable the next time their repository is used. That only
    // works if it is free when there is nothing to say: one `readFileSync` of a
    // ~90-byte file beats an fsync per invocation.
    const existing = readFileSync(keyMetaPath(dir, id), "utf8");
    if (JSON.parse(existing).repo === repoRealPath) return true;
  } catch { /* absent, unreadable or stale — fall through and write it */ }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileAtomicSync(
      keyMetaPath(dir, id),
      `${JSON.stringify({ repo: repoRealPath, created_at: now.toISOString() }, null, 2)}\n`,
      { mode: 0o600 },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Every key in the store, with whatever is known about it.
 *
 * @returns {{id: string, repo: string|null, created_at: string|null,
 *            attributable: boolean, repo_exists: boolean|null,
 *            bytes: number, mtimeMs: number}[]}
 */
export function listKeys(dir = keyStoreDir()) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".key")) continue;
    const id = name.slice(0, -4);
    let meta = null;
    try { meta = JSON.parse(readFileSync(keyMetaPath(dir, id), "utf8")); } catch { /* legacy */ }
    let st = null;
    try { st = statSync(join(dir, name)); } catch { continue; }
    out.push({
      id,
      repo: meta?.repo ?? null,
      created_at: meta?.created_at ?? null,
      attributable: Boolean(meta?.repo),
      // `null`, not `false`, when there is nothing to check. A key we cannot
      // attribute is not a key whose repository is missing — the difference is
      // the whole argument for never deleting it automatically.
      repo_exists: meta?.repo ? existsSync(meta.repo) : null,
      bytes: st.size,
      mtimeMs: st.mtimeMs,
    });
  }
  return out;
}

/** What the store looks like, in the four numbers an operator acts on. */
export function keyStoreStatus(dir = keyStoreDir()) {
  const keys = listKeys(dir);
  const attributable = keys.filter((k) => k.attributable);
  return {
    dir,
    total: keys.length,
    bytes: keys.reduce((n, k) => n + k.bytes, 0),
    attributable: attributable.length,
    unattributable: keys.length - attributable.length,
    dead: attributable.filter((k) => k.repo_exists === false).length,
  };
}

/**
 * Remove keys that are provably dead.
 *
 * @param {string} dir
 * @param {object} [opts]
 * @param {boolean} [opts.dryRun=true]  default is to say, not to do
 * @param {boolean} [opts.orphans=false] also remove UNATTRIBUTABLE keys older
 *        than `maxAgeDays`. Not the default and not recommended: these are the
 *        pre-2026-08-21 keys, and one of them may still be sealing precedent for
 *        a repository that is simply not mounted today.
 * @param {number} [opts.maxAgeDays=30]  only applies to `orphans`
 * @returns {{removed: string[], kept_unattributable: number, would_remove: string[]}}
 */
export function pruneKeys(dir = keyStoreDir(), opts = {}) {
  const { dryRun = true, orphans = false, maxAgeDays = 30 } = opts;
  const keys = listKeys(dir);
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;

  const doomed = keys.filter((k) => {
    if (k.attributable) return k.repo_exists === false;
    return orphans && k.mtimeMs < cutoff;
  });

  const removed = [];
  if (!dryRun) {
    for (const k of doomed) {
      try {
        rmSync(keyPath(dir, k.id), { force: true });
        rmSync(keyMetaPath(dir, k.id), { force: true });
        removed.push(k.id);
      } catch { /* a key we could not remove is a key that stays; say nothing false */ }
    }
  }

  return {
    removed,
    would_remove: doomed.map((k) => k.id),
    kept_unattributable: keys.filter((k) => !k.attributable).length - (orphans ? doomed.filter((k) => !k.attributable).length : 0),
  };
}

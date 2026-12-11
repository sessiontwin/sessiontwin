// Precedent that survives a mission.
//
// The Twin's evidence was read from the current mission's ledger, which meant
// it could only act on a class its owner had already ruled on *three times
// inside that same mission*. Real missions almost never contain that, so in
// every honest run the Twin abstained and the feature was inert — it looked
// alive only because the tests seeded precedent artificially.
//
// This is the smallest correct fix: an append-only file beside the repository,
// outside `.stwin/`, so it outlives a mission being reset. Each line is one
// human decision, with the mission it came from and the ledger sequence number
// inside that mission, so a precedent remains traceable to the exact event that
// created it.
//
// It is deliberately *not* organisational memory. Nothing here crosses a
// repository or an owner, because a preference learned from one person's
// judgement about one codebase is not evidence about anyone else's.

import { appendFileSync, readFileSync, existsSync, openSync, writeSync, fsyncSync, closeSync } from "node:fs";
import { join } from "node:path";
import { createHmac, timingSafeEqual } from "node:crypto";

/** Write every byte, or throw. See the same helper in `log.js` for why. */
function writeAllSync(fd, text) {
  const buf = Buffer.from(text, "utf8");
  let off = 0;
  while (off < buf.length) {
    let n;
    try {
      n = writeSync(fd, buf, off, buf.length - off);
    } catch (err) {
      if (err && err.code === "EAGAIN") continue;
      err.message = `${err.message} (after ${off} of ${buf.length} bytes)`;
      throw err;
    }
    if (!(n > 0)) {
      throw new Error(
        `short write made no progress: ${off} of ${buf.length} bytes written — refusing to fsync a torn record`,
      );
    }
    off += n;
  }
  return off;
}


/**
 * Every entry is sealed with the mission secret.
 *
 * `author: "human"` used to be a field anyone could write. Three lines appended
 * to this file by any process — or committed by anyone, since it was not even
 * ignored — turned the Twin's answer from `abstain` into `approve`, citing the
 * forgery as its evidence. A claim of human authority that anything can assert
 * is not evidence of anything.
 */
const seal = (secret, e) =>
  createHmac("sha256", secret).update(`${e.ts}|${e.missionId}|${e.seq}|${e.classKey}|${e.choice}`).digest("hex").slice(0, 32);

function sealedOk(secret, e) {
  if (typeof e.mac !== "string") return false;
  const a = Buffer.from(e.mac), b = Buffer.from(seal(secret, e));
  return a.length === b.length && timingSafeEqual(a, b);
}

export const STORE = ".stwin-precedents.jsonl";

export function storePath(repo) { return join(repo, STORE); }

/**
 * Record one human decision as durable precedent.
 * Only ever called for `author === "human"` — a Twin decision is not evidence
 * for the next Twin decision, and a deadline default is not evidence at all.
 */
export function remember(repo, entry, secret = null) {
  const e = {
    ts: entry.ts || new Date().toISOString(),
    missionId: entry.missionId, seq: entry.seq,
    classKey: entry.classKey, choice: entry.choice, author: "human",
  };
  if (secret) e.mac = seal(secret, e);
  const line = JSON.stringify(e) + "\n";
  const fd = openSync(storePath(repo), "a");
  // Write every byte or throw: `writeSync` can return a short count with no
  // error, and a line left without its terminator is silently merged with the
  // NEXT entry on the following append — so one short write destroys two
  // records, and `recall()` reports neither. This store is what flips the Twin
  // from abstain to act, so a lost entry changes runtime behaviour.
  try { writeAllSync(fd, line); fsyncSync(fd); } finally { closeSync(fd); }
}

/**
 * Every remembered decision, oldest first. A malformed line is skipped rather
 * than fatal: this file is advisory evidence, and losing one line must never
 * stop a mission.
 * @returns {Array<{ts:string, missionId:string, seq:number, classKey:string, choice:string}>}
 */
export function recall(repo, secret = null) {
  const f = storePath(repo);
  if (!existsSync(f)) return [];
  const out = [];
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }   // advisory: skip — counted by unreadable()
    // Unsealed or badly sealed entries are not evidence. When no secret is
    // available the store is read as unverified and therefore ignored, rather
    // than trusted by default.
    if (!secret || !sealedOk(secret, e)) continue;
    out.push(e);
  }
  return out;
}

/**
 * Lines that do not parse at all — distinct from `rejected()`, which counts
 * entries that parse but are not admissible.
 *
 * A torn write leaves a line with no terminator, so the NEXT `remember()` lands
 * on the same physical line and BOTH entries become one unparseable line, gone
 * without a word. This store is what flips the Twin from abstain to act, so
 * "the Twin had no precedent" and "the Twin's precedent was eaten by a short
 * write" must not look identical to a reader.
 */
export function unreadable(repo) {
  const f = storePath(repo);
  if (!existsSync(f)) return 0;
  let n = 0;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { JSON.parse(line); } catch { n += 1; }
  }
  return n;
}

/** Entries present but not admissible — surfaced so a forged or unsealed store
 *  is visible rather than silently empty. */
export function rejected(repo, secret = null) {
  const f = storePath(repo);
  if (!existsSync(f)) return 0;
  let n = 0;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { n++; continue; }
    if (!secret || !sealedOk(secret, e)) n++;
  }
  return n;
}

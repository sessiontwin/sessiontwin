/**
 * RFC 6962 Merkle tree — the structure Certificate Transparency runs on.
 *
 * Everything here is Web Crypto only, so this exact file runs unchanged in
 * three places: the Base44 backend function, Node, and the judge's browser.
 * That is the point. A verifier that ships with the server it is checking is
 * decoration; the browser must be able to reach the same verdict without
 * trusting anything the server said.
 *
 * Why a tree and not the flat hash chain it replaces:
 *
 *   chain  — "nothing was altered", provable only by re-reading every event
 *   tree   — inclusion:   "event #47 is in this log", in log2(n) hashes
 *            consistency: "today's log is an append-only extension of
 *                          yesterday's" — the property that catches a rewrite
 *
 * The 0x00 / 0x01 prefixes are not decoration either. Without that domain
 * separation an internal node and a leaf can be made to collide, and an
 * attacker can present an interior node as if it were a logged event.
 */

const LEAF = 0x00;
const NODE = 0x01;

const enc = new TextEncoder();

/** @param {Uint8Array} bytes @returns {Promise<string>} sha256 hex */
async function sha256(bytes) {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** @param {string} hex @returns {Uint8Array} */
function unhex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** @param {...Uint8Array} parts */
function concat(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/**
 * Leaf hash: SHA256(0x00 || data). `data` is the canonical form of one event.
 * @param {string} data
 * @returns {Promise<string>}
 */
export function leafHash(data) {
  return sha256(concat(new Uint8Array([LEAF]), enc.encode(data)));
}

/**
 * Interior node: SHA256(0x01 || left || right), over the raw 32-byte digests.
 * @param {string} left hex @param {string} right hex
 * @returns {Promise<string>}
 */
export function nodeHash(left, right) {
  return sha256(concat(new Uint8Array([NODE]), unhex(left), unhex(right)));
}

/** Largest power of two strictly less than n. RFC 6962's `k`. */
function split(n) {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

/**
 * MTH — the Merkle Tree Hash of `leaves` (already leaf-hashed, hex).
 * @param {string[]} leaves
 * @returns {Promise<string>}
 */
export async function root(leaves) {
  if (leaves.length === 0) return sha256(new Uint8Array(0));
  if (leaves.length === 1) return leaves[0];
  const k = split(leaves.length);
  return nodeHash(await root(leaves.slice(0, k)), await root(leaves.slice(k)));
}

/**
 * PATH(m, D[n]) — the audit path proving `leaves[index]` is in the tree.
 * @param {string[]} leaves @param {number} index
 * @returns {Promise<string[]>}
 */
export async function inclusionProof(leaves, index) {
  if (index < 0 || index >= leaves.length) throw new RangeError(`index ${index} outside 0..${leaves.length - 1}`);
  if (leaves.length === 1) return [];
  const k = split(leaves.length);
  if (index < k) {
    return [...(await inclusionProof(leaves.slice(0, k), index)), await root(leaves.slice(k))];
  }
  return [...(await inclusionProof(leaves.slice(k), index - k)), await root(leaves.slice(0, k))];
}

/**
 * The independent side. Recomputes the root from one leaf and log2(n) sibling
 * hashes — it never sees the log, so a server that lies about the other events
 * cannot help itself here.
 *
 * @param {string} leaf   the leaf hash being proved
 * @param {number} index  its position
 * @param {number} size   total leaves at the time the proof was issued
 * @param {string[]} proof
 * @param {string} expectedRoot
 * @returns {Promise<boolean>}
 */
export async function verifyInclusion(leaf, index, size, proof, expectedRoot) {
  if (index >= size || size <= 0) return false;
  let fn = index, sn = size - 1, r = leaf;
  for (const p of proof) {
    // Running out of tree before running out of proof means the proof was
    // padded — the shape has to be checked, not just the final digest.
    if (sn === 0) return false;
    if ((fn & 1) === 1 || fn === sn) {
      r = await nodeHash(p, r);
      while ((fn & 1) === 0 && fn !== 0) { fn >>= 1; sn >>= 1; }
    } else {
      r = await nodeHash(r, p);
    }
    fn >>= 1; sn >>= 1;
  }
  return sn === 0 && r === expectedRoot;
}

/**
 * PROOF(m, D[n]) — proof that the tree of the first `m` leaves is a prefix of
 * the tree of all `n`. This is the one that catches history being rewritten:
 * a server can re-sign every event it wants, but it cannot produce a
 * consistency proof against a root somebody already wrote down.
 *
 * @param {string[]} leaves @param {number} m size of the earlier tree
 * @returns {Promise<string[]>}
 */
export async function consistencyProof(leaves, m) {
  const n = leaves.length;
  if (m < 0 || m > n) throw new RangeError(`m ${m} outside 0..${n}`);
  if (m === 0 || m === n) return [];
  return subproof(leaves, m, true);
}

async function subproof(leaves, m, b) {
  const n = leaves.length;
  if (m === n) return b ? [] : [await root(leaves)];
  const k = split(n);
  if (m <= k) {
    return [...(await subproof(leaves.slice(0, k), m, b)), await root(leaves.slice(k))];
  }
  return [...(await subproof(leaves.slice(k), m - k, false)), await root(leaves.slice(0, k))];
}

/**
 * @param {number} m earlier size @param {number} n current size
 * @param {string[]} proof @param {string} oldRoot @param {string} newRoot
 * @returns {Promise<boolean>}
 */
export async function verifyConsistency(m, n, proof, oldRoot, newRoot) {
  if (m > n || m < 0) return false;
  if (m === n) return proof.length === 0 && oldRoot === newRoot;
  if (m === 0) return proof.length === 0;

  let fn = m - 1, sn = n - 1;
  while ((fn & 1) === 1) { fn >>= 1; sn >>= 1; }

  let rest = proof, fr, sr;
  if (fn !== 0) {
    if (rest.length === 0) return false;
    fr = rest[0]; sr = rest[0]; rest = rest.slice(1);
  } else {
    fr = oldRoot; sr = oldRoot;
  }

  for (const c of rest) {
    if (sn === 0) return false;
    if ((fn & 1) === 1 || fn === sn) {
      fr = await nodeHash(c, fr);
      sr = await nodeHash(c, sr);
      while ((fn & 1) === 0 && fn !== 0) { fn >>= 1; sn >>= 1; }
    } else {
      sr = await nodeHash(sr, c);
    }
    fn >>= 1; sn >>= 1;
  }
  return sn === 0 && fr === oldRoot && sr === newRoot;
}

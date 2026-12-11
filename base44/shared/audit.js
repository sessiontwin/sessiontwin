/**
 * The verdict, as a pure function of the records.
 *
 * It lives here rather than inside the backend function for two reasons, and
 * both are load-bearing:
 *
 *   1. The browser runs this exact code against records it fetched itself. A
 *      verdict that only the server can compute is the server's opinion of the
 *      server.
 *   2. It can be tested. The three attacks below are proved against this
 *      function directly, with no backend, no network and no mocking of the
 *      thing under test.
 *
 * Four distinguishable outcomes, because "something is wrong" is the report
 * nobody acts on:
 *
 *   signature   — content altered by someone with write access, the backend
 *                 included. Only the key catches it.
 *   gap         — an event removed. Only the sequence catches it.
 *   consistency — history rewritten wholesale and re-signed. Only a checkpoint
 *                 someone already holds catches it.
 */
import { verify } from "./sign.js";
import { stepMessage, stepLeaf } from "./steps.js";
import { root, inclusionProof, consistencyProof } from "./merkle.js";

/**
 * @param {object[]} events      ordered by seq ascending
 * @param {object[]} identities  registered public keys
 * @param {object[]} checkpoints tree heads previously witnessed
 * @param {{proveSeq?: number|null}} [opts]
 */
export async function auditLedger(events, identities, checkpoints = [], { proveSeq = null } = {}) {
  const keys = new Map(identities.map((i) => [i.fingerprint, i.public_jwk]));
  const findings = [];
  const leaves = [];
  /** How many repeated positions we have walked past. See the seq check below. */
  let duplicates = 0;

  for (let i = 0; i < events.length; i++) {
    const e = events[i];

    /* A GAP AND A DUPLICATE ARE DIFFERENT ACCUSATIONS, and this said "gap" to
     * both. `appendStep` assigns `seq` by reading the current max and adding
     * one, with no lock — so two concurrent writers can both land on the same
     * number. That is a control-plane race, not tampering. But every later row
     * is then off by one against its index, so ONE duplicate fabricated a
     * "deleted" finding for every event after it, on a log nobody had touched.
     *
     * Crying tamper at an honest ledger is worse than saying nothing:
     * `canonical.js` makes that argument, and an auditor who has seen one false
     * "events were removed" stops believing the true one. So a repeated `seq`
     * is now named as what it is, and the index walk continues from the rows
     * that are actually there rather than reporting the shift as deletions. */
    if (i > 0 && e.seq === events[i - 1].seq) {
      duplicates++;
      findings.push({
        kind: "duplicate",
        seq: e.seq,
        detail: `two events share position ${e.seq} — concurrent appends, not a deletion. `
          + "The signatures below still stand or fall on their own.",
      });
    } else if (e.seq !== i - duplicates) {
      /* `i - duplicates`, not `i`: with N duplicates behind it every later row
       * sits N positions ahead of its own `seq`, and comparing against the raw
       * index would report the entire tail as deleted — the cry-wolf failure
       * the branch above exists to stop, moved one row later.
       *
       * Counted as we walk rather than rescanned per row. The first version of
       * this rescanned the prefix on every index mismatch, which is O(n²) from
       * the first duplicate onward — quadratic work introduced into the audit
       * path by the fix meant to make the audit trustworthy. */
      findings.push({ kind: "gap", seq: i, detail: `event ${i} is missing from the log` });
    }

    const jwk = keys.get(e.signer);
    if (!jwk) {
      findings.push({ kind: "signature", seq: e.seq, detail: `no registered key for signer ${e.signer}` });
    } else if (!(await verify(jwk, stepMessage(e), e.signature))) {
      findings.push({
        kind: "signature",
        seq: e.seq,
        detail: `event ${e.seq} does not verify under the key it names — its content changed after it was signed`,
      });
    }

    // Recomputed, never read from the record. A verifier that trusts the field
    // it is checking has stopped being one.
    leaves.push(await stepLeaf(e));
  }

  const treeRoot = await root(leaves);

  /* THE ANCHOR IS THE LARGEST ROOT ANYBODY WITNESSED — including one LARGER
   * than the log now is.
   *
   * This filter used to end `&& c.size <= leaves.length`, which discarded
   * exactly the checkpoint that proves the log SHRANK. A tail truncation leaves
   * every surviving signature valid and `seq` contiguous, so neither the
   * signature check nor the gap check can see it; the checkpoint was the only
   * witness, and it was the one thrown away. Measured before the fix: 100 signed
   * events, delete the last 50, keep the checkpoint at 100 — `ok: true,
   * findings: []`. The control (edit one middle event) correctly reported
   * `signature` + `consistency`, which is why this survived: the coverage
   * proved the EDIT case and deletion is a different attack.
   *
   * `checkpoint/entry.js` states the purpose this restores: "Only a root that
   * somebody already wrote down can contradict that."
   */
  /* EVERY WITNESSED ROOT IS CHECKED, NOT ONLY THE LARGEST.
   *
   * This took `.sort((a,b) => b.size - a.size)[0]` and threw the rest away, and
   * that made the whole checkpoint mechanism self-healing for an attacker:
   *
   *   1. Honest log of 5 events. Checkpoint C1 = {size:5, root:R5} is witnessed.
   *   2. Service-role rewrite of an event INSIDE that witnessed prefix.
   *   3. The log grows to 8. The next nightly run writes C2 = {size:8, root:R8'}
   *      — derived from the rewritten rows, because `checkpoint/entry.js`
   *      re-derives from whatever is there now.
   *   4. Audit anchors on C2, rebuilds 8 leaves from the same rewritten rows,
   *      and they match. `holds: true`, zero findings.
   *
   * C1 would have caught it and was discarded for being smaller. One nightly
   * cycle laundered a rewrite — defeating exactly what `checkpoint/entry.js`
   * promises: "Only a root that somebody already wrote down can contradict
   * that." A root you decline to read cannot contradict anything.
   *
   * So: check every root that fits inside the log, report the EARLIEST one that
   * breaks (the earliest break bounds where the rewrite began), and keep the
   * largest for the truncation branch, which is a different question — that one
   * asks whether the log has shrunk below something already witnessed.
   */
  const witnessed = [...checkpoints]
    .filter((c) => Number(c?.size) > 0 && typeof c?.root === "string")
    .sort((a, b) => a.size - b.size);
  const largest = witnessed.length ? witnessed[witnessed.length - 1] : null;

  let anchor = largest;
  if (largest && largest.size <= leaves.length) {
    /* Find the earliest witnessed root the log no longer extends. Anchoring on
     * it rather than on the largest means `consistency.anchor_size` points at
     * the edge of the damage instead of at the far end of the log. */
    for (const c of witnessed) {
      if (c.size > leaves.length) break;
      const rebuilt = await root(leaves.slice(0, c.size));
      if (rebuilt !== c.root) { anchor = c; break; }
      anchor = largest;
    }
  }

  let consistency = null;
  if (anchor && anchor.size > leaves.length) {
    /* The log is SHORTER than a root already witnessed. There is no honest way
     * to reach this state: an append-only log never shrinks. Reported at the
     * first position that is now missing, so `first_break` points at the edge
     * of the hole rather than at the end of what survived. */
    consistency = {
      anchor_size: anchor.size,
      anchor_root: anchor.root,
      // Nothing can be rebuilt — the leaves are gone. Null, not the root of the
      // shorter log, which would be an answer to a different question.
      rebuilt_root: null,
      holds: false,
      truncated: true,
      proof: null,
    };
    findings.push({
      kind: "consistency",
      seq: leaves.length,
      detail: `the log holds ${leaves.length} events but a root was witnessed at size ${anchor.size} — `
        + `${anchor.size - leaves.length} event(s) were deleted. An append-only log does not shrink.`,
    });
  } else if (anchor) {
    const rebuilt = await root(leaves.slice(0, anchor.size));
    const holds = rebuilt === anchor.root;
    consistency = {
      anchor_size: anchor.size,
      anchor_root: anchor.root,
      rebuilt_root: rebuilt,
      holds,
      truncated: false,
      proof: await consistencyProof(leaves, anchor.size),
    };
    if (!holds) {
      findings.push({
        kind: "consistency",
        seq: anchor.size - 1,
        detail: `the log no longer extends the root witnessed at size ${anchor.size} — this is a rewrite, not an append`,
      });
    }
  }

  let proof = null;
  if (proveSeq !== null && proveSeq >= 0 && proveSeq < leaves.length) {
    proof = {
      seq: proveSeq,
      leaf: leaves[proveSeq],
      size: leaves.length,
      path: await inclusionProof(leaves, proveSeq),
    };
  }

  return {
    ok: findings.length === 0,
    size: leaves.length,
    root: treeRoot,
    first_break: findings.length ? [...findings].sort((a, b) => a.seq - b.seq)[0] : null,
    findings,
    /* Whether a witness existed AT ALL, said out loud.
     *
     * With no checkpoint the append-only property is not proven — it is
     * UNKNOWN, and the signature and gap checks alone cannot establish it. That
     * used to be indistinguishable from a proven one: both returned
     * `ok: true, findings: [], consistency: null`, so deleting every Checkpoint
     * row silently downgraded the strongest claim this function makes. It is
     * NOT a finding — a young ledger legitimately has no checkpoint yet, and a
     * verdict that fails every fresh mission is a verdict nobody reads — but a
     * caller that renders `ok` as "append-only proven" must read this first. */
    anchored: Boolean(anchor),
    consistency,
    proof,
  };
}

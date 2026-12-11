/**
 * Bind a CLI close to the local ledger head — or refuse to call it verified.
 *
 * A close used to be believed on its own word. `{"passed":true,"status":
 * "completed"}` with a three-field snapshot satisfied every check on the report
 * path, and `Verdict.create` then wrote `passed: true, verifier: "cli://local"`,
 * which the OS renders as verified. Every "verified" in the product was
 * therefore a claim by whoever held the workspace token — the real 2026-08-09
 * runs and a hand-typed JSON body were indistinguishable, in the protocol,
 * forever.
 *
 * WHAT THIS PROVES: the verdict cites a specific chain — a head hash, a
 * sequence, a length, and the client's own re-hash of every event in it. A
 * fabricated completion must now fabricate a chain as well, and the chain it
 * fabricates is recorded, so it can be re-read against the machine afterwards
 * and disagreed with.
 *
 * WHAT THIS DOES NOT PROVE: that the client is honest. Everything in the head
 * was computed on the reporting machine. `head_hmac` is signed with a key only
 * that Runtime holds; this module cannot check it and must never present it as
 * if it had. This is NOT remote attestation. It closes "a verdict with no
 * evidence behind it at all", not "a verdict from a machine that lies".
 *
 * The states are three, and they are not interchangeable:
 *   bound    — a well-formed head that agrees with itself and with the snapshot
 *   absent   — no head at all: an older runtime, or a fabrication
 *   invalid  — a head that contradicts itself, or two heads that disagree
 *
 * OPEN, not verified: a locally-started CLI mission (not machine_queue) may
 * still close without a head. That path is recorded UNBOUND. Company OS must
 * not render it as verified — see `missionConfidence` and the report close
 * titles. Do not describe that path as verified.
 */

export const LEDGER_BINDING_CHECK_ID = "ledger-binding";

const ABSENT_MACHINE_QUEUE =
  "local ledger head required to complete a machine_queue mission —"
  + " this close cites no chain, so nothing distinguishes it from a report"
  + " nobody's runtime produced. Upgrade the reporting runtime (stwin"
  + " report --json must emit citations.local_head).";

/** Do two heads name the same chain? Compared on the identifying fields only. */
export function headsDisagree(a, b) {
  return a.hash !== b.hash || a.seq !== b.seq || a.chain_length !== b.chain_length;
}

function snapshotHead(snap) {
  const inSnap = snap && typeof snap === "object" && snap.citations
    && typeof snap.citations === "object" && snap.citations.local_head;
  return inSnap && typeof inSnap === "object" ? inSnap : null;
}

/**
 * The snapshot's own counts must describe the same chain as the head it cites.
 *
 * `citations.ledger_events` and `citations.last_seq` are integers a caller can
 * type. They are not evidence. They become a finding when they disagree with
 * the head sitting next to them — a forged snapshot that borrowed a head from
 * somewhere else, or a producer that counted a different log than it hashed.
 *
 * Absent integers are not a disagreement: an older snapshot may omit them.
 *
 * @returns {string|null} reason, or null if the snapshot agrees (or is silent)
 */
export function snapshotDisagreesWithHead(snap, head) {
  const c = snap?.citations;
  if (!c || typeof c !== "object" || !head) return null;
  if (Number.isInteger(c.ledger_events) && c.ledger_events !== head.chain_length) {
    return `runtime_snapshot.citations.ledger_events is ${c.ledger_events}`
      + ` but local_head.chain_length is ${head.chain_length}`;
  }
  if (Number.isInteger(c.last_seq) && c.last_seq !== head.seq) {
    return `runtime_snapshot.citations.last_seq is ${c.last_seq}`
      + ` but local_head.seq is ${head.seq}`;
  }
  return null;
}

/**
 * The one reader of the head on this request.
 *
 * A close may carry the head in two places — inside the runtime snapshot, where
 * the runtime put it, and at the top level, where `morning` hoists it. They are
 * the same object on the wire today. Two copies is one number that can be
 * recomputed into a different number, so they are not merged, not preferred,
 * not silently picked between: a disagreement is `invalid` and refuses.
 *
 * A snapshot that is present but does not cite a head cannot be bound by a
 * top-level `local_head` beside it. That is the forged-snapshot case: the
 * evidence blob does not name a chain, and a field next to it is not the
 * chain. `morning` hoists FROM the snapshot, so an honest close never hits this.
 *
 * @returns {{state: "bound"|"absent"|"invalid", head: object|null, reason: string|null}}
 */
export function readCloseHead(body) {
  const snap = body?.runtime_snapshot;
  const snapHead = snapshotHead(snap);
  const topHead = body?.local_head && typeof body.local_head === "object" ? body.local_head : null;
  const hasSnapshot = snap && typeof snap === "object";

  if (snapHead && topHead && headsDisagree(snapHead, topHead)) {
    return {
      state: "invalid",
      head: null,
      reason: "this close carries two different ledger heads —"
        + ` runtime_snapshot.citations.local_head is ${String(snapHead.hash).slice(0, 12)}…`
        + ` at seq ${snapHead.seq}, local_head is ${String(topHead.hash).slice(0, 12)}…`
        + ` at seq ${topHead.seq}. One run has one head.`,
    };
  }

  if (hasSnapshot && topHead && !snapHead) {
    return {
      state: "invalid",
      head: null,
      reason: "this close claims a local_head the runtime_snapshot does not cite —"
        + " a snapshot that cannot name its chain is not bound by a field beside it",
    };
  }

  const head = snapHead || topHead;
  if (!head) {
    return { state: "absent", head: null, reason: "this close cites no local ledger head" };
  }

  const bad = (reason) => ({ state: "invalid", head: null, reason });
  if (typeof head.hash !== "string" || !/^[0-9a-f]{64}$/.test(head.hash)) {
    return bad("local_head.hash is not a 64-character ledger chain hash");
  }
  if (!Number.isInteger(head.seq) || head.seq < 1) {
    return bad("local_head.seq is not a ledger sequence number (1-based)");
  }
  if (!Number.isInteger(head.chain_length) || head.chain_length < 1) {
    return bad("local_head.chain_length is not a count of chained events");
  }
  // A stwin chain is 1-based and contiguous — `verifyChain` refuses a gap — so
  // the head's seq IS the number of events. A head where they differ describes
  // no ledger that could exist.
  if (head.seq !== head.chain_length) {
    return bad(`local_head.seq ${head.seq} and local_head.chain_length ${head.chain_length}`
      + " describe different chains — a stwin ledger is 1-based and contiguous");
  }
  // The client's own verification of the chain it is citing. Anything other than
  // an explicit pass is not a pass: `false` is a client that checked and failed,
  // and missing is a client that never checked. Neither may close as completed.
  if (head.chain_ok !== true) {
    return bad(head.chain_ok === false
      ? `local_head.chain_ok is false (${head.chain_reason || "no reason given"})`
        + " — the reporting runtime could not verify its own chain"
      : "local_head.chain_ok is not true — the reporting runtime did not verify the chain it cites");
  }

  const counts = snapshotDisagreesWithHead(snap, head);
  if (counts) return bad(counts);

  return { state: "bound", head, reason: null };
}

/**
 * Whether a completed close may proceed, given the head we just read.
 *
 * Invalid heads are refused on EVERY completed CLI close — a broken producer
 * or a forgery, never a default.
 *
 * A machine_queue completion MUST cite a bound head. That is the path where
 * the cloud dispatched the work and a lease-token holder reports back, so it
 * is the path where "verified" is a claim about someone else's machine.
 *
 * OPEN, not verified: locally-started CLI missions are not refused here. Rows
 * and running machines predate the binding. They are recorded UNBOUND on the
 * verdict. Company OS must not render that as verified.
 *
 * @returns {{error: string, ledger_binding: string}|null}
 */
export function completedCloseBindingError({ status, machineQueue, headRead }) {
  if (status !== "completed") return null;
  if (headRead?.state === "invalid") {
    return {
      error: `local ledger head is not usable: ${headRead.reason}`,
      ledger_binding: "invalid",
    };
  }
  if (machineQueue && headRead?.state !== "bound") {
    return {
      error: ABSENT_MACHINE_QUEUE,
      ledger_binding: "absent",
    };
  }
  return null;
}

/**
 * The binding, as a check on the Verdict.
 *
 * It rides in `results` because that is the field the Verdict schema declares
 * for "per check, with the observable that decided it", and Base44 drops
 * undeclared fields silently — a binding written to a field nobody declared
 * would read back `undefined` forever.
 *
 * `passed: false` here never makes a mission fail. It says one thing only: this
 * verdict is not tied to a chain. A reader that treats a `ledger-binding` row of
 * `passed:false` as equivalent to a bound one is showing an unverifiable claim
 * as verified.
 */
export function ledgerBindingResult(read) {
  const bound = read.state === "bound";
  const keyed = bound
    ? (read.head.keyed === true ? "keyed head"
      : read.head.keyed === false ? "unkeyed head"
      : "head signature unknown")
    : null;
  return {
    id: LEDGER_BINDING_CHECK_ID,
    passed: bound,
    expected: "a local ledger head — chain hash, sequence and length — from the run's own hash chain",
    actual: bound
      ? `${read.head.hash} · seq ${read.head.seq} · ${read.head.chain_length} events · ${keyed}`
      : `UNBOUND — ${read.reason || "no ledger head"}`,
  };
}

/**
 * Client-supplied results may not carry the binding check.
 *
 * Without this strip, the hole moves: a caller posts its own
 * `{"id":"ledger-binding","passed":true}` and the verdict shows a binding
 * nothing bound. The server's row is the only one.
 */
export function stripClientBinding(results) {
  return results.filter((r) => String(r?.id || "") !== LEDGER_BINDING_CHECK_ID);
}

/**
 * THREE HOLES IN THE THINGS THIS PRODUCT SAYS IT CAN PROVE.
 *
 * Every one of them was found by audit, reproduced here first as a failing
 * case, and each is the same shape: a check that answers a slightly different
 * question from the one it appears to answer.
 *
 *   1. A REWRITE LAUNDERED BY THE NEXT NIGHTLY RUN. `auditLedger` anchored on
 *      the LARGEST witnessed root and discarded the rest. Rewrite an event
 *      inside a witnessed prefix, let the log grow, and the next checkpoint —
 *      derived from the rewritten rows — becomes the anchor. Clean bill of
 *      health. The smaller root that would have caught it was thrown away for
 *      being smaller.
 *
 *   2. AN HONEST LEDGER REPORTED AS TAMPERED. `appendStep` assigns `seq` by
 *      reading the max and adding one, with no lock. Two concurrent writers
 *      land on the same number, and `e.seq !== i` then fabricated a "deleted"
 *      finding for every row after it. `canonical.js` makes the argument this
 *      violates: an auditor who has seen one false alarm stops believing the
 *      true one.
 *
 *   3. A SELF-VERIFIED VERDICT. `Verdict.json` says executor and verifier being
 *      equal makes a verdict void. The CLI close path hardcoded
 *      `verifier: "cli://local"` and took `executor` from the request body,
 *      unvalidated, comparing nothing.
 *
 * Each test below has a NEGATIVE CONTROL beside it, because "the audit reports
 * a problem" is satisfied by an audit that reports problems always.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { auditLedger } from "../base44/shared/audit.js";
import { stepMessage, stepLeaf } from "../base44/shared/steps.js";
import { root } from "../base44/shared/merkle.js";
import {
  resolveMachineExecutor,
  verdictExecutorIsIndependent,
  CLI_VERIFIER_URI,
} from "../base44/shared/execution-environment.js";
import { normalizeFullName } from "../base44/shared/git-remote.js";
import { isRepoAllowed } from "../base44/shared/github-allow.js";

/* ── a real signed ledger ──────────────────────────────────────────────────── */

async function identity() {
  const pair = await webcrypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"],
  );
  const jwk = await webcrypto.subtle.exportKey("jwk", pair.publicKey);
  const fingerprint = "test-signer";
  return { fingerprint, public_jwk: jwk, privateKey: pair.privateKey };
}

async function signStep(id, step) {
  const bytes = new TextEncoder().encode(stepMessage(step));
  const sig = await webcrypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, id.privateKey, bytes,
  );
  return {
    ...step,
    signer: id.fingerprint,
    signature: btoa(String.fromCharCode(...new Uint8Array(sig))),
  };
}

/** N honestly-signed, contiguously-sequenced events. */
async function honestLog(id, n) {
  const out = [];
  for (let seq = 0; seq < n; seq++) {
    out.push(await signStep(id, {
      seq,
      mission_id: "m-1",
      kind: "note",
      title: `event ${seq}`,
      detail: `honest work ${seq}`,
      state: "done",
      payload: {},
      resolves_seq: null,
    }));
  }
  return out;
}

const checkpointOver = async (events) => ({
  size: events.length,
  root: await root(events.map(stepLeaf)),
});

/* ── 1. the laundered rewrite ──────────────────────────────────────────────── */

describe("a rewrite inside a witnessed prefix is not laundered by a newer checkpoint", () => {
  it("catches it, and names the EARLIEST root the log stopped extending", async () => {
    const id = await identity();
    const events = await honestLog(id, 5);
    const c1 = await checkpointOver(events);          // witnessed at size 5

    // The rewrite: event 2's detail is changed and RE-SIGNED, so every
    // signature still verifies. Only the tree can see it.
    const rewritten = [...events];
    rewritten[2] = await signStep(id, { ...events[2], detail: "quietly changed" });

    // The log then grows honestly, and the next nightly checkpoint is derived
    // from the rewritten rows.
    for (let seq = 5; seq < 8; seq++) {
      rewritten.push(await signStep(id, {
        seq, mission_id: "m-1", kind: "note", title: `event ${seq}`,
        detail: "later work", state: "done", payload: {}, resolves_seq: null,
      }));
    }
    const c2 = await checkpointOver(rewritten);       // witnessed at size 8, over the rewrite

    const out = await auditLedger(rewritten, [id], [c1, c2]);

    assert.equal(out.ok, false, "a rewrite inside a witnessed prefix passed the audit");
    assert.ok(
      out.findings.some((f) => f.kind === "consistency"),
      `no consistency finding: ${JSON.stringify(out.findings)}`,
    );
    // The EARLIEST broken root, not the largest — it bounds where the damage began.
    assert.equal(out.consistency.anchor_size, 5);
    assert.equal(out.consistency.holds, false);
    // Every signature verifies. This is the whole point: signatures alone cannot
    // see a re-signed rewrite, and the tree is what does.
    assert.equal(out.findings.some((f) => f.kind === "signature"), false);
  });

  it("NEGATIVE CONTROL — an honest log that grew is still clean against both roots", async () => {
    const id = await identity();
    const events = await honestLog(id, 5);
    const c1 = await checkpointOver(events);
    const grown = [...events];
    for (let seq = 5; seq < 8; seq++) {
      grown.push(await signStep(id, {
        seq, mission_id: "m-1", kind: "note", title: `event ${seq}`,
        detail: "later work", state: "done", payload: {}, resolves_seq: null,
      }));
    }
    const c2 = await checkpointOver(grown);

    const out = await auditLedger(grown, [id], [c1, c2]);
    assert.equal(out.ok, true, JSON.stringify(out.findings));
    assert.equal(out.consistency.holds, true);
    // Anchored on the largest, because nothing broke.
    assert.equal(out.consistency.anchor_size, 8);
  });

  it("and truncation is still caught — the other question the anchor answers", async () => {
    const id = await identity();
    const events = await honestLog(id, 5);
    const c1 = await checkpointOver(events);
    const truncated = events.slice(0, 3);

    const out = await auditLedger(truncated, [id], [c1]);
    assert.equal(out.ok, false);
    assert.equal(out.consistency.truncated, true);
    assert.equal(out.consistency.anchor_size, 5);
  });
});

/* ── 2. the false alarm ────────────────────────────────────────────────────── */

describe("two concurrent appends are named a duplicate, not a deletion", () => {
  it("one duplicate does not fabricate a deletion for every row after it", async () => {
    const id = await identity();
    const events = await honestLog(id, 5);
    // The race: a second writer read max=1 and also wrote seq 2.
    const raced = [
      ...events.slice(0, 3),
      await signStep(id, {
        seq: 2, mission_id: "m-1", kind: "note", title: "racer",
        detail: "written by a second tick", state: "done", payload: {}, resolves_seq: null,
      }),
      ...events.slice(3),
    ];

    const out = await auditLedger(raced, [id], []);

    const dupes = out.findings.filter((f) => f.kind === "duplicate");
    const gaps = out.findings.filter((f) => f.kind === "gap");
    assert.equal(dupes.length, 1, `expected one duplicate: ${JSON.stringify(out.findings)}`);
    assert.equal(dupes[0].seq, 2);
    assert.deepEqual(gaps, [], "an honest ledger was accused of having events deleted");
    assert.match(dupes[0].detail, /not a deletion/);
  });

  it("several duplicates do not accumulate into phantom gaps", async () => {
    /* The index shift COMPOUNDS: with N duplicates behind it, every later row
     * sits N positions ahead of its own seq. The first version of this fix
     * worked that out by rescanning the prefix on every mismatch — O(n^2) from
     * the first duplicate onward, i.e. quadratic work added to the audit path
     * by the fix meant to make the audit trustworthy. It is a running counter
     * now, and this is the case that tells the two apart. */
    const id = await identity();
    const raced = [];
    for (const seq of [0, 1, 1, 2, 2, 3]) {
      raced.push(await signStep(id, {
        seq, mission_id: "m-1", kind: "note", title: `event ${seq}`,
        detail: "x", state: "done", payload: {}, resolves_seq: null,
      }));
    }
    const out = await auditLedger(raced, [id], []);
    assert.equal(out.findings.filter((f) => f.kind === "duplicate").length, 2);
    assert.deepEqual(out.findings.filter((f) => f.kind === "gap"), []);
  });

  it("and a REAL deletion after a duplicate is still caught — the counter does not blind it", async () => {
    const id = await identity();
    const mixed = [];
    for (const seq of [0, 1, 1, 2, 4]) {   // duplicate at 1, then 3 is missing
      mixed.push(await signStep(id, {
        seq, mission_id: "m-1", kind: "note", title: `event ${seq}`,
        detail: "x", state: "done", payload: {}, resolves_seq: null,
      }));
    }
    const out = await auditLedger(mixed, [id], []);
    assert.equal(out.findings.filter((f) => f.kind === "duplicate").length, 1);
    assert.equal(
      out.findings.filter((f) => f.kind === "gap").length, 1,
      "a deletion hid behind a duplicate",
    );
  });

  it("NEGATIVE CONTROL — a real deletion is still reported as a gap", async () => {
    const id = await identity();
    const events = await honestLog(id, 5);
    const missing = [events[0], events[1], events[3], events[4]]; // seq 2 removed

    const out = await auditLedger(missing, [id], []);
    assert.equal(out.ok, false);
    assert.ok(
      out.findings.some((f) => f.kind === "gap"),
      `a deleted event was not reported as a gap: ${JSON.stringify(out.findings)}`,
    );
    assert.equal(out.findings.some((f) => f.kind === "duplicate"), false);
  });
});

/* ── 3. the self-verified verdict ──────────────────────────────────────────── */

describe("a worker cannot wear the verifier's name", () => {
  it("the close refuses an executor equal to the verifier", () => {
    for (const spelling of ["cli://local", "CLI://Local", "  cli://local  "]) {
      const out = verdictExecutorIsIndependent(spelling);
      assert.equal(out.ok, false, `${spelling} was accepted as an independent executor`);
      assert.match(out.error, /verifier/);
      assert.ok(out.blocked?.do, "a refusal with no way out");
    }
  });

  it("but ALLOWS a close that names no executor — that is a different failure with its own name", () => {
    /* The first version of this guard refused silence too, and the existing
     * suite caught it inside a minute: a mission started locally by `stwin`
     * carries no executor and its client sends none, so refusing silence broke
     * a working path on machines that cannot be upgraded from here.
     *
     * It is also the wrong distinction. Unattributed and self-verified are
     * different failures. The first already has a treatment — the verdict is
     * recorded UNBOUND and rendered as one with a named gap in its evidence.
     * The second had none, and is the hole. */
    for (const empty of [null, undefined, "", "   "]) {
      const out = verdictExecutorIsIndependent(empty);
      assert.equal(out.ok, true);
      assert.equal(out.attributed, false, "silence was reported as an attributed executor");
    }
    assert.equal(verdictExecutorIsIndependent("cli://cursor").attributed, true);
  });

  it("NEGATIVE CONTROL — a real tool passes, including one nobody here has heard of", () => {
    // Deliberately not an allowlist: the invariant is "not the verifier", not
    // "a tool we know", and a customer's own tool must not be refused for a
    // reason unrelated to independence.
    for (const real of ["cli://claude-code", "cli://cursor", "cli://some-tool-invented-tomorrow"]) {
      assert.equal(verdictExecutorIsIndependent(real).ok, true, real);
    }
  });

  it("the enqueue path can no longer pin a mission to the verifier's name", () => {
    // `resolveMachineExecutor` prefixes any bare string with `cli://`, so
    // `executor: "local"` used to resolve to the verifier's own name.
    assert.notEqual(resolveMachineExecutor({ bodyExecutor: "local" }), CLI_VERIFIER_URI);
    assert.notEqual(resolveMachineExecutor({ bodyExecutor: "cli://local" }), CLI_VERIFIER_URI);
    // It falls through to the next honest candidate rather than refusing.
    assert.equal(
      resolveMachineExecutor({ bodyExecutor: "cli://local", agentExecutorUri: "cli://cursor" }),
      "cli://cursor",
    );
    // NEGATIVE CONTROL: an ordinary override still wins.
    assert.equal(resolveMachineExecutor({ bodyExecutor: "codex" }), "cli://codex");
  });
});

/* ── 4. the repo name that was truncated instead of rejected ───────────────── */

describe("a repository name is rejected, never truncated into one that passes", () => {
  it("a traversal no longer normalises onto an allowlisted name", () => {
    // `split("/", 2)` kept the first two segments and discarded the rest, so
    // the allowlist compared "acme/allowed" while the caller kept the original
    // and interpolated it into an api.github.com URL, where `URL` resolved the
    // dot segments onto somebody else's private repository.
    assert.equal(normalizeFullName("acme/allowed/../../victim/x"), null);
    assert.equal(normalizeFullName("../user"), null);
    assert.equal(normalizeFullName("a/b/c/d"), null);
    assert.equal(normalizeFullName("./."), null);
    assert.equal(normalizeFullName("acme/allowed/../../../orgs/victim/repos"), null);
  });

  it("and the allowlist therefore refuses it", () => {
    const prev = process.env.GITHUB_ALLOWED_REPOS;
    process.env.GITHUB_ALLOWED_REPOS = "acme/allowed";
    try {
      assert.equal(isRepoAllowed("acme/allowed/../../victim/x"), false);
      // NEGATIVE CONTROL — without this the test above passes against a
      // normaliser that rejects everything.
      assert.equal(isRepoAllowed("acme/allowed"), true);
      assert.equal(isRepoAllowed("acme/allowed.git"), true);
    } finally {
      if (prev === undefined) delete process.env.GITHUB_ALLOWED_REPOS;
      else process.env.GITHUB_ALLOWED_REPOS = prev;
    }
  });

  it("NEGATIVE CONTROL — ordinary names still normalise", () => {
    assert.equal(normalizeFullName("Acme/Repo"), "acme/repo");
    assert.equal(normalizeFullName("acme/repo.git"), "acme/repo");
    assert.equal(normalizeFullName("my-org/my_repo.v2"), "my-org/my_repo.v2");
  });
});

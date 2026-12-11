/**
 * N3 — fail-closed verify gates (unwired).
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const gate = await import(
  pathToFileURL(join(ROOT, "functions/_shared/verify-gate.ts")).href
);
const dw = await import(
  pathToFileURL(join(ROOT, "functions/_shared/done-when.ts")).href
);

function signedHead(over = {}) {
  return {
    schema: "stwin.ledger.head.v1",
    hash: "3f".repeat(32),
    seq: 24,
    chain_length: 24,
    chain_ok: true,
    chain_reason: null,
    keyed: true,
    head_hmac: "ab".repeat(32),
    ...over,
  };
}

describe("rejectFreeFormDoneWhen", () => {
  it("rejects free-form “tests pass I swear”", () => {
    const out = gate.rejectFreeFormDoneWhen("tests pass I swear");
    assert.equal(out.ok, false);
    assert.equal(out.reason, "free_form");
    assert.match(out.error, /done_when must name a verifier/);
    assert.deepEqual(out.accepted, dw.DONE_WHEN_VERIFIER_NAMES);
  });

  it("accepts a known predicate", () => {
    const byName = gate.rejectFreeFormDoneWhen("npm-test");
    assert.equal(byName.ok, true);
    assert.equal(byName.verifier, "npm-test");
    assert.equal(byName.command, "npm test");

    const byAlias = gate.rejectFreeFormDoneWhen("pytest -q");
    assert.equal(byAlias.ok, true);
    assert.equal(byAlias.verifier, "pytest");
  });

  it("fails closed on absent done_when", () => {
    for (const empty of [null, undefined, "", "   "]) {
      const out = gate.rejectFreeFormDoneWhen(empty);
      assert.equal(out.ok, false, JSON.stringify(empty));
      assert.equal(out.reason, "absent");
    }
  });
});

describe("rejectUnsignedHead", () => {
  it("rejects an unsigned / missing head", () => {
    const missing = gate.rejectUnsignedHead(null);
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, "missing");
    assert.match(missing.error, /ledger head required/);

    const unsigned = gate.rejectUnsignedHead({
      schema: "stwin.ledger.head.v1",
      hash: "3f".repeat(32),
      seq: 1,
      chain_length: 1,
      chain_ok: true,
      keyed: false,
    });
    assert.equal(unsigned.ok, false);
    assert.equal(unsigned.reason, "unsigned");
    assert.match(unsigned.error, /unsigned/);
  });

  it("accepts a keyed head with hmac", () => {
    const out = gate.rejectUnsignedHead(signedHead());
    assert.equal(out.ok, true);
    assert.equal(out.head.keyed, true);
    assert.equal(out.head.hash, "3f".repeat(32));
  });
});

describe("closeClaimGate", () => {
  it("allows a worker status-only close", () => {
    assert.equal(gate.closeClaimGate({}).ok, true);
    assert.equal(gate.closeClaimGate({ verified: false }).ok, true);
  });

  it("refuses verified:true without a keyed head", () => {
    const out = gate.closeClaimGate({ verified: true });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "missing");
    assert.equal(out.verified, undefined);
  });

  it("refuses PASS / bound without a head", () => {
    assert.equal(gate.closeClaimGate({ verdict: "PASS" }).ok, false);
    assert.equal(gate.closeClaimGate({ bound: true }).ok, false);
  });

  it("refuses a free-form done_when on close", () => {
    const out = gate.closeClaimGate({ done_when: "rm -rf /" });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "free_form");
  });

  it("accepts a keyed head when the caller cites one", () => {
    const out = gate.closeClaimGate({ verified: true, local_head: signedHead() });
    assert.equal(out.ok, true);
  });
});

/**
 * 2026-08-31 audit — three strings that read as "PASS" to a human and used to
 * read as nothing to `closeClaimGate`, which meant the signed-head requirement
 * they should have tripped never ran (`ok: true`, unconditionally). Written as
 * `\uXXXX` escapes, not pasted as literal invisible/fullwidth characters, so
 * this file's own bytes stay legible in a diff.
 */
describe("closeClaimGate reads PASS through invisible and fullwidth forms (2026-08-31 audit)", () => {
  // Built from code points rather than pasted as literal characters, so the
  // bytes of this source file stay legible — a zero-width space or a soft
  // hyphen pasted directly into a diff is invisible to the reviewer reading it.
  const ZWSP = String.fromCodePoint(0x200b);
  const SHY = String.fromCodePoint(0x00ad);
  const FULLWIDTH_PASS = ["P", "A", "S", "S"]
    .map((c) => String.fromCodePoint(0xff00 + c.charCodeAt(0) - 0x20))
    .join("");

  const disguisedPass = {
    "zero-width space, U+200B": `${ZWSP}PASS`,
    "soft hyphen, U+00AD": `P${SHY}ASS`,
    "fullwidth PASS, U+FF30 U+FF21 U+FF33 U+FF33": FULLWIDTH_PASS,
  };

  for (const [label, word] of Object.entries(disguisedPass)) {
    it(`${label} is read as a PASS claim and refused without a signed head`, () => {
      const out = gate.closeClaimGate({ verdict: word });
      assert.equal(out.ok, false,
        `"${word}" must trip the same claimsVerified branch a plain "PASS" does`);
      assert.equal(out.reason, "missing");
    });

    it(`${label} is accepted once a signed head is actually cited`, () => {
      // A guard that refuses everything is not a guard — pin the direction
      // that matters most: the disguised word is still read as PASS, and a
      // caller that actually cites a bound head still gets through.
      const out = gate.closeClaimGate({ verdict: word, local_head: signedHead() });
      assert.equal(out.ok, true);
    });
  }

  it("normalizeVerdictWord itself folds all three onto the plain ASCII word", () => {
    for (const word of Object.values(disguisedPass)) {
      assert.equal(gate.normalizeVerdictWord(word), "PASS");
    }
  });
});

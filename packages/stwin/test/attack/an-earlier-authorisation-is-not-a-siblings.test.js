// An earlier identical call's authorisation is not a sibling's — hook gap 4 of
// 2026-10-24, re-checked 2026-12-18.
//
// Two registrations of these hooks (a plugin copy and a project install) run in
// parallel on one payload, and the loser of the claim defers once it sees the
// winner's authorisation ("one tool call, governed once", `claimCall` in
// lib.mjs). A claim is honoured for CALL_CLAIM_FRESH_MS (15 s) and is cleared by
// the post-tool hook. When the user DENIES the allowed call, no PostToolUse
// fires, so the claim and the authorisation it points at stay behind. At the
// head of `main` on 2026-12-18, an identical call within those 15 seconds — a
// separate tool call, with its own `tool_use_id` — reached the other copy, which
// found that claim, found its authorisation, and deferred: exit 0, nothing
// proposed, one authorisation covering a call it was never given for.
//
// THE DISTINGUISHING OBSERVABLE (rule 4): the number of `effect propose` lines
// in the stub's log after the second call, and copy B's stderr —
//
//   reused     still 1 proposal, "deferring to it" on stderr, stdout `{}`
//   governed   2 proposals, B's own allow, no deferral
//
// The control pins the protocol's real purpose: the SAME tool_use_id reaching
// copy B is a sibling, and B still defers without proposing.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { anchored, allowed, plain } from "../helpers/anchored-hook.js";

const CALL = (m) => ({ file_path: join(m.d, "src", "f.txt"), content: "edited\n" });

describe("hook gap 4: a fresh claim from an earlier call does not stand in for this call", () => {
  test("A allows call t1, the user denies it, the identical call t2 reaches B: B governs t2 itself", () => {
    const m = anchored("stwin-claim-", { copies: ["a", "b"] });
    try {
      const first = m.preFrom("a", "Write", CALL(m), m.d, { toolUseId: "toolu_1" });
      assert.equal(first.status, 0, `harness failure — copy A refused t1: ${plain(first.stderr)}`);
      assert.ok(allowed(first), "harness failure — copy A did not allow t1");
      assert.equal(m.proposed(), 1, "harness failure — t1 was not proposed exactly once");
      // No post-tool: the call was denied after the allow, so nothing clears the claim.
      const second = m.preFrom("b", "Write", CALL(m), m.d, { toolUseId: "toolu_2" });
      assert.equal(second.status, 0, `copy B refused t2: ${plain(second.stderr)}`);
      assert.doesNotMatch(plain(second.stderr), /deferring/,
        "copy B deferred t2 to the authorisation copy A minted for t1 — one authorisation, two calls");
      assert.equal(m.proposed(), 2, `t2 was not proposed (calls ${JSON.stringify(m.calls())})`);
      assert.ok(allowed(second), "copy B proposed t2 but did not answer with its own allow");
    } finally { m.cleanup(); }
  });

  test("control: the SAME tool_use_id reaching B is a sibling, and B defers without proposing", () => {
    const m = anchored("stwin-claim-sib-", { copies: ["a", "b"] });
    try {
      const first = m.preFrom("a", "Write", CALL(m), m.d, { toolUseId: "toolu_1" });
      assert.ok(allowed(first), `harness failure — copy A did not allow: ${plain(first.stderr)}`);
      const sib = m.preFrom("b", "Write", CALL(m), m.d, { toolUseId: "toolu_1" });
      assert.equal(sib.status, 0, `copy B refused its sibling's call: ${plain(sib.stderr)}`);
      assert.match(plain(sib.stderr), /deferring/, "copy B did not defer to its sibling");
      assert.equal(sib.stdout.trim(), "{}", "a deferring copy must say nothing");
      assert.equal(m.proposed(), 1, "the call was governed twice");
    } finally { m.cleanup(); }
  });

  test("control: a payload with no tool_use_id keeps the time rule (the sibling still defers)", () => {
    const m = anchored("stwin-claim-noid-", { copies: ["a", "b"] });
    try {
      assert.ok(allowed(m.preFrom("a", "Write", CALL(m))), "harness failure — copy A did not allow");
      const sib = m.preFrom("b", "Write", CALL(m));
      assert.match(plain(sib.stderr), /deferring/, "without ids, a fresh claim from another copy is still a sibling");
      assert.equal(m.proposed(), 1);
    } finally { m.cleanup(); }
  });
});

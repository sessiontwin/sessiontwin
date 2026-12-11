// Spawn a process and insist it ran.
//
// Not a test file — `test/*.test.js` does not match it.
//
// A verification campaign was corrupted by the absence of this. Every assertion
// in `test/attack/secret-custody.test.js` was about a side effect the CLI leaves
// on disk, and nothing checked the CLI's exit status, so "the CLI never started"
// and "the CLI put the key in the wrong place" produced the same observable — an
// empty key store — and the test blamed the product. A sweep then found nineteen
// more spawn sites with the same shape, several of which report PASS when the
// program they run does not exist at all.
//
// The rule this encodes: a test that spawns a process must be able to tell a
// harness failure from a product failure, and must say which one it saw.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {object} [opts]                 passed to spawnSync
 * @param {{expect?: number, what?: string}} [about]
 *        `expect` is the exit code this command is supposed to give — not always
 *        0: `stwin effect propose` returns 4 when it queues a decision.
 * @returns {import("node:child_process").SpawnSyncReturns<string>}
 */
export function must(cmd, args, opts = {}, { expect = 0, what = null } = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  const label = what || `${cmd} ${args.slice(0, 2).join(" ")}`;

  assert.equal(r.error, undefined,
    `harness failure — \`${label}\` did not start: ${r.error?.message}`);
  assert.equal(r.status, expect,
    `harness failure, not a product failure — \`${label}\` exited ${r.status} (signal ${r.signal})\n` +
    `${(r.stderr || "").slice(0, 600)}`);
  return r;
}

/** The same, for a command whose failure is expected and inspected by the caller. */
export function ran(cmd, args, opts = {}, what = null) {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  assert.equal(r.error, undefined,
    `harness failure — \`${what || cmd}\` did not start: ${r.error?.message}`);
  assert.notEqual(r.status, null,
    `harness failure — \`${what || cmd}\` was killed by ${r.signal} rather than exiting`);
  return r;
}

/** Output that means the program fell over rather than declining. */
const CRASH = /TypeError|ReferenceError|SyntaxError|Cannot read properties|\n\s+at /;

/**
 * Assert that a command *refused*, rather than merely failing.
 *
 * `assert.notEqual(r.status, 0)` is not evidence of a refusal anywhere in this
 * suite, and treating it as one has already defeated two guards here. The first
 * version of `revoke-means-revoked.test.js` asserted only a nonzero exit:
 * disabling the envelope-existence check made `env` undefined, the next line
 * threw `TypeError: Cannot read properties of undefined`, the CLI exited 1, and
 * "crashed with a stack trace" was indistinguishable from "refused". The guard
 * stayed green through the exact defect it was written for.
 *
 * The three cases a refusal assertion must separate:
 *
 *   the defect   exit 0, the thing happened anyway
 *   a crash      nonzero exit, a stack trace, no stated reason
 *   a refusal    nonzero exit, no stack trace, and it says why
 *
 * A bare exit-code check separates the first from the other two and collapses
 * the last two together — which is the half that matters, because a crash is
 * what a broken fix looks like.
 *
 * @param {import("node:child_process").SpawnSyncReturns<string>} r
 * @param {RegExp|RegExp[]} reason  what the refusal must say — the distinguishing observable
 * @param {string} what             named in the failure message
 */
export function refused(r, reason, what = "the command") {
  const out = (r.stdout || "") + (r.stderr || "");
  assert.doesNotMatch(out, CRASH,
    `${what}: this is a crash, not a refusal:\n${out.slice(0, 700)}`);
  assert.notEqual(r.status, 0,
    `${what}: expected a refusal, got exit 0\n${out.slice(0, 500)}`);
  for (const rx of Array.isArray(reason) ? reason : [reason]) {
    assert.match(out, rx, `${what}: a refusal must name its reason — missing ${rx}\n${out.slice(0, 500)}`);
  }
  return r;
}

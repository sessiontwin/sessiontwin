/**
 * A TYPED BAR A SUBSCRIPTION CANNOT KEEP IS REFUSED BY NAME — NOT AS "[object Object]".
 *
 * Measured 2026-09-29 (audit F32): `department_subscription_create` stringified
 * `body.done_when` before the gate, so the one bar that could grade a
 * department's artifact — `{"verifier":"path-exists","path":"docs/sales/…"}` —
 * was refused as `done_when "[object Object]" is not a verifier name`. That
 * sentence is about a value the user never sent, and it hides the real reason:
 * `department_subscriptions.done_when` is text, with no column for a path.
 * `schedule_create` refuses the same input by name
 * (`typed_done_when_not_on_schedules`); this door now does the same.
 *
 * EXECUTED: `test/harness/supabase-plane/subscription-typed-bar-probe.mjs`
 * drives the real handler. `denoAvailable: false` is NOT_MEASURED, said in
 * each assertion — never a quiet pass.
 */
import { it } from "node:test";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

const NOT_MEASURED = "NOT_MEASURED: deno is not installed, so the workspace handler was never executed — this is not a pass";
const probe = () => planeProbeResults("subscription-typed-bar");

it("control: a verifier name is still accepted and stored", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.name_bar.status, 200);
  assert.equal(R.name_bar.stored_done_when, "npm-test");
});

it("a valid typed bar is refused by name, writes no row, and never says [object Object]", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.typed_bar.status, 400);
  assert.equal(R.typed_bar.reason, "typed_done_when_not_on_subscriptions");
  assert.doesNotMatch(String(R.typed_bar.error), /object Object/);
  assert.equal(R.typed_bar.rows, 0, "a refused bar must not leave a subscription behind");
});

it("a malformed typed bar is refused with the typed validator's reason, not a stringified object", () => {
  const { denoAvailable, results: R } = probe();
  assert.ok(denoAvailable, NOT_MEASURED);
  assert.equal(R.bad_typed_bar.status, 400);
  assert.doesNotMatch(String(R.bad_typed_bar.error), /object Object/);
  assert.equal(R.bad_typed_bar.rows, 0);
});

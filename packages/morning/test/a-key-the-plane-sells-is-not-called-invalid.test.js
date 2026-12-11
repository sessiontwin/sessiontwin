/**
 * A key the plane sells is not called invalid (F81).
 *
 * The plane mints and accepts only v2 keys — `morn2_<YYYYMMDD>_<workspace
 * uuid>_<32 hex mac>` (sessiontwin/supabase/functions/_shared/stripe-checkout.ts,
 * `mintLicenseKey`; v1 is refused there as `legacy_key_format`) — and they are
 * redeemed by the owner through billing `activate_pro`, which a machine
 * credential may not call (billing/index.ts refuses `cli_token` by name). So
 * this Mac can neither verify a v2 key (it holds no signing secret, and must
 * not) nor redeem one.
 *
 * `morning upgrade` nevertheless said "Or: morning activate <morn_… key after
 * checkout>", and `morning activate morn2_…` answered "invalid license — check
 * your email or run morning upgrade": a paying customer sent in a circle by a
 * key that was valid. Now the CLI names the one place the key is redeemed.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { siblingPath, siblingSkip } from "./helpers/sibling.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "morning.js");
const V2_KEY = `morn2_20260929_11111111-2222-4333-8444-555555555555_${"a".repeat(32)}`;

function morning(t, args) {
  const home = mkdtempSync(join(tmpdir(), "f81-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, MORNING_CREDENTIAL_STORE: "file" };
  delete env.MORNING_LICENSE_SECRET;
  delete env.LICENSE_SIGNING_SECRET;
  delete env.MORNING_LICENSE;
  // `upgrade` opens the office's billing page, and since 2026-10-24 there is no
  // default office: an unlinked machine with none is refused by name
  // (an-office-address-is-the-office-this-machine-is-linked-to). This file is
  // about what upgrade SAYS, so it names an office.
  env.MORNING_OFFICE_URL = "https://office.example.com";
  const r = spawnSync(process.execPath, [BIN, ...args], { env, encoding: "utf8", timeout: 30_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const STRIPE_CHECKOUT = ["supabase", "functions", "_shared", "stripe-checkout.ts"];

test("the plane's own key format is the one this CLI recognises", { skip: siblingSkip(...STRIPE_CHECKOUT) }, () => {
  const plane = siblingPath(...STRIPE_CHECKOUT);
  const src = readFileSync(plane, "utf8");
  const m = /export const LICENSE_KEY_PREFIX_V2 = "([^"]+)"/.exec(src);
  assert.ok(m, "HARNESS: LICENSE_KEY_PREFIX_V2 not found in stripe-checkout.ts");
  assert.ok(V2_KEY.startsWith(m[1]), `the fixture key does not carry the plane's prefix ${m[1]}`);
});

test("`morning activate morn2_…` names where the key is redeemed instead of calling it invalid", async (t) => {
  const { code, out } = morning(t, ["activate", V2_KEY]);
  assert.notEqual(code, 0, "this Mac cannot redeem a v2 key; it must not claim Pro");
  assert.doesNotMatch(out, /invalid license/i, `a key the plane sells was called invalid:\n${out}`);
  assert.match(out, /Settings → Billing/, `the reply does not say where the key is redeemed:\n${out}`);
});

test("`morning upgrade` does not send them to a command that cannot take the key", async (t) => {
  const { code, out } = morning(t, ["upgrade"]);
  assert.equal(code, 0);
  assert.doesNotMatch(out, /morning activate/, `upgrade still points at morning activate:\n${out}`);
  assert.match(out, /Settings → Billing/);
});

test("the activate library call says the same thing for a v2 key", async () => {
  const { activate } = await import("../lib/license.js");
  const r = activate(V2_KEY);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "redeem_in_settings");
  assert.doesNotMatch(r.error, /invalid license/i);
});

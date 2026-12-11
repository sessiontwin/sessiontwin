/**
 * A lost approval is not an expired code (F166).
 *
 * The plane's `device_code_poll` flips an approved pairing to consumed and, in
 * the SAME request, `complete_device_pair` mints through `redeem_device_pair`,
 * which overwrites `workspaces.cli_token_hash` — the company's one machine
 * credential (sessiontwin/supabase/functions/workspace/index.ts). If that one
 * answer never reaches this Mac (a 30 s timeout, a dropped socket), the loop
 * polls again and the plane answers 410 `device_code_used`. This client read
 * that 410 as "expired": the user was told to get a new code and never that a
 * credential had been minted — one that already cut off every other Mac of the
 * company.
 *
 * Second door, same room: if the store refuses the one-shot token (Keychain and
 * the 0600 file both, e.g. ENOSPC), `save` threw straight past the caller into
 * bin's stack-trace handler. The approval and the token were both gone.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { connectWithDeviceCode } from "../lib/device-connect.js";

const TOKEN = `stwin_${"ab".repeat(24)}`;

function jsonRes(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function run({ poll, save = () => {} }) {
  let t = 0;
  let polls = 0;
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.action === "device_code_start") {
      return jsonRes(200, {
        ok: true, device_code: "dc", user_code: "BCDF-GHJK",
        verification_uri: "https://x/connect", expires_in: 600, interval: 5,
      });
    }
    polls += 1;
    return poll(polls);
  };
  return connectWithDeviceCode({
    apiBase: "https://p.example/functions/v1", fetchImpl,
    sleep: async (ms) => { t += ms; }, now: () => t,
    openBrowser: () => false, save, log: () => {},
  }).then((r) => ({ r, polls }));
}

test("an approval whose one answer was lost is reported as lost, not as an expired code", async () => {
  const saved = [];
  const { r, polls } = await run({
    poll: (n) => {
      if (n === 1) {
        const e = new Error("The operation was aborted due to timeout");
        e.name = "TimeoutError";
        throw e;
      }
      return jsonRes(410, { error: "this pairing was already used", reason: "device_code_used" });
    },
    save: (c) => saved.push(c),
  });
  assert.equal(polls, 2, "HARNESS: exactly one lost answer and one re-poll");
  assert.equal(saved.length, 0, "nothing reached this Mac, so nothing may be stored");
  assert.equal(r.ok, false);
  assert.notEqual(r.reason, "expired",
    `a consumed approval was reported as reason=${r.reason} ('${r.error}')`);
  assert.equal(r.reason, "answer_lost");
  assert.match(r.error, /machine credential/, "it must say the company's credential may have been replaced");
  // "Mac" only on darwin (E5): this run names the platform it is on.
  assert.match(r.error, process.platform === "darwin" ? /other Macs/ : /other machines/);
});

test("a store failure after the one-shot answer is returned as store_failed, not thrown", async () => {
  let out;
  try {
    ({ r: out } = await run({
      poll: () => jsonRes(200, { token: TOKEN, workspace_id: "ws-1" }),
      save: () => { throw new Error("keychain and file store failed"); },
    }));
  } catch (e) {
    out = { threw: e.message };
  }
  assert.equal(out.threw, undefined, `connectWithDeviceCode threw '${out.threw}' after the plane minted a token`);
  assert.equal(out.ok, false);
  assert.equal(out.reason, "store_failed");
  assert.match(out.error, /keychain and file store failed/, "the store's own reason is named");
  assert.match(out.error, /machine credential/);
  assert.doesNotMatch(out.error, new RegExp(TOKEN), "the raw token is never returned");
});

test("CONTROL: a code that expired as the plane says it is still expired", async () => {
  const { r } = await run({ poll: () => jsonRes(410, { error: "expired_token", reason: "expired_token" }) });
  assert.equal(r.reason, "expired");
});

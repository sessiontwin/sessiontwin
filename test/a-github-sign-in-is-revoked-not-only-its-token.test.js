/**
 * AUDIT F224 — "sessiontwin uses it once, to list names, then revokes it at
 * GitHub" was true of one token, not of the permission.
 *
 * The plane called DELETE /applications/{client_id}/token, which kills that
 * one token. The authorization the user granted — the `repo` scope, write to every
 * private repository — stayed listed under GitHub → Settings → Applications,
 * and any later authorize redirect for this app could complete with no
 * consent screen. The plane's own comment said so ("The authorization the user
 * granted stays"); the sentence the user reads before pressing Connect GitHub, and
 * the callback page after, said the opposite.
 *
 * DELETE /applications/{client_id}/grant removes the authorization and every
 * token under it, which makes the sentence true. UNVERIFIED against live
 * GitHub here (no OAuth App, no network) — this pins the request the plane
 * sends and the words keyed on its answer.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WS = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");

/** The revoke the callback handler actually calls, by the name it imports. */
async function revokeTheHandlerCalls() {
  const m = WS.match(/const revoked = await (\w+)\(\{/);
  assert.ok(m, "HARNESS: the github-oauth callback no longer revokes anything");
  const oauth = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/github-oauth-edge.ts")).href);
  assert.equal(typeof oauth[m[1]], "function", `HARNESS: ${m[1]} is not exported by github-oauth-edge.ts`);
  return oauth[m[1]];
}

test("the plane removes the authorization at GitHub, not just the one token", async () => {
  const revoke = await revokeTheHandlerCalls();
  const calls = [];
  const ok = await revoke(
    { clientId: "Iv1.abc", clientSecret: "s3cret", token: `gho_${"x".repeat(36)}` },
    async (url, init) => { calls.push({ url: String(url), init }); return new Response(null, { status: 204 }); },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "DELETE");
  assert.equal(calls[0].url, "https://api.github.com/applications/Iv1.abc/grant",
    `revoked ${calls[0].url} — a token, while the \`repo\` authorization stays on their GitHub account`);
  assert.equal(new Headers(calls[0].init.headers).get("authorization"), `Basic ${btoa("Iv1.abc:s3cret")}`);
  assert.equal(JSON.parse(calls[0].init.body).access_token, `gho_${"x".repeat(36)}`);
  assert.equal(ok, true);
});

test("the callback answer and page speak about the authorization the plane removed", () => {
  // `ok`, not `match`: a failing match would print the whole handler.
  assert.ok(WS.includes("grant_revoked: revoked"), "the callback answer does not say whether the authorization was removed");
  const page = readFileSync(join(ROOT, "src/pages/GithubCallback.jsx"), "utf8");
  assert.ok(page.includes("res.grant_revoked === true"),
    "the callback page still says the sign-in was revoked on a token-only answer");
});

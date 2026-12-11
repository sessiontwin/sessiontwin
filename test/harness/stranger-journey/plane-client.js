/**
 * The local plane's service-role client, PLUS the one Auth door a stranger's
 * journey needs and `scripts/local-plane/pg-supabase-client.js` does not have:
 * `auth.admin.inviteUserByEmail` (and `deleteUser`, which the same handler
 * names).
 *
 * COMPOSED, NOT FORKED. Every table read, write and RPC is the local plane's
 * own translation — imported, not copied — so the stranger's company lives in
 * the same real Postgres, under the same migrations, as `local-plane-check.sh`
 * proves its chain against. This file adds exactly one stand-in and says so:
 *
 *   · `inviteUserByEmail(email)` does what hosted GoTrue does for an address
 *     with no account — it creates the `auth.users` row (an invited user) — and
 *     answers an address that already has one with GoTrue's own sentence,
 *     "A user with this email address has already been registered", which
 *     `_shared/auth-invite-reply.ts` classifies as `exists`. No email is sent;
 *     there is no mail server here. Every invite is recorded in `invited` so the
 *     journey can assert WHO the plane asked Auth to admit.
 *
 * What it is NOT: GoTrue. A bearer that is a bare email is still the
 * `user_jwt` principal (the local plane's convention, `pg-supabase-client.js`
 * `auth.getUser`), so a signature, expiry or password is never checked here.
 * The journey prints that as UNVERIFIED, never as part of its PASS.
 *
 * Import-mapped in place of `https://esm.sh/@supabase/supabase-js@2.49.1` by
 * `./deno.json`, so `serviceClient()` inside the real handlers returns this.
 */
import { createClient as localPlaneClient, raw, rows, stats } from "../../../scripts/local-plane/pg-supabase-client.js";

export { raw, rows, stats };

const inner = localPlaneClient();

/** Every address the plane asked Auth to invite, in order. */
export const invited = [];

const sqlText = (s) => `'${String(s).replaceAll("'", "''")}'`;

const admin = {
  async inviteUserByEmail(email, opts = {}) {
    const who = String(email || "").trim().toLowerCase();
    invited.push({ email: who, redirectTo: opts?.redirectTo ?? null });
    if (!who.includes("@")) {
      return { data: { user: null }, error: { message: "Unable to validate email address: invalid format", status: 400 } };
    }
    const existing = await rows(`select id::text as id from auth.users where lower(email) = ${sqlText(who)} limit 1`);
    if (existing.length) {
      return {
        data: { user: null },
        error: { message: "A user with this email address has already been registered", status: 422 },
      };
    }
    const made = await raw(`insert into auth.users (email) values (${sqlText(who)})`);
    if (!made.ok) return { data: { user: null }, error: { message: made.error.message, status: 500 } };
    const row = (await rows(`select id::text as id, email from auth.users where lower(email) = ${sqlText(who)} limit 1`))[0];
    return { data: { user: row }, error: null };
  },
  async deleteUser(id) {
    const gone = await raw(`delete from auth.users where id = ${sqlText(id)}`);
    return gone.ok ? { data: {}, error: null } : { data: null, error: { message: gone.error.message } };
  },
};

/* The `local_hash:payload->>local_hash` projection a real worker's step batch
 * makes `report` read (its audit-F164 dedupe) was translated HERE until
 * 2026-10-07, because the client that owns the translation was not this lane's
 * file. It now lives in `scripts/local-plane/sql-text.js` (`selectList`,
 * `columnRef`), where `local-plane-check.sh` runs on it too — so nothing about
 * a table read is decided in this file any more. */

const singleton = {
  from: (name) => inner.from(name),
  rpc: (name, params) => inner.rpc(name, params),
  auth: {
    getUser: (bearer) => inner.auth.getUser(bearer),
    admin,
  },
};

/** Signature-compatible with `createClient(url, key, opts)` — url/key ignored. */
export function createClient() { return singleton; }

import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { CLI_TOKEN_PREFIX, hashCliToken } from "./cli-token.ts";
import { SERVICE_TOKEN_PREFIX, hashServiceToken } from "./service-token.ts";
import { WorkspaceLookupFailed, workspacesForEmail } from "./workspace-lookup.ts";
import { logInternalError } from "./client-error.ts";
import { CORS_HEADERS } from "./cors.ts";

/**
 * Verified principal. `scopes` is populated for service_token only and must be
 * enforced by `_shared/iam.ts` (they are not decorative).
 *
 * A `cli_token` principal carries NO scopes here and none are read off it:
 * its powers are `CLI_TOKEN_SCOPES` / `CLI_TOKEN_OWNER_ACTIONS` in iam.ts, a
 * constant derived from what `morning` sends with the linked token. Until
 * 2026-09-17 this mode was waved through both gates as the founder; the
 * `email` below is still the OWNER's address for both machine modes — that
 * is who the workspace belongs to, not who is calling — and no handler may
 * read it as "the owner is here" (answer/index.ts derives `answered_by` from
 * `mode` for exactly this reason).
 */
export type AuthOk = {
  mode: "cli_token" | "service_token" | "user_jwt";
  email: string;
  workspace: Record<string, unknown>;
  sr: SupabaseClient;
  /** Present on service_token — check via requireScope / requireOwnerMutation. */
  scopes?: string[];
  /**
   * WHICH CREDENTIAL THIS IS — not which workspace, and not which human.
   *
   * A non-secret, stable label for the bearer that authenticated: the mode plus
   * the first 16 hex of the digest already computed to find the row. It is a
   * PREFIX OF A HASH, so it identifies without carrying the token, and it is
   * derived from the WIRE — a request body cannot name it.
   *
   * It exists because nothing on this plane recorded WHO wrote a step.
   * `mission_steps` has no principal column and `report` stamps a constant
   * `source: "cli"`, so the cloud could not tell the credential that did the
   * work from the credential that graded it — the condition
   * `scripts/local-plane/chain.js` §17 measures, where one claim token wrote
   * both and the mission passed.
   *
   * WHY NOT A SCOPE, which was the obvious answer and is wrong: every `cli_token`
   * carries the same fixed `CLI_TOKEN_SCOPES` (`_shared/iam.ts` `requireScope`),
   * and the worker in the field authenticates as exactly that. A scope cannot
   * tell one claim token from another, so it could not separate the worker from
   * its verifier. Identity works where a scope cannot.
   *
   * Absent for `user_jwt`: a browser session is a human, never a machine step
   * writer, and `requireMachineCredential` refuses it wherever this is read.
   */
  principal?: string;
  /**
   * WHAT THIS SERVICE TOKEN WAS MINTED FOR — `service_tokens.purpose`, read
   * off the row the bearer hashed to. Present on service_token only; null for
   * every token minted before the column existed and for every token not
   * minted by `mint_hosted_worker_token`. It is the ONLY input to
   * `hostingForAuth` (_shared/hosted-worker-token.ts): a request body cannot
   * name it, so "hosted" is a fact the credential proves.
   */
  tokenPurpose?: string | null;
  userId?: string;
};

/**
 * `status` is present only when the failure is NOT "who are you": a session
 * whose company could not be looked up is a signed-in person on a degraded
 * plane (503), not an unauthorized one. Absent means 401, as it always has.
 * `reason` is the machine word the SPA and the refusal enumerator read.
 */
export type AuthFail = {
  mode: "none";
  sr: SupabaseClient | null;
  error: string;
  status?: 503;
  reason?: "workspace_read_failed" | "auth_lookup_failed" | "email_not_confirmed";
};

/**
 * GoTrue's proof the address is theirs: a non-empty `email_confirmed_at`, and
 * only that. `confirmed_at` is NOT proof of the address — GoTrue sets it when
 * EITHER the email or a phone is confirmed (supabase/auth
 * internal/models/user.go: "For backward compatibility only. Use
 * EmailConfirmedAt or PhoneConfirmedAt instead."; its own `IsConfirmed()` reads
 * `EmailConfirmedAt` alone). A phone-confirmed account whose address was never
 * proven carries `confirmed_at` and is refused here. No supported GoTrue omits
 * `email_confirmed_at` from a user whose address it confirmed, so no legacy
 * shape is admitted.
 */
export function emailConfirmed(user: unknown): boolean {
  const u = (user ?? {}) as { email_confirmed_at?: unknown };
  return typeof u.email_confirmed_at === "string" && u.email_confirmed_at.trim() !== "";
}

/**
 * The credential could not be LOOKED UP — the read failed, or the plane has no
 * client to read with. Nobody said the token is wrong, so this is never a 401:
 * `morning` counts two 401s inside ten minutes as a revocation and deletes the
 * Mac's only credential, and every Mac polling through a short database fault
 * would unlink itself. The database's own sentence goes to the log only — and
 * through `logInternalError`, so it is capped and its email-shaped text is
 * redacted like every other error line (2026-10-08: this was a raw
 * `console.error` of the database message, which the privacy policy and DPA
 * Annex II promised did not exist).
 */
function authLookupFailed(sr: SupabaseClient | null, what: string, cause: unknown): AuthFail {
  logInternalError(`resolveAuth: ${what}`, cause);
  return {
    mode: "none",
    sr,
    error: "This credential could not be checked just now — nothing is revoked; try again in a moment.",
    status: 503,
    reason: "auth_lookup_failed",
  };
}

/** Narrow type guard for IAM helpers (excludes AuthFail). */
export function isAuthOk(auth: AuthOk | AuthFail): auth is AuthOk {
  return auth.mode === "cli_token" || auth.mode === "service_token" || auth.mode === "user_jwt";
}

export function serviceClient(): SupabaseClient {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing in Edge runtime");
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/**
 * The one the user lands on. Owned first — an owner who is also a member of somebody
 * else's company still gets their own — which is the order `workspacesForEmail`
 * already returns.
 */
async function workspaceForEmail(sr: SupabaseClient, email: string) {
  const all = await workspacesForEmail(sr, email);
  return all[0] || null;
}

export async function resolveAuth(req: Request): Promise<AuthOk | AuthFail> {
  let sr: SupabaseClient;
  try {
    sr = serviceClient();
  } catch (e) {
    return authLookupFailed(null, "service client", e);
  }

  const header = req.headers.get("authorization") || "";
  const bearer = header.match(/^Bearer\s+(\S+)/i)?.[1];
  if (!bearer) {
    return { mode: "none", sr, error: "Unauthorized — pass a CLI, service, or user JWT" };
  }

  if (String(bearer).startsWith(CLI_TOKEN_PREFIX)) {
    const digest = await hashCliToken(bearer);
    const { data: rows, error } = await sr
      .from("workspaces")
      .select("*")
      .eq("cli_token_hash", digest)
      .limit(1);
    if (error) return authLookupFailed(sr, "CLI token lookup", error);
    const ws = rows?.[0];
    if (!ws) return { mode: "none", sr, error: "Unauthorized — unknown CLI token" };
    /* No `scopes` on purpose — see AuthOk. The fixed set lives in iam.ts. */
    /* The first 16 hex of the digest THIS request's bearer hashed to — never the
     * token, and never the stored column read back. Two different CLI tokens
     * give two different labels; the same token always gives the same one, which
     * is the only property the comparison needs. */
    return {
      mode: "cli_token",
      email: String(ws.owner_email),
      workspace: ws,
      sr,
      principal: `cli:${digest.slice(0, 16)}`,
    };
  }

  if (String(bearer).startsWith(SERVICE_TOKEN_PREFIX)) {
    const digest = await hashServiceToken(bearer);
    const { data: rows, error } = await sr
      .from("service_tokens")
      .select("*")
      .eq("token_hash", digest)
      .limit(1);
    if (error) return authLookupFailed(sr, "service token lookup", error);
    const tok = rows?.[0];
    if (!tok) return { mode: "none", sr, error: "Unauthorized — unknown service token" };
    if (tok.expires_at && new Date(tok.expires_at).getTime() < Date.now()) {
      return { mode: "none", sr, error: "Unauthorized — service token expired" };
    }
    /* A failed read is not "this token's workspace is gone" — that answer is
     * a 401, and a machine told it is unauthorized stops retrying. */
    const { data: ws, error: wsErr } = await sr.from("workspaces").select("*").eq("id", tok.workspace_id).maybeSingle();
    if (wsErr) {
      return {
        mode: "none",
        sr,
        error: "This token's company could not be looked up just now — nothing is revoked; try again in a moment.",
        status: 503,
        reason: "workspace_read_failed",
      };
    }
    if (!ws) return { mode: "none", sr, error: "Unauthorized — workspace missing for service token" };
    return {
      mode: "service_token",
      email: String(ws.owner_email),
      workspace: ws,
      sr,
      scopes: Array.isArray(tok.scopes) ? tok.scopes.map(String) : [],
      /* Same rule as the CLI branch: a prefix of the digest presented on the
       * wire, not `tok.id` — so revoking and re-minting a token changes the
       * label, which is what makes it a credential identity rather than a name. */
      principal: `svc:${digest.slice(0, 16)}`,
      tokenPurpose: tok.purpose ?? null,
    };
  }

  // Supabase Auth user JWT (browser session).
  const { data: userData, error: userErr } = await sr.auth.getUser(bearer);
  if (userErr || !userData?.user?.email) {
    return { mode: "none", sr, error: "Unauthorized — unsupported bearer" };
  }
  /* D1 (COS-SECURITY-2026-10-29): AN ADDRESS THE USER HAS NOT PROVEN IS NOT THEIRS.
   * Membership is keyed on the email (`member_emails`), so a session whose
   * address was never confirmed — an email change GoTrue applied without
   * confirmation, when hosted Auth has "Secure email change" off — would be a
   * member of whichever company lists that address. GoTrue sets
   * `email_confirmed_at` when the address is proven; its absence is refused
   * (`confirmed_at` alone is a phone OR email confirmation, not the address),
   * before any company is looked up. Defence in depth: the hosted Auth settings (Confirm email, Secure email change) are
   * still the founder's to check, and this does not replace them. A missing
   * field is a refusal, never a pass (CLAUDE.md rule 11). */
  if (!emailConfirmed(userData.user)) {
    return {
      mode: "none",
      sr,
      error: "Unauthorized — this account's email address is not confirmed; confirm it from the email Supabase Auth sent, then sign in again",
      reason: "email_not_confirmed",
    };
  }
  const email = String(userData.user.email).trim().toLowerCase();
  /* A lookup that FAILED must not become the `_pending_ensure` placeholder
   * below — that placeholder is "the user has no company yet", and every handler
   * downstream would show them an empty one, or create a second. */
  try {
    let workspace = await workspaceForEmail(sr, email);
    if (!workspace) {
      // Placeholder row so handlers can run `ensure` / create — id is synthetic until ensure.
      workspace = {
        id: null,
        owner_email: email,
        member_emails: [email],
        plan: "founder",
        acl_epoch: 0,
        _pending_ensure: true,
      };
    }
    return {
      mode: "user_jwt",
      email,
      workspace,
      sr,
      userId: userData.user.id,
    };
  } catch (e) {
    if (!(e instanceof WorkspaceLookupFailed)) throw e;
    return {
      mode: "none",
      sr,
      error: "Your company could not be looked up just now — nothing is missing; try again in a moment.",
      status: 503,
      reason: "workspace_read_failed",
    };
  }
}

/* Browser SPA (localhost Vite + production site) calls Edge with JWT. The
 * header set is `_shared/cors.ts`, shared with the 413 `logged()` answers. */

export function corsPreflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: CORS_HEADERS });
}

export { WorkspaceLookupFailed, workspaceForEmail, workspacesForEmail };

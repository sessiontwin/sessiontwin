/**
 * THE HOSTED WORKER'S CREDENTIAL, AND THE ONE FACT IT PROVES.
 *
 * Company OS stage 2 (docs/loop/COMPANY-OS-PLAN.md): `morning` runs headless
 * on a host that is not the founder's Mac, so a stranger's mission does not
 * wait for a laptop to be open. That worker authenticates with an `stsa_`
 * service token minted for it — `service_tokens.purpose = 'hosted_worker'`,
 * written by the owner's browser session through `workspace`
 * `mint_hosted_worker_token` and by nothing else — so cutting it never unlinks
 * their Mac, and their Mac's `stwin_` token never has to be copied onto a server.
 *
 * "HOSTED" IS DERIVED, NEVER DECLARED. `environments.hosting` is written by
 * `report` from the credential that polled (`hostingForAuth`), on insert AND
 * on update, and no request body is read for it. A worker cannot call itself
 * hosted, and a machine that was once polled by a hosted token is local again
 * the moment the linked Mac polls it — the credential decides, not history.
 *
 * WHAT THIS DOES NOT KNOW. Where the process runs. A hosted token copied onto
 * a laptop makes that laptop "hosted"; the column says which credential
 * reported, which is the only thing the plane can prove (§38).
 *
 * Pure: no client and no clock of its own — `nowMs` is handed in.
 */
import type { AuthOk } from "./auth.ts";
import type { CredentialRole } from "./verdict-write.ts";

/** The one value `service_tokens.purpose` may hold besides null (its check constraint). */
export const HOSTED_WORKER_PURPOSE = "hosted_worker" as const;
/** Days a hosted token lives when the owner names none. */
export const HOSTED_TOKEN_DEFAULT_DAYS = 90;
/** The longest a hosted token may live. A credential on a server is renewed, not kept. */
export const HOSTED_TOKEN_MAX_DAYS = 365;
/** Unexpired hosted tokens one company may hold at once; the next mint is 409. */
export const HOSTED_TOKENS_PER_COMPANY = 10;

const DAY_MS = 24 * 60 * 60 * 1000;

function numericDays(days: unknown): number | null {
  if (typeof days === "number") return Number.isFinite(days) ? days : null;
  if (typeof days === "string" && days.trim() !== "") {
    const n = Number(days.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * The expiry instant (ISO) for a token minted at `nowMs` asked to live `days`.
 * Whole days only, clamped to 1..HOSTED_TOKEN_MAX_DAYS; anything that is not a
 * finite number (absent, junk, a boolean) is HOSTED_TOKEN_DEFAULT_DAYS.
 */
export function hostedTokenExpiry(days: unknown, nowMs: number): string {
  const n = numericDays(days);
  const whole = n == null ? HOSTED_TOKEN_DEFAULT_DAYS : Math.floor(n);
  const clamped = Math.min(HOSTED_TOKEN_MAX_DAYS, Math.max(1, whole));
  return new Date(nowMs + clamped * DAY_MS).toISOString();
}

export type Hosting = "local" | "hosted";

/**
 * 'hosted' only for a service token whose ROW says it was minted for a hosted
 * worker (`auth.tokenPurpose`, read by `resolveAuth` off `service_tokens`).
 * Every other principal — the linked Mac, a purpose-less `stsa_` token, a
 * browser session, nothing at all — is 'local'.
 */
export function hostingForAuth(auth: Pick<AuthOk, "mode" | "tokenPurpose"> | null | undefined): Hosting {
  return auth?.mode === "service_token" && auth?.tokenPurpose === HOSTED_WORKER_PURPOSE ? "hosted" : "local";
}

/**
 * WHICH SEAT A STEP'S CREDENTIAL SITS IN — stamped on every step `report`
 * writes as `principal_role`, beside `principal` and after the payload spread,
 * so the wire cannot name it (audit v2 2026-10-20, F4).
 *
 * `principal` says WHICH token wrote a step. That is not enough to call a PASS
 * independent, measured on the real handlers: re-pairing the Mac mints a second
 * `stwin_` token with a second label, so the same machine on the same claim
 * read as two credentials; and a `hosted_worker` token is a worker too. The
 * seat is what the plane can prove about the token's PURPOSE:
 *
 *   workspace_machine — a `cli_token`: the company's one linked-machine slot,
 *                       in any generation of it. The worker.
 *   hosted_worker     — a service token minted by `mint_hosted_worker_token`.
 *                       A worker.
 *   service           — a service token minted with no purpose: by an operator,
 *                       out of band. No worker credential can mint one — the CLI token
 *                       cannot reach any mint, and the only mint an edge
 *                       function holds writes `hosted_worker`.
 *
 * THE SEAT IS NOT THE WHOLE RULE. A purpose-less token carrying
 * `mission:claim_lease` can do everything a worker does, and if it lived on
 * the worker machine the worker could write its own verdict with it. The
 * plane cannot see where a token lives, so that is ENFORCED by capability,
 * not documented: `report` also stamps `principal_can_claim_leases`
 * (`credentialCanClaimLeases`, iam.ts), and `verdictAttestation` lets no
 * credential that can claim a lease vouch. The credential that may vouch is a
 * verifier minted with `mission:answer` and without `mission:claim_lease`,
 * which `report` lets write verify steps and nothing else.
 *
 * WHAT IS STILL ASSUMED, said rather than hidden: that such an answer-only
 * verifier token is not where the worker can read it. Nothing the plane holds
 * can show where a token lives. No mint reachable from an edge function writes
 * one (the only mint writes `hosted_worker`), the SQL clock tokens carry no
 * `mission:answer`, and base44's default scopes carry neither.
 *
 * Null for a browser session or no credential: a seat nobody can name is
 * UNKNOWN, and `verdictAttestation` never reads UNKNOWN as separation. The
 * vocabulary lives beside that reader, in verdict-write.ts.
 */
export function credentialRoleForAuth(
  auth: Pick<AuthOk, "mode" | "tokenPurpose"> | null | undefined,
): CredentialRole | null {
  if (auth?.mode === "cli_token") return "workspace_machine";
  if (auth?.mode === "service_token") {
    if (auth.tokenPurpose === HOSTED_WORKER_PURPOSE) return "hosted_worker";
    /* Only a purpose-less token is `service`. A purpose this file has not been
     * taught is a seat it cannot name — null, never "not a worker". */
    if (auth.tokenPurpose == null) return "service";
  }
  return null;
}

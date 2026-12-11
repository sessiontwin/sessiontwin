/**
 * WHICH TERMS THE USER AGREED TO — the one constant, and the `workspace` action
 * `terms_acceptance` that records and reads it (legal audit 2026-11-13, L-03).
 *
 * THE VERSIONS LIVE HERE AND NOWHERE ELSE. The sign-in door sends no version:
 * it says only that the user ticked the box. The plane stamps each row with the
 * version and the sha256 below, so a client cannot record a document it was
 * not shown by naming one. `version` is the "Last updated" date the served
 * page prints; `sha256` is the hash of the bytes served at `path`
 * (public/legal/<file>, the copy bin/prepare.js lays into dist/ last).
 * test/a-terms-acceptance-names-the-document-it-was-shown.test.js recomputes
 * both from the served files and goes red when a page changes and this
 * constant does not — a changed document is a new version, and a person who
 * agreed to the old one has not agreed to it.
 *
 * WHAT IS RECORDED IS NOT LEGAL ADVICE. The checkbox wording and whether the
 * Privacy Policy is "agreed to" or "read" are counsel's to settle (DRAFT).
 *
 * A PERSON, NOT A MACHINE. Only a browser session (`user_jwt`) may record an
 * acceptance or read one: a worker's credential agreeing to the Terms for them
 * would be the machine acting as the person (§19).
 *
 * Pure apart from the injected database client, so `node --test` can execute
 * every branch (test/a-terms-acceptance-names-the-document-it-was-shown.test.js).
 */

import { logInternalError } from "./client-error.ts";

export type TermsDocument = {
  document: "terms" | "privacy";
  version: string;
  sha256: string;
  path: string;
};

export const TERMS_DOCUMENTS: readonly TermsDocument[] = Object.freeze([
  Object.freeze({
    document: "terms",
    version: "2026-11-21",
    sha256: "4352fd4c182aa9c350a4809d30c3e6bd3485f1b36b32959d9871fcb506d0edb6",
    path: "/legal/terms.html",
  }),
  Object.freeze({
    document: "privacy",
    version: "2026-11-21",
    sha256: "16b852c5e4c49f7042191579edbb84ca70c9f5d6610e468ec520d2dafae039e3",
    path: "/legal/privacy-policy.html",
  }),
]) as readonly TermsDocument[];

export const TERMS_ACCEPTANCES_TABLE = "terms_acceptances";
export const USER_AGENT_MAX = 512;

type DbError = { code?: string; message?: string } | null | undefined;
type TermsDb = {
  // deno-lint-ignore no-explicit-any
  from: (table: string) => any;
};

export type TermsActionInput = {
  auth: { mode: string; userId?: string };
  body: Record<string, unknown>;
  userAgent: string | null;
  sr: TermsDb;
};

export type TermsActionResult = { status: number; body: Record<string, unknown> };

/** Which current documents a set of acceptance rows does NOT cover. */
export function missingDocuments(
  rows: Array<{ document?: unknown; document_version?: unknown; document_sha256?: unknown }>,
): TermsDocument[] {
  return TERMS_DOCUMENTS.filter((d) =>
    !rows.some((r) =>
      r?.document === d.document
      && r?.document_version === d.version
      && r?.document_sha256 === d.sha256
    )
  );
}

function boundedUserAgent(ua: string | null): string | null {
  const s = String(ua || "").trim();
  if (!s) return null;
  return Array.from(s).slice(0, USER_AGENT_MAX).join("");
}

function currentList() {
  return TERMS_DOCUMENTS.map((d) => ({ document: d.document, version: d.version, path: d.path }));
}

async function readStatus(sr: TermsDb, userId: string): Promise<{ rows: Record<string, unknown>[] } | { error: DbError }> {
  const { data, error } = await sr
    .from(TERMS_ACCEPTANCES_TABLE)
    .select("document, document_version, document_sha256")
    .eq("user_id", userId);
  if (error) return { error };
  if (!Array.isArray(data)) return { error: { message: "terms_acceptances read returned no rows array" } };
  return { rows: data as Record<string, unknown>[] };
}

/**
 * `op: "status"` — has the user agreed to every CURRENT document?
 * `op: "record"` — the user ticked the box: write one row per current document.
 *
 * Refusals, each by name and before anything is written:
 *   403 person_required   not a browser session
 *   400 agreement_not_given  `record` without `accepted: true` — a call that
 *                         forgot to say the user agreed records nothing
 *   400 unknown_op
 * A database failure is 503 `terms_acceptance_unavailable`, never "accepted".
 */
export async function runTermsAction(input: TermsActionInput): Promise<TermsActionResult> {
  const { auth, body, sr } = input;
  if (auth?.mode !== "user_jwt" || !auth.userId) {
    return {
      status: 403,
      body: {
        ok: false,
        error: "Only the person signed in can agree to the Terms, from their own browser session.",
        reason: "person_required",
      },
    };
  }
  const userId = String(auth.userId);
  const op = String(body?.op || "");

  if (op === "status") {
    const read = await readStatus(sr, userId);
    if ("error" in read) {
      logInternalError("terms_acceptance:status", read.error);
      return {
        status: 503,
        body: {
          ok: false,
          error: "Whether you have agreed to the Terms could not be read just now.",
          reason: "terms_acceptance_unavailable",
        },
      };
    }
    const missing = missingDocuments(read.rows);
    return {
      status: 200,
      body: {
        ok: true,
        accepted: missing.length === 0,
        missing: missing.map((d) => ({ document: d.document, version: d.version, path: d.path })),
        current: currentList(),
      },
    };
  }

  if (op === "record") {
    if (body?.accepted !== true) {
      return {
        status: 400,
        body: {
          ok: false,
          error: "Nothing was recorded: the request did not say you agreed.",
          reason: "agreement_not_given",
        },
      };
    }
    const userAgent = boundedUserAgent(input.userAgent);
    for (const d of TERMS_DOCUMENTS) {
      const { error } = await sr.from(TERMS_ACCEPTANCES_TABLE).upsert({
        user_id: userId,
        document: d.document,
        document_version: d.version,
        document_sha256: d.sha256,
        user_agent: userAgent,
      }, { onConflict: "user_id,document,document_version", ignoreDuplicates: true });
      if (error) {
        logInternalError("terms_acceptance:record", error);
        return {
          status: 503,
          body: {
            ok: false,
            error: "Your agreement to the Terms could not be recorded just now. Nothing was assumed — try again.",
            reason: "terms_acceptance_unavailable",
          },
        };
      }
    }
    return { status: 200, body: { ok: true, recorded: currentList() } };
  }

  return {
    status: 400,
    body: { ok: false, error: `unknown op: ${op || "(none)"}`, reason: "unknown_op" },
  };
}

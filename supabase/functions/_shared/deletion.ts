/**
 * A PERSON DELETES THEIR ACCOUNT, NOT ONLY A COMPANY — the two halves of
 * `delete_account` that are not the company deletion itself.
 *
 * `delete_workspace` leaves the founder's `auth.users` row in place
 * (20260917130000 says so), so until this door no path on the plane erased the
 * account, and the privacy draft could not promise erasure
 * (the 2026-09-24 privacy-policy draft, §5, Q4).
 *
 * THE SHAPE, and why it is split this way. `workspace/index.ts` dispatches
 * `delete_account` and keeps at the door the two checks only a door can make:
 * the principal (a browser session, never a machine credential) and the owner
 * gate (`requireOwnerMutation`, iam.ts). A company the user owns is then deleted by
 * the `delete_workspace` block ITSELF — the door routes the request into it, so
 * the name typed back, the running-mission refusal, the counted cascade and
 * the workspace_deletions row are the same code, not a copy of it. What is
 * left over lives here:
 *
 *   prepareAccountDeletion  — before anything is removed: their address typed
 *                             back, the companies the user owns and the teams the user
 *                             is on READ with their errors kept, and the
 *                             refusal while the user still owns a company and has
 *                             not typed its name.
 *   finishAccountDeletion   — after their company (if any) is gone: does the user own
 *                             another? then the account is kept and the answer
 *                             names the next one; if not, the auth user,
 *                             through the service-role Auth admin API.
 *   openAccountDeletion     — the door itself: the principal, the owner gate,
 *                             then prepare, then either the answer or the
 *                             route into `delete_workspace`.
 *   answerDeleteWorkspace   — the one exit of the `delete_workspace` block:
 *                             the company body alone, or handed to finish.
 *
 * The handler keeps no decision of its own about an account — it returns what
 * `openAccountDeletion` answers or routes where it says — so the decisions run
 * under `node --test` against supabase-fake.js, not only under Deno.
 *
 * Both run outside Deno: `sr` is duck-typed (the service client in production,
 * supabase-fake.js in a test) and the one Auth-admin call is handed in, for the
 * reason workspace-lookup.ts was split out of auth.ts.
 *
 * NOTHING HERE WRITES A ROW. The only
 * effect is the Auth deletion. The address is compared, never stored: the one
 * row this door causes is delete_workspace's workspace_deletions row, which
 * carries a SHA-256 digest of the owner address and not the address.
 */
import { normSignupEmail } from "./signup-gate.ts";
import { logInternalError } from "./client-error.ts";
import { requireOwnerMutation } from "./iam.ts";
import type { AuthOk } from "./auth.ts";

/** What the door answers: the status and the body the handler returns as-is. */
export type DeletionOutcome = { status: number; body: Record<string, unknown> };

/* Duck-typed on purpose — see workspace-lookup.ts on why a union with
 * SupabaseClient cost this deployment its whole type check. */
type Client = { from: (table: string) => any };

type Company = { workspace_id: string; name: string };

const out = (body: Record<string, unknown>, status = 200): DeletionOutcome => ({ status, body });

/* The companies this address owns, oldest first — the order `workspaceForEmail`
 * resolves a session in, so the first of these is the one this session's
 * `delete_workspace` block deletes — and the number of OTHER founders' teams it
 * is listed on. `workspacesForEmail` now throws on a failed read (C4,
 * 2026-09-27) rather than answering `[]`; the two questions are still asked
 * here with their own columns and their errors kept, because a deletion needs
 * the fault as a value it can refuse with, not an exception. */
async function readStanding(
  sr: Client,
  email: string,
): Promise<{ owned: Company[]; listedElsewhere: number } | { fault: string }> {
  const { data: ownedRows, error: ownedErr } = await sr
    .from("workspaces")
    .select("id, name")
    .eq("owner_email", email)
    .order("created_at", { ascending: true });
  /* A `fault` is a sentence the caller reads, so the database's own words go
   * to the log and never into it (F90). */
  if (ownedErr) {
    logInternalError("delete_account", ownedErr);
    return { fault: "the companies this address owns could not be read" };
  }
  const { data: listedRows, error: listedErr } = await sr
    .from("workspaces")
    .select("id, owner_email")
    .contains("member_emails", [email]);
  if (listedErr) {
    logInternalError("delete_account", listedErr);
    return { fault: "the teams this address is on could not be read" };
  }
  /* A read that names no error and returns no rows array is not "owns
   * nothing". Coercing it to [] here would delete the account while a company
   * the user owns still stands, so it is a fault like any other. */
  if (!Array.isArray(ownedRows)) return { fault: "the read of the companies this address owns returned no rows" };
  if (!Array.isArray(listedRows)) return { fault: "the read of the teams this address is on returned no rows" };
  const owned = (ownedRows as Array<Record<string, unknown>>)
    .map((w) => ({ workspace_id: String(w.id), name: String(w.name ?? "") }));
  const ownedIds = new Set(owned.map((w) => w.workspace_id));
  const listedElsewhere = (listedRows as Array<Record<string, unknown>>)
    .filter((w) => !ownedIds.has(String(w.id)) && normSignupEmail(w.owner_email) !== email)
    .length;
  return { owned, listedElsewhere };
}

/* `said` is always this file's own sentence — `readStanding` logs the
 * database's and hands back one of ours. */
const unreadable = (said: string, removedSoFar: string, workspaces: Record<string, unknown>[] = []) => out({
  error: `could not read the companies this account owns or belongs to: ${said}`,
  reason: "workspace_read_failed",
  account_deleted: false,
  workspaces,
  do: `Retry — an account whose companies cannot be seen is not deleted blind. ${removedSoFar}`,
}, 503);

/**
 * BEFORE ANYTHING IS REMOVED. Called by the door after the principal and the
 * owner gate. Refusals, in the order a reader meets them — nothing is removed
 * by any of them:
 *
 *   1. `confirm_account` is not the address this session signed in with
 *                                           400 confirm_mismatch
 *   2. the companies the user owns or is listed on could not be read
 *                                           503 workspace_read_failed
 *   3. the user owns no company and sits on another founder's team — the member the
 *      door's gate refuses, refused again from rows read with their errors
 *      kept                                 403 owner_only
 *   4. the user owns a company and sent no `confirm` — the field `delete_workspace`
 *      takes, the company's name typed back
 *                                           409 owns_workspaces
 *   5. the company this session resolved to is not the oldest one the user owns —
 *      the rows moved between two reads     503 workspace_read_failed
 *
 * A `confirm` that is present and WRONG is not refused here: the
 * `delete_workspace` block refuses it (400 confirm_mismatch) by the same
 * comparison it makes for a company deleted on its own.
 */
export async function prepareAccountDeletion(
  sr: Client,
  opts: { email: string; confirmAccount: unknown; confirm: unknown; resolvedWorkspaceId: unknown },
): Promise<{ refusal: DeletionOutcome } | { owned: Company[]; listedElsewhere: number }> {
  const email = normSignupEmail(opts.email);
  if (!email || normSignupEmail(opts.confirmAccount) !== email) {
    return {
      refusal: out({
        error: "confirm_account must be the address this session signed in with",
        reason: "confirm_mismatch",
        do: "Send your sign-in address as `confirm_account` — nothing was removed",
      }, 400),
    };
  }

  const standing = await readStanding(sr, email);
  if ("fault" in standing) return { refusal: unreadable(standing.fault, "Nothing was removed.") };
  const { owned, listedElsewhere } = standing;

  if (!owned.length && listedElsewhere) {
    return {
      refusal: out({
        error: "owner only — members cannot delete_account",
        reason: "owner_only",
        do: "This address is on the team of a company it does not own. Who is on a team is that company's owner's "
          + "decision, and no door on this plane removes a teammate yet — so this account cannot be deleted from here. Nothing was removed",
      }, 403),
    };
  }

  if (owned.length && !(typeof opts.confirm === "string" && opts.confirm)) {
    return {
      refusal: out({
        error: owned.length === 1
          ? "this account still owns a company, and it is deleted with the account only when its name is typed back"
          : `this account still owns ${owned.length} companies, and each is deleted with the account only when its name is typed back`,
        reason: "owns_workspaces",
        account_deleted: false,
        workspaces: owned,
        next: owned[0],
        do: "Send `confirm` as the name of the company under `next`, character for character, the way deleting a company "
          + "from Settings asks for it — one company per call, oldest first. Or delete each company from Settings first. Nothing was removed",
      }, 409),
    };
  }

  /* THE SESSION AND THE ROWS MUST AGREE, in both directions. `null` is a real
   * input — the door passes it for the placeholder session `resolveAuth`
   * builds when the user has no company — and it is refused here when the user owns
   * one: routed on, a null workspace would fall into the auto-create block
   * the door exists to stay out of. And a session that resolved to a company
   * while the read found none owned is the same disagreement the other way
   * round; deleting the account on that read would be deleting it blind. */
  const resolved = opts.resolvedWorkspaceId == null || opts.resolvedWorkspaceId === ""
    ? null
    : String(opts.resolvedWorkspaceId);
  if (owned.length && resolved !== owned[0].workspace_id) {
    return {
      refusal: unreadable("the company this session resolved to is not the oldest one this address owns", "Nothing was removed."),
    };
  }
  if (!owned.length && resolved !== null) {
    return {
      refusal: unreadable("this session resolved to a company, and the read found no company this address owns", "Nothing was removed."),
    };
  }

  return { owned, listedElsewhere };
}

/**
 * AFTER THEIR COMPANY IS GONE — or at once, when the user owned none. `company` is the
 * body `delete_workspace` returned for the company this call deleted, or null.
 *
 *   the user still owns another company         409 owns_workspaces — the account
 *                                          is KEPT, and `next` names the
 *                                          company the next call deletes
 *   that could not be read                 503 workspace_read_failed — kept
 *   the Auth admin API refused or threw    500 account_delete_failed — kept
 *   the auth user is deleted               200
 */
export async function finishAccountDeletion(
  sr: Client,
  opts: {
    email: string;
    userId: string;
    company: Record<string, unknown> | null;
    deleteAuthUser: (userId: string) => Promise<{ error: { message?: string } | null }>;
  },
): Promise<DeletionOutcome> {
  const email = normSignupEmail(opts.email);
  const workspaces = opts.company ? [opts.company] : [];
  const removedSoFar = opts.company
    ? "The company in `workspaces` WAS deleted; the account was not."
    : "Nothing was removed.";

  const standing = await readStanding(sr, email);
  if ("fault" in standing) return unreadable(standing.fault, removedSoFar, workspaces);

  if (standing.owned.length) {
    return out({
      ok: false,
      account_deleted: false,
      reason: "owns_workspaces",
      error: `this account still owns ${standing.owned.length === 1 ? "a company" : `${standing.owned.length} companies`}, so it was not deleted`,
      workspaces,
      remaining: standing.owned,
      next: standing.owned[0],
      do: `${removedSoFar} Send delete_account again with \`confirm\` as the name of the company under \`next\` — a company already deleted is not asked for again`,
    }, 409);
  }

  /* The Auth API's own sentence goes to the log, never the body (F90). */
  let authFailed = false;
  try {
    const { error } = await opts.deleteAuthUser(opts.userId);
    if (error) {
      authFailed = true;
      logInternalError("delete_account", error);
    }
  } catch (e) {
    authFailed = true;
    logInternalError("delete_account", e);
  }
  if (authFailed) {
    return out({
      ok: false,
      account_deleted: false,
      reason: "account_delete_failed",
      error: "the sign-in account could not be deleted — the Auth service refused or failed; the details were written to the function log",
      workspaces,
      /* The retry is offered only where it can work. With their companies gone,
       * an address still on another founder's team resolves as that team's
       * member, and the door's gate refuses a member — so for them this is a
       * dead end on this plane, and the answer says so. */
      do: standing.listedElsewhere && opts.company
        ? `${removedSoFar} This address is still on the team of a company it does not own, so a retry from this session `
          + "will be refused as a member — no door on this plane finishes this today"
        : `${removedSoFar} Retry delete_account`,
    }, 500);
  }

  /* WHAT OUTLIVES THE ACCOUNT, said in the same breath as the success — and
   * only what this door measured on its way, not an inventory of the plane. */
  const kept: string[] = [];
  if (opts.company) {
    kept.push("The deletion record of the company in workspace_deletions: its name, a SHA-256 digest of the owner "
      + "address (never the address), the id of the account that deleted it, when, and what the cascade removed.");
    const orphaned = (opts.company.orphaned ?? {}) as Record<string, number | null>;
    if (Object.values(orphaned).some((n) => (n ?? 0) > 0)) {
      kept.push("Payment receipts, listed under `orphaned`, with the company removed from them so a payment cannot be spent twice.");
    }
  }
  if (standing.listedElsewhere) {
    kept.push(`This address on the team list of ${standing.listedElsewhere === 1 ? "one company" : `${standing.listedElsewhere} companies`} `
      + "this account did not own — that list is its owner's, and nothing here edits another founder's company.");
  }
  return out({
    ok: true,
    account_deleted: true,
    workspaces,
    still_listed_on: standing.listedElsewhere,
    kept,
    scope: "This door deleted the account and the companies it owned, and searched nothing else for this address.",
    note: opts.company
      ? "Deleted: your sign-in account, and the last company it owned."
      : "Deleted: your sign-in account. It owned no company.",
    next: "This session stops working on its next call.",
  });
}

/** What the door carries from `openAccountDeletion` into the `delete_workspace` block. */
export type AccountDeletion = { userId: string };

type DeleteAuthUser = (userId: string) => Promise<{ error: { message?: string } | null }>;

/**
 * THE DOOR, as a function the tests can execute. `workspace/index.ts` calls
 * this for `delete_account` and does exactly one of two things with the
 * answer — returns `respond`, or routes into its `delete_workspace` block
 * carrying `route` — so every decision about who may delete an account, and
 * whether the account is deleted at once, is made here and not in glue a
 * source grep would have to stand in for. The handler also makes refusals 1
 * and 2 itself, before calling this, because the plane's gate suite reads the
 * handler for them; they are repeated here so that they execute under test.
 *
 *   1. not a browser session          403 browser_owner_required — a machine
 *      credential deleting a person is the worker acting as the Governor
 *      (§19), and it cannot be undone
 *   2. the owner gate (`requireOwnerMutation`, iam.ts) on the company this
 *      session resolved to            403 owner_only
 *   3. the session names no account id
 *                                      401
 *   4. `prepareAccountDeletion`'s refusals (above)
 *   5. the user owns no company            `finishAccountDeletion` at once — the
 *                                      account is deleted, or the answer says
 *                                      why not
 *   6. the user owns one                   `route` — the caller deletes the oldest
 *                                      company through its own
 *                                      `delete_workspace` block and hands that
 *                                      block's answer to `answerDeleteWorkspace`
 */
export async function openAccountDeletion(
  sr: Client,
  opts: {
    auth: AuthOk;
    workspace: Record<string, unknown> | null | undefined;
    body: Record<string, unknown>;
    deleteAuthUser: DeleteAuthUser;
  },
): Promise<{ respond: DeletionOutcome } | { route: AccountDeletion }> {
  const { auth, workspace, body } = opts;
  if (auth.mode !== "user_jwt") {
    return {
      respond: out({
        error: "a machine credential cannot delete a person's sign-in account",
        reason: "browser_owner_required",
        do: "Only the person signed in can delete their own account, from their own browser session",
      }, 403),
    };
  }
  const iam = requireOwnerMutation(auth, "delete_account", (workspace ?? undefined) as Record<string, unknown>);
  if (!iam.ok) return { respond: out({ error: iam.error, reason: iam.reason }, iam.status) };
  const userId = auth.userId;
  if (!userId) {
    return { respond: out({ error: "this session names no account id — sign in again; nothing was removed" }, 401) };
  }
  const ready = await prepareAccountDeletion(sr, {
    email: auth.email,
    confirmAccount: body.confirm_account,
    confirm: body.confirm,
    resolvedWorkspaceId: workspace?._pending_ensure ? null : workspace?.id,
  });
  if ("refusal" in ready) return { respond: ready.refusal };
  if (!ready.owned.length) {
    return {
      respond: await finishAccountDeletion(sr, {
        email: auth.email, userId, company: null, deleteAuthUser: opts.deleteAuthUser,
      }),
    };
  }
  return { route: { userId } };
}

/**
 * THE `delete_workspace` BLOCK'S ANSWER, whichever door it was reached by.
 * The block always returns through this, so the hand-off to the account half
 * is not a branch in the handler:
 *
 *   `accountDeletion` null — plain `delete_workspace`: the company body as the
 *                            block built it, 500 when its deletion record
 *                            could not be written, 200 otherwise
 *   the record could not be written
 *                          — 500, the company body and `account_deleted:
 *                            false`: a company whose deletion is unrecorded
 *                            stops the account deletion
 *   otherwise              — `finishAccountDeletion`
 */
export async function answerDeleteWorkspace(
  sr: Client,
  opts: {
    accountDeletion: AccountDeletion | null;
    email: string;
    company: Record<string, unknown>;
    auditFailed: boolean;
    deleteAuthUser: DeleteAuthUser;
  },
): Promise<DeletionOutcome> {
  if (!opts.accountDeletion) return out(opts.company, opts.auditFailed ? 500 : 200);
  if (opts.auditFailed) return out({ ...opts.company, account_deleted: false }, 500);
  return await finishAccountDeletion(sr, {
    email: opts.email,
    userId: opts.accountDeletion.userId,
    company: opts.company,
    deleteAuthUser: opts.deleteAuthUser,
  });
}

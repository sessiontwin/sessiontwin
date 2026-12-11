/**
 * SETTINGS → TEAM: WHO IS ON IT, AND IS ANYTHING WORKING FOR IT.
 *
 * Pure presentation for two plane answers, so every sentence the founder reads
 * here is decided by a function a test can hold without a browser:
 *
 *   · the team list — `workspace` `get` returns `owner_email` and
 *     `member_emails` (index.ts `withOwnFacts`); `remove_member` takes one
 *     address out. There are no roles beyond owner and member on either plane,
 *     and the owner cannot be removed: the plane refuses it (`last_owner` on
 *     Supabase, "cannot remove the workspace owner" on Base44), so this screen
 *     never offers it. A member is shown no Remove control at all — the plane
 *     would refuse them too, and a button that can only fail is a lie about
 *     what the user may do.
 *
 *   · the worker pulse — `workspace` `worker_pulse` (owner only, Supabase
 *     only), whose fields are documented in
 *     `supabase/functions/_shared/worker-pulse.ts`. That handler refuses
 *     rather than report a zero when a read fails, so a number that arrives is
 *     measured; a field that arrives as null is UNKNOWN here, never 0 and
 *     never "healthy" (§38, `honest-display.js`).
 *
 * Nothing here calls the network and nothing here reads a clock of its own.
 */
import { UNKNOWN } from "./honest-display.js";

/** The warning starts this long before the soonest credential expires. */
export const EXPIRY_WARNING_S = 7 * 24 * 60 * 60;

/**
 * The command that re-links a Mac — and the one thing it does NOT do.
 *
 * Measured 2026-10-07: every date `worker_pulse` reports is a SERVICE token's
 * (`service_tokens.expires_at`, `stsa_…`). `morning connect`
 * (morning/lib/device-connect.js) re-links the Mac's CLI token (`stwin_…`,
 * `workspaces.cli_token_hash`), which has no expiry column, and mints no
 * service token. The worker prefers `SESSIONTWIN_SERVICE_TOKEN` over the
 * linked token (morning/lib/watch.js `resolveMachineAdvanceToken`), so after
 * `morning connect` an expiring service token is still the one in use. On
 * this plane no edge function inserts a service token (iam.ts, "NOT MINTABLE
 * TODAY"); the one mint is the operator script
 * `supabase/scripts/cutover-morning.mjs`. So the screen names the command
 * only to say it is not the remedy, and says plainly that no self-serve
 * remedy exists — it never prescribes one that would not work (§38).
 */
export const MAC_RELINK_COMMAND = "morning connect";

/**
 * The same command, spelled where a stranger's Mac actually has it.
 *
 * MAC_RELINK_COMMAND is the command's NAME, and stays the name: it is what the
 * sentences above say it does not do. It is not something the user can type. The
 * Connect helper (helpers/macos/connect.sh, `install_bundled_worker`) installs
 * the worker with `npm install --prefix ~/.sessiontwin/worker` (WORKER_HOME,
 * unless SESSIONTWIN_WORKER_HOME overrides it) and puts nothing on PATH — never
 * `-g`, never sudo. So on their Mac a bare `morning connect` is exit 127. npm
 * links the package's `bin` into `<prefix>/node_modules/.bin/`, so this path
 * runs (measured 2026-10-11: a packed package with the same `bin` entry,
 * installed the helper's way into a scratch HOME, ran from this path with exit
 * 0). Every sentence that hands them the re-link command hands them this one.
 */
export const MAC_RELINK_COMMAND_INSTALLED = `~/.sessiontwin/worker/node_modules/.bin/${MAC_RELINK_COMMAND}`;

/** Said once under the panel, whatever the dates are. */
export const RELINK_IS_NOT_RENEWAL =
  `These dates belong to service tokens. ${MAC_RELINK_COMMAND} re-links your machine's own token, `
  + "which has no expiry date on record — it does not renew a service token.";

/**
 * The way out, as far as it exists today.
 *
 * Said of what morning measurably does (2026-10-07): the one place a worker
 * reads SESSIONTWIN_SERVICE_TOKEN is the company clock — `driveManagementTick`
 * and `companyClockCheck` through `resolveMachineAdvanceToken`
 * (morning/lib/watch.js) — and there it is used before the linked token.
 * Claims and step reports ride the linked token. An earlier sentence said "a
 * worker that has a service token set uses it before the linked token",
 * which is wider than that.
 *
 * RE-MEASURED 2026-10-12 (Company OS stage 2): the plane now mints ONE kind
 * of service token: the owner's `workspace` action for a hosted worker's
 * credential, with fixed scopes. So the earlier "This plane has no way for you
 * to issue a new service token yet" became false. What stays true is that no
 * screen in this app offers that door, or any other mint. The pinned test in
 * test/settings-shows-the-team-and-its-workers.test.js goes red if a second
 * mint appears, if the hosted mint disappears, or if a screen names it.
 */
const NO_SELF_SERVE_MINT =
  `${MAC_RELINK_COMMAND} will not renew it: it re-links the machine's own token, and a worker with a `
  + "service token set drives the company clock with that service token before the linked one. "
  + "No screen in this app issues a new service token yet. The plane can mint one only for a hosted worker, "
  + "and nothing here offers that door.";

function normEmail(v) {
  return String(v ?? "").trim().toLowerCase();
}

/**
 * The rows the Members list renders, owner first.
 *
 * Only addresses the plane returned. The owner is added when the plane's
 * `member_emails` does not carry them (an older row), because `owner_email` is
 * on the same answer — it is not invented. `canRemove` is true only when the
 * VIEWER is the owner and the row is not the owner.
 *
 * @param {{ owner_email?: unknown, member_emails?: unknown } | null | undefined} ws
 * @param {boolean} viewerIsOwner
 * @returns {{ email: string, isOwner: boolean, canRemove: boolean }[]}
 */
export function teamRows(ws, viewerIsOwner) {
  if (!ws || typeof ws !== "object") return [];
  const owner = normEmail(ws.owner_email);
  const seen = new Set();
  const rows = [];
  const push = (raw) => {
    const email = String(raw ?? "").trim();
    const key = normEmail(email);
    if (!key || seen.has(key)) return;
    seen.add(key);
    const isOwner = Boolean(owner) && key === owner;
    rows.push({ email, isOwner, canRemove: mayRemoveMember(viewerIsOwner, email, ws.owner_email) });
  };
  if (owner) push(ws.owner_email);
  for (const m of Array.isArray(ws.member_emails) ? ws.member_emails : []) push(m);
  return rows;
}

/**
 * May the viewer be offered Remove on this address?
 *
 * Owner viewer, a real address, and not the company's owner. An unknown owner
 * (no `owner_email` on the answer) offers nothing: if the screen cannot tell
 * who the owner is, it cannot promise it is not offering to remove them.
 */
export function mayRemoveMember(viewerIsOwner, email, ownerEmail) {
  const target = normEmail(email);
  const owner = normEmail(ownerEmail);
  return Boolean(viewerIsOwner === true && target.includes("@") && owner && target !== owner);
}

/**
 * Who is looking: "owner", "member", or "unknown" while the company has not
 * been read. Settings starts with `isOwner` false before the first answer, so
 * a role taken from that flag alone would tell the owner, for a moment, that
 * the user is a member. Unknown renders neither the owner's controls nor the
 * member's explanation.
 */
export function viewerRole(ws, isOwner) {
  if (!ws || typeof ws !== "object" || !normEmail(ws.owner_email)) return "unknown";
  return isOwner === true ? "owner" : "member";
}

/** The question asked before anything is sent. */
export function removeConfirmQuestion(email) {
  return `Remove ${String(email ?? "").trim()} from this team?`;
}

/**
 * The plane's refusal, verbatim.
 *
 * `invoke` (web/api.js) throws an Error whose message is the server's `error`
 * plus any `hint`, and keeps the parsed body on `.data`. The body's own `error`
 * is preferred so nothing is appended to what the plane said; `do`, when the
 * plane names a way out, is returned beside it rather than spliced in.
 *
 * @returns {{ error: string, do: string | null }}
 */
export function refusalText(errOrBody) {
  const body = errOrBody && typeof errOrBody === "object" && errOrBody.data && typeof errOrBody.data === "object"
    ? errOrBody.data
    : errOrBody;
  const said = body && typeof body === "object" && typeof body.error === "string" && body.error.trim()
    ? body.error
    : (errOrBody instanceof Error && errOrBody.message ? errOrBody.message : null);
  const way = body && typeof body === "object" && typeof body.do === "string" && body.do.trim() ? body.do : null;
  return {
    error: said || "The plane refused and did not say why.",
    do: way,
  };
}

/**
 * Seconds as a founder reads them. Unknown in, Unknown out — never "0
 * seconds", never "just now" for a value nobody measured.
 */
export function formatAge(seconds) {
  if (seconds === null || seconds === undefined || seconds === "") return UNKNOWN;
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return UNKNOWN;
  const unit = (n, word) => `${n} ${word}${n === 1 ? "" : "s"} ago`;
  if (s < 60) return unit(Math.floor(s), "second");
  if (s < 3600) return unit(Math.floor(s / 60), "minute");
  if (s < 86400) return unit(Math.floor(s / 3600), "hour");
  return unit(Math.floor(s / 86400), "day");
}

/** An ISO instant as its UTC calendar date, or Unknown. */
export function formatDate(iso) {
  if (iso === null || iso === undefined || iso === "") return UNKNOWN;
  const t = Date.parse(String(iso));
  if (!Number.isFinite(t)) return UNKNOWN;
  return `${new Date(t).toISOString().slice(0, 10)} (UTC)`;
}

const HEARTBEAT_ABSENT = Object.freeze({
  no_linked_machine_has_reported: "no linked machine has reported yet",
});

/* EVERY DATE HERE IS `service_tokens.expires_at` (worker-pulse.ts reads that
 * table and nothing else for a date), so every sentence names a SERVICE TOKEN.
 * Until 2026-10-07 they said "machine credential", which also names the linked
 * Mac's own token — one with no expiry column that cannot have expired — so
 * "every machine credential on record has expired" was false on any company
 * whose Mac was linked. */
const EXPIRY_ABSENT = Object.freeze({
  no_service_token_on_record: "no service token is on record, so no expiry date is",
  no_unexpired_token_with_an_expiry: "no unexpired service token carries an expiry date",
  every_token_on_record_has_expired: "every service token on record has expired",
});

/* The same reasons when the plane read only the newest credentials
 * (`service_tokens_truncated`): "on record" would claim the older ones too. */
const EXPIRY_ABSENT_CUT = Object.freeze({
  no_unexpired_token_with_an_expiry: "no unexpired service token among those read carries an expiry date",
  every_token_on_record_has_expired: "every service token read has expired; older ones were not read",
});

const CLI_ABSENT = Object.freeze({
  cli_token_has_no_expiry_on_record: "linked — no expiry date is on record; it lasts until it is revoked",
  no_cli_token_linked: "no machine is linked",
});

/**
 * Every line the Workers panel renders, from one `worker_pulse` answer.
 *
 * `pulse` is the handler's body, or null when there is none (not read yet, a
 * refusal, a member's view). With no body every field is Unknown and no
 * warning is raised: silence about expiry is not reassurance, but neither is a
 * warning about a date nobody read.
 *
 * @param {Record<string, any> | null | undefined} pulse
 */
export function workerPulseLines(pulse) {
  const ok = Boolean(pulse && typeof pulse === "object" && pulse.ok === true);
  if (!ok) {
    return {
      measured: false,
      heartbeat: UNKNOWN,
      liveWorkers: UNKNOWN,
      expiry: UNKNOWN,
      macCredential: UNKNOWN,
      warning: null,
    };
  }

  const absentHb = HEARTBEAT_ABSENT[pulse.last_heartbeat_absent_because];
  const age = formatAge(pulse.last_heartbeat_age_s);
  const heartbeat = age === UNKNOWN && absentHb ? `${UNKNOWN} — ${absentHb}` : age;

  let liveWorkers = UNKNOWN;
  const live = pulse.live_workers;
  if (typeof live === "number" && Number.isInteger(live) && live >= 0) {
    const windowS = Number(pulse.live_window_s);
    const within = Number.isFinite(windowS) && windowS > 0
      ? ` reported within the last ${windowS >= 120 ? `${Math.round(windowS / 60)} minutes` : `${windowS} seconds`}`
      : "";
    liveWorkers = `${pulse.live_workers_is_floor === true ? "at least " : ""}${live}${within}`;
  }

  const cred = pulse.credentials && typeof pulse.credentials === "object" ? pulse.credentials : null;
  let expiry = UNKNOWN;
  let warning = null;
  if (cred) {
    const soonest = cred.soonest_expires_at;
    const inS = cred.soonest_expires_in_s;
    /* The plane reads the newest credentials only (WORKER_PULSE_TOKEN_CAP,
     * newest created first). When it says it cut the list, an older credential
     * it did not read may expire sooner — so the date is "the soonest among
     * those read", never "the soonest". */
    const cut = cred.service_tokens_truncated === true;
    const readN = Array.isArray(cred.service_tokens) ? cred.service_tokens.length : null;
    const cutNote = readN ? `the soonest among the ${readN} newest service tokens read; older ones were not read, so one of them may expire sooner` : "older service tokens were not read, so one of them may expire sooner";
    if (soonest) {
      const date = formatDate(soonest);
      expiry = date !== UNKNOWN && cut ? `${date} — ${cutNote}` : date;
      if (date !== UNKNOWN && typeof inS === "number" && Number.isFinite(inS) && inS <= EXPIRY_WARNING_S) {
        const row = Array.isArray(cred.service_tokens)
          ? cred.service_tokens.find((t) => t && t.expires_at === soonest && typeof t.prefix === "string" && t.prefix)
          : null;
        /* The plane stores token_prefix already ending in "…" (the hosted
         * mint and cutover-morning both write slice + "…"); one ellipsis is
         * said, never two. */
        const which = row ? `Service token ${row.prefix.replace(/…+$/, "")}…` : "A service token";
        warning = `${which} expires on ${date}. ${NO_SELF_SERVE_MINT}`;
      }
    } else {
      const why = (cut ? EXPIRY_ABSENT_CUT[cred.soonest_absent_because] : null) || EXPIRY_ABSENT[cred.soonest_absent_because];
      expiry = why ? `${UNKNOWN} — ${why}` : UNKNOWN;
      if (cred.soonest_absent_because === "every_token_on_record_has_expired") {
        warning = `${cut ? "Every service token read has expired" : "Every service token on record has expired"}. ${NO_SELF_SERVE_MINT}`;
      }
    }
  }

  const cli = cred && cred.cli_token && typeof cred.cli_token === "object" ? cred.cli_token : null;
  const macCredential = cli && CLI_ABSENT[cli.expires_at_absent_because]
    ? CLI_ABSENT[cli.expires_at_absent_because]
    : UNKNOWN;

  return { measured: true, heartbeat, liveWorkers, expiry, macCredential, warning };
}

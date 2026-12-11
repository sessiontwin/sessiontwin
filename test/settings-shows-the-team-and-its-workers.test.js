/**
 * SETTINGS SHOWS THE TEAM AND ITS WORKERS.
 *
 * THE GAP (2026-10-07). Wave 1 gave the plane two owner-only actions —
 * `remove_member` (take an address off the team) and `worker_pulse` (last
 * heartbeat, live worker count, credential expiry) — and no screen called
 * either. Settings → Team listed `member_emails` with no way to remove anyone,
 * and nothing anywhere told the founder that their Mac had stopped reporting or
 * that its credential was about to lapse. A capability with no door is a
 * capability the user does not have.
 *
 * WHAT THIS FILE PROVES
 *   · the presentation helpers (`src/lib/team-and-workers.js`): Remove is
 *     offered to the owner only, never on the owner's own row, and never when
 *     the owner is unknown; every pulse field the plane did not measure reads
 *     Unknown — never 0, never "healthy"; the warning starts seven days before
 *     the soonest expiry, and it does NOT prescribe `morning connect`: every
 *     date the pulse reports is a service token's, and that command re-links
 *     only the Mac's CLI token (see MAC_RELINK_COMMAND in the helper); a date
 *     taken from a cut list says it is the soonest of those read;
 *   · the client calls (`src/lib/os-api.js`) hand back the plane's refusal
 *     sentence verbatim, `last_owner` included;
 *   · the Members list, MOUNTED from its real source with a stub of React's
 *     hooks (no jsdom here): pressing Remove sends nothing, only "Yes, remove"
 *     does, and a refusal is drawn as the plane's own sentence;
 *   · Settings.jsx gates the pulse read on owner AND Supabase, and shows
 *     neither the owner's controls nor the member's note before the company
 *     has been read;
 *   · the BUILT bundle carries all of it — source is not what the user opens.
 *
 * WHAT IT DOES NOT PROVE: that the plane's answers are right (the handlers
 * are graded under supabase/test/), or how the panel looks — no visual oracle
 * reads Settings.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import {
  EXPIRY_WARNING_S,
  MAC_RELINK_COMMAND,
  RELINK_IS_NOT_RENEWAL,
  formatAge,
  formatDate,
  mayRemoveMember,
  refusalText,
  removeConfirmQuestion,
  teamRows,
  viewerRole,
  workerPulseLines,
} from "../src/lib/team-and-workers.js";
import { UNKNOWN } from "../src/lib/honest-display.js";
import { fetchWorkerPulse, removeMember } from "../src/lib/os-api.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SETTINGS = readFileSync(join(ROOT, "src/pages/Settings.jsx"), "utf8");
const HANDLER = readFileSync(join(ROOT, "supabase/functions/workspace/index.ts"), "utf8");

const OWNER = "founder@co.test";
const MATE = "mate@co.test";

/** A pulse body shaped exactly as `workerPulse()` + the handler return it. */
function pulse(over = {}) {
  const base = {
    ok: true,
    workspace_id: "ws1",
    measured_at: "2026-10-07T12:00:00.000Z",
    last_heartbeat_at: "2026-10-07T11:58:00.000Z",
    last_heartbeat_age_s: 120,
    live_workers: 2,
    live_workers_is_floor: false,
    live_window_s: 300,
    machines_read: 2,
    machines_truncated: false,
    credentials: {
      cli_token: { linked: true, expires_at: null, expires_at_absent_because: "cli_token_has_no_expiry_on_record" },
      service_tokens: [],
      service_tokens_truncated: false,
      soonest_expires_at: "2026-11-30T00:00:00.000Z",
      soonest_expires_in_s: 60 * 86400,
    },
  };
  return {
    ...base,
    ...over,
    credentials: { ...base.credentials, ...(over.credentials || {}) },
  };
}

describe("the team list: owner vs member", () => {
  const ws = { owner_email: OWNER, member_emails: [OWNER, MATE] };

  it("the owner is offered Remove on a teammate and never on themselves", () => {
    const rows = teamRows(ws, true);
    assert.deepEqual(rows.map((r) => [r.email, r.isOwner, r.canRemove]), [
      [OWNER, true, false],
      [MATE, false, true],
    ]);
  });

  it("a member is offered Remove on nobody", () => {
    assert.ok(teamRows(ws, false).every((r) => r.canRemove === false));
  });

  it("the owner's row is matched case-blind, so a capitalised copy is still the owner", () => {
    const rows = teamRows({ owner_email: "Founder@Co.test", member_emails: [OWNER, MATE] }, true);
    assert.equal(rows.length, 2, "one person, one row");
    assert.equal(rows[0].canRemove, false);
  });

  it("an owner missing from member_emails is still shown, from owner_email on the same answer", () => {
    const rows = teamRows({ owner_email: OWNER, member_emails: [MATE] }, true);
    assert.deepEqual(rows.map((r) => r.email), [OWNER, MATE]);
    assert.equal(rows[0].isOwner, true);
  });

  it("an unknown owner offers nothing — the screen cannot promise it is not offering to remove them", () => {
    assert.equal(mayRemoveMember(true, MATE, ""), false);
    assert.equal(mayRemoveMember(true, MATE, null), false);
    assert.ok(teamRows({ member_emails: [OWNER, MATE] }, true).every((r) => r.canRemove === false));
  });

  it("only a strict true is an owner viewer, and only a real address is removable", () => {
    assert.equal(mayRemoveMember("yes", MATE, OWNER), false);
    assert.equal(mayRemoveMember(true, "not-an-address", OWNER), false);
    assert.equal(mayRemoveMember(true, MATE, OWNER), true);
  });

  it("no workspace is no rows, not a crash", () => {
    assert.deepEqual(teamRows(null, true), []);
  });

  it("the viewer's role is unknown until the company has been read — not 'member'", () => {
    assert.equal(viewerRole(null, false), "unknown", "Settings starts with isOwner false before the first answer");
    assert.equal(viewerRole({ member_emails: [MATE] }, false), "unknown", "no owner on the answer is no role");
    assert.equal(viewerRole(ws, false), "member");
    assert.equal(viewerRole(ws, true), "owner");
    assert.equal(viewerRole(ws, "yes"), "member", "only a strict true is the owner");
  });

  it("the confirm question names the address", () => {
    assert.equal(removeConfirmQuestion(MATE), `Remove ${MATE} from this team?`);
  });
});

describe("the plane's refusal is shown verbatim", () => {
  const LAST_OWNER = "This address is the company's owner, and a company keeps its one owner. Nothing was removed.";

  it("refusalText prefers the body's own sentence over an Error message with a hint appended", () => {
    const e = new Error(`${LAST_OWNER} some hint`);
    e.data = { error: LAST_OWNER, reason: "last_owner" };
    assert.deepEqual(refusalText(e), { error: LAST_OWNER, do: null });
  });

  it("refusalText carries the plane's `do` beside the error, not spliced into it", () => {
    const r = refusalText({ error: "membership changed", do: "Reload Settings → Team and remove the address again" });
    assert.equal(r.error, "membership changed");
    assert.equal(r.do, "Reload Settings → Team and remove the address again");
  });

  it("removeMember returns the plane's sentence when invoke throws (the Supabase client's path)", async () => {
    const client = {
      functions: {
        async invoke(name, body) {
          assert.equal(name, "workspace");
          assert.deepEqual(body, { action: "remove_member", workspace_id: "ws1", email: OWNER });
          const err = new Error(LAST_OWNER);
          err.response = { data: { error: LAST_OWNER, reason: "last_owner" }, status: 409 };
          throw err;
        },
      },
    };
    const res = await removeMember(client, "ws1", OWNER);
    assert.deepEqual(res, { removed: false, error: LAST_OWNER, do: null });
  });

  it("removeMember returns the plane's note on success", async () => {
    const note = "Removed from the team. Their next request no longer reaches this company.";
    const client = { functions: { invoke: async () => ({ data: { ok: true, removed: true, note, members: [OWNER] } }) } };
    assert.deepEqual(await removeMember(client, "ws1", MATE), { removed: true, note, members: [OWNER] });
  });

  it("fetchWorkerPulse turns a refusal into { ok: false, error } with the sentence verbatim", async () => {
    const said = "owner only — members cannot read the worker pulse";
    const client = {
      functions: {
        async invoke(_n, body) {
          assert.equal(body.action, "worker_pulse");
          const err = new Error(said);
          err.response = { data: { error: said, reason: "owner_only" }, status: 403 };
          throw err;
        },
      },
    };
    const res = await fetchWorkerPulse(client, "ws1");
    assert.equal(res.ok, false);
    assert.equal(res.error, said);
    assert.equal(workerPulseLines(res).liveWorkers, UNKNOWN, "a refusal is Unknown, never a zero");
  });

  it("the sentences this screen expects are the handler's own", () => {
    assert.ok(HANDLER.includes(LAST_OWNER), "the last_owner refusal moved — the expectation above is stale");
    assert.ok(HANDLER.includes('if (action === "worker_pulse")'));
    assert.ok(HANDLER.includes('if (action === "remove_member")'));
  });
});

describe("age and date wording", () => {
  it("formatAge speaks in the largest whole unit", () => {
    assert.equal(formatAge(0), "0 seconds ago");
    assert.equal(formatAge(1), "1 second ago");
    assert.equal(formatAge(59), "59 seconds ago");
    assert.equal(formatAge(60), "1 minute ago");
    assert.equal(formatAge(3599), "59 minutes ago");
    assert.equal(formatAge(7200), "2 hours ago");
    assert.equal(formatAge(86400 * 3 + 5), "3 days ago");
  });

  it("formatAge: unknown in, Unknown out — never 0 and never 'just now'", () => {
    for (const v of [null, undefined, "", NaN, -5, "soon"]) assert.equal(formatAge(v), UNKNOWN, String(v));
  });

  it("formatDate: the UTC calendar date, or Unknown", () => {
    assert.equal(formatDate("2026-10-14T23:30:00.000Z"), "2026-10-14 (UTC)");
    for (const v of [null, undefined, "", "not a date"]) assert.equal(formatDate(v), UNKNOWN);
  });
});

describe("the worker pulse panel", () => {
  it("no answer: every field Unknown, and no warning about a date nobody read", () => {
    for (const p of [null, undefined, { ok: false, error: "x" }, {}]) {
      const l = workerPulseLines(p);
      assert.equal(l.measured, false);
      assert.equal(l.heartbeat, UNKNOWN);
      assert.equal(l.liveWorkers, UNKNOWN);
      assert.equal(l.expiry, UNKNOWN);
      assert.equal(l.macCredential, UNKNOWN);
      assert.equal(l.warning, null);
    }
  });

  it("a measured answer reads as measured", () => {
    const l = workerPulseLines(pulse());
    assert.equal(l.heartbeat, "2 minutes ago");
    assert.equal(l.liveWorkers, "2 reported within the last 5 minutes");
    assert.equal(l.expiry, "2026-11-30 (UTC)");
    assert.equal(l.macCredential, "linked — no expiry date is on record; it lasts until it is revoked");
    assert.equal(l.warning, null, "sixty days out is not a warning");
  });

  it("a machine that never reported is Unknown with the reason, not '0 seconds ago'", () => {
    const l = workerPulseLines(pulse({
      last_heartbeat_at: null,
      last_heartbeat_age_s: null,
      last_heartbeat_absent_because: "no_linked_machine_has_reported",
      live_workers: 0,
    }));
    assert.equal(l.heartbeat, `${UNKNOWN} — no linked machine has reported yet`);
    assert.equal(l.liveWorkers, "0 reported within the last 5 minutes", "a measured zero is a zero");
  });

  it("a live count read from a cut list is a floor and says so", () => {
    assert.match(workerPulseLines(pulse({ live_workers: 50, live_workers_is_floor: true })).liveWorkers, /^at least 50 /);
  });

  it("a live count the plane did not send is Unknown, never 0", () => {
    const p = pulse();
    delete p.live_workers;
    assert.equal(workerPulseLines(p).liveWorkers, UNKNOWN);
    assert.equal(workerPulseLines(pulse({ live_workers: null })).liveWorkers, UNKNOWN);
  });

  it("the warning starts seven days before the soonest expiry, and names the credential", () => {
    assert.equal(EXPIRY_WARNING_S, 604800);
    const inside = workerPulseLines(pulse({ credentials: {
      soonest_expires_at: "2026-10-14T00:00:00.000Z",
      soonest_expires_in_s: EXPIRY_WARNING_S,
      service_tokens: [{ prefix: "stsa_ab12cd", expires_at: "2026-10-14T00:00:00.000Z", expired: false, expires_in_s: EXPIRY_WARNING_S }],
    } }));
    assert.match(inside.warning, /^Service token stsa_ab12cd… expires on 2026-10-14 \(UTC\)\. /);
    const outside = workerPulseLines(pulse({ credentials: { soonest_expires_at: "2026-10-14T00:00:01.000Z", soonest_expires_in_s: EXPIRY_WARNING_S + 1 } }));
    assert.equal(outside.warning, null);
  });

  /* The plane's token_prefix already ends in "…" (the hosted mint writes
   * raw.slice(0, 12) + "…", cutover-morning slice(0, 14) + "…"). Verifier
   * residual 2026-10-12: their warning read "stsa_xxxxxxx……". */
  it("a prefix the plane stored with its own ellipsis is said with one, never two", () => {
    const l = workerPulseLines(pulse({ credentials: {
      soonest_expires_at: "2026-10-14T00:00:00.000Z",
      soonest_expires_in_s: 3600,
      service_tokens: [{ prefix: "stsa_ab12cd3…", expires_at: "2026-10-14T00:00:00.000Z", expired: false, expires_in_s: 3600, purpose: "hosted_worker" }],
    } }));
    assert.match(l.warning, /^Service token stsa_ab12cd3… expires on 2026-10-14 \(UTC\)\. /);
    assert.doesNotMatch(l.warning, /……/);
  });

  /* THE REMEDY MUST BE TRUE (verifier finding, 2026-10-07). Every date the
   * pulse reports is `service_tokens.expires_at`; `morning connect` re-links
   * the CLI token, which has no expiry and is used only when no service token
   * is set. A warning that says "run morning connect" sends them to a command
   * that leaves the expiring credential in use. */
  it("no warning tells them to run morning connect — it does not renew a service token", () => {
    assert.equal(MAC_RELINK_COMMAND, "morning connect");
    const soon = workerPulseLines(pulse({ credentials: { soonest_expires_at: "2026-10-10T00:00:00.000Z", soonest_expires_in_s: 3 * 86400 } }));
    const gone = workerPulseLines(pulse({ credentials: { soonest_expires_at: null, soonest_expires_in_s: null, soonest_absent_because: "every_token_on_record_has_expired" } }));
    for (const l of [soon, gone]) {
      assert.ok(l.warning, "a warning is raised");
      assert.doesNotMatch(l.warning, /\brun morning connect\b/i, "the prescribed remedy would leave the expiring token in use");
      assert.match(l.warning, /morning connect will not renew it/);
      /* RE-MEASURED 2026-10-12: the plane gained one mint (a hosted worker's
       * credential, owner only), so "This plane has no way for you to issue a
       * new service token yet" turned false and is refused here. What the
       * warning says now is the part still true: no screen offers a mint. */
      assert.match(l.warning, /No screen in this app issues a new service token yet\. The plane can mint one only for a hosted worker, and nothing here offers that door\./,
        "no screen offers a mint, the plane's one mint is named for what it is, and the warning says so instead of inventing a door");
      assert.doesNotMatch(l.warning, /This plane has no way for you to issue a new service token/,
        "the plane mints a hosted worker's token now — the old sentence is false");
    }
    assert.doesNotMatch(RELINK_IS_NOT_RENEWAL, /\brun\b/i);
    assert.match(RELINK_IS_NOT_RENEWAL, /does not renew a service token/);
  });

  /* RE-MEASURED 2026-10-12 (Company OS stage 2, lane w1-plane-hosted-token).
   * This tripwire fired as written: `workspace` now inserts into
   * service_tokens (`mint_hosted_worker_token`, the owner's browser session
   * minting a hosted worker's credential with the linked Mac's FIXED scope
   * set). The warning's old "This plane has no way for you to issue a new
   * service token yet" was therefore false, and it was REWORDED in
   * src/lib/team-and-workers.js to what is measured: no screen in this app
   * issues one, and the plane mints one only for a hosted worker. This check
   * holds that sentence to the code in both directions: a second insert
   * anywhere, a mint that takes its scopes from the request, a mint that is
   * not the hosted worker's, the hosted mint disappearing, or any SPA surface
   * that names the mint turns it red, and the sentence must then be rewritten. */
  it("the claim about the plane holds: one edge function mints a service token, for a hosted worker only, and no screen offers it", () => {
    const iam = readFileSync(join(ROOT, "supabase/functions/_shared/iam.ts"), "utf8");
    assert.match(iam, /NOT MINTABLE TODAY/, "iam.ts no longer records that no edge function mints a service token — re-measure the wording");
    const inserts = [...HANDLER.matchAll(/from\("service_tokens"\)\s*\.insert\(/g)];
    assert.equal(inserts.length, 1,
      "the workspace handler mints service tokens in a place other than the hosted worker's mint, or not at all — the warning's 'the plane can mint one only for a hosted worker' is stale");
    const branch = HANDLER.indexOf('action === "mint_hosted_worker_token"');
    assert.ok(branch > 0 && branch < inserts[0].index, "the one service_tokens insert is not the hosted worker's mint — the warning's 'only for a hosted worker' is stale");
    const insertBody = HANDLER.slice(inserts[0].index, HANDLER.indexOf("})", inserts[0].index));
    assert.match(insertBody, /purpose: HOSTED_WORKER_PURPOSE/, "the mint no longer writes a hosted-worker token only");
    assert.match(insertBody, /\bscopes,/, "the mint's scopes are not the fixed set read above it");
    assert.match(HANDLER.slice(branch, inserts[0].index), /const scopes = \[\.\.\.HOSTED_WORKER_SCOPES\];/,
      "the mint takes its scopes from somewhere other than HOSTED_WORKER_SCOPES");
    const surfaces = [];
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const f = join(dir, e.name);
        if (e.isDirectory()) walk(f);
        else if (/\.(jsx?|tsx?)$/.test(e.name) && readFileSync(f, "utf8").includes("mint_hosted_worker_token")) surfaces.push(f);
      }
    };
    walk(join(ROOT, "src"));
    assert.deepEqual(surfaces, [], "a surface now offers them the mint — the warning's 'No screen in this app issues a new service token yet' is stale");
  });

  it("every credential expired is a warning; none with a date is Unknown with the reason and no warning", () => {
    const expired = workerPulseLines(pulse({ credentials: { soonest_expires_at: null, soonest_expires_in_s: null, soonest_absent_because: "every_token_on_record_has_expired" } }));
    assert.equal(expired.expiry, `${UNKNOWN} — every service token on record has expired`);
    assert.match(expired.warning, /^Every service token on record has expired\. /);
    const none = workerPulseLines(pulse({ credentials: { soonest_expires_at: null, soonest_expires_in_s: null, soonest_absent_because: "no_service_token_on_record" } }));
    assert.equal(none.expiry, `${UNKNOWN} — no service token is on record, so no expiry date is`);
    assert.equal(none.warning, null);
  });

  /* THE PLANE READS ONLY THE 20 NEWEST CREDENTIALS (WORKER_PULSE_TOKEN_CAP,
   * newest created first). An older one it did not read may expire sooner,
   * so a date from a cut list is "the soonest of those read", never "the
   * soonest" — the same rule the live count follows with "at least". */
  it("a cut credential list says its date is the soonest of those read", () => {
    const tokens = Array.from({ length: 20 }, (_, i) => ({ prefix: `stsa_${i}`, expires_at: "2026-11-30T00:00:00.000Z", expired: false, expires_in_s: 1 }));
    const cut = workerPulseLines(pulse({ credentials: { service_tokens: tokens, service_tokens_truncated: true } }));
    assert.equal(cut.expiry, "2026-11-30 (UTC) — the soonest among the 20 newest service tokens read; older ones were not read, so one of them may expire sooner");
    const whole = workerPulseLines(pulse({ credentials: { service_tokens: tokens, service_tokens_truncated: false } }));
    assert.equal(whole.expiry, "2026-11-30 (UTC)");
    const cutGone = workerPulseLines(pulse({ credentials: {
      soonest_expires_at: null, soonest_expires_in_s: null,
      soonest_absent_because: "every_token_on_record_has_expired", service_tokens_truncated: true,
    } }));
    assert.equal(cutGone.expiry, `${UNKNOWN} — every service token read has expired; older ones were not read`);
    assert.match(cutGone.warning, /^Every service token read has expired\. /, "'on record' would claim the unread ones too");
  });

  /* EVERY DATE IS service_tokens.expires_at, SO EVERY SENTENCE NAMES A SERVICE
   * TOKEN (verifier finding, 2026-10-07). The lines said "machine credential",
   * which also names the linked Mac's own token — no expiry column, cannot
   * expire — so on a company with a linked Mac "every machine credential on
   * record has expired" was false. Driven through the REAL pure core the
   * handler answers with (`_shared/worker-pulse.ts` workerPulse), from rows
   * shaped as the handler reads them from service_tokens. */
  it("from service_tokens rows to the screen: every expiry line names a service token, never the Mac's token", async () => {
    const { workerPulse } = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/worker-pulse.ts")).href);
    /* RE-MEASURED 2026-10-12: the read gained `purpose` (which tokens are a
     * hosted worker's, Company OS stage 2); the dates are still expires_at. */
    assert.match(HANDLER, /\.from\("service_tokens"\)\s*\.select\("token_prefix, expires_at, created_at, purpose"\)/,
      "worker_pulse no longer reads its dates from service_tokens.expires_at — re-measure what the dates are");
    const nowMs = Date.parse("2026-10-07T12:00:00.000Z");
    const lines = (serviceTokens, over = {}) => workerPulseLines({
      ok: true,
      ...workerPulse({ environments: [], serviceTokens, cliLinked: true, nowMs }),
      ...over,
    });
    const cases = {
      allExpired: lines([{ token_prefix: "stsa_old1", expires_at: "2026-10-01T00:00:00.000Z" }]),
      soon: lines([{ token_prefix: "stsa_soon", expires_at: "2026-10-09T00:00:00.000Z" },
        { token_prefix: "stsa_late", expires_at: "2027-01-01T00:00:00.000Z" }]),
      none: lines([]),
      undated: lines([{ token_prefix: "stsa_nodate", expires_at: null }]),
    };
    for (const [name, l] of Object.entries(cases)) {
      for (const field of ["expiry", "warning"]) {
        if (typeof l[field] === "string") {
          assert.doesNotMatch(l[field], /machine credential|\bcredentials? (read|among)/i,
            `${name}.${field} names a credential the date does not belong to: ${l[field]}`);
        }
      }
      assert.equal(l.macCredential, "linked — no expiry date is on record; it lasts until it is revoked",
        `${name}: the Mac's own token is linked and undated in every case`);
    }
    assert.equal(cases.allExpired.expiry, `${UNKNOWN} — every service token on record has expired`);
    assert.match(cases.allExpired.warning, /^Every service token on record has expired\. /);
    assert.match(cases.soon.warning, /^Service token stsa_soon… expires on 2026-10-09 \(UTC\)\. /,
      "the warning names the soonest unexpired service token by its prefix, and its date");
    assert.equal(cases.soon.expiry, "2026-10-09 (UTC)");
    assert.equal(cases.none.expiry, `${UNKNOWN} — no service token is on record, so no expiry date is`);
    assert.equal(cases.none.warning, null);
    assert.equal(cases.undated.expiry, `${UNKNOWN} — no unexpired service token carries an expiry date`);
    assert.equal(cases.undated.warning, null);
  });

  it("the warning says where a service token is used before the linked one: the company clock, not every request", () => {
    const l = workerPulseLines(pulse({ credentials: { soonest_expires_at: "2026-10-10T00:00:00.000Z", soonest_expires_in_s: 3 * 86400 } }));
    assert.match(l.warning, /drives the company clock with that service token before the linked one/);
    assert.doesNotMatch(l.warning, /uses it before the linked token/,
      "morning reads SESSIONTWIN_SERVICE_TOKEN only for the company clock; claims ride the linked token");
  });

  it("no line the panel can render says healthy, OK, or all good", () => {
    const samples = [null, pulse(), pulse({ live_workers: 0, last_heartbeat_age_s: null })];
    for (const p of samples) {
      const text = Object.values(workerPulseLines(p)).filter((v) => typeof v === "string").join(" ");
      assert.doesNotMatch(text, /\bhealthy\b|\ball good\b|\bOK\b/i);
    }
  });
});

/* ── the Members list, mounted from its real source ─────────────────────── */

const require = createRequire(join(ROOT, "package.json"));

/**
 * A STUB OF REACT'S HOOKS, so a click can be driven without a DOM — the
 * pattern of a-founder-can-rule-on-a-skill-from-the-ui.test.js. The component
 * is the real one, transformed from Settings.jsx; JSX goes through the real
 * `react/jsx-runtime`, so every `onClick` below is the component's own.
 */
const HOOKS_STUB = "data:text/javascript;base64," + Buffer.from(`
  const H = () => globalThis.__teamTestHooks;
  export function useState(init) { return H().useState(init); }
  export function useEffect() {}
  export function useRef(v) { return { current: v }; }
  export function useMemo(fn) { return fn(); }
  export function useCallback(fn) { return fn; }
  export default { useState, useEffect, useRef, useMemo, useCallback };
`).toString("base64");

const loaded = new Map();
async function loadModule(absPath) {
  if (loaded.has(absPath)) return loaded.get(absPath);
  const { transformWithOxc } = await import("vite");
  const out = await transformWithOxc(readFileSync(absPath, "utf8"), absPath.split("/").pop(), {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(absPath);
  /* A stylesheet is the bundler's business, not this test's. */
  const code0 = out.code.replace(/^import\s+"[^"]+\.css";?\s*$/gm, "");
  /* Import statements only: page text such as `… from "Yes, remove"` is not one. */
  const IMPORT = /^((?:import|export)\s[^;]*?\sfrom\s*)"([^"]+)"/gm;
  const urls = new Map();
  for (const [, , spec] of code0.matchAll(IMPORT)) {
    if (urls.has(spec)) continue;
    if (spec === "react") urls.set(spec, HOOKS_STUB);
    else if (spec.startsWith(".") && spec.endsWith(".jsx")) urls.set(spec, (await loadModule(join(dir, spec))).url);
    else if (spec.startsWith(".")) urls.set(spec, pathToFileURL(join(dir, spec)).href);
    else urls.set(spec, pathToFileURL(require.resolve(spec)).href);
  }
  const code = code0.replace(IMPORT, (_, head, spec) => `${head}"${urls.get(spec)}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  const entry = { url, mod: await import(url) };
  loaded.set(absPath, entry);
  return entry;
}

async function mountTeam(props) {
  const { mod } = await loadModule(join(ROOT, "src/pages/Settings.jsx"));
  assert.equal(typeof mod.TeamMembers, "function", "Settings.jsx no longer exports TeamMembers — the list cannot be driven");
  const state = [];
  const hooks = {
    i: 0,
    useState(init) {
      const k = this.i++;
      if (!(k in state)) state[k] = typeof init === "function" ? init() : init;
      return [state[k], (v) => { state[k] = typeof v === "function" ? v(state[k]) : v; }];
    },
  };
  let tree = null;
  const render = () => {
    globalThis.__teamTestHooks = hooks;
    hooks.i = 0;
    tree = mod.TeamMembers(props);
    return tree;
  };
  render();
  return { render, get tree() { return tree; } };
}

function walk(node, visit) {
  if (node === null || node === undefined || typeof node === "boolean") return;
  if (Array.isArray(node)) { for (const n of node) walk(n, visit); return; }
  if (typeof node !== "object") return;
  visit(node);
  walk(node.props?.children, visit);
}
const findAll = (tree, pred) => { const out = []; walk(tree, (n) => { if (pred(n)) out.push(n); }); return out; };
const textOf = (node) => {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.props?.children);
};
const byData = (tree, key, value) => findAll(tree, (n) => n.props && n.props[key] !== undefined && (value === undefined || n.props[key] === value));

/** A client that records every call, and answers with `answer(body)`. */
function fakeClient(answer) {
  const calls = [];
  return {
    calls,
    functions: {
      async invoke(name, body) {
        calls.push({ name, body });
        return answer(body);
      },
    },
  };
}

describe("the Members list, mounted: Remove asks, only 'Yes, remove' sends", () => {
  const ws = { id: "ws1", owner_email: OWNER, member_emails: [OWNER, MATE] };
  const LAST_OWNER = "This address is the company's owner, and a company keeps its one owner. Nothing was removed.";

  it("the owner sees Remove on their teammate and on nobody else", async () => {
    const m = await mountTeam({ ws, isOwner: true, client: fakeClient(() => ({ data: {} })), workspaceId: "ws1" });
    const asks = byData(m.tree, "data-remove-ask");
    assert.deepEqual(asks.map((b) => b.props["data-remove-ask"]), [MATE]);
    assert.equal(textOf(asks[0]).trim(), "Remove");
    assert.doesNotMatch(textOf(m.tree), /Only the owner can remove a teammate\./);
  });

  it("pressing Remove sends NOTHING — it only asks, naming the address", async () => {
    const client = fakeClient(() => ({ data: { ok: true, removed: true, members: [OWNER] } }));
    const m = await mountTeam({ ws, isOwner: true, client, workspaceId: "ws1" });
    const [ask] = byData(m.tree, "data-remove-ask", MATE);
    const ret = ask.props.onClick();
    if (ret && typeof ret.then === "function") await ret;
    await new Promise((r) => setImmediate(r));
    m.render();
    assert.equal(client.calls.length, 0, "Remove reached the plane without a confirmation");
    const [confirm] = byData(m.tree, "data-remove-confirm");
    assert.ok(confirm, "the confirmation is not drawn");
    assert.match(textOf(confirm), new RegExp(`Remove ${MATE.replace(".", "\\.")} from this team\\?`));
    assert.equal(byData(m.tree, "data-remove-ask", MATE).length, 0, "the plain Remove is replaced by the question");
  });

  it("Cancel sends nothing and puts Remove back", async () => {
    const client = fakeClient(() => ({ data: {} }));
    const m = await mountTeam({ ws, isOwner: true, client, workspaceId: "ws1" });
    byData(m.tree, "data-remove-ask", MATE)[0].props.onClick();
    m.render();
    byData(m.tree, "data-remove-cancel", MATE)[0].props.onClick();
    m.render();
    assert.equal(client.calls.length, 0);
    assert.equal(byData(m.tree, "data-remove-ask", MATE).length, 1);
    assert.equal(byData(m.tree, "data-remove-confirm").length, 0);
  });

  it("Yes, remove sends exactly one remove_member for that address, and draws the team the plane returned", async () => {
    const note = "Removed from the team. Their next request no longer reaches this company.";
    const client = fakeClient(() => ({ data: { ok: true, removed: true, note, members: [OWNER] } }));
    const changed = [];
    const m = await mountTeam({ ws, isOwner: true, client, workspaceId: "ws1", onTeamChanged: (w) => changed.push(w) });
    byData(m.tree, "data-remove-ask", MATE)[0].props.onClick();
    m.render();
    await byData(m.tree, "data-remove-yes", MATE)[0].props.onClick();
    m.render();
    assert.deepEqual(client.calls, [{ name: "workspace", body: { action: "remove_member", workspace_id: "ws1", email: MATE } }]);
    assert.equal(changed.length, 1);
    assert.deepEqual(changed[0].member_emails, [OWNER]);
    assert.equal(changed[0].id, "ws1", "the list drawn is this company's");
    assert.equal(findAll(m.tree, (n) => n.props?.className === "ok-msg").map(textOf).join(""), note);
  });

  it("a refusal is drawn as the plane's own sentence, verbatim, and its way out beside it", async () => {
    const DO = "Reload Settings → Team and remove the address again";
    const client = {
      calls: [],
      functions: {
        async invoke(name, body) {
          this.calls?.push?.({ name, body });
          const err = new Error(LAST_OWNER);
          err.response = { data: { error: LAST_OWNER, reason: "last_owner", do: DO }, status: 409 };
          throw err;
        },
      },
    };
    const m = await mountTeam({ ws, isOwner: true, client, workspaceId: "ws1" });
    byData(m.tree, "data-remove-ask", MATE)[0].props.onClick();
    m.render();
    await byData(m.tree, "data-remove-yes", MATE)[0].props.onClick();
    m.render();
    const [refusal] = byData(m.tree, "data-remove-refusal");
    assert.ok(refusal, "the refusal is not drawn at all");
    assert.equal(refusal.props.className, "err");
    assert.equal(textOf(refusal), LAST_OWNER, "the plane's sentence must reach the screen unchanged");
    assert.equal(textOf(byData(m.tree, "data-remove-do")[0]), DO);
  });

  /* A DOUBLE-CLICK IS TWO CLICKS ON THE BUTTON AS IT WAS DRAWN (verifier
   * finding, 2026-10-07). `disabled={removeBusy}` takes effect only on the
   * next draw, so both clicks here come from the same tree, before the first
   * request has answered — and only one may reach the plane. */
  it("a double-click on 'Yes, remove' sends ONE remove_member, not two", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const client = fakeClient(async () => {
      await gate;
      return { data: { ok: true, removed: true, note: "Removed.", members: [OWNER] } };
    });
    const m = await mountTeam({ ws, isOwner: true, client, workspaceId: "ws1", onTeamChanged: () => {} });
    byData(m.tree, "data-remove-ask", MATE)[0].props.onClick();
    m.render();
    const [yes] = byData(m.tree, "data-remove-yes", MATE);
    const first = yes.props.onClick();
    const second = yes.props.onClick();
    release();
    await Promise.all([first, second]);
    assert.equal(client.calls.length, 1,
      `a double-click sent ${client.calls.length} remove_member requests; the second must not leave while the first is in flight`);
  });

  it("CONTROL — once a removal has answered, the same button can send again (the guard is released, not stuck)", async () => {
    const client = {
      calls: [],
      functions: {
        async invoke(name, body) {
          client.calls.push({ name, body });
          const err = new Error(LAST_OWNER);
          err.response = { data: { error: LAST_OWNER, reason: "last_owner" }, status: 409 };
          throw err;
        },
      },
    };
    const m = await mountTeam({ ws, isOwner: true, client, workspaceId: "ws1" });
    byData(m.tree, "data-remove-ask", MATE)[0].props.onClick();
    m.render();
    const [yes] = byData(m.tree, "data-remove-yes", MATE);
    await yes.props.onClick();
    await yes.props.onClick();
    assert.equal(client.calls.length, 2, "after a refusal the guard stayed shut, so the user could never try again");
  });

  it("a member is offered Remove on nobody, and is told why", async () => {
    const client = fakeClient(() => ({ data: {} }));
    const m = await mountTeam({ ws, isOwner: false, client, workspaceId: "ws1" });
    assert.equal(byData(m.tree, "data-remove-ask").length, 0);
    assert.equal(byData(m.tree, "data-remove-yes").length, 0);
    assert.match(textOf(m.tree), /Only the owner can remove a teammate\./);
  });

  it("before the company is read, neither the owner's Remove nor the member's note is drawn", async () => {
    const m = await mountTeam({ ws: null, isOwner: false, client: fakeClient(() => ({ data: {} })), workspaceId: "ws1" });
    assert.equal(byData(m.tree, "data-remove-ask").length, 0);
    assert.doesNotMatch(textOf(m.tree), /Only the owner can remove a teammate/);
  });
});

describe("Settings.jsx wires the helpers, not a second copy of them", () => {
  const team = SETTINGS.slice(SETTINGS.indexOf('{tab === "team" && ('));

  it("the Team tab draws the mounted TeamMembers, keyed by company", () => {
    assert.match(team, /<TeamMembers\s+key=\{workspaceId \|\| ""\}/);
    assert.match(SETTINGS, /export function TeamMembers\(/);
    assert.match(SETTINGS, /teamRows\(ws, isOwner\)\.map\(/);
  });

  it("the plane is called to remove from one place only", () => {
    assert.equal([...SETTINGS.matchAll(/removeMember\(/g)].length, 1, "a second removeMember call is a second path around the confirmation");
    assert.ok(!SETTINGS.includes('"remove_member"'), "a raw remove_member invoke would bypass the confirmation");
  });

  it("the pulse is read only by an owner on the Supabase plane", () => {
    assert.match(SETTINGS, /const mayReadPulse = Boolean\(client && workspaceId && isOwner && isSupabase\)/);
    assert.match(SETTINGS, /if \(tab !== "team" \|\| !mayReadPulse\) return undefined;/);
    assert.match(SETTINGS, /fetchWorkerPulse\(client, workspaceId\)/);
    assert.match(SETTINGS, /const pulseLines = workerPulseLines\(pulse\)/);
  });

  it("the Workers panel waits for the role: unknown first, then member or owner", () => {
    assert.match(SETTINGS, /const role = viewerRole\(ws, isOwner\);/);
    assert.match(team, /role === "unknown" \? \(/);
    assert.match(team, /\) : role === "member" \? \(/);
  });

  it("each panel field is a workerPulseLines field, and the standing line is the true one", () => {
    for (const f of ["heartbeat", "liveWorkers", "expiry", "macCredential", "warning"]) {
      assert.ok(team.includes(`pulseLines.${f}`), `pulseLines.${f} is not rendered`);
    }
    assert.match(team, /\{RELINK_IS_NOT_RENEWAL\}/);
    assert.ok(!SETTINGS.includes("RECONNECT_COMMAND"));
  });
});

/* THE TEAM INVITE COPY SAYS WHAT THE DOOR DOES (verifier finding,
 * 2026-10-07). It promised every invitee would "sign in with the same email
 * and land in this workspace". Since F84 the `invite` handler does NOT write
 * an address that already reaches another company (one company per person),
 * and since 1946a07 its reply does not say which happened. So the copy states
 * the rule for everyone, and claims the landing only for the addresses the
 * door actually adds — without asking the reply to tell which is which. */
describe("Settings → Team: the invite copy is true for a person who already belongs to another company", () => {
  const team = SETTINGS.slice(SETTINGS.indexOf('{tab === "team" && ('));
  const flatTeam = team.replace(/\s+/g, " ");

  it("states the one-company rule, in the handler's own words", () => {
    const rule = "an address that already belongs to another company is not added to this one";
    assert.ok(flatTeam.includes(`A person belongs to one company here: ${rule}.`), "the copy no longer says who is not added");
    assert.ok(HANDLER.includes(`An address that already belongs to another company is not added to this one.`),
      "the handler's note changed — re-read what the door does before the copy repeats it");
  });

  it("no longer promises every invitee lands in this workspace", () => {
    assert.ok(!flatTeam.includes("they sign in with the same email and land in this workspace"),
      "the unconditional promise is back: an address in another company is not added and does not land here");
    assert.ok(flatTeam.includes("Any other address is added to this team and admitted to invite-only registration — they sign in with that email and land in this workspace."),
      "the landing is claimed only for the addresses the door adds");
  });

  it("does not ask the reply to say whether the address belongs to another company (F84 stays closed)", () => {
    assert.ok(flatTeam.includes("or already belongs to another company, is not said in the reply"));
    assert.ok(!SETTINGS.includes("already_in_another_company"), "the page reads the old refusal reason again");
  });
});

describe("THE ARTIFACT IS WHAT SHIPS, SO THE ARTIFACT IS WHAT IS CHECKED", () => {
  const ASSETS = join(ROOT, "dist", "assets");

  /** Every built chunk, or a failure that names the build. Never a skip. */
  function chunks() {
    assert.ok(
      existsSync(ASSETS),
      "NOT_MEASURED — dist/assets does not exist, so nothing about the shipped app was read. "
      + "Run `node bin/prepare.js` (npm run test:ci does) and run this file again.",
    );
    const files = readdirSync(ASSETS).filter((f) => f.endsWith(".js"));
    assert.ok(files.length > 0, "dist/assets holds no JavaScript — the build produced nothing to check");
    return files.map((f) => readFileSync(join(ASSETS, f), "utf8"));
  }

  for (const [marker, why] of [
    ["remove_member", "the Remove control's action never reached the download"],
    ["worker_pulse", "the Workers panel's read never reached the download"],
    ["Yes, remove", "the confirm step is not in the download"],
    ["Only the owner can remove a teammate.", "a member's view does not say why the user has no Remove"],
    ["Only the owner can see the workers and their credentials.", "a member's view of Workers is not in the download"],
    ["no linked machine has reported yet", "the Unknown heartbeat wording did not ship"],
    ["it does not renew a service token", "the standing line that relink is not renewal did not ship"],
    ["No screen in this app issues a new service token yet. The plane can mint one only for a hosted worker", "the warning's true way out did not ship"],
    ["older ones were not read, so one of them may expire sooner", "a date from a cut list would read as the soonest of all"],
    ["this company has not been read yet", "before the company is read, the Workers panel would claim a role"],
    ["A person belongs to one company here", "the invite copy's one-company rule did not ship"],
    ["every service token on record has expired", "the expiry lines still name a credential the date does not belong to"],
  ]) {
    it(`the bundle carries "${marker}"`, () => {
      assert.ok(chunks().some((c) => c.includes(marker)), why);
    });
  }

  for (const gone of ["on your Mac before then", "When a credential is near its date, run"]) {
    it(`the bundle no longer carries the false remedy "${gone}"`, () => {
      assert.ok(!chunks().some((c) => c.includes(gone)), "the download still tells their morning connect renews a service token");
    });
  }

  for (const [gone, why] of [
    ["the same email and land in this workspace", "the download still promises an address in another company lands in this workspace"],
    ["every machine credential on record has expired", "the download still says the Mac's undated token has expired"],
    ["This plane has no way for you to issue a new service token", "the download still says the plane has no mint; it mints a hosted worker's token now"],
  ]) {
    it(`the bundle no longer carries the false sentence "${gone}"`, () => {
      assert.ok(!chunks().some((c) => c.includes(gone)), why);
    });
  }
});

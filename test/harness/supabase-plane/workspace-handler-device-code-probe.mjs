/**
 * DOES A MAC GET CONNECTED BY A CODE THE USER APPROVES — AND BY NOTHING LESS?
 *
 * Drives the REAL `workspace/index.ts` handler (Deno.serve intercepted, the
 * way `workspace-handler-device-pair-probe.mjs` beside it does) through the
 * RFC 8628-shaped pairing: `device_code_start` → `device_code_poll` (pending)
 * → `device_code_lookup` / `device_code_approve` by the owner → poll again →
 * the token, once. And through every refusal: a member, a machine credential,
 * a wrong code, a denied pairing, an expired one, a replayed poll, a poll that
 * outran its interval, a pairing polled past its cap, an approver who guessed.
 *
 * THE RPCs ARE HAND COPIES, AND SAY SO. `supabase-fake.js` implements six RPCs
 * and none of these, so this probe adds them to the SAME fake client object
 * (the handler's `serviceClient()` returns that singleton) instead of editing
 * the shared fake. Each body below is a single-threaded JS transcription of
 * the WHERE-clauses in:
 *
 *   supabase/migrations/20260927120000_a_mac_is_connected_by_a_code_she_approves.sql
 *     device_pairing_note_miss / _decide
 *   supabase/migrations/20261115121000_a_source_with_nothing_waiting_is_not_turned_away.sql
 *     device_pairing_start
 *   supabase/migrations/20260929123000_a_failed_redeem_does_not_spend_her_approval.sql
 *     device_pairing_poll, redeem_device_pair
 *   supabase/migrations/20260816021000_begin_device_pair.sql  begin_device_pair
 *
 * `supabase/test/a-mac-is-connected-by-a-code-the-user-approves.test.mjs` pins the
 * clauses these copies depend on against the migration text, so a migration
 * that changes them turns that suite red instead of leaving this probe
 * proving a schema that no longer exists. What a copy cannot prove — row
 * locks under real concurrency, the CHECK constraints, RLS — is a real
 * cluster's job (`npm run check:migrations`), not this file's.
 *
 * Prints one JSON object and exits 0. A throw is a HARNESS failure (exit 1),
 * which the calling suite treats as NOT_MEASURED, never a quiet pass.
 *
 *   deno run -A test/harness/supabase-plane/workspace-handler-device-code-probe.mjs
 */
import { resetSupabaseFake, seedWorkspace, createClient, dump } from "./supabase-fake.js";
import { hashExchangeToken } from "../../../supabase/functions/_shared/device-pair.ts";
import { hashCliToken } from "../../../supabase/functions/_shared/cli-token.ts";
import { DEVICE_CODE_MAX_MISSES, DEVICE_CODE_MAX_POLLS, DEVICE_CODE_MAX_PENDING } from "../../../supabase/functions/_shared/device-code.ts";

const ROOT = new URL("../../../supabase/", import.meta.url);

const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => {
  throw new Error(`device-code-probe: unexpected real fetch — ${args[0]}`);
};

/* ── the RPC copies, installed on the one fake client the handler uses ──── */

const sr = createClient();
const baseRpc = sr.rpc;
const nowMs = () => Date.now();
const iso = (ms) => new Date(ms).toISOString();
const rows = async (table, filters = {}) => {
  let q = sr.from(table).select("*");
  for (const [k, v] of Object.entries(filters)) q = q.eq(k, v);
  const { data } = await q;
  return data || [];
};
const patch = async (table, id, fields) => {
  await sr.from(table).update(fields).eq("id", id);
};

async function beginDevicePair({ p_workspace_id, p_pair_id, p_secret_hash, p_expires_at, p_replace }) {
  const [ws] = await rows("workspaces", { id: p_workspace_id });
  if (!ws) return false;
  const live = ws.device_pair_status === "pending"
    && ws.device_pair_expires_at && Date.parse(ws.device_pair_expires_at) > nowMs();
  if (p_replace !== true && live) return false;
  await patch("workspaces", ws.id, {
    device_pair_id: p_pair_id,
    device_pair_secret_hash: p_secret_hash,
    device_pair_expires_at: p_expires_at,
    device_pair_status: "pending",
  });
  return true;
}

const MISSES = new Map(); // `${actor}|${window_start}` -> misses (device_pairing_misses)
const missKey = (p) =>
  `${p.p_actor}|${iso(Math.floor(nowMs() / 1000 / p.p_window_seconds) * p.p_window_seconds * 1000)}`;

/** Scenario 12 sets this to make the next redeem fail the way a timeout does. */
let failRedeemOnce = false;

const COPIES = {
  async device_pairing_start(p) {
    for (const r of await rows("device_pairings")) {
      if (Date.parse(r.expires_at) < nowMs() - 24 * 3600 * 1000
        && ["pending", "expired"].includes(r.status) && r.approved_workspace_id == null) {
        await sr.from("device_pairings").delete().eq("id", r.id);
      }
    }
    const liveRows = (await rows("device_pairings", { status: "pending" }))
      .filter((r) => Date.parse(r.expires_at) > nowMs());
    if (liveRows.filter((r) => p.p_source_hash != null && r.source_hash === p.p_source_hash).length >= p.p_max_pending_per_source) {
      return { ok: false, reason: "source_busy" };
    }
    /* 20261115121000 (SEC-28): the hard ceiling refuses everyone; the global
     * cap refuses only a source that already has a pairing waiting. */
    const mine = liveRows.filter((r) => p.p_source_hash != null && r.source_hash === p.p_source_hash).length;
    if (liveRows.length >= p.p_max_pending * 2) return { ok: false, reason: "busy" };
    if (mine > 0 && liveRows.length >= p.p_max_pending) return { ok: false, reason: "busy" };
    const all = await rows("device_pairings");
    if (all.some((r) => r.user_code === p.p_user_code || r.device_code_hash === p.p_device_code_hash)) {
      return { ok: false, reason: "collision" };
    }
    const { data } = await sr.from("device_pairings").insert({
      device_code_hash: p.p_device_code_hash,
      user_code: p.p_user_code,
      machine_label: p.p_machine_label ?? "",
      source_hash: p.p_source_hash,
      status: "pending",
      approved_workspace_id: null,
      pair_id: null,
      expires_at: p.p_expires_at,
      attempts: 0,
      last_polled_at: null,
    });
    return { ok: true, id: data[0].id };
  },

  async device_pairing_poll(p) {
    const [row] = await rows("device_pairings", { device_code_hash: p.p_device_code_hash });
    if (!row) return { state: "unknown" };
    const tooFast = row.last_polled_at != null
      && Date.parse(row.last_polled_at) > nowMs() - p.p_min_interval_seconds * 1000;
    const attempts = Number(row.attempts || 0) + 1;
    await patch("device_pairings", row.id, { attempts, last_polled_at: iso(nowMs()) });
    if (row.status === "consumed") return { state: "consumed" };
    if (row.status === "expired") return { state: "expired" };
    if (Date.parse(row.expires_at) <= nowMs() || attempts > p.p_max_attempts) {
      await patch("device_pairings", row.id, { status: "expired" });
      return { state: "expired" };
    }
    if (row.status === "denied") return { state: "denied" };
    if (tooFast) return { state: "slow_down" };
    if (row.status === "pending") return { state: "pending" };
    return { state: "approved", workspace_id: row.approved_workspace_id, pair_id: row.pair_id };
  },

  /* ONE STATEMENT IN SQL — `insert … on conflict do update … returning` —
   * so ONE synchronous step here, with no await between the read and the
   * write. The earlier copy awaited in between, which let two concurrent
   * requests both read "no row"; that was the copy racing, not the SQL, and a
   * burst test against it would have measured the fake (F86). */
  async device_pairing_note_miss(p) {
    /* 20260930151000 (TECH-DEBT M9): one path; anything but true is refused. */
    if (p.p_increment !== true) throw new Error("device_pairing_note_miss only counts: the read-only branch was removed");
    const k = missKey(p);
    const n = (MISSES.get(k) || 0) + 1;
    MISSES.set(k, n);
    return n;
  },

  /* 20260929130000: floored at zero, a no-op with no row for this window. */
  async device_pairing_refund_miss(p) {
    const k = missKey(p);
    if (!MISSES.has(k)) return 0;
    const n = Math.max((MISSES.get(k) || 0) - 1, 0);
    MISSES.set(k, n);
    return n;
  },

  async device_pairing_decide(p) {
    if (!["approve", "deny"].includes(p.p_decision)) throw new Error("invalid device pairing decision");
    const row = (await rows("device_pairings", { user_code: p.p_user_code, status: "pending" }))
      .find((r) => Date.parse(r.expires_at) > nowMs());
    if (!row) {
      /* 20260929140000: a decided code is named, only to the company it concerns. */
      const [d] = await rows("device_pairings", { user_code: p.p_user_code });
      if (d && ["approved", "consumed"].includes(d.status) && d.approved_workspace_id === p.p_workspace_id) {
        return { state: "already_approved", machine_label: d.machine_label, decided_at: d.decided_at, collected: d.status === "consumed" };
      }
      if (d && d.status === "denied" && d.decided_by === p.p_actor) {
        return { state: "already_denied", machine_label: d.machine_label, decided_at: d.decided_at };
      }
      return { state: "not_found" };
    }
    if (p.p_decision === "deny") {
      await patch("device_pairings", row.id, { status: "denied", decided_by: p.p_actor, decided_at: iso(nowMs()) });
      return { state: "denied", machine_label: row.machine_label };
    }
    const armed = await beginDevicePair({
      p_workspace_id: p.p_workspace_id,
      p_pair_id: p.p_pair_id,
      p_secret_hash: row.device_code_hash,
      p_expires_at: row.expires_at,
      p_replace: true,
    });
    if (armed !== true) return { state: "workspace_not_found" };
    await patch("device_pairings", row.id, {
      status: "approved",
      approved_workspace_id: p.p_workspace_id,
      pair_id: p.p_pair_id,
      decided_by: p.p_actor,
      decided_at: iso(nowMs()),
    });
    return { state: "approved", machine_label: row.machine_label, expires_at: row.expires_at };
  },

  async begin_device_pair(p) {
    return beginDevicePair(p);
  },

  async redeem_device_pair(p) {
    if (failRedeemOnce) {
      failRedeemOnce = false;
      throw new Error("canceling statement due to statement timeout");
    }
    const [ws] = await rows("workspaces", { id: p.p_workspace_id });
    if (!ws || ws.device_pair_id !== p.p_pair_id || ws.device_pair_secret_hash !== p.p_secret_hash
      || ws.device_pair_status !== "pending" || !ws.device_pair_expires_at
      || Date.parse(ws.device_pair_expires_at) <= nowMs()) {
      return null;
    }
    await patch("workspaces", ws.id, {
      cli_token_hash: p.p_token_hash,
      cli_token_prefix: p.p_token_prefix,
      device_pair_status: "consumed",
      device_pair_secret_hash: null,
      device_pair_id: null,
      device_pair_expires_at: null,
    });
    for (const pr of await rows("device_pairings", { approved_workspace_id: ws.id, pair_id: p.p_pair_id, status: "approved" })) {
      await patch("device_pairings", pr.id, { status: "consumed", consumed_at: iso(nowMs()) });
    }
    const [after] = await rows("workspaces", { id: ws.id });
    return after;
  },
};

sr.rpc = async (name, params = {}) => {
  if (Object.hasOwn(COPIES, name)) {
    try {
      return { data: await COPIES[name](params), error: null };
    } catch (e) {
      return { data: null, error: { message: String(e?.message || e) } };
    }
  }
  return baseRpc(name, params);
};

/* ── the real handler ───────────────────────────────────────────────────── */

let handler = null;
const realServe = Deno.serve;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(new URL("functions/workspace/index.ts", ROOT).href + "?v=device-code-probe");
Deno.serve = realServe;
if (!handler) throw new Error("workspace never called Deno.serve");

Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake-service-role-key");
Deno.env.set("SITE_URL", "https://sessiontwin.example/login");

const OWNER = "founder@example.com";
const MEMBER = "teammate@example.com";
const GUESSER = "guesser@example.com";
const RAW_CLI_TOKEN = "stwin_device_code_probe_existing_mac";

resetSupabaseFake();
const ws = seedWorkspace({ name: "Probe Co", owner_email: OWNER, member_emails: [OWNER, MEMBER], plan: "founder" });
const other = seedWorkspace({ name: "Guesser Co", owner_email: GUESSER, member_emails: [GUESSER], plan: "founder" });
const EXISTING_MAC_HASH = await hashCliToken(RAW_CLI_TOKEN);
await patch("workspaces", ws.id, { cli_token_hash: EXISTING_MAC_HASH });

const call = async (body, bearer, extraHeaders = {}) => {
  const headers = { "content-type": "application/json", ...extraHeaders };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers,
    body: JSON.stringify(body ?? {}),
  }));
  let parsed = null;
  try { parsed = await res.json(); } catch { parsed = null; }
  return { status: res.status, body: parsed };
};

/** What the tests need, never the raw token itself. */
const shape = (r) => ({
  status: r.status,
  error: r.body?.error ?? null,
  reason: r.body?.reason ?? null,
  mintedToken: typeof r.body?.token === "string" && r.body.token.length > 0,
  tokenPrefixOk: typeof r.body?.token === "string" ? r.body.token.startsWith("stwin_") : null,
});

const pairingByCode = async (userCode) =>
  (await rows("device_pairings", { user_code: userCode.replace("-", "") }))[0] || null;
/** Step the clock past the poll interval without sleeping: age last_polled_at. */
const ageLastPoll = async (userCode) => {
  const p = await pairingByCode(userCode);
  if (p) await patch("device_pairings", p.id, { last_polled_at: iso(nowMs() - 60_000) });
};

const results = {};

/* 1. START — no credential at all. */
const start = await call({ action: "device_code_start", machine_label: "Maya's MacBook\u0007" });
results.start = {
  ...shape(start),
  deviceCodeShape: /^stpair_[0-9a-f]{48}$/.test(String(start.body?.device_code || "")),
  userCode: start.body?.user_code ?? null,
  verification_uri: start.body?.verification_uri ?? null,
  verification_uri_complete: start.body?.verification_uri_complete ?? null,
  expires_in: start.body?.expires_in ?? null,
  interval: start.body?.interval ?? null,
  machine_label: start.body?.machine_label ?? null,
};
const DEVICE_CODE = String(start.body?.device_code || "");
const USER_CODE = String(start.body?.user_code || "");
{
  const stored = dump("device_pairings");
  results.start.rowsStored = stored.length;
  results.start.rawDeviceCodeStored = JSON.stringify(stored).includes(DEVICE_CODE) && DEVICE_CODE.length > 0;
  results.start.hashStored = stored.length === 1
    && stored[0].device_code_hash === await hashExchangeToken(DEVICE_CODE);
  results.start.storedLabel = stored[0]?.machine_label ?? null;
}

/* 2. POLL BEFORE THE USER HAS DECIDED — pending, then too fast. */
results.pollPending = shape(await call({ action: "device_code_poll", device_code: DEVICE_CODE }));
results.pollTooFast = shape(await call({ action: "device_code_poll", device_code: DEVICE_CODE }));
await ageLastPoll(USER_CODE);

/* 3. A POLL WITH A CODE NOBODY ISSUED. */
results.pollUnknown = shape(await call({ action: "device_code_poll", device_code: "stpair_" + "0".repeat(48) }));
results.pollEmpty = shape(await call({ action: "device_code_poll", device_code: "" }));

/* 4. SOMEONE WHO IS NOT THE OWNER. */
results.memberLookup = shape(await call({ action: "device_code_lookup", workspace_id: ws.id, user_code: USER_CODE }, MEMBER));
results.memberApprove = shape(await call({ action: "device_code_approve", workspace_id: ws.id, user_code: USER_CODE }, MEMBER));
results.cliApprove = shape(await call({ action: "device_code_approve", workspace_id: ws.id, user_code: USER_CODE }, RAW_CLI_TOKEN));
results.anonApprove = shape(await call({ action: "device_code_approve", workspace_id: ws.id, user_code: USER_CODE }));
results.afterRefusals = { status: (await pairingByCode(USER_CODE))?.status ?? null };

/* 5. THE OWNER, WITH A WRONG CODE, THEN THE RIGHT ONE. */
results.ownerWrongLookup = shape(await call({ action: "device_code_lookup", workspace_id: ws.id, user_code: "BBBB-BBBB" }, OWNER));
results.ownerWrongApprove = shape(await call({ action: "device_code_approve", workspace_id: ws.id, user_code: "BBBB-BBBB" }, OWNER));
results.ownerMalformed = shape(await call({ action: "device_code_approve", workspace_id: ws.id, user_code: "AEIO-U123" }, OWNER));
{
  const r = await call({ action: "device_code_lookup", workspace_id: ws.id, user_code: USER_CODE.toLowerCase() }, OWNER);
  results.ownerLookup = {
    ...shape(r),
    machine_label: r.body?.machine_label ?? null,
    company: r.body?.company ?? null,
    grants: r.body?.grants ?? null,
  };
}

/* 6. APPROVE — and approving must not by itself hand anything over. */
{
  const r = await call({ action: "device_code_approve", workspace_id: ws.id, user_code: USER_CODE }, OWNER);
  const [after] = await rows("workspaces", { id: ws.id });
  const pairing = await pairingByCode(USER_CODE);
  results.ownerApprove = {
    ...shape(r),
    decision: r.body?.decision ?? null,
    cliHashUnchangedByApproval: after.cli_token_hash === EXISTING_MAC_HASH,
    workspacePairArmedWithDeviceCodeHash: after.device_pair_secret_hash === pairing?.device_code_hash
      && after.device_pair_status === "pending",
    pairingStatus: pairing?.status ?? null,
    pairingWorkspace: pairing?.approved_workspace_id === ws.id,
  };
}
const missesOf = (actor) => [...MISSES].filter(([k]) => k.startsWith(`${actor}|`)).reduce((n, [, v]) => n + v, 0);
const withDecision = (r) => ({
  ...shape(r),
  decision: r.body?.decision ?? null,
  decided_at: r.body?.decided_at ?? null,
});
{
  /* 6b. THE USER PRESSES AGAIN — the approval committed, the answer was lost, or it
   * landed in another tab (F175). Deny "to be safe", approve again, check the
   * code again: each is told what already happened, and none is counted as a
   * wrong guess. A different company's owner typing the same code learns
   * nothing about it. */
  const ownerMissesBefore = missesOf(OWNER);
  const approveTwice = await call({ action: "device_code_approve", workspace_id: ws.id, user_code: USER_CODE }, OWNER);
  const denyAfterApprove = await call({ action: "device_code_deny", workspace_id: ws.id, user_code: USER_CODE }, OWNER);
  const lookupAfterApprove = await call({ action: "device_code_lookup", workspace_id: ws.id, user_code: USER_CODE }, OWNER);
  results.approveTwice = withDecision(approveTwice);
  results.afterDecided = {
    denyAfterApprove: withDecision(denyAfterApprove),
    lookupAfterApprove: withDecision(lookupAfterApprove),
    ownerMissesCounted: missesOf(OWNER) - ownerMissesBefore,
    stillApproved: (await pairingByCode(USER_CODE))?.status === "approved",
    otherCompanyOwner: await (async () => {
      /* Its own owner, so step 10's guesser starts with a clean count. */
      const THIRD = "third-owner@example.com";
      const third = seedWorkspace({ name: "Third Co", owner_email: THIRD, member_emails: [THIRD], plan: "founder" });
      return withDecision(await call({ action: "device_code_approve", workspace_id: third.id, user_code: USER_CODE }, THIRD));
    })(),
  };
}

/* 7. THE MAC'S NEXT POLL GETS THE TOKEN — ONCE. */
{
  const r = await call({ action: "device_code_poll", device_code: DEVICE_CODE });
  const [after] = await rows("workspaces", { id: ws.id });
  results.pollApproved = {
    ...shape(r),
    workspaceMatches: r.body?.workspace_id === ws.id,
    storedHashIsThisToken: typeof r.body?.token === "string"
      && after.cli_token_hash === await hashCliToken(r.body.token),
    previousMacCut: after.cli_token_hash !== EXISTING_MAC_HASH,
    pairConsumed: after.device_pair_status === "consumed" && after.device_pair_secret_hash == null,
    pairingStatus: (await pairingByCode(USER_CODE))?.status ?? null,
  };
}
await ageLastPoll(USER_CODE);
results.pollReplay = shape(await call({ action: "device_code_poll", device_code: DEVICE_CODE }));
/* The replay through the companion door, holding the same secret. */
results.completeReplay = shape(await call({
  action: "complete_device_pair",
  workspace_id: ws.id,
  pair_id: String((await pairingByCode(USER_CODE))?.pair_id || ""),
  exchange_token: DEVICE_CODE,
}));

/* 8. DENIED. */
{
  const s = await call({ action: "device_code_start", machine_label: "unknown box" });
  const dc = String(s.body?.device_code || "");
  const uc = String(s.body?.user_code || "");
  const [before] = await rows("workspaces", { id: ws.id });
  const d = await call({ action: "device_code_deny", workspace_id: ws.id, user_code: uc }, OWNER);
  await ageLastPoll(uc);
  const p = await call({ action: "device_code_poll", device_code: dc });
  const [after] = await rows("workspaces", { id: ws.id });
  results.denied = {
    deny: { ...shape(d), decision: d.body?.decision ?? null },
    poll: shape(p),
    cliHashUntouched: after.cli_token_hash === before.cli_token_hash,
    approveAfterDeny: withDecision(await call({ action: "device_code_approve", workspace_id: ws.id, user_code: uc }, OWNER)),
    statusAfter: (await pairingByCode(uc))?.status ?? null,
  };
}

/* 9. EXPIRED — by the clock, and by the attempt cap. */
{
  const s = await call({ action: "device_code_start", machine_label: "slow mac" });
  const dc = String(s.body?.device_code || "");
  const uc = String(s.body?.user_code || "");
  const row = await pairingByCode(uc);
  await patch("device_pairings", row.id, { expires_at: iso(nowMs() - 1000) });
  results.expired = {
    approve: shape(await call({ action: "device_code_approve", workspace_id: ws.id, user_code: uc }, OWNER)),
    poll: shape(await call({ action: "device_code_poll", device_code: dc })),
  };
}
{
  const s = await call({ action: "device_code_start", machine_label: "chatty mac" });
  const dc = String(s.body?.device_code || "");
  const uc = String(s.body?.user_code || "");
  const row = await pairingByCode(uc);
  await patch("device_pairings", row.id, { attempts: DEVICE_CODE_MAX_POLLS, last_polled_at: iso(nowMs() - 60_000) });
  results.attemptCap = {
    poll: shape(await call({ action: "device_code_poll", device_code: dc })),
    approve: shape(await call({ action: "device_code_approve", workspace_id: ws.id, user_code: uc }, OWNER)),
  };
}

/* 10. AN OWNER WHO GUESSES. Every wrong code is counted against them; past the
 * cap even a RIGHT code is refused, so a lucky guess after the lock is not a
 * way in. */
{
  const s = await call({ action: "device_code_start", machine_label: "victim's mac" });
  const uc = String(s.body?.user_code || "");
  const statuses = [];
  const alphabet = "BCDFGHJKLMNPQRSTVWXZ";
  for (let i = 0; i < DEVICE_CODE_MAX_MISSES; i += 1) {
    const guess = alphabet[i % alphabet.length].repeat(8);
    if (guess === uc.replace("-", "")) continue;
    statuses.push((await call({ action: "device_code_approve", workspace_id: other.id, user_code: guess }, GUESSER)).status);
  }
  const locked = await call({ action: "device_code_approve", workspace_id: other.id, user_code: uc }, GUESSER);
  results.guessing = {
    wrongStatuses: statuses,
    lockedRightCode: shape(locked),
    victimStillPending: (await pairingByCode(uc))?.status === "pending",
    ownerOfVictimUnaffected: shape(await call({ action: "device_code_lookup", workspace_id: ws.id, user_code: uc }, OWNER)),
  };
}

/* 10b. AN OWNER WHO GUESSES IN ONE BURST (F86). The cap was read, the guess
 * decided, and the miss counted in three round trips, so sixty concurrent
 * approvals all read "0 misses" before any was counted: fifty-nine wrong codes
 * were tried against a cap of ten, and the right code, sixtieth in the same
 * burst, bound the victim's Mac to the guesser's company. A fresh owner, so
 * step 10's lockout does not decide this. */
{
  const BURSTER = "burst-guesser@example.com";
  const bursterWs = seedWorkspace({ name: "Burst Co", owner_email: BURSTER, member_emails: [BURSTER], plan: "founder" });
  const s = await call({ action: "device_code_start", machine_label: "victim's other mac" });
  const victimCode = String(s.body?.user_code || "").replace("-", "");
  const alphabet = "BCDFGHJKLMNPQRSTVWXZ";
  const guesses = [];
  for (let i = 0; guesses.length < 59; i += 1) {
    const g = alphabet[i % 20] + alphabet[(i * 7) % 20] + "BCDFGH";
    if (g !== victimCode) guesses.push(g);
  }
  guesses.push(victimCode);
  const answers = await Promise.all(guesses.map((g) =>
    call({ action: "device_code_approve", workspace_id: bursterWs.id, user_code: g }, BURSTER)));
  const byStatus = {};
  for (const a of answers) byStatus[a.status] = (byStatus[a.status] || 0) + 1;
  const victim = await pairingByCode(victimCode);
  results.guessingBurst = {
    statuses: byStatus,
    wrongCodesTried: byStatus[404] || 0,
    luckyGuess: answers[answers.length - 1].status,
    victimStillPending: victim?.status === "pending",
  };
}

/* 11. THE PLANE DERIVES NO NAME. A start with no machine_label, whose request
 * carries a person's name everywhere a hostname could leak (User-Agent, Host,
 * X-Forwarded-Host), stores and shows "" — the page says "(no name given)".
 * And a label longer than the column is cut to 64 by the edge function before
 * the database's CHECK ever sees it. */
{
  const NAMED = "Sams-MacBook-Pro.local";
  const s = await call({ action: "device_code_start" }, undefined, {
    "user-agent": `morning/1.0 (${NAMED})`,
    "x-forwarded-host": NAMED,
    "x-machine-hostname": NAMED,
  });
  const uc = String(s.body?.user_code || "");
  const row = await pairingByCode(uc);
  const lookup = await call({ action: "device_code_lookup", workspace_id: ws.id, user_code: uc }, OWNER);
  const long = await call({ action: "device_code_start", machine_label: "M".repeat(500) });
  const longRow = await pairingByCode(String(long.body?.user_code || ""));
  results.noLabel = {
    status: s.status,
    answeredLabel: s.body?.machine_label ?? null,
    storedLabel: row ? row.machine_label : null,
    lookupLabel: lookup.body?.machine_label ?? null,
    nameAnywhere: /sam/i.test(JSON.stringify([s.body, row, lookup.body])),
    longStatus: long.status,
    longStoredLength: longRow ? String(longRow.machine_label).length : null,
  };
}

/* 12. ONE CALLER CANNOT HOLD EVERY PAIRING OPEN. An anonymous source starts
 * pairings until the plane refuses it (bounded, so a plane with no cap at all
 * still ends the loop). A Mac on another address must still connect. The
 * address the plane keys on is stored only as a hash. */
{
  const ATTACKER = "203.0.113.9";
  let attackerAccepted = 0;
  let attackerRefusal = null;
  for (let i = 0; i < DEVICE_CODE_MAX_PENDING + 5; i += 1) {
    const s = await call({ action: "device_code_start" }, undefined, { "x-forwarded-for": ATTACKER });
    if (s.status !== 200) { attackerRefusal = shape(s); break; }
    attackerAccepted += 1;
  }
  const realMac = await call({ action: "device_code_start", machine_label: "real mac" }, undefined, { "x-forwarded-for": "198.51.100.7" });
  results.perSource = {
    globalCap: DEVICE_CODE_MAX_PENDING,
    attackerAccepted,
    attackerRefusal,
    realMac: shape(realMac),
    rawAddressStored: JSON.stringify(dump("device_pairings")).includes(ATTACKER),
  };
}

/* 12. A REDEEM THAT FAILS ONCE DOES NOT SPEND THE APPROVAL (audit F88). The user
 * approved; the Mac's poll reaches redeem_device_pair and it fails (a timeout,
 * a 500). The next poll must still get the credential, not "already used". */
{
  const s = await call({ action: "device_code_start", machine_label: "unlucky mac" });
  const dc = String(s.body?.device_code || "");
  const uc = String(s.body?.user_code || "");
  await call({ action: "device_code_approve", workspace_id: ws.id, user_code: uc }, OWNER);
  failRedeemOnce = true;
  const first = await call({ action: "device_code_poll", device_code: dc });
  const pairingAfterFailure = (await pairingByCode(uc))?.status ?? null;
  await ageLastPoll(uc);
  const retry = await call({ action: "device_code_poll", device_code: dc });
  const [after] = await rows("workspaces", { id: ws.id });
  results.redeemFailedOnce = {
    first: shape(first),
    pairingAfterFailure,
    retry: shape(retry),
    storedHashIsRetryToken: typeof retry.body?.token === "string"
      && after.cli_token_hash === await hashCliToken(retry.body.token),
    pairingAfterRetry: (await pairingByCode(uc))?.status ?? null,
  };
}

/* 13. THE GLOBAL CAP DOES NOT TURN AWAY A SOURCE WITH NOTHING WAITING (SEC-28).
 * The table is filled to the global cap by OTHER sources (seeded directly:
 * starting 500 pairings through the handler measures the loop, not the cap).
 * A Mac on a fresh address must still get a code; a source that already holds
 * one pairing is refused by the cap; at the hard ceiling (twice the cap)
 * everyone is refused. */
{
  for (const r of await rows("device_pairings", { status: "pending" })) {
    await sr.from("device_pairings").delete().eq("id", r.id);
  }
  const later = iso(nowMs() + 9 * 60_000);
  let seeded = 0;
  const seed = async (n, sourceOf) => {
    for (let i = 0; i < n; i += 1) {
      const k = String(seeded).padStart(8, "0");
      await sr.from("device_pairings").insert({
        device_code_hash: k.repeat(8), user_code: `SEED${k}`, machine_label: "", status: "pending",
        source_hash: await sourceOf(seeded), approved_workspace_id: null, pair_id: null,
        expires_at: later, attempts: 0, last_polled_at: null,
      });
      seeded += 1;
    }
  };
  const HOLDER = "192.0.2.44";
  await seed(1, async () => await hashExchangeToken(`source:${HOLDER}`));
  await seed(DEVICE_CODE_MAX_PENDING - 1, async (i) => await hashExchangeToken(`source:filler-${Math.floor(i / 10)}`));
  const liveAtCap = (await rows("device_pairings", { status: "pending" })).length;
  const quietSource = shape(await call({ action: "device_code_start", machine_label: "first mac" }, undefined, { "x-forwarded-for": "198.51.100.77" }));
  const holder = shape(await call({ action: "device_code_start", machine_label: "second mac" }, undefined, { "x-forwarded-for": HOLDER }));
  const liveNow = (await rows("device_pairings", { status: "pending" })).length;
  await seed(DEVICE_CODE_MAX_PENDING * 2 - liveNow, async (i) => await hashExchangeToken(`source:ceiling-${i}`));
  const atCeiling = shape(await call({ action: "device_code_start", machine_label: "late mac" }, undefined, { "x-forwarded-for": "198.51.100.78" }));
  results.globalCapSparesQuietSource = {
    globalCap: DEVICE_CODE_MAX_PENDING,
    liveAtCap,
    quietSource,
    holder,
    liveAtCeilingAttempt: (await rows("device_pairings", { status: "pending" })).length,
    atCeiling,
  };
  for (const r of await rows("device_pairings", { status: "pending" })) {
    await sr.from("device_pairings").delete().eq("id", r.id);
  }
}

/* 14. THE APPROVER SEES WHERE THE REQUEST CAME FROM (SEC-12 remainder): a
 * country from the edge's geo header, a one-word client family, and the
 * time — and the raw user-agent and address are stored nowhere. Then the
 * approval reaches their devices through the existing fan-out (VAPID is not
 * configured in this probe, so the fan-out reports not_configured: what is
 * proved is that approval ASKED, not that a phone lit up). */
{
  const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 SecretBuild/9.9";
  const s = await call({ action: "device_code_start", machine_label: "described mac" }, undefined, {
    "x-forwarded-for": "198.51.100.90",
    "cf-ipcountry": "de",
    "user-agent": UA,
  });
  const uc = String(s.body?.user_code || "");
  const stored = await pairingByCode(uc);
  const lookup = await call({ action: "device_code_lookup", workspace_id: ws.id, user_code: uc }, OWNER);
  const bare = await call({ action: "device_code_start", machine_label: "bare mac" }, undefined, { "x-forwarded-for": "198.51.100.91" });
  const bareLookup = await call({ action: "device_code_lookup", workspace_id: ws.id, user_code: String(bare.body?.user_code || "") }, OWNER);
  /* Their one registered device, and a VAPID key the plane can sign with. The
   * push service is stubbed: the only fetch allowed is to that device's FCM
   * endpoint, and it is recorded. */
  const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const vapid = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  Deno.env.set("VAPID_PUBLIC_KEY", b64url(await crypto.subtle.exportKey("raw", vapid.publicKey)));
  Deno.env.set("VAPID_PRIVATE_KEY", (await crypto.subtle.exportKey("jwk", vapid.privateKey)).d);
  Deno.env.set("VAPID_SUBJECT", "mailto:founder@example.com");
  const device = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const DEVICE_ENDPOINT = "https://fcm.googleapis.com/fcm/send/their-phone";
  await sr.from("push_subscriptions").insert({
    workspace_id: ws.id,
    endpoint: DEVICE_ENDPOINT,
    p256dh: b64url(await crypto.subtle.exportKey("raw", device.publicKey)),
    auth: b64url(crypto.getRandomValues(new Uint8Array(16))),
    last_seen_at: iso(nowMs()),
  });
  const pushed = [];
  const strictFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) !== DEVICE_ENDPOINT) throw new Error(`device-code-probe: unexpected real fetch — ${url}`);
    pushed.push({ url: String(url), urgency: init?.headers?.Urgency ?? null });
    return new Response("", { status: 201 });
  };
  const approve = await call({ action: "device_code_approve", workspace_id: ws.id, user_code: uc }, OWNER);
  globalThis.fetch = strictFetch;
  for (const k of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) Deno.env.delete(k);
  results.requester = {
    pushedToHerDevice: pushed.length,
    pushUrgency: pushed[0]?.urgency ?? null,
    startStatus: s.status,
    storedCountry: stored?.requester_country ?? null,
    storedAgent: stored?.requester_agent ?? null,
    rawUaStored: JSON.stringify(dump("device_pairings")).includes("SecretBuild"),
    lookupStatus: lookup.status,
    lookupRequester: lookup.body?.requester ?? null,
    bareRequester: bareLookup.body?.requester ?? null,
    approveStatus: approve.status,
    approveNotified: approve.body?.notified ?? null,
  };
}

globalThis.fetch = realFetch;
console.log(JSON.stringify(results));

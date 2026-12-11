/**
 * Health — liveness + DB reachability (Wave 0 S0c) + which build is answering.
 *
 * Edge uses service_role; a failed select means the control plane is down.
 *
 * `build` is on every arm, including the 503s: what commit is running is most
 * worth knowing when the answer is that something is broken. It is `null` with
 * `absent_because` naming the reason whenever the bundle was not stamped — see
 * `_shared/build-stamp.ts` for why nothing is inferred in that case.
 *
 * ── A LIVENESS ANSWER IS NOT A DIAGNOSTIC CHANNEL ───────────────────────────
 *
 * THIS FUNCTION HAS NO AUTH — `Deno.serve` straight to a service_role select,
 * with `Access-Control-Allow-Origin: *`. Until 2026-09-06 both failure arms
 * handed the anonymous caller the raw text: `error.message` verbatim from
 * PostgREST/Postgres on the db arm, and `String(e)` on the catch arm. EXECUTED
 * against this file with the environment unset, the catch arm returned:
 *
 *   503 {"ok":false,…,"db":{"ok":false,
 *        "error":"Error: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing in
 *        Edge runtime"}}
 *
 * — telling a stranger exactly which secret this deployment lacks. None of it
 * is a credential (the key VALUE is never interpolated), but relation names,
 * PostgREST codes and schema-cache state are reconnaissance that "are you
 * alive?" does not need to answer.
 *
 * So the public arms carry a FIXED WORD from a closed set — `db_unreachable`,
 * `control_plane_unconfigured`, `health_check_threw` — and the real message
 * stays where an operator can already read it, in the function's own logs.
 * (Written to them by `logInternalError` on every failure arm since audit
 * F117, 2026-09-29: until then nothing did — the db arm dropped `error`, the
 * catch arm bound nothing, and `logged` lifts only a top-level `reason`, so
 * the outage's log line was a bare 503.)
 * The word still separates the two outages an operator has to act on
 * differently: a database that will not answer, and a deployment that was
 * never given its secrets.
 *
 * IT IS CARRIED IN BOTH `reason` AND `error`, WITH THE SAME VALUE, and that
 * duplication is deliberate rather than sloppy. `reason` is this plane's
 * machine-readable idiom and the only key the plane-wide refusal enumerator
 * scans for. `error` is the key `bin/check-secrets.js:235` already reads to
 * print why the plane is down; dropping it would have turned a real operator
 * diagnosis into "no reason given" — a fix that quietly broke a tool. They are
 * the same closed word, and the guard in
 * `other-edge-a-liveness-answer-is-not-a-diagnostic-channel.test.mjs` requires
 * that they stay identical, so the pair cannot drift into two stories.
 *
 * Three response arms, and only three: `a-build-marker-that-was-never-stamped-
 * is-not-a-value.test.mjs` counts them and requires `build` on each.
 *
 * ── FOUR OPERABILITY SIGNALS (2026-09-17) ───────────────────────────────────
 * The ok arm carries `signals` — tick_age_s, oldest_queued_mission_age_s,
 * stale_running_missions, unresolved_subscription_events — from
 * `public.health_signals()` (20260917110000). Each is NULL on its own when
 * its read failed or there is nothing to measure, named in
 * `signals.absent_because`; the whole object is `null` with
 * `signals_absent_because: "health_signals_unavailable"` when the rpc could
 * not answer (the tip without the migration, for one). Never a 0 standing in
 * for a read that did not happen. Four numbers; no id, no name, no row.
 * `a-plane-that-cannot-say-its-age.test.mjs` executes this handler under
 * Deno against the fake client and proves each of those shapes.
 */
import { serviceClient, corsPreflight, json } from "../_shared/auth.ts";
import { buildMarker } from "../_shared/build-stamp.ts";
import { logged } from "../_shared/log.ts";
import { logInternalError } from "../_shared/client-error.ts";
import { isPlaneOperator } from "../_shared/operator-credential.ts";

/* ── FOUR SIGNALS, EACH NULL ON ITS OWN, NEVER 0 (20260917110000) ───────────
 *
 * `public.health_signals()` computes each in its own exception block and
 * names why any one is NULL. This side adds nothing: a key the answer did
 * not carry is NULL with `not_in_answer`, a non-number is NULL, and an rpc
 * that fails at all — the tip without the migration, a schema-cache miss, a
 * database that answered the liveness select but not this — is
 * `signals: null` with `signals_absent_because: "health_signals_unavailable"`.
 * Four numbers and their reasons cross this boundary and nothing per-tenant,
 * which is why this is an rpc and not four chains on tenant tables. */
const SIGNAL_KEYS = [
  "tick_age_s",
  "oldest_queued_mission_age_s",
  "stale_running_missions",
  "unresolved_subscription_events",
] as const;

type Signals = Record<string, unknown>;

async function readHealthSignals(
  sr: { rpc: (name: string) => PromiseLike<{ data?: unknown; error?: unknown }> },
): Promise<{ value: Signals | null; absent_because: string | null }> {
  const { data, error } = await sr.rpc("health_signals");
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    return { value: null, absent_because: "health_signals_unavailable" };
  }
  const row = data as Record<string, unknown>;
  const why = row.absent_because && typeof row.absent_because === "object"
    ? row.absent_because as Record<string, unknown>
    : {};
  const value: Signals = {};
  const absent: Record<string, string> = {};
  for (const k of SIGNAL_KEYS) {
    const v = row[k];
    if (typeof v === "number" && Number.isFinite(v)) {
      value[k] = v;
    } else {
      value[k] = null;
      absent[k] = typeof why[k] === "string" ? why[k] as string : "not_in_answer";
    }
  }
  value.absent_because = absent;
  return { value, absent_because: null };
}

/* ── WHAT A STRANGER IS TOLD (D5, COS-SECURITY-2026-10-29) ───────────────────
 *
 * The four signals are summed across every company on the plane, and this door
 * has no auth: a competitor polling it learned the platform's load and its
 * incidents. Decision (2026-10-29): a stranger gets a STATUS — `status`
 * ok / degraded / unknown, and `status_because`, words from a closed set —
 * decided by the two signals that say whether the plane is serving:
 *
 *   tick_age_s              > CLOCK_STALE_S → clock_stale; null → clock_not_measured
 *   stale_running_missions  > 0             → missions_stuck_running;
 *                                     null → missions_not_measured
 *   the rpc did not answer                  → signals_unavailable
 *
 * `degraded` when a word says something is wrong; `unknown` when nothing is
 * wrong but something was not measured — never `ok` for a read that did not
 * happen (§38). `tick_age_s` itself stays public: it is the age of the plane's
 * own clock, not a count of anyone's activity, and it is the one number
 * `.github/workflows/uptime.yml` reads with no credential. The oldest queued
 * mission's age and unresolved subscription events (billing's, not liveness)
 * go to the plane operator only (`_shared/operator-credential.ts`), with the
 * full shape this file always returned. `signals_scope` says which answer a
 * caller got, so a withheld count is never mistaken for an absent one. */
const CLOCK_STALE_S = 900; // uptime.yml's threshold; docs/CLOCK-RUNBOOK.md

function publicView(read: { value: Signals | null; absent_because: string | null } | null) {
  const v = read?.value ?? null;
  if (!v) {
    return {
      signals_scope: "public",
      status: "unknown",
      status_because: ["signals_unavailable"],
      signals: null,
      signals_absent_because: "health_signals_unavailable",
    };
  }
  const because: string[] = [];
  const tick = v.tick_age_s;
  if (typeof tick !== "number") because.push("clock_not_measured");
  else if (tick > CLOCK_STALE_S) because.push("clock_stale");
  const stuck = v.stale_running_missions;
  if (typeof stuck !== "number") because.push("missions_not_measured");
  else if (stuck > 0) because.push("missions_stuck_running");
  const wrong = because.some((w) => w === "clock_stale" || w === "missions_stuck_running");
  const absent = (v.absent_because && typeof v.absent_because === "object" ? v.absent_because : {}) as Record<string, unknown>;
  return {
    signals_scope: "public",
    status: wrong ? "degraded" : because.length ? "unknown" : "ok",
    status_because: because,
    signals: {
      tick_age_s: typeof tick === "number" ? tick : null,
      absent_because: typeof absent.tick_age_s === "string" ? { tick_age_s: absent.tick_age_s } : {},
    },
    signals_absent_because: null,
  };
}

Deno.serve(logged("health", async (req) => {
  if (req.method === "OPTIONS") return corsPreflight();
  const ts = new Date().toISOString();
  const build = buildMarker();
  const t0 = performance.now();
  /* Which of the two outages this is, decided by WHERE we got to rather than by
   * matching on an error string: `serviceClient()` throws when the deployment
   * has no secrets, and everything after it resolves its failures instead of
   * throwing (@supabase/postgrest-js sets `shouldThrowOnError = false`). So a
   * throw before this flips is a missing configuration, and a throw after it is
   * something we did not anticipate — and says so rather than blaming config. */
  let configured = false;
  try {
    const sr = serviceClient();
    configured = true;
    const { error } = await sr.from("workspaces").select("id").limit(1);
    const db_ms = Math.round(performance.now() - t0);
    /* Read even on the failure arm below? No: a plane whose liveness select
     * failed has already said db_unreachable, and four more reads of the
     * same database would only add four more ways to time out. */
    const signals = error ? null : await readHealthSignals(sr);
    if (error) {
      logInternalError("health.db", error);
      return json({
        ok: false,
        service: "sessiontwin",
        platform: "supabase-edge",
        ts,
        build,
        db: { ok: false, reason: "db_unreachable", error: "db_unreachable", ms: db_ms },
      }, 503);
    }
    /* `signals` is null only on the arm above; here it is an object whose
     * `absent_because` is null when the rpc answered. Written as a ternary
     * and not `??` — `null ?? word` yields the word, which reported every
     * MEASURED answer as unavailable the first time this ran. The operator
     * gets the four counts; everyone else the status (D5, above). */
    const view = isPlaneOperator(req)
      ? {
        signals_scope: "operator",
        signals: signals ? signals.value : null,
        signals_absent_because: signals ? signals.absent_because : "health_signals_unavailable",
      }
      : publicView(signals);
    return json({
      ok: true,
      service: "sessiontwin",
      platform: "supabase-edge",
      ts,
      build,
      db: { ok: true, ms: db_ms },
      ...view,
    });
  } catch (e) {
    /* The thrown value goes to the log and only the log; the arms below are
     * literals and never read it. */
    logInternalError(configured ? "health.threw" : "health.unconfigured", e);
    /* Written as two whole literal objects rather than one object with a
     * ternary `reason`, so that the plane-wide refusal enumerator
     * (`every-refusal-this-plane-can-emit-is-named-somewhere.test.mjs`, which
     * scans for `reason: "…"` in literal form) can actually SEE both codes. A
     * code it cannot find is a code its ratchet does not hold. */
    const db = configured
      ? { ok: false, reason: "health_check_threw", error: "health_check_threw" }
      : { ok: false, reason: "control_plane_unconfigured", error: "control_plane_unconfigured" };
    return json({
      ok: false,
      service: "sessiontwin",
      platform: "supabase-edge",
      ts,
      build,
      db,
    }, 503);
  }
}));

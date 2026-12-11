import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { morningHome } from "./paths.js";
import { createHmac } from "node:crypto";
import { loadCloudConfig } from "./cloud.js";

// Resolved per call, not at import: MORNING_HOME (lib/paths.js) decides where.
const stateDir = () => morningHome();
const statePath = () => join(stateDir(), "state.json");

/** Cloud Pro entitlement is trusted for this long after plan_checked_at. */
const CLOUD_PRO_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const FREE_RUNS = 3;
export const PRICE_LABEL = "$29/mo";

/**
 * PLAN WORDS THAT LIFT THE RUN CAP — mirrored from the cloud's own source of
 * truth, not invented here a second time.
 *
 * Measured 2026-08-30: this file used to check `cfg.plan !== "pro"`, a single
 * hardcoded string, while the cloud's
 * `sessiontwin/supabase/functions/_shared/plan-limits.ts` has always defined
 * `UNLIMITED_RUN_PLANS = Object.freeze(["founder", "pro"] as const)` — a LIST
 * of two. A workspace on `plan: "founder"` (linked `cloud.json`, valid token,
 * fresh `plan_checked_at`) was refused as free tier, on a machine that was
 * asking to run the product against its own repository. The refusal logic
 * itself was correct and cost nothing (`recordRun`'s header, above); the
 * plan word it was compared against was simply wrong.
 *
 * `morning` cannot import `plan-limits.ts` directly: it is TypeScript written
 * for a Deno edge-function runtime, and this is a plain-Node CLI with no TS
 * toolchain and no Deno. So this list is, unavoidably, a second copy — and a
 * second copy that nothing checks is exactly how the single-string version
 * above drifted in the first place. What is NOT allowed to be a second copy
 * is the METHOD: there is exactly one place in `morning` that answers "does
 * this plan word lift the run cap" — `planHasUnlimitedRuns`, below — and
 * every caller (`cloudProActive`, `bin/morning.js`'s post-link plan label)
 * goes through it rather than re-testing `=== "pro"` or `=== "founder"` on
 * its own. `test/plan-limits-drift.test.js` reads the ACTUAL SOURCE TEXT of
 * `plan-limits.ts` off disk at test time — not a description of it, not a
 * digest frozen by hand — and fails red, naming both lists, the moment they
 * disagree. A third plan word landing on the cloud side without landing here
 * fails that test rather than failing silently on the founder's laptop.
 */
export const UNLIMITED_RUN_PLANS = Object.freeze(["founder", "pro"]);

/** Does this plan word lift the started-run cap? The one place that asks. */
export function planHasUnlimitedRuns(plan) {
  return UNLIMITED_RUN_PLANS.includes(String(plan || ""));
}

function monthKey() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function loadState() {
  if (!existsSync(statePath())) return { license: null, runs: {} };
  try {
    return JSON.parse(readFileSync(statePath(), "utf8"));
  } catch {
    return { license: null, runs: {} };
  }
}

/**
 * `~/.morning/state.json` HOLDS THE PAID LICENSE KEY, so it is written the way
 * every other secret in this package is written: 0700 directory, 0600 file.
 *
 * Measured 2026-09-17: `morning activate morn_…` created `~/.morning` as 0755
 * and `state.json` as 0644, with `{"license":{"key":"morn_…"}}` inside it —
 * world-readable, on a machine where `lib/credential-store.js`'s `fileSet`
 * already does exactly this correctly two files away, and where SECURITY.md
 * names "a path that WIDENS those permissions" as the finding same-uid access
 * explicitly is not. The boundary this package documents is same-uid; 0644 is
 * every-uid, and that is a different promise.
 *
 * THE CHMOD IS NOT BELT-AND-BRACES. `mode` on `mkdirSync`/`writeFileSync` only
 * applies when the thing is CREATED, and it is further masked by the process
 * umask — so on every machine that already ran an older `morning`, the 0755
 * directory and the 0644 file simply stay as they are and the mode argument
 * changes nothing at all. Re-chmod-ing on each save is what actually narrows
 * them, and it is the same order `fileSet` uses, for the same reason.
 */
function saveState(s) {
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
  try {
    chmodSync(stateDir(), 0o700);
  } catch {
    /* best effort: a state file we cannot narrow is still better than none */
  }
  writeFileSync(statePath(), JSON.stringify(s, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(statePath(), 0o600);
  } catch {
    /* as above */
  }
}

function signingSecret() {
  return process.env.MORNING_LICENSE_SECRET || process.env.LICENSE_SIGNING_SECRET || "";
}

/**
 * Paid keys: morn_ + 32 hex body + 16 hex HMAC-SHA256 mac.
 * Requires MORNING_LICENSE_SECRET or LICENSE_SIGNING_SECRET — fail closed if unset.
 */
export function validLicense(key) {
  const secret = signingSecret();
  if (!secret) return false;
  if (!key || typeof key !== "string") return false;
  const m = /^morn_([a-f0-9]{32})([a-f0-9]{16})$/.exec(key.trim());
  if (!m) return false;
  const [, body, mac] = m;
  const expected = createHmac("sha256", secret)
    .update(`morning-v1:${body}`)
    .digest("hex")
    .slice(0, 16);
  if (expected.length !== mac.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ mac.charCodeAt(i);
  return diff === 0;
}

/**
 * The key the plane sells (F81): `morn2_<YYYYMMDD>_<workspace>_<mac>`, minted
 * and checked only by sessiontwin/supabase/functions/_shared/stripe-checkout.ts
 * and redeemed by the owner through billing `activate_pro` — which a machine
 * credential may not call. This Mac holds no signing secret and must not, so it
 * can neither verify nor redeem one; it can say where it is redeemed. Calling
 * it "invalid" sent a paying customer back to `morning upgrade`, in a circle.
 */
export const LICENSE_KEY_PREFIX_V2 = "morn2_";

export function activate(key) {
  if (typeof key === "string" && key.trim().startsWith(LICENSE_KEY_PREFIX_V2)) {
    return {
      ok: false,
      reason: "redeem_in_settings",
      error: "this is a SessionTwin Pro key — redeem it in SessionTwin → Settings → Billing, signed in as the owner"
        + " (a Mac's credential may not change billing, so it cannot be redeemed here)."
        + " A linked Mac picks up Pro at its next daily plan check.",
    };
  }
  if (!validLicense(key)) {
    return { ok: false, error: "invalid license — check your email or run morning upgrade" };
  }
  const s = loadState();
  s.license = key;
  saveState(s);
  return { ok: true };
}

/** True when linked cloud.json has a plan in UNLIMITED_RUN_PLANS and plan_checked_at within 7 days. */
export function cloudProActive() {
  const cfg = loadCloudConfig();
  if (!cfg?.token || !cfg?.workspace_id) return false;
  if (!planHasUnlimitedRuns(cfg.plan)) return false;
  if (!cfg.plan_checked_at) return false;
  const checked = Date.parse(cfg.plan_checked_at);
  if (Number.isNaN(checked)) return false;
  return Date.now() - checked <= CLOUD_PRO_TTL_MS;
}

export function isPaid() {
  const s = loadState();
  if (process.env.MORNING_LICENSE && validLicense(process.env.MORNING_LICENSE)) return true;
  if (validLicense(s.license)) return true;
  return cloudProActive();
}

/**
 * A REFUSED RUN IS NOT A RUN.
 *
 * This function used to increment first and check second:
 *
 *     s.runs[mk] = (s.runs[mk] || 0) + 1;
 *     saveState(s);
 *     if (s.runs[mk] > FREE_RUNS) return { ok: false, … }
 *
 * so an attempt that was REFUSED still spent a run, permanently, and every
 * retry after the cap dug deeper: 4 of 3, then 5 of 3. Measured on this machine
 * 2026-08-11 — `morning usage` read "Free — 4/3 runs this month (0 left)" while
 * the server's own Workspace row said `runs_this_month: 2`. Two of those four
 * were attempts that never started anything.
 *
 * The cloud side already learned this. `sessiontwin/test/a-run-is-charged-once-
 * per-mission.test.js` is titled "the founder is charged for missions, not for
 * attempts to create one", and the tick releases a reservation when a
 * delegation creates nothing. The local meter never got the same treatment,
 * and it is the one the founder actually sees.
 *
 * Now: the cap is checked BEFORE anything is written, a refusal writes nothing,
 * and the count can never exceed the limit it is being compared against.
 */
export function recordRun() {
  const s = loadState();
  if (isPaid()) return { ok: true, paid: true, remaining: Infinity };
  const mk = monthKey();
  const already = s.runs[mk] || 0;

  if (already >= FREE_RUNS) {
    // Nothing is saved. A refusal that costs a run is a charge for no work.
    return {
      ok: false,
      paid: false,
      used: already,
      remaining: 0,
      error: `free tier: ${FREE_RUNS} verified runs per month — upgrade at morning upgrade`,
    };
  }

  const used = already + 1;
  s.runs[mk] = used;
  saveState(s);
  return { ok: true, paid: false, used, remaining: FREE_RUNS - used, month: mk };
}

/**
 * Give back the run `recordRun()` charged, when the mission it was charged for
 * was refused before its participant launched (audit F257). Takes the gate
 * `recordRun()` returned, so only a run this process actually charged — in the
 * month it was charged — can be given back, and never below zero.
 */
export function refundRun(gate) {
  if (!gate?.ok || gate.paid || !gate.month) return false;
  const s = loadState();
  const n = s.runs[gate.month] || 0;
  if (n <= 0) return false;
  s.runs[gate.month] = n - 1;
  saveState(s);
  return true;
}

export function usage() {
  const s = loadState();
  const mk = monthKey();
  /* Clamped, because a count above the limit was never a real count — it was
   * refused attempts being charged (see recordRun). A machine that already
   * carries an inflated number from before that fix must not keep reporting
   * "4/3": the state is left alone, and the DISPLAY stops asserting something
   * that cannot be true. */
  const counted = s.runs[mk] || 0;
  const used = isPaid() ? counted : Math.min(counted, FREE_RUNS);
  if (isPaid()) return { paid: true, used, limit: null };
  return { paid: false, used, limit: FREE_RUNS, remaining: Math.max(0, FREE_RUNS - used) };
}

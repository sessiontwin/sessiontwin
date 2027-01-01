/**
 * `morning connect` — connect this Mac with a code the user approves, not a token
 * the user pastes (RFC 8628 shape).
 *
 *   1. POST {api}/workspace {action:"device_code_start", machine_label}
 *      ← device_code (a secret that never leaves this process), user_code,
 *        verification_uri(_complete), expires_in, interval
 *   2. print the address and the code; open the browser when there is one.
 *      With no terminal (a script, CI, redirected output) the code and link
 *      are printed anyway and `redirectedOutput` adds a warning that they now
 *      sit in that redirected output — the credential still is not printed,
 *      and still arrives only after the approval below.
 *   3. POST {api}/workspace {action:"device_code_poll", device_code} every
 *      `interval` seconds until the plane answers one of:
 *        authorization_pending → keep waiting
 *        slow_down             → wait longer (the interval the plane names)
 *        access_denied         → stop: the user said no
 *        expired_token         → stop: start again
 *        200 {token, workspace_id} → the credential, handed over ONCE
 *   4. store it with `saveCloudConfig` — the same Keychain / ~/.morning path
 *      `morning link` and the companion pair already use.
 *
 * The plane side is `sessiontwin/supabase/functions/workspace/index.ts`
 * (`device_code_*`), and it mints through the same redeem the companion pair
 * uses — this file adds a way to ASK, not a second kind of credential.
 *
 * Every dependency that touches the world is injectable (fetch, clock, sleep,
 * the browser opener, the store), so the whole loop runs in a test with no
 * network and no waiting.
 */
import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { saveCloudConfig } from "./cloud.js";
import { officeOriginOf } from "./office-link.js";

/** The plane's poll answers, as the RFC names them. */
export const POLL_PENDING = "authorization_pending";
export const POLL_SLOW_DOWN = "slow_down";
export const POLL_DENIED = "access_denied";
export const POLL_EXPIRED = "expired_token";
/** The plane's own reason for a pairing an earlier poll already consumed. */
export const POLL_USED = "device_code_used";

/**
 * What an approval that did not arrive has already done on the plane. The
 * machine is named by `machineNoun(platform)`: "Mac" only on darwin (E5).
 */
function credentialReplaced(noun) {
  return `The company's machine credential may have been replaced by one this ${noun} never`
    + ` received, so this ${noun} and your other ${noun}s may be cut off — run morning connect again on each.`;
}

/** A poll interval the plane names is honoured, within these bounds. */
const MIN_INTERVAL_S = 1;
const MAX_INTERVAL_S = 60;

function boundedInterval(raw, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_INTERVAL_S, Math.max(MIN_INTERVAL_S, Math.round(n)));
}

/**
 * What this machine calls itself, for them to recognise on the approval page.
 * The plane treats it as untrusted and says so; it is a label, not proof.
 *
 * NEVER THE HOSTNAME. A Mac's hostname is usually its owner's name
 * ("Jordans-MacBook-Pro"), and this label is sent to the plane and stored in
 * `device_pairings.machine_label` before anyone has approved anything. So the
 * default is the platform ("Mac-" on macOS) plus four random letters: nothing derived from the
 * machine or the person, and the same four letters are printed here, so the user
 * can still match the page to the terminal. A name the user chooses goes through
 * `morning connect --label <name>`.
 */
export const DEFAULT_LABEL_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
export const DEFAULT_LABEL_SUFFIX_LENGTH = 4;
export const MACHINE_LABEL_MAX = 64;

/*
 * THE PLATFORM, NAMED TRULY (E5, 2026-10-29). On the Linux self-host stack
 * this printed "Connect this Mac to your company" and asked as "Mac-QZTB": the
 * owner approving the code was told a Mac was asking. "Mac" is said only on
 * darwin; the label's prefix is the platform's, still nothing of the machine
 * or the person.
 */
const LABEL_PREFIX = { darwin: "Mac", linux: "Linux", win32: "Windows" };

/** What this machine is called in the lines the user reads: "Mac" only on macOS. */
export function machineNoun(platform = process.platform) {
  return platform === "darwin" ? "Mac" : "machine";
}

export function defaultMachineLabel({ pick = (n) => randomInt(n), platform = process.platform } = {}) {
  let suffix = "";
  for (let i = 0; i < DEFAULT_LABEL_SUFFIX_LENGTH; i++) {
    suffix += DEFAULT_LABEL_ALPHABET[pick(DEFAULT_LABEL_ALPHABET.length)];
  }
  return `${LABEL_PREFIX[platform] || "Machine"}-${suffix}`;
}

/**
 * A label the user typed with `--label`. Control characters are dropped and the
 * length is capped at the plane's limit (64, the column's check constraint);
 * an empty result falls back to the non-identifying default.
 */
export function explicitMachineLabel(raw) {
  // eslint-disable-next-line no-control-regex
  const s = String(raw ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, MACHINE_LABEL_MAX);
  return s || defaultMachineLabel();
}

/** The address this Mac tried, as the user would type it (host and port). */
export function hostOf(apiBase) {
  try {
    return new URL(String(apiBase)).host || String(apiBase);
  } catch {
    return String(apiBase);
  }
}

/** A network failure, said with the address and the network's own reason. */
function unreachable(polled, lead, tail = "") {
  const why = polled.code || polled.cause || polled.error || "no reason given";
  return {
    ok: false,
    reason: "network",
    host: polled.host,
    code: polled.code || null,
    error: `${lead} at ${polled.host} (${why})${tail}`,
  };
}

async function postWorkspace(fetchImpl, apiBase, body, timeoutMs) {
  const url = `${String(apiBase).replace(/\/$/, "")}/workspace`;
  let res;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // undici says "fetch failed" for every refusal; the reason the user can act on
    // (ECONNREFUSED, ENOTFOUND, a TLS code) is on `cause`. Keep it, and the
    // host, so the CLI can say which address this Mac could not reach.
    const code = err?.cause?.code || err?.code || (err?.name === "TimeoutError" ? "timeout" : null);
    return {
      ok: false,
      network: true,
      status: null,
      data: null,
      code,
      host: hostOf(apiBase),
      cause: err?.cause?.message || null,
      error: err?.message || String(err),
    };
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { ok: res.ok, network: false, status: res.status, data, error: data?.error || null };
}

/** Open a URL in the default browser, where there is one. Never throws. */
export function openInBrowser(url, { platform = process.platform, spawnImpl = spawn } = {}) {
  const cmd = platform === "darwin" ? "open" : platform === "win32" ? null : "xdg-open";
  if (!cmd) return false;
  try {
    const child = spawnImpl(cmd, [url], { stdio: "ignore", detached: true });
    child.on?.("error", () => {});
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}

/**
 * Run the whole pairing. Resolves to one of:
 *   { ok: true,  workspace_id, token_prefix }
 *   { ok: false, reason: "denied" | "expired" | "start_failed" | "poll_failed"
 *                       | "no_credential_in_answer" | "answer_lost"
 *                       | "store_failed", error }
 *   { ok: false, reason: "network", host, code, error }  — this Mac could not
 *     reach the plane at all (start), or stopped reaching it (poll); `code` is
 *     the network's own reason (ECONNREFUSED, ENOTFOUND, …) when it gave one
 *
 * It never returns or logs the raw token; the token goes straight to `save`.
 */
export async function connectWithDeviceCode({
  apiBase,
  platform = process.platform,
  machineLabel = defaultMachineLabel({ platform }),
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  now = () => Date.now(),
  openBrowser = openInBrowser,
  save = saveCloudConfig,
  log = (line) => console.log(line),
  redirectedOutput = false,
  requestTimeoutMs = 30_000,
  maxConsecutiveNetworkErrors = 5,
} = {}) {
  if (!apiBase) return { ok: false, reason: "start_failed", error: "no API base" };

  const started = await postWorkspace(fetchImpl, apiBase, {
    action: "device_code_start",
    machine_label: machineLabel,
  }, requestTimeoutMs);
  if (started.network) return unreachable(started, "could not reach SessionTwin");
  const s = started.data || {};
  if (!started.ok || !s.device_code || !s.user_code) {
    return {
      ok: false,
      reason: "start_failed",
      status: started.status,
      error: started.error || `the plane answered ${started.status ?? "nothing"} with no pairing`,
    };
  }

  const deviceCode = String(s.device_code);
  const expiresInS = Number(s.expires_in) > 0 ? Number(s.expires_in) : 600;
  const expiresAt = now() + expiresInS * 1000;
  let intervalS = boundedInterval(s.interval, 5);
  const url = String(s.verification_uri_complete || s.verification_uri || "");

  log("");
  const noun = machineNoun(platform);
  log(`  Connect this ${noun} to your company`);
  log("");
  log(`  1. Open   ${url}`);
  log(`  2. Type this code on that page  ${s.user_code}`);
  log("  3. Approve it, signed in as your company's owner.");
  log("");
  log(`  This ${noun} is asking as "${s.machine_label || machineLabel}". The code expires in ${Math.round(expiresInS / 60)} minutes.`);
  if (redirectedOutput) {
    log("  ⚠ No terminal: the code and the link above are written to redirected output");
    log("    (a pipe, a file or a log), so anyone who can read that output can see the code.");
    log("    No credential is printed: it arrives here only after you approve, and is stored, never shown.");
  }
  if (url && openBrowser(url)) log("  (Opened your browser. If it did not open, copy the address above.)");
  log("  Waiting for your approval — Ctrl-C to stop.");

  let networkErrors = 0;
  while (now() < expiresAt) {
    await sleep(intervalS * 1000);
    const polled = await postWorkspace(fetchImpl, apiBase, {
      action: "device_code_poll",
      device_code: deviceCode,
    }, requestTimeoutMs);

    if (polled.network) {
      networkErrors += 1;
      if (networkErrors >= maxConsecutiveNetworkErrors) {
        return unreachable(polled, "lost contact with SessionTwin", ` after ${networkErrors} tries in a row`);
      }
      continue;
    }
    networkErrors = 0;
    const d = polled.data || {};
    const said = String(d.reason || d.error || "");

    if (polled.ok) {
      if (typeof d.token !== "string" || !d.token.startsWith("stwin_") || !d.workspace_id) {
        return {
          ok: false,
          reason: "no_credential_in_answer",
          error: "the plane said yes but sent no usable credential — nothing was stored",
        };
      }
      // The plane has consumed the pairing and replaced the company's machine
      // credential; a store that refuses it now must be said, not thrown (F166).
      try {
        // office_url: where this plane's approval page lives — the office the
        // mission links point at afterwards (lib/office-link.js).
        const officeUrl = officeOriginOf(url);
        save({
          token: d.token, workspace_id: String(d.workspace_id), api_base: apiBase, linked_via: "device_code",
          ...(officeUrl ? { office_url: officeUrl } : {}),
        });
      } catch (err) {
        return {
          ok: false,
          reason: "store_failed",
          error: `approved, but this ${noun} could not store the credential (${err?.message || err}).`
            + ` ${credentialReplaced(noun)}`,
        };
      }
      return { ok: true, workspace_id: String(d.workspace_id), token_prefix: `${d.token.slice(0, 12)}…` };
    }
    if (said === POLL_USED) {
      // Only reachable after a poll whose answer never arrived: that poll was
      // the approval, and it minted (F166). Not an expired code.
      return {
        ok: false,
        reason: "answer_lost",
        error: `approved, but the plane's one answer was lost on the way to this ${noun}. ${credentialReplaced(noun)}`,
      };
    }
    if (said === POLL_PENDING) {
      intervalS = boundedInterval(d.interval, intervalS);
      continue;
    }
    if (said === POLL_SLOW_DOWN) {
      intervalS = boundedInterval(d.interval, intervalS + 5);
      continue;
    }
    if (said === POLL_DENIED) {
      return { ok: false, reason: "denied", error: `the owner denied this ${noun} — nothing was stored` };
    }
    if (said === POLL_EXPIRED || polled.status === 410) {
      return { ok: false, reason: "expired", error: d.error || "the code expired before it was approved" };
    }
    // Anything else — a 5xx, a refusal this client does not know — is not a
    // yes. Stop rather than poll a door that is answering something else.
    return {
      ok: false,
      reason: "poll_failed",
      status: polled.status,
      error: polled.error || `the plane answered ${polled.status}`,
    };
  }
  return { ok: false, reason: "expired", error: "the code expired before it was approved" };
}

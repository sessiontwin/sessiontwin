/**
 * Morning CLI credential storage.
 *
 * The SessionTwin CLI token (stwin_…) is bearer-equivalent for the workspace
 * report API. Prefer OS Keychain on macOS; fall back to a 0600 file under
 * ~/.morning. cloud.json keeps metadata only when the secret is off-disk.
 *
 * Override: MORNING_CREDENTIAL_STORE=file|keychain. Default: the file store off
 * darwin, and on darwin whenever HOME is not the account's passwd home or
 * MORNING_HOME sits under a temp root (isolatedHome below); otherwise keychain.
 * Even in keychain mode a failed `security` call falls back to the file, so the
 * store that actually holds a token is the one cloud.json records
 * (`credential_store`), never this mode. Reads follow that record too: a token
 * recorded in the Keychain is never read from the file because one Keychain
 * read failed (loadCliToken).
 */

import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync, unlinkSync, chmodSync, realpathSync } from "node:fs";
import { insecureReason, writeFileNoFollow } from "./fs-trust.js";
import { homedir, tmpdir, userInfo } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { morningHome } from "./paths.js";

export const CREDENTIAL_SERVICE = "sessiontwin.morning.cli";
export const DEFAULT_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days local expiry

function morningDir() {
  return morningHome();
}

/** Per-workspace file secret — never share one token file across workspaces. */
export function fileSecretPath(workspaceId) {
  const id = String(workspaceId || "default").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) || "default";
  return join(morningDir(), `cli.token.${id}`);
}

/** @deprecated legacy unscoped path — migrated on read */
function legacyFileSecretPath() {
  return join(morningDir(), "cli.token");
}

export function credentialStoreMode(env = process.env) {
  const forced = String(env.MORNING_CREDENTIAL_STORE || "").toLowerCase();
  if (forced === "file" || forced === "keychain") return forced;
  if (process.platform !== "darwin") return "file";
  return isolatedHome(env) ? "file" : "keychain";
}

/**
 * Is this process running under a HOME that is not the account's own, or a
 * MORNING_HOME under a temporary root? Then the keychain is not this HOME's.
 *
 * The macOS login Keychain ignores HOME. A process whose HOME is a scratch
 * directory under /var/folders still reads and writes the founder's own
 * keychain, so a test, a rehearsal or a stranger-journey run that only moved
 * HOME was writing their real credentials (2026-10-07; the leading suspect for
 * the credential loss of 2026-10-08). Only the platform DEFAULT moves: an
 * explicit MORNING_CREDENTIAL_STORE is honoured as typed above — forcing
 * `keychain` against a fake `security` on PATH is a seam tests rely on.
 *
 * A uid with no passwd entry (os.userInfo() throws) cannot prove whose home
 * this is, so it is treated as isolated too.
 */
function isolatedHome(env) {
  let passwdHome;
  try {
    passwdHome = userInfo().homedir;
  } catch {
    return true;
  }
  if (!passwdHome || realOrSelf(homedir()) !== realOrSelf(passwdHome)) return true;
  const mh = String(env.MORNING_HOME ?? "");
  if (mh !== "" && isAbsolute(mh)) {
    const real = realOrSelf(mh);
    const roots = [
      realOrSelf(tmpdir()), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders", "/var/tmp", "/private/var/tmp",
    ];
    if (roots.some((r) => real === r || real.startsWith(r.endsWith(sep) ? r : r + sep))) return true;
  }
  return false;
}

function realOrSelf(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(String(p || ""));
  }
}

/**
 * How long a `security` call may take before we stop waiting for it.
 *
 * `security` can block **forever**: a locked keychain, or an item whose ACL no
 * longer matches the calling binary, puts up a GUI authorization dialog and waits
 * for a human. `spawnSync` with no timeout waits with it. On a laptop running
 * `morning watch` unattended — the entire point of this product — that is not a
 * slow path, it is a freeze with no message and no ledger entry, and the operator
 * finds it in the morning having done nothing all night.
 *
 * Observed 2026-08-10 on this host: two `security add-generic-password` processes
 * stuck for minutes with the suite wedged behind them, which is how it was found.
 *
 * Two seconds is far beyond a normal keychain round trip (milliseconds) and far
 * below anything a human would call hung. On timeout the call reports failure and
 * every caller already falls back to the 0600 file store, so the credential path
 * degrades to the documented alternative instead of stopping.
 */
const KEYCHAIN_TIMEOUT_MS = 2000;

/**
 * Which `security` is asked (SEC-31 residual, 2026-11-13). By bare name it was
 * whatever came first on PATH, and that program is handed their CLI token on
 * every link (`security -i` reads it on stdin) and asked for it on every read.
 * On macOS the real one is /usr/bin/security, SIP-protected. A process whose
 * home is not the account's own (`isolatedHome`: a test, a rehearsal) still
 * resolves it through PATH: that is the seam the keychain suites use to put a
 * fake in front of it, and the same rule already keeps such a process off the
 * real login keychain by default.
 */
export const SYSTEM_SECURITY = "/usr/bin/security";
export function securityBinary(env = process.env) {
  return isolatedHome(env) ? "security" : SYSTEM_SECURITY;
}

/** `security`, bounded. Never blocks on an authorization prompt. */
function security(args, opts = {}) {
  return spawnSync(securityBinary(process.env), args, {
    encoding: "utf8",
    timeout: KEYCHAIN_TIMEOUT_MS,
    killSignal: "SIGKILL",
    ...opts,
  });
}

/** `security` exit status for "no such item" — the one non-zero that means done. */
const SECURITY_ITEM_NOT_FOUND = 44;

/**
 * What a Keychain read found — four answers, never two.
 *
 *   found    the item, with its secret
 *   missing  `security` answered and there is no such item
 *   absent   there is no `security` to ask (ENOENT): this machine has no Keychain
 *   failed   anything else — a timeout, a locked keychain, a refused ACL prompt
 *
 * `failed` is a hiccup, not an answer. Reading it as "not in the Keychain" is
 * what let `loadCliToken` hand back a file token older than the Keychain's.
 *
 * @returns {{ state: "found"|"missing"|"absent"|"failed", secret: string|null }}
 */
function keychainRead(account) {
  const r = security(["find-generic-password", "-s", CREDENTIAL_SERVICE, "-a", account, "-w"]);
  if (r.error?.code === "ENOENT") return { state: "absent", secret: null };
  if (r.status === 0) {
    const secret = String(r.stdout || "").trim() || null;
    return { state: secret ? "found" : "missing", secret };
  }
  if (r.status === SECURITY_ITEM_NOT_FOUND) return { state: "missing", secret: null };
  return { state: "failed", secret: null };
}

/**
 * The store cloud.json records for `account` — "keychain", "file", or null when
 * it records none for this account (no cloud.json, an unreadable one, another
 * workspace's, a link written before `credential_store` existed, or a slot that
 * is not the active link, such as a quarantine). Read here, not imported from
 * cloud.js, which imports this file.
 */
function recordedStore(account) {
  let meta;
  try {
    meta = JSON.parse(readFileSync(join(morningDir(), "cloud.json"), "utf8"));
  } catch {
    return null;
  }
  if (!meta || typeof meta !== "object" || String(meta.workspace_id ?? "") !== account) return null;
  return meta.credential_store === "keychain" || meta.credential_store === "file" ? meta.credential_store : null;
}

/**
 * What may appear, unquoted, on a `security -i` command line. Anything else —
 * whitespace, quotes, a newline that would start a second command — is refused
 * here and the caller falls back to the 0600 file store.
 */
const INTERACTIVE_SAFE = /^[A-Za-z0-9._~+/=:@-]+$/;

function keychainSet(account, secret) {
  if (!INTERACTIVE_SAFE.test(account) || !INTERACTIVE_SAFE.test(secret)) return false;
  security(
    ["delete-generic-password", "-s", CREDENTIAL_SERVICE, "-a", account],
    { stdio: "ignore" },
  );
  // The secret goes to `security -i` on stdin, never as `-w <secret>` in argv:
  // any local uid can read another process's argv with `ps -axww` (audit F80).
  // Interactive mode exits with the command's own status.
  const r = security(["-i"], {
    input: `add-generic-password -s ${CREDENTIAL_SERVICE} -a ${account} -w ${secret} -U\n`,
  });
  // A timeout sets `error` and leaves `status` null; `=== 0` already rejects that,
  // and the caller falls back to the file store.
  return r.status === 0;
}

function keychainDelete(account) {
  security(
    ["delete-generic-password", "-s", CREDENTIAL_SERVICE, "-a", account],
    { stdio: "ignore" },
  );
}

/**
 * SEC-30 (2026-11-13): the file store follows no symlink and trusts no
 * directory another account can write or owns. The same check the done-when
 * allowlist uses (lib/fs-trust.js `insecureReason`), plus a symlink refusal.
 * Throws, by name: a store that cannot be trusted is not an empty store, and
 * a token read through a planted link is someone else's token.
 */
function assertTrustedDir(dir) {
  let st;
  try {
    st = lstatSync(dir);
  } catch (e) {
    if (e?.code === "ENOENT") return;
    throw e;
  }
  if (st.isSymbolicLink()) throw new Error(`credential store refused: ${dir} is a symlink`);
  const bad = insecureReason(dir, "directory");
  if (bad) throw new Error(`credential store refused: ${bad.why} (${bad.do})`);
}

function assertNotLink(p) {
  let st;
  try {
    st = lstatSync(p);
  } catch (e) {
    if (e?.code === "ENOENT") return;
    throw e;
  }
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`credential store refused: ${p} is not a regular file (a symlink is never followed)`);
}

function fileGet(workspaceId) {
  const p = fileSecretPath(workspaceId);
  assertTrustedDir(morningDir());
  assertNotLink(p);
  assertNotLink(legacyFileSecretPath());
  if (existsSync(p)) {
    try {
      return readFileSync(p, "utf8").trim() || null;
    } catch {
      return null;
    }
  }
  // One-shot migrate from unscoped cli.token into per-workspace path.
  const legacy = legacyFileSecretPath();
  if (!existsSync(legacy)) return null;
  try {
    const secret = readFileSync(legacy, "utf8").trim();
    if (!secret) return null;
    fileSet(workspaceId, secret);
    try {
      unlinkSync(legacy);
    } catch {
      /* ignore */
    }
    return secret;
  } catch {
    return null;
  }
}

function fileSet(workspaceId, secret) {
  const dir = morningDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Never chmod through a link: a symlinked store is refused just below.
  if (!lstatSync(dir).isSymbolicLink()) {
    try {
      chmodSync(dir, 0o700);
    } catch {
      /* ignore */
    }
  }
  assertTrustedDir(dir);
  const p = fileSecretPath(workspaceId);
  // Temp + fsync + rename, 0600, never through a symlink (SEC-30).
  writeFileNoFollow(p, `${secret}\n`, { mode: 0o600 });
  // Remove ambiguous legacy file so it cannot authenticate the wrong workspace.
  const legacy = legacyFileSecretPath();
  if (existsSync(legacy)) {
    try {
      unlinkSync(legacy);
    } catch {
      /* ignore */
    }
  }
  return true;
}

function fileDelete(workspaceId) {
  for (const p of [fileSecretPath(workspaceId), legacyFileSecretPath()]) {
    if (existsSync(p)) {
      try {
        unlinkSync(p);
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * Persist the raw CLI token for a workspace account id.
 * @returns {{ ok: boolean, store: string, error?: string }}
 */
export function storeCliToken(workspaceId, token, env = process.env) {
  const account = String(workspaceId || "default");
  const secret = String(token || "").trim();
  if (!secret) return { ok: false, store: "none", error: "empty token" };
  const mode = credentialStoreMode(env);
  if (mode === "keychain") {
    if (keychainSet(account, secret)) {
      // The Keychain now holds the newest secret. A file left by an earlier
      // fallback holds an older one, and a later Keychain hiccup must have
      // nothing older to find.
      fileDelete(account);
      return { ok: true, store: "keychain" };
    }
    // A refused store (SEC-30) throws, as a failed write always did here.
    if (fileSet(account, secret)) return { ok: true, store: "file", error: "keychain unavailable — used file fallback" };
    return { ok: false, store: "keychain", error: "keychain and file store failed" };
  }
  if (fileSet(account, secret)) return { ok: true, store: "file" };
  return { ok: false, store: "file", error: "file store failed" };
}

export function loadCliToken(workspaceId, env = process.env) {
  return readCliToken(workspaceId, env).token;
}

/**
 * `loadCliToken`, with the outcome of the read kept.
 *
 * `loadCliToken` answers a token or null, and null used to mean two different
 * things: "there is no token" and "the Keychain did not answer" (a locked
 * login keychain, a refused ACL prompt, the two-second bound). The second is
 * not an unlinked machine — the link is intact and the next read may succeed —
 * so `resolveActiveToken` needs to tell them apart.
 *
 *   found              a token, from whichever store answered
 *   missing            the recorded store answered, and holds nothing
 *   keychain_failed    cloud.json records the Keychain, and the Keychain read
 *                      failed (keychainRead `failed`); no file was consulted
 *
 * @returns {{ token: string|null, state: "found"|"missing"|"keychain_failed" }}
 */
export function readCliToken(workspaceId, env = process.env) {
  const account = String(workspaceId || "default");
  const out = (token) => ({ token: token || null, state: token ? "found" : "missing" });
  const mode = credentialStoreMode(env);
  if (mode === "keychain") {
    // Do not fall back to a different workspace's file secret.
    //
    // The store cloud.json records is the one that is read. Two slots can hold
    // this account's token, and only the recorded one is the live link:
    //   · recorded "file": the Keychain refused the last write, so whatever it
    //     still holds is older (its delete may have hiccupped too). File only.
    //   · recorded "keychain": a failed Keychain read is NOT a reason to read the
    //     file — a file there was written by an earlier fallback and is older.
    //     The file answers only when there is no `security` at all.
    //   · nothing recorded for this account (a pre-record link, a quarantine
    //     slot): the old order, Keychain then file.
    const recorded = recordedStore(account);
    if (recorded === "file") return out(fileGet(account));
    const kc = keychainRead(account);
    if (kc.secret) return out(kc.secret);
    if (kc.state === "absent" || recorded !== "keychain") return out(fileGet(account));
    return { token: null, state: kc.state === "failed" ? "keychain_failed" : "missing" };
  }
  return out(fileGet(account));
}

export function clearCliToken(workspaceId, env = process.env) {
  const account = String(workspaceId || "default");
  if (credentialStoreMode(env) === "keychain") keychainDelete(account);
  fileDelete(account);
}

/**
 * Remove EVERY CLI token this machine stored, for every workspace — what
 * `morning unlink` promises (audit F222). `clearCliToken` removes one account,
 * the one cloud.json names, and a workspace linked before it kept its live
 * token on disk or in the Keychain.
 *
 * Every removal is checked. What could not be removed is returned by name, so
 * the caller says so instead of printing ✓.
 *
 * @returns {{ failed: string[] }}
 */
export function clearAllCliTokens(env = process.env) {
  const failed = [];
  if (credentialStoreMode(env) === "keychain") {
    // One `delete-generic-password -s <service>` removes one matching item, any
    // account; repeat until `security` says none is left. Bounded, and a
    // timeout or refusal (locked keychain) is a failure, never "cleared".
    let done = false;
    for (let i = 0; i < 100 && !done; i += 1) {
      const r = security(["delete-generic-password", "-s", CREDENTIAL_SERVICE], { stdio: "ignore" });
      if (r.status === SECURITY_ITEM_NOT_FOUND) done = true;
      else if (r.status !== 0) break;
    }
    if (!done) failed.push(`Keychain items under service ${CREDENTIAL_SERVICE}`);
  }
  let names = [];
  try {
    names = readdirSync(morningDir());
  } catch (e) {
    if (e?.code !== "ENOENT") failed.push(morningDir());
  }
  for (const name of names) {
    if (name !== "cli.token" && !name.startsWith("cli.token.")) continue;
    const p = join(morningDir(), name);
    try {
      unlinkSync(p);
    } catch (e) {
      if (e?.code !== "ENOENT") failed.push(p);
    }
  }
  return { failed };
}

export function tokenTtlMs(env = process.env) {
  const raw = env.MORNING_TOKEN_TTL_MS;
  if (raw === "0" || raw === "false") return null; // disable local expiry
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return n;
  return DEFAULT_TOKEN_TTL_MS;
}

/**
 * What a worker says when the login Keychain holds its credential and did not
 * answer — the words `resolveActiveToken` and the watch refusal share.
 */
export const KEYCHAIN_UNAVAILABLE = "the Keychain did not answer (locked or timed out); the link is intact"
  + " — unlock the login keychain; the worker retries next cycle";

/**
 * @returns {{ ok: true, token: string } | { ok: false, error: string, reason: string }}
 *   reason: missing_credential | keychain_unavailable | expired_token | wrong_workspace
 */
export function resolveActiveToken(cfg, env = process.env, nowMs = Date.now()) {
  if (!cfg?.workspace_id) {
    return { ok: false, reason: "missing_credential", error: "not linked — missing workspace_id" };
  }
  const read = cfg.token ? { token: cfg.token, state: "found" } : readCliToken(cfg.workspace_id, env);
  const token = read.token;
  const ttl = tokenTtlMs(env);
  const expired = () => {
    if (ttl == null || !cfg.token_expires_at) return false;
    const exp = Date.parse(cfg.token_expires_at);
    return Number.isFinite(exp) && nowMs > exp;
  };
  const expiredRefusal = {
    ok: false,
    reason: "expired_token",
    error: "CLI token expired locally — re-link: morning link --token stwin_… --workspace <id>",
  };
  if (!token) {
    if (read.state === "keychain_failed") {
      // The link is recorded in the Keychain and the Keychain did not answer.
      // That is not "not linked": re-linking would mint a new credential to
      // replace one that is still good. An expiry, if there is one, is still
      // the truer sentence — it needs the re-link whatever the Keychain does.
      if (expired()) return expiredRefusal;
      return { ok: false, reason: "keychain_unavailable", error: KEYCHAIN_UNAVAILABLE };
    }
    return { ok: false, reason: "missing_credential", error: "not linked — run: morning link --token stwin_… --workspace <id>" };
  }
  if (expired()) return expiredRefusal;
  if (cfg.expected_workspace_id && cfg.expected_workspace_id !== cfg.workspace_id) {
    return { ok: false, reason: "wrong_workspace", error: "linked workspace does not match expected workspace" };
  }
  return { ok: true, token };
}

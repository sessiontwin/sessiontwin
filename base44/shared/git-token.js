/**
 * Encrypt Git/Mail provider tokens at rest (AES-GCM), bound to the row they sit on.
 *
 * Works in Deno, Node and the browser via Web Crypto — shared/ may not import
 * node builtins (bin/verify.js enforces it), so this is `crypto.subtle` only.
 *
 * ## Why the binding exists (audit G-10)
 *
 * AES-GCM without additional authenticated data proves the ciphertext was made
 * by someone holding the key. It does not prove it belongs *here*. Every
 * GitConnection/MailConnection row in the deployment is encrypted under the same
 * `GIT_TOKEN_ENCRYPTION_SECRET`, so a ciphertext lifted off Alice's row and
 * pasted onto Bob's decrypted cleanly: Bob's missions would then act on GitHub
 * as Alice. That is a confused deputy, and the tag alone never catches it
 * because the blob is perfectly authentic — just relocated.
 *
 * So each blob is now encrypted with AAD naming the context it belongs to:
 * a scheme version, a purpose (which entity's token this is) and the
 * workspace it serves. Wrong context → `crypto.subtle.decrypt` rejects. There
 * is no partial plaintext to inspect; AES-GCM verifies the tag before
 * releasing any bytes.
 *
 * ## Why the workspace and not the row id
 *
 * The row id would be a tighter binding, but it does not exist yet when the
 * token is encrypted — `GitConnection.create()` mints the id, and the
 * ciphertext is one of the fields handed to `create()`. Binding to it would
 * mean create-then-re-encrypt-then-update: two writes, and a crash between
 * them leaves a row whose ciphertext can never be opened again — a bricked
 * connection, traded for protection against moving a blob *within a single
 * workspace*, which crosses no privilege boundary (same tenant, same
 * owner-gated actions, and every load path already filters by workspace_id).
 * The workspace is the boundary that matters, so the workspace is what is
 * bound. `purpose` additionally stops a Gmail refresh-token blob from being
 * replayed into a GitConnection row inside the same workspace.
 *
 * ## Versioning and migration
 *
 * v2 ciphertexts carry a literal `v2.` prefix (base64 has no `.`, so the
 * marker is unambiguous). Blobs written before this scheme have no prefix and
 * were encrypted with no AAD; they still decrypt, through an explicit legacy
 * branch, and `decryptGitTokenDetailed` reports `needs_upgrade` so the caller
 * re-encrypts them bound. `encryptGitToken` *always* writes v2 and always
 * requires a context — an unbound blob can never be created again.
 *
 * A legacy blob that is never read and never rewritten stays legacy and stays
 * unbound. `GIT_TOKEN_REFUSE_LEGACY=1` closes that residue once an operator
 * believes migration is complete: legacy blobs then fail closed instead of
 * decrypting.
 */

/** Ciphertext scheme marker. Bumped only when the AAD recipe changes. */
export const GIT_TOKEN_SCHEME = "v2";
const V2_PREFIX = `${GIT_TOKEN_SCHEME}.`;
const AAD_NAMESPACE = "sessiontwin.token.v2";

/** Purpose tags — part of the AAD, so they are a wire format. Do not rename. */
export const GIT_TOKEN_PURPOSE_GITHUB = "git-connection";
export const GIT_TOKEN_PURPOSE_GMAIL = "mail-connection";
/**
 * The per-workspace GitHub webhook signing secret.
 *
 * It is not a provider token, but it is the same kind of thing: a bearer value
 * whose whole security property is that exactly one party holds it. It gets the
 * same envelope and its own purpose tag, so a webhook secret blob can never be
 * replayed into a token field (or the reverse) inside the same workspace.
 */
export const GIT_TOKEN_PURPOSE_WEBHOOK = "webhook-secret";

function envGet(k) {
  try { if (typeof Deno !== "undefined" && Deno.env?.get) return Deno.env.get(k); } catch {}
  if (typeof process !== "undefined" && process.env) return process.env[k];
  return undefined;
}

function b64(bytes) {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function b64dec(str) {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(str, "base64"));
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * The one place that decides whether a dev fallback key is acceptable.
 *
 * Exported so `gmail-oauth.js` can share the *policy*, not just the value. Those
 * two modules resolve the same secret, and they used to disagree about what to do
 * when it is missing: this one fails closed, while `oauthSecret()` returned the
 * literal `"dev-only-git-token-key"` unconditionally. That key signs the Gmail
 * OAuth **state** JWT, so a production deploy that forgot the env var would have
 * accepted state tokens anyone could mint — an account-linking forgery, from a
 * default. Two policies for one secret is the bug; one exported resolver is the fix.
 */
export function encryptionSecret() {
  const s = envGet("GIT_TOKEN_ENCRYPTION_SECRET") || envGet("OAUTH_JWT_SECRET");
  if (s) return s;
  // Fail closed whenever we are not in an explicit local/dev runtime.
  // Base44 Deno often omits NODE_ENV=production — never fall back to a known key there.
  const nodeEnv = envGet("NODE_ENV");
  const allowDevFallback = nodeEnv === "test"
    || nodeEnv === "development"
    || envGet("ALLOW_DEV_GIT_TOKEN_KEY") === "1";
  if (!allowDevFallback) {
    throw new Error("GIT_TOKEN_ENCRYPTION_SECRET (or OAUTH_JWT_SECRET) is required");
  }
  return "dev-only-git-token-key";
}

async function importAesKey(secret) {
  const raw = new TextEncoder().encode(secret);
  const hash = await crypto.subtle.digest("SHA-256", raw);
  return crypto.subtle.importKey("raw", hash, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/**
 * The AAD is a canonical, unambiguous string. Field values may not contain the
 * separators, so no value can impersonate a different field layout.
 * @param {{ purpose?: string, workspace_id?: string }} context
 */
function tokenAad(context) {
  const purpose = String(context?.purpose ?? "").trim();
  const workspaceId = String(context?.workspace_id ?? "").trim();
  if (!purpose) throw new Error("git token context requires a purpose");
  if (!workspaceId) throw new Error("git token context requires a workspace_id");
  if (/[|=]/.test(purpose) || /[|=]/.test(workspaceId)) {
    throw new Error("git token context fields may not contain '|' or '='");
  }
  return new TextEncoder().encode(`${AAD_NAMESPACE}|purpose=${purpose}|workspace=${workspaceId}`);
}

/** Binding context for a GitConnection row (or the workspace about to own one). */
export function gitConnectionTokenContext(row) {
  return { purpose: GIT_TOKEN_PURPOSE_GITHUB, workspace_id: row?.workspace_id ?? row?.id ?? "" };
}

/** Binding context for a MailConnection row (or the workspace about to own one). */
export function mailConnectionTokenContext(row) {
  return { purpose: GIT_TOKEN_PURPOSE_GMAIL, workspace_id: row?.workspace_id ?? row?.id ?? "" };
}

/**
 * Binding context for a workspace's GitHub webhook secret.
 *
 * The AAD is what makes the secret genuinely per-tenant rather than merely
 * stored per-tenant. Every row in the deployment is encrypted under the same
 * key, so without the binding a ciphertext lifted from workspace A onto
 * workspace B's row would open cleanly and B would then verify — and act on —
 * events signed for A. With it, `crypto.subtle.decrypt` rejects and there is no
 * plaintext to inspect.
 *
 * Pass the Workspace row itself (its `id` is the workspace) or any row carrying
 * `workspace_id`.
 */
export function webhookSecretContext(row) {
  return { purpose: GIT_TOKEN_PURPOSE_WEBHOOK, workspace_id: row?.workspace_id ?? row?.id ?? "" };
}

/** True for a blob written before the AAD scheme existed. */
export function isLegacyGitTokenCiphertext(ciphertext) {
  return !String(ciphertext ?? "").startsWith(V2_PREFIX);
}

/**
 * @param {string} plaintext
 * @param {{ purpose: string, workspace_id: string }} context binding — required
 */
export async function encryptGitToken(plaintext, context) {
  const aad = tokenAad(context);
  const key = await importAesKey(encryptionSecret());
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    key,
    new TextEncoder().encode(String(plaintext)),
  );
  return { token_ciphertext: V2_PREFIX + b64(new Uint8Array(ct)), token_iv: b64(iv) };
}

/**
 * Decrypt and report which scheme the stored blob used.
 * @param {string} ciphertext @param {string} iv
 * @param {{ purpose: string, workspace_id: string }} context
 * @returns {Promise<{ token: string, scheme: "v2"|"legacy", needs_upgrade: boolean }>}
 */
export async function decryptGitTokenDetailed(ciphertext, iv, context) {
  const aad = tokenAad(context); // validated even on the legacy path, so callers stay honest
  const stored = String(ciphertext ?? "");
  const legacy = isLegacyGitTokenCiphertext(stored);
  if (legacy && envGet("GIT_TOKEN_REFUSE_LEGACY") === "1") {
    throw new Error("unbound (pre-v2) git token ciphertext refused: GIT_TOKEN_REFUSE_LEGACY=1");
  }
  const key = await importAesKey(encryptionSecret());
  const params = legacy
    ? { name: "AES-GCM", iv: b64dec(iv) }
    : { name: "AES-GCM", iv: b64dec(iv), additionalData: aad };
  const plain = await crypto.subtle.decrypt(params, key, b64dec(legacy ? stored : stored.slice(V2_PREFIX.length)));
  return {
    token: new TextDecoder().decode(plain),
    scheme: legacy ? "legacy" : GIT_TOKEN_SCHEME,
    needs_upgrade: legacy,
  };
}

/**
 * @param {string} ciphertext @param {string} iv
 * @param {{ purpose: string, workspace_id: string }} context
 */
export async function decryptGitToken(ciphertext, iv, context) {
  const { token } = await decryptGitTokenDetailed(ciphertext, iv, context);
  return token;
}

/**
 * Read a stored token and, if it is still an unbound legacy blob, rewrite it
 * bound. This is the migration: every read path upgrades what it touches, so a
 * connection in active use converts on first use with no reconnect.
 *
 * The rewrite is best-effort — a storage failure must not take down a read that
 * already has the plaintext in hand.
 *
 * @param {{ update?: (id: string, patch: object) => Promise<any> }} entity e.g. sr.entities.GitConnection
 * @param {{ id?: string, workspace_id?: string, token_ciphertext?: string, token_iv?: string }} row
 * @param {{ purpose: string, workspace_id: string }} context
 * @returns {Promise<{ token: string, scheme: string, upgraded: boolean }>}
 */
export async function decryptAndUpgradeGitToken(entity, row, context) {
  const detail = await decryptGitTokenDetailed(row?.token_ciphertext, row?.token_iv, context);
  if (!detail.needs_upgrade || !row?.id || typeof entity?.update !== "function") {
    return { token: detail.token, scheme: detail.scheme, upgraded: false };
  }
  try {
    const enc = await encryptGitToken(detail.token, context);
    await entity.update(row.id, { token_ciphertext: enc.token_ciphertext, token_iv: enc.token_iv });
    return { token: detail.token, scheme: GIT_TOKEN_SCHEME, upgraded: true };
  } catch {
    return { token: detail.token, scheme: detail.scheme, upgraded: false };
  }
}

/** @param {string} token */
export function tokenPrefix(token) {
  const t = String(token || "").trim();
  if (t.length <= 8) return `${t.slice(0, 4)}…`;
  return `${t.slice(0, 8)}…`;
}

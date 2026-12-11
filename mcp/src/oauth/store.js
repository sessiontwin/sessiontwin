/** In-memory OAuth store — swap for KV/D1 on Cloudflare Workers in production at scale. */

/** @typedef {{ client_id: string, client_name?: string, redirect_uris: string[], token_endpoint_auth_method?: string, client_secret?: string, created_at: number }} OAuthClient */

/** @typedef {{ code: string, client_id: string, redirect_uri: string, code_challenge: string, email: string, grant_id: string, workspace_id: string, scope: string, expires_at: number }} AuthCode */

/** @typedef {{ token: string, family_id?: string, client_id: string, email: string, grant_id: string, workspace_id: string, scope: string, expires_at: number }} RefreshRecord */

/**
 * THE UPSTREAM SESSION, HELD HERE AND NOWHERE ELSE.
 *
 * Until 2026-09-24 the token this server issued carried the upstream (Base44)
 * access token as a JWT claim, `b44`. A JWT is signed, not encrypted: anyone
 * holding the MCP access token — a log line, a proxy, the client itself —
 * could base64-decode the founder's upstream session out of it and use it
 * against the plane directly, with no MCP in the way.
 *
 * Now the MCP token carries an opaque `gid` and the Supabase session is held in
 * this map, keyed by it. The session leaves this process only in the
 * `Authorization` header of a request to the plane it came from.
 *
 * IN MEMORY, AND RECOVERABLE (2026-11-09). `fly.toml` scales to zero, so a
 * restart loses every grant held here. The refresh token this server issues is
 * the grant SEALED (crypto.js `sealRefreshToken`): after a restart the refresh
 * leg opens it and rebuilds the grant from it (handlers.js
 * `refreshFromSealed`), so the user stays signed in. An ACCESS token whose
 * grant is gone is still answered `grant_not_found` by `resolveBearer` — a
 * 401, after which the client refreshes — never a silent success, never a
 * token that half-works.
 *
 * @typedef {{ grant_id: string, email: string, workspace_id: string, upstream_access_token: string, upstream_refresh_token: string, upstream_expires_at: number, expires_at: number }} Grant
 */

/**
 * BOUNDED, for the reason `pendingAuth` is: a grant is written on every
 * completed sign-in, and the machine has 256MB. At the cap the OLDEST grant is
 * evicted and its holder gets `grant_not_found` and signs in again.
 */
export const GRANT_MAX = 2000;

/**
 * WHERE THIS STORE LIVES: "process" — one Node process's memory, shared with no
 * other machine. Two machines behind one Fly proxy are two stores: a client
 * registered on one is `invalid_client` on the other, and a code issued by one
 * is unknown to the other. `bin/ready.mjs` reads this and refuses a documented
 * `fly deploy` that does not pin a single machine (`--ha=false`). Change it only
 * when the store moves somewhere every machine shares.
 */
export const STORE_SCOPE = "process";

/**
 * BOUNDED, AND IT WAS NOT (audit F104). `POST /oauth/register` is open and
 * unauthenticated, so this is the one map a stranger could grow: 1500
 * anonymous registrations retained 139 MB on a 256MB machine. At the cap the
 * OLDEST client is evicted; its holder gets `invalid_client` and registers
 * again, which is what a scale-to-zero already does to every client. The size
 * of ONE client is bounded by `handleRegister`.
 */
export const CLIENT_MAX = 1000;

/**
 * A REFRESH TOKEN FAMILY is one authorization-code grant and every refresh
 * token rotated out of it. It is what makes a replay DETECTABLE: without it a
 * spent token is deleted, and a replayed one is indistinguishable from a string
 * nobody ever issued, so single use enforces itself and detects nothing
 * (OAuth 2.0 Security BCP §4.14.2). Found by review 2026-09-24.
 *
 * @typedef {{ live: Set<string>, spent: Set<string>, revoked: boolean, until: number, grant_id: string | null }} RefreshFamily
 */

/** Every this many spends, sweep families that can no longer matter. */
const SWEEP_EVERY = 256;

export class OAuthStore {
  constructor() {
    /** @type {Map<string, OAuthClient>} */
    this.clients = new Map();
    /** @type {Map<string, AuthCode>} */
    this.codes = new Map();
    /** @type {Map<string, RefreshRecord>} */
    this.refresh = new Map();
    /** @type {Map<string, Grant>} */
    this.grants = new Map();
    /** @type {Map<string, RefreshFamily>} */
    this.families = new Map();
    /** Spent refresh token → the family it belonged to. @type {Map<string, string>} */
    this.spent = new Map();
    this._spendsSinceSweep = 0;
  }

  /** @param {string} familyId */
  _family(familyId) {
    let fam = this.families.get(familyId);
    if (!fam) {
      fam = { live: new Set(), spent: new Set(), revoked: false, until: 0, grant_id: null };
      this.families.set(familyId, fam);
    }
    return fam;
  }

  /** A row with no family (written before families existed) is its own. */
  _familyOf(record) {
    return record.family_id || record.token;
  }

  /** Remove a row from the live Map and its family's live set. */
  _dropLive(token) {
    const row = this.refresh.get(token);
    if (!row) return null;
    this.refresh.delete(token);
    this.families.get(this._familyOf(row))?.live.delete(token);
    return row;
  }

  /**
   * A family is forgotten only once nothing in it can be live again: no live
   * row, and past the latest expiry any of its rows ever had. Until then a
   * replay of any of its spent tokens must still find it.
   */
  _sweep() {
    const now = Date.now();
    for (const [id, fam] of this.families) {
      if (fam.live.size === 0 && now > fam.until) {
        for (const t of fam.spent) this.spent.delete(t);
        this.families.delete(id);
      }
    }
  }

  /** @param {OAuthClient} client */
  saveClient(client) {
    while (this.clients.size >= CLIENT_MAX) {
      // Map iterates in insertion order, so the first key is the oldest.
      const oldest = this.clients.keys().next();
      if (oldest.done) break;
      this.clients.delete(oldest.value);
    }
    this.clients.set(client.client_id, client);
  }

  /** @param {string} clientId */
  getClient(clientId) {
    return this.clients.get(clientId) || null;
  }

  /** @param {AuthCode} record */
  saveCode(record) {
    this.codes.set(record.code, record);
  }

  /** @param {string} code */
  consumeCode(code) {
    const row = this.codes.get(code);
    if (!row) return null;
    this.codes.delete(code);
    if (Date.now() > row.expires_at) return null;
    return row;
  }

  /** @param {RefreshRecord} record */
  saveRefresh(record) {
    const familyId = this._familyOf(record);
    const fam = this._family(familyId);
    /* A family revoked while this token was being minted stays revoked: the
     * refresh grant spends synchronously and then awaits the signer, so a
     * replay can be detected BETWEEN the spend and this save. Storing the new
     * token anyway would hand the family a survivor. */
    if (fam.revoked) return false;
    const row = record.family_id ? record : { ...record, family_id: familyId };
    this.refresh.set(row.token, row);
    this.spent.delete(row.token);
    fam.spent.delete(row.token);
    fam.live.add(row.token);
    fam.until = Math.max(fam.until, row.expires_at);
    // One authorization code starts one family, over one grant.
    if (row.grant_id && !fam.grant_id) fam.grant_id = row.grant_id;
    return true;
  }

  /** @param {string} token */
  /**
   * The refresh row, WITHOUT spending it.
   *
   * `consumeRefresh` deletes before it returns, which is right for a grant that
   * is about to succeed and wrong for one that is about to be refused: the
   * client_id and client_secret checks added on 2026-09-17 run AFTER it, so a
   * single request with a missing client_id destroyed a valid refresh token and
   * forced the user through a full re-authorization. A caller that may refuse
   * reads first and spends only once it has decided. Found by review
   * 2026-09-18.
   */
  peekRefresh(token) {
    const row = this.refresh.get(token);
    if (!row) return null;
    if (Date.now() > row.expires_at) {
      // Evicted, not merely hidden: `consumeRefresh` used to be the only reader
      // and it deleted on the way past, so moving the read here would otherwise
      // leave every expired record in the Map for the life of the process.
      this._dropLive(token);
      return null;
    }
    return row;
  }

  /**
   * Spend a refresh token, and REMEMBER that it was spent. The memory is the
   * whole of reuse detection: `spentFamily` reads it, and `revokeFamily` acts
   * on it. A token spent here and then restored (`saveRefresh`, the grant's
   * error path) is live again and no longer counts as spent.
   *
   * @param {string} token
   */
  consumeRefresh(token) {
    const row = this._dropLive(token);
    if (!row) return null;
    const familyId = this._familyOf(row);
    this.spent.set(token, familyId);
    this._family(familyId).spent.add(token);
    if (++this._spendsSinceSweep >= SWEEP_EVERY) {
      this._spendsSinceSweep = 0;
      this._sweep();
    }
    if (Date.now() > row.expires_at) return null;
    return row;
  }

  /** @param {Grant} grant */
  saveGrant(grant, now = Date.now()) {
    for (const [id, row] of this.grants) {
      if (now > row.expires_at) this.grants.delete(id);
    }
    while (this.grants.size >= GRANT_MAX) {
      // Map iterates in insertion order, so the first key is the oldest.
      const oldest = this.grants.keys().next();
      if (oldest.done) break;
      this.grants.delete(oldest.value);
    }
    this.grants.set(grant.grant_id, grant);
  }

  /** @param {string} grantId @returns {Grant | null} */
  getGrant(grantId) {
    if (!grantId) return null;
    const row = this.grants.get(grantId);
    if (!row) return null;
    if (Date.now() > row.expires_at) {
      this.grants.delete(grantId);
      return null;
    }
    return row;
  }

  /** @param {string} grantId */
  dropGrant(grantId) {
    this.grants.delete(grantId);
  }

  /**
   * The family of a token that was issued and has already been spent, or null
   * for a token this store never issued (or has long forgotten). A non-null
   * answer to a presented token IS a replay.
   *
   * @param {string} token
   */
  spentFamily(token) {
    return this.spent.get(token) ?? null;
  }

  /**
   * Revoke every live refresh token of a family, and every one still being
   * minted for it. Returns how many live tokens were removed.
   *
   * @param {string} familyId
   */
  revokeFamily(familyId) {
    const fam = this._family(familyId);
    fam.revoked = true;
    let n = 0;
    for (const t of [...fam.live]) {
      if (this._dropLive(t)) n++;
    }
    /* THE GRANT GOES WITH THE FAMILY. Revoking only the refresh rows left the
     * grant — and the founder's upstream Supabase session in it — in this map:
     * every access token already minted from the family kept resolving through
     * `resolveBearer` for up to accessTtlSec, and the upstream session sat here
     * until the grant's own expiry. A compromised family has no survivor, the
     * access tokens and the session behind them included. */
    if (fam.grant_id) this.dropGrant(fam.grant_id);
    return n;
  }

  /** Whether this process holds any memory of a family, live, spent or revoked. @param {string} familyId */
  knowsFamily(familyId) {
    return this.families.has(familyId);
  }

  /** @param {string} familyId */
  familyRevoked(familyId) {
    return this.families.get(familyId)?.revoked === true;
  }

  /**
   * Record a SEALED token presented after a restart as spent, in a family this
   * process did not know until now (handlers.js `refreshFromSealed`). From here
   * on a second presentation of it is a replay, exactly as for a token this
   * process issued itself.
   *
   * `grantId` is the grant the restart path is about to hold for this family,
   * bound now so `revokeFamily` drops it even if the revocation lands while
   * that grant is being minted.
   *
   * @param {string} token @param {string} familyId @param {number} until ms; the token's own expiry
   * @param {string} [grantId]
   */
  markSpent(token, familyId, until, grantId) {
    const fam = this._family(familyId);
    if (grantId && !fam.grant_id) fam.grant_id = grantId;
    fam.spent.add(token);
    fam.until = Math.max(fam.until, until);
    this.spent.set(token, familyId);
  }

  /**
   * Forget a family entirely, so a sealed token of it is unknown here again.
   * Only for undoing `markSpent` when the server, not the token, failed
   * (Supabase unreachable). A revoked family is never forgotten.
   * @param {string} familyId
   */
  forgetFamily(familyId) {
    const fam = this.families.get(familyId);
    if (!fam || fam.revoked || fam.live.size) return;
    for (const t of fam.spent) this.spent.delete(t);
    this.families.delete(familyId);
  }

  /** @param {RefreshRecord} record — carries the family of the token it replaces. */
  rotateRefresh(_oldToken, record) {
    return this.saveRefresh(record);
  }
}

export const oauthStore = new OAuthStore();

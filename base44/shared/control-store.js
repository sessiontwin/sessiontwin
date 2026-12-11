/**
 * ControlStore — thin abstraction over SessionTwin control-plane persistence.
 *
 * Today every handler talks to Base44 entities (LWW get/update). Soft-CAS
 * settle (re-read + brief delay + confirm) narrows dual-writer races but is
 * NOT serializable isolation. This module documents the get/cas/queue surface
 * so a future Postgres/Redis adapter can swap behind the same contract.
 *
 * concurrencyCeiling: soft-CAS only, not serializable.
 * Do not claim atomic multi-entity transactions or instant ACL revoke until a
 * real CAS/queue backend is wired.
 */

/** Settle window used by claim/close soft-CAS (matches report/entry.js). */
export const SOFT_CAS_SETTLE_MS = 35;

/**
 * Honest ceiling for Base44LwwAdapter and any soft-CAS path.
 * @type {{ model: 'soft-CAS', serializable: false, note: string }}
 */
export const concurrencyCeiling = {
  model: "soft-CAS",
  serializable: false,
  note:
    "Base44 entity updates are last-write-wins. Soft-CAS (preimage match + "
    + "post-write settle re-read) reduces dual-claim / lost-lease windows but "
    + "does not provide serializable transactions, conditional updates, or "
    + "cross-entity atomicity. ACL heal and billing counters remain eventual.",
};

/**
 * Races that soft-CAS CANNOT close on Base44. Each entry names the exact
 * interleaving, the exact missing platform primitive, and the migration step
 * in docs/CONTROL-PLANE-MIGRATION.md that closes it.
 *
 * These ids are asserted by test/control-plane-soft-cas.test.js — an id that
 * disappears from this list without a matching test/doc change fails the suite.
 *
 * @type {ReadonlyArray<{
 *   id: string,
 *   surface: string,
 *   interleaving: string,
 *   missingPrimitive: string,
 *   mitigation: string,
 *   migrationStep: string,
 * }>}
 */
export const OPEN_RACES = Object.freeze([
  Object.freeze({
    id: "dual-claim-late-write",
    surface: "Mission.lease_holder (report claim)",
    interleaving:
      "Claimer B reads the mission while lease_holder is still null, then stalls "
      + `longer than the settle window (${SOFT_CAS_SETTLE_MS}ms) before writing. `
      + "Claimer A writes, settles, sees its own digest and returns a token. "
      + "B's write lands after A's settle, so A never observes the overwrite and "
      + "both processes believe they hold the lease.",
    missingPrimitive:
      "Conditional update — UPDATE mission SET lease_holder=$new WHERE lease_holder IS NULL "
      + "(or Redis SET NX + TTL). No amount of client-side re-reading makes an "
      + "unconditional LWW write conditional.",
    mitigation:
      "Bounded, not closed: the second writer's own pre-write re-read usually sees "
      + "A's fresh leased_at and refuses; and the loser's first step/close is rejected "
      + "by requireClaimTokenForQueue (digest mismatch), so at most one claimant can "
      + "persist evidence. Duplicate local *execution* remains possible.",
    migrationStep: "§6.3 queues first — machine_queue claim/release on the CAS adapter",
  }),
  Object.freeze({
    id: "acl-add-remove-same-member",
    surface: "Workspace.member_emails",
    interleaving:
      "invite(bob) reads members=[owner], remove(bob) reads members=[owner,bob]. "
      + "The remover writes [owner], settles, sees bob absent and returns ok. The "
      + "inviter's write ([owner,bob]) lands after that settle, so bob is resurrected "
      + "and no writer is left to notice.",
    missingPrimitive:
      "Transactional read-modify-write on the member set (or a CRDT/observed-remove "
      + "set with tombstones). Set-union merge fixes concurrent ADDs; it cannot order "
      + "an add against a remove of the same element.",
    mitigation:
      "casSetUnion closes concurrent add/add and add/remove-of-different-members. "
      + "For same-member add/remove both writers retry, so the loser is whichever "
      + "returns first — last-writer-wins semantics, not a lost update.",
    migrationStep: "§6.4 ACL second — transaction: bump acl_epoch + write members",
  }),
  Object.freeze({
    id: "duplicate-enqueue-rows",
    surface: "Mission.create (machine_queue)",
    interleaving:
      "Two webhook redeliveries create() concurrently with the same dedupe_key. "
      + "Base44 has no unique index, so two physical rows exist for a window.",
    missingPrimitive: "UNIQUE (workspace_id, dedupe_key) — or INSERT … ON CONFLICT DO NOTHING.",
    mitigation:
      "Closed for dispatch, not for row count: enqueue() runs a deterministic "
      + "post-create sweep (earliest created_date, then lowest id wins) and refuses "
      + "the losers, so exactly one row stays claimable and every caller is handed "
      + "the same winner id. The refused duplicate row is still durable.",
    migrationStep: "§4 Enqueue — unique constraint on (workspace_id, idempotency_key)",
  }),
  // `stale-acl-denorm-read` was here and is now CLOSED (2026-08-09). Its
  // missingPrimitive asked for exactly one thing — "fail closed when workspace is
  // omitted and mission.workspace_id is set, mirroring canMutateMission" — and
  // `canReadMission` now does that. It is removed from OPEN_RACES rather than left
  // with a "closed" flag, because this list means "races still open under Base44"
  // and a closed entry in it would understate the platform's remaining ceiling.
  // The migration doc keeps its section, marked CLOSED, so the history survives.
  Object.freeze({
    id: "billing-no-atomic-increment",
    surface: "Workspace.runs_this_month",
    interleaving:
      "Lock holder A re-gates on used=N and writes used=N+1. Reserver B took the "
      + "usage_claim lock after A's settle re-read but before A's counter write "
      + "landed, so both believe they hold the counting lock and both derive their "
      + "increment from used=N. The counter is set to an absolute value, not "
      + "incremented, so the second write is not additive and one run goes uncounted.",
    missingPrimitive:
      "Atomic increment with a limit check — UPDATE … SET runs = runs + 1 "
      + "WHERE runs < $limit RETURNING runs.",
    mitigation:
      "reserveMissionRun is a two-phase soft lock (claim usage_claim, settle, "
      + "re-gate, then write the counter behind a cas on that claim). Measured on "
      + "the LWW simulator this holds the free cap at every latency and writer "
      + "count tried, where the previous single read-modify-write granted one run "
      + "per concurrent caller. Undercount by one is still possible per the "
      + "interleaving above, and bumpUsage is not called outside billing.js — "
      + "asserted by the call-site guard test.",
    migrationStep: "§6.5 Billing third — atomic reserve",
  }),
]);

/**
 * Phrases that must never appear in Soft-CAS *marketed* claim strings.
 * Listing them under `does_not_claim` is fine; planting them in `summary` /
 * `proves` / `marketing` fails `softCasClaimsAreHonest`.
 */
export const SOFT_CAS_FORBIDDEN_CLAIM_PHRASES = Object.freeze([
  "atomic transactions",
  "atomic multi-entity",
  "serializable: true",
  "serializable isolation",
  "enterprise cas",
  "fully closed",
]);

/**
 * Product-facing Soft-CAS claims. Soft only — never serializable / atomic fiction.
 * D4.6 (real conditional writes) stays BLOCKED-ON-PLATFORM while Base44 is the store.
 * Machine-checked by `softCasClaimsAreHonest` + `control-plane-soft-cas.test.js`.
 */
export const SOFT_CAS_PRODUCT_CLAIMS = Object.freeze({
  model: "soft-CAS",
  serializable: false,
  atomic_multi_entity: false,
  atomic_transactions: false,
  label: "soft",
  summary:
    "Soft-CAS: preimage match plus settle re-read on Base44 LWW. "
    + "Mitigates ordinary dual-writer races; OPEN_RACES name the residuals that remain.",
  does_not_claim: Object.freeze([
    "serializable isolation",
    "atomic multi-entity transactions",
    "atomic transactions",
    "enterprise CAS on Base44",
  ]),
  open_race_ids: Object.freeze(OPEN_RACES.map((r) => r.id)),
  d4_6: "BLOCKED-ON-PLATFORM",
});

/**
 * Honesty gate for Soft-CAS product claims.
 * Flipping `serializable` / atomic flags to true, or planting a forbidden
 * overclaim phrase in a marketed claims string, returns `{ ok: false }`.
 *
 * @param {object} claims
 * @returns {{ ok: boolean, reasons: string[] }}
 */
export function softCasClaimsAreHonest(claims) {
  if (!claims || typeof claims !== "object") {
    return { ok: false, reasons: ["missing claims"] };
  }
  const reasons = [];
  if (claims.serializable === true) reasons.push("serializable: true");
  if (claims.atomic_multi_entity === true) reasons.push("atomic_multi_entity: true");
  if (claims.atomic_transactions === true) reasons.push("atomic_transactions: true");
  if (claims.model != null && claims.model !== "soft-CAS") {
    reasons.push(`model must be soft-CAS (got ${claims.model})`);
  }
  if (claims.label != null && claims.label !== "soft") {
    reasons.push(`label must be soft (got ${claims.label})`);
  }
  if (claims.d4_6 != null && claims.d4_6 !== "BLOCKED-ON-PLATFORM") {
    reasons.push(`d4_6 must stay BLOCKED-ON-PLATFORM (got ${claims.d4_6})`);
  }

  const marketed = [
    claims.summary,
    ...(Array.isArray(claims.proves) ? claims.proves : []),
    ...(Array.isArray(claims.marketing) ? claims.marketing : []),
  ]
    .filter((s) => typeof s === "string" && s.length)
    .join("\n")
    .toLowerCase();

  for (const phrase of SOFT_CAS_FORBIDDEN_CLAIM_PHRASES) {
    if (marketed.includes(phrase)) {
      reasons.push(`overclaim phrase in claims string: ${phrase}`);
    }
  }

  return reasons.length ? { ok: false, reasons } : { ok: true, reasons: [] };
}

/** Mission statuses that are no longer dispatchable. */
export const TERMINAL_STATUSES = Object.freeze(["completed", "refused", "failed"]);

/**
 * @typedef {object} CasMismatch
 * @property {false} ok
 * @property {'cas_mismatch'|'not_found'|'error'} code
 * @property {string} [error]
 * @property {any} [current]
 */

/**
 * @typedef {object} CasOk
 * @property {true} ok
 * @property {any} value
 */

/**
 * @typedef {CasOk|CasMismatch} CasResult
 */

/**
 * @typedef {object} QueueEnqueueResult
 * @property {boolean} ok
 * @property {string} [id]
 * @property {string} [error]
 * @property {number} [status]
 */

/**
 * @typedef {object} ControlStore
 * @property {(collection: string, id: string) => Promise<any|null>} get
 * @property {(
 *   collection: string,
 *   id: string,
 *   expected: Record<string, any>|null,
 *   patch: Record<string, any>,
 * ) => Promise<CasResult>} cas
 * @property {(
 *   queue: string,
 *   item: Record<string, any>,
 * ) => Promise<QueueEnqueueResult>} enqueue
 * @property {(
 *   queue: string,
 *   opts?: { filter?: Record<string, any>, limit?: number },
 * ) => Promise<any|null>} dequeue
 * @property {typeof concurrencyCeiling} concurrencyCeiling
 */

/**
 * True when `current` still matches every key in `expected` (soft preimage).
 * @param {any} current
 * @param {Record<string, any>|null|undefined} expected
 */
export function preimageMatches(current, expected) {
  if (!expected || typeof expected !== "object") return true;
  if (!current) return false;
  return Object.keys(expected).every((k) => {
    const a = current[k] ?? null;
    const b = expected[k] ?? null;
    return a === b;
  });
}

/**
 * Soft-CAS settle: wait, re-read, confirm patched keys still match.
 * Documented helper — same pattern as Mission claim settle in report/entry.
 *
 * @param {() => Promise<any|null>} reget
 * @param {Record<string, any>} confirmPatch keys that must still equal after settle
 * @param {number} [settleMs]
 * @returns {Promise<{ ok: boolean, value: any|null }>}
 */
export async function softCasSettle(reget, confirmPatch, settleMs = SOFT_CAS_SETTLE_MS) {
  // settleMs 0 means "confirm immediately" — do not even yield to the timer
  // queue, or a racing writer gets a whole turn to count on top of our write.
  if (settleMs > 0) await new Promise((r) => setTimeout(r, settleMs));
  const settled = await reget();
  if (!settled || !preimageMatches(settled, confirmPatch)) {
    return { ok: false, value: settled };
  }
  return { ok: true, value: settled };
}

/** Lowercase / trim / dedupe a string set, preserving first-seen order. */
export function normalizeStringSet(list) {
  return [
    ...new Set(
      (Array.isArray(list) ? list : list == null ? [] : [list])
        .map((v) => String(v ?? "").trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

/**
 * Target set for a merge write: (base ∪ add) \ remove.
 * Grow-only merge is convergent; the removals make it an explicit shrink.
 *
 * @param {string[]} base already-normalized
 * @param {string[]} add already-normalized
 * @param {Iterable<string>} remove already-normalized
 */
export function mergeSetTarget(base, add = [], remove = []) {
  const drop = new Set(remove);
  const out = [];
  for (const v of [...base, ...add]) {
    if (drop.has(v) || out.includes(v)) continue;
    out.push(v);
  }
  return out;
}

/**
 * Post-write acceptance check for a set merge.
 * Accepts a superset (a concurrent writer adding someone else is fine);
 * rejects any dropped element of our desired set or any resurrected removal.
 *
 * @param {string[]} actual normalized set now stored
 * @param {string[]} desired normalized set we wrote
 * @param {Iterable<string>} remove normalized removals we asked for
 */
export function setMergeHolds(actual, desired, remove = []) {
  const have = new Set(actual);
  for (const v of desired) if (!have.has(v)) return false;
  for (const v of remove) if (have.has(v)) return false;
  return true;
}

/**
 * Deterministic duplicate winner: earliest created_date, then lowest id.
 * Both racers must agree without talking to each other.
 * @param {any[]} rows
 */
export function pickDedupeWinner(rows) {
  return [...rows].sort((a, b) => {
    const ta = String(a?.created_date || "");
    const tb = String(b?.created_date || "");
    if (ta !== tb) return ta < tb ? -1 : 1;
    return String(a?.id || "") < String(b?.id || "") ? -1 : 1;
  })[0];
}

/**
 * Base44 last-write-wins adapter.
 *
 * Wraps `sr.entities[Collection].get/update/create/filter` with soft-CAS
 * settle on `cas()`. Queue ops map to Mission rows (`machine_queue` by default).
 *
 * @implements {ControlStore}
 */
export class Base44LwwAdapter {
  /**
   * @param {any} sr service-role client (`sr.entities.*`)
   * @param {{ settleMs?: number, entityMap?: Record<string, string> }} [opts]
   */
  constructor(sr, opts = {}) {
    this.sr = sr;
    this.settleMs = opts.settleMs ?? SOFT_CAS_SETTLE_MS;
    /** Logical collection → Base44 entity name */
    this.entityMap = {
      Mission: "Mission",
      Workspace: "Workspace",
      Agent: "Agent",
      Step: "Step",
      Contract: "Contract",
      ...(opts.entityMap || {}),
    };
    this.concurrencyCeiling = concurrencyCeiling;
  }

  /** @param {string} collection */
  _entity(collection) {
    const name = this.entityMap[collection] || collection;
    const ent = this.sr?.entities?.[name];
    if (!ent) throw new Error(`ControlStore: unknown entity ${collection}`);
    return ent;
  }

  /**
   * @param {string} collection
   * @param {string} id
   */
  async get(collection, id) {
    if (!id) return null;
    return this._entity(collection).get(id).catch(() => null);
  }

  /**
   * Soft compare-and-set:
   * 1. get
   * 2. match expected preimage (null expected = create-or-blind update refuse)
   * 3. update(patch)
   * 4. settle re-read confirming patched fields
   *
   * Still LWW underneath — two concurrent cas() can both pass step 2 before
   * either writes; settle catches some dual-holders, not all lost updates.
   *
   * @param {string} collection
   * @param {string} id
   * @param {Record<string, any>|null} expected
   * @param {Record<string, any>} patch
   * @param {{ guard?: (fresh: any) => boolean, guardError?: string, settleMs?: number }} [opts]
   *   `guard` runs on the fresh pre-write read (e.g. isClaimableByMachine) and
   *   must return true or the write is refused with `cas_guard`.
   *   `settleMs` overrides the adapter default for this call. Use 0 only for a
   *   read-modify-set-absolute counter, where a long settle is actively harmful:
   *   it widens the window in which another writer reads — and counts on top of —
   *   a value we are about to abandon. Detection is still a real re-read.
   * @returns {Promise<CasResult>}
   */
  async cas(collection, id, expected, patch, opts = {}) {
    const ent = this._entity(collection);
    const fresh = await ent.get(id).catch(() => null);
    if (!fresh) {
      return { ok: false, code: "not_found", error: "entity not found" };
    }
    if (!preimageMatches(fresh, expected)) {
      return {
        ok: false,
        code: "cas_mismatch",
        error: "preimage mismatch before write",
        current: fresh,
      };
    }
    if (typeof opts.guard === "function" && !opts.guard(fresh)) {
      return {
        ok: false,
        code: "cas_guard",
        error: opts.guardError || "guard refused the pre-write state",
        current: fresh,
      };
    }
    try {
      await ent.update(id, patch);
    } catch (e) {
      return {
        ok: false,
        code: "error",
        error: e?.message || "update failed",
      };
    }
    const confirm = {};
    for (const k of Object.keys(patch || {})) confirm[k] = patch[k];
    const settled = await softCasSettle(
      () => ent.get(id).catch(() => null),
      confirm,
      opts.settleMs ?? this.settleMs,
    );
    if (!settled.ok) {
      return {
        ok: false,
        code: "cas_mismatch",
        error: "lost soft-CAS settle race",
        current: settled.value,
      };
    }
    return { ok: true, value: settled.value };
  }

  /**
   * Convergent set merge on a list field under LWW.
   *
   * Each attempt re-reads, recomputes `(fresh ∪ add) \ remove`, writes, settles,
   * and re-reads. A concurrent writer that dropped one of our elements is
   * detected by `setMergeHolds` and the whole merge retries from a *fresh* base
   * — which is what makes concurrent adds converge instead of clobbering.
   *
   * Honest limit: an add and a remove of the SAME element are not ordered
   * (see OPEN_RACES `acl-add-remove-same-member`). This is not CAS.
   *
   * @param {string} collection
   * @param {string} id
   * @param {string} field list-valued field to merge
   * @param {{
   *   add?: string[],
   *   remove?: string[],
   *   seed?: (fresh: any) => any[],
   *   extraPatch?: Record<string, any> | ((fresh: any, desired: string[]) => Record<string, any>),
   *   maxAttempts?: number,
   *   normalize?: (list: any) => string[],
   *   versionField?: string,
   * }} [opts]
   *   `versionField` (e.g. `acl_epoch`) is re-read immediately before the write;
   *   if it moved, our base is stale and the merge re-bases instead of writing
   *   a set computed from data we already know is old.
   * @returns {Promise<{ ok: boolean, code?: string, error?: string, value?: any,
   *   members?: string[], attempts: number, current?: any }>}
   */
  async casSetUnion(collection, id, field, opts = {}) {
    const ent = this._entity(collection);
    const normalize = opts.normalize || normalizeStringSet;
    const add = normalize(opts.add || []);
    const remove = normalize(opts.remove || []);
    const maxAttempts = Math.max(1, opts.maxAttempts ?? 5);
    const versionField = opts.versionField || null;
    let current = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const fresh = await ent.get(id).catch(() => null);
      if (!fresh) {
        return { ok: false, code: "not_found", error: "entity not found", attempts: attempt };
      }
      current = fresh;
      const base = normalize(opts.seed ? opts.seed(fresh) : fresh[field]);
      const desired = mergeSetTarget(base, add, remove);
      const extra = typeof opts.extraPatch === "function"
        ? opts.extraPatch(fresh, desired)
        : (opts.extraPatch || {});
      if (versionField) {
        // Last look before the write: if the version moved while we were
        // computing (slow handler, slow read), our base is already stale.
        const preWrite = await ent.get(id).catch(() => null);
        if (!preWrite) {
          return { ok: false, code: "not_found", error: "entity not found", attempts: attempt };
        }
        current = preWrite;
        if ((preWrite[versionField] ?? null) !== (fresh[versionField] ?? null)) continue;
      }
      try {
        await ent.update(id, { [field]: desired, ...extra });
      } catch (e) {
        return {
          ok: false,
          code: "error",
          error: e?.message || "update failed",
          attempts: attempt,
          current: fresh,
        };
      }
      await new Promise((r) => setTimeout(r, this.settleMs));
      const settled = await ent.get(id).catch(() => null);
      current = settled || current;
      if (settled && setMergeHolds(normalize(settled[field]), desired, remove)) {
        return {
          ok: true,
          value: settled,
          members: normalize(settled[field]),
          attempts: attempt,
        };
      }
      // Drift: a concurrent writer based on an older read clobbered us. Retry
      // from a fresh base so both intents survive.
    }
    return {
      ok: false,
      code: "set_merge_conflict",
      error: `set merge lost ${maxAttempts} settles in a row`,
      current,
      attempts: maxAttempts,
    };
  }

  /**
   * Enqueue a control-plane work item. Default queue `machine_queue` creates
   * a Mission row (caller supplies full mission fields).
   *
   * With `dedupeKey`, enqueue becomes idempotent *for dispatch*: a pre-create
   * lookup short-circuits on a live row, and a post-create settle sweep refuses
   * every loser so exactly one row stays claimable. Base44 has no unique index,
   * so a duplicate row can still exist — see OPEN_RACES `duplicate-enqueue-rows`.
   *
   * @param {string} queue
   * @param {Record<string, any>} item
   * @param {{ dedupeKey?: string|null, keyField?: string,
   *   isActive?: (row: any) => boolean }} [opts]
   * @returns {Promise<QueueEnqueueResult & {
   *   created?: boolean, deduped?: boolean, superseded?: number,
   *   duplicate_of?: string|null }>}
   */
  async enqueue(queue, item, opts = {}) {
    if (queue !== "machine_queue" && queue !== "Mission") {
      return { ok: false, error: `unsupported queue: ${queue}`, status: 400 };
    }
    const ent = this._entity("Mission");
    if (typeof ent.create !== "function") {
      return { ok: false, error: "Mission.create unavailable", status: 500 };
    }
    const keyField = opts.keyField || "dedupe_key";
    const dedupeKey = opts.dedupeKey ? String(opts.dedupeKey).slice(0, 200) : null;
    const isActive = opts.isActive
      || ((row) => !TERMINAL_STATUSES.includes(String(row?.status || "")));
    const canFilter = typeof ent.filter === "function";

    if (dedupeKey && canFilter) {
      const live = (await this._byDedupeKey(ent, keyField, dedupeKey)).filter(isActive);
      if (live.length) {
        const winner = pickDedupeWinner(live);
        const superseded = await this._supersedeDuplicates(ent, live, winner, dedupeKey);
        return {
          ok: true,
          id: winner.id,
          value: winner,
          created: false,
          deduped: true,
          superseded,
          duplicate_of: winner.id,
        };
      }
    }

    const row = {
      kind: "machine_queue",
      status: "running",
      lease_holder: null,
      leased_at: null,
      ...item,
    };
    if (dedupeKey) row[keyField] = dedupeKey;
    const created = await ent.create(row);
    if (!created?.id) return { ok: false, error: "create returned no id", status: 500 };
    if (!dedupeKey || !canFilter) {
      return { ok: true, id: created.id, value: created, created: true, deduped: false, superseded: 0 };
    }

    // Settle sweep: another writer may have created its own row for this key
    // while ours was in flight. Both racers compute the same winner.
    await new Promise((r) => setTimeout(r, this.settleMs));
    const rows = (await this._byDedupeKey(ent, keyField, dedupeKey)).filter(isActive);
    if (!rows.some((r) => r.id === created.id)) {
      // A concurrent racer's sweep already refused our row. Its winner is the
      // same winner we would have picked — adopt it rather than re-litigate.
      const winner = rows.length
        ? pickDedupeWinner(rows)
        : (await ent.get(created.id).catch(() => null)) || created;
      return {
        ok: true,
        id: winner.id,
        value: winner,
        created: false,
        deduped: true,
        superseded: 0,
        duplicate_of: winner.id,
      };
    }
    if (rows.length <= 1) {
      return { ok: true, id: created.id, value: created, created: true, deduped: false, superseded: 0 };
    }
    const winner = pickDedupeWinner(rows);
    const superseded = await this._supersedeDuplicates(ent, rows, winner, dedupeKey);
    return {
      ok: true,
      id: winner.id,
      value: winner,
      created: winner.id === created.id,
      deduped: true,
      superseded,
      duplicate_of: winner.id === created.id ? null : winner.id,
    };
  }

  /** @param {any} ent @param {string} keyField @param {string} key */
  async _byDedupeKey(ent, keyField, key) {
    const rows = await ent.filter({ [keyField]: key }, "-created_date", 50).catch(() => []);
    return Array.isArray(rows) ? rows.filter((r) => r && r[keyField] === key) : [];
  }

  /**
   * Refuse every row but the winner. Deterministic on both racers, so running
   * the sweep twice is a no-op rather than a flap.
   */
  async _supersedeDuplicates(ent, rows, winner, dedupeKey) {
    let n = 0;
    for (const row of rows) {
      if (!row?.id || row.id === winner.id) continue;
      const done = await ent.update(row.id, {
        status: "refused",
        lease_holder: null,
        leased_at: null,
        summary:
          `Superseded duplicate enqueue (dedupe_key=${dedupeKey}) — `
          + `mission ${winner.id} owns this work item.`,
      }).catch(() => null);
      if (done !== null) n++;
    }
    return n;
  }

  /**
   * Peek / claim-next style dequeue — returns first matching row without
   * mutating (claim remains a separate cas on lease_holder).
   *
   * @param {string} queue
   * @param {{ filter?: Record<string, any>, limit?: number }} [opts]
   */
  async dequeue(queue, opts = {}) {
    if (queue !== "machine_queue" && queue !== "Mission") return null;
    const ent = this._entity("Mission");
    if (typeof ent.filter !== "function") return null;
    const filter = {
      kind: "machine_queue",
      status: "running",
      ...(opts.filter || {}),
    };
    const rows = await ent.filter(filter, "-created_date", opts.limit ?? 1);
    return Array.isArray(rows) && rows.length ? rows[0] : null;
  }
}

/**
 * @param {any} sr
 * @param {{ settleMs?: number }} [opts]
 * @returns {Base44LwwAdapter}
 */
export function createControlStore(sr, opts) {
  return new Base44LwwAdapter(sr, opts);
}

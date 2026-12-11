/**
 * WHAT A MISSION STEP MAY CARRY OFF THE MAC — the schema and the size cap
 * (PLAN-TO-100-2026-09-24 B7).
 *
 * `report`'s `step` / `steps` action is the one door through which the local
 * worker (`morning`) writes into `mission_steps`. Until 2026-09-27 `detail`
 * was cut silently at 20,000 characters and `payload` had no bound at all:
 * whatever JSON object the worker sent was stored, whole. This module is the
 * cloud half of the bound; `morning/lib/step-bounds.js` is the client half,
 * with the SAME numbers and the SAME marker shapes, so a compliant client's
 * step arrives already inside the cap and passes through here unchanged.
 *
 * ── THE CAPS, AND HOW THEY WERE CHOSEN ──────────────────────────────────────
 *
 *   STEP_DETAIL_MAX_BYTES  = 20,000 UTF-8 bytes
 *   STEP_PAYLOAD_MAX_BYTES = 32,768 UTF-8 bytes of JSON.stringify(payload)
 *
 * Measured 2026-09-27 by running `morning/lib/ledger.js` `eventsToSteps` over
 * every real ledger on this machine (the three proof-run ledgers of
 * 2026-09-04, the morning fixture copy, the two live evidence runs of
 * 2026-08-21/22, the repair-deadlock probes, stwin's observed ledgers and its
 * demo fixture): 487 steps. Largest `payload` 2,542 bytes (a `GraphIndexed`
 * step), p99 2,521; largest `detail` 2,981 bytes (`MissionCreated`), p99
 * 2,877. So:
 *
 *   · detail keeps the 20,000 the cloud already enforced (in characters; now in
 *     bytes, identical for ASCII) — 6.7× the largest real detail. Nothing a
 *     real run produced is cut; what changes is that a cut now SAYS so.
 *   · payload gets 32 KiB — 12.9× the largest real payload. The headroom is
 *     for the one payload whose design maximum is far above anything measured:
 *     a VerificationVerdict's `results` (morning caps it at 500 entries of
 *     ≤ ~1 KB each). A verdict too large for the cap loses `results` (see
 *     below), and `verdict-write.ts` then records it INCONCLUSIVE, never PASS —
 *     the cap can make a verdict under-claim, never over-claim.
 *
 * These numbers come from n = 487 steps across 11 ledgers, all from the
 * founder's own runs. Whether a customer repository produces larger steps is
 * NOT_MEASURED.
 *
 * ── OVER THE CAP: TRUNCATED, WITH A MARKER, NEVER SILENTLY ──────────────────
 *
 * `detail`: cut on a UTF-8 character boundary and ended with
 *     `…[truncated by <side>: <original> bytes, cap <cap>]`
 * so the whole string, marker included, is at most the cap.
 *
 * `payload`: JSON cannot be cut mid-object, so the payload is REDUCED: every
 * top-level scalar (null, boolean, finite number, or a string whose JSON is
 * ≤ 300 bytes; at most 64 keys) is kept, every other key is dropped, and
 *     payload_truncated: { by, original_bytes, cap_bytes, dropped_keys, dropped_count }
 * is added. The scalars are what the cloud routes on (`stwin_type`,
 * `local_seq`, `local_hash`, `passed`, `verdict`, `verifier`, `effect_id`,
 * `needs_founder` …), so a reduced step still threads into the timeline; the
 * dropped keys are named so nobody mistakes a reduced step for a whole one.
 *
 * Truncating rather than refusing is deliberate and matches this handler's
 * existing convention (it already cut `title` and `detail`): a refusal would
 * fail the whole `steps` batch, and a worker that cannot write its steps
 * cannot close its mission — one oversized note would stall the work. The
 * marker is what keeps it honest.
 *
 * ── THE SCHEMA: WHAT A STEP MAY CARRY ───────────────────────────────────────
 *
 * Written by the worker, bounded here (cloud-stamped fields are listed last):
 *
 *   kind         closed vocabulary (`_shared/step-kind.ts`), never stored raw
 *   title        ≤ 300 characters
 *   detail       ≤ STEP_DETAIL_MAX_BYTES, text
 *   payload      ≤ STEP_PAYLOAD_MAX_BYTES of JSON, an object (anything else → {})
 *   local_event  the ledger event type name, ≤ 120 characters
 *
 * The payload keys the real client sends today (`morning/lib/ledger.js`
 * `mapEventToStep`, `lib/fleet.js`, `lib/scan-claim.js`,
 * `lib/session-learnings.js`), by category:
 *
 *   A · chain coordinates   stwin_type, raw_type, local_seq, local_hash
 *   B · effect metadata     effect_id, effect_kind, reversibility,
 *                           effect_outcome, resolved_via
 *   C · verdict evidence    passed, verdict, verifier, results[{id, status,
 *                           judged, detail}] — predicate ids and the
 *                           verifier's own ≤ 500-character details
 *   D · decisions           decision_id, needs_founder, risk, choice, author,
 *                           confidence, stream_key, stream_status,
 *                           decisions_pending, fleet
 *   E · run cost / timing   participant, launch, exit_code, model, tokens,
 *                           duration_ms, usd
 *   F · repository shape    areas, files, graph_digest (a scan: counts and a
 *                           digest, never file contents)
 *   G · assistant prose     source:"transcript", index, slug, scope — the text
 *                           itself rides in `detail` (≤ 2,000 bytes, only when
 *                           the operator opted in to learnings)
 *
 * Stamped by the cloud AFTER the worker's payload is spread, so the wire
 * cannot set them: source, principal, local_event.
 *
 * WHAT MAY LEAVE THE MAC IS THE FOUNDER'S DECISION, NOT THIS FILE'S.
 * Categories A–G are a PROPOSAL describing what the client sends today; the
 * legal draft (the 2026-09-24 privacy-policy draft, "[CONFIRM:
 * Q5, what the local worker reports back]") is waiting on their answer. This
 * module enforces SIZE only. It does not enforce the key list above: an
 * allow-list would be the policy decision itself, taken by a sweep. Until the user
 * decides, a key outside A–G is stored if it fits — which is exactly today's
 * behaviour, now bounded.
 */

export const STEP_DETAIL_MAX_BYTES = 20_000;
export const STEP_PAYLOAD_MAX_BYTES = 32_768;
/** A kept scalar's JSON may be at most this many bytes; longer strings are dropped, named. */
export const STEP_PAYLOAD_SCALAR_MAX_BYTES = 300;
export const STEP_PAYLOAD_MAX_KEPT_KEYS = 64;

const enc = new TextEncoder();
const dec = new TextDecoder();

export function utf8Bytes(s: string): number {
  return enc.encode(s).length;
}

/** The longest prefix of `s` that is at most `maxBytes` UTF-8 bytes, never splitting a character. */
function cutUtf8(s: string, maxBytes: number): string {
  const bytes = enc.encode(s);
  if (bytes.length <= maxBytes) return s;
  let end = Math.max(0, maxBytes);
  // Back off continuation bytes (10xxxxxx) so the cut lands on a character start.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return dec.decode(bytes.subarray(0, end));
}

export type BoundSide = "cloud" | "morning";

/**
 * `detail` at most `cap` bytes. Over the cap it is cut and ENDS WITH A MARKER
 * naming the side that cut it and the original size — never a silent slice.
 */
export function boundStepDetail(
  detail: unknown,
  { cap = STEP_DETAIL_MAX_BYTES, by = "cloud" as BoundSide } = {},
): { detail: string; truncated: boolean; original_bytes: number } {
  const s = detail == null ? "" : String(detail);
  const n = utf8Bytes(s);
  if (n <= cap) return { detail: s, truncated: false, original_bytes: n };
  const marker = `…[truncated by ${by}: ${n} bytes, cap ${cap}]`;
  const room = cap - utf8Bytes(marker);
  return { detail: cutUtf8(s, Math.max(0, room)) + marker, truncated: true, original_bytes: n };
}

function smallScalar(v: unknown): boolean {
  if (v === null || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (typeof v === "string") return utf8Bytes(JSON.stringify(v)) <= STEP_PAYLOAD_SCALAR_MAX_BYTES;
  return false;
}

/**
 * `payload` whose JSON is at most `cap` bytes. Over the cap it is REDUCED to
 * its small top-level scalars plus a `payload_truncated` marker that names
 * what was dropped. A non-object payload is `{}`, as the handler always did.
 */
export function boundStepPayload(
  payload: unknown,
  { cap = STEP_PAYLOAD_MAX_BYTES, by = "cloud" as BoundSide } = {},
): { payload: Record<string, unknown>; truncated: boolean; original_bytes: number } {
  const obj: Record<string, unknown> =
    payload && typeof payload === "object" && !Array.isArray(payload)
      ? { ...(payload as Record<string, unknown>) }
      : {};
  let json: string;
  try {
    json = JSON.stringify(obj);
  } catch {
    // A payload that cannot be serialised (a cycle, a BigInt) cannot be stored
    // either; reduce it like an oversized one rather than throw mid-batch.
    json = "";
  }
  const n = json ? utf8Bytes(json) : Number.POSITIVE_INFINITY;
  if (n <= cap) return { payload: obj, truncated: false, original_bytes: n };

  const kept: Record<string, unknown> = {};
  const dropped: string[] = [];
  let keptCount = 0;
  for (const [k, v] of Object.entries(obj)) {
    if (k === "payload_truncated") continue; // ours to write, never carried over
    if (keptCount < STEP_PAYLOAD_MAX_KEPT_KEYS && utf8Bytes(JSON.stringify(k)) <= 66 && smallScalar(v)) {
      kept[k] = v;
      keptCount += 1;
    } else {
      dropped.push(k);
    }
  }
  const named = dropped.filter((k) => utf8Bytes(JSON.stringify(k)) <= 66).slice(0, STEP_PAYLOAD_MAX_KEPT_KEYS);
  const marker = {
    by,
    original_bytes: Number.isFinite(n) ? n : null,
    cap_bytes: cap,
    dropped_keys: named,
    dropped_count: dropped.length,
  };
  let out: Record<string, unknown> = { ...kept, payload_truncated: marker };
  // Arithmetic says this cannot exceed the cap (64 × ~370 B + the marker is
  // under 29 KB); the check is here so a future change to the constants
  // cannot make the bound a claim instead of a fact.
  if (utf8Bytes(JSON.stringify(out)) > cap) {
    out = { payload_truncated: { ...marker, dropped_keys: [], dropped_count: Object.keys(obj).length } };
  }
  return { payload: out, truncated: true, original_bytes: Number.isFinite(n) ? n : -1 };
}

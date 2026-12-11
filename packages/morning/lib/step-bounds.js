/**
 * THE CLIENT HALF OF THE STEP SIZE CAP (sessiontwin PLAN-TO-100 B7).
 *
 * Every step this machine writes to the cloud goes through `cloudSteps`
 * (`lib/cloud.js`), and `cloudSteps` passes every step through `boundStep`
 * below before it leaves. Until 2026-09-27 nothing bounded a step's `payload`
 * on either side, and the cloud cut `detail` silently.
 *
 * THE NUMBERS AND THE SCHEMA LIVE WITH THE CLOUD HALF:
 * `sessiontwin/supabase/functions/_shared/step-bounds.ts` — the caps, how they
 * were measured (487 real steps from 11 ledgers: largest payload 2,542 bytes,
 * largest detail 2,981 bytes), the categories of payload key this client sends
 * today, and the statement that WHAT may leave the Mac is the founder's open
 * decision (legal Q5), not this file's. The constants and marker shapes here
 * are a copy of that module's, and
 * `sessiontwin/supabase/test/a-step-cannot-carry-an-unbounded-payload.test.mjs`
 * runs both halves on the same inputs and fails if they disagree.
 *
 *   STEP_DETAIL_MAX_BYTES  = 20,000 UTF-8 bytes
 *   STEP_PAYLOAD_MAX_BYTES = 32,768 UTF-8 bytes of JSON.stringify(payload)
 *
 * Over the cap nothing is dropped silently: `detail` ends with
 * `…[truncated by morning: <n> bytes, cap <cap>]`, and `payload` is reduced to
 * its small top-level scalars plus `payload_truncated: {by, original_bytes,
 * cap_bytes, dropped_keys, dropped_count}`. A reduced VerificationVerdict
 * loses `results`, which the cloud then records INCONCLUSIVE — under-claiming,
 * never over-claiming.
 *
 * Why here and not only in the cloud: the cap is also about what LEAVES the
 * machine. A bound applied only on arrival still ships the oversized bytes
 * across the network first.
 */

export const STEP_DETAIL_MAX_BYTES = 20_000;
export const STEP_PAYLOAD_MAX_BYTES = 32_768;
export const STEP_PAYLOAD_SCALAR_MAX_BYTES = 300;
export const STEP_PAYLOAD_MAX_KEPT_KEYS = 64;

const enc = new TextEncoder();
const dec = new TextDecoder();

export function utf8Bytes(s) {
  return enc.encode(s).length;
}

function cutUtf8(s, maxBytes) {
  const bytes = enc.encode(s);
  if (bytes.length <= maxBytes) return s;
  let end = Math.max(0, maxBytes);
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return dec.decode(bytes.subarray(0, end));
}

/**
 * @param {unknown} detail
 * @param {{cap?: number, by?: string}} [opts]
 * @returns {{detail: string, truncated: boolean, original_bytes: number}}
 */
export function boundStepDetail(detail, { cap = STEP_DETAIL_MAX_BYTES, by = "morning" } = {}) {
  const s = detail == null ? "" : String(detail);
  const n = utf8Bytes(s);
  if (n <= cap) return { detail: s, truncated: false, original_bytes: n };
  const marker = `…[truncated by ${by}: ${n} bytes, cap ${cap}]`;
  const room = cap - utf8Bytes(marker);
  return { detail: cutUtf8(s, Math.max(0, room)) + marker, truncated: true, original_bytes: n };
}

function smallScalar(v) {
  if (v === null || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (typeof v === "string") return utf8Bytes(JSON.stringify(v)) <= STEP_PAYLOAD_SCALAR_MAX_BYTES;
  return false;
}

/**
 * @param {unknown} payload
 * @param {{cap?: number, by?: string}} [opts]
 * @returns {{payload: object, truncated: boolean, original_bytes: number}}
 */
export function boundStepPayload(payload, { cap = STEP_PAYLOAD_MAX_BYTES, by = "morning" } = {}) {
  const obj = payload && typeof payload === "object" && !Array.isArray(payload) ? { ...payload } : {};
  let json;
  try {
    json = JSON.stringify(obj);
  } catch {
    json = "";
  }
  const n = json ? utf8Bytes(json) : Number.POSITIVE_INFINITY;
  if (n <= cap) return { payload: obj, truncated: false, original_bytes: n };

  const kept = {};
  const dropped = [];
  let keptCount = 0;
  for (const [k, v] of Object.entries(obj)) {
    if (k === "payload_truncated") continue;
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
  let out = { ...kept, payload_truncated: marker };
  if (utf8Bytes(JSON.stringify(out)) > cap) {
    out = { payload_truncated: { ...marker, dropped_keys: [], dropped_count: Object.keys(obj).length } };
  }
  return { payload: out, truncated: true, original_bytes: Number.isFinite(n) ? n : -1 };
}

/**
 * One step, bounded for the wire. Only `detail` and `payload` are touched, and
 * only when over their cap — a step inside both caps is returned as the same
 * object, so nothing about today's traffic changes. `payload` is left absent
 * when the step had none (the cloud treats absent as `{}`).
 *
 * @param {object} step
 * @returns {object}
 */
export function boundStep(step) {
  if (!step || typeof step !== "object") return step;
  let out = step;
  if (step.detail != null) {
    const d = boundStepDetail(step.detail);
    if (d.truncated) out = { ...out, detail: d.detail };
  }
  if (step.payload != null) {
    const p = boundStepPayload(step.payload);
    if (p.truncated) out = { ...out, payload: p.payload };
  }
  return out;
}

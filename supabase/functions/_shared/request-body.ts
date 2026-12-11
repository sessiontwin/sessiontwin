/**
 * A REQUEST BODY, READ THE ONE WAY EVERY FUNCTION READS IT.
 *
 * ── D2 (COS-SECURITY-2026-10-29): A BODY OF THE WRONG SHAPE ────────────────
 * Every handler read its body as
 *
 *     const body = await req.json().catch(() => ({})) as Record<string, unknown>;
 *
 * The `.catch` fires only when the text is not JSON. `null`, `[]`, `"x"` and
 * `1` ARE JSON, so they came through as the body, and `body.action` on `null`
 * threw — in `billing`, `notify`, `report` and `workspace`, before any
 * credential was read. The runtime then answered its own 500, with no CORS
 * header, to a stranger who chose the body. The cast promised an object and
 * nothing checked it.
 *
 * DECISION: a body that is not a JSON object is read as `{}` — exactly what a
 * body that is not JSON at all was already read as. So the stranger meets the
 * same door as every other credential-less caller (401, with CORS), and a
 * signed-in caller meets each action's own "missing field" refusal. Nothing is
 * coerced into a shape: an array is not spread into keys, a string is not
 * parsed again.
 */
import { CORS_HEADERS } from "./cors.ts";

/** A plain JSON object, or `{}` for anything else (null, array, scalar, not JSON). */
export function jsonObjectOf(text: string): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return {};
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return {};
  return v as Record<string, unknown>;
}

/**
 * ── D3 (COS-SECURITY-2026-10-29): NO BODY IS READ PAST THE CAP ─────────────
 * Every function parsed the whole body before it asked who was calling, and
 * `logged()` cloned it and parsed it again for the log line. A stranger with
 * no credential chose how much each request cost.
 *
 * THE CAP: 2 MiB. The largest body this plane is built to take is a `report`
 * `steps` push: morning sends at most 20 steps per call (`lib/run.js`), each
 * bounded to 20,000 bytes of detail and 32,768 of payload
 * (`_shared/step-bounds.ts`) — about 1 MiB before JSON escaping. The next
 * largest is a company map, 256 KiB (`_shared/repo-scan.ts`). Media never
 * crosses a function: uploads go to signed Storage URLs
 * (`_shared/social-media-edge.ts`). 2 MiB is twice the largest legitimate
 * body and bounded. The hosting platform's own limit is NOT_MEASURED here.
 *
 * WHERE: `logged()` (`_shared/log.ts`), the wrapper every `Deno.serve` on this
 * plane passes through, reads the body ONCE, bounded, before the handler or
 * any credential, and refuses 413 with the CORS headers — so a browser reads a
 * refusal, not a CORS error. Each JSON handler ALSO reads through
 * `readJsonBody`, so one ever served without the wrapper is still capped.
 * `stripe-webhook` keeps `await req.text()` (its signature is over the raw
 * bytes, and `stripe-webhook.test.mjs` pins that read); the wrapper caps it.
 *
 * HOW: a declared `Content-Length` past the cap is refused without reading a
 * byte; otherwise the stream is counted and cancelled the moment it passes the
 * cap, so at most one chunk past it is ever pulled. A `Content-Length` that is
 * not a number is not trusted either way — the count is the check.
 */
export const MAX_REQUEST_BODY_BYTES = 2 * 1024 * 1024;

/** The 413 every door answers past the cap, with the CORS headers `json()` uses. */
export function bodyTooLarge(cap: number = MAX_REQUEST_BODY_BYTES): Response {
  return Response.json({
    error: `This request's body is larger than ${cap} bytes, so nothing in it was read.`,
    reason: "body_too_large",
    max_bytes: cap,
  }, { status: 413, headers: CORS_HEADERS });
}

/**
 * The body's bytes, or `null` when it is past `cap`. Never reads more than the
 * cap plus one chunk. A stream that fails mid-read is an empty body — the same
 * `{}` the handlers' old `.catch(() => ({}))` made of it.
 */
export async function readBodyBytes(req: Request, cap: number = MAX_REQUEST_BODY_BYTES): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > cap) {
    stopReading(req.body?.cancel());
    return null;
  }
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        stopReading(reader.cancel());
        return null;
      }
      parts.push(value);
    }
  } catch {
    return new Uint8Array(0);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out;
}

/* NOT awaited: cancelling one branch of a cloned (tee'd) body resolves only
 * once the other branch is cancelled too, so awaiting it would hang the request
 * on a clone. The stream is told to stop; nothing waits on it. */
function stopReading(p: Promise<void> | undefined): void {
  p?.catch(() => { /* already gone */ });
}

export type BodyRead<T> = { ok: true; body: T } | { ok: false; response: Response };

/** The body as a JSON object (see `jsonObjectOf`), or the 413 to return. */
export async function readJsonBody(req: Request): Promise<BodyRead<Record<string, unknown>>> {
  const bytes = await readBodyBytes(req);
  if (bytes === null) return { ok: false, response: bodyTooLarge() };
  return { ok: true, body: jsonObjectOf(new TextDecoder().decode(bytes)) };
}

/**
 * One JSON line per request, for every Edge function on this plane.
 *
 * ── WHY ──────────────────────────────────────────────────────────────────
 * Until 2026-09-17 the control plane was blind: eight `Deno.serve` handlers,
 * no request log, so "how long does `advance` take", "which action returned
 * 500 last night" and "who is calling `billing`" were all NOT_MEASURED.
 * Supabase keeps a function's stdout as its logs, so one `console.log` of
 * one JSON object at the tail of every request is a request log with no
 * new infrastructure.
 *
 * ── WHAT A LINE CARRIES, AND WHAT IT NEVER MAY ────────────────────────────
 *   fn              which function ("workspace", "billing", …)
 *   action          `body.action` for a JSON POST, else null
 *   workspace_id    `body.workspace_id` for a JSON POST, else null — the id
 *                   the CALLER named, not the one auth resolved; the handler
 *                   owns that and this wrapper does not reach into it
 *   principal_mode  the SHAPE of the credential presented: cli_token,
 *                   service_token, user_jwt, stripe_signature, none, or
 *                   bearer_unrecognized. A claim about the header, not a
 *                   verified identity — `status` says whether it held
 *   ms              wall time of the handler
 *   status          the response status, or null when the handler threw
 *   reason          the response body's `reason` word, when it carried one
 *
 * NEVER: a secret, a token value, a body, an `error` message (PostgREST
 * text can name relations and columns), an email. The wrapper reads two
 * named keys off the request's bytes (read once, bounded — D3) and one off a
 * clone of the response, and logs nothing else.
 *
 * ── HOW IT IS WIRED ──────────────────────────────────────────────────────
 *   Deno.serve(logged("workspace", async (req) => { … }));
 *
 * The head and the tail of each handler, and nothing in between — so the
 * lanes editing the handlers' bodies are untouched. The line is written in a
 * `finally`, so a handler that throws is logged with `status: null` and
 * `reason: "handler_threw"` before the throw propagates.
 */
import { sliceChars } from "./char-length.ts";
import { bodyTooLarge, readBodyBytes } from "./request-body.ts";

export type RequestLine = {
  fn: string;
  action: string | null;
  workspace_id: string | null;
  principal_mode: PrincipalMode;
  ms: number;
  status: number | null;
  reason?: string;
};

export type PrincipalMode =
  | "cli_token"
  | "service_token"
  | "user_jwt"
  | "stripe_signature"
  | "bearer_unrecognized"
  | "none";

/**
 * The credential's SHAPE. `stwin_` is a CLI token, `stsa_` a service token
 * (see `_shared/cli-token.ts`, `_shared/service-token.ts`), three
 * dot-separated base64url segments a JWT. The value itself is never kept.
 */
export function principalModeFromHeaders(headers: Headers): PrincipalMode {
  if (String(headers.get("stripe-signature") ?? "").trim()) return "stripe_signature";
  const auth = String(headers.get("authorization") ?? "").trim();
  if (!auth) return "none";
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  if (!m) return "bearer_unrecognized";
  const token = m[1].trim();
  if (token.startsWith("stwin_")) return "cli_token";
  if (token.startsWith("stsa_")) return "service_token";
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return "user_jwt";
  return "bearer_unrecognized";
}

function shortString(v: unknown, max = 80): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  return s.length > max ? sliceChars(s, max) : s;
}

const NO_FACTS = { action: null, workspace_id: null };

/** `action` and `workspace_id` off the bytes of a JSON body. Anything else is discarded unread. */
export function factsFromBytes(req: Request, bytes: Uint8Array): { action: string | null; workspace_id: string | null } {
  try {
    if (req.method !== "POST") return NO_FACTS;
    const ct = String(req.headers.get("content-type") ?? "").toLowerCase();
    if (!ct.includes("application/json")) return NO_FACTS;
    const body = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return NO_FACTS;
    return { action: shortString(body.action), workspace_id: shortString(body.workspace_id) };
  } catch {
    return NO_FACTS;
  }
}

/**
 * `action` and `workspace_id` off a CLONE of a JSON body, read no further than
 * `MAX_REQUEST_BODY_BYTES` (D3). `logged()` no longer calls this — it reads the
 * body once and uses `factsFromBytes` — but it stays bounded for any caller.
 */
export async function requestFacts(req: Request): Promise<{ action: string | null; workspace_id: string | null }> {
  try {
    if (req.method !== "POST") return NO_FACTS;
    const bytes = await readBodyBytes(req.clone());
    return bytes === null ? NO_FACTS : factsFromBytes(req, bytes);
  } catch {
    return NO_FACTS;
  }
}

/** The `reason` word off a clone of a JSON response, or undefined. Never `error`. */
export async function reasonFromResponse(res: Response): Promise<string | undefined> {
  try {
    const ct = String(res.headers.get("content-type") ?? "").toLowerCase();
    if (!ct.includes("application/json")) return undefined;
    const body = await res.clone().json() as Record<string, unknown> | null;
    const reason = shortString(body?.reason);
    return reason ?? undefined;
  } catch {
    return undefined;
  }
}

export type LineWriter = (line: string) => void;

const defaultWriter: LineWriter = (line) => console.log(line);

/**
 * Wrap a `Deno.serve` handler. The handler is unchanged; the wrapper reads the
 * body ONCE, bounded by `MAX_REQUEST_BODY_BYTES` (D3, `_shared/request-body.ts`),
 * before the handler or any credential — a body past the cap is answered 413
 * with the CORS headers and the handler never runs. Inside the cap, the log's
 * two facts are read off those bytes and the handler gets a request carrying
 * the same bytes. It times the call and writes exactly one line in `finally`.
 */
export function logged(
  fn: string,
  handler: (req: Request) => Promise<Response> | Response,
  write: LineWriter = defaultWriter,
): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    const t0 = performance.now();
    const principal_mode = principalModeFromHeaders(req.headers);
    let facts: { action: string | null; workspace_id: string | null } = NO_FACTS;
    let status: number | null = null;
    let reason: string | undefined;
    try {
      let inner = req;
      if (req.body !== null && req.method !== "GET" && req.method !== "HEAD") {
        const bytes = await readBodyBytes(req);
        if (bytes === null) {
          status = 413;
          reason = "body_too_large";
          return bodyTooLarge();
        }
        facts = factsFromBytes(req, bytes);
        inner = new Request(req.url, { method: req.method, headers: req.headers, body: bytes });
      }
      const res = await handler(inner);
      status = res.status;
      reason = await reasonFromResponse(res);
      return res;
    } catch (e) {
      reason = "handler_threw";
      throw e;
    } finally {
      const { action, workspace_id } = facts;
      const line: RequestLine = {
        fn,
        action,
        workspace_id,
        principal_mode,
        ms: Math.round(performance.now() - t0),
        status,
      };
      if (reason) line.reason = reason;
      try {
        write(JSON.stringify(line));
      } catch {
        // A log line that cannot be written must not turn a served response
        // into a failed one.
      }
    }
  };
}

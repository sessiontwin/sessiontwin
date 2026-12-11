/**
 * IS THIS CALLER THE PLANE'S OPERATOR? (D5, COS-SECURITY-2026-10-29)
 *
 * `health` is public, and its four operability signals are plane-wide: summed
 * across EVERY company. So the one caller allowed the counts is the plane's own
 * credential — a bearer equal to this deployment's `SUPABASE_SERVICE_ROLE_KEY`,
 * which only whoever runs the plane holds. A company's `stsa_` service token is
 * NOT the operator: it is scoped to one company, and these numbers are all of
 * them. A `stwin_` token or a browser session is not either.
 *
 * What makes this stop being a check (CLAUDE.md rule 11): an unset or empty key
 * would make "" equal "" — so an unset key admits NOBODY, and an empty bearer
 * is never compared. The comparison runs over the whole length regardless of
 * where the first difference is, so its time does not say how much of a guess
 * was right.
 */
export function isPlaneOperator(req: Request): boolean {
  const key = String(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
  if (!key) return false;
  const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.headers.get("authorization") ?? "").trim())?.[1] ?? "";
  if (!bearer) return false;
  return sameBytes(bearer, key);
}

function sameBytes(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

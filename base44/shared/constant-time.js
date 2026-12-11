/**
 * Constant-time comparison for secrets.
 *
 * `a === b` on a secret leaks two things through timing: the length, and the
 * length of the longest common prefix. An endpoint that accepts a candidate
 * secret from an untrusted caller (see internal.js — the internal secret is
 * accepted in the request body, so any signed-out caller can post a guess) is
 * an online oracle for exactly those two facts.
 *
 * shared/ must run in Deno, Node and the browser, so `node:crypto`'s
 * timingSafeEqual is not available here (bin/verify.js enforces "shared/
 * imports no node builtins"). This is the portable equivalent: no early exit,
 * one XOR per code unit, a single comparison at the end.
 *
 * Length is deliberately not hidden — an unequal length short-circuits. That is
 * the same contract node:crypto.timingSafeEqual has (it throws on mismatched
 * lengths). What matters is that two *same-length* candidates take the same
 * time no matter how many leading characters they got right.
 *
 * The empty string never authorizes: a comparison of "" with "" returns false
 * so a blank/unset secret can never be satisfied by a blank/unset candidate.
 */
export function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length === 0 || b.length === 0) return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

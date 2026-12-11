/**
 * Deterministic JSON: keys sorted, recursively, `undefined` dropped.
 *
 * Ported from stwin's `src/log.js`, unchanged in behaviour. It is the one
 * function the whole ledger rests on: two structurally equal values must always
 * serialise identically, or every hash below it means nothing.
 *
 * It must also agree with what comes back off the wire. The hash is computed
 * over the in-memory payload and re-checked over the *parsed* one, so any value
 * whose JSON round trip is not the identity makes the ledger accuse itself: one
 * `new Date()` in a payload — `{}` on the way out, a string on the way back —
 * and verification reports "tampered" forever on a log nobody touched. An
 * integrity signal that cries wolf is worse than none, because the operator
 * learns to ignore the one line that matters.
 *
 * So this mirrors `JSON.stringify` exactly where they used to differ: `toJSON`
 * is honoured, and a hole in an array is `null` rather than nothing at all.
 *
 * @param {unknown} v
 * @returns {string}
 */
export function canonical(v) {
  if (v !== null && typeof v === "object" && typeof v.toJSON === "function") v = v.toJSON();
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) {
    // `[1, , 2]` serialises as `[1,null,2]`, so it must hash that way too —
    // and `[undefined]` must not collide with `[]`.
    return "[" + Array.from(v, (x) => (x === undefined ? "null" : canonical(x))).join(",") + "]";
  }
  const keys = Object.keys(v).filter((k) => v[k] !== undefined && typeof v[k] !== "function").sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}";
}

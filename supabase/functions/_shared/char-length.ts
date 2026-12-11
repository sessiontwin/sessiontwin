/**
 * ONE UNIT, FOR EVERY BOUND THIS PLANE CALLS A NUMBER OF CHARACTERS.
 *
 * `String.prototype.length` counts UTF-16 code units. Postgres `char_length`
 * counts characters. They differ for exactly one class of input — characters
 * outside the Basic Multilingual Plane, where JavaScript spends two code units
 * on one character: every emoji, every musical symbol, most of CJK Extension B.
 * `"😀".length` is 2 and `char_length('😀')` is 1.
 *
 * `session-learnings.ts:107-116` already stated the rule and obeyed it:
 *
 *     measure in the unit the thing you are agreeing with measures in
 *
 * It is the same rule `repo-scan.ts:29-61` obeys in the opposite direction —
 * that bound says BYTES, so it counts bytes with a `TextEncoder` — and the same
 * one `20260901150000_a_map_is_a_summary_and_the_table_says_so_too.sql` obeys
 * from the SQL side. This module is that rule made reusable, so the fourth
 * caller does not have to rediscover it.
 *
 * WHAT WAS WRONG, AND IN WHICH DIRECTION. Measured 2026-09-01 across the
 * handler bounds that pair with a `char_length` CHECK:
 *
 *   · AN UPPER BOUND FAILS SAFE, AND STILL LIES. `.length` over-counts, so an
 *     8000-character CHECK was enforced at as few as 4000 characters for astral
 *     input. Nothing invalid was ever stored. But the customer was refused at
 *     half the limit AND TOLD THE LIMIT WAS 8000 — `skills-edge.ts` even
 *     printed `body.length` back at them as a count of characters, which for
 *     4001 emoji is the number 8002. A false statement to a customer is a §38
 *     problem however safe the storage is.
 *
 *   · A LOWER BOUND FAILS OPEN, AND THAT IS THE ONE THAT BITES. It runs the
 *     other way and nothing about it is safe: `char_length(goal) between 8 and
 *     500` against `goal.length < 8` admits five astral characters — `.length`
 *     10, so the handler says yes — and Postgres counts 5 and refuses with
 *     23514. The handler's accept becomes a 500 carrying a raw constraint
 *     message. `session-learnings.ts` is the only lower bound in this plane
 *     that was already correct, and its comment says exactly this.
 *
 * THIS IS THE ONLY IMPLEMENTATION. `statementCharLength` delegates here rather
 * than keeping its own `Array.from`, because two hand-written copies of a unit
 * is how two units drift apart — the argument
 * `20260901150000`'s header makes about `COMPANY_MAP_MAX_BYTES`, applied to
 * a smaller thing.
 *
 * ───────────────────────────────────────────────────────────────────────────
 *
 * HALF A CHARACTER: THE SECOND THING `.length` GOT WRONG.
 *
 * Counting in the wrong unit was one defect. CUTTING in the wrong unit is the
 * other. `.slice(0, 120)` cuts by CODE UNIT, so a name whose 120th code unit
 * lands between the two halves of an emoji is truncated to a LONE SURROGATE —
 * half a character, which is not a character at all.
 *
 * What Postgres does with one was measured by `migration-hand` on PostgreSQL
 * 16.13 / UTF8 on 2026-09-01 (recorded in
 * the workspace root's `docs/pending/2026-09-01-edge-hand-wellformedness.README.md`,
 * retired 2026-10-03 once this landed — read it at root `d708e2a`; not re-measured
 * when this landed): nothing is stored corrupted — it refuses at the json→text
 * conversion with 22P02, with 22P05 for U+0000. Those are NOT the 23514 class
 * `f748faf` taught this plane to translate, so a `.slice()` through a pair
 * answered a 500 naming our json parser. NOT_MEASURED: whether PostgREST or the
 * Deno runtime refuses such a body before Postgres sees it.
 *
 * TWO HALVES, AND NEITHER IS SUFFICIENT ALONE:
 *
 *   · `sliceChars` — cut by code point. It does not DETECT the fault, it
 *     PREVENTS it, and it is the fair one: a guard alone would refuse them
 *     name for damage the handler did to it on the way in.
 *   · `unstorableText` / `firstUnstorable` — a lone surrogate that ARRIVED
 *     lone (`JSON.parse('"\\ud83d"')` yields one with no cutting involved), or
 *     a NUL, is refused as a 400 naming the field instead of a 500 naming the
 *     parser.
 *
 * ORDER: slice first, then guard the SLICED value — that is what reaches the
 * database, and a bad character beyond the cut has already been discarded.
 *
 * WHY CODE POINTS AND NOT GRAPHEME CLUSTERS. `sliceChars` can still split a
 * flag or a combining accent from its base. That is a display question, not a
 * storage one: every piece is a well-formed code point, and the bound being
 * honoured is `char_length`, which counts code points. Cutting by grapheme
 * would put this file back into disagreement with the CHECK it exists to agree
 * with. Do not "upgrade" it.
 */

/**
 * The number of characters in `s`, counted the way Postgres counts them.
 *
 * `Array.from` iterates by code point (the string iterator's specified
 * behaviour), which is what `char_length` counts in a UTF8 database. Lone
 * surrogates — half a pair, which `.slice` on an unlucky boundary can produce —
 * count as one each here and as one each in Postgres, so the two still agree
 * on malformed input rather than only on well-formed input.
 */
export function charLength(s: string): number {
  return Array.from(s).length;
}

/**
 * Is `s` longer than `max` characters?
 *
 * The guard exists so the walk is not the cost of the common case.
 * `s.length >= charLength(s)` for every string — a code point is one or two
 * code units and never zero — so a string inside the bound in CODE UNITS is
 * inside it in CHARACTERS and needs no iteration at all. Only a string that
 * `.length` already rejects is walked, which is exactly the set where `.length`
 * might have been wrong.
 *
 * That inequality is the same one the SQL side leans on
 * (`octet_length(map::text) >= TextEncoder(...).length`), and it is load-bearing
 * in the same way: it is what makes the cheap test sound to skip on.
 */
export function overCharLimit(s: string, max: number): boolean {
  return s.length > max && charLength(s) > max;
}

/**
 * Is `s` shorter than `min` characters?
 *
 * The mirror short-circuit, and the direction that was actually broken:
 * `s.length < min` implies `charLength(s) < min`, so that answer is final. When
 * `.length` says the string is long enough, it may still be lying, and only
 * then is the walk worth doing.
 */
export function underCharLimit(s: string, min: number): boolean {
  return s.length < min || charLength(s) < min;
}

/**
 * The first `max` CHARACTERS of `s`, never half of one.
 *
 * The replacement for `.slice(0, max)` wherever `max` is a count of
 * characters. `charLength(sliceChars(s, max)) <= max` for every string, and it
 * never cuts a surrogate pair, so it cannot manufacture the lone surrogate
 * Postgres refuses.
 *
 * The short-circuit rests on the same inequality as the limit tests above:
 * `s.length <= max` implies `charLength(s) <= max`, and a string that is not
 * cut cannot be cut in a bad place.
 *
 * It does NOT repair a lone surrogate already in `s` — `Array.from` carries it
 * through as its own element. Replacing it with U+FFFD would be inventing a
 * character nobody sent; that input is `unstorableText`'s to refuse.
 */
export function sliceChars(s: string, max: number): string {
  if (s.length <= max) return s;
  return Array.from(s).slice(0, max).join("");
}

/** What is wrong with a string Postgres will not accept as text. */
export type UnstorableKind = "lone_surrogate" | "nul";

/**
 * A high surrogate with no low one after it, or a low one with no high one
 * before it. `String.prototype.isWellFormed()` (ES2024) answers the same
 * question; it is not used here so that this plane's per-function `deno check`
 * wall (`supabase/test/the-edge-functions-type-check.test.mjs`) does not depend
 * on the lib target knowing a 2024 method. The test of this module uses
 * `isWellFormed` as its INDEPENDENT oracle, so the two are held together there.
 */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/**
 * Why Postgres cannot store `s` as text, or `null` when it can.
 *
 * `null` means "no reason to refuse THIS" — not "the write will succeed".
 * NUL is checked first because it is the stricter fact: U+0000 cannot live in
 * a Postgres `text` value by any route, and answering "half a character" for a
 * NUL would send the caller looking for an emoji that is not there.
 */
export function unstorableText(s: string): UnstorableKind | null {
  if (s.includes("\u0000")) return "nul";
  if (LONE_SURROGATE.test(s)) return "lone_surrogate";
  return null;
}

/**
 * The sentence a caller is told, in the caller's vocabulary and not the
 * database's. No character is quoted back: printing the offending code unit
 * would put an unpaired surrogate into the JSON response — re-creating, in the
 * refusal, the thing being refused.
 */
export function unstorableTextError(field: string, kind: UnstorableKind): string {
  return kind === "nul"
    ? `${field} contains a NUL character (U+0000), which cannot be stored in text at all. `
      + "Remove it and send it again."
    : `${field} contains half of a character — one end of a surrogate pair with nothing on `
      + "the other side, which is usually what is left when text is cut through the middle of "
      + "an emoji. Retype or re-paste it.";
}

/**
 * The first field of `fields` that cannot be stored, or `null` if all can.
 * Insertion order decides which is reported, so two bad fields give a stable
 * answer; one field per refusal, the first one being the one to fix.
 */
export function firstUnstorable(
  fields: Record<string, string | null | undefined>,
): { field: string; kind: UnstorableKind; error: string } | null {
  for (const [field, value] of Object.entries(fields)) {
    if (typeof value !== "string" || value === "") continue;
    const kind = unstorableText(value);
    if (kind) return { field, kind, error: unstorableTextError(field, kind) };
  }
  return null;
}

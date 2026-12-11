/**
 * FIND THE REAL `if (...) { }` A REFUSAL LIVES INSIDE — not a frozen substring
 * of it.
 *
 * `fleet-queue.test.mjs`'s "the step guard covers the new kind" assertion used
 * to regex-match the literal text `mission.kind === MACHINE_QUEUE_KIND ||
 * isFleetMission(mission)` and require it twice. That check MANDATES the
 * hand-copy it exists to police: the day a shared predicate replaces both call
 * sites with one name, the literal disappears from the source and the
 * assertion goes red over a change that made the code MORE correct, not less.
 * And the opposite failure is worse and already happened once: the same regex
 * says nothing about the THIRD kind, so a mutation that drops `scan_queue`
 * coverage from exactly one of the two call sites — the real defect fixed at
 * `8b3c712` — leaves the frozen substring intact at both sites and the old
 * check green.
 *
 * This module extracts whatever boolean expression the running code actually
 * guards a piece of behaviour with, by finding the OUTERMOST `if (...) { }`
 * that structurally contains a stable anchor (an error string, not the
 * expression itself), and hands it back so a caller can either (a) compile it
 * and RUN it against real mission fixtures, or (b) compare two extracted
 * expressions for equality to each other rather than to a copy frozen in the
 * test. Both survive a refactor to a shared predicate; both still catch a
 * kind quietly dropped from one call site and not the other.
 */
import assert from "node:assert/strict";

function skipStringLiteral(text, i) {
  const quote = text[i];
  let j = i + 1;
  while (j < text.length) {
    if (text[j] === "\\") { j += 2; continue; }
    if (text[j] === quote) return j + 1;
    j += 1;
  }
  return j;
}

/** Balance `openCh`/`closeCh` from `openIdx` (which must be `openCh`),
 * skipping over string literals so a refusal MESSAGE's own punctuation can
 * never desync the count. Returns the index of the matching close, or -1.
 * Exported directly for callers whose anchor is not inside an `if` — e.g. the
 * `.find((m) => ( ... ))` predicate the queue-pick branch uses, which is an
 * expression, not a statement, so `ifStatementsContaining` cannot see it. */
export function matchBalanced(text, openIdx, openCh, closeCh) {
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") { i = skipStringLiteral(text, i); continue; }
    if (c === openCh) depth += 1;
    else if (c === closeCh) {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

/**
 * Every `if (...) { ... }` in `text` whose block structurally contains
 * `anchorIndex`, OUTERMOST first (smallest start offset). A block-less `if`
 * (no `{`) is not matched — nothing in this repository's admission gates is
 * written that way, and a caller that hits one wants to know rather than
 * silently skip it.
 */
export function ifStatementsContaining(text, anchorIndex) {
  const hits = [];
  const re = /\bif\s*\(/g;
  let m;
  while ((m = re.exec(text))) {
    const condStart = m.index + m[0].length - 1; // index of the "(" itself
    const condEnd = matchBalanced(text, condStart, "(", ")");
    if (condEnd === -1) continue;
    let k = condEnd + 1;
    while (text[k] === " " || text[k] === "\n" || text[k] === "\t" || text[k] === "\r") k += 1;
    if (text[k] !== "{") continue;
    const blockEnd = matchBalanced(text, k, "{", "}");
    if (blockEnd === -1) continue;
    if (anchorIndex > m.index && anchorIndex < blockEnd) {
      hits.push({ start: m.index, cond: text.slice(condStart + 1, condEnd), blockEnd });
    }
  }
  hits.sort((a, b) => a.start - b.start);
  return hits;
}

/**
 * The condition text of the OUTERMOST `if (...) { }` whose block contains the
 * first occurrence of `anchor` in `text` (search starts at `from`). Asserts
 * rather than returning a silently empty result — a harness that cannot find
 * its anchor is not a passing test, it is a test that stopped testing
 * anything (`a-check-that-ceased-to-exist`).
 */
export function outermostIfCondition(text, anchor, { from = 0 } = {}) {
  const anchorIndex = text.indexOf(anchor, from);
  assert.ok(anchorIndex >= 0, `HARNESS: anchor text not found: ${JSON.stringify(anchor)}`);
  const hits = ifStatementsContaining(text, anchorIndex);
  assert.ok(
    hits.length > 0,
    `HARNESS: anchor ${JSON.stringify(anchor)} is not inside any if (...) { } block`,
  );
  return hits[0].cond;
}

/** Strip repeated, FULLY matching outer parens: `((A))` -> `A`, but
 * `(A) && (B)` is left alone because its outer characters do not form one
 * matching pair. */
export function stripOuterParens(raw) {
  let s = raw.trim();
  for (;;) {
    if (!(s.startsWith("(") && s.endsWith(")"))) break;
    let depth = 0;
    let wholeString = true;
    for (let i = 0; i < s.length; i += 1) {
      if (s[i] === "(") depth += 1;
      else if (s[i] === ")") {
        depth -= 1;
        if (depth === 0 && i !== s.length - 1) { wholeString = false; break; }
      }
    }
    if (!wholeString) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

/** Outer-paren-stripped, whitespace-collapsed — for comparing two
 * independently-formatted expressions for equality rather than for a
 * frozen literal match. */
export function normalizeExpr(raw) {
  return stripOuterParens(raw).replace(/\s+/g, " ").trim();
}

/**
 * The balanced `(...)` group that starts at the first `openCh` at or after
 * `marker`'s end — for extracting an expression that lives inside something
 * other than an `if`, e.g. `.find((m) => ( <predicate> ))`. Returns the
 * content WITHOUT the enclosing parens. Asserts on failure, same reason as
 * `outermostIfCondition`.
 */
export function parenGroupAfter(text, marker, { from = 0 } = {}) {
  const markerAt = text.indexOf(marker, from);
  assert.ok(markerAt >= 0, `HARNESS: marker text not found: ${JSON.stringify(marker)}`);
  let i = markerAt + marker.length;
  while (i < text.length && text[i] !== "(") i += 1;
  assert.ok(i < text.length, `HARNESS: no "(" found after marker ${JSON.stringify(marker)}`);
  const end = matchBalanced(text, i, "(", ")");
  assert.ok(end > i, `HARNESS: unbalanced parens after marker ${JSON.stringify(marker)}`);
  return text.slice(i + 1, end);
}

/**
 * Extend a fixed `{names, values}` binding list with every export of a module
 * NOT already named — so a predicate that does not exist yet, but lands in a
 * module this test already treats as the seam for one (per that module's own
 * documentation), is picked up automatically. Compiling against a name the
 * expression does not use is harmless; compiling against a name it DOES use
 * but nobody bound throws a clear `ReferenceError` naming that identifier,
 * which is a test that failed loudly asking to be told about a new name — not
 * one that silently stopped checking anything.
 */
export function withModuleBindings(base, moduleNamespace) {
  const names = base.names.slice();
  const values = base.values.slice();
  for (const [k, v] of Object.entries(moduleNamespace)) {
    if (names.includes(k)) continue;
    names.push(k);
    values.push(v);
  }
  return { names, values };
}

/**
 * Compile a raw JS boolean expression string into a callable predicate, bound
 * to exactly the names in `bindingNames` (in order). Compiling — not
 * transcribing the rule a second time in the test — is what lets this RUN the
 * shipped condition rather than a paraphrase of it that could quietly drift
 * from what the handler actually does.
 */
export function compileBooleanExpr(exprText, bindingNames) {
  // eslint-disable-next-line no-new-func -- exercising the shipped source text itself, not user input
  const fn = new Function(...bindingNames, `"use strict"; return Boolean(${exprText});`);
  return (...values) => fn(...values);
}

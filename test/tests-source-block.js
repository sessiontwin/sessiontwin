/**
 * BOUND THE SLICE TO THE BLOCK IT IS ABOUT.
 *
 * Two defects this repository has already paid for, in one helper:
 *
 *   1. A bare `assert.match(src, /could not be read/)` over a whole file passes
 *      on the sentence appearing in a COMMENT. Measured: the absence branch was
 *      deleted from `EmployeesView.jsx` and replaced with a comment quoting the
 *      deleted code, and all four assertions in
 *      `test/absent-is-not-empty.test.js` stayed green while the unread roster
 *      fell through to "No employees yet" with a Hire button — the exact §38
 *      defect that file's header says it exists to prevent.
 *
 *   2. `src.slice(at, at + 1600)` — a magic-number window that broke against
 *      code which had just been made more correct.
 *
 * So: comments blanked (length-preserving, so any index still points at the
 * real line), and the window is the branch's own braces rather than a count.
 *
 * `test/every-mutating-action-reaches-iam.test.js` carries the same
 * comment-blanking for the same scar. It is not imported here because importing
 * a `*.test.js` file runs its twenty-two tests inside whoever imports it —
 * measured, not assumed.
 */

/**
 * Blank `//` and comments, keeping every byte offset.
 *
 * STRINGS ARE NOT BLANKED — the callers assert on sentences that live inside
 * them ("No employees yet" is a string literal, not code). But comment
 * detection must not run INSIDE one, and until 2026-09-06 it did:
 *
 *     const s = "/*";  ...every byte to the next `*\/` was blanked...
 *
 * Measured, on the real files: `const open = "/*"` … `const close = "*\/"`
 * around a live `loadRecentMissions(sr, workspace.id)` call in `route_question`
 * left `the-model-drafts-and-never-decides` at 24 pass / 0 fail — the founder's
 * mission rows one prompt away from a third-party model, with the cage green.
 * The same two fence strings defeated `absent-is-not-empty` on the §38 sentence
 * it is named for, and blinded the founder-instruct drift scan. Three guards,
 * one instrument, two string literals.
 *
 * THE APOSTROPHE IS WHY THIS IS NOT JUST "TRACK QUOTES". These files are JSX.
 * `<h1>Who's on.</h1>` is text, and a scanner that opens a string at that
 * apostrophe swallows everything to the next one three components later — the
 * original reason strings were left alone entirely.
 *
 * So the rule is narrower than "quote opens a string": a `'` or `"` opens one
 * only when its unescaped match appears LATER ON THE SAME LINE, because a real
 * single- or double-quoted JS literal cannot contain a raw newline. A lone
 * apostrophe in prose has no partner on its line and stays text. Backticks span
 * lines and are matched across them.
 *
 * @param {string} source
 * @returns {string}
 */
export function blankComments(source) {
  const src = String(source);
  const out = src.split("");
  const blank = (i) => { if (out[i] !== "\n") out[i] = " "; };

  /* The match for a quote at `i`, on `i`'s own line, honouring backslash
   * escapes. -1 when there is none — which is how prose keeps its apostrophe. */
  const closerOnLine = (i, quote) => {
    for (let j = i + 1; j < src.length; j += 1) {
      const ch = src[j];
      if (ch === "\n") return -1;
      if (ch === "\\") { j += 1; continue; }
      if (ch === quote) return j;
    }
    return -1;
  };
  const closerAnywhere = (i, quote) => {
    for (let j = i + 1; j < src.length; j += 1) {
      const ch = src[j];
      if (ch === "\\") { j += 1; continue; }
      if (ch === quote) return j;
    }
    return -1;
  };

  let mode = null; // null | "line" | "block"
  for (let i = 0; i < out.length; i += 1) {
    const c = src[i];
    const next = src[i + 1];
    if (mode === null) {
      /* A string: left intact, and skipped whole so no `/*` inside it can
       * open a comment. This is the fix; everything else here is unchanged. */
      if (c === "'" || c === '"') {
        const end = closerOnLine(i, c);
        if (end !== -1) { i = end; continue; }
        continue; // prose apostrophe — not a literal, not skipped
      }
      if (c === "`") {
        const end = closerAnywhere(i, c);
        if (end !== -1) { i = end; continue; }
        continue;
      }
      if (c === "/" && next === "/") { mode = "line"; blank(i); blank(i + 1); i += 1; continue; }
      if (c === "/" && next === "*") { mode = "block"; blank(i); blank(i + 1); i += 1; continue; }
      continue;
    }
    if (mode === "line") { if (c === "\n") mode = null; else blank(i); continue; }
    blank(i);
    if (c === "*" && next === "/") { blank(i + 1); mode = null; i += 1; }
  }
  return out.join("");
}

/** Index just past the `)` that closes the `(` at `open`, or -1. */
function closeParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

/** Index of the `}` that closes the `{` at `open`, or -1. */
function closeBrace(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

/**
 * The body of the first `if (…) { … }` whose CONDITION matches, with comments
 * already blanked — so a comment quoting a deleted branch is not a branch.
 *
 * Returns null when there is no such branch, which is the whole point: the
 * caller asserts on the returned block, and `null` is what a deleted guard
 * looks like from here.
 *
 * @param {string} source  raw file text
 * @param {RegExp} conditionRe  matched against the condition, comments blanked
 * @returns {{condition: string, body: string, at: number} | null}
 */
export function branchBody(source, conditionRe) {
  const code = blankComments(source);
  for (const m of code.matchAll(/\bif\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = closeParen(code, open);
    if (close < 0) continue;
    const condition = code.slice(open + 1, close);
    if (!conditionRe.test(condition)) continue;
    const brace = code.indexOf("{", close);
    if (brace < 0) continue;
    /* Only whitespace may sit between `)` and `{` — otherwise this is a
     * single-statement `if` and the `{` found belongs to something else. */
    if (code.slice(close + 1, brace).trim() !== "") continue;
    const end = closeBrace(code, brace);
    if (end < 0) continue;
    return { condition, body: code.slice(brace, end + 1), at: m.index };
  }
  return null;
}

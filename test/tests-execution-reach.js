/**
 * WHAT AN UNATTENDED RUNNER ACTUALLY EXECUTES — not what a list names.
 *
 * `test/a-harness-nobody-runs-is-not-a-gate.test.js` proves that every harness
 * is NAMED in `bin/check-all.js`'s LINKS, which is to say that `npm run check`
 * would run it. It never proved that anything runs `npm run check`, and nothing
 * does: measured 2026-09-06, the string "npm run check" appears in
 * `.github/workflows/` exactly once, inside a COMMENT that says nothing runs it
 * (`ci.yml:128`), and the two installed git hooks are graphify's graph rebuild.
 *
 * So the reach question is one layer up from the list question, and it needs a
 * reader that can tell an executed command from a mentioned one. That is this
 * module. It is a pure function of text so the guard above it can be driven
 * with a mutated workflow instead of by editing `.github/workflows/` — see
 * `test/tests-execution-reach.test.js`.
 */

/**
 * Blank whole-line YAML comments, keeping the line count.
 *
 * THE ONE CASE THIS EXISTS FOR: `ci.yml:128` reads
 *
 *     # only reader" — and then nothing ran it. Not `npm run check`, not any workflow,
 *
 * A reader that greps the raw file for "npm run check" concludes that CI runs
 * the gate, on the strength of a sentence saying it does not. That is the
 * "assertion matches its own comment" defect, and it is the exact shape this
 * whole file is here to stop.
 *
 * Whole-line comments only, deliberately. A trailing `#` in YAML is a comment
 * only outside quotes and outside a block scalar, and a `run: |` body is shell,
 * where `#` is a comment for a different language with different rules. Cutting
 * at the first `#` on a line would blank real commands. Under-stripping is the
 * safe direction here: it can only make this module report MORE reach than
 * there is, and every assertion built on it fails when reach shrinks.
 *
 * @param {string} text
 * @returns {string}
 */
export function yamlCode(text) {
  return String(text)
    .split("\n")
    .map((line) => (/^\s*#/.test(line) ? "" : line))
    .join("\n");
}

/**
 * Which harness files a set of workflows executes without a human present.
 *
 * Three ways a workflow can reach one, and all three count:
 *   1. directly — `deno run -A test/harness/os-run.js`
 *   2. through its npm script — `npm run e2e:os`
 *   3. through the whole gate — `npm run check` / `node bin/check-all.js`,
 *      which runs every link in LINKS, so every link's harness is reached.
 *
 * @param {object} args
 * @param {string} args.workflows        concatenated workflow YAML, comments included
 * @param {Map<string,string>} args.scriptToHarness  npm script name -> harness file
 * @param {Iterable<string>} args.gateLinks          the links `npm run check` runs
 * @returns {{harnesses: Set<string>, viaGate: boolean}}
 */
export function harnessesReachedBy({ workflows, scriptToHarness, gateLinks }) {
  const code = yamlCode(workflows);
  const harnesses = new Set();

  /* Direct invocation. The path is kept whole after `test/harness/`, so
   * `supabase-plane/run.js` cannot be mistaken for the base `run.js`. */
  for (const m of code.matchAll(/test\/harness\/([\w./-]+\.js)/g)) harnesses.add(m[1]);

  let viaGate = /node\s+bin\/check-all\.js/.test(code);
  for (const m of code.matchAll(/npm\s+run\s+(?:--silent\s+)?([a-z0-9:_-]+)/g)) {
    const script = m[1];
    if (script === "check") viaGate = true;
    const harness = scriptToHarness.get(script);
    if (harness) harnesses.add(harness);
  }

  if (viaGate) {
    for (const link of gateLinks) {
      const harness = scriptToHarness.get(link);
      if (harness) harnesses.add(harness);
    }
  }

  return { harnesses, viaGate };
}

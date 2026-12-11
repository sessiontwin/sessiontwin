/**
 * THE EDGE FUNCTIONS WERE NEVER TYPE-CHECKED BY ANYTHING.
 *
 * `supabase functions deploy` runs no type check. `npm run test:supabase`
 * exercises the compiled runtime, not the types. So the largest function in the
 * product carried a standing type-debt that only a manual `deno check` revealed —
 * BACKLOG recorded six errors on 2026-08-21, and by 2026-08-25 it was eight. Debt
 * nothing counts does not stay still.
 *
 * This is the counter. It is a RATCHET, not a wall: the current debt is written
 * down per function, and the test fails in BOTH directions —
 *
 *   · a function over its recorded ceiling fails — a NEW type error, caught the
 *     day it ships rather than by someone remembering to run deno;
 *   · a function UNDER its ceiling also fails — the number must come down with
 *     the debt, or the ceiling quietly becomes an allowance.
 *
 * Seven of the eight functions are clean and their ceiling is zero. That is the
 * part worth protecting: a clean function going dirty is the failure this exists
 * to catch, and it is invisible without this file.
 *
 * WHY THE DEBT IS NOT SIMPLY PAID OFF HERE. Two of the six remaining are TS2589,
 * "type instantiation is excessively deep" — the supabase-js generic client, not
 * a defect in this repository's code. Burning those down is a real piece of work
 * against someone else's types and it deserves its own cycle. The other four are
 * ordinary and should go first. Three were fixed the day this was written: the
 * `GmailInboxResult` union was being read for `error`/`reason`/`status` on the
 * arm that does not have them, which would have shipped `error: undefined` and
 * `json(..., undefined)` the day the caller changed.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const FUNCTIONS = join(ROOT, "supabase", "functions");

/**
 * Type errors per edge function, measured 2026-08-25.
 * THIS MAY ONLY GO DOWN. A number that is too high is an allowance, not a record.
 */
const CEILING = {
  answer: 0,
  billing: 0,
  health: 0,
  notify: 0,
  report: 0,
  "stripe-webhook": 0,
  verify: 0,
  /* Down from 8 the day this was written. What is left, and why it is left:
   *   TS18046  `latest.options` is unknown
   *   TS7006   parameter `x` implicitly any
   *   TS2345   GenericStringError not assignable to Record<string, unknown>
   * The two TS2589s that were here are GONE — they were one redundant union in
   * `_shared/workspace-lookup.ts`, and that single line meant NOTHING in this
   * deployment type-checked, because every function imports `auth.ts`.
   *
   * 2026-09-06, 4 -> 3. TS2322 is OFF, and it was never cosmetic. It was the
   * compiler naming a §38 defect: `FounderQueryCtx.judgment` could not
   * represent the `{ omitted: true, reason }` sentinel this handler writes at
   * :6420 when the approvals read fails, so the founder-query consumer read
   * the count as 0 and answered "Nothing in Judgment needs you right now."
   * for a read that FAILED. This ceiling is what forced the number to be
   * looked at; the three that remain really are ordinary:
   *   TS18046  `latest.options` is unknown          (brain-judgment-edge.ts)
   *   TS7006   parameter `x` implicitly any         (brain-judgment-edge.ts)
   *   TS2345   GenericStringError not assignable    (a `+`-concatenated
   *            `.select()` string, which stops PostgREST typing the rows)
   * Each should still come off with its own commit. Note what TS2345 does NOT
   * do: the identical missing-error defect at :5543 has a single-literal
   * select and produces no error at all, so a clean `deno check` is not
   * coverage for that class.
   *
   * 2026-10-01, 3 -> 0. All three came off together, each narrowed rather
   * than cast: `brainOptionsForObjective` filters with a type predicate whose
   * body is the `Array.isArray(d.options)` check it already ran, so `latest`
   * is typed as the row that check proved it is (TS18046, and TS7006 with it);
   * `list_repositories` selects one string literal, so PostgREST types the
   * rows again (TS2345). Every function is now at zero, and this ratchet is a
   * wall: one new error anywhere in the edge goes red here. */
  workspace: 0,
};

const hasDeno = spawnSync("deno", ["--version"], { stdio: "ignore" }).status === 0;

/**
 * The count a `deno check` run reports, read from its exit status and output.
 *
 * Deno prints "Found N errors." only when there is MORE THAN ONE. A single
 * error is printed as one `TS2345 [ERROR]: ...` block followed by
 * "error: Type checking failed." and no summary line at all (deno 2.9.0,
 * measured 2026-09-28 on stripe-webhook). Reading only the summary line made
 * the one-error case — the commonest way a clean function goes dirty — come
 * back as "failed without reporting a count" instead of "1 type error".
 * So: the summary line when it is there, otherwise the number of diagnostic
 * headers (`TSnnnn [ERROR]:` at the start of a line). A non-zero exit that
 * shows neither is still NaN — not zero, and not a guess.
 */
export function countTypeErrors(status, out) {
  if (status === 0) return 0;
  const plain = String(out || "").replace(/\x1b\[[0-9;]*m/g, "");
  const m = plain.match(/Found (\d+) errors?/);
  if (m) return Number(m[1]);
  const headers = plain.match(/^TS\d+ \[ERROR\]:/gm);
  if (headers && headers.length > 0) return headers.length;
  // Exited non-zero and said no count: that is not zero, and it is not a number
  // either. Report it as its own failure rather than guessing.
  return NaN;
}

function errorCount(entry) {
  const r = spawnSync("deno", ["check", entry], { cwd: ROOT, encoding: "utf8", timeout: 300_000 });
  return countTypeErrors(r.status, (r.stdout || "") + (r.stderr || ""));
}

const functions = existsSync(FUNCTIONS)
  ? readdirSync(FUNCTIONS).filter((n) => existsSync(join(FUNCTIONS, n, "index.ts"))).sort()
  : [];

describe("every edge function is counted", () => {
  it("deno is installed, or this file proves nothing and says so", () => {
    assert.ok(
      hasDeno,
      "UNVERIFIED: deno is not installed, so no function was type-checked. This is not a pass.",
    );
  });

  it("the ceiling names every function that exists, and no ghosts", () => {
    assert.deepEqual(
      functions, Object.keys(CEILING).sort(),
      "a function was added or removed without its type-debt being recorded",
    );
  });
});

describe("the counter can count", () => {
  // Real deno 2.9.0 output, ANSI colours kept, for the single-error shape.
  const ONE = "\x1b[0m\x1b[32mCheck\x1b[0m index.ts\n"
    + "\x1b[0m\x1b[1mTS2345 \x1b[0m[ERROR]: Argument of type 'Record<string, unknown>' is not assignable to parameter of type 'RedemptionRow'.\n"
    + "  Type 'Record<string, unknown>' is missing the following properties from type 'RedemptionRow': session_id, workspace_id, source, amount_total, and 6 more.\n"
    + "    const wrote = await input.ledger.record(pendingRedemption);\n"
    + "    at file:///x/supabase/functions/_shared/stripe-webhook.ts:941:45\n\n"
    + "\x1b[0m\x1b[1m\x1b[31merror\x1b[0m: Type checking failed.\n";
  const THREE = "TS18046 [ERROR]: 'latest.options' is of type 'unknown'.\n    at file:///a.ts:1:1\n\n"
    + "TS7006 [ERROR]: Parameter 'x' implicitly has an 'any' type.\n    at file:///a.ts:2:1\n\n"
    + "TS2345 [ERROR]: Argument of type 'GenericStringError' is not assignable to parameter of type 'Record<string, unknown>'.\n"
    + "  Index signature for type 'string' is missing in type '{ error: true; } & String'.\n    at file:///a.ts:3:1\n\n"
    + "Found 3 errors.\n\nerror: Type checking failed.\n";

  it("a single error with no summary line is 1, not 'no count'", () => {
    assert.equal(countTypeErrors(1, ONE), 1);
  });
  it("the summary line is read when deno prints one", () => {
    assert.equal(countTypeErrors(1, THREE), 3);
  });
  it("a clean exit is 0", () => {
    assert.equal(countTypeErrors(0, "Check index.ts\n"), 0);
  });
  it("a failure that names no diagnostic is still NaN, never 0", () => {
    assert.ok(Number.isNaN(countTypeErrors(1, "error: Module not found \"file:///nope.ts\".\n")));
    assert.ok(Number.isNaN(countTypeErrors(1, "")));
  });
  it("a TS code quoted inside a message body is not a second header", () => {
    const quoted = ONE.replace("    const wrote", "    // see TS2345 [ERROR]: earlier\n    const wrote");
    assert.equal(countTypeErrors(1, quoted), 1);
  });
});

describe("the debt may only go down", () => {
  for (const name of Object.keys(CEILING).sort()) {
    it(`${name} — at most ${CEILING[name]} type error(s)`, { timeout: 300_000 }, () => {
      if (!hasDeno) return;
      const n = errorCount(join(FUNCTIONS, name, "index.ts"));
      assert.ok(!Number.isNaN(n), `${name}: deno check failed without reporting a count`);
      assert.ok(
        n <= CEILING[name],
        `${name} now has ${n} type errors, over its recorded ${CEILING[name]}. `
        + "Nothing else in this product type-checks the edge; if this number grows "
        + "unchallenged it grows for ever.",
      );
      assert.equal(
        n, CEILING[name],
        `${name} is DOWN to ${n} from ${CEILING[name]} — good. Lower the ceiling in `
        + "this file so it cannot drift back up.",
      );
    });
  }
});

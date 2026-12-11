/**
 * `head_disagree` IS A GOVERNED-PATH REFUSAL AND NOTHING NAMED IT.
 *
 * An audit on 2026-08-24 enumerated every machine-readable refusal code this
 * deployment can emit — 96 of them — and grepped the whole test tree for each.
 * Twenty-one had no test naming them anywhere. Two were on a governed path, and
 * this is the more serious: it is the plane's answer to "the machine asking for
 * a Verdict is describing a different ledger chain than the one we closed."
 *
 * It was eight inline lines inside `Deno.serve` in `verify/index.ts`, reachable
 * only by standing up the whole isolate with a mocked auth and a mocked
 * database — which is exactly why it shipped with no test. It is now
 * `headDisagreement` in `_shared/verdict-write.ts`, a pure function over two
 * values, and this file RUNS it: Deno imports the real shipped module, exercises
 * it, and hands the results back for assertion. No reimplementation, no
 * transcription of the rule into the test.
 *
 * DISAGREEMENT IS NOT ABSENCE, and that is the half worth guarding hardest. Only
 * two present, comparable, non-empty hashes that DIFFER are a refusal. A missing
 * head, a head with no hash, a non-object, an empty string — none of those are
 * evidence of a contradiction, and refusing on them would turn "I could not
 * tell" into "you are lying" to a machine that did nothing wrong.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MODULE = join(ROOT, "supabase", "functions", "_shared", "verdict-write.ts");

/* The cases, and what each one is here to stop. */
const CASES = [
  { name: "two different hashes", stored: { hash: "aaa" }, cited: { hash: "bbb" }, refuse: true },
  { name: "the same hash", stored: { hash: "aaa" }, cited: { hash: "aaa" }, refuse: false },
  { name: "nothing cited", stored: { hash: "aaa" }, cited: null, refuse: false },
  { name: "nothing stored", stored: null, cited: { hash: "bbb" }, refuse: false },
  { name: "neither", stored: null, cited: null, refuse: false },
  { name: "stored has no hash", stored: {}, cited: { hash: "bbb" }, refuse: false },
  { name: "cited has no hash", stored: { hash: "aaa" }, cited: {}, refuse: false },
  { name: "an empty hash string", stored: { hash: "" }, cited: { hash: "bbb" }, refuse: false },
  { name: "a string where an object belongs", stored: "aaa", cited: { hash: "bbb" }, refuse: false },
  { name: "differing case is still a difference", stored: { hash: "AAA" }, cited: { hash: "aaa" }, refuse: true },
  { name: "extra fields are ignored", stored: { hash: "aaa", seq: 1 }, cited: { hash: "bbb", seq: 9 }, refuse: true },
];

let ran = null;
let denoAvailable = true;

before(() => {
  assert.ok(existsSync(MODULE), `HARNESS: ${MODULE} is missing`);
  const script = `
    const { headDisagreement } = await import(${JSON.stringify("file://" + MODULE)});
    const cases = ${JSON.stringify(CASES)};
    console.log(JSON.stringify(cases.map((c) => ({
      name: c.name,
      out: headDisagreement(c.stored, c.cited),
    }))));
  `;
  try {
    const out = execFileSync("deno", ["eval", "--quiet", script], {
      encoding: "utf8",
      timeout: 120_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    ran = JSON.parse(out.trim().split("\n").pop());
  } catch (err) {
    // Deno is how the shipped module is actually executed. If it is not here the
    // rule is UNVERIFIED, and that is said out loud rather than passing quietly.
    if (/ENOENT|not found/i.test(String(err?.message))) { denoAvailable = false; return; }
    throw err;
  }
});

describe("the rule, executed — not transcribed", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(
      denoAvailable,
      "UNVERIFIED: deno is not installed, so the shipped module was never run. "
      + "This is not a pass — install deno or run this where the edge runtime lives.",
    );
  });

  for (const c of CASES) {
    it(`${c.name} → ${c.refuse ? "REFUSED" : "allowed"}`, () => {
      if (!denoAvailable) return;
      const got = ran.find((r) => r.name === c.name);
      assert.ok(got, `HARNESS: no result for "${c.name}"`);
      if (c.refuse) {
        assert.ok(got.out, `${c.name}: a contradicted chain was allowed to become a Verdict`);
        assert.equal(got.out.reason, "head_disagree");
        assert.match(got.out.error, /disagrees with the head stored at close/);
      } else {
        assert.equal(
          got.out, null,
          `${c.name}: refused where nothing was contradicted — "I could not tell" was `
          + `reported to the caller as "you are lying"`,
        );
      }
    });
  }
});

describe("the handler still uses the rule, and still answers 409", () => {
  it("verify/index.ts calls headDisagreement rather than carrying its own copy", () => {
    const src = execFileSync("cat", [join(ROOT, "supabase", "functions", "verify", "index.ts")], { encoding: "utf8" });
    assert.match(src, /headDisagreement\(storedHead, citedHead\)/);
    assert.match(src, /if \(disagreement\) return json\(disagreement, 409\)/,
      "a disagreement must be a 409 — 200 with an error body is a Verdict-shaped lie");
    assert.doesNotMatch(src, /storedHash !== citedHash/,
      "the inline copy is back; two copies of a governed rule is one too many");
  });
});

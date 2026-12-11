/**
 * THE DEFEATS WERE WRITTEN DOWN WHERE NOBODY OUTSIDE COULD READ THEM.
 *
 * `README.md` carries a dense "What is not true yet" section — nineteen named
 * defeats, denser than the Anthropic-grade checklist asks for. All three repos
 * are private, so the only people who could read it were the people who already
 * knew.
 *
 * The landing page was not dishonest: its FAQ already says a qualifying night
 * has never run and that the page invents no customer count. What it did not
 * have was the list.
 *
 * WHY THE README WAS NOT SIMPLY COPIED ACROSS — and this is the finding, not a
 * footnote. That section was written for the Base44 plane. `human_review`,
 * `WITNESS_WEBHOOK` and the checkpoint it describes exist today only inside the
 * abandoned `.stwin.*` run directories; grep the live source and they are not
 * there. Publishing it verbatim would have put specific, confident, WRONG
 * disclosures on the one page a stranger reads. A stale limitation is worse than
 * no limitation: it is a false claim wearing the costume of honesty.
 *
 * So every line published was measured on 2026-08-24 and each is pinned below to
 * the thing that makes it true. When one stops being true, this test goes red
 * and the page must change — which is the only way a disclosure stays one.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const PAGE = read("public/clearline-landing-v4.html").replace(/\s+/g, " ");

describe("the list exists, before the ask", () => {
  test("the landing page names what this does not do", () => {
    assert.match(PAGE, /What this does not do/);
  });

  test("and it sits BEFORE the call to action, not after it", () => {
    const raw = read("public/clearline-landing-v4.html");
    const defeats = raw.indexOf('id="defeats"');
    const cta = raw.indexOf('class="cta-band');
    assert.ok(defeats > 0, "the defeats section is gone");
    assert.ok(cta > 0, "HARNESS: no cta-band found");
    assert.ok(
      defeats < cta,
      "a limitation a reader meets after committing arrived too late to be useful",
    );
  });
});

describe("each published defeat is still true — pinned to what makes it true", () => {
  test("a qualifying night has never run", () => {
    assert.match(PAGE, /Once is not a night/);
    // The README says the same, and is the document a reader with access checks.
    assert.match(read("README.md"), /qualifying unattended night has never run/i);
  });

  test("the claim is a lease with no conditional update behind it", () => {
    assert.match(PAGE, /lease, not a lock/);
    const claim = read("supabase/functions/_shared/claim.ts");
    assert.match(claim, /leaseIsActive/, "HARNESS: the lease seam moved");
    assert.doesNotMatch(
      claim, /FOR UPDATE|on conflict/i,
      "a conditional update appeared — if the lease became a lock, the page must stop calling it one",
    );
  });

  test("the evidence handler really is absent from this plane", () => {
    assert.match(PAGE, /evidence bundle is not on this plane/);
    assert.doesNotMatch(
      read("supabase/functions/workspace/index.ts"), /export_evidence/,
      "the handler now exists — this defeat is closed and the page must say so",
    );
  });

  test("green suites have missed defects, and the page says which way that cuts", () => {
    assert.match(PAGE, /Green is the floor, not the ceiling/);
    assert.match(PAGE, /grades work from outside the process that did it/);
  });
});

describe("nothing Base44-era was carried across", () => {
  /* The three things the README's self-disclosure describes that no longer
   * exist in the live source. If one of them reappears on the landing page,
   * someone has copied the old section forward. */
  for (const ghost of ["human_review", "WITNESS_WEBHOOK", "Base44"]) {
    test(`the defeats section does not mention ${ghost}`, () => {
      const raw = read("public/clearline-landing-v4.html");
      const start = raw.indexOf('id="defeats"');
      const end = raw.indexOf('class="cta-band', start);
      assert.doesNotMatch(raw.slice(start, end), new RegExp(ghost, "i"));
    });
  }

  test("and those ghosts really are absent from the live source", () => {
    // If this fails, the premise above is wrong and the section can say more.
    const live = read("supabase/functions/workspace/index.ts")
      + read("supabase/functions/_shared/claim.ts");
    assert.doesNotMatch(live, /human_review|WITNESS_WEBHOOK/);
  });
});

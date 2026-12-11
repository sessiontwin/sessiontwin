/**
 * The badge is graded on the copy the page imports.
 *
 * THE DEFECT (measured 2026-09-04). `/formation` labelled the Chief of Staff
 * "Can run today" for a role whose executor `morning/lib/run.js:1435` refuses
 * outright. The repair — an `executorCanRun` gate in `deriveRunStatus` — was
 * written, committed, tested and reported as shipped, and the badge on the
 * live route did not change for the rest of the day.
 *
 * Two copies of that module exist. The repair landed in
 * `base44/shared/formation-recommend.js`. `src/pages/Formation.jsx:9` imports
 * `../lib/formation-recommend.js`. Both existing suites —
 * `formation-recommend.test.js` and `formation-org-honesty.test.js` — import
 * the base44 copy, so 18 assertions went green over a module the shipped page
 * never loads. Nothing was broken; the graded artifact was simply not the
 * served one, and a green suite reported a fix that was not on the route.
 *
 * So this suite does not name a file. It reads `Formation.jsx`, takes the
 * specifier the page itself imports, resolves it, and grades THAT. If someone
 * repoints the page at a third copy tomorrow, this follows; a path written
 * here as a constant would not, which is the whole defect repeated.
 *
 * WHAT THIS PROVES: the module `/formation` actually loads never labels a role
 * runnable when the runtime would refuse its executor at launch.
 * WHAT IT DOES NOT PROVE: that the badge is rendered, or rendered from this
 * value — that is JSX this suite does not execute. It proves the number the
 * page is handed is honest, not what the page draws with it.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PAGE = `${ROOT}src/pages/Formation.jsx`;

/* The wire vocabulary, restated from `morning/lib/run.js:1435` rather than
 * imported: morning is a sibling repository this suite cannot load, and a
 * constant copied under a citation is honest where a silent one is not. */
const ACCEPTED_PREFIX = "cli://";

describe("the badge is graded on the copy the page imports", () => {
  let mod;
  let specifier;

  before(async () => {
    const src = readFileSync(PAGE, "utf8");
    /* Match the import that brings in recommendFormationOrg, whatever it is
     * named and wherever it points. */
    const m = src.match(/import\s*\{[^}]*\brecommendFormationOrg\b[^}]*\}\s*from\s*["']([^"']+)["']/s);
    assert.ok(m, "Formation.jsx no longer imports recommendFormationOrg by that name — this suite is grading nothing until it is repointed");
    specifier = m[1];
    mod = await import(new URL(specifier, `file://${PAGE}`).href);
  });

  it("the page's own module exports the two functions this grades", () => {
    assert.equal(typeof mod.recommendFormationOrg, "function", `${specifier} does not export recommendFormationOrg`);
    assert.equal(typeof mod.runLabel, "function", `${specifier} does not export runLabel`);
  });

  it("no role is labelled runnable when the runtime would refuse its executor", () => {
    /* A cold workspace: nothing connected. This is the state a first visitor
     * arrives in, and the state the defect was measured in. */
    const rec = mod.recommendFormationOrg({ workspace: {} }, [], { companyName: "Acme" });
    const proposals = rec.proposals || [];
    assert.ok(proposals.length > 0, "no proposals came back — the loop below would pass vacuously");

    const refused = proposals.filter((p) => !String(p.executor_uri || "").startsWith(ACCEPTED_PREFIX));
    /* Without this the suite passes hardest when every executor happens to be
     * cli:// and the gate has been deleted. Rule 11: name the input that makes
     * this stop being a check. */
    assert.ok(refused.length > 0,
      "every proposal now carries a cli:// executor, so this suite can no longer see the gate it exists to guard. " +
      "That may be correct — but re-derive it deliberately rather than reading this pass as evidence.");

    for (const p of refused) {
      assert.notEqual(mod.runLabel(p.run_status), "Can run today",
        `${p.id} (${p.executor_uri}) is labelled runnable. morning/lib/run.js:1435 refuses any executorUri ` +
        `that does not start ${ACCEPTED_PREFIX}, so this role cannot start and the badge is a promise the product breaks.`);
      assert.notEqual(p.approved, true,
        `${p.id} arrives pre-approved on an executor nothing accepts`);
    }
  });

  it("the two copies of this module have not drifted apart on the rule", async () => {
    /* Both exist and both are maintained. The failure this suite was written
     * for was a fix in one and not the other, so a same-answer check across
     * the pair is the cheapest alarm for the next one. */
    const other = await import(`${ROOT}base44/shared/formation-recommend.js`);
    const cold = { workspace: {} };
    const a = mod.recommendFormationOrg(cold, [], { companyName: "Acme" }).proposals;
    const b = other.recommendFormationOrg(cold, [], { companyName: "Acme" }).proposals;
    const statuses = (ps) => ps.map((p) => `${p.id}=${p.run_status}`).sort().join(",");
    assert.equal(statuses(a), statuses(b),
      "src/lib and base44/shared disagree about which roles can run. One of them is what /formation shows; " +
      "the other is what the suites grade. Fix both, or delete one.");
  });
});

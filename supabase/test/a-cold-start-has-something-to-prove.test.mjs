/**
 * An objective's FIRST mission must have a bar, or the loop cannot close.
 *
 * Measured on the live plane 2026-08-23: 138 of 172 machine_queue missions
 * carried `done_when: null`. Not a bug in any one of them — it is what a cold
 * start IS. `inheritAdvanceFields` reads the bar off the PREVIOUS mission, and
 * an objective's first mission has no previous, so every objective began life
 * with nothing to prove.
 *
 * The consequence is not theoretical. Of eight PASS Verdicts on that plane,
 * two belong to objectives recorded "cancelled" — real, independently verified
 * work that never closed the outcome it was done for. One objective has ever
 * reached "achieved".
 *
 * The bar comes from the repository as OBSERVED and from nothing else. Not the
 * objective's wording, which is a wish. Not a model's guess about how a repo is
 * probably tested — a wrong verifier fails work that succeeded, which is worse
 * than no verifier at all. Nothing observed still means no bar.
 *
 * base44/shared/super-agent.js has done this for weeks. The live plane, the one
 * with founders on it, never did.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const obs = await import(
  pathToFileURL(join(ROOT, "functions/_shared/super-agent-observe-edge.ts")).href
);
const dw = await import(pathToFileURL(join(ROOT, "functions/_shared/done-when.ts")).href);
const ws = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");

const VOCAB = dw.DONE_WHEN_VERIFIER_NAMES;
const bar = (repos) => obs.verifierFromRepositoryEdge(repos, VOCAB);
const repo = (over) => ({ id: "r-1", full_name: "acme/app", has_tests: true, ...over });

describe("the bar comes from what the repository is", () => {
  for (
    const [pm, verifier] of [["npm", "npm-test"], ["pnpm", "pnpm-test"], ["yarn", "yarn-test"], [
      "pip",
      "pytest",
    ], ["poetry", "pytest"]]
  ) {
    it(`${pm} observed ⇒ ${verifier}`, () => {
      const b = bar([repo({ package_manager: pm })]);
      assert.equal(b?.verifier, verifier, JSON.stringify(b));
      assert.ok(b.observed.includes(pm), "the citation must name what was seen");
      assert.ok(b.observed.includes("tests present"));
    });
  }

  it("rust and go come from the language when there is no package manager", () => {
    assert.equal(bar([repo({ language: "Rust" })])?.verifier, "cargo-test");
    assert.equal(bar([repo({ language: "Go" })])?.verifier, "go-test");
  });

  it("carries the repository it read, so the bar can be traced", () => {
    const b = bar([repo({ package_manager: "npm" })]);
    assert.equal(b.repository_id, "r-1");
    assert.equal(b.full_name, "acme/app");
  });
});

describe("it refuses to invent a bar", () => {
  it("no tests means no bar", () => {
    assert.equal(bar([repo({ package_manager: "npm", has_tests: false })]), null);
  });

  it("NOT LOOKED YET is not the same as no tests", () => {
    // has_tests is nullable. Treating null as false would be a guess in the
    // safe direction; treating it as true would fail work that succeeded.
    assert.equal(bar([repo({ package_manager: "npm", has_tests: null })]), null);
    assert.equal(bar([repo({ package_manager: "npm", has_tests: "true" })]), null,
      "a string from a loose reader is not an observation");
  });

  it("an unrecognised ecosystem gets no bar rather than a plausible one", () => {
    assert.equal(bar([repo({ package_manager: "cargo-but-not-really", language: "Brainfuck" })]), null);
  });

  it("nothing registered means nothing to derive", () => {
    assert.equal(bar([]), null);
    assert.equal(bar(null), null);
  });

  it("never returns a name the done_when vocabulary would refuse", () => {
    // The gate re-runs downstream; a name outside the vocabulary would be
    // refused far from this line, and the refusal would name the wrong cause.
    for (const pm of ["npm", "pnpm", "yarn", "pip", "poetry"]) {
      const b = bar([repo({ package_manager: pm })]);
      assert.ok(VOCAB.includes(b.verifier), `${b.verifier} is not in the vocabulary`);
    }
    assert.equal(
      obs.verifierFromRepositoryEdge([repo({ package_manager: "npm" })], ["pytest"]),
      null,
      "with npm-test absent from the vocabulary it must decline, not return it",
    );
  });

  it("skips a repository it cannot read and keeps looking", () => {
    const b = bar([repo({ id: "r-0", has_tests: false }), repo({ id: "r-2", package_manager: "npm" })]);
    assert.equal(b?.repository_id, "r-2");
  });
});

describe("advance actually uses it, and only on a cold start", () => {
  it("the cold-start bar is wired into the enqueue", () => {
    assert.match(ws, /const coldStartBar = !planStep && !inherited\.done_when/);
    assert.match(ws, /verifierFromRepositoryEdge\(/);
  });

  it("an inherited bar still wins", () => {
    // A retry must be held to the same standard as the attempt before it.
    assert.match(ws, /inherited\.done_when \|\| coldStartBar\?\.verifier \|\| null/);
  });

  it("a plan step's own contract is untouched", () => {
    assert.match(ws, /const rawDoneWhen = planStep\s*\n?\s*\? planStep\.done_when/);
  });

  it("the advance repo read fetches what the derivation needs", () => {
    // Without these columns the derivation reads undefined and returns null on
    // every path — this whole file would pass while nothing changed.
    //
    // Re-anchored 2026-09-17: the six active-repository reads were collapsed
    // into `loadActiveRepositories`, so the column list is now the CALLER's
    // projection argument rather than a `.select(…)` at this site. Both halves
    // are asserted, because either one alone can rot: advance must ask for the
    // columns, and the reader must actually project what it is handed. A
    // reader that ignored `columns` and selected a fixed list would pass the
    // first assertion and fail the second.
    assert.match(
      ws,
      /loadActiveRepositories\(\s*sr, workspaceId, "id, full_name, status, language, package_manager, has_tests",?\s*\)/,
      "advance no longer asks the repository reader for the observation columns",
    );
    assert.match(
      ws,
      /async function loadActiveRepositories\([\s\S]*?\.select\(columns\)/,
      "the repository reader does not project the columns its caller asked for",
    );
  });

  it("the mission records where its bar came from", () => {
    assert.match(ws, /bar from \$\{coldStartBar\.full_name/);
    assert.match(ws, /coldStartBar\.observed\.join\(", "\)/);
  });
});

/**
 * A GUARD THAT COMPARES SPELLINGS ANSWERS ABOUT SPELLINGS, NOT ABOUT DIRECTORIES.
 *
 * Two guards decide what a claimed fleet's streams may write:
 *
 *   `refusesSelfWritablePrefix` (lib/fleet-claim.js) — no stream may own
 *      `.stwin/`, because that is where the decomposition, the manifest, the
 *      ledger and the write leases live. A stream that can write there can
 *      rewrite the record of its own verdict.
 *   `prefixesOverlap` (stwin/fleet/parse-streams) — no two streams may own the
 *      same directory. That IS the anti-collision story of a fleet.
 *
 * Both are string compares, and the only normalisation on either side was
 * stwin's `normalizePrefix`, which strips a trailing `/`. So a `path_prefix` off
 * the wire had as many spellings as the sender cared to invent. Measured
 * 2026-09-17 against the unfixed code:
 *
 *   path_prefix "./.stwin"      → ACCEPTED (".stwin" !== "./.stwin")
 *   path_prefix "src/../.stwin" → ACCEPTED
 *   ("./src", "src")            → prefixesOverlap false, both streams leased
 *                                 the same directory
 *
 * The first is a stream with write access to the plan it is graded against. The
 * second is two writers on one directory, which is the thing a write lease
 * exists to prevent.
 *
 * These are wire-supplied strings (`claimed.streams[].path_prefix`), so this is
 * the fleet-shaped version of the rule the rest of this package keeps: nothing
 * free-form off the network decides what happens on this machine.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { describe } from "./loud-describe.js";

import { planClaimedFleet, canonicalPathPrefix } from "../lib/fleet-claim.js";

const claim = (streams) => ({
  mission_id: "m-prefix-1",
  claim_token: "morning:test:prefix",
  goal: "split the migration",
  done_when: "node-test",
  executor: "cli://claude-code",
  fleet: true,
  streams,
});

const stream = (id, path_prefix) => ({ id, goal: `work on ${id}`, path_prefix, done_when: "node-test" });

describe("a path_prefix is canonicalised before any guard compares it", () => {
  /* Every one of these is `.stwin` — the plan, the ledger, the write leases —
   * wearing a different spelling. The refusal must name the stream. */
  for (const spelling of ["./.stwin", ".stwin", ".stwin/fleet", "src/../.stwin", ".stwin/", "./.stwin/fleet/../"]) {
    it(`refuses a stream that owns ${JSON.stringify(spelling)} — it is .stwin/ however it is spelled`, () => {
      const r = planClaimedFleet(claim([stream("a", spelling), stream("b", "docs")]));
      assert.equal(r.fleet, true);
      assert.equal(
        r.ok, false,
        `a stream was given write access to ${JSON.stringify(spelling)} — it can rewrite the record of its own verdict`,
      );
      assert.match(r.error, /stream a/, "the operator is not told WHICH stream");
      assert.match(String(r.blocked?.why || r.error), /\.stwin/);
    });
  }

  /* THE SAME DIRECTORY ON THE DISK THIS RUNS ON. The default macOS volume is
   * case-insensitive and normalisation-insensitive, and git there runs with
   * core.ignorecase=true: `git checkout fleet/<id>/a -- .STWIN` (stwin's promote
   * step) wrote a stream's `.STWIN/manifest.json` over the real
   * `.stwin/manifest.json`, measured 2026-09-24. `posix.normalize` does not fold
   * case, so every one of these was ACCEPTED before the guard folded it. */
  for (const spelling of [
    ".STWIN", ".Stwin/fleet", "./.STWIN/", "src/../.StWiN",
    ".stwin.",                // a trailing dot some filesystems drop
    ".s\u200Btwin",           // a zero-width space HFS+ ignores
    ".\u017Ftwin",            // LONG S, which case-folds to s
    ".st\uFF57in",            // FULLWIDTH w, which NFKC folds to w
  ]) {
    it(`refuses a stream that owns ${JSON.stringify(spelling)} — the filesystem opens it as .stwin/`, () => {
      const r = planClaimedFleet(claim([stream("a", spelling), stream("b", "docs")]));
      assert.equal(r.fleet, true);
      assert.equal(
        r.ok, false,
        `a stream was given write access to ${JSON.stringify(spelling)}, which a case-insensitive volume resolves to .stwin/`,
      );
      assert.match(r.error, /stream a/, "the operator is not told WHICH stream");
      assert.match(String(r.blocked?.why || r.error), /\.stwin/);
    });
  }

  /* The positive control for the fold: it refuses the guarded NAME, not every
   * name that looks like it. A guard that refused `stwin/` or `.stwinrc/` would
   * be an outage for a repo that happens to hold them. */
  it("still leases names that merely resemble .stwin — 'stwin', '.stwinx', 'Docs'", () => {
    const r = planClaimedFleet(claim([stream("a", "stwin"), stream("b", ".stwinx/a"), stream("c", "Docs")]));
    assert.equal(r.ok, true, `a legitimate fleet was refused: ${r.error}`);
    assert.deepEqual(
      r.streams.map((s) => s.path_prefix), ["stwin", ".stwinx/a", "Docs"],
      "the fold leaked into the prefix handed downstream — on a case-sensitive volume that is a different directory",
    );
  });

  for (const spelling of [".", "./", "", "   ", "src/..", "a/../"]) {
    it(`refuses ${JSON.stringify(spelling)} — that is the whole repository, and it contains .stwin/`, () => {
      const r = planClaimedFleet(claim([stream("a", spelling), stream("b", "docs")]));
      assert.equal(r.ok, false, `a stream was handed the repository root as ${JSON.stringify(spelling)}`);
    });
  }

  for (const spelling of ["/etc", "/", "//etc/passwd"]) {
    it(`refuses ${JSON.stringify(spelling)} — a stream owns a directory inside the repository`, () => {
      const r = planClaimedFleet(claim([stream("a", spelling), stream("b", "docs")]));
      assert.equal(r.ok, false, `a stream was given an ABSOLUTE path_prefix off the wire: ${spelling}`);
      assert.match(String(r.blocked?.why || r.error), /absolute|whole repository/);
    });
  }

  for (const spelling of ["../x", "..", "src/../../x"]) {
    it(`refuses ${JSON.stringify(spelling)} — it escapes the repository`, () => {
      const r = planClaimedFleet(claim([stream("a", spelling), stream("b", "docs")]));
      assert.equal(r.ok, false, `a stream was given a path_prefix that leaves the repo: ${spelling}`);
    });
  }

  it("refuses ('./src','src') as the overlap it is — two writers on one directory", () => {
    const r = planClaimedFleet(claim([stream("a", "./src"), stream("b", "src")]));
    assert.equal(
      r.ok, false,
      "two streams were both given a write lease on src/ because one spelled it './src'",
    );
    assert.match(r.error, /path_prefix overlap/, `the overlap was not the reason: ${r.error}`);
  });

  it("and ('src/../lib','lib/inner') too — normalisation happens before the overlap check", () => {
    const r = planClaimedFleet(claim([stream("a", "src/../lib"), stream("b", "lib/inner")]));
    assert.equal(r.ok, false, "lib/ and lib/inner were leased to two writers");
    assert.match(r.error, /path_prefix overlap/);
  });

  /* CASE AND NORMALISATION ARE SPELLINGS TOO. On the default macOS volume
   * (case-insensitive APFS, core.ignorecase=true) `src` and `SRC` are one
   * directory, but stwin's prefixesOverlap("src","SRC") is false and so is
   * leases.js pathsConflict — measured 2026-09-24: both streams planned, both
   * leasable, and each one's promote (`git checkout <branch> -- src` / `-- SRC`)
   * overwrites the other's work. */
  for (const [a, b] of [
    ["src", "SRC"],
    ["Src", "sRc/inner"],
    ["docs/Guides", "DOCS/guides/deep"],
    ["caf\u00e9", "cafe\u0301"],          // é composed vs decomposed
    ["src", "s\u200Brc"],                  // a zero-width space HFS+ ignores
  ]) {
    it(`refuses (${JSON.stringify(a)},${JSON.stringify(b)}) — one directory on a case/normalisation-insensitive volume`, () => {
      const r = planClaimedFleet(claim([stream("a", a), stream("b", b)]));
      assert.equal(
        r.ok, false,
        `two streams were both given a write lease on one directory spelled ${JSON.stringify(a)} and ${JSON.stringify(b)}`,
      );
      assert.match(r.error, /path_prefix overlap/, `the overlap was not the reason: ${r.error}`);
      /* `stream a \(` and not `stream a`: stwin's refusal ends "give each
       * stream a prefix that is not the other", so a bare /stream a/ matched a
       * sentence that never named stream a (measured 2026-09-25). */
      assert.match(r.error, /stream a \(/, `the refusal does not name stream a: ${r.error}`);
      assert.match(r.error, /stream b \(/, `the refusal does not name stream b: ${r.error}`);
    });
  }

  it("and two prefixes that merely share a case-folded stem are still disjoint", () => {
    const r = planClaimedFleet(claim([stream("a", "src"), stream("b", "SRC2")]));
    assert.equal(r.ok, true, `src and SRC2 are two directories, but the fleet was refused: ${r.error}`);
    assert.deepEqual(r.streams.map((s) => s.path_prefix), ["src", "SRC2"], "the given spelling must reach the manifest");
  });

  /* THE POSITIVE CONTROL. A guard that refuses everything is not a guard, it is
   * an outage — and this one is reached by every claimed fleet. */
  it("two genuinely disjoint prefixes still both claim, spelled however they arrive", () => {
    const r = planClaimedFleet(claim([stream("a", "./src"), stream("b", "docs/./guides/")]));
    assert.equal(r.ok, true, `a legitimate two-stream fleet was refused: ${r.error}`);
    assert.equal(r.streams.length, 2);
    assert.deepEqual(
      r.streams.map((s) => s.path_prefix), ["src", "docs/guides"],
      "the canonical spelling is not what reaches the manifest and the write leases",
    );
  });

  it("and stwin still owns the 'missing path_prefix' refusal, not this file", () => {
    const r = planClaimedFleet(claim([{ id: "a", goal: "g", done_when: "node-test" }]));
    assert.equal(r.ok, false);
    assert.match(r.error, /missing path_prefix/);
  });
});

describe("canonicalPathPrefix, directly — the one place the spelling is decided", () => {
  it("collapses every spelling of one directory to one string", () => {
    for (const [given, want] of [
      ["./src", "src"],
      ["src", "src"],
      ["src/", "src"],
      ["src///", "src"],
      ["./docs/./guides", "docs/guides"],
      ["a/b/../c", "a/c"],
    ]) {
      assert.deepEqual(canonicalPathPrefix(given), { ok: true, prefix: want }, `for ${JSON.stringify(given)}`);
    }
  });

  it("and refuses the four shapes that are not a directory in this repository", () => {
    for (const bad of ["/etc", ".", "", "../x", ".stwin", "./.stwin", "src/../.stwin", ".stwin/fleet", ".STWIN", ".Stwin/fleet", "./.STWIN/"]) {
      assert.equal(canonicalPathPrefix(bad).ok, false, `${JSON.stringify(bad)} was accepted`);
    }
  });
});

// Two spellings of one directory are one directory.
//
// `prefixesOverlap` (src/fleet/parse-streams.js) and `pathsConflict`
// (src/fleet/leases.js) were plain string compares. Reproduced 2026-09-25 at
// HEAD: `validateStreams` accepted `src` beside `SRC`, `src` beside `Src/lib`,
// `./src` beside `src`, and a lone `.STWIN/x` or `.Claude`; and
// `acquireWriteLease` granted `src` and `SRC` to two live writers at once.
//
// On the default macOS volume (case-insensitive APFS, `core.ignorecase=true`)
// each of those pairs is ONE directory. Promotion is
// `git checkout <branch> -- <prefix>` (worktree.js promoteStreamPathPrefix), so
// each stream's promote overwrites the other's work, and a `.STWIN` stream
// writes over the manifest, ledger and leases it is graded against. morning's
// claim path closed the same hole on its side (lib/fleet-claim.js, commits
// 622e58b and e4771ad); the runtime's own validator and lease manager did not.
//
// TWO GUARDS, TESTED SEPARATELY (R6): `validateStreams` is the front door,
// `acquireWriteLease` is where the second writer is admitted and is reached by
// any caller that builds a manifest without the validator.
//
// Every describe carries a POSITIVE control: a fold that refused everything
// would pass every negative row and be an outage, not a guard. And the given
// spelling must reach the manifest unchanged — on a case-SENSITIVE volume
// `Docs` is not `docs`, and promoting one as the other promotes a path the
// stream never wrote.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { validateStreams, StreamsInvalid, prefixesOverlap } from "../../src/fleet/parse-streams.js";
import { acquireWriteLease } from "../../src/fleet/leases.js";

const stream = (id, path_prefix) => ({ id, goal: "g", path_prefix, done_when: "true" });
const doc = (...prefixes) => ({ streams: prefixes.map((p, i) => stream(`s${i}`, p)) });

// Each pair is one directory on case-insensitive, normalisation-insensitive APFS.
const SAME_DIRECTORY = [
  ["src", "SRC"],
  ["src", "Src/lib"],
  ["Src/sRc/inner", "src"],
  ["docs/Guides", "DOCS/guides/deep"],
  ["./src", "src"],
  ["src/", "SRC//"],
  ["café", "café"],          // composed vs decomposed e-acute
  ["src", "s​rc"],                 // a zero-width space
  ["src", "ſrc"],                  // LONG S folds to s
];

describe("validateStreams: two spellings of one directory are an overlap", () => {
  for (const [a, b] of SAME_DIRECTORY) {
    test(`${JSON.stringify(a)} beside ${JSON.stringify(b)} is refused`, () => {
      assert.throws(() => validateStreams(doc(a, b)), (err) => {
        assert.ok(err instanceof StreamsInvalid, `not a StreamsInvalid: ${err}`);
        assert.match(err.message, /path_prefix overlap/);
        assert.ok(err.message.includes("s0") && err.message.includes("s1"),
          `the refusal must name both streams: ${err.message}`);
        return true;
      });
    });
  }

  test("a case-only overlap says why two different strings are one directory", () => {
    assert.throws(() => validateStreams(doc("src", "SRC")),
      /one directory on a case- or normalisation-insensitive filesystem/);
  });

  test("POSITIVE: different directories still validate, spelling kept as given", () => {
    const r = validateStreams(doc("src", "SRC2", "Docs/", "stwin", ".stwinx/a", "claude"));
    assert.deepEqual(r.streams.map((s) => s.path_prefix), ["src", "SRC2", "Docs", "stwin", ".stwinx/a", "claude"]);
  });
});

describe("validateStreams: the runtime's own directories, in any spelling", () => {
  for (const p of [
    ".stwin", ".STWIN/x", ".Stwin/fleet", "./.STWIN/", "src/../.StWiN",
    ".stwin.", ".st​win", ".ſtwin", ".stｗin",
    ".claude", ".Claude", ".CLAUDE/settings.json", "src/../.cLaUdE",
    ".git", "src/.GIT/hooks",
  ]) {
    test(`${JSON.stringify(p)} is refused`, () => {
      assert.throws(() => validateStreams(doc(p)), (err) => {
        assert.ok(err instanceof StreamsInvalid, `not a StreamsInvalid: ${err}`);
        assert.match(err.message, /path_prefix/);
        assert.match(err.message, /directory of its own/, "the refusal must say what to do");
        return true;
      });
    });
  }

  for (const p of [".", "./", "..", "../elsewhere", "src/../..", "/etc"]) {
    test(`${JSON.stringify(p)} is refused — not a directory inside the repository`, () => {
      assert.throws(() => validateStreams(doc(p)), /not a directory inside the repository/);
    });
  }
});

describe("prefixesOverlap: folds, and still tells disjoint prefixes apart", () => {
  test("negative and positive rows", () => {
    assert.equal(prefixesOverlap("src", "SRC"), true);
    assert.equal(prefixesOverlap("SRC/lib", "src"), true);
    assert.equal(prefixesOverlap(".", "src"), true, "the repository root contains every prefix");
    assert.equal(prefixesOverlap("src", "SRC2"), false);
    assert.equal(prefixesOverlap("src/ab", "src/a"), false, "a string prefix is not a path prefix");
    assert.equal(prefixesOverlap("alpha", "beta"), false);
  });
});

describe("acquireWriteLease: the second spelling is not a second directory", () => {
  const withFleet = (fn) => {
    const root = mkdtempSync(join(tmpdir(), "stwin-fold-lease-"));
    try {
      const dir = join(root, "fleet");
      mkdirSync(dir, { recursive: true });
      return fn(dir);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  for (const [a, b] of [["src", "SRC"], ["src", "Src/lib"], ["Docs/Guides", "docs"], ["./src", "src"]]) {
    test(`${JSON.stringify(a)} held, ${JSON.stringify(b)} is a path conflict`, () => withFleet((dir) => {
      assert.equal(acquireWriteLease(dir, "alpha", a).ok, true, "harness: the first lease must be granted");
      const second = acquireWriteLease(dir, "beta", b);
      assert.equal(second.ok, false, `two writers were leased one directory: ${a} and ${b}`);
      assert.equal(second.code, "path-conflict");
    }));
  }

  test("POSITIVE: disjoint prefixes are both leased", () => withFleet((dir) => {
    assert.equal(acquireWriteLease(dir, "alpha", "src").ok, true);
    assert.equal(acquireWriteLease(dir, "beta", "SRC2").ok, true);
  }));
});

// The worker must be installable by someone who is not the founder.
//
// For months the honest summary was "morning is unpublishable off this Mac", and
// it was read as a packaging problem. It was not. `npm pack` works — 103 files,
// 955 kB, prepack vendor check passing. The blocker was the NAME: `morning` on
// npm belongs to an unrelated maintainer since 2022, so `npm publish` under that
// name is impossible rather than merely undone. Distribution was "the founder
// emails you a tarball", and every audit of "can a stranger open the door"
// stopped here.
//
// Scoping it to a name the user owns costs one line and turns the helper's explicit
// dead end — `connect.sh:170`, "there is no installer to run yet" — into its
// existing PATH fallback, because the bin is still called `morning`.
//
// Verified on 2026-08-22, not assumed: packed, installed into a clean directory
// from the tarball, and `morning --version` and `morning doctor` both ran.

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

describe("a worker nobody can install is not a product", () => {
  test("the package name is one the founder can actually publish", () => {
    assert.match(pkg.name, /^@[a-z0-9-]+\//,
      `the package is called "${pkg.name}". The unscoped name on npm belongs to someone else, `
      + "so publishing under it is impossible — not undone, impossible. A scope the user owns is the fix.");
  });

  test("the package refuses to be published at all", () => {
    // REQUIREMENT REVERSED 2026-08-30, deliberately — read this before "fixing" it.
    //
    // This test used to assert `publishConfig.access === "public"`, so that a
    // scoped package would not default to restricted. That was written when
    // publishing was the goal. It is not the goal. The README says "Nothing is
    // published to any registry", and a registry publish is a founder decision
    // that has not been taken — the Apache-2.0 decision of 2026-10-24 opened
    // the SOURCE, not an npm account. The manifest was the one place that disagreed — and it was
    // the place npm actually reads, which is the only place the disagreement
    // could ever have been executed.
    //
    // So the assertion is inverted AND strengthened: not "publishing works",
    // but "publishing cannot happen". `private: true` makes npm refuse
    // `publish` outright while leaving `npm pack` — the real shipping path,
    // which bundles stwin inside the tarball — completely unaffected.
    //
    // Everything else in this file still holds and still matters: the scoped
    // NAME remains correct and the `bin` is still `morning`, so the day the
    // founder decides to publish, one line reverses this and nothing else has
    // to move.
    assert.equal(pkg.private, true,
      "a package with no `private` flag is one `npm publish` away from a registry");
    assert.equal(pkg.publishConfig, undefined,
      "publishConfig configures a publish that must never happen — its presence would say otherwise");
  });

  test("the command is still called morning", () => {
    // The whole point of scoping rather than renaming: `npm i -g @scope/morning`
    // must still put `morning` on PATH, because that is what the macOS helper
    // looks for (helpers/macos/connect.sh) and what every document tells them to run.
    assert.ok(pkg.bin?.morning,
      "the bin is no longer called `morning`; the helper's PATH fallback and every "
      + "instruction in the docs would break, which is a worse door than the one this opens");
  });

  test("the tarball still carries the runtime it vendors", () => {
    // `stwin` ships inside this package. If `files` stops carrying vendor/, the
    // install succeeds and the first mission fails at require time, on a
    // stranger's machine, where nobody can debug it.
    assert.ok((pkg.files || []).includes("vendor/"),
      "vendor/ is not in files; the shipped runtime would not reach an installed copy");
    assert.match(String(pkg.dependencies?.stwin || ""), /vendor\/stwin-.*\.tgz$/,
      "stwin no longer resolves from the vendored tarball, so an install off this machine has no runtime");
  });
});

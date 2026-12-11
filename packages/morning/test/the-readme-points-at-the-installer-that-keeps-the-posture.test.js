// The README used to send readers to a divergent workspace shell script
// (scripts/install-morning-watch-launchd.sh) that rendered its own launchd
// plist with NO repo lock key and NO same-uid posture env. A worker installed
// that way claims real missions and abandons every one on the ledger-key
// EACCES — the exact 3am failure the guard test
// an-installed-worker-keeps-the-posture-that-works.test.js pins in the
// installer itself. This file pins the DOCS: the README must point at the one
// true installer, carrying the posture, and at nothing else.
//
// It also pins the license fields to the LICENSE file. Until 2026-10-24
// morning was closed source (UNLICENSED), and package-lock.json once said
// Apache-2.0 while the LICENSE said otherwise — metadata that contradicts the
// LICENSE file is how a license gets inferred by mistake. Founder decision
// 2026-10-24: morning is Apache-2.0, with a NOTICE naming SessionTwin and the
// copyright holder. The pin now runs the other way and is checked against the
// LICENSE text itself, not only against package.json. Founder decision
// 2026-11-30 (project decision record): morning, the office's
// worker, is AGPL-3.0-only; the stwin it bundles stays Apache-2.0.
//
// stwin itself has been open source since stwin c66d8af (2026-10-20, "W2.2
// License flip") made it Apache-2.0 with a NOTICE, and the lockfile's stwin
// entry is copied by npm from the vendored tarball's own package.json. So the
// pin is per entry, against the file each entry describes: morning's own entry
// must say what morning's package.json says, and that must be AGPL-3.0-only; the
// stwin entry must say what the INSTALLED vendored stwin says, whatever that
// is; and no other entry may claim a licence at all. Measured 2026-10-24: the
// old whole-file "no Apache-2.0 anywhere" went red on the re-vendored runtime
// (bf0809d), which is exactly right about stwin and says nothing wrong about
// morning.

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const readme = readFileSync(join(ROOT, "README.md"), "utf8");
const lock = readFileSync(join(ROOT, "package-lock.json"), "utf8");

describe("the readme points at the installer that keeps the posture", () => {
  test("the always-on instructions carry the same-uid posture into the one true installer", () => {
    // Exactly as docs/EVIDENCE-LOOP-CLOSED-2026-08-21.md records the re-arm
    // command: both posture vars on the same invocation of `morning watch
    // install --repo`. Permission and selection travel together.
    assert.match(
      readme,
      /STWIN_ALLOW_SAME_UID_PARTICIPANT=1 STWIN_PARTICIPANT_SAME_UID=1[\s\S]{0,80}morning watch install --repo/,
      "README must show the posture-carrying `morning watch install --repo` command",
    );
  });

  test("no reader is sent to the old divergent shell installer", () => {
    assert.doesNotMatch(
      readme,
      /install-morning-watch-launchd/,
      "the workspace shell script rendered a posture-less plist; the README must not point at it",
    );
    // The one true label is dotted and repo-keyed: ai.sessiontwin.morning.watch.<repoLockKey>.
    // The old divergent label was hyphenated and un-keyed.
    assert.doesNotMatch(
      readme,
      /ai\.sessiontwin\.morning-watch/,
      "the old un-keyed label ai.sessiontwin.morning-watch must not be documented as a thing to install",
    );
    assert.match(readme, /ai\.sessiontwin\.morning\.watch\.<repoLockKey>/);
  });

  test("the LICENSE, the NOTICE, package.json and the lockfile all say AGPL-3.0-only", () => {
    const pkgs = JSON.parse(lock).packages || {};
    const own = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    const license = readFileSync(join(ROOT, "LICENSE"), "utf8");
    assert.match(license, /^\s*GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3, 19 November 2007/, "LICENSE is not the GNU AGPL v3");
    assert.match(license, /13\. Remote Network Interaction; Use with the GNU General Public License\./, "LICENSE lacks the AGPL's section 13");
    assert.doesNotMatch(license, /PROPR[I]ETARY|All rights reserved/i, "LICENSE still carries the closed-license notice");
    const notice = readFileSync(join(ROOT, "NOTICE"), "utf8");
    // Decided 2026-11-17 (founder): the copyright line is the project's name.
    assert.match(notice, /^SessionTwin\nCopyright 2026 SessionTwin\n/, "NOTICE does not open with the decided attribution");
    assert.ok(own.files.includes("NOTICE"), "NOTICE is not in package.json files, so the tarball would ship without it");
    assert.equal(own.license, "AGPL-3.0-only", "morning's package.json must say what its LICENSE says");
    assert.match(notice, /GNU Affero General Public License/, "NOTICE does not name morning's licence");
    assert.ok(pkgs[""], "HARNESS: package-lock.json has no root entry to read morning's licence from");
    assert.equal(pkgs[""].license, own.license, "the lockfile's root entry must say what package.json says");
    assert.doesNotMatch(readme, /propr[i]etary/i, "the README still uses the closed-license word");

    const stwinJson = join(ROOT, "node_modules", "stwin", "package.json");
    assert.ok(existsSync(stwinJson), `HARNESS: no installed stwin at ${stwinJson} — run npm ci`);
    const stwinLicense = JSON.parse(readFileSync(stwinJson, "utf8")).license;
    assert.ok(typeof stwinLicense === "string" && stwinLicense, "the installed stwin declares no licence");
    assert.ok(pkgs["node_modules/stwin"], "HARNESS: package-lock.json has no node_modules/stwin entry");
    assert.equal(
      pkgs["node_modules/stwin"].license,
      stwinLicense,
      "the lockfile's stwin licence is not the licence the vendored stwin declares",
    );

    const others = Object.entries(pkgs).filter(([k, v]) => k !== "" && k !== "node_modules/stwin" && v?.license);
    assert.deepEqual(others.map(([k, v]) => `${k}: ${v.license}`), [], "a lockfile entry claims a licence nothing here vendors");
  });
});

/**
 * Every package declares the licence of the directory it lives in.
 *
 * THE DEFECT (found 2026-09-06). `mcp/package.json` declared
 * `"license": "Apache-2.0"` — a permissive open-source grant — over 23 tracked
 * files, inside a repository whose LICENSE then read as a closed,
 * all-rights-reserved licence and whose root package.json said
 * `"license": "UNLICENSED"`. There is no mcp/LICENSE.
 *
 * 2026-10-24: the founder released this repository under Apache-2.0, one
 * licence for all of it. 2026-11-30 (project decision record,
 * founder): two licences, by directory. The Company OS — the root, mcp/ and
 * packages/morning — is AGPL-3.0-only; packages/stwin (the runtime and the
 * sessiontwin-verify plugin) and plugins/workforce stay Apache-2.0. The defect
 * class did not change: a `license` field that disagrees with the LICENSE file
 * a recipient actually gets. So the rule is now "the field says what the
 * nearest LICENSE file grants", which is the old rule wherever one LICENSE
 * covers everything, and the right one where a package carries its own.
 *
 * DERIVED, NOT LISTED. Every package.json and every .claude-plugin/plugin.json
 * in the tree is graded, so a new sub-package is graded the day it lands, and
 * which licence it owes is read from the LICENSE file nearest above it — not
 * from a list of folders here. Two rules, and neither needs an exemption list:
 *
 *   1. A `license` field, wherever it appears, must be the SPDX id of the
 *      nearest LICENSE file at or above its directory. A LICENSE whose text is
 *      neither licence this repository uses is itself a failure: the test does
 *      not guess. Eight package.json files under test/verifier-fixtures/ declare
 *      none — inputs to the verifier suite; silence is not a false grant.
 *   2. A package that declares `bin` is distributable — it installs a command
 *      onto someone's PATH — so it must declare a licence. That is what makes
 *      rule 1 un-satisfiable by deleting the field.
 *
 * The second test pins the split itself, so that moving a LICENSE file (which
 * would silently move every package under it) is a red test, not a relicence.
 * The walk asserts what it found, too: a walker that quietly stops finding
 * sub-packages must not read as agreement.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = new Set(["node_modules", ".git", "dist", ".claude", "legacy", "supabase/.temp"]);

function manifests(dir = ROOT, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") && entry.name !== ".github" && entry.name !== ".claude-plugin") continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP.has(entry.name)) continue;
      manifests(abs, found);
    } else if (entry.name === "package.json" || (entry.name === "plugin.json" && dir.endsWith(`${sep}.claude-plugin`))) {
      found.push(relative(ROOT, abs));
    }
  }
  return found;
}

// The SPDX id a LICENSE text grants, read from the text itself.
function spdxOf(text) {
  if (/^\s*Apache License\s+Version 2\.0, January 2004/.test(text)
    && /TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/.test(text)) return "Apache-2.0";
  if (/^\s*GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3, 19 November 2007/.test(text)
    && /13\. Remote Network Interaction; Use with the GNU General Public License\./.test(text)) return "AGPL-3.0-only";
  return null;
}

// The nearest LICENSE at or above `relDir` (a manifest inside .claude-plugin/
// belongs to the directory that holds .claude-plugin/).
function nearestLicense(relFile) {
  let d = dirname(relFile);
  if (d.endsWith(".claude-plugin")) d = dirname(d);
  for (;;) {
    const p = join(ROOT, d, "LICENSE");
    if (existsSync(p)) return { path: relative(ROOT, p), spdx: spdxOf(readFileSync(p, "utf8")) };
    if (d === "." || d === "") return null;
    d = dirname(d);
  }
}

test("every package declares the licence of the LICENSE file nearest above it", () => {
  const files = manifests();
  assert.ok(files.includes("package.json"), "the walk did not even find the root package.json — it is grading nothing");
  for (const must of ["mcp/package.json", "packages/stwin/package.json", "packages/stwin/plugin/.claude-plugin/plugin.json"]) {
    assert.ok(files.includes(must), `the walk did not find ${must}. If the layout really changed, re-derive what this grades rather than leaving a green walk over fewer files.`);
  }

  let graded = 0;
  for (const f of files) {
    const pkg = JSON.parse(readFileSync(join(ROOT, f), "utf8"));
    const lic = nearestLicense(f);
    assert.ok(lic, `${f}: no LICENSE file at or above it`);
    assert.ok(lic.spdx, `${lic.path} is neither the Apache License 2.0 nor the GNU AGPL v3 text, so ${f}'s licence cannot be read from it`);
    if (pkg.bin) {
      assert.ok(
        pkg.license,
        `${f} declares a \`bin\` — it installs a command on someone's machine — and declares no licence. ` +
          `The LICENSE that covers it (${lic.path}) is ${lic.spdx}.`,
      );
    }
    if (pkg.license === undefined) continue;
    graded++;
    assert.equal(
      pkg.license,
      lic.spdx,
      `${f} declares "${pkg.license}", but the LICENSE that covers it (${lic.path}) is ${lic.spdx}. ` +
        "A package's licence field is the licence a recipient of that package actually reads; " +
        "it must be the licence of the file that ships with it.",
    );
  }
  assert.ok(graded >= 5, `only ${graded} manifests declared a licence at all — this test is grading almost nothing`);
});

/* THE SPLIT, AND THE FIELD AND THE FILE SAY THE SAME LICENCE.
 *
 * The test above makes every package agree with its nearest LICENSE. It cannot
 * see a LICENSE file that moved: deleting packages/stwin/LICENSE would quietly
 * put stwin under the root's AGPL, and its package.json would then be the only
 * red line, inviting the wrong fix. So the split decided on 2026-11-30 is read
 * here from disk: the root and packages/morning are the AGPL v3 text, the two
 * Apache parts carry the Apache text, the root field says AGPL-3.0-only, and
 * NOTICE names the holder and both licences. Watched refusing while written:
 * with the root LICENSE set back to the Apache text this goes red on the first
 * assertion; with packages/stwin/LICENSE deleted, on the stwin line. */
test("the office is AGPL-3.0-only, stwin and workforce are Apache-2.0, and NOTICE says so", () => {
  const parts = [
    ["LICENSE", "AGPL-3.0-only"],
    ["packages/morning/LICENSE", "AGPL-3.0-only"],
    ["packages/stwin/LICENSE", "Apache-2.0"],
    ["plugins/workforce/LICENSE", "Apache-2.0"],
  ];
  for (const [rel, want] of parts) {
    const p = join(ROOT, rel);
    assert.ok(existsSync(p), `${rel} is missing — without it that part reads as the licence above it`);
    const text = readFileSync(p, "utf8");
    assert.ok(text.length > 1000, `${rel} is nearly empty — there is no licence text to agree with`);
    assert.equal(spdxOf(text), want, `${rel} is not the ${want} text`);
    assert.doesNotMatch(text, /PROPRIETARY AND CONFIDENTIAL/i, `${rel} still carries closed-licence wording`);
  }
  const field = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).license;
  assert.equal(field, "AGPL-3.0-only", `the root package.json declares "${field}"; the Company OS is released under AGPL-3.0-only`);
  assert.ok(existsSync(join(ROOT, "NOTICE")), "the NOTICE file is missing");
  const notice = readFileSync(join(ROOT, "NOTICE"), "utf8");
  assert.match(notice, /^Session Twin\n/, "NOTICE does not open with the product name");
  assert.match(notice, /Copyright 2026 Session Twin$/m, "NOTICE does not name the copyright holder");
  assert.match(notice, /GNU Affero General Public License/, "NOTICE does not name the AGPL, the root's licence");
  assert.match(notice, /Apache License, Version 2\.0/, "NOTICE does not name the Apache licence of packages/stwin and plugins/workforce");
});

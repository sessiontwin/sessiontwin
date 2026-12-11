// A stranger who opens the repository looks for three files before a first
// pull request: how to contribute, the code of conduct, and where to report a
// vulnerability. On 2026-10-29 the publish dry run found the first two missing
// from this tree (docs/open-source/PUBLISH-DRY-RUN-2026-10-29.md in the
// workspace). These guards are parity checks, not pins on sentences:
//
//   · CONTRIBUTING.md's shell commands are scripts package.json really has, so
//     the file cannot keep telling people to run a script that was renamed;
//   · the code of conduct adopts the Contributor Covenant 2.1 by its address
//     (the text is not restated here, so it cannot drift from the original),
//     and its contact is SECURITY.md's contact: both the SECURITY_CONTACT
//     placeholder, both the same address once the publish pipeline has filled
//     them, or (in the monorepo, since 2026-10-30) both the same pointer to the
//     security contact named in the SECURITY.md at the repository's root. A
//     conduct report must not go to a different inbox from the one the project
//     answers;
//   · every relative link in both files resolves, and the README links both.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => {
  assert.ok(existsSync(join(ROOT, f)), `${f} is missing from this tree`);
  return readFileSync(join(ROOT, f), "utf8");
};
const COVENANT = "https://www.contributor-covenant.org/version/2/1/code_of_conduct/";
// The placeholder before publish.sh fills it, the address it was filled with,
// or the pointer to the contact the monorepo's root SECURITY.md names. Matched
// on whitespace-normalised text, so a line wrap is not a different contact.
const CONTACT = /\{\{SECURITY_CONTACT\}\}|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|the security contact named in the SECURITY\.md at the root of this repository/i;
const flat = (s) => s.replace(/\s+/g, " ");

function relativeLinks(md) {
  return [...md.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((l) => !/^(?:[a-z]+:|#)/i.test(l));
}

test("CONTRIBUTING.md tells a contributor to run scripts this package really has", () => {
  const md = read("CONTRIBUTING.md");
  const scripts = JSON.parse(read("package.json")).scripts || {};
  const named = [...md.matchAll(/^\s*npm (?:run ([\w:-]+)|(test))\b/gm)].map((m) => m[1] || m[2]);
  assert.ok(named.includes("test"), "CONTRIBUTING.md does not say how to run the suite (`npm test`)");
  const missing = named.filter((s) => !(s in scripts));
  assert.deepEqual(missing, [], `CONTRIBUTING.md names npm scripts package.json does not have: ${missing.join(", ")}`);
  assert.match(md, /\]\(CLAUDE\.md\)/, "CONTRIBUTING.md does not point to the rules in CLAUDE.md");
  assert.match(md.replace(/\s+/g, " "), /Apache-2\.0/, "CONTRIBUTING.md does not say under which licence a contribution comes in");
  assert.match(read("LICENSE"), /Apache License\s+Version 2\.0/, "the licence CONTRIBUTING.md names is not the LICENSE file's");
});

test("the code of conduct adopts the Contributor Covenant 2.1 by reference, with SECURITY.md's contact", () => {
  const md = read("CODE_OF_CONDUCT.md");
  assert.ok(md.includes(COVENANT), `CODE_OF_CONDUCT.md does not link ${COVENANT}`);
  assert.match(md, /Contributor Covenant,? version 2\.1/i, "CODE_OF_CONDUCT.md does not name the version it adopts");
  const conduct = CONTACT.exec(flat(md));
  const security = CONTACT.exec(flat(read("SECURITY.md")));
  assert.ok(conduct, "CODE_OF_CONDUCT.md names no contact for a report");
  assert.ok(security, "HARNESS: SECURITY.md names no contact, so there is nothing to compare with");
  assert.equal(conduct[0], security[0], "conduct reports and security reports go to different contacts");
});

test("both files' links resolve, and the README links both", () => {
  for (const f of ["CONTRIBUTING.md", "CODE_OF_CONDUCT.md"]) {
    const bad = relativeLinks(read(f)).filter((l) => l.startsWith("../") || l.startsWith("/")
      || !existsSync(join(ROOT, l.split("#")[0])));
    assert.deepEqual(bad, [], `${f} links that a clone of this repository cannot follow: ${bad.join(", ")}`);
  }
  const readme = relativeLinks(read("README.md")).map((l) => l.split("#")[0]);
  for (const f of ["CONTRIBUTING.md", "CODE_OF_CONDUCT.md"]) {
    assert.ok(readme.includes(f), `the README does not link ${f}`);
  }
});

// The code of conduct adopts the Contributor Covenant 2.1 by its address. It
// does not restate the text: a copy typed from memory drifts from the original,
// and nobody would notice. CONTRIBUTING.md points to it. (Added 2026-10-29: the
// publish dry run found no code of conduct in any of the four repositories.)
//
// Its contact is SECURITY.md's contact (2026-10-30). It was the SECURITY_CONTACT
// placeholder, which the publish pipeline fills from its own setting, while this
// repository's SECURITY.md names its address outright: the built tree sent
// conduct reports to one inbox and security reports to another. The guard is a
// parity check, as in the Company OS and stwin: conduct reports go where
// SECURITY.md's "## Reporting" sends security reports.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const COC = join(ROOT, ".github", "CODE_OF_CONDUCT.md");
const CONTRIBUTING = join(ROOT, ".github", "CONTRIBUTING.md");
const COVENANT = "https://www.contributor-covenant.org/version/2/1/code_of_conduct/";

test("the code of conduct adopts the Contributor Covenant 2.1 by reference and names a contact", () => {
  assert.ok(existsSync(COC), ".github/CODE_OF_CONDUCT.md is missing");
  const md = readFileSync(COC, "utf8");
  assert.ok(md.includes(COVENANT), `the code of conduct does not link ${COVENANT}`);
  assert.match(md, /Contributor Covenant,? version 2\.1/i, "the code of conduct does not name the version it adopts");
  assert.match(md, /\{\{SECURITY_CONTACT\}\}|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/, "the code of conduct names no contact for a report");
  assert.doesNotMatch(md.replace(/\s+/g, " "), /we as members, contributors, and leaders pledge/i,
    "the Covenant's text is restated here; adopt it by reference instead");
});

test("CONTRIBUTING.md points to the code of conduct, by a link that resolves", () => {
  const md = readFileSync(CONTRIBUTING, "utf8");
  const link = /\]\((CODE_OF_CONDUCT\.md)\)/.exec(md);
  assert.ok(link, ".github/CONTRIBUTING.md does not link CODE_OF_CONDUCT.md");
  assert.ok(existsSync(join(dirname(CONTRIBUTING), link[1])), "the link from CONTRIBUTING.md does not resolve");
});

/** The contact a "## Reporting" section names: an address, the placeholder, or null. */
export function reportingContact(md) {
  const at = String(md).search(/^## Reporting\b/m);
  if (at < 0) return null;
  const rest = String(md).slice(at + 3);
  const end = rest.search(/^## /m);
  const section = end < 0 ? rest : rest.slice(0, end);
  const m = /\{\{SECURITY_CONTACT\}\}|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(section);
  return m ? m[0] : null;
}

test("conduct reports go to the contact SECURITY.md names under Reporting", () => {
  const security = reportingContact(readFileSync(join(ROOT, "SECURITY.md"), "utf8"));
  const conduct = reportingContact(readFileSync(COC, "utf8"));
  assert.ok(security, "HARNESS: SECURITY.md names no contact under ## Reporting, so there is nothing to compare with");
  assert.ok(conduct, "CODE_OF_CONDUCT.md names no contact under ## Reporting");
  assert.equal(conduct, security, "conduct reports and security reports go to different contacts");
});

test("the parity check reads the Reporting section, not the formatting", () => {
  const sec = "# Security\n\n## Reporting\n\n**security@example.org**\n\n## Other\n\nother@example.org\n";
  assert.equal(reportingContact(sec), "security@example.org");
  assert.equal(reportingContact("# C\n\n## Reporting\n\nReport it to\n*security@example.org*.\n"), "security@example.org");
  assert.equal(reportingContact("# C\n\nWrite to other@example.org.\n\n## Reporting\n\nNobody yet.\n"), null,
    "an address outside ## Reporting was taken for the contact");
  assert.equal(reportingContact("# C\n\nno sections\n"), null);
});

// No plugin this repository ships claims to be "every role of a $100M company".
//
// The founder's decision of 2026-10-29 (focus decision 3) cut that sentence:
// nothing measured supports it. The guard that enforced it read the plugin
// copy the one-repository move of 2026-10-31 retired — so after the move it
// guarded a file that no longer ships, and the manifests that DO ship (this
// repository's root marketplace, plugins/workforce, packages/morning and its
// employees plugin) said "$100M" again, green. A check that ceased to exist
// (CLAUDE.md rule 11), found 2026-11-21.
//
// So this guard does not name its files: it asks git for every tracked
// `.claude-plugin/*.json` and every plugin README, so a new plugin is read the
// day it is added. Read as prose (emphasis, ticks and line wraps removed) so a
// reformat is the same claim (rule 9).
//
// The distinguishing observable: the list of files carrying the claim. Healthy:
// empty, over a non-empty set of manifests. Broken: a path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export function prose(t) {
  return String(t ?? "").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
}
export function claimsHundredMillionCompany(t) {
  return /\$?100\s*m(?:illion)?[\s-]+(?:dollar[\s-]+)?company/i.test(prose(t));
}

function shipped() {
  const all = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);
  const manifests = all.filter((p) => /(^|\/)\.claude-plugin\/[^/]+\.json$/.test(p));
  const readmes = all.filter((p) => {
    const dir = p.replace(/\/?README\.md$/, "");
    return /(^|\/)README\.md$/.test(p) && manifests.some((m) => m.startsWith(dir ? `${dir}/.claude-plugin/` : ".claude-plugin/"));
  });
  return { manifests, readmes };
}

test("harness sanity: the guard reads the manifests that ship, and catches the claim however it is spelled", () => {
  const { manifests, readmes } = shipped();
  for (const p of [".claude-plugin/marketplace.json", "plugins/workforce/.claude-plugin/plugin.json",
    "packages/stwin/plugin/.claude-plugin/plugin.json"]) {
    assert.ok(manifests.includes(p), `harness failure: ${p} is not among the manifests read — this file would be guarding nothing`);
  }
  assert.ok(readmes.length >= 2, `harness failure: only ${readmes.length} plugin README(s) found`);
  for (const planted of ["Every role of a $100M company", "every role of a **$100 M**\n company",
    "a 100 million dollar company", "a $100M-company roster"]) {
    assert.equal(claimsHundredMillionCompany(planted), true, `the pattern misses: ${JSON.stringify(planted)}`);
  }
  assert.equal(claimsHundredMillionCompany("costs $100 per month for a company of 5"), false,
    "a price is not the claim — a false positive would make this guard noise");
});

test("no shipped plugin manifest or plugin README claims a $100M company", () => {
  const { manifests, readmes } = shipped();
  const carrying = [...manifests, ...readmes].filter((p) => claimsHundredMillionCompany(readFileSync(join(ROOT, p), "utf8")));
  assert.deepEqual(carrying, [], "the 2026-10-29 decision cut this sentence; nothing measured supports it");
});

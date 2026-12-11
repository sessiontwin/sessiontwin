// SECURITY.md told a reporter that a confirmed finding "is recorded in
// `FINDINGS.md`" — a file tools/release/public-tree.manifest.json drops from
// the public tree (D7). In the private tree the pointer resolved, so nothing
// noticed; in the tree a reporter actually reads, it led nowhere.
//
// The guard: every relative path SECURITY.md names exists in this repository
// AND is not removed by the release drop list. Both halves are needed — the
// FINDINGS.md pointer passed the first and failed only the second.
//
// What makes this stop being a check (CLAUDE.md rule 11): an extractor that
// reads nothing, or an empty drop list. Both are asserted, not assumed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { loadManifest, underPath } from "../tools/release/leak-scan.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SECURITY = readFileSync(join(ROOT, "SECURITY.md"), "utf8");
const manifest = loadManifest();
const DROPPED = [...manifest.drop, ...manifest.pendingDrop].map((d) => d.path);

const EXT = /\.(md|js|mjs|cjs|json|jsonl|sh|ya?ml|txt)$/i;

/** Relative repo paths a markdown document names: link targets, backticked paths, bare file names. */
export function pathsNamed(md) {
  const out = new Set();
  const body = md.replace(/```[\s\S]*?```/g, " ");
  for (const m of body.matchAll(/\]\(\s*<?([^)\s>]+)>?\s*\)/g)) out.add(m[1]);
  for (const m of body.matchAll(/`([^`\s]+)`/g)) if (m[1].includes("/") || EXT.test(m[1])) out.add(m[1]);
  // A bare name with no backticks or link, e.g. "recorded in FINDINGS.md".
  for (const m of body.matchAll(/(?<![\w/.~:-])((?:[\w.-]+\/)*[\w-]+\.(?:md|js|mjs|cjs|json|jsonl|sh|ya?ml|txt))\b/gi)) out.add(m[1]);
  return [...out]
    .filter((p) => !/^(?:[a-z][a-z0-9+.-]*:|#|~|\/|\$)/i.test(p))
    .map((p) => posix.normalize(p.replace(/[#?].*$/, "")))
    .filter((p) => p && p !== ".");
}

/** The paths in `md` a reader of the public tree could not follow, each with the reason. */
export function unshippedPaths(md) {
  const bad = [];
  for (const p of pathsNamed(md)) {
    const dropped = DROPPED.find((d) => underPath(p, d) || underPath(p.replace(/\/?$/, "/"), d));
    if (dropped) bad.push(`${p}: on the public-tree drop list (${dropped})`);
    else if (!existsSync(join(ROOT, p))) bad.push(`${p}: no such path in this repository`);
  }
  return bad;
}

test("every relative path SECURITY.md names exists and ships in the public tree", () => {
  const named = pathsNamed(SECURITY);
  assert.ok(named.length >= 3, `the extractor found only ${named.length} paths in SECURITY.md (${named.join(", ")}) — it is reading nothing, so this is not a check`);
  assert.ok(DROPPED.length > 0, "the drop list is empty — this guard would check existence only, which FINDINGS.md passed");
  assert.deepEqual(unshippedPaths(SECURITY), []);
});

test("the FINDINGS.md pointer, planted back in any spelling, is refused", () => {
  assert.ok(DROPPED.includes("FINDINGS.md"), "FINDINGS.md is no longer dropped; these plants no longer prove the drop-list half");
  for (const line of [
    "1. It is recorded in `FINDINGS.md` with its reproduction.", // the original line
    "1. It is recorded in FINDINGS.md with its reproduction.",
    "1. It is recorded in [the findings log](./FINDINGS.md#open).",
    "1. It is recorded under [docs](docs/NO-SUCH-FINDING.md).",
  ]) {
    assert.notDeepEqual(unshippedPaths(`${SECURITY}\n${line}\n`), [], `not refused: ${line}`);
  }
});

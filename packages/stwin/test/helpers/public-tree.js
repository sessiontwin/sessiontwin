// When may a test skip because a file it reads is absent?
//
// Only in a built public tree, and only for a file that tree drops on purpose.
// tools/release/public-tree.mjs removes every path on the manifest's drop list
// from a `git archive` copy (W1.8, W2.4). A test that reads one of those files
// (STATE.md, NEXT.md, observed/cursor.json, ...) has nothing to read there, and
// failing would blame the product for a release decision.
//
// The hazard is the other direction (CLAUDE.md rule 11): "skip when absent" is a
// check that ceases to exist the day someone deletes the file in the private
// repository. So absence alone never skips. A skip needs all three:
//
//   1. the file is absent,
//   2. the manifest's drop list names it (exactly, or under a dropped directory),
//   3. EVERY drop-list path is absent, i.e. the drop list was actually applied
//      to this tree. The private repository always carries
//      tools/release/private-patterns.json, which is on the drop list, so there
//      condition 3 is false and a missing file fails as it always did.
//
// Anything else, including an unreadable or missing manifest, returns null and
// the caller reads the file and fails loudly.
//
// The reason string starts with NOT_MEASURED and names the file, so the TAP
// line for the skip says which guard did not run and why.

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const MANIFEST_REL = "tools/release/public-tree.manifest.json";

function under(rel, p) {
  return p.endsWith("/") ? rel === p.slice(0, -1) || rel.startsWith(p) : rel === p;
}

/**
 * @param {string} rel  repo-relative path, forward slashes
 * @param {string} [root]  tree to look in (default: this checkout)
 * @returns {string|null}  a NOT_MEASURED skip reason, or null when the test must run
 */
export function droppedFromPublicTree(rel, root = REPO_ROOT) {
  if (existsSync(join(root, ...rel.split("/")))) return null;
  let drop;
  try {
    drop = JSON.parse(readFileSync(join(root, ...MANIFEST_REL.split("/")), "utf8")).drop;
  } catch { return null; }
  if (!Array.isArray(drop) || drop.length === 0) return null;
  const entry = drop.find((d) => d && typeof d.path === "string" && under(rel, d.path));
  if (!entry) return null;
  const present = drop.filter((d) => d && typeof d.path === "string"
    && existsSync(join(root, ...d.path.replace(/\/$/, "").split("/"))));
  if (present.length) return null;
  const why = entry.decision ? `decision ${entry.decision}` : "the release drop list";
  return `NOT_MEASURED: ${rel} is not in this tree — ${MANIFEST_REL} drops it from the public tree (${why}). `
    + "This guard runs in the private repository, where the file is present.";
}

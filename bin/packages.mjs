/**
 * Where this repository keeps the code that used to be its sibling checkouts.
 *
 * Until 2026-10-30 the worker (morning) and the runtime (stwin) were separate
 * repositories, checked out BESIDE this one as ../morning and ../stwin, and
 * about seventy lookups here spelled that layout by hand. The founder's
 * decision of 2026-10-30 made them one repository: morning lives at
 * packages/morning, stwin at packages/stwin, and the Workforce plugin at
 * plugins/workforce, each imported with its history.
 *
 * Every lookup of a package's directory goes through `packageDir`, so the
 * layout is written down once. A package that is not on disk is no longer an
 * optional sibling: it is part of this checkout, so a caller that needs it and
 * does not find it says HARNESS (`requirePackage`) rather than skipping.
 *
 * Static `import` statements cannot call a function; the two that reach into
 * morning (scripts/local-plane/materialize.mjs, test/harness/repeatability/
 * participant.js) spell `packages/morning/...` relatively, and
 * test/every-import-resolves.test.js proves they resolve.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root: `bin/..`. */
export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Each package, by the name the old sibling checkout had, and its path from the repository root. */
export const PACKAGE_LAYOUT = Object.freeze({
  morning: Object.freeze(["packages", "morning"]),
  stwin: Object.freeze(["packages", "stwin"]),
  workforce: Object.freeze(["plugins", "workforce"]),
});

/** The directory of package `name` under `root` (default: this checkout). Throws on a name nobody laid out. */
export function packageDir(name, root = REPO_ROOT) {
  const rel = PACKAGE_LAYOUT[name];
  if (!rel) throw new Error(`HARNESS: no package named ${JSON.stringify(name)} in this repository (bin/packages.mjs PACKAGE_LAYOUT)`);
  return join(root, ...rel);
}

/** `packageDir(name)/<segments…>` in this checkout. */
export function packagePath(name, ...segments) {
  return join(packageDir(name), ...segments);
}

/** `packagePath`, or a thrown HARNESS error naming the path: a package of this repository that is not on disk is a broken checkout, never a skip. */
export function requirePackage(name, ...segments) {
  const p = packagePath(name, ...segments);
  if (!existsSync(p)) {
    throw new Error(`HARNESS: ${[...PACKAGE_LAYOUT[name], ...segments].join("/")} is not in this checkout (${p}). `
      + "It is part of this repository since 2026-10-30 (bin/packages.mjs); a checkout without it is incomplete.");
  }
  return p;
}

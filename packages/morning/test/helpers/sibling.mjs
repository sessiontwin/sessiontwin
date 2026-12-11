/**
 * The sibling `sessiontwin/` checkout, found one way and missed one way (debt T10).
 *
 * Nine morning suites read the plane's own source beside this package: its
 * claim rules, its plan limits, its scan bounds, its key format, its helper
 * script. They used to handle a missing sibling four different ways: pass
 * vacuously, skip, fail with a HARNESS message, or die on a raw ENOENT. A suite
 * that binds morning to the plane and quietly excuses itself when the plane is
 * not there is a failed measurement printing as a clean one, so there is now
 * one policy and it is loud: `siblingPath` throws a HARNESS error naming every
 * place it looked, and every suite that needs the sibling calls it inside a
 * test or hook body, never while the file is being collected.
 *
 * ONE REPOSITORY SINCE 2026-10-30. morning is `packages/morning` inside the
 * sessiontwin repository, so "the sessiontwin checkout" is that repository's
 * root, two levels up — the one place it is looked for. The two side-by-side
 * layouts searched before (`<root>/{morning,sessiontwin}` and one nested a
 * level deeper) are gone with the separate repositories; a morning that is not
 * inside the monorepo (the old repository, kept as an archive) finds no
 * sibling and fails HARNESS, or skips by declaration (below).
 *
 * The `stwin/` source follows the same policy through `stwinPath`: it is
 * `packages/stwin`, which is `../stwin` from here in the monorepo exactly as it
 * was beside the old checkout.
 *
 * DECLARED ABSENCE. The CI checks out morning alone (its siblings are private
 * repositories, and a verdict that needs a secret to exist is no verdict when
 * the secret is missing — .github/workflows/ci.yml). That run sets
 * MORNING_TEST_SIBLINGS=absent, and a test that reads a sibling file passes
 * `siblingSkip(...)` / `stwinSkip(...)` as its `skip` option. The skip happens
 * only when BOTH hold: the absence was declared, and the file is really not
 * there. Undeclared absence still fails HARNESS, a present sibling is still
 * read, and any other value of the variable is refused — a check that turns
 * into a skip on a typo is a check that ceased to exist.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * What a run with no sibling checkout does instead (a clone of morning alone,
 * as CI runs it). Named in every HARNESS message, so the refusal carries its fix.
 */
const DECLARE_ABSENT_HINT = "No sibling checkouts on this machine (a clone of morning alone)? Declare it: "
  + "MORNING_TEST_SIBLINGS=absent npm test — the tests that read a sibling then skip, each naming the file, "
  + "and every other test still runs.";

/** This package's root: `test/helpers/../..`. */
export const MORNING_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Every place `siblingPath(...segments)` looks, in the order it looks. */
export function siblingCandidates(...segments) {
  // packages/morning/../.. — the root of the repository morning lives in.
  return [join(MORNING_ROOT, "..", "..", ...segments)];
}

/**
 * The absolute path of `sessiontwin/<segments…>`, or a thrown HARNESS error
 * that names the file and every candidate. Never null, never a skip.
 */
export function siblingPath(...segments) {
  const candidates = siblingCandidates(...segments);
  const hit = candidates.find((p) => existsSync(p));
  if (hit) return hit;
  throw new Error(
    `HARNESS: sessiontwin/${segments.join("/")} is not beside morning — looked in:\n  `
    + `${candidates.join("\n  ")}\n`
    + "This suite binds morning to the plane's own source. It fails rather than skips "
    + "when the sibling checkout is absent (test/helpers/sibling.mjs). "
    + DECLARE_ABSENT_HINT,
  );
}

/** Every place `stwinPath(...segments)` looks: packages/stwin, beside this package in the monorepo. */
export function stwinCandidates(...segments) {
  return [join(MORNING_ROOT, "..", "stwin", ...segments)];
}

/** The absolute path of `stwin/<segments…>`, or a thrown HARNESS error — `siblingPath`'s policy. */
export function stwinPath(...segments) {
  const candidates = stwinCandidates(...segments);
  const hit = candidates.find((p) => existsSync(p));
  if (hit) return hit;
  throw new Error(
    `HARNESS: stwin/${segments.join("/")} is not beside morning — looked in:\n  `
    + `${candidates.join("\n  ")}\n`
    + "This suite binds morning to the stwin source. It fails rather than skips "
    + "when the sibling checkout is absent (test/helpers/sibling.mjs). "
    + DECLARE_ABSENT_HINT,
  );
}

/** The variable that declares this run has no sibling checkouts, and its one accepted value. */
export const SIBLINGS_ENV = "MORNING_TEST_SIBLINGS";
const DECLARED_ABSENT = "absent";

/**
 * A `skip` option for a test that reads `label` (found at one of `candidates`):
 * a reason string only when the absence was declared AND no candidate exists;
 * `false` otherwise, so the test runs — and fails HARNESS if the file is not there.
 * Throws HARNESS on a value of MORNING_TEST_SIBLINGS this suite does not know.
 */
export function skipUnlessPresent(label, candidates, env = process.env) {
  const v = env[SIBLINGS_ENV];
  if (v !== undefined && v !== "" && v !== DECLARED_ABSENT) {
    throw new Error(
      `HARNESS: ${SIBLINGS_ENV}=${JSON.stringify(v)} is not a value this suite knows. `
      + `Unset it, or set it to "${DECLARED_ABSENT}" to declare the sibling checkouts absent (test/helpers/sibling.mjs).`,
    );
  }
  if (v !== DECLARED_ABSENT || candidates.some((p) => existsSync(p))) return false;
  return `needs ${label} beside morning, and this run declared the sibling checkouts absent `
    + `(${SIBLINGS_ENV}=${DECLARED_ABSENT}); looked in: ${candidates.join(", ")}`;
}

/** `skip` option for a test that reads `sessiontwin/<segments…>`. */
export function siblingSkip(...segments) {
  return skipUnlessPresent(`sessiontwin/${segments.join("/")}`, siblingCandidates(...segments));
}

/** `skip` option for a test that reads `stwin/<segments…>`. */
export function stwinSkip(...segments) {
  return skipUnlessPresent(`stwin/${segments.join("/")}`, stwinCandidates(...segments));
}

/** `import()` of a sibling module, through `siblingPath`'s one policy. */
export async function importSibling(...segments) {
  return import(pathToFileURL(siblingPath(...segments)).href);
}

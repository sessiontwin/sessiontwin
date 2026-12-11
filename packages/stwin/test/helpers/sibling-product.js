// Where a read-only row finds a sibling product's checkout.
//
// Beside a standalone stwin the products sit at `../<name>`. Since 2026-10-30
// stwin is also `packages/stwin` of the product's own repository (one
// repository), and there the product IS that repository's root, two levels
// up — while `../morning` (packages/morning) is still beside it. A row that
// looked only at `../<name>` skipped there as NOT_MEASURED with the product
// right above it: a suite measuring less in the layout it actually runs in.
//
// The product's name is the caller's; this file names none. The repository
// root is taken only when it really holds this checkout at packages/<this
// directory's name> and its package.json names `name` — anything else falls
// back to `../<name>`, which the caller probes and skips on, as before.
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export function siblingDir(root, name) {
  const beside = join(root, "..", name);
  if (existsSync(join(beside, "package.json"))) return beside;
  if (basename(dirname(root)) !== "packages") return beside;
  const top = join(root, "..", "..");
  try {
    if (realpathSync(join(top, "packages", basename(root))) !== realpathSync(root)) return beside;
    if (JSON.parse(readFileSync(join(top, "package.json"), "utf8")).name !== name) return beside;
  } catch {
    return beside;
  }
  return top;
}

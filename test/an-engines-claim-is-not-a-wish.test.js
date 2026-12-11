/**
 * AN ENGINES CLAIM IS NOT A WISH.
 *
 * This is the third time `engines.node` has stated something the suite could not
 * do, and the second time it shipped unnoticed. The pattern does not vary:
 *
 *   `>=18` — the first CI run failed 23 of 69 tests on Node 18 with
 *     `crypto is not defined`. The global landed unflagged in Node 19.
 *   `>=20` — measured 2026-08-20, four tests failed on Node 20 with
 *     `ERR_UNKNOWN_FILE_EXTENSION ".ts"`. They import the Supabase Edge modules
 *     under `supabase/functions/_shared/`, and stripping types from a `.ts`
 *     import is Node 22+. The four:
 *
 *         two-planes-do-not-drift-silently
 *         mission-cost-truth
 *         decisions-brain-options
 *         a-missing-question-is-not-a-precedent
 *
 * Both times the claim was believed because the only machine that ran the suite
 * satisfied it. The second time had a sharper edge: Actions billing lapsed on
 * 2026-08-12, no CI job started for eight days, and the matrix that existed
 * precisely to catch this was not running at all. A gate nobody pays for is a
 * gate nobody has.
 *
 * So the failure mode is not "someone picks the wrong number." It is that the
 * number and the versions actually exercised are written in two files that no
 * check reads together. This test reads them together.
 *
 * It deliberately does NOT assert a specific version. Raising the floor is a
 * normal, allowed act; raising it in one file and not the other is the defect.
 *
 * ── AND THE SECOND PACKAGE (2026-09-17) ──────────────────────────────────────
 *
 * `mcp/package.json` carries its own `engines.node` (`>=20`), and it ships on
 * the Node named in `mcp/Dockerfile` (`node:20-alpine`, Fly). Nothing read the
 * two together, and nothing unattended ran its suite on either. The question
 * was whether to raise mcp to `>=22` to match the root; the answer, measured,
 * is no: the image is 20 and the suite is 34/34 on Node 20.20.2 in this
 * checkout, so `>=20` is a claim the package actually keeps. What is added is
 * the coupling — the image must satisfy the floor, the floor must be exercised
 * by `.github/workflows/mcp.yml`, and no job there may run below it — plus
 * `.nvmrc`, which must agree with the root floor so `nvm use` and CI cannot
 * quietly differ.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");

/** The lowest major `engines.node` admits. `>=22` → 22. */
function declaredFloor(range) {
  const m = /^>=\s*(\d+)/.exec(String(range ?? "").trim());
  assert.ok(m, `engines.node must be a >=<major> range so a floor can be read; got ${range}`);
  return Number(m[1]);
}

/**
 * Every Node major the workflow actually runs: the `test` job's matrix plus each
 * standalone `node-version:` pin. A version pinned in a job is a version this
 * repository claims to work on, whether or not it sits in a matrix.
 */
function ciNodeMajors(yaml) {
  const majors = new Set();

  const matrix = /^\s*node:\s*\[([^\]]*)\]/m.exec(yaml);
  if (matrix) {
    for (const raw of matrix[1].split(",")) {
      const v = raw.trim().replace(/^["']|["']$/g, "");
      if (v) majors.add(Number(v.split(".")[0]));
    }
  }

  for (const m of yaml.matchAll(/node-version:\s*["']?(\d+)/g)) {
    majors.add(Number(m[1]));
  }

  return [...majors].sort((a, b) => a - b);
}

describe("an engines claim is not a wish", () => {
  it("engines.node names a floor that can be read", () => {
    assert.ok(pkg.engines?.node, "package.json must declare engines.node");
    assert.ok(Number.isInteger(declaredFloor(pkg.engines.node)));
  });

  it("CI runs at least one Node version", () => {
    // If this ever finds nothing, the parser drifted from the workflow and every
    // other assertion here would pass vacuously.
    assert.ok(ciNodeMajors(ci).length > 0, "no Node version found in ci.yml — parser is stale");
  });

  it("CI never runs a Node older than engines admits", () => {
    const floor = declaredFloor(pkg.engines.node);
    const below = ciNodeMajors(ci).filter((v) => v < floor);
    assert.deepEqual(
      below,
      [],
      `ci.yml runs Node ${below.join(", ")} while engines.node says ${pkg.engines.node}. ` +
        "Either the floor is wrong or the matrix is — they cannot both stand.",
    );
  });

  it("the declared floor is itself exercised by CI", () => {
    // The mirror of the check above, and the one that would have caught `>=18`:
    // a floor no job runs is a claim nobody tests. Raising `engines` without
    // raising the matrix leaves the oldest supported Node unproven.
    const floor = declaredFloor(pkg.engines.node);
    assert.ok(
      ciNodeMajors(ci).includes(floor),
      `engines.node admits Node ${floor}, but no CI job runs it. ` +
        `CI runs: ${ciNodeMajors(ci).join(", ") || "(none)"}.`,
    );
  });

  it(".nvmrc names the root floor, so `nvm use` runs what CI runs", () => {
    const nvmrc = readFileSync(join(ROOT, ".nvmrc"), "utf8").trim();
    assert.match(nvmrc, /^\d+$/, `.nvmrc should be a bare major (got "${nvmrc}")`);
    assert.equal(Number(nvmrc), declaredFloor(pkg.engines.node),
      `.nvmrc says ${nvmrc} while engines.node says ${pkg.engines.node}`);
  });

  it("the Node running this suite satisfies the claim", () => {
    // Cheap, and it is the assertion that turns a stale floor into a red suite
    // on the developer's own machine rather than eight days later.
    const floor = declaredFloor(pkg.engines.node);
    const here = Number(process.versions.node.split(".")[0]);
    assert.ok(
      here >= floor,
      `this suite is running on Node ${here}, below the declared floor ${floor}`,
    );
  });
});

/* ── mcp/: a second engines claim, a second runtime, one reader ─────────────── */

const mcpPkg = JSON.parse(readFileSync(join(ROOT, "mcp/package.json"), "utf8"));
const mcpDockerfile = readFileSync(join(ROOT, "mcp/Dockerfile"), "utf8");
const mcpCi = readFileSync(join(ROOT, ".github/workflows/mcp.yml"), "utf8");

/** The Node major of the Dockerfile's base image: `FROM node:20-alpine` → 20. */
function imageNodeMajor(dockerfile) {
  const m = /^FROM\s+node:(\d+)/m.exec(dockerfile);
  assert.ok(m, "mcp/Dockerfile does not start FROM node:<major> — the image cannot be read");
  return Number(m[1]);
}

describe("the mcp package's engines claim is not a wish either", () => {
  it("mcp/package.json names a floor that can be read", () => {
    assert.ok(mcpPkg.engines?.node, "mcp/package.json must declare engines.node");
    assert.ok(Number.isInteger(declaredFloor(mcpPkg.engines.node)));
  });

  it("the image mcp ships on satisfies the floor it declares", () => {
    const floor = declaredFloor(mcpPkg.engines.node);
    const image = imageNodeMajor(mcpDockerfile);
    assert.ok(image >= floor,
      `mcp/Dockerfile runs node:${image} while mcp/package.json says ${mcpPkg.engines.node} — production is below the claim`);
  });

  it("the mcp workflow runs at least one Node version", () => {
    assert.ok(ciNodeMajors(mcpCi).length > 0, "no Node version found in mcp.yml — parser is stale");
  });

  it("the mcp workflow never runs a Node older than mcp admits", () => {
    const floor = declaredFloor(mcpPkg.engines.node);
    const below = ciNodeMajors(mcpCi).filter((v) => v < floor);
    assert.deepEqual(below, [], `mcp.yml runs Node ${below.join(", ")} while mcp says ${mcpPkg.engines.node}`);
  });

  it("the mcp floor is itself exercised, and so is the image's Node", () => {
    const floor = declaredFloor(mcpPkg.engines.node);
    const majors = ciNodeMajors(mcpCi);
    assert.ok(majors.includes(floor), `mcp admits Node ${floor}, but mcp.yml runs only ${majors.join(", ")}`);
    assert.ok(majors.includes(imageNodeMajor(mcpDockerfile)),
      `mcp ships on node:${imageNodeMajor(mcpDockerfile)} and mcp.yml never runs it`);
  });

  it("the mcp workflow really runs the mcp suite", () => {
    // Guards the guard: a matrix over a job that runs nothing proves nothing.
    const code = mcpCi.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
    assert.match(code, /npm run test:mcp/, "mcp.yml does not run `npm run test:mcp`");
    assert.match(code, /npm ci --prefix mcp/, "mcp.yml does not install mcp's own node_modules");
  });
});

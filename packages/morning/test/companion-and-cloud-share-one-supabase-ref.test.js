/**
 * ONE SUPABASE PROJECT REF, ONE DERIVATION.
 *
 * Measured 2026-08-21. Wave-2 (U1a) added `SUPABASE_PROJECT_REF` +
 * `DEFAULT_API_BASE` to lib/cloud.js, derived from the SAME ref pattern
 * lib/companion.js already carried as `PINNED_SUPABASE_REF`
 * (env MORNING_SUPABASE_REF || <the production ref>, trimmed + lowercased).
 * cloud.js could not import from companion.js (companion already imports cloud
 * — a cycle the other way), so for a moment TWO byte-for-byte copies of one
 * value coexisted, held equal only by
 * test/a-fresh-link-does-not-point-at-a-dead-plane.test.js.
 *
 * Two constants for one value is the drift this repo names repeatedly:
 *   - cloud.js's DEFAULT_API_BASE is built from ITS ref;
 *   - companion's redeem allowlist (`isAllowedRedeemBase`) admits ITS ref.
 * Repoint one and not the other and a fresh machine links against one plane
 * and then REFUSES to redeem against it — the deferred-to-overnight failure the
 * dead-plane test already fights, arriving through a second door.
 *
 * The wave-2 fix made companion the CONSUMER: companion already imports cloud
 * (and cloud must never import companion — verified below, no cycle), so the
 * derivation lives once, in cloud.js, and `PINNED_SUPABASE_REF` is now an alias
 * of `SUPABASE_PROJECT_REF`. This file PINS that they resolve the same ref in
 * every env permutation the resolution reads — unset, override, and an
 * override that exercises the trim/lowercase normalization — so a future edit
 * that re-splits them into two derivations goes red before it ships.
 *
 * 2026-10-24 (Apache-2.0 release): there is no production default any more,
 * and the one derivation moved to lib/plane.js, which both cloud.js and
 * companion.js import. Unset now resolves to "" in both — no plane at all.
 *
 * WHY A SUBPROCESS PER PERMUTATION, not query-string cache busting: both
 * constants are captured at MODULE LOAD from process.env, and companion binds
 * cloud through the fixed specifier "./cloud.js", which Node's loader caches by
 * resolved URL — a query on companion's own specifier does NOT re-load the cloud
 * it reads. The only way to observe each module reading a DIFFERENT env value at
 * its own load is a clean process per env. Each child sets MORNING_SUPABASE_REF,
 * imports both modules fresh, and prints what each resolved.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING_ROOT = join(HERE, "..");
const COMPANION = join(MORNING_ROOT, "lib", "companion.js");
const CLOUD = join(MORNING_ROOT, "lib", "cloud.js");
const PLANE = join(MORNING_ROOT, "lib", "plane.js");
const COMPANION_URL = pathToFileURL(COMPANION).href;
const PLANE_URL = pathToFileURL(PLANE).href;

/**
 * Resolve companion's and cloud's ref in a CLEAN process, with
 * MORNING_SUPABASE_REF set to `ref` (or unset when ref === undefined).
 * @returns {{ companion: string, cloud: string }}
 */
function resolveRefs(ref) {
  const script =
    `import * as companion from ${JSON.stringify(COMPANION_URL)};\n` +
    `import * as plane from ${JSON.stringify(PLANE_URL)};\n` +
    `process.stdout.write(JSON.stringify({\n` +
    `  companion: companion.PINNED_SUPABASE_REF,\n` +
    `  cloud: plane.configuredSupabaseRef(),\n` +
    `}));\n`;

  const env = { ...process.env };
  delete env.MORNING_SUPABASE_REF;
  if (ref !== undefined) env.MORNING_SUPABASE_REF = ref;

  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: MORNING_ROOT,
    encoding: "utf8",
    timeout: 60_000,
    env,
  });
  assert.equal(
    r.status,
    0,
    `child importing companion+cloud must succeed:\n${r.stdout || ""}${r.stderr || ""}`,
  );
  return JSON.parse(r.stdout.trim());
}

describe("companion and cloud share ONE supabase project ref", () => {
  it("cloud must NOT import companion — the cycle that forced two copies must stay absent", () => {
    const cloudSrc = readFileSync(CLOUD, "utf8");
    // A comment may NAME companion; an import statement must not pull it in.
    const importsCompanion = /import[^;]*from\s*["'][^"']*companion(?:\.js)?["']/.test(cloudSrc);
    assert.equal(
      importsCompanion,
      false,
      "cloud.js imported companion.js — that closes the cycle and reintroduces the two-copy problem",
    );
  });

  it("ONE derivation: neither cloud.js nor companion.js reads MORNING_SUPABASE_REF itself", () => {
    for (const f of [CLOUD, COMPANION]) {
      const src = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      assert.doesNotMatch(src, /process\.env\.MORNING_SUPABASE_REF/, `${f} derives the ref itself instead of importing lib/plane.js`);
      assert.match(src, /from "\.\/plane\.js"/, `${f} does not take the plane from lib/plane.js`);
    }
  });

  it("unset (no MORNING_SUPABASE_REF): both resolve NO ref, identically — there is no default", () => {
    const { companion, cloud } = resolveRefs(undefined);
    assert.equal(cloud, "", `a default ref came back: ${cloud}`);
    assert.equal(
      companion,
      cloud,
      `companion and cloud disagree on the DEFAULT ref (companion=${companion}, cloud=${cloud}) — two derivations have drifted`,
    );
  });

  it("MORNING_SUPABASE_REF set: both follow the override to the SAME plane", () => {
    const OVERRIDE = "ref-override-probe";
    const { companion, cloud } = resolveRefs(OVERRIDE);
    assert.equal(cloud, OVERRIDE, `cloud ignored the override: ${cloud}`);
    assert.equal(
      companion,
      cloud,
      `an operator repointed the ref, but companion (${companion}) and cloud (${cloud}) landed on different planes`,
    );
  });

  it("override normalization matches: whitespace + mixed case trim and lowercase the same way", () => {
    // The resolution reads env through .trim().toLowerCase(); a drift that
    // dropped either step would surface HERE and nowhere in the plain cases.
    const { companion, cloud } = resolveRefs("  Mixed-CASE-Ref  ");
    assert.equal(cloud, "mixed-case-ref", `cloud normalization changed: ${JSON.stringify(cloud)}`);
    assert.equal(
      companion,
      cloud,
      `companion (${JSON.stringify(companion)}) and cloud (${JSON.stringify(cloud)}) normalize the ref differently — one derivation dropped trim/lowercase`,
    );
  });
});

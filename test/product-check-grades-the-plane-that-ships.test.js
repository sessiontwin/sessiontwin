/**
 * PRODUCT-CHECK GRADES THE PLANE THAT SHIPS, NOT THE PLANE THAT WAS LEFT.
 *
 * Found 2026-10-01 by a stale-gate hunt. Every server-behaviour check in
 * bin/product-check.js read its input from base44/ — 18 `input("base44/…")`
 * reads and 0 `input("supabase/…")` — so it printed
 *
 *     ✓ workspace hire auto-dispatch + billing release + idempotency
 *     ✓ advance lease TTL is 2 minutes (hard-kill recovery)
 *     ✓ function chat
 *
 * about code that is not deployed. The live plane has been Supabase since
 * 2026-08-22; base44/functions/workspace/entry.js was last changed 2026-08-16,
 * and there is no supabase/functions/chat at all. Measured in a scratch clone:
 * deleting all of supabase/functions/workspace and supabase/functions/_shared
 * (86 files) changed NO line of the static part of the gate — 99 pass, 18 fail
 * before and after. A check that cannot go red when the shipped code is deleted
 * is not a check of the shipped code.
 *
 * Two halves:
 *
 *   1. THE SOURCE. No content assertion reads base44/. A base44 path may be
 *      graded for EXISTENCE only when the SPA itself imports it (src/ pulls a
 *      few constants from base44/shared — those files ship in the bundle).
 *
 *   2. THE BEHAVIOUR. The static part of product-check runs against a mirror
 *      of this tree. Every re-pointed check must be ✓ on the tree as it is,
 *      and must stop being ✓ (✗ or NOT MEASURED) when the Supabase file it
 *      claims to grade is deleted from the mirror. That is the property the
 *      old checks did not have.
 *
 * Mutation: point any listed check back at base44/, or let it read a file
 * other than the one it names → red.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHECK = join(ROOT, "bin/product-check.js");
const checkSrc = readFileSync(CHECK, "utf8");

/* The static part is everything before the test chain — the same cut the
 * stale-gate repro used. Running the chain here would run the whole suite. */
const CUT = 'console.log("\\n  running unit + harness tests…");';

/* Every base44 module the SPA imports, as a ROOT-relative path. */
function spaImportedBase44() {
  const out = new Set();
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(jsx?|mjs)$/.test(name)) continue;
      const src = readFileSync(p, "utf8");
      for (const m of src.matchAll(/from\s+["']([^"']*base44\/[^"']+)["']/g)) {
        out.add(relative(ROOT, resolve(dirname(p), m[1])));
      }
    }
  };
  walk(join(ROOT, "src"));
  return out;
}

describe("product-check grades the plane that ships", () => {
  it("no content assertion reads base44/", () => {
    const reads = [...checkSrc.matchAll(/input\(\s*["'`](base44\/[^"'`]+)["'`]/g)].map((m) => m[1]);
    assert.deepEqual(reads, [],
      `product-check still grades behaviour against base44/, the plane that was left: ${reads.join(", ")}`);
  });

  it("a base44 path is graded for existence only when the SPA imports it", () => {
    const shipped = spaImportedBase44();
    const graded = [];
    for (const m of checkSrc.matchAll(/join\(ROOT,\s*((?:["'`][^"'`]*["'`]\s*,?\s*)+)/g)) {
      const parts = [...m[1].matchAll(/["'`]([^"'`]*)["'`]/g)].map((x) => x[1]);
      const path = parts.join("/");
      if (/^base44(\/|$)/.test(path)) graded.push(path);
    }
    const stale = graded.filter((p) => !shipped.has(p));
    assert.deepEqual(stale, [],
      `product-check asserts that base44 server code exists, which no deployed plane serves: ${stale.join(", ")}`);
  });

  /* Each Supabase file → the product-check lines that claim to grade it. */
  const PLANTS = {
    "supabase/functions/workspace/index.ts": [
      "workspace GitHub OAuth + register_repo + list_repos + connection_health",
      "workspace hire first-work dispatch + reserved-run release + dedupe idempotency",
      "workspace reads company state through _shared/os-snapshot.ts",
      "workspace start_machine_mission for /os Start",
      "sign-in plane: invite-only signup_status + invite redirect pinned to the site origin",
      "founder-blocking approval gate (payment + judgment, unknown kind blocks) shared by workspace + notify",
      "function workspace",
    ],
    "supabase/functions/_shared/reserved-run.ts": [
      "workspace hire first-work dispatch + reserved-run release + dedupe idempotency",
    ],
    "supabase/functions/_shared/hire-first-work-edge.ts": [
      "workspace hire first-work dispatch + reserved-run release + dedupe idempotency",
    ],
    "supabase/functions/_shared/os-snapshot.ts": [
      "workspace reads company state through _shared/os-snapshot.ts",
      "workspace hire first-work dispatch + reserved-run release + dedupe idempotency",
    ],
    "supabase/functions/_shared/connection-health-edge.ts": [
      "workspace GitHub OAuth + register_repo + list_repos + connection_health",
      "connection-health shared module",
    ],
    "supabase/functions/_shared/github-oauth-edge.ts": [
      "workspace GitHub OAuth + register_repo + list_repos + connection_health",
    ],
    "supabase/functions/report/index.ts": [
      "report claim seam: CLI-only queue, digest lease, claim-token release, reserve, no lease leak",
      "function report",
    ],
    "supabase/functions/_shared/claim.ts": [
      "report claim seam: CLI-only queue, digest lease, claim-token release, reserve, no lease leak",
      "machine-claim helpers restrict queue + exact repo + expire a dead worker's lease",
    ],
    "supabase/functions/billing/index.ts": ["stripe checkout flow", "function billing"],
    "supabase/functions/_shared/stripe-checkout.ts": ["license keys are HMAC (not public checksum)"],
    "supabase/functions/_shared/judgment.ts": [
      "founder-blocking approval gate (payment + judgment, unknown kind blocks) shared by workspace + notify",
    ],
    "supabase/functions/_shared/invite-redirect.ts": [
      "sign-in plane: invite-only signup_status + invite redirect pinned to the site origin",
    ],
    "supabase/functions/_shared/signup-gate.ts": [
      "sign-in plane: invite-only signup_status + invite redirect pinned to the site origin",
    ],
    "supabase/functions/stripe-webhook/index.ts": ["stripe-webhook function", "function stripe-webhook"],
    "supabase/functions/health/index.ts": ["health function", "function health"],
    "supabase/functions/answer/index.ts": ["function answer"],
    "supabase/functions/notify/index.ts": [
      "function notify",
      "founder-blocking approval gate (payment + judgment, unknown kind blocks) shared by workspace + notify",
    ],
    "supabase/functions/verify/index.ts": ["function verify"],
    "supabase/migrations/20260812190000_control_plane.sql": [
      "table public.workspaces (was entity Workspace.json)",
      "table public.missions (was entity Mission.json)",
      "table public.repositories (was entity Repository.json)",
    ],
    "supabase/migrations/20260813040000_connections_stub.sql": [
      "table public.connections (was entities GitConnection.json + MailConnection.json)",
    ],
  };

  /* A mirror of ROOT: everything symlinked except bin/ (holds the cut gate)
   * and supabase/ (copied, so a file can be deleted without touching ROOT). */
  function mirror() {
    const dir = mkdtempSync(join(tmpdir(), "pc-plane-"));
    for (const name of readdirSync(ROOT)) {
      if (name === "bin" || name === "supabase" || name === ".git") continue;
      symlinkSync(join(ROOT, name), join(dir, name));
    }
    mkdirSync(join(dir, "bin"));
    const at = checkSrc.indexOf(CUT);
    assert.ok(at > 0, "product-check.js no longer has the test-chain marker this test cuts at");
    writeFileSync(join(dir, "bin", "pc-static.mjs"), checkSrc.slice(0, at)
      + "\nreachedSummary = true;\nconsole.log(`static: ${pass} pass, ${fail} fail, ${unmeasured} unmeasured`);\n");
    mkdirSync(join(dir, "supabase"));
    cpSync(join(ROOT, "supabase", "functions"), join(dir, "supabase", "functions"), { recursive: true });
    cpSync(join(ROOT, "supabase", "migrations"), join(dir, "supabase", "migrations"), { recursive: true });
    return dir;
  }
  /* label → "✓" | "✗" | "?" for every check line the static gate printed. */
  function grade(dir) {
    let out;
    try {
      out = execFileSync(process.execPath, [join(dir, "bin", "pc-static.mjs")], { encoding: "utf8", maxBuffer: 16 << 20 });
    } catch (e) {
      out = String(e.stdout || "");
    }
    assert.match(out, /^static: \d+ pass/m, `the static gate did not reach its summary:\n${out.slice(-2000)}`);
    const marks = new Map();
    for (const line of out.split("\n")) {
      const m = line.match(/^\s+([✓✗?]) (.*?)(?: — NOT MEASURED: .*)?$/);
      if (m) marks.set(m[2], m[1]);
    }
    return marks;
  }

  it("every re-pointed check holds on this tree", () => {
    const dir = mirror();
    try {
      const marks = grade(dir);
      const missing = [];
      for (const labels of Object.values(PLANTS)) {
        for (const l of labels) if (marks.get(l) !== "✓") missing.push(`${l} → ${marks.get(l) ?? "(not printed)"}`);
      }
      assert.deepEqual([...new Set(missing)], [], "re-pointed checks that are not ✓ on the shipped plane");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  for (const [file, labels] of Object.entries(PLANTS)) {
    it(`deleting ${file} moves every check that claims to grade it`, () => {
      const dir = mirror();
      try {
        rmSync(join(dir, file));
        const marks = grade(dir);
        const unmoved = labels.filter((l) => marks.get(l) === "✓");
        assert.deepEqual(unmoved, [],
          `${file} was deleted and these checks still printed ✓ — they do not grade it`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

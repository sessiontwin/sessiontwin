/**
 * A DEPLOY BUILD MUST KNOW WHICH PLANE IT SIGNS IN AGAINST.
 *
 * THE DEFECT (measured 2026-09-29, on production). The SPA reads
 * `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` at BUILD time from
 * `.env.local`, which is untracked. A deploy built from a clean checkout — a
 * worktree, a clone, CI — has no such file, and Vite builds anyway: the
 * variables are simply `undefined`. That build went to production and every
 * sign-in answered "this build talks to the Supabase control plane, and it is
 * not configured here". Nothing in `prepare.js`, `deploy-preflight.js` or the
 * test suite could see it, because each of them passes on a build that cannot
 * sign anyone in.
 *
 * So the built ARTIFACT is asked, not the environment: a deploy build (the
 * `--stamp` / `--require-worker-bundle` paths) is refused unless some shipped
 * JavaScript chunk carries a Supabase project URL. A plain build or a test run
 * only warns, because tests build without the file on purpose.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { buildSetting } from "./bundle-worker.js";

export const SUPABASE_PROJECT_URL = /https:\/\/[a-z0-9]{20}\.supabase\.co\b/;

/** @returns {{ ok: boolean, chunk: string | null, scanned: number }} */
export function findSupabaseProjectUrl(dist) {
  const dir = join(dist, "assets");
  if (!existsSync(dir)) return { ok: false, chunk: null, scanned: 0 };
  const chunks = readdirSync(dir).filter((f) => f.endsWith(".js"));
  for (const f of chunks) {
    if (SUPABASE_PROJECT_URL.test(readFileSync(join(dir, f), "utf8"))) {
      return { ok: true, chunk: f, scanned: chunks.length };
    }
  }
  return { ok: false, chunk: null, scanned: chunks.length };
}

/**
 * Throws when `required` and the build carries no project URL; otherwise
 * returns the finding (and the caller may warn).
 *
 * THE REFUSAL SAYS WHICH OF TWO THINGS IS WRONG (K2, 2026-10-29). With
 * VITE_SUPABASE_URL unset, it was not set. With it SET to something that is not
 * `https://<20-character ref>.supabase.co` (a custom domain, a typo), saying
 * "were not set at build time" was false and sent the operator looking for a
 * variable that was there. Decision: custom domains are not supported by this
 * check yet, and the refusal says so, with the value and where it came from.
 * `root` and `env` are where the build read its settings; without `root` only
 * the environment is consulted.
 */
export function checkBuiltSupabaseConfig({ dist, required, root, env = process.env }) {
  const found = findSupabaseProjectUrl(dist);
  if (!found.ok && required) {
    const set = buildSetting({ root, env }, "VITE_SUPABASE_URL");
    if (set) {
      const shown = JSON.stringify(set.v.length > 120 ? `${set.v.slice(0, 120)}…` : set.v);
      throw new Error(
        "DEPLOY BUILD REFUSED — no shipped chunk names a Supabase project " +
        `(${found.scanned} JavaScript chunk(s) scanned in ${join(dist, "assets")}).\n` +
        `  ${set.from} is set, to ${shown}, but this check recognises a sign-in plane only as\n` +
        "  https://<20-character project ref>.supabase.co, and no chunk carries one.\n" +
        "  A custom domain is not supported by the deploy stamp yet; a typo in the ref reads the same.\n" +
        "  Fix: set VITE_SUPABASE_URL to the project's own https://<project-ref>.supabase.co address\n" +
        "  (as the Supabase dashboard shows it) and build again. See docs/DEPLOY-CONFIG.md.",
      );
    }
    throw new Error(
      "DEPLOY BUILD REFUSED — no shipped chunk names a Supabase project " +
      `(${found.scanned} JavaScript chunk(s) scanned in ${join(dist, "assets")}).\n` +
      "  VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY were not set at build time, so\n" +
      "  every sign-in on this build would answer 'not configured here'.\n" +
      "  Fix: put them in .env.local (see .env.example) or the environment, and build again.",
    );
  }
  return found;
}

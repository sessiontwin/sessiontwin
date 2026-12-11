#!/usr/bin/env node
/**
 * IS WHAT THE CUSTOMER RUNS WHAT WE JUST GRADED?
 *
 * THE GAP THIS CLOSES, named by a chief review on 2026-09-05. Every one of the
 * seventeen links in `bin/check-all.js` measures THIS SOURCE TREE. Not one
 * measures the artifact a customer actually reaches. So `npm run check` can
 * print 17 of 17 green while the deployed plane answers a build from a week ago
 * and the site is closed to the street — and no command in this repository can
 * say so. Measured the same day: `health` reported `bd08586` (2026-09-04) while
 * HEAD was 34 commits further on, and every suite was green about it.
 *
 * That is the whole defect class this repository keeps rediscovering, one layer
 * up: being right accumulates in the workshop and never has to arrive.
 *
 * WHAT IT ASKS. One question, of the live plane, with no credential:
 * does `health`'s build stamp equal the commit this checkout is on?
 *
 * WHY THE STAMP IS TRUSTWORTHY. `bin/prepare.js --stamp` writes it at deploy
 * time into `_shared/build-stamp.ts`, and the checked-in value is deliberately
 * empty — a commit cannot contain its own hash, so any SHA committed there
 * would be a lie from the next commit onward. `health` reports
 * `stamped: false` and an `absent_because` when it was never stamped, and this
 * check reports that as UNKNOWN rather than inventing a verdict from it.
 *
 * ── THE THREE ANSWERS, AND WHY THEY ARE THREE ──────────────────────────────
 *
 *   exit 0  CURRENT     the deployed build is this commit
 *   exit 1  BEHIND      the plane is running something else, and says which
 *   exit 3  NOT MEASURED the plane could not be read, or never stamped
 *
 * `NOT MEASURED` is a separate exit ON PURPOSE and is not folded into failure.
 * A network blip and a stale deploy are different findings with different
 * fixes, and a check that cannot tell them apart teaches the next person to
 * ignore it. This is the same distinction `local-plane-check.sh` had to be
 * taught on 2026-09-05, when a run that crashed on a full disk was reported as
 * "every check passed with the defect in place".
 *
 * IT IS READ-ONLY AND UNAUTHENTICATED. It sends no credential and writes
 * nothing. `health` is public by design.
 *
 *   node bin/deployed-is-this-commit.js
 *   ST_HEALTH_URL=… node bin/deployed-is-this-commit.js
 *
 * WHICH PLANE is configuration (2026-10-24; it used to be the hosted product's
 * own project, written here). In order: ST_HEALTH_URL; SUPABASE_PROJECT_REF;
 * VITE_SUPABASE_URL from the environment, then from this checkout's
 * .env.local / .env (the file `npm run dev` and the build already read). With
 * none of them set the answer is NOT MEASURED (exit 3), naming what to set —
 * never a health check of a project nobody named.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** VITE_SUPABASE_URL as this checkout's own .env files name it, or "". */
function viteSupabaseUrlFromFiles() {
  for (const name of [".env.local", ".env"]) {
    let text = "";
    try { text = readFileSync(join(ROOT, name), "utf8"); } catch { continue; }
    const m = text.match(/^\s*VITE_SUPABASE_URL\s*=\s*["']?([^"'\s#]+)/m);
    if (m) return m[1];
  }
  return "";
}

export function healthUrl(env = process.env, fromFiles = viteSupabaseUrlFromFiles) {
  if (env.ST_HEALTH_URL) return String(env.ST_HEALTH_URL);
  const ref = String(env.SUPABASE_PROJECT_REF || "").trim();
  if (/^[a-z0-9]{20}$/.test(ref)) return `https://${ref}.supabase.co/functions/v1/health`;
  const origin = String(env.VITE_SUPABASE_URL || fromFiles() || "").trim().replace(/\/$/, "");
  if (/^https:\/\/[^/]+$/.test(origin)) return `${origin}/functions/v1/health`;
  return "";
}

const HEALTH = healthUrl();
const TIMEOUT_MS = Number(process.env.ST_HEALTH_TIMEOUT_MS || 15000);

/** The commit this checkout is on, short form, to compare with the stamp. */
function headSha() {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
    }).trim();
  } catch {
    return "";
  }
}

function say(s) {
  console.log(s);
}

if (!HEALTH) {
  say("? NOT MEASURED — no plane is named, so there is nothing to ask.");
  say("    Set ST_HEALTH_URL, SUPABASE_PROJECT_REF, or VITE_SUPABASE_URL (environment or .env.local).");
  process.exit(3);
}

const head = headSha();
if (!head) {
  say("? NOT MEASURED — git could not name HEAD, so there is nothing to compare.");
  process.exit(3);
}

let payload = null;
let failure = "";
try {
  const res = await fetch(HEALTH, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    failure = `health answered ${res.status}`;
  } else {
    payload = await res.json();
  }
} catch (e) {
  failure = e?.name === "TimeoutError"
    ? `no answer in ${TIMEOUT_MS}ms`
    : (e?.message || String(e));
}

if (!payload) {
  say(`? NOT MEASURED — the plane could not be read (${failure}).`);
  say(`    ${HEALTH}`);
  say("    This says NOTHING about what is deployed, in either direction.");
  process.exit(3);
}

const build = payload.build || {};
const deployed = String(build.commit || "").trim();

/* Never stamped is UNKNOWN, not BEHIND. `build-stamp.ts` ships empty on
 * purpose, and a bundle that was published without `--stamp` cannot tell us
 * which commit it holds. Guessing here would be the fiction the stamp exists
 * to prevent. */
if (!build.stamped || !deployed) {
  say("? NOT MEASURED — the deployed bundle carries no build stamp"
    + (build.absent_because ? ` (${build.absent_because})` : "")
    + ".");
  say("    Which commit is live is UNKNOWN. Deploy with `npm run deploy`, which stamps.");
  process.exit(3);
}

/* Compare on the deployed stamp's own length. `prepare.js --stamp` writes a
 * short SHA and `git rev-parse --short` may resolve to a different width as the
 * repository grows, so comparing raw strings would report BEHIND on a plane
 * that is current. Prefix comparison on the shorter of the two is the
 * conservative form: it is wrong only if two commits share a prefix, and git's
 * own short-SHA guarantee is that they do not. */
const n = Math.min(deployed.length, head.length);
const current = deployed.slice(0, n) === head.slice(0, n);

if (current) {
  say(`✓ CURRENT — the deployed build is this commit (${deployed}).`);
  say(`    built ${build.built_at || "at an unrecorded time"} · ${HEALTH}`);
  process.exit(0);
}

say(`✗ BEHIND — the customer is not running this commit.`);
say(`    deployed: ${deployed}${build.built_at ? ` (built ${build.built_at})` : ""}`);
say(`    this checkout: ${head}`);

/* How far behind, when this checkout can answer it. A count is more useful than
 * two SHAs, and it is omitted rather than guessed when the deployed commit is
 * not an ancestor — which is itself worth saying, because it means the plane is
 * running something that is not in this history at all. */
try {
  execFileSync("git", ["cat-file", "-e", `${deployed}^{commit}`], { stdio: "ignore" });
  const behind = execFileSync("git", ["rev-list", "--count", `${deployed}..HEAD`], {
    encoding: "utf8",
  }).trim();
  say(`    ${behind} commit(s) have landed here since that build.`);
} catch {
  say("    That commit is not in this checkout's history — the plane may be running");
  say("    a different branch, or a build this tree has never seen.");
}
say("    Nothing this suite just graded has reached a customer. `npm run deploy`.");
process.exit(1);

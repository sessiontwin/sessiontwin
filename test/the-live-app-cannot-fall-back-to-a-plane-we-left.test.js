/**
 * A BUILT APP CANNOT SILENTLY FALL BACK TO BASE44.
 *
 * Base44 is the plane this product LEFT. Two things still carry its name and
 * they are not the same thing at all:
 *
 *   · `base44/shared/*` — pure logic (founder-orchestrator, machine-tools,
 *     os-brief, judgment) imported by the SPA at build time. A directory name,
 *     nothing more. It ships, it should ship, and it talks to no one.
 *
 *   · `@base44/sdk` + app.base44.com — a live auth path still wired into
 *     `src/lib/connect.js` as the LAST fallback in `connect()`.
 *
 * The fallback is only unreachable because `supabaseProjectConfigured()` is
 * checked first and wins. Which means the whole separation rests on one build's
 * environment variables: ship a bundle without VITE_SUPABASE_URL and the live
 * site quietly starts sending founders to log in on a platform this product no
 * longer runs on. No error, no failed deploy — a working-looking login screen
 * belonging to somebody else's plane.
 *
 * Verified against the deployed bundle on 2026-08-22:
 * https://sessiontwin.pages.dev/assets/index-DeDKCEcK.js carries
 * the hosted project's supabase.co host, so the Supabase branch wins today. This
 * file is what keeps that true tomorrow.
 *
 * ---
 *
 * REWRITTEN 2026-08-30. The property this file is supposed to prove is
 * "no base44 fallback is reachable" — Supabase is the plane, base44 goes.
 * Until today it proved the opposite: `base44At > 0` and `authAt > 0` REQUIRED
 * the fallback's literal source text to keep existing, which means the guard
 * itself would have refused the very removal it exists to make safe. That is
 * the same shape as `fleet-queue.test.mjs:600` mandating a hand-copy and
 * `bounded-claims.test.mjs` pinning a frozen migration — a check enforcing the
 * defect it polices.
 *
 * `src/lib/connect.js` is not this file's territory (`client-lib-hand` owns
 * it) and the fallback has NOT been removed yet — ~15 chains, including
 * `tamper` and `audit`, have no Supabase handler at all, so base44 cannot go
 * yet. So this file cannot assert the fallback's absence; asserting absence
 * today would just be red for a reason that has nothing to do with a
 * regression. What it asserts instead, for each of the two places base44 is
 * still reached from (`createClient({` and the `platformLoginUrl` redirect):
 *
 *   IF that site is still in the file, it must be provably UNREACHABLE
 *   whenever a build is Supabase-configured — not merely "textually after"
 *   the Supabase check (ordering says nothing about a branch that doesn't
 *   return), but wrapped in a `supabaseProjectConfigured()` gate whose every
 *   path — the try, and the catch — ends in a return. That is what makes
 *   "Supabase decided, base44 never constructed" true regardless of source
 *   order tricks like `if (false && supabaseProjectConfigured())`, which
 *   contains the literal call, reads like the check passing, and would still
 *   route every founder to Base44.
 *
 *   IF that site is gone — the destination `client-lib-hand`'s removal work
 *   is heading for — the property holds with nothing left to reach, and this
 *   file says so and passes. Removing dead code is the goal, not a fresh
 *   red.
 *
 * So: passes today (fallback present, provably gated), and it is designed to
 * keep passing the day the fallback is deleted — while going red the moment
 * either site becomes reachable again without that proof (guard removed,
 * guard neutered, or a path inside the guard stops returning). Verified by
 * simulating exactly those three mutations against the real file text in a
 * throwaway script (not committed, not touching `src/**`): a neutered guard
 * reads as "no gate found", a swallowed catch reads as "does not always
 * return", and a full removal reads as "nothing left to reach" — all correctly
 * distinguished from today's green.
 *
 * A true behavioural test — call `connect()`, assert `@base44/sdk`'s
 * `createClient` is never invoked when `supabaseProjectConfigured()` is
 * mocked true — was tried first and is not reachable here: `connect()` reads
 * `import.meta.env.DEV`, which does not exist under plain `node --test` (only
 * under Vite's transform), and `node:test`'s `mock.module()` needs
 * `--experimental-test-module-mocks`, a flag `package.json`'s `test` script
 * does not pass and this file has no lane to add (`bin/`, `scripts/`,
 * `package.json` are outside this territory). The static proof below is the
 * strongest check reachable from `test/*.test.js` alone.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONNECT = readFileSync(join(ROOT, "src/lib/connect.js"), "utf8");

/** Index of the matching `}` for the `{` at `openIdx`, skipping over string,
 * template and comment bodies so a stray brace inside one of those cannot
 * throw the depth count off. */
function matchBrace(src, openIdx) {
  if (src[openIdx] !== "{") throw new Error("matchBrace: not positioned at a '{'");
  let depth = 0;
  let i = openIdx;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "/") {
      i = src.indexOf("\n", i);
      if (i === -1) break;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      i++;
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\") i++;
        i++;
      }
      i++;
      continue;
    }
    if (c === "`") {
      i++;
      while (i < n && src[i] !== "`") {
        if (src[i] === "\\") i++;
        i++;
      }
      i++;
      continue;
    }
    if (c === "{") depth++;
    if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  throw new Error("matchBrace: unmatched '{' — connect.js no longer parses the way this check expects");
}

/**
 * Finds the exact `if (supabaseProjectConfigured()) {` gate — not the word,
 * the branch. `if (false && supabaseProjectConfigured())` contains the call,
 * reads like this check passing, and would send every founder to Base44; it
 * does NOT match this regex, so it is correctly reported as "no gate".
 */
function findSupabaseGate(src) {
  const guardRe = /\n {2}if \(supabaseProjectConfigured\(\)\) \{/;
  const m = guardRe.exec(src);
  if (!m) return null;
  const openBraceIdx = m.index + m[0].length - 1;
  const closeBraceIdx = matchBrace(src, openBraceIdx);
  return { openBraceIdx, closeBraceIdx, body: src.slice(openBraceIdx + 1, closeBraceIdx) };
}

/** Best-effort, deliberately narrow "does this block's last statement
 * guarantee a return/throw" check — not a general control-flow prover. In
 * straight-line code the last top-level statement is the only thing that
 * decides whether execution can fall off the end of the block, so that is
 * all this looks at; if it cannot find a trailing return/throw it says no
 * rather than guessing yes. */
function endsInReturnOrThrow(blockText) {
  const trimmed = blockText.replace(/\/\/[^\n]*$/g, "").trimEnd();
  return /\b(return|throw)\b[\s\S]*;\s*$/.test(trimmed);
}

/** Proves the Supabase gate's body is exactly `try { ... } catch (e) { ... }`
 * with nothing after it, and that both the try and the catch end in a
 * return/throw — i.e. there is no path through this gate, success or error,
 * that falls out the bottom and reaches whatever comes after it. */
function proveGateAlwaysReturns(body) {
  const trimmedBody = body.trim();
  const tryMatch = /^try\s*\{/.exec(trimmedBody);
  if (!tryMatch) return { ok: false, reason: "the gate's body does not open with `try {`" };
  const tryOpen = tryMatch[0].length - 1;
  const tryClose = matchBrace(trimmedBody, tryOpen);
  const afterTry = trimmedBody.slice(tryClose + 1).trim();
  const catchMatch = /^catch\s*\([^)]*\)\s*\{/.exec(afterTry);
  if (!catchMatch) return { ok: false, reason: "the gate's `try` is not immediately followed by `catch (...) {`" };
  const catchOpen = catchMatch[0].length - 1;
  const catchClose = matchBrace(afterTry, catchOpen);
  const trailing = afterTry.slice(catchClose + 1).trim();
  if (trailing.length > 0) {
    return {
      ok: false,
      reason: `code follows the try/catch inside the gate, so the gate no longer ends where this proof expects: ${JSON.stringify(trailing.slice(0, 60))}`,
    };
  }
  const tryBody = trimmedBody.slice(tryOpen + 1, tryClose);
  const catchBody = afterTry.slice(catchOpen + 1, catchClose);
  if (!endsInReturnOrThrow(tryBody)) {
    return { ok: false, reason: "the gate's try block does not end in return/throw — a signed-in-but-unhandled case could fall through to base44" };
  }
  if (!endsInReturnOrThrow(catchBody)) {
    return { ok: false, reason: "the gate's catch block does not end in return/throw — an error is swallowed and falls through to base44" };
  }
  return { ok: true };
}

/**
 * The actual assertion, shared by both `it`s below: IF `marker` (a literal
 * still living in the base44 tail of `connect()`) is present in the file, it
 * must be unreachable whenever Supabase is configured — proven, not assumed.
 * If `marker` is absent, the fallback site is gone and the property holds
 * with nothing left to reach; that is `client-lib-hand`'s eventual removal,
 * not a regression, so this passes rather than going red on an absence.
 */
function assertUnreachableUnlessRemoved(marker, whatItIs) {
  const markerAt = CONNECT.indexOf(marker);
  if (markerAt === -1) {
    // The fallback site is gone. Nothing to reach, nothing to gate — the
    // property "no base44 fallback is reachable" holds vacuously. This is
    // the destination, not a failure.
    return;
  }
  const gate = findSupabaseGate(CONNECT);
  assert.ok(
    gate,
    `${whatItIs} is still in connect.js, but the \`if (supabaseProjectConfigured())\` gate that is ` +
      "supposed to shadow it is gone, moved, or has been rewritten into something that reads like the " +
      "check without being it (e.g. `if (false && supabaseProjectConfigured())`)",
  );
  assert.ok(
    gate.closeBraceIdx < markerAt,
    `${whatItIs} sits before the Supabase gate closes — the gate does not wrap it`,
  );
  const proof = proveGateAlwaysReturns(gate.body);
  assert.ok(
    proof.ok,
    `the Supabase gate no longer guarantees every path returns, so a founder on a Supabase-configured ` +
      `build can fall through to ${whatItIs}: ${proof.reason || "(no reason captured)"}`,
  );
}

describe("the live app cannot fall back to a plane we left", () => {
  it("the base44 client cannot be constructed while Supabase is configured", () => {
    assertUnreachableUnlessRemoved("createClient({", "the base44 SDK client construction");
  });

  it("the base44 login redirect cannot fire while Supabase is configured", () => {
    assertUnreachableUnlessRemoved(
      "window.location.href = platformLoginUrl",
      "the base44 login redirect",
    );
  });

  describe("the built bundle", () => {
    const assetsDir = join(ROOT, "dist/assets");
    const bundle = existsSync(assetsDir)
      ? readdirSync(assetsDir).find((f) => /^index-.*\.js$/.test(f))
      : null;

    it("has a bundle to inspect, or says it is not inspecting one", (t) => {
      // `npm test` runs after bin/prepare.js, which builds. If dist is absent
      // the check below is vacuous and must SAY so rather than pass quietly.
      if (!bundle) {
        t.skip("no dist/assets bundle — run the build first; this check did not run");
        return;
      }
      assert.ok(bundle);
    });

    it("carries a real Supabase project, not a placeholder", (t) => {
      if (!bundle) return t.skip("no bundle built");
      const js = readFileSync(join(assetsDir, bundle), "utf8");
      const projects = [...new Set(js.match(/https:\/\/[a-z0-9]+\.supabase\.co/g) || [])];
      if (projects.length === 0) {
        // Vite loads VITE_SUPABASE_URL from `.env.local` at build time — a file
        // gitignored on purpose (`.gitignore:17`) and therefore absent from a
        // clean checkout or detached worktree. When neither the file nor the
        // env var was available to this build, the assertion below would fail
        // for an environment reason that has nothing to do with a regression
        // in connect.js — say so and skip rather than false-alarm.
        const envLocalPresent = existsSync(join(ROOT, ".env.local"));
        if (!envLocalPresent && !process.env.VITE_SUPABASE_URL) {
          t.skip(
            "VITE_SUPABASE_URL not set and .env.local (gitignored) is absent — this check "
            + "only proves something when the build environment supplies the Supabase "
            + "project; a clean checkout/detached worktree never has the local dev secret",
          );
          return;
        }
      }
      assert.ok(
        projects.length > 0,
        "the built bundle names no Supabase project, so connect() falls through to Base44 "
        + "and the live site sends founders to a platform this product left. "
        + "Set VITE_SUPABASE_URL before building.",
      );
    });
  });
});

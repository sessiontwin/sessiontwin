/**
 * Nothing in this repository deployed the live control plane.
 *
 * Found on 2026-08-22, while shipping nine migrations that had been sitting
 * unapplied. `npm run deploy` deploys Base44, the marketing site, and the
 * Cloudflare Pages bundle. The eight Supabase Edge Functions — workspace,
 * report, verify, answer, health, notify, billing, stripe-webhook, which is
 * where the founder's objectives, missions, verdicts and approvals actually
 * live — were deployed by no script at all. They had to be remembered, by hand,
 * as `supabase functions deploy …`, by whoever happened to know.
 *
 * That is how a repository ends up with green tests, a green gate, a green
 * deploy, and a production plane running code from some earlier week. The fix
 * for a step nobody can forget is a script, and the fix for a script that goes
 * stale is this file: add a function under supabase/functions/ and it must be
 * named in `deploy:supabase`, or this fails.
 */

import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const FUNCTIONS = join(ROOT, "supabase/functions");

/** Deployable functions: a directory with an index.ts, excluding _shared. */
const deployable = readdirSync(FUNCTIONS)
  .filter((name) => !name.startsWith("_"))
  .filter((name) => {
    try {
      return statSync(join(FUNCTIONS, name)).isDirectory()
        && statSync(join(FUNCTIONS, name, "index.ts")).isFile();
    } catch { return false; }
  });

describe("every edge function has a way to be deployed", () => {
  const script = String(pkg.scripts?.["deploy:supabase"] || "");

  test("there is a script that deploys them at all", () => {
    assert.ok(script, "no deploy:supabase script — the live plane is deployed by memory");
    assert.match(script, /supabase functions deploy/);
  });

  test("there are functions to deploy", () => {
    // Guards the guard: a moved directory would make the loop below vacuous.
    assert.ok(deployable.length >= 5, `found only ${deployable.length} functions — is the path right?`);
  });

  for (const name of deployable) {
    test(`${name} is named in deploy:supabase`, () => {
      const named = script.split(/\s+/).includes(name);
      assert.ok(
        named,
        `supabase/functions/${name}/index.ts exists and \`npm run deploy:supabase\` never deploys it. `
        + "A function nobody deploys runs last week's code in production.",
      );
    });
  }

  test("it deploys nothing that does not exist", () => {
    // The other direction: a renamed function leaving a ghost in the script
    // makes the whole command fail, and the failure names the wrong problem.
    /* THE SCRIPT IS A SHELL COMMAND, NOT ONE INVOCATION.
     *
     * `slice(3)` assumed a single `supabase functions deploy a b c`. On
     * 2026-09-06 the script became two commands joined by `&&`, to give
     * `stripe-webhook` alone `--no-verify-jwt`. (Corrected 2026-09-24: every
     * function needs the flag — each is its own gate — and the script is one
     * command again; this parse must keep handling either shape.) With the old parse `&&` read as a function name and
     * this assertion failed naming the wrong problem, which is precisely what
     * its own comment warns about one line above.
     *
     * The assertion is UNCHANGED and no less strict: every deployed name must
     * still be a real directory. Only the tokeniser learned that a `&&` splits
     * commands and that each command has its own `functions deploy` preamble. */
    const args = script
      .split(/&&|\|\|/)
      .flatMap((cmd) => {
        const m = cmd.match(/functions\s+deploy\s+([\s\S]*)$/);
        return m ? m[1].trim().split(/\s+/) : [];
      })
      .filter((a) => a && !a.startsWith("-"));
    for (const a of args) {
      assert.ok(
        deployable.includes(a),
        `deploy:supabase deploys "${a}", which is not a function in supabase/functions/`,
      );
    }
  });
});

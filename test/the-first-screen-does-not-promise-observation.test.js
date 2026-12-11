// The onboarding button may not promise what the control plane does not do.
//
// Found 2026-08-22 by audit. On the live Supabase plane `register_repo`
// (supabase/functions/workspace/index.ts) inserts workspace_id, full_name,
// default_branch and status. It never fetches the repository, never reads a
// file, never derives a stack — `observeRepository` exists only under base44/,
// and no `understanding`, `language`, `framework` or `package_manager` column
// exists in any migration. The button on the first screen a founder ever sees
// said "Register + observe", and the page then read
// `repository.language / .framework / .package_manager`, all permanently
// undefined there.
//
// Nothing was broken in the sense of throwing. The founder connected a repo,
// was told it had been observed, and got a routing string — the product
// reporting an understanding it does not have, at the exact moment its whole
// promise is that it understands their company.
//
// This test binds the wording to the plane, so the promise cannot drift back.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = readFileSync(join(ROOT, "src/pages/OnboardingSetup.jsx"), "utf8");

describe("the first screen does not promise observation it cannot deliver", () => {
  test("the word observe is conditioned on the plane, never unconditional", () => {
    const idx = PAGE.indexOf("Register + observe");
    assert.ok(idx > 0, "the register button has been reworded — this test must follow it");

    // The 400 characters around the label must decide by plane. `isSupabase` is
    // the file's own name for "which control plane answered".
    const around = PAGE.slice(Math.max(0, idx - 400), idx + 200);
    assert.match(around, /isSupabase/,
      'the button says "Register + observe" without asking which plane answered; '
      + "on Supabase nothing observes, so that is a promise the code cannot keep");
    assert.match(around, /Register repository/,
      "there is no non-observing label for the plane that does not observe");
  });

  test("the busy label is conditioned too — a spinner is a claim as well", () => {
    const idx = PAGE.indexOf("Observing…");
    assert.ok(idx > 0, "the busy label has been reworded — this test must follow it");
    const around = PAGE.slice(Math.max(0, idx - 300), idx + 300);
    assert.match(around, /isSupabase/,
      '"Observing…" is shown while nothing observes');
    assert.match(around, /Registering…/,
      "there is no honest busy label for the plane that only registers");
  });

  test("the success line still only claims a stack it actually received", () => {
    // This half was already right and must stay right: the message says
    // "observed <bits>" only when the response carried them.
    assert.match(PAGE, /bits\.length\s*\n?\s*\?\s*`Registered · observed/,
      "the success message no longer distinguishes a repo it read from one it merely recorded");
  });
});

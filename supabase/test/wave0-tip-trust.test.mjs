/**
 * Wave 0 tip-trust wiring — presence checks for S0a/S0b/S0c.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, "..", rel), "utf8");

test("done-when includes proof-note and gate helpers", () => {
  const src = read("functions/_shared/done-when.ts");
  assert.match(src, /doneWhenGate/);
  assert.match(src, /forbidUserJwtMachineMutation/);
  assert.match(src, /proof-note/);
  assert.match(src, /npm-test/);
});

test("iam includes create_objective as owner-only", () => {
  const src = read("functions/_shared/iam.ts");
  assert.match(src, /create_objective/);
  assert.match(src, /requireMachineCredential/);
});

test("health pings DB and can 503", () => {
  const src = read("functions/health/index.ts");
  assert.match(src, /serviceClient/);
  assert.match(src, /503/);
  assert.match(src, /db:/);
});

test("rls fail-closed migration exists", () => {
  const src = read("migrations/20260813023000_rls_fail_closed.sql");
  assert.match(src, /workspaces_anon_deny/);
  assert.match(src, /missions_authenticated_deny/);
});

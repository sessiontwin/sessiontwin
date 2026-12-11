/**
 * launchd has no shell profile. A service-env file must fill missing keys
 * so the company clock is not BLOCKED-ON-OPS. Existing env wins.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyMorningServiceEnv } from "../lib/watch.js";

test("service env fills SESSIONTWIN_SERVICE_TOKEN when unset; does not overwrite", () => {
  const home = mkdtempSync(join(tmpdir(), "morning-service-env-"));
  mkdirSync(join(home, ".morning"), { recursive: true });
  writeFileSync(
    join(home, ".morning", "sessiontwin-service.env"),
    "SESSIONTWIN_SERVICE_TOKEN=stsa_test_only\nSESSIONTWIN_WORKSPACE_ID=ws-from-file\n",
  );

  const empty = {};
  const filled = applyMorningServiceEnv(empty, { home });
  assert.equal(filled.applied, true);
  assert.equal(filled.filled, 2);
  assert.equal(empty.SESSIONTWIN_SERVICE_TOKEN, "stsa_test_only");

  const already = { SESSIONTWIN_SERVICE_TOKEN: "stsa_already" };
  applyMorningServiceEnv(already, { home });
  assert.equal(already.SESSIONTWIN_SERVICE_TOKEN, "stsa_already");

  rmSync(home, { recursive: true, force: true });
});

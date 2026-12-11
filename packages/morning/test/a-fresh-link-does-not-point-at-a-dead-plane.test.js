/**
 * A FRESH LINK MUST POINT AT A PLANE WHERE SOMETHING LIVES — AND ONLY ONE IT CHOSE.
 *
 * Measured 2026-08-21: `DEFAULT_API_BASE` in lib/cloud.js still said
 * "https://sessiontwin-ai.base44.app/api/functions", the plane the product had
 * left behind. On a FRESH machine `morning link --token … --workspace …`
 * without --api wrote that URL into cloud.json, printed "✓ Linked", and every
 * later call queried a graveyard. The fix then was a default naming the live
 * production project.
 *
 * 2026-10-24 (Apache-2.0 release, maintainer decision): the production project
 * ref is never a default anywhere. So the incident's lesson is kept and its
 * fix is replaced: a fresh link points at the plane its configuration names,
 * or at nothing — refused by name — and never at a plane nobody chose, dead or
 * alive. Guards (the refusal itself is test/a-plane-nobody-configured-is-
 * refused-by-name.test.js):
 *
 *   1. There is no default: with nothing configured the resolved base is "",
 *      and nothing anywhere resolves to the retired plane.
 *   2. cloud and companion resolve ONE plane, and the configured base passes
 *      companion's own redeem allowlist — a base the allowlist rejects is a
 *      base that cannot redeem.
 *   3. MORNING_SUPABASE_REF repoints both halves with the same knob.
 *   4. The end-to-end door: `morning link` with no --api, in a sandboxed HOME
 *      with MORNING_SUPABASE_REF set, WRITES that plane into cloud.json — the
 *      CLI routes the configuration into the file a worker later reads.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const MORNING_BIN = join(HERE, "..", "bin", "morning.js");

const REF = "test-plane-ref";
const CONFIGURED_BASE = `https://${REF}.supabase.co/functions/v1`;
const DEAD_BASE = "https://sessiontwin-ai.base44.app/api/functions";

const plane = await import("../lib/plane.js");
const companion = await import("../lib/companion.js");

const SAVED = { ref: process.env.MORNING_SUPABASE_REF, base: process.env.MORNING_API_BASE, home: process.env.MORNING_HOME };
let emptyHome;
beforeEach(() => {
  delete process.env.MORNING_SUPABASE_REF;
  delete process.env.MORNING_API_BASE;
  // An empty MORNING_HOME: the companion's last fallback is this machine's own link, and this process must have none.
  emptyHome = mkdtempSync(join(tmpdir(), "morning-deadplane-home-"));
  process.env.MORNING_HOME = emptyHome;
});
afterEach(() => {
  rmSync(emptyHome, { recursive: true, force: true });
  if (SAVED.home === undefined) delete process.env.MORNING_HOME; else process.env.MORNING_HOME = SAVED.home;
  if (SAVED.ref === undefined) delete process.env.MORNING_SUPABASE_REF; else process.env.MORNING_SUPABASE_REF = SAVED.ref;
  if (SAVED.base === undefined) delete process.env.MORNING_API_BASE; else process.env.MORNING_API_BASE = SAVED.base;
});

describe("a fresh link does not point at a dead plane", () => {
  it("there is no default plane: nothing configured resolves to nothing — never the retired plane", () => {
    assert.equal(plane.configuredApiBase(process.env, { packaged: false }), "",
      "a plane nobody configured must resolve to nothing, so every caller refuses by name");
    assert.equal(companion.pinnedApiBase(""), "", "the companion has no plane of its own either");
    const cloudSrc = readFileSync(join(HERE, "..", "lib", "cloud.js"), "utf8");
    assert.doesNotMatch(cloudSrc, /export const DEFAULT_API_BASE/, "a DEFAULT_API_BASE constant is back in lib/cloud.js");
    assert.notEqual(plane.configuredApiBase({ MORNING_SUPABASE_REF: REF }, { packaged: false }), DEAD_BASE);
  });

  it("cloud and companion resolve ONE plane, and the configured base passes companion's own redeem allowlist", () => {
    process.env.MORNING_SUPABASE_REF = REF;
    assert.equal(plane.configuredApiBase(process.env, { packaged: false }), CONFIGURED_BASE);
    assert.equal(companion.pinnedApiBase(""), CONFIGURED_BASE, "the companion pairs with a different plane than cloud calls go to");
    assert.equal(companion.isAllowedRedeemBase(CONFIGURED_BASE), true,
      `the configured base must be admitted by the product's own allowlist: ${CONFIGURED_BASE}`);
  });

  it("MORNING_SUPABASE_REF repoints the plane the same way it repoints companion's allowlist", () => {
    process.env.MORNING_SUPABASE_REF = "ref-override-probe";
    const base = plane.configuredApiBase(process.env, { packaged: false });
    assert.equal(base, "https://ref-override-probe.supabase.co/functions/v1",
      "an operator who repoints companion must repoint the base with the same knob, or the two halves talk to different planes");
    assert.equal(companion.isAllowedRedeemBase(base), true);
    assert.equal(companion.isAllowedRedeemBase(CONFIGURED_BASE), false, "the allowlist still admitted a plane that is no longer configured");
  });

  it("`morning link` without --api writes the CONFIGURED base into cloud.json on a fresh machine", () => {
    const home = mkdtempSync(join(tmpdir(), "morning-deadplane-"));
    try {
      const env = { ...process.env };
      // The point of the test is the CONFIGURATION — nothing else may pre-point the child.
      delete env.MORNING_API_BASE;
      delete env.SESSIONTWIN_API_BASE;
      delete env.MORNING_HOME; // the child's link lives in its own sandboxed HOME
      env.MORNING_SUPABASE_REF = REF;
      const r = spawnSync(
        process.execPath,
        [MORNING_BIN, "link", "--token", "stwin_test_token_value_padding_1234567890", "--workspace", "ws-fresh-machine"],
        {
          cwd: home,
          encoding: "utf8",
          timeout: 120_000,
          env: {
            ...env,
            HOME: home,
            MORNING_CREDENTIAL_STORE: "file",
            NO_COLOR: "1",
            /* 1ms: the post-link plan refresh must not become a real network
             * conversation from a test box. Link keeps the credential on a
             * failed refresh by design ("(link kept)"), so this only silences
             * the wire, it does not change what gets written. */
            MORNING_CLOUD_TIMEOUT_MS: "1",
          },
        },
      );
      const out = `${r.stdout || ""}${r.stderr || ""}`;
      assert.equal(r.status, 0, `link must succeed:\n${out}`);
      const cfg = JSON.parse(readFileSync(join(home, ".morning", "cloud.json"), "utf8"));
      assert.equal(
        cfg.api_base,
        CONFIGURED_BASE,
        `a fresh machine linked without --api must land on the configured plane, got ${cfg.api_base}`,
      );
      assert.notEqual(
        cfg.api_base,
        DEAD_BASE,
        "the dead Base44 base reached cloud.json — this is the exact incident this file exists to prevent",
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

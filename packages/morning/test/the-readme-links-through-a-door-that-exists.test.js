/**
 * THE README LINKS THROUGH A DOOR THAT EXISTS.
 *
 * A stranger who installs morning and follows its README has to link this Mac
 * before any mission can reach it. The README sent them to
 * "Settings → CLI → Create CLI token". The live plane is Supabase, and on it:
 *
 *   · the workspace function serves no `create_cli_token` action — the
 *     comment above `revoke_cli_token` in
 *     sessiontwin/supabase/functions/workspace/index.ts says why, and names
 *     `create_device_pair` + `complete_device_pair` as the minting path;
 *   · sessiontwin/src/lib/company-mac-state.js `canMintCliToken("supabase")`
 *     is false, so the button is not even rendered.
 *
 * The door that exists is `morning connect`: it prints a code, the owner
 * approves it at /settings?pair=<code>, and the credential arrives on the Mac.
 * The README never named it.
 *
 * The same drift sat in two more places: the usage text said `--api` defaults
 * to "the Base44 functions URL" (it was lib/cloud.js DEFAULT_API_BASE, a
 * Supabase functions base; since 2026-10-24 there is no default, and the usage
 * text says which settings name the plane and that none is configured), and both the README and `morning tick` told the
 * operator to mint `stsa_` through workspace `create_service_token`, an action
 * no edge function serves — the only mint on the Supabase plane is the
 * operator script sessiontwin/supabase/scripts/cutover-morning.mjs
 * (sessiontwin/supabase/functions/_shared/iam.ts says so, measured 2026-09-06).
 *
 * This suite pins the words a stranger reads, in the README and in what the
 * CLI prints, against those facts.
 */
import { test } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "morning.js");
const readme = readFileSync(join(ROOT, "README.md"), "utf8");

/** The README section between `## Link Mission Control` and the next `## `. */
function linkSection() {
  const start = readme.indexOf("## Link Mission Control");
  assert.ok(start >= 0, "the README has no `## Link Mission Control` section — the test cannot grade what it cannot find");
  const next = readme.indexOf("\n## ", start + 3);
  return readme.slice(start, next < 0 ? undefined : next);
}

/** Run the CLI unlinked, in a throwaway HOME, with no cloud credential in the env. */
function cli(args) {
  const home = mkdtempSync(join(tmpdir(), "morning-door-"));
  try {
    const env = { ...process.env, HOME: home, MORNING_HOME: "", MORNING_CREDENTIAL_STORE: "file" };
    for (const k of Object.keys(env)) {
      if (/^SESSIONTWIN_/.test(k) || k === "MORNING_API_BASE" || k === "MORNING_SUPABASE_REF") delete env[k];
    }
    const r = spawnSync(process.execPath, [BIN, ...args], {
      env, encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: r.status, out: `${r.stdout || ""}${r.stderr || ""}` };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe("the readme links through a door that exists", () => {
  test("the Link section leads with `morning connect` and the approval page it sends the owner to", () => {
    const s = linkSection();
    assert.match(s, /morning connect/, "the README never names the one link door the Supabase plane serves");
    assert.match(s, /\/settings\?pair=/, "the README does not say where the owner approves the code");
    const connectAt = s.indexOf("morning connect");
    const tokenAt = s.indexOf("morning link --token");
    if (tokenAt >= 0) {
      assert.ok(connectAt < tokenAt, "the token path is offered before the door that works");
      assert.match(s, /classic/i, "`morning link --token` must be labelled as the classic path, not the default");
    }
  });

  test("no README line offers a mint the live plane does not serve", () => {
    assert.doesNotMatch(readme, /Create CLI token/, "Settings → CLI → Create CLI token is not rendered on the Supabase plane");
    assert.doesNotMatch(readme, /create_service_token/, "workspace create_service_token is not an action on the Supabase plane");
  });

  test("the README names the operator-only stsa_ mint and both scopes the clock needs", () => {
    const row = readme.split("\n").find((l) => /SESSIONTWIN_SERVICE_TOKEN=stsa_/.test(l));
    assert.ok(row, "the F0 machine-token row is missing — the test cannot grade what it cannot find");
    assert.match(row, /cutover-morning\.mjs/);
    assert.match(row, /operator/i);
    assert.match(row, /workspace:read/);
    assert.match(row, /mission:enqueue/);
  });

  test("the usage text says where the API comes from, and it is not Base44", () => {
    const r = cli(["--help"]);
    assert.ok(/morning link/.test(r.out), `--help printed no usage at all (exit ${r.status}):\n${r.out}`);
    assert.doesNotMatch(r.out, /Base44/i, "the usage text still names a plane morning left");
    assert.match(r.out, /MORNING_SUPABASE_REF/, "the usage text should name the setting that configures the plane");
    assert.match(r.out, /none is configured — --api is required/, "with nothing configured the usage text must say so, not name a default");
    assert.doesNotMatch(r.out, /\.supabase\.co/, "the usage text names a concrete plane nobody configured");
    assert.doesNotMatch(r.out, /CLI token from Settings → CLI/, "Settings → CLI mints nothing on the Supabase plane");
  });

  test("`morning link --help` does not say Base44", () => {
    const r = cli(["link", "--help"]);
    assert.match(r.out, /morning link/);
    assert.doesNotMatch(r.out, /Base44/i);
  });

  test("an unlinked `morning tick` names the door, the operator mint and both scopes", () => {
    const r = cli(["tick"]);
    assert.equal(r.status, 1, `an unlinked tick must not exit 0:\n${r.out}`);
    assert.match(r.out, /BLOCKED-ON-OPS/);
    assert.match(r.out, /morning connect/, "the remedy for not linked is the door that exists");
    assert.match(r.out, /cutover-morning\.mjs/);
    assert.match(r.out, /workspace:read/);
    assert.match(r.out, /mission:enqueue/);
    assert.doesNotMatch(r.out, /create_service_token/, "the tick points the operator at an action nothing serves");
  });
});

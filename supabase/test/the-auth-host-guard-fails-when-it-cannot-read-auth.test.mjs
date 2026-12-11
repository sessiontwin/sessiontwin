/**
 * THE AUTH-REDIRECT HOST GUARD MUST FAIL, NOT VANISH, WHEN IT CANNOT READ `[auth]`.
 *
 * `auth-hands-a-session-only-to-a-host-we-intend.test.mjs` says a missing
 * `[auth]` section is "a finding, not a pass" and throws to prove it. Until
 * audit F141 it threw from inside two `describe()` bodies. On Node 22 a throw
 * there reports a top-level `not ok` and the run still exits 0 — the two
 * describes, and every assertion in them, simply stop existing. The measured
 * mutation: `[auth]` respelled `[ auth ]` (whitespace around a table key is
 * valid TOML, so Supabase still reads it) plus `site_url =
 * "https://evil.example"` — `# pass 7`, `# fail 0`, exit 0.
 *
 * This file grades that guard the only way the defect is visible: it copies
 * the guard into a throwaway tree laid out like this repository, rewrites the
 * copy's `config.toml`, runs the guard as its own process, and reads the exit
 * code. The control arm (config.toml unchanged) must exit 0, so a guard that
 * always fails is refused here as firmly as one that always passes.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SUPA = join(HERE, "..");
const REPO = join(SUPA, "..");
const GUARD = "auth-hands-a-session-only-to-a-host-we-intend.test.mjs";

/**
 * Run a copy of the guard against `mutate(config.toml)`. Returns the child's
 * exit status and combined output.
 * @param {(toml: string) => string} mutate
 */
function runGuardAgainst(mutate) {
  const root = mkdtempSync(join(tmpdir(), "auth-host-guard-"));
  try {
    mkdirSync(join(root, "supabase", "test"), { recursive: true });
    mkdirSync(join(root, "src", "lib"), { recursive: true });
    mkdirSync(join(root, "test"), { recursive: true });
    copyFileSync(join(HERE, GUARD), join(root, "supabase", "test", GUARD));
    // The guard takes describe from ../../test/loud-describe.js, like every plane suite.
    copyFileSync(join(REPO, "test", "loud-describe.js"), join(root, "test", "loud-describe.js"));
    copyFileSync(
      join(REPO, "src", "lib", "supabase-os-client.js"),
      join(root, "src", "lib", "supabase-os-client.js"),
    );
    const toml = readFileSync(join(SUPA, "config.toml"), "utf8");
    writeFileSync(join(root, "supabase", "config.toml"), mutate(toml));

    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT; // run as a standalone process, not a sub-report of this runner
    const r = spawnSync(process.execPath, [join(root, "supabase", "test", GUARD)], {
      env,
      encoding: "utf8",
      timeout: 60_000,
    });
    return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("the auth-redirect host guard fails, never vanishes, when [auth] is unreadable or respelled", () => {
  it("control: against the real config.toml the guard exits 0", () => {
    const r = runGuardAgainst((toml) => toml);
    assert.equal(r.status, 0, `the unmodified guard must pass on the real config.toml:\n${r.out}`);
  });

  it("`[ auth ]` (valid TOML) with a foreign site_url exits non-zero, naming the host", () => {
    const r = runGuardAgainst((toml) => {
      assert.match(toml, /^\[auth\]\s*$/m, "fixture drift: config.toml has no `[auth]` line to respell");
      assert.match(toml, /^site_url\s*=\s*"[^"]*"/m, "fixture drift: config.toml has no site_url line");
      return toml
        .replace(/^\[auth\]\s*$/m, "[ auth ]")
        .replace(/^site_url\s*=\s*"[^"]*"/m, 'site_url = "https://evil.example"');
    });
    assert.notEqual(r.status, 0, `a foreign site_url under \`[ auth ]\` exited 0:\n${r.out}`);
    assert.match(r.out, /evil\.example/, "the failure must name the foreign host, not merely fail");
  });

  it("with no [auth] header at all the guard exits non-zero", () => {
    const r = runGuardAgainst((toml) => {
      assert.match(toml, /^\[auth\]\s*$/m, "fixture drift: config.toml has no `[auth]` line to remove");
      return toml.replace(/^\[auth\]\s*$/m, "# [auth] removed");
    });
    assert.notEqual(r.status, 0, `a config.toml with no [auth] section exited 0:\n${r.out}`);
  });
});

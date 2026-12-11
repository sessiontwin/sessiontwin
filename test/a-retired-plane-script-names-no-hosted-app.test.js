/**
 * A retired-plane operator script names no hosted app; the operator names theirs.
 *
 * THE DEFECT (found 2026-10-24, by the verifier of the public-tree build). Two
 * operator scripts for the retired Base44 plane carried the hosted product's own
 * app, `sessiontwin-ai.base44.app`, as a literal:
 *
 *   - bin/live-smoke-cli.js minted a workspace and a CLI token on whatever app
 *     the operator's `base44` CLI is linked to, then POSTed that token to the
 *     hosted app's `report` function. Run by anyone else, their token went to
 *     someone else's app.
 *   - scripts/operator-oauth-bootstrap.sh told the operator to register GitHub
 *     and Google OAuth apps whose homepage and callbacks are the hosted site.
 *
 * Both are configuration now: LIVE_SMOKE_REPORT_URL and SITE_URL. Unset, each
 * refuses by name before any call or any secret is set.
 *
 * THE OBSERVABLES. The refusal is graded by what the process says and its exit
 * code, never by the absence of output: "the script never started" and "the
 * script refused" must not look alike (CLAUDE.md rules 4 and 5). The live smoke's
 * refusal is exit 3 with the variable named, where a missing guard would reach
 * `base44.functions.invoke` under plain node and die with a ReferenceError
 * (exit 1). The bootstrap runs with a PATH holding only `dirname`, so no
 * `base44`, `openssl` or network tool can be reached whatever the script does;
 * its refusal names SITE_URL, where a missing guard reaches the `base44` CLI
 * check and names that instead — and the set-SITE_URL control shows that check
 * is reached once the site is given, so the guard is not refusing everything.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, symlinkSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SMOKE = join(ROOT, "bin/live-smoke-cli.js");
const BOOTSTRAP = join(ROOT, "scripts/operator-oauth-bootstrap.sh");
const HOSTED_APP = /sessiontwin-ai\.base44\.app/;

test("neither script carries the hosted app as a literal", () => {
  for (const f of [SMOKE, BOOTSTRAP]) {
    const src = readFileSync(f, "utf8");
    assert.ok(src.length > 500, `harness failure: ${f} read ${src.length} bytes`);
    assert.doesNotMatch(src, HOSTED_APP, `${f} names the hosted app`);
  }
});

test("the CLI live smoke refuses with no report URL, before any call", () => {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME ?? "/tmp" };
  const r = spawnSync(process.execPath, [SMOKE], { cwd: ROOT, env, encoding: "utf8", timeout: 30_000 });
  assert.equal(r.error, undefined, `harness failure: node did not start (${r.error})`);
  assert.equal(r.status, 3, `exit ${r.status}, expected 3 (NOT MEASURED). stderr: ${r.stderr.slice(0, 400)}`);
  assert.match(r.stderr, /LIVE_SMOKE_REPORT_URL/, "the refusal names the variable");
  assert.doesNotMatch(r.stdout, /morning → Mission Control/, "nothing ran before the refusal");
});

test("the CLI live smoke refuses a report URL that is not a report endpoint", () => {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME ?? "/tmp", LIVE_SMOKE_REPORT_URL: "http://example.invalid/api/functions/report" };
  const r = spawnSync(process.execPath, [SMOKE], { cwd: ROOT, env, encoding: "utf8", timeout: 30_000 });
  assert.equal(r.error, undefined, `harness failure: node did not start (${r.error})`);
  assert.equal(r.status, 3, `exit ${r.status}: plain http must be refused. stderr: ${r.stderr.slice(0, 400)}`);
});

function bootstrap(extraEnv) {
  const bin = mkdtempSync(join(tmpdir(), "oauth-bootstrap-path-"));
  try {
    symlinkSync(execFileSync("bash", ["-c", "command -v dirname"], { encoding: "utf8" }).trim(), join(bin, "dirname"));
    return spawnSync("/bin/bash", [BOOTSTRAP], {
      cwd: ROOT,
      env: { PATH: bin, HOME: bin, ...extraEnv },
      encoding: "utf8",
      input: "",
      timeout: 30_000,
    });
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

test("the OAuth bootstrap refuses with no SITE_URL, before it touches a secret", () => {
  const r = bootstrap({});
  assert.equal(r.error, undefined, `harness failure: bash did not start (${r.error})`);
  assert.equal(r.status, 1, `exit ${r.status}. stderr: ${r.stderr.slice(0, 400)}`);
  assert.match(r.stderr, /set SITE_URL/, `the refusal names SITE_URL. stderr: ${r.stderr.slice(0, 400)}`);
  assert.doesNotMatch(r.stderr, /base44 CLI required/, "the site is checked before the CLI");
  assert.doesNotMatch(r.stdout, /Homepage URL/, "no instruction was printed");
});

test("the OAuth bootstrap refuses a SITE_URL with a path, and passes an origin on to the next check", () => {
  const withPath = bootstrap({ SITE_URL: "https://example.test/app" });
  assert.equal(withPath.status, 1);
  assert.match(withPath.stderr, /set SITE_URL/, `a path is refused. stderr: ${withPath.stderr.slice(0, 400)}`);

  const ok = bootstrap({ SITE_URL: "https://example.test/" });
  assert.equal(ok.error, undefined, `harness failure: bash did not start (${ok.error})`);
  assert.equal(ok.status, 1, `exit ${ok.status}`);
  assert.doesNotMatch(ok.stderr, /set SITE_URL/, "an origin with a trailing slash is accepted");
  assert.match(ok.stderr, /base44 CLI required/, `the next check is reached (no base44 on this PATH). stderr: ${ok.stderr.slice(0, 400)}`);
});

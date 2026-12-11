/**
 * A DIAGNOSTIC PROBES ONLY THE SITE IT IS GIVEN.
 *
 * `bin/judge-check.js` and `bin/live-assets-check.js` are read-only, but
 * until 2026-10-24 both defaulted to probing the hosted product's own site.
 * The code is open source now, so a self-hoster's `npm run judge-check`, or
 * the last step of their `npm run deploy:cf`, measured somebody else's deploy
 * and reported on it as if it were theirs. Unset is now NOT_MEASURED by name,
 * exit 3, before any request.
 *
 * The distinguishing observable: exit 3 AND the refusal sentence naming the
 * variable. The sentence also proves the script ran (CLAUDE.md rule 5) — a
 * script that never started exits non-zero too, but cannot print it.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/* A clean environment: no developer shell value can supply the site. And no
 * network, whatever the product does: `fetch` is replaced before the script
 * loads, so a regression that restores a built-in site fails here with
 * "test: no network" (exit not 3) instead of probing that site. */
const NO_NETWORK = "data:text/javascript," + encodeURIComponent(
  'globalThis.fetch = async () => { throw new Error("test: no network"); };',
);
function run(script, args = [], extra = {}) {
  const r = spawnSync(process.execPath, ["--import", NO_NETWORK, join(ROOT, "bin", script), ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...extra },
  });
  return { code: r.status, signal: r.signal, out: `${r.stdout || ""}\n${r.stderr || ""}`, error: r.error };
}

describe("judge-check with no JUDGE_SITE", () => {
  it("is NOT MEASURED by name, exit 3", () => {
    const r = run("judge-check.js");
    assert.equal(r.error, undefined, `HARNESS: judge-check did not start: ${r.error}`);
    assert.match(r.out, /judge-check: NOT MEASURED — JUDGE_SITE is not set/, `HARNESS or product: no refusal sentence:\n${r.out.slice(0, 600)}`);
    assert.equal(r.code, 3, r.out.slice(0, 600));
  });

  it("--local needs no site and does not refuse for want of one", () => {
    const r = run("judge-check.js", ["--local"]);
    assert.equal(r.error, undefined, `HARNESS: judge-check did not start: ${r.error}`);
    assert.match(r.out, /judge-check {2}\(local only\)/, `HARNESS: judge-check --local printed no header:\n${r.out.slice(0, 600)}`);
    assert.doesNotMatch(r.out, /JUDGE_SITE is not set/);
  });

  it("names no built-in site in code", () => {
    const src = readFileSync(join(ROOT, "bin/judge-check.js"), "utf8");
    assert.doesNotMatch(src, /JUDGE_SITE \?\? "https?:/);
  });
});

describe("live-assets-check with no argument and no LIVE_BASE", () => {
  it("is NOT_MEASURED by name, exit 3", () => {
    const r = run("live-assets-check.js");
    assert.equal(r.error, undefined, `HARNESS: live-assets-check did not start: ${r.error}`);
    assert.match(r.out, /live-assets-check: NOT_MEASURED — no origin to check/, `HARNESS or product: no refusal sentence:\n${r.out.slice(0, 600)}`);
    assert.equal(r.code, 3, r.out.slice(0, 600));
  });

  it("names no built-in origin in code", () => {
    const src = readFileSync(join(ROOT, "bin/live-assets-check.js"), "utf8");
    assert.doesNotMatch(src, /LIVE_BASE \|\| "https?:/);
  });
});

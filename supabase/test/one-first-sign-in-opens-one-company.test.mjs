/**
 * ONE FIRST SIGN-IN OPENS ONE COMPANY (F89).
 *
 * The workspace function opens a company for a newly admitted person on them
 * first call: `workspaceForEmail`, then an insert, two round trips with
 * nothing between them and no unique column under them. Them first requests
 * arriving together (two tabs, a retry, parallel boot calls) each looked,
 * each found nothing, each inserted — four requests, four companies named
 * "Company", only the oldest ever reachable, the rest orphans the user must later
 * delete by name one at a time.
 *
 * The fix is in the database, where two requests cannot race it:
 * `workspaces.signup_email` is UNIQUE and the first-sign-in insert sets it.
 * The fake copies that one constraint; this file pins it against the
 * migration so the copy cannot outlive the schema.
 *
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PROBE = join(REPO_ROOT, "test", "harness", "supabase-plane", "first-sign-in-race-probe.mjs");
const MIGRATIONS = join(REPO_ROOT, "supabase", "migrations");

let cached = null;
function probe() {
  if (cached) return cached;
  try {
    const out = execFileSync("deno", ["run", "-A", PROBE], {
      cwd: REPO_ROOT, encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
    });
    cached = { denoAvailable: true, results: JSON.parse(out.trim().split("\n").pop()) };
  } catch (err) {
    if (/ENOENT|not found/i.test(String(err?.message))) cached = { denoAvailable: false, results: null };
    else throw err;
  }
  return cached;
}

describe("a newly admitted person's first calls — the real handler", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe().denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handler never ran. This is not a pass.");
  });

  it("the control: two calls one after the other open one company", () => {
    const p = probe();
    if (!p.denoAvailable) return;
    assert.deepEqual(p.results.sequential.statuses, [200, 200]);
    assert.equal(p.results.sequential.companies_for_one_person, 1);
  });

  it("four first calls sent together open one company, and all four are answered", () => {
    const p = probe();
    if (!p.denoAvailable) return;
    const r = p.results.burst_of_4;
    assert.equal(r.companies_for_one_person, 1, `companies minted for one first sign-in: ${JSON.stringify(r)}`);
    assert.deepEqual(r.statuses, [200, 200, 200, 200], JSON.stringify(r));
    assert.equal(r.listed_ids, 1, `every reply names the same company: ${JSON.stringify(r)}`);
  });
});

describe("the constraint the fix stands on is in the schema", () => {
  it("a migration makes workspaces.signup_email UNIQUE", () => {
    const sql = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql"))
      .map((f) => readFileSync(join(MIGRATIONS, f), "utf8")).join("\n");
    assert.match(sql, /alter table public\.workspaces\s+add column if not exists signup_email text;/);
    assert.match(sql, /add constraint workspaces_signup_email_key unique \(signup_email\)/);
  });

  it("the first-sign-in insert sets signup_email, and a 23505 reads the winner's company", () => {
    const src = readFileSync(join(REPO_ROOT, "supabase", "functions", "workspace", "index.ts"), "utf8");
    const at = src.indexOf('await sr.from("workspaces").insert({');
    assert.ok(at > 0, "the first-sign-in insert is where this file expects it");
    const block = src.slice(at, at + 1600);
    assert.match(block, /signup_email: email,/);
    assert.match(block, /createErr\?\.code[^\n]*=== "23505"/);
    assert.match(block, /opened = await workspaceForEmail\(sr, email\)/);
  });
});

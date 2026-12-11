/**
 * A PLAN FOR AN OBJECTIVE THAT IS NOT HERE IS "NOT FOUND", NOT "NOT WAITING".
 *
 * `propose_plan` answered an empty compare-and-set with 409 "that objective is
 * not waiting for a plan (it has one, has a proposal, or was decided)" — also
 * when the id does not exist, or belongs to another company. That sentence
 * asserts three facts about an objective the caller cannot see, where every
 * other body-id door answers 404 "not found in this workspace". Measured on
 * the real handler (audit F198): workspace B's objective id -> 409 not_waiting.
 *
 * The fix re-reads the objective by id and workspace when the CAS takes no
 * row: absent -> 404, present -> the existing 409 not_waiting, and a re-read
 * that failed -> 500, never either of the two facts.
 *
 * Drives the REAL `workspace` handler under Deno with `Deno.serve`
 * intercepted, against `test/harness/supabase-plane/supabase-fake.js`.
 * `denoAvailable: false` means nothing ran: NOT_MEASURED, never a quiet pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");

const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const { resetSupabaseFake, seedWorkspace, seedObjective, dump } = fake;
const { hashCliToken } = await import(BASE + "supabase/functions/_shared/cli-token.ts");
globalThis.fetch = (...a) => { throw new Error("unexpected fetch " + a[0]); };
const realServe = Deno.serve;
let handler = null;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(BASE + "supabase/functions/workspace/index.ts");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
const CLI = "stwin_propose_plan_404_0001";
const PLAN = [
  { goal: "Add the invoice export endpoint", title: "Endpoint", done_when: "npm-test" },
  { goal: "Link the export from the billing page", title: "Link", done_when: "npm-test" },
];
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + CLI },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, reason: j?.reason ?? null, error: j?.error ?? null };
};
resetSupabaseFake();
const a = seedWorkspace({ owner_email: "a@example.com", member_emails: ["a@example.com"], plan: "founder", cli_token_hash: await hashCliToken(CLI) });
const b = seedWorkspace({ owner_email: "b@example.com", member_emails: ["b@example.com"], plan: "founder" });
const bObjective = seedObjective(b.id, { statement: "B's objective" });
const aProposed = seedObjective(a.id, { statement: "A's objective with a proposal", proposed_plan: PLAN });
const R = {
  other_company: await call({ action: "propose_plan", workspace_id: a.id, objective_id: bObjective.id, plan: PLAN }),
  nonexistent: await call({ action: "propose_plan", workspace_id: a.id, objective_id: "00000000-0000-4000-8000-000000000000", plan: PLAN }),
  already_proposed: await call({ action: "propose_plan", workspace_id: a.id, objective_id: aProposed.id, plan: PLAN }),
};
const bAfter = dump("objectives").find((o) => o.id === bObjective.id);
R.b_unchanged = bAfter.proposed_plan == null && bAfter.plan == null;
R.approvals = dump("approvals").length;
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "propose-plan-404-"));
writeFileSync(join(dir, "probe.mjs"), PROBE);
let denoAvailable = true;
let R = null;
try {
  const out = execFileSync(
    "deno",
    ["run", "-A", "--quiet", "--no-lock", "--config", CONFIG, join(dir, "probe.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 170_000, stdio: ["ignore", "pipe", "pipe"] },
  );
  R = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message)) && !err?.stderr) denoAvailable = false;
  else throw new Error(`${err?.message}\n--- probe stderr ---\n${err?.stderr || ""}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    assert.ok(R, "the probe reported nothing");
  });
});

describe("control: an objective here that already has a proposal is not waiting", () => {
  it("409 not_waiting", () => {
    assert.equal(R.already_proposed.status, 409);
    assert.equal(R.already_proposed.reason, "not_waiting");
  });
});

describe("an objective that is not in this workspace is not found", () => {
  it("another company's objective id -> 404, and its row is untouched", () => {
    assert.equal(R.other_company.status, 404, JSON.stringify(R.other_company));
    assert.doesNotMatch(String(R.other_company.error), /not waiting/);
    assert.equal(R.b_unchanged, true);
  });
  it("an id that does not exist -> 404", () => {
    assert.equal(R.nonexistent.status, 404, JSON.stringify(R.nonexistent));
  });
  it("no approval was raised for any of them", () => {
    assert.equal(R.approvals, 0);
  });
});

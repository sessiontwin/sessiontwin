/**
 * A RULE THAT STILL BINDS IS NOT HIDDEN BEHIND RETIRED ONES.
 *
 * `os` read the 60 newest policies of ANY status, and PoliciesView keeps only
 * the non-retired ones. One active rule written first, then 60 newer retired
 * rows -> the payload held 60 retired rows and no active one, and the page
 * said "No policies. You have written no rules" while `advance` (which reads
 * status = active on its own) kept holding their work under the rule the user could
 * no longer see or retire (audit F243). `policies_truncated: true` was sent;
 * the page never read it.
 *
 * The fix, two halves:
 *   · `os` reads active rules on their own (cap + 1) and fills the rest of the
 *     window with the newest retired rows, so a retired row can never displace
 *     an active one, and the cap bit is a measurement;
 *   · `writtenPolicies` never answers the empty-rulebook sentence for a list
 *     the plane says was cut: that is Unknown.
 *
 * The plane half drives the REAL `workspace` handler under Deno with
 * `Deno.serve` intercepted, against
 * `test/harness/supabase-plane/supabase-fake.js`. `denoAvailable: false`
 * means nothing ran: NOT_MEASURED, never a quiet pass.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");
const VIEW = join(REPO_ROOT, "src", "components", "os", "views", "PoliciesView.jsx");

const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const { resetSupabaseFake, seedWorkspace, seedTenantRow } = fake;
globalThis.fetch = (...a) => { throw new Error("unexpected fetch " + a[0]); };
const realServe = Deno.serve;
let handler = null;
Deno.serve = (h) => { handler = h; return { finished: Promise.resolve() }; };
await import(BASE + "supabase/functions/workspace/index.ts");
Deno.serve = realServe;
Deno.env.set("SUPABASE_URL", "http://fake.local");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "fake");
console.error = () => {};
const OWNER = "founder@example.com";
const T0 = Date.parse("2026-09-01T00:00:00.000Z");
const at = (i) => new Date(T0 + i * 60_000).toISOString();
const call = async (body) => {
  const res = await handler(new Request("http://fn/workspace", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + OWNER },
    body: JSON.stringify(body),
  }));
  let j = null; try { j = JSON.parse(await res.text()); } catch {}
  return { status: res.status, body: j || {} };
};
async function scenario({ active = 0, retiredNewer = 0 }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  for (let i = 0; i < active; i++) {
    seedTenantRow("policies", ws.id, { kind: "ask_before_repo", params: { repo: "acme/billing" }, status: "active", created_at: at(i) });
  }
  for (let i = 0; i < retiredNewer; i++) {
    seedTenantRow("policies", ws.id, { kind: "ask_before_department", params: { department_id: "legal" }, status: "retired", retired_at: at(500 + i), created_at: at(100 + i) });
  }
  const os = await call({ action: "os", workspace_id: ws.id });
  const pol = os.body?.brief?.policies || os.body?.policies || [];
  return {
    status: os.status,
    rows: pol.length,
    active_in_payload: pol.filter((p) => p.status !== "retired").length,
    retired_in_payload: pol.filter((p) => p.status === "retired").length,
    truncated: os.body?.data_limits?.policies_truncated ?? null,
  };
}
const R = {};
R.control_59_retired = await scenario({ active: 1, retiredNewer: 59 });
R.hidden_60_retired = await scenario({ active: 1, retiredNewer: 60 });
R.active_61 = await scenario({ active: 61 });
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "active-policy-not-hidden-"));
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

function loadWritten() {
  const src = readFileSync(VIEW, "utf8");
  const start = src.indexOf("export function writtenPolicies");
  const end = src.indexOf("export function learnedPrecedents");
  assert.ok(start >= 0 && end > start, "writtenPolicies missing from PoliciesView");
  const slice = src.slice(start, end).replace(/^export /gm, "");
  return new Function(`${slice}\nreturn { writtenPolicies };`)().writtenPolicies;
}

describe("the probe ran at all", () => {
  it("deno is installed, or every plane assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
    for (const k of ["control_59_retired", "hidden_60_retired", "active_61"]) {
      assert.ok(R && R[k], `${k} did not run`);
      assert.equal(R[k].status, 200, k);
    }
  });
});

describe("control: under the cap the active rule was always there", () => {
  it("1 active + 59 retired: the rule is in the payload", () => {
    assert.equal(R.control_59_retired.active_in_payload, 1);
  });
});

describe("retired rows do not displace an active rule", () => {
  it("1 active + 60 newer retired: the active rule is in the payload", () => {
    assert.equal(R.hidden_60_retired.active_in_payload, 1, JSON.stringify(R.hidden_60_retired));
  });
  it("the payload stays within the cap, and says the retired list was cut", () => {
    assert.ok(R.hidden_60_retired.rows <= 60);
    assert.equal(R.hidden_60_retired.truncated, true);
  });
  it("exactly the cap is not called cut: the bit is measured, not guessed from loaded >= cap", () => {
    assert.equal(R.control_59_retired.rows, 60);
    assert.equal(R.control_59_retired.truncated, false);
  });
  it("more active rules than the cap: the cap bit is measured", () => {
    assert.equal(R.active_61.active_in_payload, 60);
    assert.equal(R.active_61.truncated, true);
  });
});

describe("the page never calls a cut list an empty rulebook", () => {
  it("only retired rows, list cut -> Unknown, not 'No policies'", () => {
    const writtenPolicies = loadWritten();
    const w = writtenPolicies([{ id: "r1", status: "retired" }], true);
    assert.equal(w.state, "unknown");
    assert.doesNotMatch(w.emptyLine, /No policies/);
    assert.match(w.emptyLine, /Unknown/);
  });
  it("control: an uncut list with no rules is still the empty rulebook", () => {
    const writtenPolicies = loadWritten();
    const w = writtenPolicies([{ id: "r1", status: "retired" }], false);
    assert.equal(w.state, "empty");
    assert.match(w.emptyLine, /No policies/);
  });
  it("PoliciesView passes the plane's policies_truncated into writtenPolicies", () => {
    const src = readFileSync(VIEW, "utf8");
    assert.match(src, /writtenPolicies\(policies, snapshot\?\.data_limits\?\.policies_truncated === true\)/);
  });
});

/**
 * A COLD-START BAR COMES FROM THE REPOSITORY THE MISSION RUNS IN.
 *
 * `advance` gives an objective's first mission a bar derived from what a
 * repository was OBSERVED to be (`verifierFromRepositoryEdge`,
 * `a-cold-start-has-something-to-prove.test.mjs`). It handed that derivation
 * EVERY registered repository, and the derivation returns the first one with
 * observed tests. So an employee bound to `acme/web` — an npm repo with no
 * tests observed, which should get no bar at all — had its first mission
 * graded by `pytest`, because `acme/api` (poetry, tests present) was
 * registered first. That is the first verdict a stranger sees, graded against
 * a repository the work never touched: a wrong verifier fails work that
 * succeeded, which is worse than no verifier.
 *
 * The fix hands the derivation only the rows naming the mission's own repo
 * (`repoNameKey`, GitHub's case-insensitive match).
 *
 * Measured on the REAL handler under Deno with `Deno.serve` intercepted,
 * against `test/harness/supabase-plane/supabase-fake.js`, on the mission row
 * the handler wrote. `denoAvailable: false` means nothing ran: NOT_MEASURED.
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
const kit = await import(BASE + "test/harness/supabase-plane/workspace-probe-kit.mjs");
const { resetSupabaseFake, seedWorkspace, seedRepository, seedAgent, seedObjective, dump } = fake;
const handler = await kit.loadWorkspaceHandler("cold-start-bar-repo");
const call = kit.workspaceCaller(handler);
const OWNER = "founder@example.com";

async function scenario(boundTo) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder", runs_used: 0 });
  /* Registered in this order on purpose: the repo with observed tests first. */
  seedRepository(ws.id, "acme/api", {
    package_manager: "poetry", language: "Python", has_tests: true,
    created_at: "2026-09-01T00:00:00.000Z",
  });
  seedRepository(ws.id, "acme/web", {
    package_manager: "npm", language: "JavaScript", has_tests: false,
    created_at: "2026-09-02T00:00:00.000Z",
  });
  const agent = seedAgent(ws.id, {
    display_name: "Ada", status: "active", repo: boundTo, executor_uri: "cli://claude-code",
  });
  seedObjective(ws.id, {
    id: "obj-1", status: "open", statement: "Make the signup page faster", owner_agent_id: agent.id,
  });
  const res = await call({ action: "advance", workspace_id: ws.id }, OWNER);
  const missions = dump("missions");
  return {
    status: res.status,
    advanced: (res.body.advanced || []).length,
    skipped: res.body.skipped || [],
    blocked: res.body.blocked || [],
    missions: missions.map((m) => ({ repo: m.repo, done_when: m.done_when ?? null, summary: m.summary })),
  };
}

const R = {
  web: await scenario("acme/web"),
  webCase: await scenario("Acme/Web"),
  api: await scenario("acme/api"),
};
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "cold-start-bar-repo-"));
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
  });
  for (const k of ["web", "webCase", "api"]) {
    it(`${k}: advance answered 200 and enqueued exactly one mission`, () => {
      assert.equal(R?.[k]?.status, 200, JSON.stringify(R?.[k]));
      assert.equal(R[k].missions.length, 1, JSON.stringify(R[k]));
    });
  }
});

describe("an employee bound to a repo with no observed tests gets no bar", () => {
  it("the mission runs in acme/web", () => {
    assert.equal(R.web.missions[0].repo, "acme/web");
  });

  it("and is not graded by another repository's pytest", () => {
    assert.notEqual(
      R.web.missions[0].done_when, "pytest",
      "the first mission in acme/web (npm, no tests observed) was given acme/api's bar: "
      + JSON.stringify(R.web.missions[0]),
    );
    assert.equal(R.web.missions[0].done_when, null, "nothing observed in acme/web means no bar");
  });

  it("and its summary does not cite another repository as the source of a bar", () => {
    assert.doesNotMatch(R.web.missions[0].summary || "", /bar from/i, R.web.missions[0].summary);
  });

  it("the binding is matched the way GitHub matches names (case-insensitive)", () => {
    assert.equal(R.webCase.missions[0].done_when, null, JSON.stringify(R.webCase.missions[0]));
  });
});

describe("CONTROL — an employee bound to the repo with observed tests still gets its bar", () => {
  it("acme/api (poetry, tests present) ⇒ pytest, cited", () => {
    assert.equal(R.api.missions[0].repo, "acme/api");
    assert.equal(R.api.missions[0].done_when, "pytest", JSON.stringify(R.api.missions[0]));
    assert.match(R.api.missions[0].summary || "", /bar from acme\/api/);
  });
});

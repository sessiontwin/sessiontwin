/**
 * REPORT `start` FINDS THE REPOSITORY, WHATEVER ITS CASE.
 *
 * `morning run` sends the repository lowercased (`morning/lib/repo.js`), and
 * `register_repo` keeps GitHub's own spelling. `report start` compared the two
 * with `.eq("full_name", repo)`, so `morning run` on a repository registered as
 * `Acme/WebApp` was answered 403 "repository not registered for this
 * workspace" — the founder's first mission on any repository with a capital
 * letter never reached the cloud. Measured on main before the fix: the
 * `lower` scenario below answered 403 `repo_allowed: false`.
 *
 * `scan_result` already resolves the repository with `registeredRowNaming`
 * (F91, `one-github-repository-is-one-name-whatever-its-case.test.mjs`);
 * `start` now does the same over the workspace's ACTIVE rows, and the mission
 * carries the registered spelling, so every later reader finds one name.
 *
 * The probe drives the real `register_repo` and `start` handlers.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { planeProbeResults } from "./lib/plane-probe.mjs";

let probe;
let S;
before(() => {
  probe = planeProbeResults("report-start-repo-case");
  S = probe.results?.scenarios || {};
});

describe("report start, on a repository registered in GitHub's spelling", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handlers never ran. This is not a pass.");
  });

  it("the fixture registered \"Acme/WebApp\" in GitHub's spelling", () => {
    if (!probe.denoAvailable) return;
    assert.equal(S.lower.register.status, 200);
    assert.equal(S.lower.register.full_name, "Acme/WebApp");
  });

  it("a lowercased repo from morning starts the mission, not 403 repository not registered", () => {
    if (!probe.denoAvailable) return;
    const r = S.lower.start;
    assert.equal(r.status, 200, `start("acme/webapp") answered ${JSON.stringify(r)}`);
    assert.equal(r.ok, true);
    assert.ok(r.mission_id, "a started mission has an id");
    assert.equal(r.runsUsed, 1, "the started run is counted once");
  });

  it("the mission carries the registered spelling, not the one morning sent", () => {
    if (!probe.denoAvailable) return;
    const r = S.lower.start;
    assert.deepEqual(r.mission && { repo: r.mission.repo, status: r.mission.status },
      { repo: "Acme/WebApp", status: "running" });
    assert.equal(r.route_repo, "Acme/WebApp", "the response names the repository the mission carries");
  });

  it("the exact spelling still starts, and still stores that spelling", () => {
    if (!probe.denoAvailable) return;
    const r = S.exact.start;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.mission?.repo, "Acme/WebApp");
  });
});

describe("report start still refuses a repository this workspace has not registered", () => {
  it("an unregistered name is 403 repo_allowed:false, nothing is started, and the run is handed back", () => {
    if (!probe.denoAvailable) return;
    const r = S.unknown.start;
    assert.equal(r.status, 403, JSON.stringify(r));
    assert.equal(r.repo_allowed, false);
    assert.equal(r.missionsInWorkspace, 0);
    assert.equal(r.runsUsed, 0, "a refused start must not spend a run");
  });

  it("an archived registration is not an active one, whatever its case", () => {
    if (!probe.denoAvailable) return;
    const r = S.archived.start;
    assert.equal(r.status, 403, JSON.stringify(r));
    assert.equal(r.repo_allowed, false);
    assert.equal(r.missionsInWorkspace, 0);
  });

  it("an archived exact spelling beside an active one resolves to the ACTIVE row", () => {
    if (!probe.denoAvailable) return;
    const r = S.both.start;
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(r.mission?.repo, "gamma/lib", "the mission must carry the active row's spelling");
  });

  it("a repository registered in ANOTHER workspace is not registered in this one", () => {
    if (!probe.denoAvailable) return;
    const r = S.foreign.start;
    assert.equal(r.status, 403, JSON.stringify(r));
    assert.equal(r.repo_allowed, false);
    assert.equal(r.missionsInWorkspace, 0);
  });
});

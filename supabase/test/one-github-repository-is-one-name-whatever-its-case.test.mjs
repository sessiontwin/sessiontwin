/**
 * ONE GITHUB REPOSITORY IS ONE NAME, WHATEVER ITS CASE.
 *
 * GitHub resolves `Acme/WebApp` and `acme/webapp` to the same repository, the
 * A3 picker registers GitHub's own spelling, and `claim.ts normalizeRepoId`
 * already matches machine and mission repos case-insensitively. Three other
 * readers did not agree (found 2026-09-28, F91):
 *
 *   - `register_repo` looked up and inserted the name as given, over a
 *     case-sensitive `unique (workspace_id, full_name)`, so a second spelling
 *     was a second active row;
 *   - `company_map` lowercased the name it searched for and `.eq`-compared it
 *     with the stored mixed-case one: "repository not registered" about a
 *     repository that is registered;
 *   - `report scan_result` did the same with `mission.repo`, so a scan of a
 *     mixed-case repository was refused 409 and its map thrown away.
 *
 * The probe drives the real handlers; the resolvers are exercised directly.
 * `denoAvailable: false` is NOT_MEASURED, never a pass.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { repoNameCaseProbeResults } from "./lib/repo-name-case-probe.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const snap = await import(pathToFileURL(join(ROOT, "functions/_shared/os-snapshot.ts")).href);

let probe;
before(() => { probe = repoNameCaseProbeResults(); });

describe("a repository registered as GitHub spells it — the real handlers", () => {
  it("deno is present, or this file proves nothing and says so", () => {
    assert.ok(probe.denoAvailable,
      "UNVERIFIED: deno is not installed, so the real handlers never ran. This is not a pass.");
  });

  it("the fixture registered \"Acme/WebApp\" in GitHub's spelling", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.register.status, 200);
    assert.equal(probe.results.register.full_name, "Acme/WebApp");
  });

  it("company_map does not call a registered repository unregistered", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.mapBeforeScan;
    assert.equal(r.status, 200,
      `company_map answered ${JSON.stringify(r)} for a repository registered as "Acme/WebApp"`);
    assert.equal(r.map_loaded, false, "no scan has run yet: the map is absent, not {}");
  });

  it("the scan of that repository is stored, not refused 409 and thrown away", () => {
    if (!probe.denoAvailable) return;
    assert.equal(probe.results.scanSeeded, true, "the scan mission fixture was not inserted");
    assert.equal(probe.results.scanMissionRepo, "Acme/WebApp");
    assert.equal(probe.results.claimed, true, `claim: ${JSON.stringify(probe.results.claim)}`);
    const r = probe.results.scanResult;
    assert.equal(r.status, 200, `scan_result answered ${JSON.stringify(r)} for a scan of a registered repository`);
    assert.equal(probe.results.storedMaps, 1);
  });

  it("the stored map is reachable by either spelling", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.mapAfterScan;
    assert.equal(r.status, 200, `company_map("acme/webapp") answered ${JSON.stringify(r)}`);
    assert.equal(r.map_loaded, true);
  });

  it("registering the other spelling is \"already registered\", not a second row", () => {
    if (!probe.denoAvailable) return;
    const r = probe.results.registerLowercase;
    assert.equal(r.status, 200);
    assert.equal(r.already_registered, true, `register_repo("acme/webapp") answered ${JSON.stringify(r)}`);
    assert.equal(r.full_name, "Acme/WebApp", "the row keeps the spelling it was registered with");
    assert.deepEqual(probe.results.rowsAfterBothSpellings, [{ full_name: "Acme/WebApp", status: "active" }]);
  });
});

describe("the resolvers read one repository as one repository", () => {
  const one = [{ full_name: "Acme/WebApp", status: "active" }];
  /* Rows a workspace may already hold from before the fix. */
  const legacyPair = [
    { full_name: "Acme/WebApp", status: "active" },
    { full_name: "acme/webapp", status: "active" },
  ];

  it("isRegisteredRepo matches the other spelling", () => {
    assert.equal(snap.isRegisteredRepo("acme/webapp", one), true);
    assert.equal(snap.isRegisteredRepo("ACME/WEBAPP", one), true);
    assert.equal(snap.isRegisteredRepo("acme/other", one), false);
  });

  it("a named repository resolves to its registered spelling", () => {
    assert.equal(snap.resolveMachineRepo({ bodyRepo: "acme/webapp", registered: one }), "Acme/WebApp");
  });

  it("a name nobody registered is still returned as given (the caller refuses it)", () => {
    assert.equal(snap.resolveMachineRepo({ bodyRepo: "Other/Thing", registered: one }), "Other/Thing");
    assert.equal(snap.isRegisteredRepo("Other/Thing", one), false);
  });

  it("two rows that differ only by case are one repository, not two", () => {
    assert.equal(snap.resolveMachineRepo({ registered: legacyPair }), "Acme/WebApp");
  });

  it("two different repositories are still two — nothing is invented", () => {
    assert.equal(snap.resolveMachineRepo({
      registered: [...one, { full_name: "acme/api", status: "active" }],
    }), null);
  });
});

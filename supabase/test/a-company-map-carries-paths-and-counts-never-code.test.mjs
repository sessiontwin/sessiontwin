/**
 * Stage 3 — the repo scan. A scan is a machine mission with a deterministic
 * executor; its artifact is a map of paths, counts and digests, and the door
 * refuses a payload carrying file contents rather than trimming it.
 *
 * Pinned: the kind literal agrees across _shared/repo-scan.ts, the migration
 * and every report predicate; the old-worker guarantee (kind hides + explicit
 * declaration); every refusal in start_repo_scan precedes reserve_mission_run;
 * scan_result rides the claim-token seam and never writes verdicts; the map
 * gate's whole §38 contract.
 *
 * Refusal codes named (the enumerator's ratchet): map_not_object,
 * map_schema_unknown, map_too_large, map_no_areas, map_area_malformed,
 * map_carries_contents, scan_result_wrong_kind, scan_repo_unregistered,
 * scan_worker_required.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const rs = await import(
  pathToFileURL(join(ROOT, "functions/_shared/repo-scan.ts")).href
);

const migrationName = readdirSync(join(ROOT, "migrations"))
  .find((f) => f.includes("a_company_map_is_derived_on_her_machine"));
const migration = read(join("migrations", migrationName));
const report = read("functions/report/index.ts");
const workspace = read("functions/workspace/index.ts");

const goodMap = {
  schema: "sessiontwin.company_map.v1",
  areas: [
    { path: "src/lib", files: 46, language: "javascript", tests: false },
    { path: "supabase/functions", files: 52, language: "typescript", tests: false },
  ],
};

describe("the kind is listed, never widened, and everyone agrees on it", () => {
  it("one literal across module, migration and handlers", () => {
    assert.equal(rs.SCAN_QUEUE_KIND, "scan_queue");
    assert.match(migration, /'machine_queue', 'fleet_queue', 'scan_queue'/);
    assert.match(workspace, /kind: SCAN_QUEUE_KIND/);
    assert.match(report, /isScanMission/);
  });

  it("a scan is claim-capped like machine_queue — three dead scanners are broken, not unlucky", () => {
    assert.match(migration, /kind = 'fleet_queue' or claim_count < 3/);
    const calls = { count: 0 };
    const capped = rs.isClaimableScanMission(
      { kind: "scan_queue", claim_count: 3 },
      (m) => { calls.count += 1; return Number(m.claim_count) < 3; },
    );
    assert.equal(capped, false);
    assert.equal(calls.count, 1, "the cap question is delegated, not re-derived");
  });

  it("an old worker sees no scan and is refused by name when it asks for one", () => {
    assert.equal(rs.workerAcceptsScan({ tools: ["cli://claude-code"] }), false);
    assert.equal(rs.workerAcceptsScan({ scan: true }), true);
    assert.equal(rs.workerAcceptsScan({ tools: ["scan"] }), true);
    assert.equal(rs.workerAcceptsScan({ scan: "yes" }), false, "only a real declaration counts");
    const refusal = rs.scanWorkerRefusal("m-scan");
    assert.equal(refusal.reason, "scan_worker_required");
    assert.match(report, /scanWorkerRefusal\(mission\.id\), 409/);
  });
});

describe("checkCompanyMap — paths and counts, never code", () => {
  it("accepts the honest shape", () => {
    assert.deepEqual(rs.checkCompanyMap(goodMap), { ok: true });
  });

  it("refuses the wrong shapes by name", () => {
    assert.equal(rs.checkCompanyMap(null).reason, "map_not_object");
    assert.equal(rs.checkCompanyMap([]).reason, "map_not_object");
    assert.equal(rs.checkCompanyMap({ schema: "v2", areas: [{ path: "x" }] }).reason, "map_schema_unknown");
    assert.equal(rs.checkCompanyMap({ schema: rs.COMPANY_MAP_SCHEMA, areas: [] }).reason, "map_no_areas");
    assert.equal(rs.checkCompanyMap({ schema: rs.COMPANY_MAP_SCHEMA, areas: [{ files: 3 }] }).reason, "map_area_malformed");
  });

  it("a payload carrying file contents is refused, not trimmed", () => {
    for (const banned of ["content", "contents", "source", "body", "text", "code"]) {
      const out = rs.checkCompanyMap({
        schema: rs.COMPANY_MAP_SCHEMA,
        areas: [{ path: "src/lib", [banned]: "export function secret() {}" }],
      });
      assert.equal(out.ok, false);
      assert.equal(out.reason, "map_carries_contents");
    }
  });

  it("a renamed or nested payload is refused too — the gate walks, and length is the tell", () => {
    // Review finding 2026-08-29: six key names one level deep was a gate a
    // rename walked through. Now: recursive keys, and any 200+ char string
    // is contents whatever its key is called.
    const renamed = rs.checkCompanyMap({
      schema: rs.COMPANY_MAP_SCHEMA,
      areas: [{ path: "src", snippet: "export function secret() {}" }],
    });
    assert.equal(renamed.reason, "map_carries_contents");
    const nested = rs.checkCompanyMap({
      schema: rs.COMPANY_MAP_SCHEMA,
      areas: [{ path: "src", meta: { body: "export function secret() {}" } }],
    });
    assert.equal(nested.reason, "map_carries_contents");
    const longString = rs.checkCompanyMap({
      schema: rs.COMPANY_MAP_SCHEMA,
      areas: [{ path: "src", whatever: "x".repeat(201) }],
    });
    assert.equal(longString.reason, "map_carries_contents");
    const deep = rs.checkCompanyMap({
      schema: rs.COMPANY_MAP_SCHEMA,
      areas: [{ path: "src", a: { b: { c: { d: { e: "x" } } } } }],
    });
    assert.equal(deep.ok, false, "bottomless nesting is not a fact shape");
  });

  it("contents placed OUTSIDE areas[] are refused too — the whole map is walked (audit F93)", () => {
    const code = "export const secret = 'sk_live_" + "x".repeat(400) + "';\n";
    const topLevel = rs.checkCompanyMap({
      ...goodMap,
      files: [{ path: "src/billing.ts", content: code }],
      readme: code,
    });
    assert.equal(topLevel.ok, false, `accepted a map carrying ${code.length}-char file contents at top level`);
    assert.equal(topLevel.reason, "map_carries_contents");
    const bannedKey = rs.checkCompanyMap({ ...goodMap, snippet: "export function secret() {}" });
    assert.equal(bannedKey.reason, "map_carries_contents", "a banned key name at the top level");
    const longString = rs.checkCompanyMap({ ...goodMap, notes: "x".repeat(201) });
    assert.equal(longString.reason, "map_carries_contents");
    // Control: the fields morning's buildCompanyMap really sends are admitted.
    assert.deepEqual(rs.checkCompanyMap({
      ...goodMap,
      repo: "acme/app",
      scanned_at: "2026-09-29T10:00:00.000Z",
      totals: { files: 98, areas: 2, contributors: null, commits_window_days: 90 },
      graph: { digest: "sha256:" + "a".repeat(64), node_count: 4329, builder: "graphify" },
    }), { ok: true });
  });

  it("a closed scan opens a retry slot the same day; a live one stays idempotent", () => {
    const block = workspace.slice(
      workspace.indexOf('action === "start_repo_scan"'),
      workspace.indexOf('action === "company_map"'),
    );
    assert.match(block, /:r\$\{failedAttempts\}/);
    /* Only an OPEN scan is "already queued" (F210): the old exclusion list
     * ["failed", "refused"] held a completed or inconclusive scan idempotent
     * for the rest of the day. Behaviour: scan-now-scans-the-repository-it-names. */
    assert.match(block, /OPEN_MISSION_STATUSES as readonly string\[\]\)\.includes\(String\(m\.status\)\)/);
    assert.doesNotMatch(block, /\["failed", "refused"\]/);
  });

  it("a scan claim-holder cannot mint a Verdict through the step seam", () => {
    const stepBlock = report.slice(
      report.indexOf('action === "step" || action === "steps"'),
      report.indexOf('action === "close"'),
    );
    assert.match(stepBlock, /isScanMission\(mission\)/);
    assert.match(stepBlock, /kind: "note"/);
  });

  it("a map is a summary, not an archive", () => {
    const big = {
      schema: rs.COMPANY_MAP_SCHEMA,
      areas: [{ path: "src", note: "x".repeat(rs.COMPANY_MAP_MAX_BYTES) }],
    };
    assert.equal(rs.checkCompanyMap(big).reason, "map_too_large");
  });

  /**
   * The bound is named in BYTES (COMPANY_MAP_MAX_BYTES, above), and until
   * 2026-09-01 was checked against `.length` — UTF-16 code units. They agree
   * only for ASCII. `buildMapJustUnder` grows a map of identical multi-byte
   * path segments until one more area would push its `.length` (code units)
   * past the limit, then stops — the largest map the OLD gate would admit.
   * Each path stays under the 200-char contents heuristic on its own, so only
   * the size gate is in play; findCarriedContents never fires.
   */
  function buildMapJustUnder(pathSegment) {
    const areas = [];
    const map = { schema: rs.COMPANY_MAP_SCHEMA, areas };
    for (let i = 0; i < 100000; i += 1) {
      areas.push({ path: pathSegment, files: 1, language: "javascript", tests: false });
      if (JSON.stringify(map).length > rs.COMPANY_MAP_MAX_BYTES) {
        areas.pop();
        return map;
      }
    }
    throw new Error("HARNESS: buildMapJustUnder did not converge — pathSegment too small");
  }

  it("bytes, not code units — a Hebrew-path map passes the old gate's number and fails the byte gate", () => {
    // Hebrew (BMP): 1 UTF-16 code unit, 2 UTF-8 bytes, per character.
    const map = buildMapJustUnder("תיקיה" + "א".repeat(174));
    const units = JSON.stringify(map).length;
    // Load-bearing: this is what the OLD gate measured, and it WOULD HAVE
    // ADMITTED this input — without this assertion the test could pass
    // vacuously against a map that was simply too big by every measure.
    assert.ok(
      units <= rs.COMPANY_MAP_MAX_BYTES,
      `HARNESS: expected code-unit length (${units}) to sit under the limit — the old gate's own number`,
    );
    const bytes = rs.companyMapByteLength(map);
    assert.ok(bytes > rs.COMPANY_MAP_MAX_BYTES, `expected UTF-8 bytes (${bytes}) to exceed the limit`);
    assert.equal(rs.checkCompanyMap(map).reason, "map_too_large");
  });

  it("astral characters diverge the other way — emoji paths also pass .length and fail bytes", () => {
    // Rocket emoji (astral, outside the BMP): 2 UTF-16 code units per
    // character (a surrogate pair) but 4 UTF-8 bytes — a different
    // divergence in kind from the Hebrew case above, same failure mode.
    const map = buildMapJustUnder("🚀".repeat(90));
    const units = JSON.stringify(map).length;
    assert.ok(
      units <= rs.COMPANY_MAP_MAX_BYTES,
      `HARNESS: expected code-unit length (${units}) to sit under the limit — the old gate's own number`,
    );
    const bytes = rs.companyMapByteLength(map);
    assert.ok(bytes > rs.COMPANY_MAP_MAX_BYTES, `expected UTF-8 bytes (${bytes}) to exceed the limit`);
    assert.equal(rs.checkCompanyMap(map).reason, "map_too_large");
  });

  it("the control: an ASCII map built the same way, just under the byte bound, is still admitted", () => {
    // Without this one the suite cannot tell a correct fix (measures bytes)
    // from a fix that simply refuses more (e.g. halved the constant). ASCII
    // code units and UTF-8 bytes agree, so this map sits under both gates.
    const map = buildMapJustUnder("s".repeat(180));
    const units = JSON.stringify(map).length;
    const bytes = rs.companyMapByteLength(map);
    assert.equal(bytes, units, "ASCII: code units and UTF-8 bytes must agree");
    assert.ok(bytes <= rs.COMPANY_MAP_MAX_BYTES, `expected UTF-8 bytes (${bytes}) to stay under the limit`);
    assert.deepEqual(rs.checkCompanyMap(map), { ok: true });
  });

  it("an unserialisable map is refused as map_not_object, never thrown", () => {
    const cyclic = { schema: rs.COMPANY_MAP_SCHEMA, areas: [{ path: "src" }] };
    cyclic.self = cyclic;
    assert.equal(rs.companyMapByteLength(cyclic), null, "a cycle is unmeasurable, not small");
    let out;
    assert.doesNotThrow(() => { out = rs.checkCompanyMap(cyclic); });
    assert.equal(out.ok, false);
    assert.equal(out.reason, "map_not_object");
  });
});

describe("start_repo_scan spends nothing before its gates", () => {
  const block = workspace.slice(
    workspace.indexOf('action === "start_repo_scan"'),
    workspace.indexOf('action === "company_map"'),
  );

  it("owner gate and repo registration precede the billing reserve", () => {
    const owner = block.indexOf("requireOwnerMutation");
    const repoGate = block.indexOf("scan_repo_unregistered");
    // The CALL, not the bare string — the handler's header comment mentions
    // reserve_mission_run before any code does.
    const reserve = block.indexOf('rpc("reserve_mission_run"');
    assert.ok(owner > 0 && repoGate > owner && reserve > repoGate,
      "owner → repo gate → reserve, in that order");
  });

  it("dedupe is scan:<repo>:<day> and a failed insert releases the reserve", () => {
    assert.match(block, /scan:\$\{scanRepo\}:\$\{day\}/);
    const failIdx = block.indexOf("scan enqueue failed");
    assert.ok(block.lastIndexOf("release_mission_run", failIdx) > 0);
  });

  it("a scan mission carries no done_when and no agent — nothing to verify, nobody impersonated", () => {
    assert.match(block, /done_when: null/);
    assert.match(block, /agent_id: null/);
  });
});

describe("scan_result rides the claim seam and produces an artifact, not a verdict", () => {
  const block = report.slice(
    report.indexOf('action === "scan_result"'),
    report.indexOf('action === "step" || action === "steps"'),
  );

  it("claim token + heartbeat before the map is accepted", () => {
    const token = block.indexOf("claimTokenMatchesStored");
    const hb = block.indexOf("claim_mission_heartbeat");
    const check = block.indexOf("checkCompanyMap");
    const insert = block.indexOf('from("company_maps")');
    assert.ok(token > 0 && hb > token && check > hb && insert > check,
      "token → heartbeat → map gate → insert, in that order");
  });

  it("wrong kind and unregistered repo are refused by name", () => {
    assert.match(block, /scan_result_wrong_kind/);
    assert.match(block, /scan_repo_unregistered/);
  });

  it("nothing on the scan path writes verdicts", () => {
    assert.doesNotMatch(block, /from\("verdicts"\)/);
    const wsBlock = workspace.slice(
      workspace.indexOf('action === "start_repo_scan"'),
      workspace.indexOf('action === "founder_instruct"'),
    );
    assert.doesNotMatch(wsBlock, /from\("verdicts"\)/);
  });

  it("a re-delivered upload is idempotent, never a second row", () => {
    assert.match(block, /idempotent: true/);
    assert.match(migration, /company_maps_repo_mission_uidx unique \(repository_id, mission_id\)/);
  });
});

describe("the company_maps table", () => {
  it("is its own table with deny-all RLS, and the schema word is checked in SQL", () => {
    assert.match(migration, /create table if not exists public\.company_maps/);
    assert.match(migration, /check \(schema = 'sessiontwin\.company_map\.v1'\)/);
    assert.match(migration, /company_maps_anon_deny[^;]*using \(false\) with check \(false\)/);
    assert.match(migration, /company_maps_authenticated_deny[^;]*using \(false\) with check \(false\)/);
  });

  it("company_map read answers absence as absence, never {}", () => {
    const block = workspace.slice(
      workspace.indexOf('action === "company_map"'),
      workspace.indexOf('action === "founder_instruct"'),
    );
    assert.match(block, /map: null, map_loaded: false/);
    assert.match(block, /map_error/);
  });
});

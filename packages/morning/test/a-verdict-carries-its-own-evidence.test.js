/**
 * A VERDICT CARRIES ITS OWN EVIDENCE.
 *
 * The cloud grew five evidence columns on `verdicts` (migration
 * 20260830093000) and, as of `_shared/verdict-evidence-write.ts`, `verify`
 * finally writes them. Until this change `cloudVerify` sent only `mission_id`
 * and `claim_token` — every column had no writer at all, so every verdict row
 * ever written carried five NULLs.
 *
 * What this file proves, all against the REAL wire-shaping code:
 *
 *   1. `materializedTreeDigest` computes the SAME `pack_digest` a second,
 *      independent implementation (`sessiontwin/scripts/local-plane/
 *      recompute-digest.sh`) computes over the identical tree — proven at the
 *      shell level by the operator running this change, and proven here as a
 *      unit fact about `packDigest`'s own algorithm (path, NUL, content, NUL).
 *   2. `attemptCostEvidence` never invents a dollar or a zero.
 *   3. `selfCritiqueEvidence` reports nothing when there is nothing to report.
 *   4. `cloudVerify` sends every field it was handed, in the exact shape the
 *      cloud's writer expects, and OMITS every field it was not handed —
 *      never a placeholder, never a blocked call.
 *   5. THE REQUIRED PROPERTY: a digest that cannot be computed (missing repo,
 *      no `.claude/skills`) still lets the verify call succeed, carrying
 *      everything else it could.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const ROOT = dirname(fileURLToPath(import.meta.url));
const CLOUD_SRC = readFileSync(join(ROOT, "..", "lib", "cloud.js"), "utf8");
const RUN_SRC = readFileSync(join(ROOT, "..", "lib", "run.js"), "utf8");

const dirs = [];
function tmp(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}
after(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("materializedTreeDigest — the whole root, after every materializer", () => {
  let materializedTreeDigest;
  let readPackFiles;
  let packDigest;

  before(async () => {
    const mod = await import("../lib/knowledge-pack.js");
    materializedTreeDigest = mod.materializedTreeDigest;
    readPackFiles = mod.readPackFiles;
    packDigest = mod.packDigest;
  });

  it("is null when .claude/skills does not exist — never a hash of nothing", () => {
    const repo = tmp("no-skills-");
    assert.equal(materializedTreeDigest(repo), null);
  });

  it("is null when .claude/skills exists but is empty", () => {
    const repo = tmp("empty-skills-");
    mkdirSync(join(repo, ".claude", "skills"), { recursive: true });
    assert.equal(materializedTreeDigest(repo), null);
  });

  it("covers files written by DIFFERENT materializers in the SAME root", () => {
    // employee/SKILL.md (materializeEmployee) + tax-rounding/SKILL.md and the
    // manifest (materializeSkills) — three independently-written files, one
    // digest, exactly the shape verdict-evidence-write.ts's header describes.
    const repo = tmp("multi-materializer-");
    const skillsRoot = join(repo, ".claude", "skills");
    mkdirSync(join(skillsRoot, "employee"), { recursive: true });
    mkdirSync(join(skillsRoot, "tax-rounding"), { recursive: true });
    writeFileSync(join(skillsRoot, "employee", "SKILL.md"), "---\nname: employee\n---\n\n# Test\n");
    writeFileSync(join(skillsRoot, "tax-rounding", "SKILL.md"), "---\nname: tax-rounding\n---\n\nround half up\n");
    writeFileSync(join(skillsRoot, ".sessiontwin-skills.json"), '{"managed":["tax-rounding"]}\n');

    const got = materializedTreeDigest(repo);
    assert.match(got, /^sha256:[0-9a-f]{64}$/);

    // The independent recomputation, done here with morning's OWN two
    // functions over the SAME root — proves the call site (not
    // materializeSkills, which cannot see materializeEmployee's file) is
    // exactly `packDigest(readPackFiles(join(repo, ".claude", "skills")).files)`,
    // the shape the handoff specified.
    const { files } = readPackFiles(skillsRoot);
    assert.equal(files.length, 3, "all three files from both materializers must be walked");
    assert.equal(got, packDigest(files));
  });

  it("changes when a single byte in one materializer's file changes", () => {
    const repo = tmp("digest-changes-");
    const skillsRoot = join(repo, ".claude", "skills", "tax-rounding");
    mkdirSync(skillsRoot, { recursive: true });
    writeFileSync(join(skillsRoot, "SKILL.md"), "v1");
    const before = materializedTreeDigest(repo);
    writeFileSync(join(skillsRoot, "SKILL.md"), "v2");
    const afterEdit = materializedTreeDigest(repo);
    assert.notEqual(before, afterEdit);
  });
});

describe("attemptCostEvidence — never an object of zeros", () => {
  let attemptCostEvidence;
  before(async () => {
    attemptCostEvidence = (await import("../lib/ledger.js")).attemptCostEvidence;
  });

  it("null on no events", () => {
    assert.equal(attemptCostEvidence([]), null);
    assert.equal(attemptCostEvidence(null), null);
  });

  it("wall_seconds from the span of the SLICE handed in, not invented", () => {
    const events = [
      { ts: "2026-08-30T10:00:00.000Z", type: "MissionCreated" },
      { ts: "2026-08-30T10:00:30.000Z", type: "SupervisorDecision" },
    ];
    const cost = attemptCostEvidence(events);
    assert.equal(cost.wall_seconds, 30);
    assert.equal("input_tokens" in cost, false, "no BudgetConsumed event — no invented tokens");
    assert.equal("usd" in cost, false, "no BudgetConsumed event — no invented dollars");
  });

  it("sums tokens across multiple launches", () => {
    const events = [
      { ts: "2026-08-30T10:00:00.000Z", type: "MissionCreated" },
      { ts: "2026-08-30T10:00:01.000Z", type: "BudgetConsumed", data: { usd: null, tokens: { input: 100, output: 20 } } },
      { ts: "2026-08-30T10:00:02.000Z", type: "BudgetConsumed", data: { usd: null, tokens: { input: 200, output: 40 } } },
    ];
    const cost = attemptCostEvidence(events);
    assert.equal(cost.input_tokens, 300);
    assert.equal(cost.output_tokens, 60);
  });

  it("usd omitted (never 0) when a subscription launch reported tokens but no money", () => {
    const events = [
      { ts: "2026-08-30T10:00:00.000Z", type: "BudgetConsumed", data: { usd: null, tokens: { input: 10, output: 5 }, note: "subscription" } },
    ];
    const cost = attemptCostEvidence(events);
    assert.equal("usd" in cost, false, "a missing usd must stay UNKNOWN, never become 0");
    assert.equal(cost.input_tokens, 10);
  });

  it("usd is a PARTIAL sum across one measured and one unmeasured launch — withheld entirely", () => {
    const events = [
      { ts: "2026-08-30T10:00:00.000Z", type: "BudgetConsumed", data: { usd: 0.42, tokens: { input: 10, output: 5 } } },
      { ts: "2026-08-30T10:00:01.000Z", type: "BudgetConsumed", data: { usd: null, tokens: { input: 10, output: 5 } } },
    ];
    const cost = attemptCostEvidence(events);
    assert.equal("usd" in cost, false, "a partial sum would look complete and be an undercount");
    assert.equal(cost.input_tokens, 20, "tokens are still additive per-launch, independent of usd");
  });

  it("usd is reported only when EVERY BudgetConsumed event measured it", () => {
    const events = [
      { ts: "2026-08-30T10:00:00.000Z", type: "BudgetConsumed", data: { usd: 0.1, tokens: { input: 1, output: 1 } } },
      { ts: "2026-08-30T10:00:01.000Z", type: "BudgetConsumed", data: { usd: 0.2, tokens: { input: 1, output: 1 } } },
    ];
    const cost = attemptCostEvidence(events);
    assert.ok(Math.abs(cost.usd - 0.3) < 1e-9);
  });

  it("negative numbers are treated as unmeasured, never a negative cost", () => {
    // A single event, all-negative and no second timestamp for a span: there
    // is nothing left to report at all, so the whole object is null — never
    // an object carrying a negative number, and never a placeholder either.
    const events = [
      { ts: "2026-08-30T10:00:00.000Z", type: "BudgetConsumed", data: { usd: -1, tokens: { input: -5, output: 5 } } },
    ];
    assert.equal(attemptCostEvidence(events), null);

    // With a second, healthy launch alongside it, the negative one is voided
    // and the rejection is still per-field, not "any bad value nulls the whole
    // mission": wall_seconds is reported. Audit F187 changed the token half —
    // this used to pin input_tokens 3, the healthy launch alone, which is the
    // partial sum the usd rule refuses: the negative launch's tokens are
    // unmeasured, so no token total for the window is known.
    const withGoodLaunch = [
      ...events,
      { ts: "2026-08-30T10:00:01.000Z", type: "BudgetConsumed", data: { usd: null, tokens: { input: 3, output: 1 } } },
    ];
    const cost = attemptCostEvidence(withGoodLaunch);
    assert.equal("usd" in cost, false, "the negative usd still voids usd for the whole window");
    assert.equal("input_tokens" in cost, false, "a token sum missing one launch is a partial sum, withheld like usd");
    assert.equal("output_tokens" in cost, false);
    assert.equal(cost.wall_seconds, 1, "the other fields are still reported — the rejection is per-field");
  });
});

describe("selfCritiqueEvidence — a reader, never a writer", () => {
  let selfCritiqueEvidence;
  before(async () => {
    selfCritiqueEvidence = (await import("../lib/cloud.js")).selfCritiqueEvidence;
  });

  it("null when the repo has no .sessiontwin/self-critique.md", () => {
    const repo = tmp("no-critique-");
    assert.equal(selfCritiqueEvidence(repo), null);
  });

  it("null when repo itself does not exist — never throws", () => {
    assert.equal(selfCritiqueEvidence(join(tmpdir(), "does-not-exist-at-all")), null);
  });

  it("repo-relative path and a matching content digest when the file exists", () => {
    const repo = tmp("has-critique-");
    mkdirSync(join(repo, ".sessiontwin"), { recursive: true });
    const body = "P1: PASS\nP2: FAIL — revised\n";
    writeFileSync(join(repo, ".sessiontwin", "self-critique.md"), body);
    const got = selfCritiqueEvidence(repo);
    assert.equal(got.path, ".sessiontwin/self-critique.md");
    assert.ok(!got.path.startsWith("/"), "must be repo-relative, never absolute");
    assert.equal(got.digest, createHash("sha256").update(body).digest("hex"));
    assert.match(got.digest, /^[0-9a-f]{64}$/);
  });
});

describe("cloudVerify — sends what it was given, omits what it was not", () => {
  let cloudVerify;
  let saveCloudConfig;
  let home;
  let savedHome;
  let posted;
  let originalFetch;

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-verify-evidence-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";

    posted = [];
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true, verdict_id: "v-1", passed: true, attempt: 1 }) };
    };

    const mod = await import(`../lib/cloud.js?t=verify-evidence-${Date.now()}`);
    cloudVerify = mod.cloudVerify;
    saveCloudConfig = mod.saveCloudConfig;
    saveCloudConfig({
      token: "stwin_evidence",
      workspace_id: "ws-evidence",
      api_base: "https://example.test/api/functions",
    });
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME;
    else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
  });

  it("a bare call sends only mission_id — the pre-existing shape, unbroken", async () => {
    posted.length = 0;
    const r = await cloudVerify("m-bare");
    assert.equal(r.ok, true);
    assert.equal(posted[0].mission_id, "m-bare");
    assert.equal("pack_digest" in posted[0], false);
    assert.equal("self_critique_path" in posted[0], false);
    assert.equal("self_critique_digest" in posted[0], false);
    assert.equal("attempt_cost" in posted[0], false);
    assert.equal("local_head" in posted[0], false);
    assert.equal("passed" in posted[0], false, "verify never sends passed — close remains the report");
  });

  it("sends every evidence field it is handed, verbatim, in the cloud's shape", async () => {
    posted.length = 0;
    const packDigest = `sha256:${"ab".repeat(32)}`;
    const attemptCost = { wall_seconds: 12.5, input_tokens: 500, output_tokens: 100 };
    const localHead = { schema: "stwin.ledger.head.v1", hash: "cd".repeat(32), seq: 4 };
    const r = await cloudVerify("m-full", {
      claimToken: "morning:host:lease",
      packDigest,
      selfCritiquePath: ".sessiontwin/self-critique.md",
      selfCritiqueDigest: "ef".repeat(32),
      attemptCost,
      localHead,
    });
    assert.equal(r.ok, true);
    const body = posted[0];
    assert.equal(body.mission_id, "m-full");
    assert.equal(body.claim_token, "morning:host:lease");
    assert.equal(body.pack_digest, packDigest);
    assert.equal(body.self_critique_path, ".sessiontwin/self-critique.md");
    assert.equal(body.self_critique_digest, "ef".repeat(32));
    assert.deepEqual(body.attempt_cost, attemptCost);
    assert.deepEqual(body.local_head, localHead);
  });

  it("drops self_critique_digest when no path came with it — the cloud's own rule, mirrored", async () => {
    posted.length = 0;
    await cloudVerify("m-orphan-digest", {
      selfCritiqueDigest: "ab".repeat(32), // no selfCritiquePath
    });
    assert.equal("self_critique_digest" in posted[0], false);
    assert.equal("self_critique_path" in posted[0], false);
  });

  it("THE REQUIRED PROPERTY: an uncomputable digest sends nothing and does not block the call", async () => {
    posted.length = 0;
    const r = await cloudVerify("m-no-digest", {
      claimToken: "morning:host:lease",
      packDigest: null, // e.g. materializedTreeDigest(repo) found no .claude/skills
      selfCritiquePath: null,
      selfCritiqueDigest: null,
      attemptCost: null,
      localHead: null,
    });
    assert.equal(r.ok, true, "the verify call must still succeed with no evidence at all");
    assert.equal(posted.length, 1, "the request must still have gone out");
    assert.equal(posted[0].mission_id, "m-no-digest");
    assert.equal(posted[0].claim_token, "morning:host:lease");
    assert.equal("pack_digest" in posted[0], false, "never a placeholder — the key itself is absent");
    assert.equal("attempt_cost" in posted[0], false);
    assert.equal("local_head" in posted[0], false);
  });
});

describe("verifyEvidence — the aggregator never throws, however broken its inputs", () => {
  let verifyEvidence;
  before(async () => {
    verifyEvidence = (await import("../lib/cloud.js")).verifyEvidence;
  });

  it("all-null on a repo that does not exist and a null snapshot", () => {
    const got = verifyEvidence({ repo: join(tmpdir(), "nope-nope-nope"), snapshot: null, events: [] });
    assert.equal(got.packDigest, null);
    assert.equal(got.selfCritiquePath, null);
    assert.equal(got.selfCritiqueDigest, null);
    assert.equal(got.attemptCost, null);
    assert.equal(got.localHead, null);
  });

  it("no args at all — still returns the same all-null shape, never throws", () => {
    const got = verifyEvidence();
    assert.equal(got.packDigest, null);
    assert.equal(got.localHead, null);
  });

  it("real inputs flow through to their real fields", () => {
    const repo = tmp("verify-evidence-real-");
    mkdirSync(join(repo, ".claude", "skills", "x"), { recursive: true });
    writeFileSync(join(repo, ".claude", "skills", "x", "SKILL.md"), "hi");
    const events = [
      { ts: "2026-08-30T10:00:00.000Z", type: "MissionCreated" },
      { ts: "2026-08-30T10:00:05.000Z", type: "BudgetConsumed", data: { usd: 0.01, tokens: { input: 3, output: 1 } } },
    ];
    const snapshot = { citations: { local_head: { schema: "stwin.ledger.head.v1", hash: "ab".repeat(32) } } };
    const got = verifyEvidence({ repo, snapshot, events });
    assert.match(got.packDigest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(got.attemptCost.wall_seconds, 5);
    assert.equal(got.attemptCost.usd, 0.01);
    assert.deepEqual(got.localHead, snapshot.citations.local_head);
  });
});

describe("the wire is actually wired — run.js sends verifyEvidence's output to cloudVerify", () => {
  it("syncToCloud passes repo, snapshot and this mission's own event window", () => {
    assert.match(
      RUN_SRC,
      /const evidence = verifyEvidence\(\{ repo, snapshot, events: events\.slice\(evidenceFromIndex\) \}\);/,
      "the evidence must be scoped to THIS mission's own window (evidenceFromIndex), " +
      "never fromEventIndex — that cursor is pushCloudDelta's progress marker and has " +
      "usually advanced past most of the mission's events by close time",
    );
    assert.match(
      RUN_SRC,
      /cloudVerify\(missionId, \{ claimToken: token, \.\.\.evidence \}\)/,
      "cloudVerify must actually receive the gathered evidence",
    );
  });

  it("mutation: dropping the evidence spread returns cloudVerify to its old five-NULL shape", () => {
    const mutated = RUN_SRC.replace(
      /cloudVerify\(missionId, \{ claimToken: token, \.\.\.evidence \}\)/,
      "cloudVerify(missionId, { claimToken: token })",
    );
    assert.equal(
      /cloudVerify\(missionId, \{ claimToken: token, \.\.\.evidence \}\)/.test(mutated),
      false,
      "the mutation did not remove the wiring",
    );
    assert.match(
      RUN_SRC,
      /cloudVerify\(missionId, \{ claimToken: token, \.\.\.evidence \}\)/,
      "live syncToCloud must still spread evidence onto the verify call",
    );
  });

  it("cloudVerify's own source spreads all five fields onto the wire body", () => {
    assert.match(CLOUD_SRC, /pack_digest: packDigest/);
    assert.match(CLOUD_SRC, /self_critique_path: selfCritiquePath/);
    assert.match(CLOUD_SRC, /self_critique_digest: selfCritiqueDigest/);
    assert.match(CLOUD_SRC, /attempt_cost: attemptCost/);
    assert.match(CLOUD_SRC, /local_head: localHead/);
    assert.doesNotMatch(CLOUD_SRC.split("export async function cloudVerify")[1].split(/\n}\n/)[0], /usd_source/,
      "cloudVerify must never send usd_source — the cloud stamps and overwrites it");
  });
});

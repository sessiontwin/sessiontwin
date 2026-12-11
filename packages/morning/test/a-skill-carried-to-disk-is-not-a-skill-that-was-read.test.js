/**
 * `skill_carries` (`lib/skill-carriage.js`) proves a skill's bytes were
 * WRITTEN to `.claude/skills/<slug>/`. It cannot prove the model ever
 * opened the file — audit 2026-09-17 §3: "the 24 KB of discipline skills
 * the hire writes to disk are never confirmed read." This file is about the
 * other half: `lib/session-learnings.js`'s `skillReadsFromDir`/
 * `skillReadsForRepo`, which read the mission's own transcript for a
 * `tool_use` block named `Skill` — the model's own record that it invoked
 * the tool — and `lib/run.js`'s `reportSkillReads`, which posts one step
 * per distinct skill through the existing steps wire (`cloudSteps`).
 *
 * THE SHAPE UNDER TEST is documented at `session-learnings.js`'s own
 * "SKILL READS" header: measured against one real Claude Code transcript on
 * this machine, not against a `.stwin`-owned mission fixture (none exists
 * naming a Skill invocation). The fixtures below are built from that
 * documented shape, exactly as that header says they must be.
 */
import { it, before, after, beforeEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { Log } from "stwin";

import {
  skillReadsFromDir,
  skillReadsForRepo,
  skillReadStep,
  MAX_SKILL_READS_PER_SESSION,
  SKILL_READ_SCOPE_MISSION,
  SKILL_READ_SCOPE_SESSION_FALLBACK,
} from "../lib/session-learnings.js";

/** One assistant event carrying one `tool_use` block, JSONL-ready. */
function skillInvocation(skill) {
  return JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "toolu_x", name: "Skill", input: { skill }, caller: { type: "direct" } }] },
  });
}

function unrelatedToolUse() {
  return JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "toolu_y", name: "Bash", input: { command: "ls" } }] },
  });
}

describe("skillReadsFromDir — the fixture the brief asked for", () => {
  it("two Skill invocations and one unrelated tool_use produce two rows, once each", () => {
    const root = mkdtempSync(join(tmpdir(), "morning-skillreads-"));
    const dir = join(root, ".stwin", "transcripts");
    mkdirSync(dir, { recursive: true });
    const lines = [
      skillInvocation("alpha-standard"),
      unrelatedToolUse(),
      skillInvocation("beta-task"),
      skillInvocation("alpha-standard"), // repeat invocation — must not double
    ].join("\n");
    writeFileSync(join(dir, "001.jsonl"), lines);
    try {
      const slugs = skillReadsFromDir(dir);
      assert.deepEqual(slugs, ["alpha-standard", "beta-task"], "distinct skills, first-seen order, no duplicate row for a repeat invocation");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("a tool_use block named something other than Skill is ignored even when its input carries a skill-shaped field", () => {
    // Distinct from `unrelatedToolUse()` above (whose `input` has no `skill`
    // field at all): this fixture proves the filter actually keys on
    // `name === "Skill"`, not merely on the presence of `input.skill` — a
    // mutation that dropped the name check but kept the input-shape check
    // would pass every other fixture in this file and only this one would
    // catch it.
    const root = mkdtempSync(join(tmpdir(), "morning-skillreads-wrongname-"));
    const dir = join(root, ".stwin", "transcripts");
    mkdirSync(dir, { recursive: true });
    const lines = [
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "toolu_z", name: "NotSkill", input: { skill: "impostor" } }] },
      }),
      skillInvocation("real-skill"),
    ].join("\n");
    writeFileSync(join(dir, "001.jsonl"), lines);
    try {
      const slugs = skillReadsFromDir(dir);
      assert.deepEqual(slugs, ["real-skill"], "a skill-shaped input under the wrong tool name must not be reported as a skill read");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("a malformed transcript yields zero rows and never throws", () => {
    const root = mkdtempSync(join(tmpdir(), "morning-skillreads-bad-"));
    const dir = join(root, ".stwin", "transcripts");
    mkdirSync(dir, { recursive: true });
    const lines = [
      "{not json",
      "",
      JSON.stringify({ type: "assistant" }), // no message at all
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Skill" }] } }), // no input.skill
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Skill", input: { skill: 42 } }] } }), // wrong type
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_use", name: "Skill", input: { skill: "not-assistant" } }] } }), // wrong event type
    ].join("\n");
    writeFileSync(join(dir, "001.jsonl"), lines);
    try {
      assert.doesNotThrow(() => skillReadsFromDir(dir));
      assert.deepEqual(skillReadsFromDir(dir), []);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("an absent or unreadable directory is an empty list, never a throw", () => {
    assert.deepEqual(skillReadsFromDir(null), []);
    assert.deepEqual(skillReadsFromDir("/definitely/not/a/path"), []);
  });

  it("is bounded to MAX_SKILL_READS_PER_SESSION distinct skills", () => {
    assert.equal(MAX_SKILL_READS_PER_SESSION, 20);
    const root = mkdtempSync(join(tmpdir(), "morning-skillreads-cap-"));
    const dir = join(root, ".stwin", "transcripts");
    mkdirSync(dir, { recursive: true });
    const lines = Array.from({ length: 25 }, (_, i) => skillInvocation(`skill-${i}`)).join("\n");
    writeFileSync(join(dir, "001.jsonl"), lines);
    try {
      const slugs = skillReadsFromDir(dir);
      assert.equal(slugs.length, MAX_SKILL_READS_PER_SESSION);
      assert.deepEqual(slugs, Array.from({ length: 20 }, (_, i) => `skill-${i}`));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  // Blocking item, M3: "the slug sanitisation guard (redactSecrets plus the
  // 64-char SKILL_SLUG_MAX_CHARS cap in skillReadsFromDir) has no test. You
  // can remove it completely and the lane's suite stays green." This is the
  // guard `session-learnings.js`'s own header calls "the one check standing
  // between model- or participant-supplied text in a transcript and the
  // cloud (the plane)." Two independent properties, two independent
  // assertions, because a single mutation removing either half must leave
  // exactly one of these red and the other green — proving neither line
  // rides in on the other's coverage.
  //
  // Red-before proof (rule 2, one mutation per new check, restored after):
  //   in lib/session-learnings.js, skillReadsFromDir's slug line reads:
  //     const slug = rawSlug ? redactSecrets(rawSlug).slice(0, SKILL_SLUG_MAX_CHARS) : "";
  //   Mutation A — drop `redactSecrets(...)`:
  //     const slug = rawSlug ? rawSlug.slice(0, SKILL_SLUG_MAX_CHARS) : "";
  //     -> "redacts a secret-shaped slug" below goes red; the cap test stays green.
  //   Mutation B — drop `.slice(0, SKILL_SLUG_MAX_CHARS)`:
  //     const slug = rawSlug ? redactSecrets(rawSlug) : "";
  //     -> "caps a slug at 64 characters" below goes red; the redaction test stays green.
  //   Both mutations run in isolation, confirmed, then restored. Neither
  //   mutation is left in this tree.
  it("redacts a secret-shaped slug (ledger.js's redactSecrets) before it can ever leave this process", () => {
    const root = mkdtempSync(join(tmpdir(), "morning-skillreads-secret-"));
    const dir = join(root, ".stwin", "transcripts");
    mkdirSync(dir, { recursive: true });
    const secretSlug = "skill-stwin_abcdEFGH1234secrettoken-suffix";
    writeFileSync(join(dir, "001.jsonl"), skillInvocation(secretSlug));
    try {
      const slugs = skillReadsFromDir(dir);
      assert.equal(slugs.length, 1);
      assert.doesNotMatch(slugs[0], /stwin_abcdEFGH1234secrettoken/,
        "the raw secret-shaped token must never survive into the slug this function returns");
      assert.match(slugs[0], /stwin_\[redacted\]/,
        "redactSecrets' own substitution shape must be visible — the same guard already applied to every other piece of repository text this codebase posts to the cloud");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("caps a slug at 64 characters (SKILL_SLUG_MAX_CHARS) before it is stored or posted", () => {
    // SKILL_SLUG_MAX_CHARS itself is not exported (session-learnings.js:398)
    // — this pins the observable cap, the same value the module's own
    // header cites as matching stwin's own parser (`stwin/src/observe.js`
    // `toolUsesFrom`, `.slice(0, 64)`).
    const root = mkdtempSync(join(tmpdir(), "morning-skillreads-longslug-"));
    const dir = join(root, ".stwin", "transcripts");
    mkdirSync(dir, { recursive: true });
    const longSlug = "x".repeat(200);
    writeFileSync(join(dir, "001.jsonl"), skillInvocation(longSlug));
    try {
      const slugs = skillReadsFromDir(dir);
      assert.equal(slugs.length, 1);
      assert.equal(slugs[0].length, 64, "a slug longer than the cap must be truncated, not posted whole");
      assert.equal(slugs[0], "x".repeat(64));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("skillReadsForRepo — same resolution as digestForRepo, on purpose", () => {
  it("prefers the repo's own stwin transcript directory", () => {
    const root = mkdtempSync(join(tmpdir(), "morning-skillreads-repo-"));
    const dir = join(root, ".stwin", "transcripts");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "001.jsonl"), skillInvocation("repo-standard"));
    try {
      assert.deepEqual(skillReadsForRepo(root), { slugs: ["repo-standard"], scope: SKILL_READ_SCOPE_MISSION });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("falls back to Claude Code's own project directory, newest file only", () => {
    // `skillReadsForRepo` resolves the Claude Code fallback through
    // `claudeProjectDirFor(repo)`, which reads `process.env` directly (the
    // same resolver `digestForRepo` uses) — so exercising the real fallback
    // means moving `process.env.HOME`, saved and restored, the way
    // `a-failed-skill-report-never-fails-the-mission.test.js` does for its
    // own HOME-dependent fixtures.
    const home = mkdtempSync(join(tmpdir(), "morning-skillreads-home-"));
    const repo = "/Users/x/proj-skillreads";
    const slug = Array.from(Buffer.from(repo, "utf8"))
      .map((b) => (/[A-Za-z0-9]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : "-")).join("");
    const dir = join(home, ".claude", "projects", slug);
    mkdirSync(dir, { recursive: true });
    // Names are chosen so the OLDER session sorts first: if the mtime
    // comparison were ignored, name order alone would pick the stale file
    // and this test would fail. Real Claude Code transcripts have UUID
    // names, so name order is effectively random; only mtime is evidence.
    writeFileSync(join(dir, "a-older-session.jsonl"), skillInvocation("stale-skill"));
    writeFileSync(join(dir, "z-newer-session.jsonl"), skillInvocation("fresh-skill"));
    const now = Date.now() / 1000;
    utimesSync(join(dir, "a-older-session.jsonl"), now - 3600, now - 3600);
    utimesSync(join(dir, "z-newer-session.jsonl"), now, now);
    const savedHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const result = skillReadsForRepo(repo);
      assert.deepEqual(result.slugs, ["fresh-skill"], "newest file only — the older session's skill must not leak in");
      assert.equal(result.scope, SKILL_READ_SCOPE_SESSION_FALLBACK,
        "the fallback store must be labelled as weaker evidence than a mission-scoped transcript — it can be a different or concurrent session");
    } finally {
      if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("returns an empty list, never a synthetic row, when no transcript exists anywhere", () => {
    const root = mkdtempSync(join(tmpdir(), "morning-skillreads-empty-"));
    try {
      assert.deepEqual(skillReadsForRepo(root), { slugs: [], scope: null });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("skillReadStep — the wire shape, and the honest label on weaker evidence", () => {
  it("matches {kind:'skill', title, detail:'', payload:{source:'transcript', slug, scope}}, defaulting to the mission scope", () => {
    assert.deepEqual(skillReadStep("workflow-authoring"), {
      kind: "skill",
      title: "Skill read: workflow-authoring",
      detail: "",
      payload: { source: "transcript", slug: "workflow-authoring", scope: SKILL_READ_SCOPE_MISSION },
    });
  });

  it("carries the fallback scope through when the caller passes one, AND labels the title itself — review finding 2026-09-24: payload.source is overwritten by the cloud's report handler and nothing under sessiontwin/src renders payload.scope, both outside this package's territory, so the title is the only field every downstream reader actually sees", () => {
    assert.deepEqual(skillReadStep("workflow-authoring", SKILL_READ_SCOPE_SESSION_FALLBACK), {
      kind: "skill",
      title: "Skill read: workflow-authoring (unverified: fallback session)",
      detail: "",
      payload: { source: "transcript", slug: "workflow-authoring", scope: SKILL_READ_SCOPE_SESSION_FALLBACK },
    });
  });

  it("a mission-scoped read's title carries no fallback suffix", () => {
    const step = skillReadStep("workflow-authoring", SKILL_READ_SCOPE_MISSION);
    assert.equal(step.title, "Skill read: workflow-authoring");
    assert.doesNotMatch(step.title, /unverified/);
  });
});

describe("run.js wiring — reportSkillReads posts before cloudClose, never gates the mission's ok", () => {
  const run = readFileSync(new URL("../lib/run.js", import.meta.url), "utf8");

  it("reportSkillReads exists and wraps its own body in a try/catch", () => {
    assert.match(run, /async function reportSkillReads\(/);
    const start = run.indexOf("async function reportSkillReads(");
    const end = run.indexOf("\nasync function syncToCloud(", start);
    const body = run.slice(start, end);
    assert.match(body, /try\s*\{/, "must guard its own body — bookkeeping must not throw into the caller");
    assert.match(body, /catch\s*\(err\)/);
  });

  // Corrected by this repair round. The PREVIOUS version of this assertion
  // required skillsRead to be gathered strictly AFTER skillsCarried and,
  // transitively, after cloudClose — which is exactly the production defect
  // the reviewers found: reportSkillReads posts through the `steps` action,
  // and the cloud's steps handler refuses every write once the mission is
  // closed, so every skill-read post failed with a 409 and skills_read.sent
  // was always 0 in production. The fix moves the call BEFORE cloudClose;
  // this test now pins that placement instead of forbidding it.
  it("skill reads are reported before cloudClose — steps cannot post to an already-closed mission", () => {
    const readIdx = run.indexOf("const skillsRead = await reportSkillReads(");
    const closeIdx = run.indexOf("const closed = await cloudClose(");
    assert.ok(readIdx > 0 && closeIdx > readIdx,
      "reportSkillReads posts through the steps action, which the cloud refuses once the mission is closed — it must run while the mission is still open");
  });

  // reportSkillCarriage survives being placed AFTER cloudClose only because
  // it posts through a different action (cloudSkillCarriage, not steps) —
  // see that function's own header. Pin that it still runs after close, so
  // a future edit does not accidentally move it earlier for no reason and
  // lose the "mission is already closed and verified" ordering guarantee
  // the surrounding comments describe.
  it("skill carriage is still reported after cloudClose, unlike skill reads", () => {
    const closeIdx = run.indexOf("const closed = await cloudClose(");
    const carriedIdx = run.indexOf("const skillsCarried = await reportSkillCarriage(");
    assert.ok(closeIdx > 0 && carriedIdx > closeIdx,
      "skillsCarried posts through a different action than steps and is documented to run after close — a different call site than skillsRead's");
  });

  it("the mission's ok:true literal is written after both skillsRead and skillsCarried are computed, but is not gated by either", () => {
    const readIdx = run.indexOf("const skillsRead = await reportSkillReads(");
    const carriedIdx = run.indexOf("const skillsCarried = await reportSkillCarriage(");
    assert.ok(readIdx > 0 && carriedIdx > readIdx, "sanity: both call sites exist and skillsCarried is the later one");
    const after = run.slice(carriedIdx, carriedIdx + 600);
    assert.match(after, /ok:\s*true/, "the return still says ok:true regardless of what either report found");
    assert.match(after, /skills_read:\s*skillsRead/, "the skillsRead result must actually be threaded through, not computed and dropped");
    assert.match(after, /skills_carriage:\s*skillsCarried/, "the skillsCarried result must actually be threaded through, not computed and dropped");
  });

  it("reportSkillReads is retry-safe: it checks and sets a per-mission marker in the local cloud state so a retried syncToCloud does not re-post the same rows", () => {
    const start = run.indexOf("async function reportSkillReads(");
    const end = run.indexOf("\nasync function syncToCloud(", start);
    const body = run.slice(start, end);
    assert.match(body, /skills_read_posted_for/,
      "must persist a marker keyed to missionId so a retry can tell it already posted for this mission");
    assert.match(body, /loadCloudState\(repo\)/, "must consult the same per-repo state pushCloudDelta's own resume cursor uses");
  });

  it("never invents a kind outside the shape skillReadStep already builds", () => {
    // reportSkillReads must not construct its own step objects — one place
    // to get the wire shape right, per skillReadStep's own header.
    const start = run.indexOf("async function reportSkillReads(");
    const end = run.indexOf("\n}\n", start);
    const body = run.slice(start, end);
    assert.match(body, /skillReadStep/);
    assert.doesNotMatch(body, /title:\s*[`'"]Skill/, "must not hand-build the step title a second time");
  });

  it("reportSkillReads threads scope through its return value, not only through the posted steps", () => {
    const start = run.indexOf("async function reportSkillReads(");
    const end = run.indexOf("\n}\n", start);
    const body = run.slice(start, end);
    assert.match(body, /scope,?\s*\n\s*\};/,
      "the return object must carry scope so a caller (the console line, or a future reader) can label evidence without re-deriving it");
  });

  // Review finding 2026-09-24: "the console line '☁ skill reads ← N
  // (slugs)' does not name the scope either." Pinned here by source text
  // because the line lives inside `runMission`, a very large exported
  // function with heavy side effects (spawns a subprocess, opens a cloud
  // sync loop) that this suite does not otherwise exercise end-to-end; the
  // other wiring assertions in this describe block use the same
  // source-slicing technique for the same reason. Red-before proof: reverting
  // `skillReadStep`'s title change AND this scopeNote line together (both a
  // single coordinated revert) makes this assertion the only one in the file
  // that still distinguishes fallback from mission scope at the console.
  it("the console line for a sent skill read names the fallback scope when the evidence came from the weaker store", () => {
    const idx = run.indexOf("☁ skill reads ←");
    assert.ok(idx > 0, "the skill-reads console line must exist");
    const nearby = run.slice(idx - 400, idx + 200);
    assert.match(nearby, /SKILL_READ_SCOPE_SESSION_FALLBACK/,
      "the console line must consult the fallback-scope constant, not just print the count and slugs, so a fallback read does not read identically to a mission-scoped one at the console either");
  });
});

/**
 * reportSkillReads, EXECUTED — not source-sliced. Proves the wire post
 * actually happens, actually carries the mission scope, and actually does
 * not repeat on a retry. Red-before proof for the retry-safety fix: with
 * the `if (priorState?.skills_read_posted_for ...)` short-circuit in
 * `lib/run.js` commented out (a single-line mutation, restored immediately
 * after), the second call in "does not repost on a retry" below posts a
 * SECOND request and that assertion goes red. Ran by hand for this round;
 * left green here.
 */
describe("reportSkillReads — executed against a mocked cloud", () => {
  let reportSkillReads;
  let saveCloudConfig;
  let home;
  let repoRoot;
  let savedHome;
  let posted;
  let originalFetch;

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-skillreads-exec-home-"));
    repoRoot = mkdtempSync(join(tmpdir(), "morning-skillreads-exec-repo-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";
    process.env.MORNING_TOKEN_TTL_MS = "0";

    const transcripts = join(repoRoot, ".stwin", "transcripts");
    mkdirSync(transcripts, { recursive: true });
    writeFileSync(join(transcripts, "001.jsonl"), skillInvocation("exec-standard"));

    posted = [];
    originalFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      posted.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ ok: true }) };
    };

    const runMod = await import(`../lib/run.js?t=skillreads-exec-${Date.now()}`);
    reportSkillReads = runMod.reportSkillReads;
    const cloudMod = await import(`../lib/cloud.js?t=skillreads-exec-cloud-${Date.now()}`);
    saveCloudConfig = cloudMod.saveCloudConfig;
    saveCloudConfig({
      token: "stwin_skillreads",
      workspace_id: "ws-skillreads",
      api_base: "https://example.test/api/functions",
    });
  });

  after(() => {
    if (originalFetch) globalThis.fetch = originalFetch;
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    rmSync(home, { recursive: true, force: true });
    rmSync(repoRoot, { recursive: true, force: true });
  });

  it("posts the mission-scoped skill read, labelled with the mission scope, and reports sent:1", async () => {
    posted.length = 0;
    const result = await reportSkillReads({ repo: repoRoot, missionId: "m-exec-1", claimToken: null });
    assert.equal(result.sent, 1);
    assert.deepEqual(result.slugs, ["exec-standard"]);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].action, "steps");
    assert.equal(posted[0].mission_id, "m-exec-1");
    assert.deepEqual(posted[0].steps, [{
      kind: "skill",
      title: "Skill read: exec-standard",
      detail: "",
      payload: { source: "transcript", slug: "exec-standard", scope: SKILL_READ_SCOPE_MISSION },
    }]);
  });

  // Blocking item, M3: "Nothing checks that the skill-read post sends a
  // claim_token." The cloud's steps handler refuses steps without a
  // matching claim_token for machine_queue / fleet / scan missions
  // (sessiontwin/supabase/functions/report/index.ts:1007-1011, 403
  // "claim_token required for machine_queue steps") — exactly the missions
  // this feature is for (runMission's overnight path threads
  // activeClaimToken through syncToCloud, lib/run.js:2062). The value that
  // differs between a healthy run and a broken one is `claim_token` in the
  // posted body, so that field is what this test reads.
  //
  // Red-before proof (given in the brief, run in isolation and restored):
  // in lib/run.js's reportSkillReads, change
  //   const posted = await cloudSteps(missionId, steps, { claimToken });
  // to
  //   const posted = await cloudSteps(missionId, steps);
  // — every skill-read post on a claimed mission then silently drops its
  // claim_token and the cloud would refuse it in production, while this
  // assertion is the only one in the suite that goes red.
  it("carries claim_token through to the posted body on a claimed mission", async () => {
    posted.length = 0;
    const result = await reportSkillReads({ repo: repoRoot, missionId: "m-exec-claimed", claimToken: "claim-token-xyz" });
    assert.equal(result.sent, 1);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].claim_token, "claim-token-xyz",
      "the steps post for a claimed mission must carry claim_token, or the cloud's steps handler refuses it (403, machine_queue/fleet/scan missions)");
  });

  it("omits claim_token entirely when no claim is held — never posts a falsy placeholder", async () => {
    posted.length = 0;
    const result = await reportSkillReads({ repo: repoRoot, missionId: "m-exec-unclaimed", claimToken: null });
    assert.equal(result.sent, 1);
    assert.equal(posted.length, 1);
    assert.ok(!("claim_token" in posted[0]), "an unclaimed mission's steps post must not carry a claim_token field at all");
  });

  it("does not repost on a retry for the same missionId — the second call makes no network request", async () => {
    posted.length = 0;
    const first = await reportSkillReads({ repo: repoRoot, missionId: "m-exec-retry", claimToken: null });
    assert.equal(first.sent, 1);
    assert.equal(posted.length, 1, "first call posts once");

    const second = await reportSkillReads({ repo: repoRoot, missionId: "m-exec-retry", claimToken: null });
    assert.equal(second.sent, 0, "a retry for the same mission must not claim a second send");
    assert.equal(second.reason, "already posted for this mission (retry-safe)");
    assert.equal(posted.length, 1, "a retried syncToCloud for the same mission must not post the skill-read rows twice");
  });

  it("a NEW mission on the same repo is unaffected by an earlier mission's marker", async () => {
    posted.length = 0;
    await reportSkillReads({ repo: repoRoot, missionId: "m-exec-first-mission", claimToken: null });
    posted.length = 0;
    const forNewMission = await reportSkillReads({ repo: repoRoot, missionId: "m-exec-second-mission", claimToken: null });
    assert.equal(forNewMission.sent, 1, "a different missionId must not be blocked by a prior mission's retry-safety marker");
    assert.equal(posted.length, 1);
  });

  // Reviewer refutation, this round: "the retry-safety marker in
  // reportSkillReads is never exercised on a failed post". Every fixture
  // above makes `cloudSteps` return `ok:true`, so the `if (posted?.ok)`
  // guard around `saveCloudState` was never taken with a false value — a
  // mutation flipping that guard to `if (true)` stayed green throughout this
  // whole file. The value that differs between a healthy run and a broken
  // one is the number of network posts a retry makes after a failed first
  // call: 2 when the marker is correctly withheld, 1 when it is wrongly set
  // on failure and the retry short-circuits.
  //
  // Red-before proof (rule 2, run in isolation, restored): in
  // lib/run.js's reportSkillReads, change `if (posted?.ok) {` to
  // `if (true) {`. With that mutation, `callCount` after the second call
  // below stays 1 (the retry short-circuits on the wrongly-set marker) and
  // `second.reason` becomes "already posted for this mission (retry-safe)"
  // instead of "stored" — both assertions below go red. Confirmed by hand
  // this round and restored immediately; not left in this tree.
  it("a failed post leaves no marker: the retry actually reaches the network again, and the failure is reported honestly meanwhile", async () => {
    const originalMockFetch = globalThis.fetch;
    let callCount = 0;
    globalThis.fetch = async (_url, init) => {
      callCount += 1;
      posted.push(JSON.parse(init.body));
      if (callCount === 1) {
        return { ok: false, status: 500, json: async () => ({ error: "boom" }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    };
    posted.length = 0;
    try {
      const first = await reportSkillReads({ repo: repoRoot, missionId: "m-exec-failedpost", claimToken: null });
      assert.equal(callCount, 1, "sanity: the first attempt actually reached the network");
      assert.equal(first.sent, 0, "a failed cloud post must never claim sent:1");
      assert.equal(first.reason, "boom", "the failure reason must be the cloud's own error, not silently swallowed or replaced by the retry-safe message");

      const second = await reportSkillReads({ repo: repoRoot, missionId: "m-exec-failedpost", claimToken: null });
      assert.equal(callCount, 2, "the retry after a failed post must reach the network a second time — a marker wrongly set on failure would freeze this at 1 and silently suppress the evidence forever");
      assert.equal(second.sent, 1, "the retry, now healthy, must actually succeed");
      assert.equal(second.reason, "stored");
    } finally {
      globalThis.fetch = originalMockFetch;
    }
  });

  it("posts a fallback-scoped skill read with the honest title suffix and threads scope through the return value — review finding 2026-09-24", async () => {
    // No `.stwin/transcripts` under this repoRoot at all — forces
    // skillReadsForRepo through the Claude-projects fallback, the same way
    // "falls back to Claude Code's own project directory" above exercises
    // skillReadsForRepo directly. Here it is exercised through
    // reportSkillReads end to end, proving the fallback label survives all
    // the way to the posted wire shape and the function's own return value.
    const fallbackRepoRoot = "/Users/x/proj-exec-fallback";
    const slug = Array.from(Buffer.from(fallbackRepoRoot, "utf8"))
      .map((b) => (/[A-Za-z0-9]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : "-")).join("");
    const dir = join(home, ".claude", "projects", slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "only.jsonl"), skillInvocation("fallback-standard"));

    posted.length = 0;
    const result = await reportSkillReads({ repo: fallbackRepoRoot, missionId: "m-exec-fallback", claimToken: null });
    assert.equal(result.sent, 1);
    assert.equal(result.scope, SKILL_READ_SCOPE_SESSION_FALLBACK, "reportSkillReads must return the scope it resolved, not only post it");
    assert.equal(posted.length, 1);
    assert.deepEqual(posted[0].steps, [{
      kind: "skill",
      title: "Skill read: fallback-standard (unverified: fallback session)",
      detail: "",
      payload: { source: "transcript", slug: "fallback-standard", scope: SKILL_READ_SCOPE_SESSION_FALLBACK },
    }]);
  });
});

/**
 * THE CALL SITE, NOT JUST THE FUNCTION. Reviewer finding, this round: the
 * describes above call `reportSkillReads` directly and pass a `claimToken`
 * they chose themselves — that proves the function forwards whatever it is
 * given, but nothing exercised the call site inside `syncToCloud` that
 * decides WHAT it is given. A regression at that call site (dropping
 * `claimToken: token`, or passing `claimToken: null`) made every skill-read
 * post on a claimed mission (machine_queue/fleet/scan — the only missions
 * this feature is for, `report/index.ts:1007-1011`) get refused by the
 * cloud's steps handler with no test in this file going red.
 *
 * This exercises `syncToCloud` itself — same pattern as
 * `a-verdict-cost-survives-the-push-cursor.test.js`: a real HTTP server
 * standing in for Mission Control, a real `.stwin` ledger via `Log`, and a
 * real `.stwin/transcripts/*.jsonl` carrying a `Skill` tool_use — so the
 * assertion reads the body the call site actually built, not a body this
 * test constructed itself.
 *
 * Red-before proof (rule 2, mutation given by the reviewer, run in
 * isolation and restored — see the diff below):
 *   in lib/run.js's syncToCloud:
 *     const skillsRead = await reportSkillReads({ repo, missionId, claimToken: token });
 *   ->
 *     const skillsRead = await reportSkillReads({ repo, missionId, claimToken: null });
 *   Confirmed: every other test in this file (and the whole suite) stays
 *   green under that mutation; only "the steps post for the skill read
 *   carries claim_token" below goes red.
 */
describe("syncToCloud wiring — the skill-read post at the real call site carries claim_token", () => {
  let home;
  let savedHome;
  let server;
  let seen;
  let syncToCloud;
  const dirs = [];

  function repoWithSkillTranscript(name) {
    const repo = mkdtempSync(join(tmpdir(), `morning-skillreads-callsite-${name}-`));
    dirs.push(repo);
    const log = new Log(join(repo, ".stwin"));
    log.append("MissionCreated", {
      id: `m-callsite-${name}`,
      goal: "skill read call-site claim_token",
      contract: {},
      policy: {},
      budget: { usd: 1, wallClockMs: 1, irreversibleEffects: 1, blastRadius: { repos: ["."], envs: [] }, tokens: 1 },
    });
    log.append("MissionPhaseChanged", { to: "COMPLETED" });
    const transcripts = join(repo, ".stwin", "transcripts");
    mkdirSync(transcripts, { recursive: true });
    writeFileSync(join(transcripts, "001.jsonl"), skillInvocation(`callsite-${name}`));
    return repo;
  }

  before(async () => {
    home = mkdtempSync(join(tmpdir(), "morning-skillreads-callsite-home-"));
    savedHome = process.env.HOME;
    process.env.HOME = home;
    process.env.MORNING_CREDENTIAL_STORE = "file";

    seen = [];
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => { raw += d; });
      req.on("end", () => {
        let body = {};
        try { body = JSON.parse(raw || "{}"); } catch { /* ignore */ }
        seen.push(body);
        res.setHeader("Connection", "close");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          ok: true,
          mission_id: body.mission_id,
          status: body.status || (body.passed ? "completed" : "failed"),
          ledger_binding: "absent",
          verdict_id: "v-callsite",
          passed: true,
          attempt: 1,
        }));
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();

    mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, ".morning", "cloud.json"), `${JSON.stringify({
      workspace_id: "ws-callsite",
      api_base: `http://127.0.0.1:${port}/api/functions`,
      credential_store: "file",
    })}\n`, { mode: 0o600 });
    writeFileSync(join(home, ".morning", "cli.token.ws-callsite"), "stwin_callsite\n", { mode: 0o600 });

    const cloud = await import(`../lib/cloud.js?t=callsite-${Date.now()}`);
    cloud.saveCloudConfig({
      token: "stwin_callsite",
      workspace_id: "ws-callsite",
      api_base: `http://127.0.0.1:${port}/api/functions`,
    });
    const run = await import(`../lib/run.js?t=callsite-${Date.now()}`);
    syncToCloud = run.syncToCloud;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    delete process.env.MORNING_CREDENTIAL_STORE;
    rmSync(home, { recursive: true, force: true });
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  beforeEach(() => { seen.length = 0; });

  it("the steps post for the skill read carries claim_token, on a claimed mission, exactly as syncToCloud passes it to reportSkillReads", async () => {
    const repo = repoWithSkillTranscript("claimed");
    const r = await syncToCloud(repo, "m-callsite-claimed", 0, "cli://claude-code", "claim-token-callsite-abc");
    assert.equal(r.ok, true, r.error);
    assert.equal(r.skills_read?.sent, 1, `skill read was not sent: ${JSON.stringify(r.skills_read)}`);

    const stepsPosts = seen.filter((b) => b.action === "steps" && Array.isArray(b.steps) && b.steps.some((s) => s.kind === "skill"));
    assert.equal(stepsPosts.length, 1, `expected exactly one skill-bearing steps post, saw: ${JSON.stringify(seen)}`);
    assert.equal(stepsPosts[0].claim_token, "claim-token-callsite-abc",
      "the real syncToCloud call site must forward its own claim token into reportSkillReads' post, not drop it");
  });

  it("the steps post for the skill read omits claim_token when the mission is unclaimed", async () => {
    const repo = repoWithSkillTranscript("unclaimed");
    const r = await syncToCloud(repo, "m-callsite-unclaimed", 0, "cli://claude-code", null);
    assert.equal(r.ok, true, r.error);
    assert.equal(r.skills_read?.sent, 1, `skill read was not sent: ${JSON.stringify(r.skills_read)}`);

    const stepsPosts = seen.filter((b) => b.action === "steps" && Array.isArray(b.steps) && b.steps.some((s) => s.kind === "skill"));
    assert.equal(stepsPosts.length, 1);
    assert.ok(!("claim_token" in stepsPosts[0]), "an unclaimed mission's skill-read steps post must not carry a claim_token field at all");
  });
});

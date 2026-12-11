/**
 * EVERY REPO WRITER REFUSES A PLANTED SYMLINK (SEC-09 class, re-verifier 2026-11-15).
 *
 * Round 2 fixed the watch heartbeat mirror and the claimed fleet plan. The
 * same defect was open in the other writers that put files into them
 * repository, reproduced by the re-verifier:
 *   - knowledge-pack `writeRepoUnderstanding` (via materializeEmployee): a
 *     planted `.stwin/repo-understanding.json` symlink overwrote an outside
 *     file; a `.stwin` symlink put the file outside the repository;
 *   - knowledge-pack `materializeContextPack`, `materializeSkills` (and its
 *     manifest), `materializeEmployee`'s SKILL.md under `.claude/skills/`;
 *   - repo-lock `writeMirror` (`acquireRepoLock`): a `.stwin` symlink put
 *     watch.lock outside;
 *   - review-log `recordReportShown`: appended through a symlink.
 * And the heartbeat's `.stwin`-symlink case had no guard of its own.
 *
 * THE OBSERVABLES: the bytes of the symlink's target (unchanged), and the
 * listing of the directory a symlinked `.stwin` / `.claude` points at (empty).
 * Each case proves its harness: the link is a link before the write.
 */
import assert from "node:assert/strict";
import { after, it } from "node:test";
import { describe } from "./loud-describe.js";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEYS = ["HOME", "MORNING_HOME"];
const SAVED = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const T = mkdtempSync(join(tmpdir(), "morning-repo-writers-"));
process.env.HOME = join(T, "home");
process.env.MORNING_HOME = join(T, "home", ".morning");
mkdirSync(process.env.MORNING_HOME, { recursive: true });
after(() => {
  for (const [k, v] of Object.entries(SAVED)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(T, { recursive: true, force: true });
});

const kp = await import("../lib/knowledge-pack.js");
const { acquireRepoLock, releaseRepoLock } = await import("../lib/repo-lock.js");
const { recordReportShown, reviewLogPath } = await import("../lib/review-log.js");
const { writeWatchHeartbeat } = await import("../lib/watch.js");

const VICTIM = "OPERATOR DATA — must survive\n";
let n = 0;
function fresh() {
  n += 1;
  const repo = join(T, `repo${n}`);
  mkdirSync(repo, { recursive: true });
  const outside = join(T, `outside${n}`);
  mkdirSync(outside);
  return { repo, outside };
}
function victimFile() {
  n += 1;
  const p = join(T, `victim${n}.txt`);
  writeFileSync(p, VICTIM);
  return p;
}
/** `<repo>/<name>` is a symlink to a directory outside the repository. */
function linkDir(repo, name, outside) {
  symlinkSync(outside, join(repo, name));
  assert.ok(lstatSync(join(repo, name)).isSymbolicLink(), "harness failure — no link planted");
}
const EMPLOYEE = { display_name: "Ann", role_title: "Eng", code_context: "line one" };

describe("SEC-09 class — every writer into the repository refuses a planted symlink", () => {
  it("knowledge-pack: a symlink at .stwin/repo-understanding.json is not written through", () => {
    const { repo } = fresh();
    mkdirSync(join(repo, ".stwin"));
    const v = victimFile();
    symlinkSync(v, join(repo, ".stwin", "repo-understanding.json"));
    kp.materializeEmployee(EMPLOYEE, repo);
    assert.equal(readFileSync(v, "utf8"), VICTIM, "repo-understanding.json was written through the symlink");
  });

  it("knowledge-pack: a .stwin symlink does not carry repo-understanding.json outside", () => {
    const { repo, outside } = fresh();
    linkDir(repo, ".stwin", outside);
    kp.materializeEmployee(EMPLOYEE, repo);
    assert.deepEqual(readdirSync(outside), [], "a file was written through the .stwin symlink");
  });

  it("knowledge-pack: a .claude symlink does not carry the employee's SKILL.md outside (or delete there)", () => {
    const { repo, outside } = fresh();
    mkdirSync(join(outside, "skills", "employee"), { recursive: true });
    writeFileSync(join(outside, "skills", "employee", "keep.txt"), VICTIM);
    linkDir(repo, ".claude", outside);
    kp.materializeEmployee(EMPLOYEE, repo);
    assert.deepEqual(readdirSync(join(outside, "skills", "employee")), ["keep.txt"], "the employee directory outside was replaced");
  });

  it("knowledge-pack: a .claude symlink does not carry granted skills or their manifest outside", () => {
    const { repo, outside } = fresh();
    linkDir(repo, ".claude", outside);
    kp.materializeSkills([{ slug: "writing", name: "writing", body: "# Writing\nWrite well.\n", content: "# Writing\n" }], repo);
    assert.deepEqual(readdirSync(outside), [], "a skill or manifest was written through the .claude symlink");
  });

  it("knowledge-pack: the context pack is not written through a .stwin symlink or a file symlink", () => {
    const { repo, outside } = fresh();
    linkDir(repo, ".stwin", outside);
    kp.materializeContextPack(repo, { context_pack: { standing: {} }, context_pack_status: "ok", context_pack_digest: "d" });
    assert.deepEqual(readdirSync(outside), [], "context-pack.json was written through the .stwin symlink");
    const r2 = fresh();
    mkdirSync(join(r2.repo, ".stwin"));
    const v = victimFile();
    symlinkSync(v, join(r2.repo, kp.CONTEXT_PACK_RELATIVE_PATH));
    kp.materializeContextPack(r2.repo, { context_pack: { standing: {} }, context_pack_status: "ok", context_pack_digest: "d" });
    assert.equal(readFileSync(v, "utf8"), VICTIM, "context-pack.json was written through the symlink");
  });

  it("repo-lock: a .stwin symlink does not carry the watch.lock mirror outside", () => {
    const { repo, outside } = fresh();
    linkDir(repo, ".stwin", outside);
    const r = acquireRepoLock(repo);
    try {
      assert.equal(r.ok, true, `harness failure — the authority lock was not taken: ${JSON.stringify(r)}`);
      assert.deepEqual(readdirSync(outside), [], "watch.lock was mirrored through the .stwin symlink");
    } finally {
      releaseRepoLock(repo);
    }
  });

  it("review-log: no append through a .stwin symlink or a file symlink", () => {
    const { repo, outside } = fresh();
    linkDir(repo, ".stwin", outside);
    assert.equal(recordReportShown(repo), false, "the review log said it wrote through a symlinked .stwin");
    assert.deepEqual(readdirSync(outside), []);
    const r2 = fresh();
    mkdirSync(join(r2.repo, ".stwin"));
    const v = victimFile();
    symlinkSync(v, reviewLogPath(r2.repo));
    assert.equal(recordReportShown(r2.repo), false);
    assert.equal(readFileSync(v, "utf8"), VICTIM, "the review log was appended through the symlink");
  });

  it("heartbeat: a .stwin symlink — to a directory, or to one that does not exist — gets nothing", () => {
    const { repo, outside } = fresh();
    linkDir(repo, ".stwin", outside);
    writeWatchHeartbeat(repo, { phase: "test" });
    assert.deepEqual(readdirSync(outside), [], "the heartbeat was written through the .stwin symlink");
    const r2 = fresh();
    const missing = join(r2.outside, "not-yet");
    symlinkSync(missing, join(r2.repo, ".stwin"));
    writeWatchHeartbeat(r2.repo, { phase: "test" });
    assert.deepEqual(readdirSync(r2.outside), [], "the heartbeat created the directory a dangling .stwin names");
  });

  it("CONTROL — a plain repository gets every file", () => {
    const { repo } = fresh();
    assert.equal(kp.materializeEmployee(EMPLOYEE, repo).ok, true);
    assert.ok(JSON.parse(readFileSync(join(repo, ".stwin", "repo-understanding.json"), "utf8")).lines.length);
    assert.equal(kp.materializeContextPack(repo, { context_pack: { standing: {} }, context_pack_status: "ok", context_pack_digest: "d" }).written, true);
    assert.equal(recordReportShown(repo), true);
    const sk = kp.materializeSkills([{ slug: "writing", name: "writing", body: "# Writing\nWrite well.\n", content: "# Writing\n" }], repo);
    assert.equal(sk.written?.[0]?.slug, "writing", `harness failure — the skill case above proves nothing: ${JSON.stringify(sk)}`);
    const r = acquireRepoLock(repo);
    try {
      assert.equal(r.ok, true);
      assert.ok(readdirSync(join(repo, ".stwin")).includes("watch.lock"), "the plain repository got no lock mirror");
    } finally {
      releaseRepoLock(repo);
    }
    writeWatchHeartbeat(repo, { phase: "test" });
    assert.ok(readdirSync(join(repo, ".stwin")).includes("watch.heartbeat.json"));
  });
});

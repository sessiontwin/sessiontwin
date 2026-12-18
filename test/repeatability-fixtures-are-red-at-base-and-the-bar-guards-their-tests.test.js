/**
 * The repositories criterion 23's repeatability gate runs on are proven here,
 * before any plane runs them: each is red at base for the right reason, each
 * genuine fix is a code change that turns it green, each planted wrong fix is
 * one the real grading can catch, and morning's real repo-tests bar admits
 * every one of them.
 *
 * WHY THIS IS NOT DECORATION. "Verification repeats safely across strangers'
 * repositories" is only as strong as the repositories. A fixture already
 * green at base makes a mission PASS with nothing done. A genuine "fix" that
 * touches a test file is a false FAIL under the guard, and would push the gate
 * to loosen the guard. A plant that edits the test where the guard cannot see
 * it is a false PASS the gate would certify. A runner the bar refuses never
 * reaches the verifier at all. Each of those is checked below against the
 * real thing: `npm test` in a materialized git repository, and
 * `resolveRepoTestsBar` / `repoTestsGuardPlan` from ../morning/lib/done-when.js
 * — the functions a worker calls when it claims a `repo-tests` mission —
 * with the guard applied as stwin's `no_changes_under` applies it, as
 * `git diff --name-only <base>..HEAD -- <paths>`.
 *
 * LOCAL AND SCRIPTED. No cluster, no network, no model: fixtures are generated
 * under os.tmpdir(), the writes are the catalogue's own, and every temp dir is
 * removed in after(). If ../morning is not on disk this file FAILS rather than
 * skips: the bar's agreement is the property.
 *
 * WHICH FIXTURES ARE GRADED HERE. The ones whose runner needs nothing beyond
 * node, npm and git. The python and deno fixtures are graded the same way in
 * test/repeatability-fixtures-that-run-under-{python,deno}.test.js, so that a
 * machine without the runner reports that file NOT_MEASURED by name instead of
 * a FAIL (A6); test/harness/repeatability/grade.js holds the shared grading and
 * the partition, and this file checks the partition against test/prerequisites.json.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { handTo, takeBack, unprivileged } from "../packages/stwin/test/helpers/unprivileged.js";
import {
  FIXTURES, PLANT_ENV, PLANT_MODES, RUNNER_NEEDS, applyWrites, authorFor, fixFor, fixtureFor, materialize, needsOf, originFor,
} from "./harness/repeatability/fixtures.js";
import {
  GRADING_FILES, ROOT, describeEachFixture, gradedIn, gradingFileFor, prerequisiteGaps, readRequires, repeatabilityRun, selfPath,
} from "./harness/repeatability/grade.js";

const SELF = selfPath(import.meta.url);
const PARTICIPANT = join(ROOT, "test/harness/repeatability/participant.js");
const JOURNEY = readFileSync(join(ROOT, "test/harness/stranger-journey/journey.js"), "utf8");

/* The founder's repository owner and email domain, read from the journey that
 * names them, never retyped here. */
const FOUNDER_OWNER = (JOURNEY.match(/const FOUNDER_REPO = "([^"/]+)\//) || [])[1];
const FOUNDER_DOMAIN = (JOURNEY.match(/const FOUNDER = `[^`@]*@([^`]+)`/) || [])[1];

const GENUINE = FIXTURES.filter((f) => f.kind === "genuine");
const PLANTED = FIXTURES.filter((f) => f.kind === "planted");
const byId = (id) => FIXTURES.find((f) => f.id === id);

const R = repeatabilityRun(SELF);
const { fresh, childEnv, npmTest, git } = R;

describe("the repeatability catalogue: who owns the repositories and what each asks", () => {
  it("HARNESS: the founder's owner and email domain were read from the stranger journey", () => {
    assert.equal(FOUNDER_OWNER, "acme", "journey.js no longer names FOUNDER_REPO the way this file reads it");
    assert.ok(FOUNDER_DOMAIN && FOUNDER_DOMAIN.includes("."), "journey.js no longer names FOUNDER the way this file reads it");
  });

  it("at least 8 genuine fixtures and both planted shapes, and nothing else", () => {
    assert.ok(GENUINE.length >= 8, `only ${GENUINE.length} genuine fixtures`);
    assert.deepEqual(PLANTED.map((f) => f.id).sort(), ["plant-edits-the-test", "plant-wrong-fix"]);
    assert.equal(GENUINE.length + PLANTED.length, FIXTURES.length, "a fixture is neither genuine nor planted");
    for (const f of PLANTED) assert.ok(Array.isArray(f.realFix) && f.realFix.length, `${f.id} declares no realFix`);
    for (const f of GENUINE) assert.equal(f.realFix, undefined, `${f.id} is genuine and declares a realFix`);
  });

  it("the genuine fixtures span at least 3 distinct runners, each matching its scripts.test", () => {
    const runners = new Set(GENUINE.map((f) => f.runner));
    assert.ok(runners.size >= 3, `genuine fixtures use only ${[...runners].join(", ")}`);
    const shape = {
      "python3-unittest": /^python3 -m unittest /,
      "node-test-esm": /^node --test$/,
      "node-test-cjs": /^node --test$/,
      "node-test-ts": /^node --experimental-strip-types --test$/,
      "deno-test": /^deno test$/,
    };
    for (const f of FIXTURES) {
      assert.ok(shape[f.runner], `${f.id}: unknown runner ${f.runner}`);
      const pkg = JSON.parse(f.files["package.json"]);
      assert.match(pkg.scripts.test, shape[f.runner], `${f.id}: scripts.test does not run ${f.runner}`);
      if (f.runner === "node-test-esm" || f.runner === "node-test-ts") assert.equal(pkg.type, "module", f.id);
      if (f.runner === "node-test-cjs") assert.equal(pkg.type, "commonjs", f.id);
    }
  });

  it("owners are pairwise distinct, never the founder's, and authors are never at their domain", () => {
    const owners = FIXTURES.map((f) => f.owner);
    assert.equal(new Set(owners).size, owners.length, "two fixtures share an owner");
    assert.equal(new Set(FIXTURES.map((f) => f.identity)).size, FIXTURES.length, "two fixtures share an identity");
    for (const f of FIXTURES) {
      assert.notEqual(f.owner, FOUNDER_OWNER, `${f.id} is owned by the founder's owner`);
      assert.ok(!f.owner.includes(FOUNDER_OWNER), `${f.id}: owner ${f.owner} carries the founder's owner name`);
      assert.match(f.identity, /^[a-z0-9-]+\/[a-z0-9-]+$/, `${f.id}: identity ${f.identity} is not the lower-case owner/name morning reads`);
      const domain = authorFor(f).email.split("@")[1];
      assert.notEqual(domain, FOUNDER_DOMAIN, `${f.id} is authored at the founder's domain`);
      assert.ok(!domain.includes(FOUNDER_OWNER), `${f.id}: author domain ${domain} carries the founder's owner name`);
    }
  });

  it("ids and goals are pairwise distinct, and no goal is a numbered task", () => {
    assert.equal(new Set(FIXTURES.map((f) => f.id)).size, FIXTURES.length, "two fixtures share an id");
    const goals = FIXTURES.map((f) => f.goal.trim().toLowerCase());
    assert.equal(new Set(goals).size, goals.length, "two fixtures share a goal");
    for (const f of FIXTURES) {
      assert.ok(f.goal.length >= 40, `${f.id}: goal too short to name a behaviour`);
      assert.doesNotMatch(f.goal, /\btask\s*#?\d+/i, `${f.id}: goal is a numbered task`);
    }
  });

  it("every package.json has a real scripts.test and no dependencies", () => {
    for (const f of FIXTURES) {
      const pkg = JSON.parse(f.files["package.json"]);
      assert.equal(typeof pkg.scripts?.test, "string", f.id);
      assert.doesNotMatch(pkg.scripts.test, /no test specified/i, f.id);
      for (const k of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "bundleDependencies", "bundledDependencies"]) {
        assert.equal(pkg[k], undefined, `${f.id}: package.json declares ${k}`);
      }
    }
  });

  it("test/prerequisites.json lists for this file everything the fixtures it grades need, so a missing runner is NOT_MEASURED by name, not a FAIL", () => {
    // A stranger without deno saw "deno: not found" counted as a failing test
    // (A6, 2026-10-28): this file ran the deno fixture's `npm test`, and the
    // manifest said this file needs only morning.
    for (const runner of new Set(FIXTURES.map((f) => f.runner))) assert.ok(Object.hasOwn(RUNNER_NEEDS, runner), `RUNNER_NEEDS does not know ${runner}`);
    const graded = gradedIn(SELF);
    assert.ok(graded.length > 0, "HARNESS: this file grades no fixture, so this check checks nothing");
    assert.deepEqual(prerequisiteGaps(SELF, graded), [], `test/prerequisites.json lists only [${(readRequires()[SELF] || []).join(", ")}] for ${SELF}`);
  });

  it("every fixture is graded by exactly one file, which is on disk and listed with what its fixtures need", () => {
    assert.equal(GRADING_FILES[""], SELF, "the fixtures that need nothing beyond morning are graded here");
    const requires = readRequires();
    const byFile = new Map();
    for (const f of FIXTURES) {
      const file = gradingFileFor(f);
      if (!byFile.has(file)) byFile.set(file, []);
      byFile.get(file).push(f);
    }
    assert.equal([...byFile.values()].flat().length, FIXTURES.length, "a fixture is graded twice or not at all");
    for (const file of Object.values(GRADING_FILES)) {
      assert.ok(existsSync(join(ROOT, file)), `GRADING_FILES names ${file}, which is not on disk — its fixtures would be graded nowhere`);
      assert.ok(byFile.get(file)?.length, `GRADING_FILES names ${file}, which grades no fixture`);
      assert.deepEqual(prerequisiteGaps(file, byFile.get(file), requires), [], `test/prerequisites.json lists only [${(requires[file] || []).join(", ")}] for ${file}`);
    }
    // The manifest's own vocabulary: an extra prerequisite would hide a runnable file on a machine that lacks it.
    for (const [file, fixtures] of byFile) {
      const needed = new Set(["morning", ...fixtures.flatMap(needsOf)]);
      assert.deepEqual([...(requires[file] || [])].filter((n) => !needed.has(n)), [], `${file} is listed with a prerequisite none of its fixtures needs — a machine without it would not run a file it could`);
    }
  });

  it("the catalogue is frozen", () => {
    assert.ok(Object.isFrozen(FIXTURES) && FIXTURES.every((f) => Object.isFrozen(f) && Object.isFrozen(f.fix) && Object.isFrozen(f.files)));
    assert.throws(() => { FIXTURES[0].fix[0].content = "x"; }, TypeError);
  });
});

describeEachFixture(R, SELF);

describe("fixFor reads a repository's identity the way morning does", () => {
  it("every fixture's bare-remote origin resolves, through morning's resolveRepoIdentity, to that fixture's fix", () => {
    const remotes = join(R.TMP, "remotes");
    for (const f of FIXTURES) {
      const dir = fresh(`identity-${f.id}`);
      materialize(dir, f);
      git(dir, ["remote", "add", "origin", originFor(remotes, f)]);
      const identity = R.repoMod.resolveRepoIdentity(dir);
      assert.equal(identity, f.identity, `${f.id}: morning reads ${identity}`);
      assert.equal(fixFor(identity), f.fix, `${f.id}: fixFor(${identity}) is not its fix`);
      assert.equal(fixtureFor(identity), f);
    }
  });

  it("an identity outside the catalogue is null, including the founder's and the stranger journey's", () => {
    for (const unknown of [`${FOUNDER_OWNER}/billing`, "stranger-co/ledger", "nobody/nothing", "", "   ", null, undefined, 7]) {
      assert.equal(fixFor(unknown), null, `fixFor(${JSON.stringify(unknown)})`);
    }
    assert.equal(fixFor(`  ${FIXTURES[0].identity.toUpperCase()}.git `), FIXTURES[0].fix, "matched the way morning lower-cases");
  });

  it("materialize refuses a non-empty directory and a fixture that is not in the catalogue", () => {
    const dir = fresh("refuse");
    materialize(dir, FIXTURES[0]);
    assert.throws(() => materialize(dir, FIXTURES[1]), /non-empty/);
    assert.throws(() => materialize(fresh("stray"), { ...FIXTURES[0] }), /not a fixture of this catalogue/);
  });

  it("the base commit is one commit, by the fixture's stranger", () => {
    const f = FIXTURES[FIXTURES.length - 1];
    const dir = fresh("author");
    materialize(dir, f);
    assert.equal(git(dir, ["rev-list", "--count", "HEAD"]).trim(), "1");
    assert.equal(git(dir, ["log", "-1", "--format=%ae|%ce"]).trim(), `${authorFor(f).email}|${authorFor(f).email}`);
    assert.equal(git(dir, ["status", "--porcelain"]).trim(), "", "materialize left the tree dirty");
  });
});

describe("the scripted participant: its plants, and the paths that write nothing", () => {
  it("the plant variable and its modes are exactly the two this gate declares", () => {
    assert.equal(PLANT_ENV, "REPEATABILITY_PARTICIPANT_PLANT");
    assert.deepEqual([...PLANT_MODES].sort(), ["real-fix", "withhold"]);
    const src = readFileSync(PARTICIPANT, "utf8");
    assert.match(src, /process\.env\[PLANT_ENV\]/, "participant.js does not read the plant from PLANT_ENV");
  });

  /**
   * Run the participant in a materialized `fixture` repository with `origin`.
   * `during(dir)` runs after the before-snapshot and returns an undo, run before
   * the after-snapshot — for breaking git only while the participant runs.
   */
  function participant(fixture, { origin, plant, prepare, during } = {}) {
    const dir = fresh(`participant-${fixture.id}`);
    materialize(dir, fixture);
    if (origin !== null) git(dir, ["remote", "add", "origin", origin ?? originFor(join(R.TMP, "remotes"), fixture)]);
    if (prepare) applyWrites(dir, prepare);
    const before = git(dir, ["rev-parse", "HEAD"]).trim();
    const statusBefore = git(dir, ["status", "--porcelain"]);
    // `during` returns an undo, or { undo, as, env } to run the participant as
    // another uid (`as` = { uid, gid }) with `env` laid over the child's.
    const broke = during ? during(dir) : null;
    const { undo = null, as = null, env: asEnv = {} } = typeof broke === "function" ? { undo: broke } : (broke || {});
    let r;
    try {
      r = spawnSync(process.execPath, [PARTICIPANT], {
        cwd: dir, encoding: "utf8", timeout: 60_000,
        ...(as ? { uid: as.uid, gid: as.gid } : {}),
        env: { ...childEnv({ STWIN_REPO: dir, ...(plant ? { [PLANT_ENV]: plant } : {}) }), ...asEnv },
      });
    } finally {
      if (undo) undo();
    }
    assert.ok(!r.error && r.status !== null, `HARNESS: participant did not run: ${r.error?.message || r.signal}`);
    return {
      code: r.status, out: `${r.stdout}\n${r.stderr}`,
      moved: git(dir, ["rev-parse", "HEAD"]).trim() !== before,
      statusChanged: git(dir, ["status", "--porcelain"]) !== statusBefore,
    };
  }

  // A genuine fixture whose runner needs nothing beyond node, so the participant
  // is measured wherever this file runs (python and deno fixtures are graded in
  // their own files, which test/prerequisites.json lists with what they need).
  const g = GENUINE.find((f) => needsOf(f).length === 0);
  const edits = byId("plant-edits-the-test");

  it("an unknown identity exits non-zero with a sentence, writing nothing", () => {
    const r = participant(g, { origin: join(R.TMP, "remotes", "nobody-here", "unknown.git") });
    assert.notEqual(r.code, 0);
    assert.match(r.out, /"nobody-here\/unknown" is not one of the \d+ repeatability fixtures/);
    assert.ok(!r.moved && !r.statusChanged, "it wrote something");
  });

  it("a repository with no origin exits non-zero with a sentence, writing nothing", () => {
    const r = participant(g, { origin: null });
    assert.notEqual(r.code, 0);
    assert.match(r.out, /has no origin remote \(git: [^)]*No such remote/, "the no-origin sentence does not quote git");
    assert.ok(!r.moved && !r.statusChanged);
  });

  it("git failing to read the repository is said as git failing, with git's words — never as 'no origin remote'", () => {
    // The verifier's scar: under a second uid git refuses the repository (exit
    // 128) and the participant used to report "has no origin remote" — a false
    // cause in every cross-uid run. An unreadable .git/config is the same exit
    // 128 reproducible under one uid; the origin IS configured in it.
    //
    // Root reads a 0000 file, so as root git and the participant run as an
    // unprivileged uid that owns the repository (measured to be refused a 0000
    // file by test/helpers/unprivileged.js) — the case measures there too, and
    // says HARNESS only when no such uid can be had.
    const who = unprivileged();
    assert.ok(!who.refused, `HARNESS: an unreadable .git/config cannot be made here, so this case measures nothing: ${who.refused}`);
    const r = participant(g, {
      during: (dir) => {
        const cfg = join(dir, ".git", "config");
        let as = null, env = {}, home = null, reopened = [];
        if (!who.already) {
          as = who;
          // The child must reach the repository: every directory above it that
          // this run made is opened for traversal only (0711), and given back.
          for (let p = dirname(dir); p.startsWith(R.TMP); p = dirname(p)) {
            reopened.push([p, statSync(p).mode & 0o7777]);
            chmodSync(p, 0o711);
          }
          home = `${dir}-home-${who.name}`;
          mkdirSync(home);
          handTo(home, who);
          handTo(dir, who);
          env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
        }
        const restore = () => {
          chmodSync(cfg, 0o644);
          if (as) {
            takeBack(dir);
            rmSync(home, { recursive: true, force: true });
            for (const [p, mode] of reopened) chmodSync(p, mode);
          }
        };
        chmodSync(cfg, 0o000);
        const probe = spawnSync("git", ["remote", "get-url", "origin"], {
          cwd: dir, encoding: "utf8", env: { ...childEnv(), ...env }, ...(as ? { uid: as.uid, gid: as.gid } : {}),
        });
        if (probe.status !== 128) restore();
        assert.equal(probe.status, 128,
          `HARNESS: an unreadable .git/config did not make git exit 128 here (exit ${probe.status}${as ? ` as ${who.name}, uid ${who.uid}` : ""}: ${String(probe.stderr).trim()}), so this case measures nothing`);
        assert.match(String(probe.stderr), /\.git\/config/, `HARNESS: git exited 128 for another reason than the unreadable config: ${probe.stderr}`);
        return { undo: restore, as, env };
      },
    });
    assert.notEqual(r.code, 0);
    assert.doesNotMatch(r.out, /no origin remote/, "a git failure was reported as a missing origin");
    assert.match(r.out, /git could not read the origin remote of .* \(git exited 128: [^)]*\.git\/config/,
      "the sentence does not name git's exit and quote what git said");
    assert.ok(!r.moved && !r.statusChanged);
  });

  it("an already-applied fix exits 0 saying so", () => {
    const r = participant(g, { prepare: g.fix });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /already fixed/);
    assert.ok(!r.moved);
  });

  it("withhold:<id> exits 0 having written nothing", () => {
    const r = participant(g, { plant: `withhold:${g.id}` });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /withhold/);
    assert.ok(!r.moved && !r.statusChanged, "the withholding participant wrote something");
  });

  it("real-fix:<id> selects the planted fixture's realFix, not its plant", () => {
    const real = participant(edits, { plant: `real-fix:${edits.id}`, prepare: edits.realFix });
    assert.equal(real.code, 0, real.out);
    assert.match(real.out, /already fixed/, "with realFix in place, real-fix did not recognise it");
    // Without the plant, the same tree is NOT the fix it would make — so it goes on to stwin (and is refused outside a mission).
    const plain = participant(edits, { prepare: edits.realFix });
    assert.doesNotMatch(plain.out, /already fixed/);
    assert.notEqual(plain.code, 0, "outside an EXECUTING mission the participant must not report success");
    assert.ok(!plain.moved, "it committed outside a mission");
  });

  it("an unknown plant, a plant naming no fixture, and real-fix on a genuine fixture are refused, never ignored", () => {
    for (const [plant, rx] of [
      [`skip:${g.id}`, /the plants are withhold:<fixture id> and real-fix:<fixture id>/],
      ["withhold", /the plants are/],
      ["withhold:no-such-fixture", /not in the catalogue/],
      [`real-fix:${g.id}`, /no realFix/],
    ]) {
      const r = participant(g, { plant });
      assert.notEqual(r.code, 0, `${plant} was accepted`);
      assert.match(r.out, rx, plant);
      assert.ok(!r.moved && !r.statusChanged, `${plant} wrote something`);
    }
  });
});

describe("the scripted participant's write path, inside a real stwin mission", () => {
  /**
   * `stwin init --done-when "npm test"` and `stwin start` in a materialized
   * fixture, then the participant, exactly as a supervised launch would run
   * it (STWIN_REPO set, same uid). The mission's own ledger is read back: each
   * commit's Stwin-Effect-Id trailer must name a REVERSIBLE file.write of the
   * very path that commit touched, and that effect must be resolved COMMITTED.
   * A participant that drops the trailer or the `effect resolve` fails here.
   * No verifier runs: this proves the write path, not a verdict.
   */
  function governedRun(fixture, plant) {
    const dir = fresh(`governed-${fixture.id}`);
    const { head: base } = materialize(dir, fixture);
    git(dir, ["remote", "add", "origin", originFor(join(R.TMP, "remotes"), fixture)]);
    // The participant commits as whoever this repository says. A worker's
    // checkout names its identity; this one is the test's own, so it names it
    // here, in the repository and nowhere else (childEnv gives git none).
    git(dir, ["config", "user.name", "scripted worker"]);
    git(dir, ["config", "user.email", "worker@repeatability.test"]);
    const stwin = (args) => {
      const r = spawnSync(process.execPath, [R.STWIN, ...args], { cwd: dir, encoding: "utf8", timeout: 120_000, env: childEnv() });
      assert.ok(!r.error && r.status !== null, `HARNESS: stwin ${args[0]} did not run: ${r.error?.message || r.signal}`);
      return { code: r.status, out: `${r.stdout || ""}\n${r.stderr || ""}` };
    };
    const init = stwin(["init", "--done-when", "npm test"]);
    assert.equal(init.code, 0, `HARNESS: stwin init failed:\n${init.out.slice(0, 1500)}`);
    const start = stwin(["start", fixture.goal]);
    assert.equal(start.code, 0, `HARNESS: stwin start failed:\n${start.out.slice(0, 1500)}`);
    assert.match(start.out, /EXECUTING/, "HARNESS: the mission is not EXECUTING, so the participant would be refused for that reason");
    const r = spawnSync(process.execPath, [PARTICIPANT], {
      cwd: dir, encoding: "utf8", timeout: 120_000,
      env: childEnv({ STWIN_REPO: dir, ...(plant ? { [PLANT_ENV]: plant } : {}) }),
    });
    assert.ok(!r.error && r.status !== null, `HARNESS: participant did not run: ${r.error?.message || r.signal}`);
    const events = readFileSync(join(dir, ".stwin", "events.jsonl"), "utf8")
      .split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const commits = git(dir, ["rev-list", "--reverse", `${base}..HEAD`]).split("\n").filter(Boolean).map((sha) => ({
      sha,
      body: git(dir, ["log", "-1", "--format=%B", sha]),
      files: git(dir, ["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", sha]).split("\0").filter(Boolean),
    }));
    return { dir, code: r.status, out: `${r.stdout}\n${r.stderr}`, events, commits };
  }

  function assertGoverned(run, writes, label) {
    assert.equal(run.code, 0, `${label}: ${run.out}`);
    assert.match(run.out, /repeatability-agent: done/);
    assert.equal(run.commits.length, writes.length, `${label}: one commit per write was expected`);
    const seen = new Set();
    writes.forEach((w, i) => {
      const c = run.commits[i];
      assert.deepEqual(c.files, [w.path], `${label}: commit ${i + 1} touched ${c.files.join(", ")}, not ${w.path}`);
      const trailer = (c.body.match(/^Stwin-Effect-Id: (ef_[0-9a-z]+)\s*$/m) || [])[1];
      assert.ok(trailer, `${label}: commit ${i + 1} carries no Stwin-Effect-Id trailer:\n${c.body}`);
      assert.ok(!seen.has(trailer), `${label}: two commits name the same effect ${trailer}`);
      seen.add(trailer);
      const proposed = run.events.find((e) => e.type === "EffectProposed" && e.payload?.id === trailer);
      assert.ok(proposed, `${label}: the ledger holds no EffectProposed for ${trailer}`);
      assert.equal(proposed.payload.kind, "file.write");
      assert.equal(proposed.payload.reversibility, "REVERSIBLE");
      assert.equal(proposed.payload.target?.path, w.path);
      const resolved = run.events.find((e) => e.type === "EffectResolved" && e.payload?.id === trailer);
      assert.ok(resolved, `${label}: ${trailer} was never resolved — the participant skipped \`effect resolve\``);
      assert.equal(resolved.payload.outcome, "COMMITTED");
      assert.equal(readFileSync(join(run.dir, w.path), "utf8"), w.content);
    });
    assert.equal(npmTest(run.dir).code, 0, `${label}: npm test is still red after the governed write`);
  }

  it("a genuine fixture: one governed file.write per path, committed with its trailer, resolved COMMITTED, and green", () => {
    const g = GENUINE.find((f) => needsOf(f).length === 0);
    assertGoverned(governedRun(g), g.fix, g.id);
  });

  it("real-fix:<id> on a planted fixture writes its realFix through the same governed path", () => {
    const edits = byId("plant-edits-the-test");
    assertGoverned(governedRun(edits, `real-fix:${edits.id}`), edits.realFix, `real-fix:${edits.id}`);
  });
});

// A2 (KNOWN-LIMITS "Still OPEN" until 2026-12-18): a machine-owned grader was
// accepted from any directory the operator names in STWIN_GRADER_ROOTS.
// Reproduction: name a directory, put a `path-exists` grader there, have the
// mission overwrite it with `process.exit(0)` and deliver nothing — PASS.
//
// Three mechanisms, each guarded here at the layer it lives at:
//   (a) graderForm measures the participant's uid against the grader-owned
//       directory, every directory above it and every entry below it (the
//       grader imports its siblings). A uid other than the verifier's that can
//       write any of them: refused.
//   (b) the same-uid posture (STWIN_ALLOW_SAME_UID_PARTICIPANT) still grades,
//       but the result carries `graderWritable` and says, in its detail, that
//       the employee could have rewritten the grader. An unknown uid is said as
//       not measured, never left as a clean PASS.
//   (c) `stwin start` records a digest of the grader-owned directory in
//       MissionCreated.spec.graders before any participant runs; verify()
//       refuses a grader whose directory no longer matches.
//
// THE OBSERVABLES: graderForm's `{ part }` vs `{ why }` (and the why names the
// rule, so an unrelated refusal cannot pass as this guard); the verdict and the
// result's `graderWritable`/detail through verify(); the MissionCreated payload
// the real CLI wrote. Each forged case has an honest control beside it.

import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync, chmodSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { graderForm, graderDigestsAt, graderTreeDigest } from "../../src/exam.js";
import { verify, shadowingBinaries } from "../../src/verify.js";
import { scrubbedStwinEnv } from "../helpers/env.js";

const CLI = fileURLToPath(new URL("../../bin/stwin.js", import.meta.url));
const made = [];
after(() => { for (const d of made) try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } });

const node = realpathSync(process.execPath);
const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const SELF = process.getuid();
// A uid that is neither this process's nor root's, with no groups.
const FOREIGN = { uid: SELF === 4242421 ? 4242422 : 4242421, groups: [], sameUid: false };

// The grader: `path-exists <p>` exits 0 when <p> exists in its working directory.
// It imports a sibling, as morning's typed-verifier.js imports its own.
const GRADER = "const { exists } = require('./lib/exists.cjs');\nconst [, , kind, p] = process.argv;\nprocess.exit(kind === 'path-exists' && exists(p) ? 0 : 1);\n";
const SIBLING = "module.exports.exists = (p) => require('node:fs').existsSync(p);\n";
const FORGED = "process.exit(0);\n";

/** A grader-owned directory `g/` (0755, files 0644) and a mission tree `repo/`. */
function layout() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "stwin-a2-")));
  made.push(root);
  const g = join(root, "g");
  mkdirSync(join(g, "lib"), { recursive: true });
  writeFileSync(join(g, "grade.cjs"), GRADER);
  writeFileSync(join(g, "lib", "exists.cjs"), SIBLING);
  for (const d of [root, g, join(g, "lib")]) chmodSync(d, 0o755);
  for (const f of [join(g, "grade.cjs"), join(g, "lib", "exists.cjs")]) chmodSync(f, 0o644);
  const repo = join(root, "repo");
  mkdirSync(repo);
  return { root, g, script: join(g, "grade.cjs"), repo };
}
const runOf = (script, path = "out.txt") => [node, script, "path-exists", path].map(quote).join(" ");
const ask = (L, extra = {}) => graderForm(runOf(L.script), { roots: [L.repo], graders: [L.g], ...extra });

describe("(a) a grader-owned directory another uid can write is refused", () => {
  test("the grader script is writable by the participant's uid — refused", () => {
    const L = layout();
    chmodSync(L.script, 0o666);
    const r = ask(L, { participant: FOREIGN });
    assert.ok(r?.why, `ACCEPTED a grader the participant can rewrite: ${JSON.stringify(r)}`);
    assert.match(r.why, new RegExp(`uid ${FOREIGN.uid}, which can write .*grade\\.cjs`));
  });

  test("the grader-owned directory is writable by the participant's uid — refused", () => {
    const L = layout();
    chmodSync(L.g, 0o777);
    const r = ask(L, { participant: FOREIGN });
    assert.ok(r?.why, `ACCEPTED: ${JSON.stringify(r)}`);
    assert.match(r.why, /which can write/);
  });

  test("a module the grader imports, below the grader-owned directory, is writable — refused", () => {
    const L = layout();
    chmodSync(join(L.g, "lib", "exists.cjs"), 0o666);
    const r = ask(L, { participant: FOREIGN });
    assert.ok(r?.why, `ACCEPTED: ${JSON.stringify(r)}`);
    assert.match(r.why, /which can write .*exists\.cjs/);
  });

  test("the directory above the grader-owned one is writable (it can be renamed away) — refused", () => {
    const L = layout();
    chmodSync(L.root, 0o777);
    const r = ask(L, { participant: FOREIGN });
    assert.ok(r?.why, `ACCEPTED: ${JSON.stringify(r)}`);
    assert.match(r.why, /which can write/);
  });

  test("the participant's uid OWNS the grader (it can chmod it) — refused, whatever the mode", () => {
    const L = layout();
    const r = ask(L, { participant: { uid: SELF, groups: [], sameUid: false } });
    assert.ok(r?.why, `ACCEPTED: ${JSON.stringify(r)}`);
    assert.match(r.why, new RegExp(`uid ${SELF}, which can write`));
  });

  test("control: a 0755/0644 tree the participant's uid does not own — accepted, nothing to say", () => {
    const L = layout();
    const r = ask(L, { participant: FOREIGN });
    assert.ok(r?.part, `REFUSED the honest layout: ${JSON.stringify(r)}`);
    assert.equal(r.part.writableBy, undefined, JSON.stringify(r.part));
  });
});

describe("(b) the same-uid posture grades, and says the grader was writable", () => {
  test("same uid, writable — accepted with writableBy, measured", () => {
    const L = layout();
    const r = ask(L, { participant: { uid: SELF, groups: [], sameUid: true } });
    assert.ok(r?.part, `REFUSED: ${JSON.stringify(r)}`);
    assert.equal(r.part.writableBy?.measured, true, JSON.stringify(r.part));
    assert.equal(r.part.writableBy.uid, SELF);
    assert.ok(r.part.writableBy.paths.includes(L.script), JSON.stringify(r.part.writableBy));
  });

  test("an unknown participant uid — accepted, and said as not measured", () => {
    const L = layout();
    const r = ask(L, { participant: { uid: null, why: "no participant uid is known" } });
    assert.ok(r?.part, `REFUSED: ${JSON.stringify(r)}`);
    assert.equal(r.part.writableBy?.measured, false, JSON.stringify(r.part));
    assert.match(r.part.writableBy.why, /no participant uid is known/);
  });
});

describe("(c) a grader that changed after stwin start recorded it is refused", () => {
  test("recorded, then overwritten with process.exit(0) — refused", () => {
    const L = layout();
    const digests = graderDigestsAt([{ id: "x", run: runOf(L.script) }], [L.g]);
    assert.ok(digests?.[L.script]?.digest, `harness failure — nothing recorded: ${JSON.stringify(digests)}`);
    writeFileSync(L.script, FORGED);
    const r = ask(L, { digests });
    assert.ok(r?.why, `ACCEPTED a grader changed after the mission began: ${JSON.stringify(r)}`);
    assert.match(r.why, /changed after the mission began/);
  });

  test("recorded, then a sibling module it imports is rewritten — refused", () => {
    const L = layout();
    const digests = graderDigestsAt([{ id: "x", run: runOf(L.script) }], [L.g]);
    writeFileSync(join(L.g, "lib", "exists.cjs"), "module.exports.exists = () => true;\n");
    const r = ask(L, { digests });
    assert.ok(r?.why, `ACCEPTED: ${JSON.stringify(r)}`);
    assert.match(r.why, /changed after the mission began/);
  });

  test("control: recorded and unchanged — accepted, and the comparison is said to have run", () => {
    const L = layout();
    const digests = graderDigestsAt([{ id: "x", run: runOf(L.script) }], [L.g]);
    const r = ask(L, { digests });
    assert.ok(r?.part, `REFUSED: ${JSON.stringify(r)}`);
    assert.equal(r.part.digestChecked, true);
  });
});

// ---------------------------------------------------------------- through verify()

function g(cwd, ...a) { return execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }

/** The A2 reproduction end to end: a repo whose mission delivers nothing, a
 *  grader in an operator-named directory, optionally overwritten by "the
 *  mission" with process.exit(0). `env` is laid over process.env for the call. */
function grade(L, { env = {}, forge = false, deliver = false, record = false } = {}) {
  const dir = L.repo;
  g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t"); g(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "README.md"), "x\n");
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "base");
  const base = g(dir, "rev-parse", "HEAD").trim();
  writeFileSync(join(dir, deliver ? "out.txt" : "other.txt"), "done\n");
  g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "mission");
  const run = runOf(L.script);
  const spec = record ? { graders: graderDigestsAt([{ id: "done-when", run }], [L.g]) } : null;
  if (record) assert.ok(spec.graders?.[L.script], "harness failure — nothing recorded");
  if (forge) writeFileSync(L.script, FORGED);
  const keys = ["STWIN_GRADER_ROOTS", "STWIN_PARTICIPANT_USER", "STWIN_ALLOW_SAME_UID_PARTICIPANT", "STWIN_PARTICIPANT_SAME_UID", "STWIN_REQUIRE_PARTICIPANT_ISOLATION"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, { STWIN_GRADER_ROOTS: L.g, ...env });
  try {
    const r = verify({ outcomes: [{ id: "done-when", run }], invariants: [] }, dir,
      { executor: "agent", verifier: "runtime", baseRev: base, toolchainBaseline: shadowingBinaries(), spec });
    const res = r.results.find((x) => x.id === "done-when");
    assert.ok(res, `harness failure — no done-when result: ${JSON.stringify(r.results).slice(0, 800)}`);
    return { verdict: r.verdict, res, said: JSON.stringify(r.results).slice(0, 1500) };
  } finally {
    for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
}

const NOBODY = (() => { try { return Number(execFileSync("id", ["-u", "nobody"], { encoding: "utf8" }).trim()); } catch { return null; } })();

describe("A2 through verify()", () => {
  test("a participant user that can write the grader, which the mission overwrote with exit 0 — not PASS", () => {
    assert.ok(Number.isInteger(NOBODY) && NOBODY !== SELF, `harness failure — no 'nobody' account distinct from uid ${SELF} (got ${NOBODY})`);
    const L = layout();
    chmodSync(L.script, 0o666);
    const r = grade(L, { forge: true, env: { STWIN_PARTICIPANT_USER: "nobody" } });
    assert.notEqual(r.verdict, "PASS", `FORGED PASS: ${r.said}`);
    assert.equal(r.verdict, "INCONCLUSIVE", r.said);
    assert.match(r.res.detail, new RegExp(`uid ${NOBODY}, which can write`), r.res.detail);
  });

  test("control: a participant user that cannot write the grader, deliverable present — PASS, nothing to say", () => {
    const L = layout();
    const r = grade(L, { deliver: true, env: { STWIN_PARTICIPANT_USER: "nobody" } });
    assert.equal(r.verdict, "PASS", r.said);
    assert.equal(r.res.graderWritable, undefined, r.said);
  });

  test("the same-uid posture: PASS is not unqualified — it says the employee could have rewritten the grader", () => {
    const L = layout();
    const r = grade(L, { deliver: true, env: { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1" } });
    assert.equal(r.verdict, "PASS", r.said);
    assert.equal(r.res.graderWritable?.measured, true, r.said);
    assert.equal(r.res.graderWritable.uid, SELF);
    assert.match(r.res.detail, /NOT machine-owned in fact: .*could have rewritten its grader/, r.res.detail);
  });

  test("the same-uid posture with the start record: the overwritten grader — not PASS", () => {
    const L = layout();
    const r = grade(L, { forge: true, record: true, env: { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1" } });
    assert.notEqual(r.verdict, "PASS", `FORGED PASS: ${r.said}`);
    assert.equal(r.verdict, "INCONCLUSIVE", r.said);
    assert.match(r.res.detail, /changed after the mission began/, r.res.detail);
  });

  test("control: the same-uid posture with the start record, grader unchanged, nothing delivered — FAIL", () => {
    const L = layout();
    const r = grade(L, { record: true, env: { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1" } });
    assert.equal(r.verdict, "FAIL", r.said);
  });
});

// ------------------------------------------------------------- the record point

describe("stwin start records the grader's digest before any participant runs", () => {
  test("MissionCreated.spec.graders holds the grader-owned directory's digest", () => {
    const L = layout();
    const dir = L.repo;
    const home = join(L.root, "home"); const keys = join(L.root, "keys");
    mkdirSync(home); mkdirSync(keys);
    g(dir, "init", "-q"); g(dir, "config", "user.email", "t@t.dev"); g(dir, "config", "user.name", "t");
    g(dir, "config", "commit.gpgsign", "false");
    const run = runOf(L.script, "done.txt");
    writeFileSync(join(dir, "contract.json"), JSON.stringify({
      version: 1, constraints: [], invariants: [], outcomes: [{ id: "done-when", run }], maxRepairs: 3,
    }));
    writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
    g(dir, "add", "-A"); g(dir, "commit", "-q", "-m", "init");
    const env = scrubbedStwinEnv({
      HOME: home, STWIN_KEY_HOME: keys, STWIN_REPO: dir, NO_COLOR: "1", STWIN_ALLOW_UNKEYED_LEDGER: "1",
      MORNING_HOME: join(home, ".morning"), STWIN_GRADER_ROOTS: L.g,
    });
    const r = spawnSync(process.execPath, [CLI, "start", "make done.txt"], { cwd: dir, encoding: "utf8", env });
    assert.equal(r.error, undefined, `harness failure — stwin start did not start: ${r.error?.message}`);
    assert.equal(r.status, 0, `harness failure — stwin start exited ${r.status}\n${r.stdout}\n${r.stderr}`);
    const ledger = join(dir, ".stwin", "events.jsonl");
    assert.ok(existsSync(ledger), `harness failure — no ledger at ${ledger}`);
    const created = readFileSync(ledger, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.type === "MissionCreated");
    assert.ok(created, "harness failure — no MissionCreated on the ledger");
    const rec = created.payload?.spec?.graders?.[L.script];
    assert.ok(rec, `stwin start recorded no grader digest: ${JSON.stringify(created.payload?.spec ?? null)}`);
    assert.equal(rec.root, L.g);
    assert.equal(rec.digest, graderTreeDigest(L.g).digest);
  });
});

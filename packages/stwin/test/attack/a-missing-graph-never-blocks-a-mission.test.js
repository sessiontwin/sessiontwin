// The code graph is an economy measure, not a gate.
//
// Built into stwin (native indexer). An external `graphify` CLI is an optional
// upgrade when already on PATH — never required, never a mission failure.
// This file drives the real CLI: empty tree, native source, and fake graphify.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, readFileSync, chmodSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const SNAPSHOT = scratch("stwin-graphfunnel-snap-");
import { cpSync } from "node:fs";
for (const d of ["bin", "src", "hooks"]) cpSync(join(ROOT, d), join(SNAPSHOT, d), { recursive: true });
cpSync(join(ROOT, "package.json"), join(SNAPSHOT, "package.json"));
const CLI = join(SNAPSHOT, "bin", "stwin.js");

/** A PATH with no graphify at all — just enough to run node and git. */
const NODE_DIR = dirname(process.execPath);
const bareEnv = (s) => ({ ...process.env, PATH: `${NODE_DIR}:/usr/bin:/bin:/usr/sbin`, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keyHome });

/** A fake `graphify` that writes a plausible AST graph when asked to update. */
function fakeGraphifyBin() {
  const bin = scratch("stwin-graphfake-");
  writeFileSync(join(bin, "graphify"), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "graphify 0.9.36-fake"; exit 0; fi
mkdir -p graphify-out
cat > graphify-out/graph.json <<'EOF'
{"nodes":[{"id":"a","label":"token_meter()","source_file":"src/meter.py","source_location":"L10"},
{"id":"b","label":"meter_helper()","source_file":"src/meter.py","source_location":"L40"}],
"links":[{"source":"a","target":"b","relation":"calls"}],"directed":true}
EOF
exit 0
`);
  chmodSync(join(bin, "graphify"), 0o755);
  return bin;
}

function scaffold({ withSource = false } = {}) {
  const repo = scratch("stwin-graphfunnel-");
  const keyHome = scratch("stwin-graphfunnel-keys-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) spawnSync("git", a, { cwd: repo, stdio: "ignore" });
  writeFileSync(join(repo, "work.txt"), "seed\n");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f done.txt", expect: { exit: 0 } }], maxRepairs: 1,
  }));
  writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [],
  }));
  if (withSource) {
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "src", "meter.py"), "def token_meter():\n    return 1\n\ndef meter_helper():\n    return 2\n");
  }
  spawnSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });
  return { repo, keyHome };
}

const cli = (s, args, env) => ran(process.execPath, [CLI, ...args], { cwd: s.repo, env }, `stwin ${args.join(" ")}`);
const events = (s) =>
  readFileSync(join(s.repo, ".stwin", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

describe("without source, no CODE CONTEXT — and the mission still runs", () => {
  test("graph status exits 0; start and brief work graphless on an empty tree", () => {
    const s = scaffold();
    const env = bareEnv(s);

    const st = cli(s, ["graph", "status"], env);
    assert.equal(st.status, 0, "a missing graph must not be an error state");
    assert.match(st.stdout, /no graph/, "the operator sees absence, not a crash");

    const start = cli(s, ["start", "improve the token meter", "--budget-irreversible", "1"], env);
    assert.equal(start.status, 0, `harness failure — start: ${start.stderr}`);

    const brief = cli(s, ["brief"], env);
    assert.equal(brief.status, 0, `a graphless brief must compile: ${brief.stderr}`);
    assert.doesNotMatch(brief.stdout, /CODE CONTEXT/, "no graph, no section — no empty scaffolding");
    assert.match(brief.stdout, /## CONTRACT/, "the rest of the brief is intact");
  });
});

describe("native indexer — automatic, no graphify install", () => {
  test("ensure builds from source without graphify; brief carries CODE CONTEXT", () => {
    const s = scaffold({ withSource: true });
    const env = bareEnv(s);

    const start = cli(s, ["start", "improve the token meter", "--budget-irreversible", "1"], env);
    assert.equal(start.status, 0, `harness failure — start: ${start.stderr}`);

    const ensure = cli(s, ["graph", "ensure"], env);
    assert.equal(ensure.status, 0, `graph ensure failed: ${ensure.stderr}`);
    assert.match(ensure.stdout, /built [0-9a-f]{12}/, "the build must state digest");
    assert.match(ensure.stdout, /native/, "built-in indexer, not an external install");

    const gi = events(s).find((e) => e.type === "GraphIndexed");
    assert.ok(gi, "a build during a mission must be recorded on the ledger");

    const brief = cli(s, ["brief"], env);
    assert.match(brief.stdout, /## CODE CONTEXT/, "the participant must see the map");
    assert.match(brief.stdout, /token_meter/, "goal keywords must select the right nodes");
  });

  test("stwin brief alone auto-indexes — no prior graph ensure required", () => {
    const s = scaffold({ withSource: true });
    const env = bareEnv(s);
    const start = cli(s, ["start", "improve the token meter", "--budget-irreversible", "1"], env);
    assert.equal(start.status, 0, `harness failure — start: ${start.stderr}`);

    const brief = cli(s, ["brief"], env);
    assert.equal(brief.status, 0, `brief failed: ${brief.stderr}`);
    assert.match(brief.stdout, /## CODE CONTEXT/, "cmdBrief must ensureGraph before compile");
    assert.match(brief.stdout, /token_meter/);
  });

  test("graph ensure records GraphIndexed when disk is fresh but ledger has no digest", () => {
    // morning doctor / pre-start ensure builds on disk with no mission ledger.
    // After start, a non-force ensure is fresh — it must still leave an audit trail.
    const s = scaffold({ withSource: true });
    const env = bareEnv(s);
    const pre = cli(s, ["graph", "ensure"], env);
    assert.equal(pre.status, 0);
    assert.match(pre.stdout, /built/);

    const start = cli(s, ["start", "improve the token meter", "--budget-irreversible", "1"], env);
    assert.equal(start.status, 0);

    assert.equal(events(s).some((e) => e.type === "GraphIndexed"), false,
      "pre-start ensure must not invent a mission event");

    const again = cli(s, ["graph", "ensure"], env);
    assert.equal(again.status, 0);
    assert.match(again.stdout, /fresh/);

    const gi = events(s).find((e) => e.type === "GraphIndexed");
    assert.ok(gi, "fresh-on-disk + empty ledger must still record GraphIndexed");
    assert.ok(gi.payload?.code_context?.lines?.length, "payload must carry CODE CONTEXT lines for cloud sync");
  });
});

describe("with graphify on PATH, the brief gains a digest-pinned code map", () => {
  test("ensure builds, the ledger records it, and the brief carries the section", () => {
    const s = scaffold();
    const env = { ...process.env, PATH: `${fakeGraphifyBin()}:${NODE_DIR}:/usr/bin:/bin`, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keyHome };

    const start = cli(s, ["start", "improve the token meter", "--budget-irreversible", "1"], env);
    assert.equal(start.status, 0, `harness failure — start: ${start.stderr}`);

    const ensure = cli(s, ["graph", "ensure"], env);
    assert.equal(ensure.status, 0, `graph ensure failed: ${ensure.stderr}`);
    assert.match(ensure.stdout, /built [0-9a-f]{12} · 2 nodes/, "the build must state digest and size");

    const gi = events(s).find((e) => e.type === "GraphIndexed");
    assert.ok(gi, "a build during a mission must be recorded on the ledger");
    assert.match(gi.payload.digest, /^[0-9a-f]{12}$/);
    assert.equal(gi.payload.nodeCount, 2);

    const brief = cli(s, ["brief"], env);
    assert.match(brief.stdout, /## CODE CONTEXT/, "the participant must see the map");
    assert.match(brief.stdout, new RegExp(`graph ${gi.payload.digest}`),
      "the section must be pinned to the exact recorded build");
    assert.match(brief.stdout, /token_meter\(\)/, "goal keywords must select the right nodes");

    const again = cli(s, ["brief"], env);

    // The brief has exactly one field that is a live readout rather than a
    // function of the ledger: `UNATTENDED`, which `state.js` computes as
    // `Date.now() - lastAttendedAt` on every fold. Comparing raw stdout therefore
    // failed whenever these two spawns straddled a whole second — observed as a
    // `0s` → `1s` diff, roughly a 1-in-N flake that had nothing to do with the
    // graph this test is about. It was found by a lane that hit it and chased it
    // rather than re-running (CLAUDE.md rule 3).
    //
    // The right assertion is not "every byte is stable" — that was never true and
    // a passing version of it would only mean the clock had not ticked. It is:
    // everything compiled FROM THE LEDGER is stable, and the one live field is
    // well-formed. That is the guarantee the brief actually offers a successor
    // participant, and it is now stated rather than approximated.
    const UNATTENDED = /UNATTENDED: \S+/;
    assert.match(brief.stdout, UNATTENDED, "the brief must report unattended time");
    const stable = (out) => out.replace(UNATTENDED, "UNATTENDED: <live>");
    assert.equal(
      stable(again.stdout),
      stable(brief.stdout),
      "the brief's determinism guarantee must survive the graph",
    );
  });

  test("a graphify that crashes falls back to native — mission stays open", () => {
    const s = scaffold({ withSource: true });
    const broken = scratch("stwin-graphbroken-");
    writeFileSync(join(broken, "graphify"), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ok; exit 0; fi\necho "boom" >&2; exit 3\n`);
    chmodSync(join(broken, "graphify"), 0o755);
    const env = { ...process.env, PATH: `${broken}:${NODE_DIR}:/usr/bin:/bin`, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keyHome };

    const start = cli(s, ["start", "improve the meter", "--budget-irreversible", "1"], env);
    assert.equal(start.status, 0, `harness failure — start: ${start.stderr}`);

    const ensure = cli(s, ["graph", "ensure"], env);
    assert.equal(ensure.status, 0, "a broken external indexer must not become a broken mission");
    assert.match(ensure.stdout, /built /, "native fallback still builds");
    assert.match(ensure.stdout, /native/);

    const brief = cli(s, ["brief"], env);
    assert.equal(brief.status, 0);
    assert.match(brief.stdout, /CODE CONTEXT/);
  });
});

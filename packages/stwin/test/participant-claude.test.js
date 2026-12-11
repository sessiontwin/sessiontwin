// The measuring participant, tested without a model.
//
// `bin/participant-claude.mjs` is the one participant that reports what it
// spent, and every claim it makes must survive the provider lying by
// omission: usage present, usage absent, output that is not JSON at all. The
// fake `claude` on PATH emits each shape on demand — no network, no real
// model, no real spend anywhere in this file.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, cpSync, chmodSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { ran } from "./helpers/spawn.js";
import { scratch } from "./helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const SNAPSHOT = scratch("stwin-pclaude-snap-");
for (const d of ["bin", "src", "hooks"]) cpSync(join(ROOT, d), join(SNAPSHOT, d), { recursive: true });
cpSync(join(ROOT, "package.json"), join(SNAPSHOT, "package.json"));
const WRAPPER = join(SNAPSHOT, "bin", "participant-claude.mjs");
const CLI = join(SNAPSHOT, "bin", "stwin.js");

/** A `claude` that answers instantly with whatever this test needs. */
function fakeClaude(body) {
  const bin = scratch("stwin-pclaude-fake-");
  writeFileSync(join(bin, "claude"), `#!/bin/sh\ncat <<'FAKE_EOF'\n${body}\nFAKE_EOF\n`);
  chmodSync(join(bin, "claude"), 0o755);
  return bin;
}

function scaffold() {
  const repo = scratch("stwin-pclaude-");
  const keyHome = scratch("stwin-pclaude-keys-");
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
  spawnSync("git", ["add", "-A"], { cwd: repo, stdio: "ignore" });
  spawnSync("git", ["commit", "-q", "-m", "init"], { cwd: repo, stdio: "ignore" });

  const start = ran("node", [CLI, "start", "measure things", "--budget-irreversible", "1", "--budget-usd", "200"],
    { cwd: repo, env: { ...process.env, STWIN_REPO: repo, STWIN_KEY_HOME: keyHome } }, "stwin start");
  assert.equal(start.status, 0, `harness failure — mission did not start: ${start.stderr}`);
  return { repo, keyHome };
}

function runWrapper(s, fakeBin) {
  return ran("node", [WRAPPER, "summarize the mission"], {
    cwd: s.repo,
    env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keyHome },
  }, "participant-claude.mjs");
}

const events = (s) =>
  readFileSync(join(s.repo, ".stwin", "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const statusOut = (s) => ran("node", [CLI, "status"],
  { cwd: s.repo, env: { ...process.env, STWIN_REPO: s.repo, STWIN_KEY_HOME: s.keyHome } }, "stwin status").stdout;

describe("the wrapper reports what the provider measured", () => {
  test("usage present: the split reaches the ledger and the sum reaches status", () => {
    const s = scaffold();
    const fake = fakeClaude(JSON.stringify({
      type: "result", result: "the answer text",
      total_cost_usd: 0.37,
      usage: { input_tokens: 1000, output_tokens: 300, cache_creation_input_tokens: 200, cache_read_input_tokens: 4000 },
    }));

    const r = runWrapper(s, fake);
    assert.equal(r.status, 0, `wrapper failed: ${r.stderr}`);
    assert.match(r.stdout, /the answer text/,
      "the participant contract is the answer on stdout — a meter must not eat it");

    const cost = events(s).find((e) => e.type === "BudgetConsumed");
    assert.ok(cost, "no BudgetConsumed on the ledger — the wrapper measured and told nobody");
    assert.equal(cost.payload.usd, 0.37);
    assert.deepEqual(cost.payload.tokens, { input: 1200, output: 300, cachedInput: 4000 },
      "input must fold cache_creation in, cached must carry cache_read");

    assert.match(statusOut(s), /tok 1,500/, "the measured sum must reach the budget line");
  });

  test("usage absent: usd is recorded and the mission says unmeasured, not 0", () => {
    const s = scaffold();
    const fake = fakeClaude(JSON.stringify({ type: "result", result: "answer", total_cost_usd: 0.12 }));

    const r = runWrapper(s, fake);
    assert.equal(r.status, 0, `wrapper failed: ${r.stderr}`);

    const cost = events(s).find((e) => e.type === "BudgetConsumed");
    assert.ok(cost, "usd was known — it must still be reported");
    assert.equal(cost.payload.usd, 0.12);
    assert.equal(cost.payload.tokens, null, "no usage means tokens: null, not an invented count");

    const out = statusOut(s);
    assert.match(out, /tok — \(1 unmeasured\)/);
    assert.doesNotMatch(out, /tok 0\b/);
  });

  test("non-JSON output: the answer passes through and nothing is reported", () => {
    const s = scaffold();
    const fake = fakeClaude("plain prose, no JSON here");
    const before = events(s).length;

    const r = runWrapper(s, fake);
    assert.equal(r.status, 0, `wrapper failed: ${r.stderr}`);
    assert.match(r.stdout, /plain prose/, "an unmeasurable answer is still the answer");
    assert.equal(events(s).length, before,
      "nothing measurable means nothing reported — a guessed report is worse than none");
    assert.match(statusOut(s), /nothing reporting cost/,
      "the mission must say nobody reported, which is the truth");
  });
});

describe("the runtime stays model-indifferent", () => {
  test("nothing in src/ imports the wrapper", () => {
    // The wrapper is participant-side by design. The day the runtime imports
    // it, the runtime has a favourite model and the two-loop boundary has a
    // hole. Checked mechanically so a refactor cannot do it quietly.
    for (const f of readdirSync(join(ROOT, "src"), { recursive: true })) {
      if (!String(f).endsWith(".js")) continue;
      const src = readFileSync(join(ROOT, "src", String(f)), "utf8");
      assert.doesNotMatch(src, /participant-claude/,
        `src/${f} references participant-claude — the runtime must not know its participants' models`);
    }
  });
});

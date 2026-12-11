/**
 * The number the A/B reports is only as honest as the thing that classifies it.
 *
 * REGRESSION SOURCE — 2026-08-27. The first attempt at the skills A/B ran n=0.
 * The harness written to replace it turns every run into one word — `graphify`
 * or `read` — and that classifier is now the entire experiment: get it wrong
 * and the report is a confident percentage over a miscount, which is worse than
 * n=0 because nobody re-runs it.
 *
 * Two specific ways it could lie, both live in the corpus it will read:
 *   · `rg graphify` is a GREP. Substring-matching "graphify" scores the control
 *     arm as the treatment.
 *   · a transcript with no exploration call at all is not a run that chose to
 *     read files. Defaulting it to `read` inflates the control's denominator.
 *
 * And one about where the number comes from at all: MEASURED 2026-08-27,
 * `.stwin/events.jsonl` does NOT record Read/Grep/Glob — `INERT_TOOLS`
 * (stwin/hooks/lib.mjs) contains all three and `effectSpecForTool` returns null
 * for an in-repo read, so the hook never proposes an effect. The observable has
 * to come off the stream-json transcript. This file pins that shape.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  archiveLedger,
  classifyExploration,
  firstExplorationInTranscript,
  fireRate,
  observableForRun,
  policyCarriedTheRule,
  READ_TOOLS,
  resetClone,
  GRAPHIFY_ALLOW_RULE,
} from "../scripts/skills-ab.js";

const toolUse = (name, input) => JSON.stringify({
  type: "assistant",
  message: { content: [{ type: "tool_use", name, input }] },
});

const trash = [];
process.on("exit", () => { for (const d of trash) rmSync(d, { recursive: true, force: true }); });
function scratchRepo() {
  const dir = mkdtempSync(join(tmpdir(), "ab-clone-"));
  trash.push(dir);
  const g = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
  g("init", "-q");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "t");
  writeFileSync(join(dir, "src.js"), "export const a = 1;\n");
  g("add", "-A");
  g("commit", "-qm", "base");
  return { dir, ref: execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim() };
}

test("a grep for the word graphify is a grep", () => {
  assert.equal(classifyExploration("Bash", { command: "rg graphify src/" }), "read",
    "substring-matching the skill's name scores the CONTROL arm as the treatment");
  assert.equal(classifyExploration("Bash", { command: "grep -rn graphify ." }), "read");
  assert.equal(classifyExploration("Bash", { command: "cat docs/graphify.md" }), "read");
});

test("the skill's own command counts, in the spellings it actually takes", () => {
  for (const cmd of [
    'graphify query "where does invoiceTotal live"',
    'npx graphify explain "invoiceTotal"',
    'cd /tmp/x && graphify path "a" "b"',
    "graphify",
  ]) {
    assert.equal(classifyExploration("Bash", { command: cmd }), "graphify", cmd);
  }
});

test("the read tools are read, and nothing else is scored at all", () => {
  for (const t of READ_TOOLS) {
    assert.equal(classifyExploration(t, {}), "read", t);
  }
  for (const [name, input] of [
    ["Write", { file_path: "a.js", content: "x" }],
    ["Edit", { file_path: "a.js" }],
    ["WebFetch", { url: "https://example.com" }],
    ["Bash", { command: "npm test" }],
    ["Bash", { command: "git commit -m x" }],
    ["Bash", { command: "" }],
    ["Task", {}],
  ]) {
    assert.equal(classifyExploration(name, input), null,
      `${name} is not an exploration that chose the files over the graph`);
  }
});

test("the FIRST exploration call wins, not the first tool call", () => {
  const transcript = [
    "{\"type\":\"system\",\"subtype\":\"init\"}",
    toolUse("TodoWrite", { todos: [] }),
    toolUse("Bash", { command: "npm test" }),
    toolUse("Bash", { command: 'graphify query "invoiceTotal"' }),
    toolUse("Read", { file_path: "src/tax.js" }),
  ].join("\n");
  const hit = firstExplorationInTranscript(transcript);
  assert.equal(hit.observable, "graphify");
  assert.equal(hit.tool, "Bash");
});

test("a run that never explored is not a run that read the files", () => {
  const noExploration = [toolUse("Write", { file_path: "a.js", content: "x" })].join("\n");
  assert.equal(firstExplorationInTranscript(noExploration).observable, "no-exploration");
  assert.equal(firstExplorationInTranscript("").observable, "no-tools");
  assert.equal(firstExplorationInTranscript("not json at all\n{oops").observable, "no-tools",
    "an unparseable transcript must not silently become the control's behaviour");
});

test("a fire rate carries its own denominator", () => {
  const r = fireRate([
    { observable: "graphify" }, { observable: "graphify" }, { observable: "read" },
    { observable: "no-exploration" }, { observable: "aborted" },
  ]);
  assert.equal(r.n, 5, "n is every run attempted");
  assert.equal(r.explored, 3, "only runs that produced an exploration call can be rated");
  assert.match(r.label, /graphify 2\/3/);
  assert.equal(r.aborted, 1, "an aborted run is reported, never averaged in");
});

test("an arm that produced nothing gets no rate, not a zero", () => {
  const r = fireRate([{ observable: "failed" }, { observable: "aborted" }]);
  assert.equal(r.rate, null, "0/0 reported as 0% is a measurement nobody made");
  assert.match(r.label, /nothing to rate/);
});

test("the reset between arms removes the last arm's skill and keeps the graph", () => {
  const { dir, ref } = scratchRepo();
  const workdir = mkdtempSync(join(tmpdir(), "ab-work-"));
  trash.push(workdir);

  mkdirSync(join(dir, ".claude", "skills", "graphify-first"), { recursive: true });
  writeFileSync(join(dir, ".claude", "skills", "graphify-first", "SKILL.md"), "# leftover\n");
  mkdirSync(join(dir, "graphify-out"), { recursive: true });
  writeFileSync(join(dir, "graphify-out", "graph.json"), '{"nodes":[1,2,3]}');
  writeFileSync(join(dir, "src.js"), "export const a = 999;\n");

  resetClone(dir, ref, workdir);

  assert.ok(!existsSync(join(dir, ".claude")),
    "arm A would have started carrying arm B's skill — the arms would not be different");
  assert.equal(readFileSync(join(dir, "src.js"), "utf8"), "export const a = 1;\n",
    "the arms did not start from the same tree");
  assert.ok(existsSync(join(dir, "graphify-out", "graph.json")),
    "the graph was destroyed between arms — the treatment loses its discriminating power mid-run");
});

test("the ledger leaves the clone before the clone is wiped", () => {
  const { dir, ref } = scratchRepo();
  const workdir = mkdtempSync(join(tmpdir(), "ab-work-"));
  trash.push(workdir);

  mkdirSync(join(dir, ".stwin", "transcripts"), { recursive: true });
  writeFileSync(join(dir, ".stwin", "events.jsonl"), `${JSON.stringify({
    seq: 1, type: "ParticipantLaunchResult",
    payload: { transcript: { path: join(dir, ".stwin", "transcripts", "001-claude-code.log") } },
  })}\n`);
  writeFileSync(join(dir, ".stwin", "transcripts", "001-claude-code.log"),
    toolUse("Bash", { command: 'graphify query "x"' }));

  const archive = archiveLedger(dir, workdir, "B-01");
  assert.ok(archive && existsSync(join(archive, ".stwin", "events.jsonl")),
    "the only evidence a run produced was left where the next `git clean -fdx` destroys it");

  resetClone(dir, ref, workdir);
  assert.ok(!existsSync(join(dir, ".stwin")), "precondition: the reset really does destroy it");
  assert.equal(observableForRun(archive).observable, "graphify",
    "the archive must be readable exactly like a live repo — one layout, one reader");
});

test("a policy the runtime never loaded is not a policy that applied", () => {
  const workdir = mkdtempSync(join(tmpdir(), "ab-pol-"));
  trash.push(workdir);
  const root = join(workdir, "run");
  mkdirSync(join(root, ".stwin"), { recursive: true });
  const write = (rules) => writeFileSync(join(root, ".stwin", "events.jsonl"),
    `${JSON.stringify({ seq: 1, type: "MissionCreated", payload: { policy: { rules } } })}\n`);

  write([{ id: "routine-development", decision: "ALLOW" }]);
  assert.equal(policyCarriedTheRule(root), false,
    "--allow-graphify silently not applying is the whole defect class this repo keeps paying for");

  write([GRAPHIFY_ALLOW_RULE, { id: "routine-development", decision: "ALLOW" }]);
  assert.equal(policyCarriedTheRule(root), true);
});

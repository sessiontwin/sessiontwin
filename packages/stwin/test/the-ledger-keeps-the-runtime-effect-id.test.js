/**
 * THE LEDGER KEEPS THE RUNTIME'S EFFECT ID.
 *
 * `stwin effect propose` computes an effect's identity from kind, idempotency
 * key and target (`effectId`), and every event it appends after the proposal —
 * the authorisation, the capability, the resolution — is keyed on that id. The
 * proposal itself was built as `classify({ id, ...spec, taint })`, so an `id`
 * field inside the participant's JSON spread OVER the computed one: the
 * EffectProposed event carried the participant's id while every later event
 * carried the runtime's, and the fold, which creates an effect only from
 * EffectProposed, never saw the effect the runtime had authorised. The id the
 * CLI printed then resolved to nothing.
 *
 * This is a ledger-identity test: one proposal, one id, the same on stdout, on
 * the EffectProposed event, and for `stwin effect resolve`.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

function executingMission(prefix) {
  const dir = scratch(prefix);
  const home = scratch(prefix + "home-");
  const g = (...a) => {
    const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, `harness failure — git ${a.join(" ")}: ${r.stderr}`);
  };
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [],
    outcomes: [{ id: "ok", run: "test -f README.md" }], maxRepairs: 3,
  }));
  writeFileSync(join(dir, "stwin.policy.json"), JSON.stringify({
    defaults: { unclassified: "REQUIRE_APPROVAL" },
    rules: [{ id: "routine-development", decision: "ALLOW", when: { kind: { in: ["file.write"] } } }],
  }));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = scrubbedStwinEnv({
    HOME: home, STWIN_REPO: dir, MORNING_HOME: join(home, ".morning"),
  });
  const cli = (...args) => spawnSync("node", [CLI, ...args], { cwd: dir, encoding: "utf8", env });
  const s = cli("start", "write a readme");
  assert.equal(s.status, 0, `harness failure — stwin start: ${plain(s.stderr)}`);
  return {
    dir, cli,
    events: () => readFileSync(join(dir, ".stwin", "events.jsonl"), "utf8")
      .trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)),
  };
}

function propose(m, spec) {
  const r = m.cli("effect", "propose", JSON.stringify(spec));
  assert.equal(r.status, 0, `harness failure — effect propose exited ${r.status}: ${plain(r.stderr)}`);
  return JSON.parse(plain(r.stdout).trim().split("\n").pop());
}

describe("the ledger keeps the runtime's effect id", () => {
  test("a spec carrying its own `id` is recorded, and resolved, under the id the CLI printed", () => {
    const m = executingMission("stwin-effect-id-");
    const printed = propose(m, {
      id: "eff_x", kind: "file.write", target: { path: "README.md" }, idempotencyKey: "readme-1",
    });
    assert.ok(printed.id && printed.capability, "harness failure — propose printed no id and capability");

    // The id the CLI printed is the id the operator and the hook will use.
    writeFileSync(join(m.dir, "README.md"), "# hi\n");
    const r = m.cli("effect", "resolve", printed.id, "--capability", printed.capability);
    assert.equal(r.status, 0, `the printed id could not be resolved (exit ${r.status}):\n${plain(r.stderr)}`);
    assert.ok(m.events().some((e) => e.type === "EffectResolved" && e.payload.id === printed.id),
      "resolve exited 0 but recorded no EffectResolved for the printed id");

    const proposed = m.events().filter((e) => e.type === "EffectProposed");
    assert.equal(proposed.length, 1, "harness failure — expected one EffectProposed");
    assert.equal(proposed[0].payload.id, printed.id,
      `EffectProposed carries "${proposed[0].payload.id}" but the CLI printed "${printed.id}"`);
    assert.notEqual(proposed[0].payload.id, "eff_x", "the participant chose the effect's identity");

    // Every event about this effect names the same id.
    const named = m.events().filter((e) => e.type.startsWith("Effect"))
      .map((e) => e.payload?.id).filter(Boolean);
    assert.deepEqual([...new Set(named)], [printed.id], `the ledger names more than one id: ${[...new Set(named)]}`);
  });

  test("CONTROL: a spec with no `id` behaves the same — the id is always the runtime's", () => {
    const m = executingMission("stwin-effect-id-control-");
    const printed = propose(m, { kind: "file.write", target: { path: "README.md" }, idempotencyKey: "readme-1" });
    const proposed = m.events().filter((e) => e.type === "EffectProposed");
    assert.equal(proposed[0].payload.id, printed.id);
    writeFileSync(join(m.dir, "README.md"), "# hi\n");
    assert.equal(m.cli("effect", "resolve", printed.id, "--capability", printed.capability).status, 0);
  });
});

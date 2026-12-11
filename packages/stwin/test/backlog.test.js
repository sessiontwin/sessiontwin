import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseBacklogContent,
  validateBacklog,
  nextEligibleItem,
  loadState,
  saveState,
  markItem,
  backlogSummary,
  dependenciesMet,
} from "../src/backlog.js";

const SAMPLE = `
repo: stwin
parent_goal: "Example project builds itself to Gate 2"

items:
  - id: night-01
    goal: "Backlog runner"
    done_when: "node --test test/backlog.test.js"
    budget_wall: 8h
    budget_usd: 80

  - id: night-02
    goal: "Fleet coordinator"
    done_when: "node --test test/fleet/fleet.test.js"
    depends: [night-01]
`;

describe("backlog parse + validate", () => {
  test("parses minimal YAML backlog", () => {
    const doc = validateBacklog(parseBacklogContent(SAMPLE));
    assert.equal(doc.items.length, 2);
    assert.equal(doc.items[1].depends[0], "night-01");
    assert.equal(doc.items[0].budget_wall, "8h");
  });

  test("parses JSON backlog", () => {
    const doc = validateBacklog(parseBacklogContent(JSON.stringify({
      items: [{ id: "a", goal: "g", done_when: "true" }],
    })));
    assert.equal(doc.items[0].id, "a");
  });

  test("rejects unknown dependency", () => {
    assert.throws(
      () => validateBacklog(parseBacklogContent(`
items:
  - id: a
    goal: g
    done_when: "true"
    depends: [missing]
`)),
      /unknown id: missing/,
    );
  });
});

describe("backlog scheduling", () => {
  test("returns first item with satisfied depends", () => {
    const backlog = validateBacklog(parseBacklogContent(SAMPLE));
    const state = { items: {} };
    assert.equal(nextEligibleItem(backlog, state)?.id, "night-01");

    markItem(mkRepo(), state, "night-01", "PASS");
    assert.equal(nextEligibleItem(backlog, state)?.id, "night-02");

    markItem(mkRepo(), state, "night-02", "PASS");
    assert.equal(nextEligibleItem(backlog, state), null);
  });

  test("skips blocked items until depends pass", () => {
    const backlog = validateBacklog(parseBacklogContent(SAMPLE));
    const state = { items: { "night-02": "pending" } };
    assert.equal(nextEligibleItem(backlog, state)?.id, "night-01");
    assert.equal(dependenciesMet(backlog.items[1], state), false);
  });

  test("summarizes progress", () => {
    const backlog = validateBacklog(parseBacklogContent(SAMPLE));
    const state = { items: { "night-01": "PASS" } };
    const sum = backlogSummary(backlog, state);
    assert.equal(sum.done, 1);
    assert.equal(sum.total, 2);
    assert.equal(sum.complete, false);
  });
});

describe("backlog state persistence", () => {
  test("round-trips state file", () => {
    const repo = mkRepo();
    const state = loadState(repo);
    markItem(repo, state, "night-01", "PASS");
    const again = loadState(repo);
    assert.equal(again.items["night-01"], "PASS");
    rmSync(repo, { recursive: true, force: true });
  });
});

function mkRepo() {
  const repo = mkdtempSync(join(tmpdir(), "backlog-"));
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  saveState(repo, { items: {} });
  return repo;
}

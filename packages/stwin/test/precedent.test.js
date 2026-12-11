// Precedent that survives a mission. Without this the Twin could only act on a
// class its owner had ruled on three times *inside one mission*, which real
// missions almost never contain — so it never acted at all, and looked alive
// only because the tests seeded it artificially.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { remember, recall, rejected, storePath, STORE } from "../src/precedent.js";
import { Log } from "../src/log.js";
import { fold } from "../src/state.js";
import { preferences, decide, decisionClass } from "../src/twin.js";
import { scratch } from "./helpers/scratch.js";

const repo = () => scratch("stwin-prec-");
const SECRET = "test-mission-secret";
const EFFECT = { id: "ef_x", kind: "deploy", target: { env: "staging", service: "billing" }, reversibility: "REVERSIBLE" };

describe("the store", () => {
  test("an empty repository has no precedent", () => {
    assert.deepEqual(recall(repo()), []);
  });

  test("what is remembered comes back, in order", () => {
    const r = repo();
    remember(r, { missionId: "m1", seq: 4, classKey: "k", choice: "approve" }, SECRET);
    remember(r, { missionId: "m2", seq: 9, classKey: "k", choice: "approve" }, SECRET);
    const all = recall(r, SECRET);
    assert.equal(all.length, 2);
    assert.equal(all[0].missionId, "m1");
    assert.equal(all[1].seq, 9);
  });

  test("every entry stays traceable to the mission and event that created it", () => {
    const r = repo();
    remember(r, { missionId: "m1", seq: 4, classKey: "k", choice: "deny" }, SECRET);
    const e = recall(r, SECRET)[0];
    for (const f of ["ts", "missionId", "seq", "classKey", "choice", "author"]) assert.ok(f in e, `missing ${f}`);
    assert.equal(e.author, "human", "only a human decision is ever evidence");
  });

  test("a corrupt line is skipped, not fatal — this file is advisory", () => {
    const r = repo();
    remember(r, { missionId: "m1", seq: 1, classKey: "k", choice: "approve" }, SECRET);
    appendFileSync(storePath(r), "{ this is not json\n");
    remember(r, { missionId: "m2", seq: 2, classKey: "k", choice: "approve" }, SECRET);
    assert.equal(recall(r, SECRET).length, 2, "losing one line must never stop a mission");
  });

  test("it lives outside .stwin, so resetting a mission does not erase it", () => {
    assert.ok(!STORE.includes(".stwin/"), "a store inside .stwin dies with the mission");
  });
});

describe("the Twin reads it", () => {
  function mission(r) {
    const log = new Log(join(r, ".stwin"));
    log.append("MissionCreated", { id: "m_now", goal: "g", contract: { outcomes: [] }, policy: { rules: [] } });
    log.append("EffectProposed", EFFECT);
    return log;
  }

  test("with no history at all it still abstains", () => {
    const r = repo(); const log = mission(r);
    const v = decide(fold(log.read()), log.read(), { effect: EFFECT, policyDecision: "REQUIRE_APPROVAL", repo: r, secret: SECRET });
    assert.equal(v.rule, "no-precedent");
  });

  test("three decisions from three EARLIER missions are enough", () => {
    const r = repo(); const log = mission(r);
    const key = decisionClass(EFFECT).key;
    for (const m of ["m1", "m2", "m3"]) remember(r, { missionId: m, seq: 7, classKey: key, choice: "approve" }, SECRET);

    const v = decide(fold(log.read()), log.read(), { effect: EFFECT, policyDecision: "REQUIRE_APPROVAL", repo: r, secret: SECRET });
    assert.equal(v.outcome, "approve");
    assert.equal(v.rule, "follow-precedent");
    assert.equal(v.precedents.total, 3);
  });

  test("cited evidence names the mission it came from, not a bare number", () => {
    const r = repo(); const log = mission(r);
    const key = decisionClass(EFFECT).key;
    for (const m of ["m1", "m2", "m3"]) remember(r, { missionId: m, seq: 7, classKey: key, choice: "approve" }, SECRET);
    const p = preferences(fold(log.read()), log.read(), r, SECRET).get(key);
    assert.ok(p.evidence.every((e) => String(e).includes("#")), `evidence must stay traceable: ${p.evidence}`);
  });

  test("a contradiction from an earlier mission still disqualifies the class", () => {
    const r = repo(); const log = mission(r);
    const key = decisionClass(EFFECT).key;
    for (const m of ["m1", "m2", "m3"]) remember(r, { missionId: m, seq: 1, classKey: key, choice: "approve" }, SECRET);
    remember(r, { missionId: "m4", seq: 1, classKey: key, choice: "deny" }, SECRET);
    assert.equal(decide(fold(log.read()), log.read(), { effect: EFFECT, policyDecision: "REQUIRE_APPROVAL", repo: r, secret: SECRET }).rule,
                 "contradicted");
  });

  test("precedent from a different class is not consulted", () => {
    const r = repo(); const log = mission(r);
    const other = decisionClass({ ...EFFECT, target: { env: "production", service: "billing" } }).key;
    for (const m of ["m1", "m2", "m3"]) remember(r, { missionId: m, seq: 1, classKey: other, choice: "approve" }, SECRET);
    assert.equal(decide(fold(log.read()), log.read(), { effect: EFFECT, policyDecision: "REQUIRE_APPROVAL", repo: r, secret: SECRET }).rule,
                 "no-precedent");
  });

  test("without a repo the Twin sees only the mission — the store is opt-in", () => {
    const r = repo(); const log = mission(r);
    const key = decisionClass(EFFECT).key;
    for (const m of ["m1", "m2", "m3"]) remember(r, { missionId: m, seq: 1, classKey: key, choice: "approve" }, SECRET);
    assert.equal(decide(fold(log.read()), log.read(), { effect: EFFECT, policyDecision: "REQUIRE_APPROVAL" }).rule,
                 "no-precedent");
  });
});

describe("precedent cannot be forged, and the current mission is not counted twice", () => {
  const KEY = decisionClass(EFFECT).key;

  test("an unsealed line claiming author:human is not evidence", () => {
    const r = repo();
    // Exactly the attack: three appended lines turn abstain into approve.
    for (let i = 0; i < 3; i++) {
      appendFileSync(storePath(r), JSON.stringify({
        ts: new Date().toISOString(), missionId: `forged${i}`, seq: i,
        classKey: KEY, choice: "approve", author: "human",
      }) + "\n");
    }
    assert.equal(recall(r, SECRET).length, 0, "a claim of human authority anything can write is not evidence");
    assert.equal(rejected(r, SECRET), 3, "and the forgery must be visible, not silently dropped");
  });

  test("a sealed entry whose contents were edited is refused", () => {
    const r = repo();
    remember(r, { missionId: "m1", seq: 1, classKey: KEY, choice: "deny" }, SECRET);
    const line = JSON.parse(readFileSync(storePath(r), "utf8").trim());
    line.choice = "approve";                       // flip the answer, keep the mac
    writeFileSync(storePath(r), JSON.stringify(line) + "\n");
    assert.equal(recall(r, SECRET).length, 0, "the seal must cover the choice, not just the shape");
  });

  test("a store sealed with a different mission's secret is refused", () => {
    const r = repo();
    remember(r, { missionId: "m1", seq: 1, classKey: KEY, choice: "approve" }, "someone-elses-secret");
    assert.equal(recall(r, SECRET).length, 0);
  });

  test("the current mission's decisions are not counted twice", () => {
    // The CLI writes each human answer to the store as it happens, and the
    // ledger already holds it. Counting both halved MIN_SUPPORT.
    const r = repo();
    const log = new Log(join(r, ".stwin"));
    log.append("MissionCreated", { id: "m_now", goal: "g", contract: { outcomes: [] }, policy: { rules: [] } });
    log.append("EffectProposed", EFFECT);
    log.append("DecisionQueued", { id: "d1", effectId: EFFECT.id, question: "?", byDefault: "deny", deadline: "x" });
    log.append("DecisionResolved", { id: "d1", choice: "approve", author: "human" });
    remember(r, { missionId: "m_now", seq: 4, classKey: KEY, choice: "approve" }, SECRET);

    const p = preferences(fold(log.read()), log.read(), r, SECRET).get(KEY);
    assert.equal(p.total, 1, "one human decision must count once, however many places record it");
  });

  test("an entry with no mission id is not evidence", () => {
    // The residual hole in the first fix: `p.missionId && p.missionId === state.id`
    // let an unattributable line skip the current-mission exclusion, and the
    // double-count returned through the gap in its own repair.
    const r = repo();
    const log = new Log(join(r, ".stwin"));
    log.append("MissionCreated", { id: "m_now", goal: "g", contract: { outcomes: [] }, policy: { rules: [] } });
    log.append("EffectProposed", EFFECT);
    log.append("DecisionQueued", { id: "d1", effectId: EFFECT.id, question: "?", byDefault: "deny", deadline: "x" });
    log.append("DecisionResolved", { id: "d1", choice: "approve", author: "human" });
    remember(r, { missionId: undefined, seq: 4, classKey: KEY, choice: "approve" }, SECRET);

    const p = preferences(fold(log.read()), log.read(), r, SECRET).get(KEY);
    assert.equal(p.total, 1, "an unattributable entry must not add support");
  });

  test("two decisions never reach the three-decision gate", () => {
    const r = repo();
    const log = new Log(join(r, ".stwin"));
    log.append("MissionCreated", { id: "m_now", goal: "g", contract: { outcomes: [] }, policy: { rules: [] } });
    log.append("EffectProposed", EFFECT);
    for (let i = 0; i < 2; i++) {
      log.append("DecisionQueued", { id: `d${i}`, effectId: EFFECT.id, question: "?", byDefault: "deny", deadline: "x" });
      log.append("DecisionResolved", { id: `d${i}`, choice: "approve", author: "human" });
      remember(r, { missionId: "m_now", seq: i, classKey: KEY, choice: "approve" }, SECRET);
    }
    const v = decide(fold(log.read()), log.read(), { effect: EFFECT, policyDecision: "REQUIRE_APPROVAL", repo: r, secret: SECRET });
    assert.equal(v.outcome, "abstain", "the documented minimum is three; two must not suffice");
    assert.equal(v.rule, "no-precedent");
  });
});

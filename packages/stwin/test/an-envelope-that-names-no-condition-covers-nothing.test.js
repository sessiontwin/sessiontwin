// AN ENVELOPE THAT NAMES NO CONDITION COVERS NOTHING.
//
// `stwin preauth --covers '{}'` is refused at the mint, because an empty
// condition object is vacuously true in the policy matcher: `matches(effect, {})`
// is `true` for every effect, IRREVERSIBLE ones included. But the mint is only
// one door. An envelope already in a ledger — minted by an older build, or
// written by anything that is not `cmdPreauth` — reached `envelopeState` as
// `live`, and `coveredBy` then handed `{}` to the matcher, so it pre-authorised
// every effect at the choke point, ahead of R1 and the human.
//
// The guard lives where `live` is decided (`envelopeState`, via `coversProblems`),
// so the enforcing path (`coveredBy`) and both surfaces that SHOW an envelope
// (`stwin preauth list`, the brief's PRE-AUTHORISED block) agree.
//
// Distinguishing observable: `coveredBy(envelope{covers:{}}, push, now, matches)`
// is `true` with the guard reverted and `false` with it; `envelopeState` reads
// `live` vs `invalid`.
// CONTROL: a one-condition envelope is still live and still covers its effect.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { matches } from "../src/policy.js";
import { coveredBy, envelopeState, coversProblems } from "../src/decisions.js";
import { compileBrief } from "../src/brief.js";
import { declareBudget } from "../src/budget.js";

const HOUR = 3600_000;
const live = (covers) => ({ id: "env_x", covers, expiresAt: new Date(Date.now() + HOUR).toISOString(), maxUses: 20, uses: 0, revoked: false });
const push = { kind: "shell.run", reversibility: "IRREVERSIBLE", target: { command: "git push --force origin main" } };

describe("an envelope whose covers names no condition is not live", () => {
  test("HARNESS: the matcher really is vacuously true on {} — the hole this guards", () => {
    assert.equal(matches(push, {}), true, "harness assumption broken: matches(effect, {}) is no longer vacuous");
  });

  test("covers {} is reported invalid, not live", () => {
    assert.equal(envelopeState(live({})), "invalid");
    assert.ok(coversProblems({}).length > 0, "coversProblems accepts an empty condition object");
  });

  test("covers {} does not pre-authorise an irreversible push", () => {
    assert.equal(coveredBy(live({}), push, Date.now(), matches), false,
      "an envelope that names no condition pre-authorised `git push --force origin main`");
  });

  test("the brief does not tell the agent an empty envelope needs no approval", () => {
    const ev = (type, payload) => ({ type, payload, ts: new Date().toISOString() });
    const expiresAt = new Date(Date.now() + HOUR).toISOString();
    const brief = compileBrief([
      ev("MissionCreated", { id: "m", goal: "g", contract: { outcomes: [{ id: "ok", run: "true" }] }, policy: { rules: [] }, budget: declareBudget() }),
      ev("PreauthorizationIssued", { id: "env_empty", covers: {}, expiresAt, maxUses: 20 }),
      ev("PreauthorizationIssued", { id: "env_ok", covers: { kind: { eq: "file.write" } }, expiresAt, maxUses: 3 }),
    ]);
    assert.ok(brief.includes("## PRE-AUTHORISED"), `CONTROL: the valid envelope's block is missing:\n${brief}`);
    const block = brief.slice(brief.indexOf("## PRE-AUTHORISED")).split("\n## ")[0];
    assert.match(block, /file\.write/, "CONTROL: the valid envelope is not in the brief");
    assert.doesNotMatch(block, /\{\}/, `the brief lists an envelope that names no condition:\n${block}`);
  });

  test("CONTROL: a one-condition envelope is live and covers only its effect", () => {
    const one = { kind: { eq: "file.write" } };
    assert.equal(envelopeState(live(one)), "live");
    assert.deepEqual(coversProblems(one), []);
    assert.equal(coveredBy(live(one), { kind: "file.write", target: { path: "a" } }, Date.now(), matches), true);
    assert.equal(coveredBy(live(one), push, Date.now(), matches), false);
  });
});

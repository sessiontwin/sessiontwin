// A decision id is not a mission-scoped key.
//
// stwin mints `dec_` ids as a pure hash of (effectId, question), and effectId
// as a pure hash of (kind, command, target): a re-claim of the same mission on
// a fresh ledger asks the same command under the SAME id. The decision journal
// is keyed by mission id + decision id, so claim 2 found claim 1's record,
// skipped the mirror ("already mirrored"), and its decision was never shown to
// them — the declared default decided it at the deadline. And an answer to
// claim 1's never-answered card, clicked later, was applied to claim 2's
// decision, whose question and deadline the user had never seen. Audit F183.
import { it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { resolve } from "stwin/decisions";
import { mirrorOpenDecisions, applyCloudAnswers, readDecisionJournal } from "../lib/decision-bridge.js";
import { archiveTerminalLedger } from "../lib/run.js";
import { FAKE_CREDENTIAL as CRED, ledgerQueuing as queueInRepo, approvalPlane as cloud } from "./helpers/approval-plane.mjs";

const CMD = "rm -rf dist";
const MISSION = "msn_reclaimed";

let home, savedHome, savedMorningHome, repo;
beforeEach(() => {
  savedHome = process.env.HOME;
  // The journal lives under morningHome(), which an outer MORNING_HOME
  // overrides: left set, every test here would share one journal and a
  // refusal could come from the previous test's record, not this one's.
  savedMorningHome = process.env.MORNING_HOME;
  delete process.env.MORNING_HOME;
  home = mkdtempSync(join(tmpdir(), "dec-key-home-"));
  process.env.HOME = home;
  repo = mkdtempSync(join(tmpdir(), "dec-key-repo-"));
  execFileSync("git", ["init", "-q", repo]);
});
afterEach(() => {
  process.env.HOME = savedHome;
  if (savedMorningHome === undefined) delete process.env.MORNING_HOME;
  else process.env.MORNING_HOME = savedMorningHome;
  for (const d of [home, repo]) rmSync(d, { recursive: true, force: true });
});

/** A fresh ledger that proposes and queues `rm -rf dist`, the way the hook + CLI do. */
const ledgerQueuing = (missionLocalId) => queueInRepo(repo, missionLocalId, { command: CMD });

const creates = (c) => c.calls.filter((b) => b.action === "create_approval").length;

it("T1: a re-claimed mission's new decision is raised in Needs You (same mission id, fresh ledger)", async () => {
  const c = cloud();
  // Claim 1: the decision is mirrored, the user approves, the bridge applies it.
  const first = ledgerQueuing("m_claim1");
  await mirrorOpenDecisions({ repo, missionId: MISSION, credential: CRED, fetchImpl: c.fetchImpl });
  const runCli = async ([, id, flag]) => { resolve(first.log, id, { choice: flag.slice(2), author: "human" }); return { ok: true }; };
  const applied = await applyCloudAnswers({
    repo, missionId: MISSION, runCli,
    answers: [{ id: "apr_1", answered: true, answer: "approve", answered_by: "human", mission_id: MISSION }],
  });
  assert.equal(applied.applied.length, 1);
  // Claim 1 ends ABANDONED; the next start archives the ledger (run.js ensureStartedLocked).
  first.log.append("MissionPhaseChanged", { from: "EXECUTING", to: "ABANDONED" });
  assert.equal(archiveTerminalLedger(repo, { phase: "ABANDONED", id: "m_claim1" }).archived, true);

  // Claim 2 of the SAME mission id: fresh ledger, the participant asks for the same command again.
  const second = ledgerQueuing("m_claim2");
  assert.equal(second.decisionId, first.decisionId, "decision ids are content hashes — the premise");
  const before = creates(c);
  const r = await mirrorOpenDecisions({ repo, missionId: MISSION, credential: CRED, fetchImpl: c.fetchImpl });
  assert.equal(creates(c) - before, 1,
    `claim 2's open decision was never raised: mirror result ${JSON.stringify(r)}`
    + ` — journal still holds ${JSON.stringify(readDecisionJournal(MISSION).decisions[second.decisionId])}`);
  const rec = readDecisionJournal(MISSION).decisions[second.decisionId];
  assert.equal(rec.approval_id, "apr_2");
  assert.equal(rec.applied_at, null, "claim 1's applied answer was carried onto claim 2's decision");
});

it("T1b: an answer to claim 1's never-answered card is not applied to claim 2's decision", async () => {
  const c = cloud();
  // Claim 1 raises the question and ends ABANDONED with it still open.
  const first = ledgerQueuing("m_claim1");
  await mirrorOpenDecisions({ repo, missionId: MISSION, credential: CRED, fetchImpl: c.fetchImpl });
  first.log.append("MissionPhaseChanged", { from: "EXECUTING", to: "ABANDONED" });
  assert.equal(archiveTerminalLedger(repo, { phase: "ABANDONED", id: "m_claim1" }).archived, true);

  // Claim 2 asks the same command; its own card is raised.
  const second = ledgerQueuing("m_claim2");
  await mirrorOpenDecisions({ repo, missionId: MISSION, credential: CRED, fetchImpl: c.fetchImpl });

  // The user clicks the OLD card — claim 1's question, claim 1's deadline.
  const ran = [];
  const runCli = async (argv) => { ran.push(argv); return { ok: true }; };
  const r = await applyCloudAnswers({
    repo, missionId: MISSION, runCli,
    answers: [{ id: "apr_1", answered: true, answer: "approve", answered_by: "human", mission_id: MISSION }],
  });
  assert.equal(ran.length, 0, `claim 1's card decided claim 2's ${second.decisionId}: ${JSON.stringify(ran)}`);
  assert.equal(r.refused.length, 1, JSON.stringify(r));
});

it("T1c: when claim 2's card never reached the cloud, claim 1's card still cannot decide claim 2's decision", async () => {
  const c = cloud();
  // Claim 1 raises the question and ends ABANDONED with it still open.
  const first = ledgerQueuing("m_claim1");
  await mirrorOpenDecisions({ repo, missionId: MISSION, credential: CRED, fetchImpl: c.fetchImpl });
  const ledger1 = readDecisionJournal(MISSION).decisions[first.decisionId]?.ledger;
  assert.ok(ledger1, "claim 1's record names the ledger it was mirrored from — the premise");
  first.log.append("MissionPhaseChanged", { from: "EXECUTING", to: "ABANDONED" });
  assert.equal(archiveTerminalLedger(repo, { phase: "ABANDONED", id: "m_claim1" }).archived, true);

  // Claim 2 asks the same command, but the network drops: its card is never
  // raised, so the journal still points the shared `dec_` id at claim 1's
  // approval and claim 1's ledger. Only the ledger check stands between that
  // old card and claim 2's decision now — T1b is caught earlier, by apr_2.
  const second = ledgerQueuing("m_claim2");
  assert.equal(second.decisionId, first.decisionId, "decision ids are content hashes — the premise");
  const dropped = async () => { throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }); };
  const m = await mirrorOpenDecisions({ repo, missionId: MISSION, credential: CRED, fetchImpl: dropped });
  assert.equal(m.mirrored.length, 0, JSON.stringify(m));
  assert.equal(m.failed.length, 1, JSON.stringify(m));
  const kept = readDecisionJournal(MISSION).decisions[second.decisionId];
  assert.equal(kept.approval_id, "apr_1", "the failed mirror must leave claim 1's record in place — the premise");
  assert.equal(kept.ledger, ledger1, "the failed mirror must leave claim 1's ledger on the record — the premise");

  // The user clicks the OLD card — claim 1's question, claim 1's deadline.
  const ran = [];
  const runCli = async (argv) => { ran.push(argv); return { ok: true }; };
  const r = await applyCloudAnswers({
    repo, missionId: MISSION, runCli,
    answers: [{ id: "apr_1", answered: true, answer: "approve", answered_by: "human", mission_id: MISSION }],
  });
  assert.equal(ran.length, 0, `claim 1's card decided claim 2's ${second.decisionId}: ${JSON.stringify(ran)}`);
  assert.equal(r.refused.length, 1, JSON.stringify(r));
  assert.match(r.refused[0].why, /earlier ledger/, JSON.stringify(r.refused[0]));
});

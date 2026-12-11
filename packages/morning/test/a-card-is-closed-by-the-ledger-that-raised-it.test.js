// A card is closed by the ledger that raised it — never by whichever ledger is
// current.
//
// stwin decision ids are a pure hash of (effectId, question), and effectId is a
// pure hash of (kind, command, target): the same command in the same repo mints
// the SAME dec_ id in every ledger. settleClosedApprovals read the CURRENT ledger
// for every mission journal the idle sweep walked, so:
//   T2  mission A's still-open card was closed with mission B's resolution;
//   T3  A's own resolution, whose one close failed on a 503, was never retried
//       once A's ledger was archived — the log line promises "retried on the
//       next bridge or idle sweep", and the ledger that could say how it was
//       settled was gone. Audit F184.
import { it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { Log } from "stwin";
import { resolve } from "stwin/decisions";
import {
  mirrorOpenDecisions,
  settleAllClosedForRepo,
  settleClosedApprovals,
  readDecisionJournal,
} from "../lib/decision-bridge.js";
import { archiveTerminalLedger } from "../lib/run.js";
import { FAKE_CREDENTIAL as CRED, ledgerQueuing as queueInRepo, approvalPlane as cloud } from "./helpers/approval-plane.mjs";

const CMD = "rm -rf dist";

let home, savedHome, repo;
beforeEach(() => {
  savedHome = process.env.HOME;
  home = mkdtempSync(join(tmpdir(), "card-ledger-home-"));
  process.env.HOME = home;
  repo = mkdtempSync(join(tmpdir(), "card-ledger-repo-"));
  execFileSync("git", ["init", "-q", repo]);
});
afterEach(() => {
  process.env.HOME = savedHome;
  for (const d of [home, repo]) rmSync(d, { recursive: true, force: true });
});

/** A fresh ledger that proposes and queues `rm -rf dist`, the way the hook + CLI do. */
const ledgerQueuing = (missionLocalId) => queueInRepo(repo, missionLocalId, { command: CMD });

it("T2: the idle sweep does not close mission A's open card with mission B's resolution", async () => {
  const c = cloud();
  // Mission A raises the question, then ends ABANDONED with it still open; its ledger is archived.
  const a = ledgerQueuing("m_A");
  await mirrorOpenDecisions({ repo, missionId: "msn_A", credential: CRED, fetchImpl: c.fetchImpl });
  a.log.append("MissionPhaseChanged", { from: "EXECUTING", to: "ABANDONED" });
  assert.equal(archiveTerminalLedger(repo, { phase: "ABANDONED", id: "m_A" }).archived, true);

  // Mission B on the same repo asks the same command; its default (deny) applies.
  const b = ledgerQueuing("m_B");
  assert.equal(b.decisionId, a.decisionId, "decision ids are content hashes — the premise");
  resolve(b.log, b.decisionId, { choice: "deny", author: "default", rationale: "deadline" });

  // An idle watch cycle: settle every journal that belongs to this repo.
  const settle = (opts) => settleClosedApprovals({ ...opts, credential: CRED, fetchImpl: c.fetchImpl });
  await settleAllClosedForRepo({ repo, settle });
  const settledForA = c.calls.filter((x) => x.action === "settle_approval" && x.mission_id === "msn_A");
  assert.equal(settledForA.length, 0,
    `mission A's card was closed with mission B's answer: ${JSON.stringify(settledForA)}`);
});

it("T3: a close that failed is retried after the ledger is archived (the log line promises it)", async () => {
  const c = cloud();
  // Mission A: mirrored, then its default applies in the final seconds.
  const a = ledgerQueuing("m_A");
  await mirrorOpenDecisions({ repo, missionId: "msn_A", credential: CRED, fetchImpl: c.fetchImpl });
  resolve(a.log, a.decisionId, { choice: "deny", author: "default", rationale: "deadline" });
  // stop()'s one settle fails on a transient 503 — "retried on the next bridge or idle sweep".
  const down = async () => ({ ok: false, status: 503, statusText: "x", json: async () => ({ error: "unavailable" }) });
  const failed = await settleClosedApprovals({ repo, missionId: "msn_A", credential: CRED, fetchImpl: down });
  assert.equal(failed.failed.length, 1);
  // The next claim starts before any idle cycle: A's ledger is archived, B's is fresh.
  a.log.append("MissionPhaseChanged", { from: "VERIFYING", to: "COMPLETED" });
  assert.equal(archiveTerminalLedger(repo, { phase: "COMPLETED", id: "m_A" }).archived, true);
  const b = new Log(join(repo, ".stwin"));
  b.append("MissionCreated", { id: "m_B", goal: "other work" });
  // B finishes; the next idle cycle sweeps every journal for this repo.
  const settle = (opts) => settleClosedApprovals({ ...opts, credential: CRED, fetchImpl: c.fetchImpl });
  await settleAllClosedForRepo({ repo, settle });
  const retried = c.calls.filter((x) => x.action === "settle_approval" && x.mission_id === "msn_A");
  assert.equal(retried.length, 1,
    "A's card was never closed: its record is still pending "
    + JSON.stringify(readDecisionJournal("msn_A").decisions[a.decisionId]));
  // With A's own answer, from A's own ledger — not a guess, not B's.
  assert.equal(retried[0].choice, "deny");
  assert.equal(retried[0].author, "default");
  assert.ok(readDecisionJournal("msn_A").decisions[a.decisionId].cloud_settled_at, "the retry was not recorded");
});

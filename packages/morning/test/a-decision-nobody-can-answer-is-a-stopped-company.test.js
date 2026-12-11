/**
 * A DECISION NOBODY CAN ANSWER IS A STOPPED COMPANY.
 *
 * THE MEASURED DEFECT (2026-08-16/17). A mission's blocking decisions existed in
 * exactly one place — `.stwin/events.jsonl` on the founder's Mac — and `morning`
 * sent them nowhere. `stwin decisions` prints them to a terminal nobody is
 * sitting at; the ledger→cloud sync pushes them as *steps*, which render as
 * history, not as a question anyone can answer. Meanwhile the cloud has carried
 * an approvals surface the whole time (`workspace` action `create_approval`,
 * rendered as "Needs You" in /os and on the phone) that nothing on this machine
 * has ever written to.
 *
 * So the question that is actually stopping the company was answerable from one
 * keyboard, and from anywhere else the DEADLINE answered it — stwin applies the
 * declared default at the deadline and records `author: "default"`. The
 * company's judgment calls were being made by a timer because the only person
 * allowed to make them could not see them. §7 with the founder not taken out of
 * the loop but removed from it.
 *
 * THE CONTRACT THIS SUITE HOLDS lib/decision-bridge.js to:
 *
 *   OUT       every OPEN local decision reaches the founder as one approval
 *             (`create_approval`), carrying the ledger's own question, effect
 *             kind, declared default and deadline — verbatim, with no invented
 *             risk or urgency (§21).
 *   BACK      an answer the user gives, read through `list_approvals`, is applied by
 *             the REAL `stwin decide`, so the runtime performs the transition
 *             and the bridge only relays (§19).
 *   ONCE      idempotent in both directions, keyed on the local decision id:
 *             one question is one Needs You item however long the mission runs,
 *             and one answer is one `DecisionResolved`.
 *   WHO       only a HUMAN answer is relayed. `answered_by` travels verbatim so
 *             a `twin` or `policy` row can be refused by name: carrying one
 *             would write `author: "human"` into the ledger and into the Twin's
 *             precedent store, laundering a machine's judgement into the
 *             founder's and citing it as evidence next time (§19, §21).
 *   NEVER     the bridge does not decide. Not on silence, not on a timeout, not
 *             on an answer it cannot place. An answer naming a decision this
 *             machine never mirrored is refused OUT LOUD, never guessed (§38).
 *   SOFT      a cloud outage costs a log line, not the mission — and never a
 *             decision: the local deadline and default stay exactly as they
 *             were. A backend that cannot answer (`unknown action`, no
 *             approvals relation, a 5xx) is four distinct states, and not one
 *             of them may read as "the user said nothing".
 *
 * THE DISTINGUISHING OBSERVABLE, and why each group is three cases. "It did not
 * crash" is not evidence. The values that differ between a working bridge and a
 * broken one are: how many `create_approval` calls the cloud saw, how many
 * `DecisionResolved` records the REAL ledger gained and who authored them, and
 * whether `openLocalDecisions` still lists the question afterwards. Every group
 * below pairs the case that must act with the cases that must NOT — a guard
 * proven only by a passing happy path is a guard that cannot fail (rule 5).
 *
 * The cloud is faked at `fetchImpl` and COUNTS its calls; the runtime is not
 * faked at all. `stwin decide` is spawned for real against a real hash-chained
 * ledger, because "the runtime performs the transition" is the claim under test
 * and a stub CLI would prove only that this file can call a stub.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { Log } from "stwin";
import { queue } from "stwin/decisions";

import {
  openLocalDecisions,
  approvalQuestion,
  approvalRequestFor,
  mirrorOpenDecisions,
  readCloudAnswers,
  applyCloudAnswers,
  normaliseChoice,
  syncDecisions,
  decisionBridgeLines,
  startDecisionBridge,
  readDecisionJournal,
  decisionJournalPath,
  ANSWER_CHOICES,
} from "../lib/decision-bridge.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

const MISSION = "msn_bridge_0001";
const OTHER_MISSION = "msn_somewhere_else";

const CREDENTIAL = {
  token: "stwin_faketoken",
  workspaceId: "ws_test_0001",
  url: "https://cloud.invalid/api/functions/workspace",
};

let home;
let savedHome;
let repo;

function newRepo() {
  const dir = mkdtempSync(join(tmpdir(), "morning-decision-repo-"));
  execFileSync("git", ["init", "-q", dir]);
  return dir;
}

/** A real hash-chained ledger with one proposed effect and one queued question. */
function queueDecision(dir, {
  effectId = "eff_write_config",
  kind = "fs.write",
  question = "Overwrite config/production.json?",
  byDefault = "deny",
  deadlineMs = 3_600_000,
  reason = "policy: writes outside src/ are asked",
} = {}) {
  const log = new Log(join(dir, ".stwin"));
  if (log.read().length === 0) {
    log.append("MissionCreated", { id: "m_local", goal: "keep the config honest" });
  }
  log.append("EffectProposed", { id: effectId, kind, target: { path: "config/production.json" } });
  return { log, ...queue(log, { effectId, question, byDefault, deadlineMs, reason }) };
}

function ledgerEvents(dir) {
  return new Log(join(dir, ".stwin")).read();
}

function resolvedRecords(dir) {
  return ledgerEvents(dir).filter((e) => e.type === "DecisionResolved").map((e) => e.payload);
}

/**
 * A cloud that answers however the test says, and REMEMBERS. `calls` is the
 * harness assertion: every "it did not call" below is worth nothing unless this
 * can be shown to see a call when there is one.
 */
function fakeCloud({
  approvals = [],
  createFails = null,
  throwOn = null,
  /* `legacy` is a deploy that predates `list_approvals`; `noRelation` is one
   * where the approvals table itself is missing. Both are real answers this
   * client must tell apart from silence. */
  legacy = false,
  noRelation = false,
  omitArray = false,
} = {}) {
  const state = { calls: [], creates: 0, reads: 0 };
  let nextApproval = 0;
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    state.calls.push({ url, action: body.action, body });
    if (throwOn && throwOn === body.action) throw new Error("connect ECONNREFUSED cloud.invalid");
    if (body.action === "create_approval") {
      state.creates += 1;
      if (createFails) {
        return {
          ok: false,
          status: createFails.status || 500,
          statusText: "Server Error",
          json: async () => ({ error: createFails.error || "create_approval failed" }),
        };
      }
      nextApproval += 1;
      const id = `apr_${String(nextApproval).padStart(4, "0")}`;
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, approval_id: id, approval: { id } }),
      };
    }
    if (body.action === "list_approvals") {
      state.reads += 1;
      if (legacy) {
        // workspace/index.ts, the dispatcher fallthrough.
        return {
          ok: false,
          status: 400,
          statusText: "Bad Request",
          json: async () => ({ error: `unknown action: ${body.action}` }),
        };
      }
      if (noRelation) {
        return {
          ok: false,
          status: 503,
          statusText: "Service Unavailable",
          json: async () => ({ error: "approvals relation is not deployed", reason: "no_approvals_relation" }),
        };
      }
      if (omitArray) {
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      // The server filters to answered rows and to this mission; the fake does
      // the same, so a test cannot accidentally lean on the client doing it.
      const rows = approvals
        .filter((a) => a.answered === true)
        .filter((a) => !body.mission_id || !a.mission_id || a.mission_id === body.mission_id);
      return { ok: true, status: 200, json: async () => ({ ok: true, approvals: rows, answered_only: true }) };
    }
    throw new Error(`the bridge called an action this fake does not serve: ${body.action}`);
  };
  return { fetchImpl, state };
}

/** An answer as `list_approvals` returns one: answered, by a person. */
function answeredByFounder(overrides = {}) {
  return {
    id: "apr_0001",
    answered: true,
    answer: "approve",
    answered_by: "human",
    answered_by_email: "founder@example.com",
    answered_at: "2026-08-17T09:15:00.000Z",
    mission_id: MISSION,
    ...overrides,
  };
}

/** A CLI that never runs the runtime — for the cases where it must NOT run. */
function spyCli() {
  const calls = [];
  return {
    calls,
    run: async (args, opts) => {
      calls.push({ args, opts });
      return { ok: true, status: 0, stdout: "", stderr: "" };
    },
  };
}

beforeEach(() => {
  savedHome = process.env.HOME;
  home = mkdtempSync(join(tmpdir(), "morning-decision-home-"));
  process.env.HOME = home;
  repo = newRepo();
});

afterEach(() => {
  process.env.HOME = savedHome;
  for (const d of [home, repo]) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

/* ───────────────────────────────────────────────────────────────── OUT ── */

describe("OUT — the question reaches a founder who is not at this keyboard", () => {
  it("mirrors one open decision as one Needs You item, in the ledger's own words", async () => {
    const { id, deadline } = queueDecision(repo);
    const cloud = fakeCloud({ approvals: [] });

    const r = await mirrorOpenDecisions({
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    });

    assert.equal(cloud.state.creates, 1, "exactly one approval was raised");
    assert.deepEqual(r.mirrored.map((m) => m.id), [id]);

    const sent = cloud.state.calls.find((c) => c.action === "create_approval").body;
    assert.equal(sent.mission_id, MISSION, "the item hangs off the mission that asked");
    // Verbatim: their words, the effect the runtime named, the default it declared
    // and the deadline it set — not a summary of them.
    assert.match(sent.question, /Overwrite config\/production\.json\?/);
    assert.match(sent.question, /effect: fs\.write/);
    assert.match(sent.question, new RegExp(`if nobody answers: deny at ${deadline}`));
    assert.match(sent.question, new RegExp(`decision: ${id}`));
    assert.deepEqual(sent.options, ["approve", "deny"]);
    // §21/§38: the ledger stated no risk and no severity, so neither is sent.
    // A "high risk" badge nobody measured is a fabricated verdict in a hat.
    assert.equal("risk" in sent, false, "no invented risk");
    assert.equal("kind" in sent, false, "no invented severity class");

    const journal = readDecisionJournal(MISSION);
    assert.equal(journal.decisions[id].approval_id, "apr_0001");
  });

  it("raises no second item on the next cycle — the key is the local decision id", async () => {
    const { id } = queueDecision(repo);
    const cloud = fakeCloud({ approvals: [] });
    const args = {
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    };

    await mirrorOpenDecisions(args);
    const second = await mirrorOpenDecisions(args);
    const third = await mirrorOpenDecisions(args);

    assert.equal(cloud.state.creates, 1, "a mission that runs for an hour asks once, not 300 times");
    assert.deepEqual(second.mirrored, []);
    assert.deepEqual(second.skipped.map((s) => s.id), [id]);
    assert.deepEqual(third.skipped.map((s) => s.approval_id), ["apr_0001"]);
  });

  it("never mirrors a decision the runtime has already settled", async () => {
    const { log, id } = queueDecision(repo);
    log.append("DecisionResolved", { id, choice: "deny", author: "default", rationale: "no answer" });
    const cloud = fakeCloud({ approvals: [] });

    const r = await mirrorOpenDecisions({
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    });

    assert.equal(r.open, 0, "a settled question is not an open question");
    assert.equal(cloud.state.creates, 0, "and the founder is not asked about it");
  });
});

/* ──────────────────────────────────────────────────────────────── BACK ── */

describe("BACK — their answer is applied by the runtime, not by the bridge", () => {
  it("runs the real `stwin decide`, and the real ledger records it as relayed from the plane (SEC-03: never as a person at this terminal)", async () => {
    const { id } = queueDecision(repo);
    const cloud = fakeCloud({ approvals: [] });
    const args = {
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    };
    await mirrorOpenDecisions(args);

    // The user opens Needs You on their phone and taps Approve.
    const answered = [answeredByFounder()];
    const applied = await applyCloudAnswers({ repo, missionId: MISSION, answers: answered });

    assert.deepEqual(applied.applied.map((a) => a.choice), ["approve"]);
    assert.deepEqual(applied.refused, [], "nothing was refused");
    assert.deepEqual(applied.failed, [], "nothing failed");

    // The claim under test: the RUNTIME performed the transition.
    const records = resolvedRecords(repo);
    assert.equal(records.length, 1);
    assert.equal(records[0].id, id);
    assert.equal(records[0].choice, "approve");
    assert.equal(records[0].author, "plane-relay", "not `default`, not `runtime`, and not `human` — a relayed answer is not typed here (SEC-03)");
    assert.match(records[0].rationale, /answered "approve" in SessionTwin/);
    assert.match(records[0].rationale, /apr_0001/, "the answer cites where it came from");
    assert.deepEqual(openLocalDecisions(repo), [], "the mission is no longer blocked");
  });

  it("reads the same answer on every cycle and decides exactly once", async () => {
    queueDecision(repo);
    const cloud = fakeCloud({ approvals: [] });
    await mirrorOpenDecisions({
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    });
    const answered = [answeredByFounder({ answer: "deny" })];

    const first = await applyCloudAnswers({ repo, missionId: MISSION, answers: answered });
    const second = await applyCloudAnswers({ repo, missionId: MISSION, answers: answered });
    const third = await applyCloudAnswers({ repo, missionId: MISSION, answers: answered });

    assert.equal(first.applied.length, 1);
    assert.deepEqual(second.applied, [], "the second read is not a second decision");
    assert.equal(second.skipped[0].choice, "deny");
    assert.deepEqual(third.applied, []);
    assert.equal(resolvedRecords(repo).length, 1, "one answer, one DecisionResolved");
  });

  it("closes the whole loop in one cycle: question out, answer back, ledger settled", async () => {
    const { id } = queueDecision(repo);
    const cloud = fakeCloud({ approvals: [] });
    const args = {
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    };

    // Cycle one: the question goes out, and the user has not answered yet.
    const first = await syncDecisions(args);
    assert.equal(first.mirror.mirrored.length, 1);
    assert.equal(first.answers.ok, true);
    assert.deepEqual(first.apply.applied, []);
    assert.deepEqual(resolvedRecords(repo), [], "an unanswered question settles nothing");

    // The read is scoped at the server, so an answer for another mission never
    // even crosses the wire. That is narrowing, not the guard.
    const read = cloud.state.calls.find((c) => c.action === "list_approvals");
    assert.equal(read.body.mission_id, MISSION);
    assert.ok(read.body.limit > 0 && read.body.limit <= 200, `limit ${read.body.limit}`);

    // The user answers on their phone. Cycle two carries it home.
    cloud.state.calls.length = 0;
    const answered = [answeredByFounder()];
    const second = await syncDecisions({ ...args, fetchImpl: fakeCloud({ approvals: answered }).fetchImpl });

    assert.equal(second.apply.applied.length, 1);
    const records = resolvedRecords(repo);
    assert.equal(records.length, 1);
    assert.equal(records[0].id, id);
    assert.equal(records[0].choice, "approve");
    assert.equal(records[0].author, "plane-relay", "a relayed answer never becomes Twin precedent (SEC-03)");
    assert.deepEqual(openLocalDecisions(repo), [], "the mission is unblocked");
    assert.ok(
      decisionBridgeLines(second).some((l) => /founder answered .* applied by/.test(l)),
      decisionBridgeLines(second).join("\n"),
    );
  });

  it("refuses an answer a machine authored, however well-formed it is", async () => {
    const { id } = queueDecision(repo);
    const cloud = fakeCloud({ approvals: [] });
    await mirrorOpenDecisions({
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    });
    const cli = spyCli();

    /* `answered_by` is carried verbatim by `list_approvals` precisely so this
     * can be told apart. A `twin` row is a perfectly valid answer to the CLOUD;
     * relaying it would write `author: "human"` into the ledger and into the
     * Twin's own precedent store, so the next decision of that class would cite
     * a machine's judgement as the founder's (§19, §21). Whitelist: an author
     * this machine does not recognise is not a human (§38). */
    for (const answered_by of ["twin", "policy", "default", "system", "", null, undefined, "HUMAN_OPERATOR"]) {
      const r = await applyCloudAnswers({
        repo, missionId: MISSION, runCli: cli.run,
        answers: [answeredByFounder({ answered_by })],
      });
      assert.equal(r.answered, 1, `${answered_by}: it saw an answer`);
      assert.equal(r.applied.length, 0, `${answered_by} must not reach the runtime`);
      assert.match(r.refused[0].why, /not a human/, String(answered_by));
    }

    assert.equal(cli.calls.length, 0, "the runtime was never asked to decide any of them");
    assert.deepEqual(resolvedRecords(repo), []);
    assert.deepEqual(openLocalDecisions(repo).map((d) => d.id), [id], "still theirs to answer");

    // The control: the same row, authored by a person, does reach the runtime.
    // Without this the loop above would pass on a bridge that refuses everyone.
    const ok = await applyCloudAnswers({
      repo, missionId: MISSION, runCli: cli.run, answers: [answeredByFounder()],
    });
    assert.equal(ok.applied.length, 1);
    assert.equal(cli.calls.length, 1);
    assert.equal(cli.calls[0].args[0], "decide");
    // stwin SEC-03: a relayed answer names where it came from, so the runtime
    // records it as "plane-relay" rather than as a person at this terminal.
    assert.deepEqual(cli.calls[0].args.slice(-2), ["--relayed-from", "plane"]);
  });

  it("does not act on an approval that is merely waiting — silence is not an answer", async () => {
    const { id } = queueDecision(repo);
    const cloud = fakeCloud({ approvals: [] });
    await mirrorOpenDecisions({
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    });
    const cli = spyCli();

    // The row already carries the option the user is EXPECTED to pick. The user has not
    // picked it. A bridge that reads `answer` without reading `answered` would
    // decide here — which is the whole prohibition.
    const waiting = [answeredByFounder({ answered: false })];
    const r = await applyCloudAnswers({ repo, missionId: MISSION, answers: waiting, runCli: cli.run });

    assert.equal(r.answered, 0);
    assert.equal(cli.calls.length, 0, "the CLI was never run");
    assert.deepEqual(resolvedRecords(repo), [], "the ledger is untouched");
    assert.deepEqual(openLocalDecisions(repo).map((d) => d.id), [id], "and the question is still theirs");
  });
});

/* ───────────────────────────────────────────────────────────── REFUSALS ── */

describe("an answer this machine cannot place is refused out loud, never guessed", () => {
  it("refuses an approval it never mirrored, rather than picking the nearest decision", async () => {
    const { id } = queueDecision(repo);
    const cloud = fakeCloud({ approvals: [] });
    await mirrorOpenDecisions({
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    });
    const cli = spyCli();

    const stranger = [answeredByFounder({ id: "apr_from_nowhere" })];
    const r = await applyCloudAnswers({ repo, missionId: MISSION, answers: stranger, runCli: cli.run });

    assert.equal(r.answered, 1, "it saw an answer");
    assert.deepEqual(r.applied, [], "and applied none of it");
    assert.equal(cli.calls.length, 0);
    assert.match(r.refused[0].why, /never mirrored/);
    assert.deepEqual(
      openLocalDecisions(repo).map((d) => d.id), [id],
      "the one open decision was NOT the one it fell back to",
    );
  });

  it("refuses an answer that belongs to another mission, naming both", async () => {
    queueDecision(repo);
    const cloud = fakeCloud({ approvals: [] });
    // Mirrored under one mission…
    await mirrorOpenDecisions({
      repo, missionId: OTHER_MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    });
    const cli = spyCli();

    // …and the answer is applied while this watch is running a different one.
    // The journal is read per mission, so the record is not even visible: the
    // refusal must still name what was asked and where it came from.
    const rows = [answeredByFounder({ mission_id: OTHER_MISSION })];
    const r = await applyCloudAnswers({ repo, missionId: MISSION, answers: rows, runCli: cli.run });

    assert.equal(cli.calls.length, 0);
    assert.equal(r.applied.length, 0);
    assert.equal(r.refused.length, 1);
    assert.deepEqual(resolvedRecords(repo), []);

    // And the mirrored record, read under its own mission, is still unapplied —
    // the refusal did not quietly consume it.
    const journal = readDecisionJournal(OTHER_MISSION);
    const only = Object.values(journal.decisions)[0];
    assert.equal(only.applied_at, null);
  });

  it("refuses a record that names another repository, or a row that names another mission", async () => {
    const { id } = queueDecision(repo);
    const cloud = fakeCloud({ approvals: [] });
    await mirrorOpenDecisions({
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    });
    const cli = spyCli();

    // (a) the journal entry survived a move — same mission id, different tree.
    // A second checkout journals under the same mission key; the record it
    // finds is not about the repository this watch is standing in.
    const jp = decisionJournalPath(MISSION);
    const moved = JSON.parse(readFileSync(jp, "utf8"));
    const goodRepo = moved.decisions[id].repo;
    moved.decisions[id].repo = "somebody-else/another-checkout";
    writeFileSync(jp, JSON.stringify(moved));

    const a = await applyCloudAnswers({
      repo, missionId: MISSION, runCli: cli.run,
      answers: [answeredByFounder({ mission_id: null })],
    });
    assert.equal(a.applied.length, 0);
    assert.match(a.refused[0].why, /somebody-else\/another-checkout/);
    assert.match(a.refused[0].why, new RegExp(goodRepo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

    // (b) put the repo back; now the untrusted ROW claims another mission.
    moved.decisions[id].repo = goodRepo;
    writeFileSync(jp, JSON.stringify(moved));
    const b = await applyCloudAnswers({
      repo, missionId: MISSION, runCli: cli.run,
      answers: [answeredByFounder({ mission_id: OTHER_MISSION })],
    });
    assert.equal(b.applied.length, 0);
    assert.match(b.refused[0].why, new RegExp(OTHER_MISSION));

    assert.equal(cli.calls.length, 0, "neither shape reached the runtime");
    assert.deepEqual(resolvedRecords(repo), []);
    assert.deepEqual(openLocalDecisions(repo).map((d) => d.id), [id]);

    // The harness can see the accepted shape — otherwise the two refusals above
    // could be a bridge that refuses everything.
    const ok = await applyCloudAnswers({
      repo, missionId: MISSION, runCli: cli.run,
      answers: [answeredByFounder()],
    });
    assert.equal(ok.applied.length, 1);
    assert.equal(cli.calls.length, 1);
  });

  it("refuses an answer that is not exactly approve or deny", async () => {
    const { id } = queueDecision(repo);
    const cloud = fakeCloud({ approvals: [] });
    await mirrorOpenDecisions({
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    });
    const cli = spyCli();

    for (const answer of ["yes", "maybe", "approve later", "y", "", "ok", "true"]) {
      const r = await applyCloudAnswers({
        repo, missionId: MISSION, runCli: cli.run,
        answers: [answeredByFounder({ answer })],
      });
      assert.equal(r.applied.length, 0, `"${answer}" must not become a decision`);
      assert.match(r.refused[0].why, /approve\/deny/);
    }
    assert.equal(cli.calls.length, 0);
    assert.deepEqual(openLocalDecisions(repo).map((d) => d.id), [id]);

    // The harness can see a real one — otherwise the loop above proves nothing.
    assert.equal(normaliseChoice("  APPROVE "), "approve");
    assert.deepEqual([...ANSWER_CHOICES], ["approve", "deny"]);
  });
});

/* ────────────────────────────────────────────────────────────── SOFT ── */

describe("a cloud outage costs a log line, never a mission and never a decision", () => {
  it("survives a cloud that refuses the connection, and answers nothing on its own", async () => {
    const { id } = queueDecision(repo);
    const cloud = fakeCloud({ throwOn: "create_approval" });

    const r = await syncDecisions({
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    });

    assert.equal(r.mirror.failed.length, 1, "it says which decision it could not carry");
    assert.match(r.mirror.failed[0].error, /ECONNREFUSED/);
    assert.deepEqual(resolvedRecords(repo), [], "nothing was decided here");
    assert.deepEqual(
      openLocalDecisions(repo).map((d) => d.id), [id],
      "the local deadline and default are exactly as they were",
    );
    const lines = decisionBridgeLines(r);
    assert.ok(lines.some((l) => /could not ask the founder/.test(l)), lines.join("\n"));
    assert.ok(lines.some((l) => /the mission carries on/.test(l)), lines.join("\n"));
  });

  it("tells a cloud that cannot answer apart from a founder who has not", async () => {
    // Three answers on the wire that all mean "no rows", and must never mean
    // "the user said nothing". `list_approvals` exists in the repository; the tip
    // this machine is talking to is a separate fact, and only the wire knows.
    const shapes = [
      ["an older deploy that does not serve the action", { legacy: true }, "no_read_path", /does not serve `list_approvals`/],
      ["a cloud with no approvals relation at all", { noRelation: true }, "no_approvals_relation", /relation is not deployed/],
      ["a 200 that carries no array", { omitArray: true }, "no_read_path", /carried no approvals array/],
    ];

    for (const [i, [name, opts, flag, sentence]] of shapes.entries()) {
      // A fresh repo AND a fresh mission each time: `decisionId()` hashes the
      // effect and the question, so the same question in a new tree is the same
      // id — and the journal would correctly skip it as already asked.
      rmSync(repo, { recursive: true, force: true });
      repo = newRepo();
      const mission = `${MISSION}_shape${i}`;
      const { id } = queueDecision(repo);
      const cloud = fakeCloud(opts);

      const r = await syncDecisions({
        repo, missionId: mission, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
      });

      assert.equal(r.mirror.mirrored.length, 1, `${name}: the question still went OUT`);
      assert.equal(r.answers.ok, false, name);
      assert.equal(r.answers[flag], true, `${name}: UNKNOWN, and which kind of unknown`);
      assert.match(r.answers.reason, sentence, name);
      assert.equal(r.apply, null, `${name}: nothing was applied from an unread answer`);
      assert.deepEqual(resolvedRecords(repo), [], name);
      assert.deepEqual(openLocalDecisions(repo).map((d) => d.id), [id], name);
      assert.ok(
        decisionBridgeLines(r).some((l) => /the local deadline and default are unchanged/.test(l)),
        `${name}: ${decisionBridgeLines(r).join("\n")}`,
      );
    }

    // The negative control: a cloud that CAN answer and simply has no rows yet
    // is `ok` with zero — a different state from all three above, and the only
    // one that means the user has genuinely not answered.
    const quiet = fakeCloud({ approvals: [] });
    const read = await readCloudAnswers({
      missionId: MISSION, credential: CREDENTIAL, fetchImpl: quiet.fetchImpl, timeoutMs: 1000,
    });
    assert.equal(read.ok, true);
    assert.deepEqual(read.rows, []);
    assert.equal(read.no_read_path, undefined);
    assert.equal(read.no_approvals_relation, undefined);
  });

  it("survives a machine whose own journal directory cannot be written", async () => {
    // The ledger is built while HOME is still a directory…
    const { id } = queueDecision(repo);
    const cloud = fakeCloud({ approvals: [] });
    // …and then `~/.morning` becomes unwritable: HOME is a regular file, so
    // `mkdirSync` throws ENOTDIR from inside the mirror, AFTER the cloud has
    // already accepted the approval. A disk problem on this Mac must not be
    // able to end a mission that is otherwise working.
    const brokenHome = join(home, "not-a-directory");
    writeFileSync(brokenHome, "this is a file\n");
    process.env.HOME = brokenHome;

    const r = await syncDecisions({
      repo, missionId: MISSION, credential: CREDENTIAL, fetchImpl: cloud.fetchImpl, timeoutMs: 1000,
    });
    process.env.HOME = home;

    assert.equal(r.ok, false, "the cycle reports that it did not complete");
    assert.match(String(r.error), /ENOTDIR|EEXIST|ENOENT|not a directory/i);
    assert.deepEqual(resolvedRecords(repo), [], "and it decided nothing on the way down");
    assert.deepEqual(openLocalDecisions(repo).map((d) => d.id), [id]);
    assert.ok(
      decisionBridgeLines(r).some((l) => /the mission is unaffected/.test(l)),
      decisionBridgeLines(r).join("\n"),
    );
  });

  it("absorbs a cycle that throws outright, and a log that cannot be written to", async () => {
    queueDecision(repo);
    const said = [];
    const exploding = async () => { throw new Error("syncDecisions itself blew up"); };

    // A tick that throws — the unhandled-rejection-in-a-timer path, which would
    // otherwise take `morning watch` and the mission down with it.
    const crashing = startDecisionBridge({
      repo, missionId: MISSION, sync: exploding, intervalMs: 60_000, log: (l) => said.push(l),
    });
    assert.equal(await crashing.tick(), null);
    assert.equal(crashing.tally.failed, 1);
    assert.equal(crashing.tally.cycles, 0, "a cycle that threw is not a cycle that ran");
    assert.ok(said.some((l) => /decision bridge crashed/.test(l)), said.join("\n"));
    await crashing.stop();

    // And the same, with the log itself broken: EPIPE on a detached watch log
    // must not reach the timer either.
    const deafened = startDecisionBridge({
      repo,
      missionId: MISSION,
      sync: exploding,
      intervalMs: 60_000,
      log: () => { throw new Error("EPIPE: the watch log went away"); },
    });
    assert.equal(await deafened.tick(), null, "still returns rather than throwing");
    assert.equal(deafened.tally.failed, 1);
    await deafened.stop();
  });

  it("ticks beside a mission, absorbs a throwing cloud, and stops clean", async () => {
    const { id } = queueDecision(repo);
    const exploding = async () => { throw new Error("the cloud is on fire"); };

    const bridge = startDecisionBridge({
      repo,
      missionId: MISSION,
      credential: CREDENTIAL,
      fetchImpl: exploding,
      timeoutMs: 1000,
      intervalMs: 60_000,
      log: () => {},
    });
    const r = await bridge.tick();
    const tally = await bridge.stop();

    assert.equal(r.mirror.failed.length, 1, "the tick completed and said what broke");
    assert.equal(tally.cycles, 1);
    assert.equal(tally.failed, 1);
    assert.equal(tally.applied, 0, "a bridge that cannot reach the cloud decides nothing");
    assert.deepEqual(openLocalDecisions(repo).map((d) => d.id), [id]);

    // stop() runs no final cycle: after the runtime exits, a still-open decision
    // has already been settled by its own default, and asking them then would be
    // asking for a decision the user no longer has.
    const after = await bridge.tick();
    assert.equal(after, null);
    assert.equal(tally.cycles, 1);
  });
});

/* ─────────────────────────────────────────── the shapes, stated once ── */

describe("the shapes the two halves are keyed on", () => {
  it("reads the ledger the runtime actually writes, effect kind included", () => {
    const { id, deadline } = queueDecision(repo, { kind: "net.fetch", byDefault: "approve" });
    const [d] = openLocalDecisions(repo);
    assert.equal(d.id, id);
    assert.equal(d.effectKind, "net.fetch");
    assert.equal(d.byDefault, "approve");
    assert.equal(d.deadline, deadline);
    assert.deepEqual(d.options, ["approve", "deny"]);
  });

  it("says UNKNOWN when the ledger named no effect, rather than inventing one", () => {
    const log = new Log(join(repo, ".stwin"));
    log.append("MissionCreated", { id: "m_local", goal: "g" });
    // A decision whose effect was never proposed — the fold has nothing to read.
    queue(log, {
      effectId: "eff_never_proposed",
      question: "Ship it?",
      byDefault: "deny",
      deadlineMs: 60_000,
    });
    const [d] = openLocalDecisions(repo);
    assert.equal(d.effectKind, null);
    assert.match(approvalQuestion(d), /effect: UNKNOWN/);
  });

  it("keeps the journal outside .stwin, which an operator archives", () => {
    const p = decisionJournalPath(MISSION);
    assert.ok(p.startsWith(join(homedir(), ".morning")), p);
    assert.equal(p.includes(`${join("", ".stwin")}`), false);
    assert.equal(existsSync(p), false, "and it is not created until something is mirrored");
    const body = approvalRequestFor(
      { id: "dec_00000000", question: "q", options: ["approve", "deny"] },
      { missionId: MISSION, workspaceId: CREDENTIAL.workspaceId },
    );
    assert.equal(body.action, "create_approval");
    assert.equal(body.workspace_id, CREDENTIAL.workspaceId);
  });
});

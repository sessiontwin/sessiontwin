// A secret in a queued command does not leave the Mac through Needs You.
//
// The step path masks credential shapes out of a command before it crosses the
// wire (ledger.js `commandTitle` → `redactSecrets`). The decision bridge posted
// the SAME command, verbatim, as the `create_approval` question — stored in
// approvals.question, rendered in Needs You and list_approvals, and cut into the
// phone push body. A `curl -H 'Authorization: Bearer …'` the participant asked
// to run reached their lock screen with its token. Audit F181.

import { it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

import { mirrorOpenDecisions, approvalQuestion } from "../lib/decision-bridge.js";
import { FAKE_CREDENTIAL, ledgerQueuing, approvalPlane } from "./helpers/approval-plane.mjs";

const TOKENS = [
  "abcdEFGH1234567890secret",
  "stwin_SECRETSECRETSECRET0123456789",
  "sk-ant-api03-0123456789abcdef",
];
const CMD = `curl -H 'Authorization: Bearer ${TOKENS[0]}' -H 'x-cli: ${TOKENS[1]}' -H 'x-key: ${TOKENS[2]}' https://api.example.com/deploy`;

let home, savedHome, repo;
beforeEach(() => {
  savedHome = process.env.HOME;
  home = mkdtempSync(join(tmpdir(), "bridge-secret-home-"));
  process.env.HOME = home;
  repo = mkdtempSync(join(tmpdir(), "bridge-secret-repo-"));
  execFileSync("git", ["init", "-q", repo]);
});
afterEach(() => {
  process.env.HOME = savedHome;
  for (const d of [home, repo]) rmSync(d, { recursive: true, force: true });
});

it("mirrorOpenDecisions sends no Bearer, stwin_ or sk- token to create_approval", async () => {
  // The runtime's own question shape: kind on JSON(target) — reason.
  const queued = { id: ledgerQueuing(repo, "m_local", { command: CMD }).decisionId };
  const { fetchImpl, calls: sent } = approvalPlane();
  const r = await mirrorOpenDecisions({ repo, missionId: "msn_secret", fetchImpl, credential: FAKE_CREDENTIAL });
  assert.equal(sent.length, 1, `nothing was mirrored: ${JSON.stringify(r)}`);
  const body = JSON.stringify(sent[0]);
  for (const t of TOKENS) assert.ok(!body.includes(t), `create_approval carried ${t} verbatim:\n${sent[0].question}`);
  // Redacted, never dropped: the user still sees which command it was and what it decides.
  assert.match(sent[0].question, /curl -H 'Authorization: Bearer \[redacted\]'/);
  assert.ok(sent[0].question.includes(`decision: ${queued.id}`), sent[0].question);
});

it("approvalQuestion masks the same shapes the step title masks", () => {
  const q = approvalQuestion({ id: "dec_1", question: `shell.run on ${CMD}`, effectKind: "shell.run" });
  for (const t of TOKENS) assert.ok(!q.includes(t), q);
});

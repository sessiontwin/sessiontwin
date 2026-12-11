// A torn decision journal keeps its last good copy.
//
// `~/.morning/decisions/<mission>.json` maps each local decision id to the
// cloud approval it was mirrored as. It was rewritten in place
// (writeFileSync: O_TRUNC, then write), and readDecisionJournal reads an
// unparseable file as an empty journal. So a write cut short — a full disk;
// this machine's runs at 94-100% — left half a JSON document, the next tick
// read it as "nothing was ever mirrored", raised every open decision again as
// a duplicate Needs You card, and dropped the record of every answer the user had
// already given.
//
// THE FAILURE IS REAL, NOT MOCKED. The bridge runs in a child process under a
// file-size limit (RLIMIT_FSIZE, `ulimit -f`): the kernel refuses the write
// that would grow a file past the limit with EFBIG, the way a full disk
// refuses it with ENOSPC — the bytes before the limit are written, the rest
// are not. No fs function is replaced, so the code under test takes the same
// path it takes on a full disk. The journal is padded to sit just under the
// limit, so the rewrite that adds one record is the write that fails.
import { it, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

import { queue } from "stwin/decisions";
import { effectId } from "stwin/effects";
import { mirrorOpenDecisions, readDecisionJournal, decisionJournalPath } from "../lib/decision-bridge.js";
import { FAKE_CREDENTIAL as CRED, ledgerQueuing, approvalPlane } from "./helpers/approval-plane.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BRIDGE = pathToFileURL(join(HERE, "..", "lib", "decision-bridge.js")).href;
const PLANE = pathToFileURL(join(HERE, "helpers", "approval-plane.mjs")).href;
const MISSION = "msn_torn_journal";

let home, repo, savedHome, savedMorningHome, scratch, blockBytes;

/** How many bytes one `ulimit -f` block is under this /bin/sh (512 or 1024). */
before(() => {
  const dir = mkdtempSync(join(tmpdir(), "torn-journal-probe-"));
  try {
    const probe = join(dir, "probe");
    spawnSync("/bin/sh", ["-c", 'ulimit -f 1; exec "$0" -e "try { require(\'node:fs\').writeFileSync(process.argv[1], \'x\'.repeat(8192)); } catch {}" "$1"', process.execPath, probe], { stdio: "ignore" });
    blockBytes = statSync(probe).size;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(blockBytes === 512 || blockBytes === 1024,
    `could not measure the ulimit -f block size (a 1-block limit let ${blockBytes} bytes through); this test cannot inject a full disk here`);
});

beforeEach(() => {
  savedHome = process.env.HOME;
  savedMorningHome = process.env.MORNING_HOME;
  delete process.env.MORNING_HOME;
  home = mkdtempSync(join(tmpdir(), "torn-journal-home-"));
  process.env.HOME = home;
  repo = mkdtempSync(join(tmpdir(), "torn-journal-repo-"));
  execFileSync("git", ["init", "-q", repo]);
  scratch = mkdtempSync(join(tmpdir(), "torn-journal-child-"));
});
afterEach(() => {
  process.env.HOME = savedHome;
  if (savedMorningHome === undefined) delete process.env.MORNING_HOME;
  else process.env.MORNING_HOME = savedMorningHome;
  for (const d of [home, repo, scratch]) rmSync(d, { recursive: true, force: true });
});

/** Queue a second, different question in the same ledger. */
function queueAnother(log, command) {
  const target = { command };
  const id = effectId("shell.run", "hook:shell:fixedkey", target);
  log.append("EffectProposed", { id, kind: "shell.run", target });
  return queue(log, {
    effectId: id,
    question: `shell.run on ${JSON.stringify(target)} — shell.run needs a human`,
    byDefault: "deny", deadlineMs: 300_000, reason: "policy",
  }).id;
}

/**
 * Pad the journal so it ends a few bytes under a block boundary, and return
 * that boundary in blocks: any rewrite that grows the journal by more than a
 * few bytes is then the write the limit refuses.
 */
function padJustUnderALimit(journal) {
  const base = `${JSON.stringify({ ...journal, padding: "" }, null, 2)}\n`.length;
  const limitBytes = Math.ceil((base + 64) / blockBytes) * blockBytes;
  const padded = { ...journal, padding: "p".repeat(limitBytes - 8 - base) };
  const text = `${JSON.stringify(padded, null, 2)}\n`;
  assert.equal(text.length, limitBytes - 8);
  writeFileSync(decisionJournalPath(MISSION), text, { mode: 0o600 });
  return limitBytes / blockBytes;
}

/** One mirror tick in a child process whose writes may not grow a file past `blocks`. */
function mirrorOnAFullDisk(blocks) {
  const script = join(scratch, "tick.mjs");
  writeFileSync(script, [
    `import { mirrorOpenDecisions } from ${JSON.stringify(BRIDGE)};`,
    `import { FAKE_CREDENTIAL, approvalPlane } from ${JSON.stringify(PLANE)};`,
    "try {",
    `  const r = await mirrorOpenDecisions({ repo: ${JSON.stringify(repo)}, missionId: ${JSON.stringify(MISSION)}, credential: FAKE_CREDENTIAL, fetchImpl: approvalPlane().fetchImpl });`,
    "  process.stdout.write(JSON.stringify({ threw: null, result: r }));",
    "} catch (err) {",
    "  process.stdout.write(JSON.stringify({ threw: err?.code || String(err?.message || err) }));",
    "}",
    "",
  ].join("\n"));
  const env = { ...process.env, HOME: home, MORNING_CREDENTIAL_STORE: "file" };
  delete env.MORNING_HOME;
  const out = spawnSync("/bin/sh", ["-c", `ulimit -f ${blocks}; exec "$0" "$1"`, process.execPath, script], { env, encoding: "utf8" });
  assert.equal(out.status, 0, `the mirror tick died: ${out.stderr}`);
  return JSON.parse(out.stdout);
}

const journalFiles = () => readdirSync(dirname(decisionJournalPath(MISSION))).sort();

it("T1: a mirror whose journal write fails on a full disk keeps the approval already recorded", async () => {
  const { log, decisionId: first } = ledgerQueuing(repo, "m_torn");
  const m = await mirrorOpenDecisions({ repo, missionId: MISSION, credential: CRED, fetchImpl: approvalPlane().fetchImpl });
  assert.deepEqual(m.mirrored, [{ id: first, approval_id: "apr_1" }]);
  assert.deepEqual(journalFiles(), [`${MISSION}.json`]);
  assert.equal(statSync(decisionJournalPath(MISSION)).mode & 0o777, 0o600);

  // A second question is asked; mirroring it rewrites the journal — and the disk is full.
  const second = queueAnother(log, "rm -rf build");
  const blocks = padJustUnderALimit(readDecisionJournal(MISSION));
  const tick = mirrorOnAFullDisk(blocks);
  assert.equal(tick.threw, "EFBIG", `the full disk was not hit, so nothing was tested: ${JSON.stringify(tick)}`);

  const after = readDecisionJournal(MISSION);
  assert.equal(after.decisions?.[first]?.approval_id, "apr_1",
    "the torn write dropped the approval already mirrored — the next tick re-raises it as a duplicate Needs You card"
    + ` (journal on disk now: ${JSON.stringify(readFileSync(decisionJournalPath(MISSION), "utf8").slice(-120))})`);
  assert.equal(after.decisions?.[second], undefined, "a record the failed write never finished must not appear");
  assert.deepEqual(journalFiles(), [`${MISSION}.json`], "the failed write left a temp file behind in ~/.morning/decisions");
  assert.equal(statSync(decisionJournalPath(MISSION)).mode & 0o777, 0o600);
});

it("T2: setting aside a record from an earlier ledger keeps it when that write fails on a full disk", async () => {
  const { decisionId } = ledgerQueuing(repo, "m_torn_supersede");
  await mirrorOpenDecisions({ repo, missionId: MISSION, credential: CRED, fetchImpl: approvalPlane().fetchImpl });
  // The record now reads as written against another ledger, so the next tick
  // sets it aside (supersedeDecisionRecord) before raising a card of its own.
  const j = readDecisionJournal(MISSION);
  j.decisions[decisionId] = { ...j.decisions[decisionId], ledger: "an-earlier-ledger-hash" };
  const blocks = padJustUnderALimit(j);
  const tick = mirrorOnAFullDisk(blocks);
  assert.equal(tick.threw, "EFBIG", `the full disk was not hit, so nothing was tested: ${JSON.stringify(tick)}`);

  const kept = readDecisionJournal(MISSION).decisions?.[decisionId];
  assert.equal(kept?.approval_id, "apr_1",
    "the torn write dropped the earlier ledger's record — a late answer to its card can no longer be settled");
  assert.equal(kept?.ledger, "an-earlier-ledger-hash");
  assert.deepEqual(journalFiles(), [`${MISSION}.json`], "the failed write left a temp file behind in ~/.morning/decisions");
});

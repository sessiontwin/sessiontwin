/**
 * §14 — PINNING THE THREE CLAIMS THAT LIVED ONLY IN PROSE.
 *
 * `lib/run.js` carries three crash-resume guarantees, each with a comment
 * explaining why it exists. Comments do not run. This file drives the real
 * code and reads the real observable for each one, so a regression in any of
 * them turns red here instead of staying a story nobody re-measures.
 *
 *   1. A crash mid-chunk does not re-post chunks the cloud already ACKed
 *      (pushCloudDelta, run.js:757-795). Proven by an injected HTTP transport
 *      that destroys the connection on the chunk that would have carried the
 *      "crash", then resuming from the durable checkpoint and reading the
 *      transport's OWN call log — which chunks it saw, not just whether the
 *      run finished.
 *
 *   2. The claim file is never 0 bytes, even under a kill mid-write
 *      (writeFileAtomic, run.js:76-101, "measured: 8/60 kills"). This file
 *      proves the FUNCTION — temp+rename semantics (on the REAL function, at
 *      the REAL temp path THIS process's own pid derives), mode 0600, rename
 *      as a swap rather than a truncate-in-place — by hand, deterministically.
 *      It does NOT drive a real SIGKILL; that measurement is
 *      `test/crash-matrix.test.js` CP7b, which spawns and kills 40 real child
 *      processes and asserts the on-disk bytes after each one. Re-run three
 *      times in this session, 2026-08-30: 0 torn files / 120 real kills
 *      (40/40, 40/40, 40/40) — the original comment's 8/60 is a BEFORE-the-fix
 *      number; CP7b is what proves the fix still holds, today, not the 8/60
 *      itself.
 *      **This distinction is the point of the file — see each `it()` below
 *      for which of the two claims it makes.**
 *
 *   3. An archived ledger resets BOTH the sync baseline and the sync cursor
 *      (run.js:1250-1291, the 2026-08-16 defect and its 2026-08-22 half-fix).
 *      `test/every-mission-syncs-its-own-evidence.test.js` pins this by
 *      matching lib/run.js's SOURCE TEXT and re-deriving the rule as a
 *      private function — it cannot see a regression that keeps the same
 *      lines but breaks the values flowing through them. This file drives two
 *      REAL missions through `runMission`, on one repo, with a real archive in
 *      between. BOTH mutations were fed back through this file by hand
 *      (reverting each half of the fix in turn, then reverting the revert) to
 *      confirm which assertion actually catches which half — they are NOT the
 *      same assertion: the persisted baseline (`before_count`) catches the
 *      2026-08-16 half directly, but the persisted cursor is HEALED by
 *      runMission's own successful-close path regardless of what was actually
 *      synced, so the 2026-08-22 half is only caught by the evidence that
 *      really reached the cloud (`m2.steps.length`). The test's own comments
 *      say which is which; see the `it()` for the receipts.
 *
 * RULE 11, asked of this file's own checks: what input makes each one stop
 * being a check? Covered at the bottom — a missing claim file, a corrupt one,
 * and a file placed at another repo's key. The third is NAMED rather than
 * fixed; see that test's own comment for why.
 */
import { it, before, after, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync,
  existsSync, readdirSync, copyFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

import {
  pushCloudDelta, saveCloudState, loadCloudState, cloudStatePath, runMission, writeFileAtomic,
} from "../lib/run.js";
import { readLocalEvents } from "../lib/ledger.js";
import { saveCloudConfig } from "../lib/cloud.js";
import { persistClaimLocally } from "../lib/watch.js";
import { startFakeCloud } from "./helpers/fake-cloud.mjs";
import { newFixtureMachine, regress, isFixed, cleanupTempDirs } from "./helpers/overnight.mjs";
import { applyParticipantEnv } from "./helpers/participant-env.mjs";

// Mirrors package.json's `test` script so `node --test` on this file alone
// (not through `npm test`) still behaves — see crash-matrix.test.js's header.
process.env.MORNING_CREDENTIAL_STORE = "file";

const madeDirs = [];
function tempDir(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  madeDirs.push(d);
  return d;
}
process.on("exit", () => {
  for (const d of madeDirs.splice(0)) { try { rmSync(d, { recursive: true, force: true }); } catch { /* gone */ } }
});

/** A minimal, real ledger — enough for pushCloudDelta to chunk over, nothing else. */
function seedEvents(repo, n) {
  mkdirSync(join(repo, ".stwin"), { recursive: true });
  const lines = [];
  for (let i = 0; i < n; i++) {
    lines.push(JSON.stringify({ type: "SupervisorDecision", data: { decision: `step-${i}`, reason: `r${i}` } }));
  }
  writeFileSync(join(repo, ".stwin", "events.jsonl"), `${lines.join("\n")}\n`);
}

function titlesRange(start, count) {
  return Array.from({ length: count }, (_, i) => `step-${start + i}`);
}

// ---------------------------------------------------------------------------
// 1. THE TRANSPORT'S OWN LOG — a crash mid-chunk never re-posts an ACKed chunk
// ---------------------------------------------------------------------------

describe("a crash mid-chunk never re-posts a chunk the cloud already ACKed", () => {
  it("the server's own call log: chunks 1 and 2 land exactly once; the interrupted chunk lands exactly once too, on resume", async () => {
    const repo = tempDir("chunk-repo-");
    // 45 events = 20 + 20 + 5, matching pushCloudDelta's 20-item chunk cap
    // (run.js:768, `chunk.length < 20`).
    seedEvents(repo, 45);

    const state = { received: [], seen: 0, crashOn: 3 };
    const srv = createServer((req, res) => {
      state.seen += 1;
      const callNo = state.seen;
      if (callNo === state.crashOn) {
        // The bytes never arrive at all — the closest deterministic stand-in
        // for "the process died before this request finished". Nothing is
        // read, nothing is answered.
        req.socket.destroy();
        return;
      }
      let raw = "";
      req.on("data", (d) => { raw += d; });
      req.on("end", () => {
        let body = {};
        try { body = JSON.parse(raw || "{}"); } catch { /* leave empty */ }
        state.received.push({ call: callNo, titles: (body.steps || []).map((s) => s.title) });
        res.setHeader("Connection", "close"); // never hand back a pooled socket to reuse across the crash
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, count: (body.steps || []).length }));
      });
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const { port } = srv.address();

    const home = tempDir("chunk-home-");
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    saveCloudConfig({
      workspace_id: "ws-chunk",
      api_base: `http://127.0.0.1:${port}/api/functions`,
      token: "stwin_chunk_test",
    });

    try {
      const checkpoints = [];
      let crashed = null;
      let settledOk = null;
      try {
        const r = await pushCloudDelta(repo, "m-chunked", 0, "morning:chunk:tok", {
          onChunk: (c) => checkpoints.push(c),
        });
        settledOk = r;
      } catch (err) {
        crashed = err;
      }
      // Whichever shape the transport failure takes (a rejection, or an
      // {ok:false} the caller must treat as fatal), the chunk it names must
      // be the crash chunk, and the two prior chunks must already be durable.
      assert.ok(crashed || settledOk?.ok === false,
        "the crash chunk must be observable as a failure, not silently swallowed");
      assert.deepEqual(checkpoints, [20, 40],
        "only the two chunks the cloud actually ACKed were checkpointed durably");
      assert.equal(state.received.length, 2, "harness — the crashed chunk must never have been fully received");
      assert.deepEqual(state.received[0].titles, titlesRange(0, 20));
      assert.deepEqual(state.received[1].titles, titlesRange(20, 20));

      // RESUME from the durable checkpoint — exactly what checkpointCursor
      // (run.js:1453-1466) persists on every ACKed chunk in production. The
      // interrupted chunk was never acknowledged, so it MUST be sent again;
      // chunks 1 and 2 must NOT be.
      state.crashOn = -1;
      const resume = await pushCloudDelta(repo, "m-chunked", checkpoints.at(-1), "morning:chunk:tok", {
        onChunk: (c) => checkpoints.push(c),
      });
      assert.equal(resume.ok, true, `resume must succeed: ${resume.error}`);
      assert.equal(state.received.length, 3, "resume sent exactly one more request — the un-acked remainder");
      assert.deepEqual(state.received[2].titles, titlesRange(40, 5));

      // THE OBSERVABLE THE TASK ASKS FOR: not "it finished", but which chunks
      // the transport actually saw. Across the crash and its resume, every
      // event reached the cloud exactly once.
      const allTitles = state.received.flatMap((c) => c.titles);
      assert.deepEqual(allTitles, titlesRange(0, 45),
        "every event reached the cloud exactly once — no loss, no duplication, across the crash and its resume");
    } finally {
      process.env.HOME = prevHome;
      await new Promise((r) => srv.close(r));
    }
  });
});

// ---------------------------------------------------------------------------
// 2. THE CLAIM FILE'S ATOMIC WRITE — the MECHANISM, proven by hand
// ---------------------------------------------------------------------------

describe("the claim file's crash-atomic write (the FUNCTION, not a real kill — see CP7b in crash-matrix.test.js for that)", () => {
  let repo;
  let home;
  let prevHome;

  beforeEach(() => {
    repo = tempDir("atomic-repo-");
    home = tempDir("atomic-home-");
    prevHome = process.env.HOME;
    process.env.HOME = home;
  });
  afterEach(() => {
    process.env.HOME = prevHome;
  });

  it("the claim file is always mode 0600 — never group- or world-readable", () => {
    saveCloudState(repo, { mission_id: "m-1", before_count: 0 });
    const mode = statSync(cloudStatePath(repo)).mode & 0o777;
    assert.equal(mode, 0o600, `claim file mode was 0${mode.toString(8)}`);
  });

  it("every write is a RENAME SWAP, never a truncate-in-place — the inode changes on every save", () => {
    // A truncate-in-place (open the existing file, O_TRUNC, write) is exactly
    // the pattern the atomic-write fix replaced (run.js:78-80): a kill between
    // the truncate and the write left a 0-byte file. A rename swap cannot do
    // that — dest is only ever touched by rename(2), which is atomic on one
    // filesystem. The inode changing on every save is the fingerprint that
    // this IS a rename swap, not the old pattern.
    saveCloudState(repo, { mission_id: "m-1", before_count: 0 });
    const ino1 = statSync(cloudStatePath(repo)).ino;
    saveCloudState(repo, { mission_id: "m-1", before_count: 5 });
    const ino2 = statSync(cloudStatePath(repo)).ino;
    saveCloudState(repo, { mission_id: "m-1", before_count: 9 });
    const ino3 = statSync(cloudStatePath(repo)).ino;
    assert.notEqual(ino1, ino2, "second write kept the first write's inode — that is truncate-in-place");
    assert.notEqual(ino2, ino3, "third write kept the second write's inode — that is truncate-in-place");
  });

  it("a write never leaves its own temp file behind", () => {
    saveCloudState(repo, { mission_id: "m-1" });
    const dir = dirname(cloudStatePath(repo));
    const strays = readdirSync(dir).filter((f) => f.includes(".tmp"));
    assert.deepEqual(strays, [], `temp file(s) left behind: ${strays.join(", ")}`);
  });

  it("THE CRUX, on the REAL function at its REAL temp path: a write that never reaches rename() cannot corrupt the destination", () => {
    // NOT a real kill — but not a stand-in for the function either. We call
    // the SHIPPED `writeFileAtomic` (exported above, run.js:87-101) for both
    // "good" writes, and we reproduce a kill BEFORE rename() by writing,
    // BY HAND, to the EXACT path `writeFileAtomic` derives for its own next
    // write to this dest (`${dest}.${process.pid}.tmp`, run.js:88) — not a
    // fake pid, THIS process's real one. That is the one filesystem state a
    // real SIGKILL between open() and rename() can leave. writeFileAtomic
    // never touches `dest` except via rename(2), so:
    const dest = join(repo, "hand-crux.json");
    writeFileAtomic(dest, JSON.stringify({ marker: "GOOD" }));
    const before = readFileSync(dest, "utf8");

    const realTmp = `${dest}.${process.pid}.tmp`;
    assert.equal(existsSync(realTmp), false, "harness — a real write must never leave this path behind");
    writeFileSync(realTmp, '{"marker":"BAD-TORN'); // open() happened, write() happened, rename() never did
    try {
      assert.equal(readFileSync(dest, "utf8"), before,
        "a temp write that never reached rename() must never change dest — even at the exact path a real write reuses");

      // …and the function is not derailed by finding its own stray temp file
      // waiting at that exact name — the ordinary shape of "this process was
      // killed here before" on its very next write.
      writeFileAtomic(dest, JSON.stringify({ marker: "GOOD-AGAIN" }));
      assert.equal(JSON.parse(readFileSync(dest, "utf8")).marker, "GOOD-AGAIN",
        "the next real write must still land cleanly");
      assert.equal(existsSync(realTmp), false,
        "the stray temp must be GONE, not merged with — rename() replaced it");
    } finally {
      rmSync(realTmp, { force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// 3. THE ARCHIVED LEDGER — BOTH the baseline and the cursor reset
// ---------------------------------------------------------------------------

describe("an archived ledger cannot leave mission two syncing against mission one's cursor", () => {
  let cloud;
  let machine;
  let prevHome;

  before(async () => {
    applyParticipantEnv(); // same-uid participant, for THIS process's in-process runMission calls
    cloud = await startFakeCloud();
    machine = newFixtureMachine("archive-reset");
    prevHome = process.env.HOME;
    process.env.HOME = machine.home;
    // Without this, isLinked() is false, `wantCloud` in runMission is false,
    // and the whole mission runs purely locally — every cloud assertion below
    // would be checking a mission the code never tried to sync.
    saveCloudConfig({ workspace_id: "ws-archive-reset", api_base: cloud.apiBase, token: cloud.token });
  });

  after(async () => {
    process.env.HOME = prevHome;
    if (cloud) await cloud.close();
    cleanupTempDirs();
  });

  it(
    "BOTH the baseline and the cursor reset when the ledger restarts — a half-fix of either one alone stays red",
    { timeout: 120_000 },
    async () => {
      const FIRST = "FIRST NIGHT — fix divide() by zero";
      const m1 = cloud.addMission({ id: "m-reset-one", goal: FIRST, executor: "cli://script", doneWhen: "unittest" });
      const token1 = "morning:reset:one";
      m1.lease_holder = token1;
      m1.leased_at = new Date().toISOString();
      // The real pre-run write `morning watch` performs (lib/watch.js:115-135)
      // before it ever calls runMission.
      persistClaimLocally(machine.repo, { mission_id: m1.id, claim_token: token1 }, FIRST);

      const first = await runMission({
        repo: machine.repo, goal: FIRST, doneWhen: null, provenance: "remote",
        demo: true, cloud: true, claimedMissionId: m1.id, claimToken: token1,
      });
      assert.equal(first.ok, true, `mission one must really complete: ${first.error}`);
      assert.equal(m1.status, "completed", "harness — mission one must close terminal so ensureStarted archives it");
      assert.equal(isFixed(machine), true, "harness — mission one must really have done the work");

      const oneLedgerLen = readLocalEvents(machine.repo).length;
      assert.ok(oneLedgerLen > 0, "harness — mission one left no ledger to archive");

      regress(machine);
      assert.equal(isFixed(machine), false, "harness — the regression did not really land");

      const SECOND = "SECOND NIGHT — fix divide() by zero again";
      const m2 = cloud.addMission({ id: "m-reset-two", goal: SECOND, executor: "cli://script", doneWhen: "unittest" });
      const token2 = "morning:reset:two";
      m2.lease_holder = token2;
      m2.leased_at = new Date().toISOString();
      persistClaimLocally(machine.repo, { mission_id: m2.id, claim_token: token2 }, SECOND);

      // Inflate the trap. Two runs of the SAME fixture through the SAME script
      // participant can legitimately land on the SAME ledger length, which
      // would make a bare "the cursor changed" check unable to fail on the
      // historical bug by pure coincidence (rule 4: a check that cannot go red
      // on the broken behaviour is not a check). Padding the stale baseline
      // past anything mission two's own fresh ledger could reach removes that
      // coincidence — and it is not an artificial scenario: nights vary in
      // length, and mission one having simply more history than mission two
      // needs is the ORDINARY case, not an edge one.
      const claimed = loadCloudState(machine.repo);
      assert.equal(claimed.before_count, oneLedgerLen, "harness — persistClaimLocally must snapshot the live ledger");
      const inflatedTrap = oneLedgerLen + 500;
      saveCloudState(machine.repo, { ...claimed, before_count: inflatedTrap, last_synced_index: inflatedTrap });

      const second = await runMission({
        repo: machine.repo, goal: SECOND, doneWhen: null, provenance: "remote",
        demo: true, cloud: true, claimedMissionId: m2.id, claimToken: token2,
      });
      assert.equal(second.ok, true, `mission two must really run: ${second.error}`);
      assert.equal(m2.status, "completed");
      assert.equal(isFixed(machine), true, "mission two really did its own work");

      const twoLedgerLen = readLocalEvents(machine.repo).length;
      const after = loadCloudState(machine.repo);

      // THE BASELINE HALF — MUTATION-CONFIRMED. Commenting out
      // `if (ledgerRestarted) beforeCount = 0;` (run.js:1291) and re-running
      // this file turns this exact assertion red (527 !== 0) while every
      // other assertion below still passes. That is the 2026-08-16 defect on
      // its own, isolated.
      assert.equal(after.before_count, 0,
        "an archived ledger's baseline must reset to zero, not carry mission one's (inflated) count forward");

      // A weaker, non-discriminating sanity bound on the SAME field — kept
      // because it is still a true invariant, not because it pins the cursor
      // half. It does NOT: runMission's own successful-close path (run.js:1582)
      // re-derives `last_synced_index` from the CURRENT ledger length
      // unconditionally once a close succeeds, which heals a stale cursor in
      // the persisted state after the fact. Mutation-confirmed by reverting
      // ONLY the cursor line (run.js:1436) to its pre-2026-08-22 form: this
      // bound still holds and `after.last_synced_index` still reads as
      // healthy — the assertion below is the one that goes red.
      assert.ok(after.last_synced_index <= twoLedgerLen,
        `the sync cursor (${after.last_synced_index}) outlives mission two's own ledger `
        + `(${twoLedgerLen} events) — it is still pointing into the archived chain`);

      // THE CURSOR HALF — MUTATION-CONFIRMED. This is the assertion that
      // actually catches the 2026-08-22 half-fix (run.js:1436 reverted to
      // `isResume ? syncStartIndex(prior) : beforeCount`, dropping
      // `&& !ledgerRestarted`): `before_count` and the bound above both still
      // pass, because the close path heals the PERSISTED cursor regardless of
      // what pushCloudDelta actually sent — but the cloud never receives a
      // single step, because pushCloudDelta's guard
      // (`events.length <= lastSyncedIndex`) is true for the WHOLE mission
      // once lastSyncedIndex starts 500 higher than any ledger this fixture
      // can produce. This is the exact observable the 2026-08-16/2026-08-22
      // bugs produced in production: `m-2 steps=0`, no Verdict, a stalled plan.
      assert.ok(m2.steps.length > 0, "mission two pushed evidence of its own — 'm-2 steps=0' must not regress");
      const stepText = JSON.stringify(m2.steps);
      assert.equal(stepText.includes(FIRST), false,
        "not one syllable of mission one's evidence may appear on mission two's row");
    },
  );
});

// ---------------------------------------------------------------------------
// RULE 11 — what makes "resume" stop being a check
// ---------------------------------------------------------------------------

describe("what makes 'resume' stop being a check", () => {
  let repo;
  let home;
  let prevHome;

  beforeEach(() => {
    repo = tempDir("r11-repo-");
    home = tempDir("r11-home-");
    prevHome = process.env.HOME;
    process.env.HOME = home;
  });
  afterEach(() => {
    process.env.HOME = prevHome;
  });

  it("a missing state file resumes nothing — loadCloudState is null, not a throw", () => {
    assert.equal(existsSync(cloudStatePath(repo)), false, "harness");
    assert.equal(loadCloudState(repo), null);
  });

  it("a present but corrupt claim file resumes nothing — a torn write must never read as a stale-but-valid claim", () => {
    mkdirSync(dirname(cloudStatePath(repo)), { recursive: true, mode: 0o700 });
    writeFileSync(cloudStatePath(repo), '{"mission_id":"m-1","claim_token":"tok","before_count":'); // truncated JSON
    assert.equal(loadCloudState(repo), null, "corrupt JSON must read as absent, never as a partial claim");
  });

  it("NAMED, NOT FIXED — a claim file placed at another repo's key is trusted verbatim; only sha256(repo) keeps two repos apart", () => {
    const repoA = tempDir("r11-a-");
    const repoB = tempDir("r11-b-");
    saveCloudState(repoA, { mission_id: "m-a-only", claim_token: "tok-a", before_count: 3, last_synced_index: 3 });

    assert.notEqual(cloudStatePath(repoA), cloudStatePath(repoB),
      "harness — the two repos must key to different paths");
    assert.equal(loadCloudState(repoB), null,
      "no collision under NORMAL operation — different repos, different keys, sha256 preimage resistance holds");

    // THE GAP THIS TEST NAMES RATHER THAN CLOSES: the saved state carries no
    // `repo` field, so nothing on load cross-checks that a file sitting at
    // repo B's key path actually belongs to repo B. If a file lands there by
    // any means other than repo B's own saveCloudState — a manual copy, a
    // restored backup, a future bug that resolves the wrong path —
    // loadCloudState(repoB) reads it and would hand repo B mission_id and
    // claim_token that belong to repo A. Closing this needs a stored `repo`
    // identity cross-checked on load, which is a claim-state format change
    // that touches the same lease this claim_token authorises — that belongs
    // with the lease path (watch.js / repo-lock.js) and its own wire-check
    // sign-off, not a fix this file makes unasked.
    copyFileSync(cloudStatePath(repoA), cloudStatePath(repoB));
    const collided = loadCloudState(repoB);
    assert.equal(collided?.mission_id, "m-a-only",
      "OPEN — a copied claim file is trusted verbatim; see this test's own comment");
  });
});

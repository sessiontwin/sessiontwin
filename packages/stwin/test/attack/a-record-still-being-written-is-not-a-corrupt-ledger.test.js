// A record still being written is not a corrupt ledger.
//
// QA-08 (audit 2026-11-13). `append()` writes under the ledger lock; `read()`
// and `head()` read outside it, on purpose (a lockfile created and removed is a
// write, and the read paths promise none — see `verifyChain()`). The supervisor
// polls `head()` every 25 ms while a participant PROCESS appends. A read that
// lands while the writer is between the first and last byte of a record sees
// an unterminated, unparseable last line, and `read()` threw
// `LedgerCorrupt: record N does not parse` about an intact ledger. Measured on
// the unmodified log.js with a second-process writer: 1 in 93,986 reads (200 B
// records), 4 in 23,292 (6 KB records). A false integrity alarm, in the one
// component whose job is integrity, can end a healthy mission.
//
// The fix is narrow on purpose. ONLY an unterminated last line, read while the
// ledger is NOT at rest (a writer holds the lock, or the file changed under the
// read), is taken again. Everything the parser refused before, it still refuses:
//
//   - a malformed line in the middle                 -> LedgerCorrupt, at once
//   - a malformed last line that IS terminated       -> LedgerCorrupt, at once
//   - an unterminated last line on a ledger at rest  -> LedgerCorrupt, at once
//     (that is a crash-torn tail, and `stwin repair` exists for it)
//   - an unterminated last line under a lock nobody ever releases
//                                                    -> LedgerCorrupt, at the bound
//
// Distinguishing observable: with a writer holding the lock and halfway through
// record 4, `read()` on the broken build throws "record 4 does not parse"; on the
// fixed build it returns all four records once the writer finishes.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

import { Log, LedgerCorrupt } from "../../src/log.js";

const KEY = "k".repeat(64);   // explicit key: never touch the operator's HOME

/** A real four-record ledger, and its bytes split into lines (each with "\n"). */
function ledger() {
  const dir = mkdtempSync(join(tmpdir(), "stwin-midrecord-"));
  const log = new Log(dir, { hmacKey: KEY });
  for (let i = 1; i <= 4; i++) log.append("Note", { i, pad: "x".repeat(300) });
  const lines = readFileSync(log.file, "utf8").split(/(?<=\n)/);
  assert.equal(lines.length, 4, "harness failure — the fixture ledger must have four records");
  return { dir, log, lines, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** The lock as a live writer holds it. `read()` must never create or remove one. */
const holdLock = (log) => writeFileSync(log.file + ".lock", JSON.stringify({ pid: process.pid, note: "test holder" }));

const corrupt = (line) => (e) => e instanceof LedgerCorrupt && e.line === line;

describe("a record still being written is not a corrupt ledger", () => {
  test("a read that lands mid-record, while the writer holds the lock, returns the finished ledger", async () => {
    const L = ledger();
    try {
      const [a, b, c, d] = L.lines;
      const half = Math.floor(d.length / 2);
      // The writer is inside its lock and has written half of record 4.
      holdLock(L.log);
      writeFileSync(L.log.file, a + b + c + d.slice(0, half));

      // The writer: a second process that finishes the record and releases the
      // lock, as `append()` does. It says it is running BEFORE the read starts,
      // so a slow machine cannot turn this into a test of process start-up.
      const child = spawn(process.execPath, ["-e", `
        const fs = require("node:fs");
        process.stdout.write("ready\\n");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
        fs.appendFileSync(process.argv[1], process.argv[2]);
        fs.unlinkSync(process.argv[1] + ".lock");
      `, L.log.file, d.slice(half)], { stdio: ["ignore", "pipe", "inherit"] });
      const exited = new Promise((res) => child.on("exit", (code) => res(code)));
      await new Promise((res, rej) => {
        child.stdout.once("data", () => res());
        child.once("exit", (code) => rej(new Error(`harness failure — the writer exited ${code} before it was ready`)));
      });

      let events, threw = null;
      try { events = L.log.read(); } catch (e) { threw = e; }
      assert.equal(await exited, 0, "harness failure — the writer process did not finish the record");

      assert.equal(threw, null,
        `read() called an intact ledger corrupt because a record was still being written: ${threw?.message}`);
      assert.deepEqual(events.map((e) => e.payload.i), [1, 2, 3, 4],
        "read() must return every complete record, including the one that finished during the read");
      assert.equal(L.log.verifyChain().ok, true, "harness failure — the finished ledger must verify");
    } finally { L.cleanup(); }
  });

  test("control: the same ledger at rest reads whole", () => {
    const L = ledger();
    try {
      assert.deepEqual(L.log.read().map((e) => e.payload.i), [1, 2, 3, 4]);
    } finally { L.cleanup(); }
  });

  // ── what must still be refused ────────────────────────────────────────────

  test("a malformed line in the MIDDLE is still corrupt — at rest, and while a writer holds the lock", () => {
    const L = ledger();
    try {
      const [a, , c, d] = L.lines;
      writeFileSync(L.log.file, a + "{not json\n" + c + d);
      assert.throws(() => L.log.read(), corrupt(2), "a malformed middle record must be refused");
      holdLock(L.log);
      const t0 = Date.now();
      assert.throws(() => L.log.read(), corrupt(2), "a held lock must not excuse a malformed middle record");
      assert.ok(Date.now() - t0 < 1_000, "a malformed middle record is not 'still being written' and must not be waited on");
      // ...and not when a record IS being written after it: the failure is
      // record 2, not the half-written last one, so there is nothing to wait for.
      writeFileSync(L.log.file, a + "{not json\n" + c + d.slice(0, 40));
      const t1 = Date.now();
      assert.throws(() => L.log.read(), corrupt(2), "a half-written tail must not excuse a malformed middle record");
      assert.ok(Date.now() - t1 < 1_000, "only the LAST record can be still being written");
    } finally { L.cleanup(); }
  });

  test("a malformed LAST line that is terminated is still corrupt, even while a writer holds the lock", () => {
    const L = ledger();
    try {
      const [a, b, c, d] = L.lines;
      writeFileSync(L.log.file, a + b + c + d.slice(0, 40) + "\n");
      assert.throws(() => L.log.read(), corrupt(4), "a terminated malformed last record must be refused");
      holdLock(L.log);
      const t0 = Date.now();
      assert.throws(() => L.log.read(), corrupt(4), "a terminator means the writer finished: the record is what it is");
      assert.ok(Date.now() - t0 < 1_000, "a terminated record is finished and must not be waited on");
    } finally { L.cleanup(); }
  });

  test("an unterminated last line on a ledger AT REST is a torn tail, and is refused at once", () => {
    const L = ledger();
    try {
      const [a, b, c, d] = L.lines;
      writeFileSync(L.log.file, a + b + c + d.slice(0, 40));   // no lock: nobody is writing
      const t0 = Date.now();
      assert.throws(() => L.log.read(), corrupt(4), "a crash-torn tail must still read as corrupt");
      assert.ok(Date.now() - t0 < 1_000, "nobody is writing, so there is nothing to wait for");
      assert.throws(() => L.log.head(), corrupt(4), "head() must refuse a torn tail too");
    } finally { L.cleanup(); }
  });

  test("an unterminated last line under a lock nobody releases is refused at the bound, never hidden", () => {
    const L = ledger();
    try {
      const [a, b, c, d] = L.lines;
      holdLock(L.log);
      writeFileSync(L.log.file, a + b + c + d.slice(0, 40));
      assert.throws(() => L.log.read(), corrupt(4),
        "a wait that never ends in a finished record must end in the same refusal, not in a shorter ledger");
    } finally { L.cleanup(); }
  });

  test("inside this process's own lock, a torn tail is refused at once and never read as a shorter ledger", () => {
    const L = ledger();
    try {
      const [a, b, c, d] = L.lines;
      writeFileSync(L.log.file, a + b + c + d.slice(0, 40));
      // withLock() is how append() holds the lock. The lockfile it sees is its
      // own, so nobody else can be mid-record: waiting on it would be waiting on itself.
      let events, threw = null, ms = -1;
      L.log.withLock(() => {
        const t0 = Date.now();
        try { events = L.log.read(); } catch (e) { threw = e; }
        ms = Date.now() - t0;
      });
      assert.ok(ms >= 0, "harness failure — withLock() never ran the read");
      assert.equal(events, undefined, `a torn tail read inside the lock returned ${events?.length} records instead of refusing`);
      assert.ok(corrupt(4)(threw), `a torn tail inside the lock must be LedgerCorrupt at record 4, got: ${threw?.message}`);
      assert.ok(ms < 500, `a read inside this process's own lock waited ${ms}ms on itself`);
    } finally { L.cleanup(); }
  });
});

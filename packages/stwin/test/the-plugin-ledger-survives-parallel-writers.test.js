// THE RECEIPT LEDGER SURVIVES PARALLEL WRITERS.
//
// L7-1, W2-CRIT-1: appendReceipt read the ledger and then appended with no
// lock. 8 processes appending 5 receipts each broke the chain at receipt 16 in
// 3 of 3 runs, with duplicate seqs. Observable: after 8 parallel writers the
// seqs are 1..40, each once, and readReceipts() says intact. A stale lock left
// by a dead writer is taken over, and the anchor is found by its hash.

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs, { mkdirSync, writeFileSync, utimesSync, existsSync, symlinkSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scratch } from "./helpers/scratch.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin");
const GATE = join(PLUGIN, "lib", "gate.mjs");
const gate = await import(GATE);

const fields = (i) => ({ event: "Stop", scope: `w${i}`, session: null, base: null, head: null, snapshot: null, bar: null, verdict: "NOT_CHECKED", failing: [], details: [], reason: "test", blocks: 0, gaveUp: false });

function writer(dir, i, n) {
  const code = `const g = await import(${JSON.stringify(pathToFileURL(GATE).href)});
for (let k = 0; k < ${n}; k++) g.appendReceipt(${JSON.stringify(dir)}, ${JSON.stringify(fields(i))});
process.stdout.write("done");`;
  return new Promise((resolve) => {
    const c = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
    let out = ""; let err = "";
    c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { err += d; });
    c.on("close", (status) => resolve({ status, out, err }));
  });
}

describe("parallel appends", () => {
  for (const run of [1, 2, 3]) {
    test(`run ${run}: 8 writers x 5 appends give seqs 1..40 and an intact chain`, async () => {
      const dir = scratch("stwin-lock-");
      const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => writer(dir, i, 5)));
      for (const r of rs) assert.equal(r.out, "done", `harness failure — a writer did not finish (exit ${r.status}):\n${r.err}`);
      const { receipts, intact, why } = gate.readReceipts(dir);
      assert.equal(receipts.length, 40);
      assert.deepEqual(receipts.map((r) => r.seq), Array.from({ length: 40 }, (_, i) => i + 1));
      assert.ok(intact, `chain broken: ${why}`);
      assert.ok(receipts.every((r) => r.chainBeforeThis === "intact"));
      assert.equal(existsSync(join(dir, ".stwin", "receipts", "receipts.jsonl.lock")), false, "the lock was left behind");
    });
  }

  test("a stale lock left by a dead writer is taken over", () => {
    const dir = scratch("stwin-lock-stale-");
    mkdirSync(join(dir, ".stwin", "receipts"), { recursive: true });
    const lock = join(dir, ".stwin", "receipts", "receipts.jsonl.lock");
    writeFileSync(lock, "99999 0 dead");
    const old = (Date.now() - gate.LOCK_STALE_MS - 5_000) / 1000;
    utimesSync(lock, old, old);
    const r = gate.appendReceipt(dir, fields(0));
    assert.equal(r.seq, 1);
    assert.equal(existsSync(lock), false);
  });
});

// The receipts/.gitignore race (QA FIXES 2026-11-15: 2 in 83 runs of
// "parallel appends" died with EEXIST). Two first writers both saw no
// .gitignore; the one that lost the O_EXCL create threw, and its receipt was
// never written. The interleaving is forced here instead of waited for: this
// writer is told the file is absent at the moment another has just created it.
describe("the receipts .gitignore race", () => {
  function losingTheRace(dir, plant) {
    const ignore = join(dir, ".stwin", "receipts", ".gitignore");
    mkdirSync(dirname(ignore), { recursive: true });
    const real = fs.existsSync;
    fs.existsSync = (p) => {
      if (String(p) !== ignore) return real(p);
      plant(ignore); // the other writer creates it now, after this one looked
      return false;
    };
    try { return gate.appendReceipt(dir, fields(0)); } finally { fs.existsSync = real; }
  }

  test("a writer that loses the create to another writer still writes its receipt", () => {
    const dir = scratch("stwin-ignore-race-");
    const r = losingTheRace(dir, (f) => writeFileSync(f, "*\n"));
    assert.equal(r.seq, 1);
    assert.equal(readFileSync(join(dir, ".stwin", "receipts", ".gitignore"), "utf8"), "*\n");
    assert.equal(gate.readReceipts(dir).intact, true);
  });

  test("control: a link planted at .gitignore in that window is still refused", () => {
    const dir = scratch("stwin-ignore-race-link-");
    const outside = scratch("stwin-ignore-race-outside-");
    assert.throws(() => losingTheRace(dir, (f) => symlinkSync(join(outside, "x"), f)));
    assert.equal(existsSync(join(outside, "x")), false, "the gate wrote through a link");
    assert.equal(existsSync(join(dir, ".stwin", "receipts", "receipts.jsonl")), false);
  });
});

describe("the session anchor is found by hash", () => {
  test("a record whose anchor seq is not its position still validates when the hash is there", () => {
    const dir = scratch("stwin-lock-anchor-");
    const data = scratch("stwin-lock-anchor-data-");
    gate.appendReceipt(dir, fields(0));
    const base = "a".repeat(40);
    const a = gate.appendReceipt(dir, { ...fields(1), event: "SessionStart", session: "s1", base, startTree: null, verdict: "SESSION_START" });
    const file = gate.stateFile({ CLAUDE_PLUGIN_DATA: data }, dir, "s1", "session");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ v: 1, kind: gate.SESSION_RECORD_KIND, session: "s1", top: dir, base, startTree: null, anchor: { seq: 1, hash: a.hash } }));
    const v = gate.validSessionRecord(dir, "s1", file);
    assert.equal(v.ok, true, v.why);
  });
});

// A torn tail was terminal, and `stwin repair` could not help.
//
// A crash or a full disk between two bytes leaves the final record without its
// terminator. From that moment `assertIntact` throws, and every append, read,
// head and reconcile throws with it — forever. There is no truncate, no repair,
// no way back; the mission is over. And `stwin repair`, the command an operator
// reaches for, begins with `log.read()`, so it throws too.
//
// A torn TAIL is the one corruption an append-only log can safely repair:
// nothing follows it, so no committed record depends on it. Everything else — a
// bad hash, a gap, an unparseable record in the MIDDLE — must be refused, because
// repairing those means deciding what the history should have been.
//
// These tests hold both halves. The refusals matter more than the repair.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Log, repairTornTail } from "../../src/log.js";

const tmp = () => mkdtempSync(join(tmpdir(), "stwin-torn-"));

function ledgerOf(dir, n = 3) {
  const log = new Log(dir);
  for (let i = 1; i <= n; i++) log.append({ type: "Note", data: { n: i } });
  return log;
}

describe("a torn tail is the only thing repair removes", () => {
  test("a ledger torn mid-append is usable again, and says what it destroyed", () => {
    const dir = tmp();
    try {
      const log = ledgerOf(dir);
      appendFileSync(log.file, '{"type":"Note","data":{"n":4},"prev":"abc');  // no terminator

      assert.throws(() => log.append({ type: "Note", data: { n: 5 } }), /torn|corrupt/i,
        "a torn ledger must refuse to be extended");

      const r = repairTornTail(log.file);
      assert.equal(r.repaired, true, `repair refused a genuinely torn tail: ${r.reason}`);
      assert.equal(r.keptRecords, 3, "the records before the tear must all survive");
      assert.ok(r.droppedBytes > 0, "a repair that removed nothing is not a repair");
      assert.match(r.dropped, /"n":4/,
        "the bytes destroyed must be handed back — destroying data silently is not a repair");

      assert.equal(log.read().length, 3);
      assert.equal(log.verifyChain().ok, true, "the chain must verify after the tail is dropped");
      assert.equal(log.append({ type: "Note", data: { n: 5 } }).seq, 4,
        "the ledger must accept appends again");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("a healthy ledger is refused — there is nothing safe to remove", () => {
    const dir = tmp();
    try {
      const log = ledgerOf(dir);
      const before = readFileSync(log.file, "utf8");
      const r = repairTornTail(log.file);
      assert.equal(r.repaired, false, "repair removed a record from an intact ledger");
      assert.match(r.reason, /not torn/);
      assert.equal(readFileSync(log.file, "utf8"), before, "an intact ledger must not be rewritten");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("damage further back than the tail is refused, and nothing is written", () => {
    const dir = tmp();
    try {
      const log = ledgerOf(dir);
      const lines = readFileSync(log.file, "utf8").split("\n");
      lines[1] = lines[1].replace(/"n":2/, '"n":999');   // tamper a MIDDLE record
      writeFileSync(log.file, lines.join("\n"));
      appendFileSync(log.file, '{"partial":');            // and tear the tail too
      const before = readFileSync(log.file, "utf8");

      const r = repairTornTail(log.file);
      assert.equal(r.repaired, false,
        "a tampered history was silently rewritten under the name of a tail repair");
      assert.match(r.reason, /not confined to the tail/);
      assert.equal(readFileSync(log.file, "utf8"), before,
        "a refused repair must leave every byte where it was");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("an unparseable record before the tail is refused", () => {
    const dir = tmp();
    try {
      const log = ledgerOf(dir);
      writeFileSync(log.file, "not json at all\n" + readFileSync(log.file, "utf8"));
      appendFileSync(log.file, "torn");
      const r = repairTornTail(log.file);
      assert.equal(r.repaired, false);
      assert.match(r.reason, /does not parse/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

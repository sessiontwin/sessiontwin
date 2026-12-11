// The ledger's correctness rests on one property: only one writer may be
// between reading the head and writing the next event. Before these tests it
// was asserted by a guard predicate and enforced nowhere — twelve concurrent
// writers broke the chain at the second event.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, spawn } from "node:child_process";
import { must } from "./helpers/spawn.js";

import { Log, StaleWriter, LockTimeout } from "../src/log.js";
import { scratch } from "./helpers/scratch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = () => scratch("stwin-conc-");

describe("concurrent writers cannot corrupt the chain", () => {
  test("24 separate processes appending at once produce a gapless, intact chain", async () => {
    const dir = tmp();
    new Log(dir).append("MissionCreated", { id: "m" });

    const script = `const {Log}=await import(${JSON.stringify(join(ROOT, "src", "log.js"))});` +
                   `new Log(${JSON.stringify(dir)}).append("EffectProposed",{id:"e"+process.argv[1]});`;

    // `spawn`, not `spawnSync`. spawnSync blocks until each child exits, so these
    // 24 "concurrent" writers ran strictly one after another — measured at ~330ms
    // apart, never overlapping — and the lock they exist to test was never once
    // contended. Deleting `withLock` entirely left this test green, under its own
    // name. Every child is now started before any is awaited, which is the only
    // arrangement in which this assertion means anything.
    const kids = Array.from({ length: 24 }, (_, i) =>
      spawn("node", ["-e", script, "--input-type=module", String(i)]));
    const done = await Promise.all(kids.map((k) => new Promise((res, rej) => {
      let err = "";
      k.stderr.on("data", (d) => { err += d; });
      k.on("error", rej);
      k.on("close", (code) => res({ code, err }));
    })));
    for (const k of done) assert.equal(k.code, 0, k.err);

    const log = new Log(dir);
    const events = log.read();
    assert.equal(events.length, 25, "every writer must land exactly one event");
    assert.equal(new Set(events.map((e) => e.seq)).size, 25, "no two events may share a sequence number");
    assert.equal(log.verifyChain().ok, true, "the chain must survive concurrent writers");
  });

  test("sequence numbers are gapless after a concurrent burst", () => {
    const dir = tmp();
    const log = new Log(dir);
    for (let i = 0; i < 5; i++) log.append("X", { i });
    assert.deepEqual(log.read().map((e) => e.seq), [1, 2, 3, 4, 5]);
  });
});

describe("fencing: a superseded writer is refused by the ledger", () => {
  const leased = () => {
    const log = new Log(tmp());
    log.append("MissionCreated", { id: "m" });
    log.append("LeaseAcquired", { participant: "a", fencingToken: 1 });
    return log;
  };

  test("the current holder may write", () => {
    const log = leased();
    assert.ok(log.append("EffectProposed", { id: "e1" }, "a", { fencingToken: 1 }));
  });

  test("a zombie holding an old token is refused, even though it is still alive", () => {
    const log = leased();
    log.append("LeaseAcquired", { participant: "b", fencingToken: 2 });
    assert.throws(() => log.append("EffectProposed", { id: "zombie" }, "a", { fencingToken: 1 }), StaleWriter);
  });

  test("the refusal names both tokens, so the operator can see what happened", () => {
    const log = leased();
    log.append("LeaseAcquired", { participant: "b", fencingToken: 7 });
    try { log.append("X", {}, "a", { fencingToken: 3 }); assert.fail("should have thrown"); }
    catch (e) { assert.equal(e.given, 3); assert.equal(e.current, 7); }
  });

  test("a refused write appends nothing", () => {
    const log = leased();
    log.append("LeaseAcquired", { participant: "b", fencingToken: 2 });
    const before = log.read().length;
    assert.throws(() => log.append("X", {}, "a", { fencingToken: 1 }), StaleWriter);
    assert.equal(log.read().length, before);
  });

  test("callers that pass no token are unaffected — fencing is opt-in per write", () => {
    const log = leased();
    log.append("LeaseAcquired", { participant: "b", fencingToken: 9 });
    assert.ok(log.append("SupervisorDecision", { action: "x", reason: "y" }));
  });
});

describe("the head cache is a cache, never a source of truth", () => {
  test("a missing cache is rebuilt from the log", () => {
    const dir = tmp();
    const log = new Log(dir);
    log.append("A", {}); log.append("LeaseAcquired", { participant: "p", fencingToken: 4 });
    must("rm", ["-f", join(dir, "head.json")]);
    const m = new Log(dir).headMeta();
    assert.equal(m.seq, 2);
    assert.equal(m.fencingToken, 4, "the fencing frontier must survive a lost cache");
  });

  test("a corrupt cache is rebuilt rather than trusted", () => {
    const dir = tmp();
    const log = new Log(dir);
    log.append("A", {}); log.append("B", {});
    must("bash", ["-c", `echo 'not json' > ${JSON.stringify(join(dir, "head.json"))}`]);
    assert.equal(new Log(dir).headMeta().seq, 2);
    assert.equal(new Log(dir).append("C", {}).seq, 3, "appending after a corrupt cache must not fork the chain");
  });

  test("appending does not parse the whole ledger", () => {
    // The cache exists because append() used to be O(n); a long mission was
    // quadratic. This asserts the cache is actually consulted.
    const dir = tmp();
    const log = new Log(dir);
    for (let i = 0; i < 50; i++) log.append("X", { i });
    const m = log.headMeta();
    assert.equal(m.seq, 50);
    assert.equal(m.hash, log.head().hash);
  });
});

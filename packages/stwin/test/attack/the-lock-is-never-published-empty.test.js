// Two writers were once inside the critical section together, and the ledger
// said so only by arithmetic: CI reported
//
//     not ok 1 - 24 separate processes appending at once produce a gapless, intact chain
//       no two events may share a sequence number
//       24 !== 25
//
// with no way to name who else had been in there. It reproduced twice on CI
// across roughly five runs and zero times in 16 local rounds at load average 15
// with 48 writers, so it cannot be closed by reproduction on this machine. It
// can be closed by removing the window that makes it possible, and by making the
// next occurrence — if there is one — say what happened instead of counting.
//
// The window: the lock used to be taken with `open(lock, "wx")`, which creates
// the file, and only *then* wrote the holder's identity into it. Between those
// two syscalls the lockfile existed and was empty. A waiter reading it in that
// gap parses nothing, gets no pid, and `breakIfAbandoned` has nobody to ask
// about liveness — so it falls back to the lockfile's age, which is the one
// path on which a LIVE holder's lock can be taken away from it. Both writers
// then read the same head and derive the same seq.
//
// The lock is now published by hard-linking an already-written file into place,
// so it is complete before it is reachable under the lock name.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Log, LedgerCorrupt } from "../../src/log.js";

const tmp = () => mkdtempSync(join(tmpdir(), "stwin-lockpub-"));

describe("the lock is never visible in an unidentified state", () => {
  test("whenever the lockfile exists, it names a live holder", () => {
    const dir = tmp();
    const log = new Log(dir);
    const lock = join(dir, "events.jsonl.lock");

    // Observe the lock from inside the critical section — the only moment it
    // exists. The distinguishing observable (R4) is whether a reader can get a
    // pid out of it: with the old create-then-write, a reader landing in the gap
    // got an empty file and no pid, and the age fallback became reachable.
    let seen = null;
    log.withLock(() => {
      seen = readFileSync(lock, "utf8");
    });

    assert.ok(seen !== null, "the lock must exist while it is held");
    const holder = JSON.parse(seen);   // throws if it was published empty
    assert.equal(holder.pid, process.pid, "the lock must name the process holding it");
    assert.equal(typeof holder.nonce, "string");
    assert.ok(holder.nonce.length > 0, "and the nonce release compares against");
  });

  test("the staging file is not left behind", () => {
    // The lock is written under a private name and linked into place. If the
    // staging name survived, `.stwin/` would accumulate one file per append and
    // someone would eventually mistake them for locks.
    const dir = tmp();
    const log = new Log(dir);
    for (let i = 0; i < 5; i++) log.append("X", { i });

    const strays = readdirSync(dir).filter((f) => /\.lock\./.test(f));
    assert.deepEqual(strays, [], `staging lock files were left behind: ${strays.join(", ")}`);
  });

  test("the lock is published atomically, by link and not by create-then-write", () => {
    // A STRUCTURAL guard, and labelled as one because it pins a mechanism rather
    // than an observable. That is not the usual bar here, and it is deliberate:
    // the thing this change removes is a transient — the instant between
    // `open(lock,"wx")` creating an empty file and the holder's identity being
    // written into it. One thread cannot observe its own transient, and two
    // real processes hit it about once in five CI runs, so a behavioural test
    // for it would be a test that passes for the wrong reason almost always.
    //
    // The two behavioural tests above were written first and neither of them
    // caught reverting this line — both still passed against create-then-write,
    // because by the time a single-threaded reader looks, the write has landed.
    // A guard that cannot fail is worse than no guard (R13), so the honest move
    // is to pin the mechanism and say exactly what it does and does not prove.
    //
    // What it proves: nobody quietly reverts the publish to a two-step create.
    // What it does not prove: that the race is gone. Nothing on one machine can.
    const src = readFileSync(new URL("../../src/log.js", import.meta.url), "utf8");
    const acquire = src.slice(src.indexOf("withLock("), src.indexOf("breakIfAbandoned("));
    assert.match(acquire, /linkSync\(\s*staging\s*,\s*lock\s*\)/,
      "the lock must be linked into place already populated");
    assert.doesNotMatch(acquire, /openSync\(\s*lock\s*,\s*["']wx["']\s*\)/,
      "creating the lock directly leaves it empty and visible, which is the window " +
      "on which a live holder's lock can be broken by the age fallback");
  });

  test("the lock is gone once released, so the next writer is not blocked", () => {
    const dir = tmp();
    const log = new Log(dir);
    log.append("X", { i: 1 });
    assert.equal(existsSync(join(dir, "events.jsonl.lock")), false,
      "a released lock must not survive, or every later append waits out the timeout");
    log.append("X", { i: 2 });
    assert.deepEqual(log.read().map((e) => e.seq), [1, 2]);
  });
});

describe("a waiter never breaks a lock it did not watch die", () => {
  // The race, proven from a trace rather than argued. Two writers were inside
  // the critical section together and both wrote seq 4:
  //
  //   52768  releases its lock, unlinks it, and exits
  //   52687  had already read the lockfile and seen pid=52768
  //   52687  asks processAlive(52768) -> false, and unlinks "the" lock
  //   52708  ACQUIRED        <- the lock 52687 deleted belonged to a SUCCESSOR
  //   52686  ACQUIRED        <- so both of these got in, 9ms apart
  //   52708  SEQ 4 8f6ecf96
  //   52686  SEQ 4 45ab6459  <- the duplicate seq CI kept reporting as 24 !== 25
  //
  // The verdict was true of the holder it inspected and applied to a live one.
  // `releaseLock` has carried a nonce check for exactly this reason since it was
  // found there; `breakIfAbandoned` never got the same treatment.
  const DEAD_PID = 2 ** 22;   // far above any live pid on a test machine
  const write = (p, o) => writeFileSync(p, JSON.stringify(o));

  test("a lock whose holder changed since it was inspected is left alone", () => {
    const dir = tmp();
    const log = new Log(dir);
    const lock = join(dir, "events.jsonl.lock");
    write(lock, { pid: DEAD_PID, at: Date.now(), nonce: "successor-nonce" });

    // This waiter has been watching a DIFFERENT holder — the one that has since
    // released and exited. Its verdict must not be applied to what is there now,
    // even though what is there now also looks dead.
    const watch = { nonce: "the-holder-that-already-left", since: Date.now() - 60_000 };
    const broke = log.breakIfAbandoned(lock, 30_000, watch, 1_000);

    assert.equal(broke, false,
      "a waiter that inspected one holder must not delete a different holder's lock");
    assert.ok(existsSync(lock), "the successor's lock must survive");
    assert.equal(watch.nonce, "successor-nonce",
      "and the waiter must re-anchor on what it actually found, so its clock restarts");
  });

  test("a freshly-taken lock is not broken, however dead its holder looks", () => {
    // Under normal turnover a lock changes hands every few milliseconds. No
    // waiter should ever accumulate enough continuous observation to break one —
    // which is what makes the race unreachable in practice rather than merely
    // narrower.
    const dir = tmp();
    const log = new Log(dir);
    const lock = join(dir, "events.jsonl.lock");
    write(lock, { pid: DEAD_PID, at: Date.now(), nonce: "n1" });

    const watch = { nonce: undefined, since: Date.now() };
    assert.equal(log.breakIfAbandoned(lock, 30_000, watch, 1_000), false,
      "first sight of a lock is never grounds to break it");
    assert.equal(log.breakIfAbandoned(lock, 30_000, watch, 1_000), false,
      "and neither is a second look moments later");
    assert.ok(existsSync(lock));
  });

  test("but a holder that is really gone IS eventually broken", () => {
    // The other half. A guard that never breaks anything would deadlock every
    // mission whose writer was killed — so this must still work, or the fix
    // above has traded a race for a hang (R11).
    const dir = tmp();
    const log = new Log(dir);
    const lock = join(dir, "events.jsonl.lock");
    write(lock, { pid: DEAD_PID, at: Date.now(), nonce: "n1" });

    const watch = { nonce: "n1", since: Date.now() - 60_000 };   // watched, unchanged, long enough
    assert.equal(log.breakIfAbandoned(lock, 30_000, watch, 1_000), true,
      "a dead holder observed continuously must be broken, or a killed writer wedges the ledger forever");
    assert.equal(existsSync(lock), false, "and the lock must actually be removed");
  });

  test("a mission whose writer was SIGKILLed mid-append recovers", () => {
    // End to end, at the layer the defect would hang: leave a lock owned by a
    // pid that does not exist and append anyway.
    const dir = tmp();
    const log = new Log(dir);
    log.append("MissionCreated", { id: "m" });
    write(join(dir, "events.jsonl.lock"), { pid: DEAD_PID, at: Date.now() - 60_000, nonce: "orphan" });

    const ev = log.append("AfterTheCrash", { ok: true }, "runtime", {});
    assert.equal(ev.seq, 2, "the append must get through");
    assert.equal(log.verifyChain().ok, true);
  });
});

describe("an append that did not land at the head is refused, not counted later", () => {
  test("a second writer inside the lock is named, not silently tolerated", () => {
    const dir = tmp();
    const log = new Log(dir);
    log.append("MissionCreated", { id: "m" });

    // A healthy append reads the tail three times: assertIntact, headMeta, and
    // the post-write "did we land at the head" check. Measured, not assumed —
    // the stub asserts the count so this test fails loudly if that order ever
    // changes rather than silently stubbing the wrong call.
    //
    // The third call is where a lost mutual exclusion shows itself: our event is
    // written, but the head belongs to somebody else. Returning a foreign event
    // there reproduces exactly the state the race leaves behind, without needing
    // two real processes to collide on demand.
    let calls = 0;
    const real = log.tailEvent.bind(log);
    log.tailEvent = function (...a) {
      calls += 1;
      if (calls === 3) {
        return { seq: 99, hash: "f".repeat(64), type: "Interloper", payload: { by: "second-writer" } };
      }
      return real(...a);
    };

    assert.throws(
      () => log.append("EffectProposed", { id: "e1" }),
      (err) => err instanceof LedgerCorrupt && /another writer appended inside this one's lock/.test(err.message),
      "an append whose event is not at the head must refuse and name the cause, " +
      "or the only symptom is a duplicate seq counted by someone else much later",
    );
    assert.equal(calls, 3, "the post-write head check must be the third tail read; if not, this test stubbed the wrong one");
  });

  test("the ordinary path still lands at the head and does not cry wolf", () => {
    // The guard above must not fire on a healthy append — a check that refuses
    // correct work is worse than the race it guards.
    const dir = tmp();
    const log = new Log(dir);
    for (let i = 0; i < 30; i++) log.append("X", { i });
    assert.equal(log.read().length, 30);
    assert.equal(log.verifyChain().ok, true);
  });
});

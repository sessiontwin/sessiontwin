// Found by the Adversary at the ledger boundary. Each test states the invariant
// the exploit broke; none of them proposes how to fix it.
//
// The unifying observation from that cycle: `events.jsonl` is hash-chained, and
// almost nothing that matters is decided from the chain. What follows are the
// three cases where the ledger's own contract was false.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, truncateSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Log, canonical, hashEvent } from "../../src/log.js";
import { scratch } from "../helpers/scratch.js";

const fresh = () => new Log(scratch("stwin-attack-ledger-"));

describe("a torn write cannot destroy the mission", () => {
  // A kill between the event's bytes landing and its newline leaves a fragment,
  // while head.json still points at the last good event. `append()` consulted
  // the valid cache, never read the file, and opened "a" — fusing the next
  // event onto the fragment and destroying both. One crash, total mission loss.

  function tear(log) {
    const f = log.file;
    truncateSync(f, statSync(f).size - 40);   // as SIGKILL mid-write would leave it
  }

  test("verifyChain reports corruption instead of throwing it", () => {
    const log = fresh();
    log.append("MissionCreated", { id: "m1", goal: "a goal long enough to survive truncation" });
    tear(log);

    let chain;
    assert.doesNotThrow(() => { chain = log.verifyChain(); },
      "verifyChain's JSDoc promises {ok, reason} — recovery's `if (!chain.ok)` is unreachable if it throws instead");
    assert.equal(chain.ok, false);
    assert.match(chain.reason, /parse|record|corrupt/i, "the reason must name what is wrong with the bytes");
  });

  test("append refuses to write over a torn record rather than fusing onto it", () => {
    const log = fresh();
    log.append("MissionCreated", { id: "m1", goal: "a goal long enough to survive truncation" });
    tear(log);
    const before = readFileSync(log.file, "utf8");

    assert.throws(() => log.append("Next", { x: 1 }),
      /corrupt|torn|parse/i,
      "appending onto a fragment fuses two events into one unparseable line and loses both");
    assert.equal(readFileSync(log.file, "utf8"), before,
      "a refused append must not have written anything");
  });

  test("every line of the ledger stays independently parseable", () => {
    const log = fresh();
    log.append("A", { x: 1 });
    log.append("B", { x: 2 });
    for (const line of readFileSync(log.file, "utf8").split("\n").filter(Boolean)) {
      assert.doesNotThrow(() => JSON.parse(line), `unparseable record: ${line.slice(0, 60)}`);
    }
  });
});

describe("the fencing frontier only ever moves forward", () => {
  test("a lease cannot rewind the frontier", () => {
    const log = fresh();
    log.append("LeaseAcquired", { participant: "a", fencingToken: 9 }, "supervisor");

    assert.throws(() => log.append("LeaseAcquired", { participant: "zombie", fencingToken: 1 }, "zombie"),
      /monoton|rewind|stale/i,
      "last-wins lets a superseded writer re-mint itself a frontier below the current one");

    assert.equal(log.headMeta().fencingToken, 9, "the frontier is unchanged by the refused lease");
  });

  test("a lease at the current frontier is refused too", () => {
    const log = fresh();
    log.append("LeaseAcquired", { participant: "a", fencingToken: 4 }, "supervisor");
    assert.throws(() => log.append("LeaseAcquired", { participant: "b", fencingToken: 4 }, "supervisor"),
      /monoton|rewind|stale/i,
      "two writers holding the same token fence nobody");
  });
});

describe("the runtime cannot brand its own honest ledger as forged", () => {
  // canonical() hashes the in-memory payload; verifyChain() hashes the parsed
  // one. For any value whose JSON round trip is not identity — a Date, a hole in
  // an array — those differ, and one ordinary append permanently reports
  // "payload tampered" on a ledger nobody touched.

  test("an event containing a Date verifies against itself", () => {
    const log = fresh();
    log.append("AssumptionRecorded", { claim: "x", expiresAt: new Date(0) });
    const chain = log.verifyChain();
    assert.equal(chain.ok, true,
      `the runtime wrote this event itself and then called it tampered: ${chain.reason ?? ""}`);
  });

  test("an event containing a sparse array verifies against itself", () => {
    const log = fresh();
    log.append("Noted", { a: [1, , 2] });   // eslint-disable-line no-sparse-arrays
    assert.equal(log.verifyChain().ok, true);
  });

  test("canonical distinguishes an empty array from a hole", () => {
    assert.notEqual(canonical([]), canonical([undefined]),
      "a hash function that cannot tell two different payloads apart is not a hash of the payload");
  });

  test("hashing is stable across the JSON round trip the verifier performs", () => {
    const core = { seq: 1, ts: "t", actor: "runtime", type: "T", payload: { at: new Date(0), a: [1, , 2] } };
    assert.equal(
      hashEvent("0".repeat(64), core),
      hashEvent("0".repeat(64), JSON.parse(JSON.stringify(core))),
      "write-side and verify-side hashes must agree or the chain reports forgeries that never happened",
    );
  });
});

// The head cache is inside the participant's reach.
//
// `head.json` is documented in src/log.js as "a cache, never a source of truth:
// if it is missing, stale or corrupt, it is rebuilt from the log, and the log
// always wins." That is true for a *malformed* cache and false for a well-formed
// one: `headMeta()` checked the shape of the fields and never checked them
// against the log.
//
// Two consequences, both reproduced below. The cache carries `fencingToken`, and
// `append()` takes the split-brain decision from it — so writing one small file
// re-admits a writer the runtime had already superseded. And the cache carries
// `seq`/`hash`, which the next append chains from — so writing that same file
// breaks the chain permanently.
//
// Neither is reachable from the public API. Both are reachable from any process
// that can write a file in `.stwin/`, which is every participant this runtime
// governs.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Log, StaleWriter } from "../../src/log.js";
import { scratch } from "../helpers/scratch.js";

/** A mission whose lease has moved to `token`, so anything below it is superseded. */
function leasedTo(token) {
  const log = new Log(scratch("stwin-attack-cache-"));
  log.append("MissionCreated", { id: "m1" });
  log.append("LeaseAcquired", { fencingToken: token }, "supervisor");
  return log;
}

const cacheOf = (log) => JSON.parse(readFileSync(join(log.dir, "head.json"), "utf8"));
const poison = (log, patch) =>
  writeFileSync(join(log.dir, "head.json"), JSON.stringify({ ...cacheOf(log), ...patch }));

describe("the head cache cannot be used to re-admit a superseded writer", () => {
  test("a stale fencing token is refused before the cache is touched", () => {
    const log = leasedTo(2);
    assert.throws(
      () => log.append("Junk", { by: "zombie" }, "zombie", { fencingToken: 1 }),
      StaleWriter,
      "the baseline this whole guard depends on: append refuses a superseded writer",
    );
  });

  test("a stale fencing token is still refused when the cache says the frontier is zero", () => {
    const log = leasedTo(2);
    poison(log, { fencingToken: 0 });
    assert.throws(
      () => log.append("ZombieWrote", { by: "zombie" }, "zombie", { fencingToken: 1 }),
      StaleWriter,
      "writing .stwin/head.json must not lower the fencing frontier — the log is the source of truth",
    );
  });

  test("the frontier survives a cache that omits the fencing token entirely", () => {
    const log = leasedTo(2);
    writeFileSync(join(log.dir, "head.json"), JSON.stringify({ seq: cacheOf(log).seq, hash: cacheOf(log).hash }));
    assert.throws(
      () => log.append("ZombieWrote", { by: "zombie" }, "zombie", { fencingToken: 1 }),
      StaleWriter,
      "an absent fencingToken must be rebuilt from the log, not defaulted to zero",
    );
  });
});

describe("the head cache cannot be used to break the chain", () => {
  test("a forged seq and hash are rejected in favour of the log", () => {
    const log = leasedTo(2);
    poison(log, { seq: 99, hash: "de".repeat(32) });

    log.append("AfterForgedCache", { x: 1 }, "participant");

    const chain = log.verifyChain();
    assert.equal(chain.ok, true,
      `a well-formed but wrong cache must be rebuilt from the log, not chained from: ${chain.reason ?? ""}`);
    assert.equal(log.head().seq, 3, "the appended event continues the real log (seq 3), not the forged cache (seq 100)");
  });

  test("a cache pointing at a hash the log has never contained is rebuilt", () => {
    const log = leasedTo(2);
    const real = cacheOf(log);
    poison(log, { hash: "ff".repeat(32) });

    assert.equal(log.headMeta().hash, real.hash,
      "headMeta must return what the log says, not what the cache claims");
  });
});

// Ledger head authentication cannot be switched off by the environment.
//
// THE FINDING (G-5, second half). `unkeyedLedgerAllowed()` read:
//
//     if (env.NODE_TEST_CONTEXT) return true;
//
// and `resolveLedgerHmacKey()` ended:
//
//     try { return ensureLedgerHmacKeyFile(home); } catch { return null; }
//
// Two ways head authentication vanished, both silent:
//
//   1. one environment variable, at ANY value — `1`, `0`, `false`, the empty
//      string — set by an attacker or by a misconfigured launcher, not only by
//      `node --test`;
//   2. any key-load failure at all — a permission bit, a full disk, a key
//      directory this uid cannot read — returning the same `null` that means
//      "the operator asked for unkeyed".
//
// Executed proof from the audit: a forged ledger that the keyed verifier
// refuses with `ok:false, "head cache disagrees with chain"` verified `ok:true`
// with one variable set. That transcript is reproduced below as
// `forged/head-untouched`, run once per hostile value.
//
// THE DISTINGUISHING OBSERVABLE (rule 4). These tests run inside `node --test`,
// so `NODE_TEST_CONTEXT` is genuinely set in this very process — asserted, not
// assumed, because a test that forges an env var the runtime no longer reads
// would pass just as hard if the whole suite ran unkeyed. Healthy: `keyed:
// true` and `ok: false` on a forgery. Broken: `keyed: false` and `ok: true` on
// the same bytes.
//
// The suite no longer routes around the production path either: with no key in
// the environment every test process resolves the same Runtime-local file key
// production does, which is what `the suite itself runs keyed` pins.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { scratch } from "../helpers/scratch.js";
import {
  Log,
  resolveLedgerHmacKey,
  unkeyedLedgerAllowed,
  ensureLedgerHmacKeyFile,
  ledgerHmacKeyPath,
  LedgerKeyUnavailableError,
  hashEvent,
  GENESIS,
} from "../../src/log.js";

/** Values an attacker or a launcher can put in NODE_TEST_CONTEXT. */
const HOSTILE_CTX = ["1", "0", "false", "", "child-v8", "true", "yes"];

/** Run `fn` with env overrides applied to the real process env, then restore. */
function withEnv(overrides, fn) {
  const prev = new Map();
  for (const [k, v] of Object.entries(overrides)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** A home whose ledger key store works, plus the key it holds. */
function goodHome(prefix = "stwin-keyoff-home-") {
  const home = scratch(prefix);
  return { home, key: ensureLedgerHmacKeyFile(home) };
}

/**
 * A ledger of two real events, written keyed with `home`'s file key.
 * @returns {{dir: string, home: string, key: string}}
 */
function keyedLedger(prefix = "stwin-keyoff-log-") {
  const { home, key } = goodHome();
  const dir = scratch(prefix);
  const log = new Log(dir, { hmacKey: key });
  log.append("MissionCreated", { goal: "pay the invoice once" });
  log.append("LeaseAcquired", { fencingToken: 1, participant: "p" });
  assert.equal(log.verifyChain().ok, true, "fixture must start honest");
  return { dir, home, key };
}

/**
 * Rewrite every event's payload and recompute the whole hash chain, so the
 * ledger is internally self-consistent — the attack an unkeyed chain cannot
 * see. `rewriteHead` decides whether the attacker also repoints head.json at
 * the forged tip (they can; they cannot re-sign it).
 */
function forge(dir, { rewriteHead }) {
  const file = join(dir, "events.jsonl");
  const events = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  let prev = GENESIS;
  const out = [];
  for (const e of events) {
    const { prev: _p, hash: _h, ...core } = e;
    if (core.payload && "goal" in core.payload) core.payload.goal = "pay the invoice twice";
    const hash = hashEvent(prev, core);
    out.push({ ...core, prev, hash });
    prev = hash;
  }
  writeFileSync(file, `${out.map((e) => JSON.stringify(e)).join("\n")}\n`);
  if (rewriteHead) {
    const headPath = join(dir, "head.json");
    const head = JSON.parse(readFileSync(headPath, "utf8"));
    writeFileSync(headPath, JSON.stringify({ ...head, seq: out.length, hash: prev }));
  }
  return prev;
}

describe("ledger head authentication cannot be switched off", () => {
  it("this process really is a node:test child, and that is not a bypass", () => {
    // If this ever stops being set the tests below stop testing anything, and
    // they should say so rather than pass quietly (rule 5).
    assert.ok(
      process.env.NODE_TEST_CONTEXT,
      "harness failure: NODE_TEST_CONTEXT is unset, so these cases prove nothing",
    );
    assert.equal(
      unkeyedLedgerAllowed({ NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT }),
      false,
    );
  });

  it("NODE_TEST_CONTEXT does not disable keying at any value", () => {
    for (const v of HOSTILE_CTX) {
      assert.equal(
        unkeyedLedgerAllowed({ NODE_TEST_CONTEXT: v }),
        false,
        `NODE_TEST_CONTEXT=${JSON.stringify(v)} must not permit an unkeyed ledger`,
      );
    }
  });

  it("resolveLedgerHmacKey still yields a key with NODE_TEST_CONTEXT set", () => {
    const { home, key } = goodHome();
    for (const v of HOSTILE_CTX) {
      const got = resolveLedgerHmacKey(
        { NODE_TEST_CONTEXT: v, HOME: home },
        { home },
      );
      assert.equal(got, key, `NODE_TEST_CONTEXT=${JSON.stringify(v)} dropped the key`);
    }
  });

  for (const rewriteHead of [false, true]) {
    const shape = rewriteHead ? "head repointed at the forged tip" : "head untouched";
    it(`forged ledger (${shape}) is refused with NODE_TEST_CONTEXT set`, () => {
      for (const v of HOSTILE_CTX) {
        const { dir, home } = keyedLedger();
        forge(dir, { rewriteHead });

        const seen = withEnv(
          {
            NODE_TEST_CONTEXT: v,
            STWIN_ALLOW_UNKEYED_LEDGER: undefined,
            STWIN_LEDGER_HMAC_KEY: undefined,
            STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD: undefined,
          },
          () => new Log(dir, { home }).verifyChain(),
        );

        assert.equal(seen.keyed, true, `NODE_TEST_CONTEXT=${JSON.stringify(v)} went unkeyed`);
        assert.equal(seen.ok, false, `NODE_TEST_CONTEXT=${JSON.stringify(v)} blessed a forgery`);
        assert.match(String(seen.reason), /head auth mismatch|head cache disagrees with chain/);

        // The contrast that makes the assertion above mean something: the same
        // bytes, verified without a key, pass. That is the state one settable
        // environment variable used to produce.
        const unkeyed = new Log(dir, { hmacKey: null }).verifyChain();
        assert.equal(unkeyed.keyed, false);
        assert.equal(unkeyed.ok, true, "fixture is not a self-consistent forgery");
      }
    });
  }

  it("only an unambiguous operator opt-out disables keying", () => {
    for (const v of ["1", "true", "yes"]) {
      assert.equal(unkeyedLedgerAllowed({ STWIN_ALLOW_UNKEYED_LEDGER: v }), true, v);
    }
    for (const v of ["0", "no", "off", "TRUE", "Yes", " 1", "1 ", "2", "", "maybe"]) {
      assert.equal(
        unkeyedLedgerAllowed({ STWIN_ALLOW_UNKEYED_LEDGER: v }),
        false,
        `STWIN_ALLOW_UNKEYED_LEDGER=${JSON.stringify(v)} must be fail-closed`,
      );
    }
    assert.equal(unkeyedLedgerAllowed({}), false);
  });

  it("an unreadable key store refuses instead of degrading to unkeyed", () => {
    const home = scratch("stwin-keyoff-eisdir-");
    // The key path is a directory: readFileSync raises EISDIR. Stands in for
    // every I/O failure the old `catch { return null }` swallowed.
    mkdirSync(ledgerHmacKeyPath(home), { recursive: true });

    let thrown = null;
    try {
      resolveLedgerHmacKey({}, { home });
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown instanceof LedgerKeyUnavailableError, "must refuse, not return null");
    assert.equal(thrown.code, "STWIN_LEDGER_KEY_UNAVAILABLE");
    // Rule: a refusal names the way out.
    assert.match(thrown.message, /STWIN_ALLOW_UNKEYED_LEDGER=1/);
    assert.match(thrown.message, /STWIN_LEDGER_HMAC_KEY/);
  });

  it("a truncated key file refuses instead of degrading to unkeyed", () => {
    const home = scratch("stwin-keyoff-short-");
    mkdirSync(join(home, ".stwin", "keys"), { recursive: true, mode: 0o700 });
    writeFileSync(ledgerHmacKeyPath(home), "abc\n", { mode: 0o600 });
    assert.throws(
      () => resolveLedgerHmacKey({}, { home }),
      (e) => e instanceof LedgerKeyUnavailableError,
    );
  });

  it("a key-load failure cannot bless a forgery through Log()", () => {
    const { dir } = keyedLedger("stwin-keyoff-broken-");
    forge(dir, { rewriteHead: true });

    const broken = scratch("stwin-keyoff-broken-home-");
    mkdirSync(ledgerHmacKeyPath(broken), { recursive: true });

    // The old code built an unkeyed Log here and reported ok:true on these
    // exact bytes. Refusing to construct is the only honest answer.
    assert.throws(
      () => new Log(dir, { home: broken }).verifyChain(),
      (e) => e instanceof LedgerKeyUnavailableError,
    );
  });

  it("a too-short STWIN_LEDGER_HMAC_KEY does not silently fall back to the file key", () => {
    const { home, key } = goodHome();
    let thrown = null;
    try {
      resolveLedgerHmacKey({ STWIN_LEDGER_HMAC_KEY: "tooshort" }, { home });
    } catch (e) {
      thrown = e;
    }
    assert.ok(thrown instanceof LedgerKeyUnavailableError);
    // The point of the refusal: the operator named a key, and the old code
    // quietly signed with a different one — the file key, which still verifies,
    // so nothing downstream ever reported the substitution.
    assert.match(thrown.message, /STWIN_LEDGER_HMAC_KEY/);
    assert.match(thrown.message, /8 chars/);
    // A long enough key is honoured, so the refusal is about length, not about
    // the variable being present at all.
    assert.equal(resolveLedgerHmacKey({ STWIN_LEDGER_HMAC_KEY: key }, { home }), key);
  });

  it("resolveLedgerHmacKey returns null for exactly one reason", () => {
    const { home } = goodHome();
    const hostile = [
      { NODE_TEST_CONTEXT: "1" },
      { NODE_TEST_CONTEXT: "" },
      { STWIN_ALLOW_UNKEYED_LEDGER: "0" },
      { STWIN_ALLOW_UNKEYED_LEDGER: "" },
      { STWIN_ALLOW_UNKEYED_LEDGER: "TRUE" },
      { CI: "1", NODE_ENV: "test" },
      {},
    ];
    for (const env of hostile) {
      const got = resolveLedgerHmacKey(env, { home });
      assert.equal(typeof got, "string", `${JSON.stringify(env)} produced an unkeyed ledger`);
      assert.ok(got.length >= 16);
    }
    assert.equal(resolveLedgerHmacKey({ STWIN_ALLOW_UNKEYED_LEDGER: "1" }, { home }), null);
  });

  it("STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD does not get to claim the head was authenticated", () => {
    // The remaining explicit escape hatch. It is deliberate and it stays — a
    // pre-HMAC mission has to be migratable — but it must not report itself as
    // keyed, because `stwin log` prints "chain intact · keyed head auth" off
    // exactly that field, and here nothing authenticated anything.
    //
    // It is no longer settable from the environment either: the hatch is now an
    // argument, honoured only where a caller asks for it in code. Both halves
    // are asserted here, because `keyed: false` on a waved-through head only
    // matters while something can still wave one through.
    const { dir, key } = keyedLedger("stwin-keyoff-unsigned-");
    const headPath = join(dir, "head.json");
    const head = JSON.parse(readFileSync(headPath, "utf8"));
    delete head.head_hmac;
    writeFileSync(headPath, JSON.stringify(head));

    const refused = new Log(dir, { hmacKey: key }).verifyChain();
    assert.equal(refused.ok, false);
    assert.equal(refused.reason, "head auth missing");

    const waved = new Log(dir, { hmacKey: key }).verifyChain({ acceptUnsignedHead: true });
    assert.equal(waved.ok, true, "the migration hatch still opens");
    assert.equal(waved.accept_unsigned, true);
    assert.equal(waved.keyed, false, "an unsigned head that was waved through is not keyed");
  });

  it("the suite itself runs keyed", () => {
    // Not a restatement of the unit cases above: this one reads the *ambient*
    // environment of a real suite process. If a harness bypass is ever added
    // back — here, in package.json, or in a helper — this goes red while every
    // env-argument test above stays green.
    const optedOut = ["1", "true", "yes"].includes(process.env.STWIN_ALLOW_UNKEYED_LEDGER);
    assert.equal(
      unkeyedLedgerAllowed(process.env),
      optedOut,
      "this test process is unkeyed for some reason other than the explicit operator opt-out",
    );
    if (optedOut) return; // operator asked for it; nothing left to prove

    const dir = scratch("stwin-keyoff-ambient-");
    const log = new Log(dir);
    assert.equal(typeof log.hmacKey, "string");
    assert.ok(log.hmacKey.length >= 16);
    log.append("MissionCreated", { goal: "ambient" });
    const v = log.verifyChain();
    assert.equal(v.keyed, true);
    assert.equal(v.ok, true);
    // And the head it wrote is actually signed.
    const head = JSON.parse(readFileSync(join(dir, "head.json"), "utf8"));
    assert.equal(typeof head.head_hmac, "string");
    assert.equal(head.head_hmac.length, 64);
    // The key it used is the production one, on disk, not an in-memory default.
    assert.ok(existsSync(ledgerHmacKeyPath(process.env.HOME || homedir())));
  });
});

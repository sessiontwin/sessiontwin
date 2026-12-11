// The migration hatch is an argument, not an ambient variable.
//
// THE FINDING (G-5 follow-up). `verifyChain()` ended its "the head carries no
// head_hmac" branch with
//
//     if (String(process.env.STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD || "") === "1") {
//       return { ...chain, keyed: false, legacy_head: true, accept_unsigned: true };
//     }
//
// read on EVERY verification, in every process. The variable is honest about
// itself — it reports `keyed: false` — but honesty is not authority: an
// attacker who can rewrite `events.jsonl` can also delete `head_hmac` from
// `head.json`, and then one environment variable turns
// `ok:false, "head auth missing"` into `ok:true` for `status`, `run`, `verify`,
// `complete` and every other command that funnels through `openLog()`. Anything
// that can set an env var — a launcher, a CI step, an `.envrc`, a parent
// process, a shell profile — could switch head authentication off. That is the
// NODE_TEST_CONTEXT defect wearing a different name.
//
// The capability itself is legitimate and stays: a pre-HMAC mission has to be
// migratable, and `upgradeLegacyHead()` is the migration — it holds the key,
// verifies the hash chain, and re-signs the head in the same call. So the hatch
// is now a parameter that only that method passes.
//
// THE DISTINGUISHING OBSERVABLE (rule 4). One ledger, three reads:
//
//                                            pre-fix        post-fix
//   verifyChain(), variable unset            ok:false       ok:false
//   verifyChain(), variable = "1"            ok:TRUE        ok:false      ← here
//   verifyChain({acceptUnsignedHead:true})   ok:true        ok:true
//
// The first and third rows are the contrast that stops the second from being
// vacuous: without them a test that simply broke the hatch entirely would pass
// just as hard, and the migration path would be dead.
//
// Two layers, because the wiring is where this repository fails (rule 6): the
// unit cases below fix `Log`, and the CLI case runs `stwin log` — the command a
// human runs to ask whether the history is sound — with the variable set in the
// spawned environment, and asserts on its exit code and on the sentence it
// prints.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "../helpers/scratch.js";
import { ran } from "../helpers/spawn.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { Log, ensureLedgerHmacKeyFile, hashEvent, GENESIS } from "../../src/log.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "bin", "stwin.js");

/** Exit code for "this ledger failed its own integrity check" (bin/stwin.js). */
const EXIT_FORGED = 8;

/** Values an operator, a launcher or an attacker might put in the variable. */
const HOSTILE = ["1", "true", "yes", "0", ""];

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

/**
 * A real two-event ledger under `<dir>`, signed with `home`'s file key.
 * @param {string} [prefix]
 * @param {string} [sub] subdirectory of the repo the ledger lives in
 */
function ledger(prefix = "stwin-unsigned-", sub = null) {
  const home = scratch(`${prefix}home-`);
  const key = ensureLedgerHmacKeyFile(home);
  const repo = scratch(prefix);
  const dir = sub ? join(repo, sub) : repo;
  if (sub) mkdirSync(dir, { recursive: true });
  const log = new Log(dir, { hmacKey: key });
  log.append("MissionCreated", { goal: "pay the invoice once" });
  log.append("LeaseAcquired", { fencingToken: 1, participant: "p" });
  assert.equal(log.verifyChain().ok, true, "fixture must start honest");
  return { repo, dir, home, key };
}

/** Delete `head_hmac` — the whole attack, and the whole migration shape too. */
function stripHeadMac(dir) {
  const path = join(dir, "head.json");
  const head = JSON.parse(readFileSync(path, "utf8"));
  assert.ok(head.head_hmac, "fixture must have a signed head to strip");
  delete head.head_hmac;
  writeFileSync(path, JSON.stringify(head));
}

/**
 * Rewrite every payload and recompute the whole hash chain, repoint the head at
 * the forged tip, and drop the mac. This is the audit's own forgery: a ledger
 * that is perfectly self-consistent to anything without the key.
 */
function forge(dir) {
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
  const headPath = join(dir, "head.json");
  const head = JSON.parse(readFileSync(headPath, "utf8"));
  delete head.head_hmac;
  writeFileSync(headPath, JSON.stringify({ ...head, seq: out.length, hash: prev }));
}

describe("an unsigned head is not waved through by the environment", () => {
  it("a stripped head_hmac is refused at every value of the variable", () => {
    const { dir, key } = ledger("stwin-unsigned-strip-");
    stripHeadMac(dir);

    for (const v of HOSTILE) {
      const seen = withEnv({ STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD: v }, () =>
        new Log(dir, { hmacKey: key }).verifyChain());
      assert.equal(seen.ok, false,
        `STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD=${JSON.stringify(v)} waved an unsigned head through`);
      assert.equal(seen.reason, "head auth missing");
      assert.equal(seen.keyed, true,
        `STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD=${JSON.stringify(v)} dropped keying`);
    }

    // The contrast that stops the loop above from being vacuous: the same
    // bytes, read by the one caller that is allowed to accept them, still pass
    // — and still say `keyed: false`, because nothing authenticated this head.
    const waved = new Log(dir, { hmacKey: key }).verifyChain({ acceptUnsignedHead: true });
    assert.equal(waved.ok, true, "the hatch was not scoped, it was deleted");
    assert.equal(waved.accept_unsigned, true);
    assert.equal(waved.keyed, false);
  });

  it("the audit's own forgery stays refused with the variable set", () => {
    // Not a restatement of the case above: there the chain was honest and only
    // the mac was gone. Here every event was rewritten and the head repointed
    // at the forged tip, which is what an attacker who owns the file actually
    // does — and it is the shape the variable used to bless.
    const { dir, key } = ledger("stwin-unsigned-forge-");
    forge(dir);

    const seen = withEnv({ STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD: "1" }, () =>
      new Log(dir, { hmacKey: key }).verifyChain());
    assert.equal(seen.ok, false, "one environment variable blessed a forgery");
    assert.equal(seen.keyed, true);

    // The fixture is a real forgery, not a broken file: without a key these
    // exact bytes verify clean. That is what the variable used to produce.
    const unkeyed = new Log(dir, { hmacKey: null }).verifyChain();
    assert.equal(unkeyed.ok, true, "fixture is not a self-consistent forgery");
    assert.equal(unkeyed.keyed, false);
  });

  it("the legacy upgrade still works, and needs no variable to do it", () => {
    const { dir, key } = ledger("stwin-unsigned-upgrade-");
    stripHeadMac(dir);

    const before = withEnv({ STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD: undefined }, () =>
      new Log(dir, { hmacKey: key }).verifyChain());
    assert.equal(before.ok, false, "nothing to upgrade — the fixture is already signed");

    const up = withEnv({ STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD: undefined }, () =>
      new Log(dir, { hmacKey: key }).upgradeLegacyHead());
    assert.equal(up.ok, true, `the migration path broke: ${up.reason}`);
    assert.equal(up.upgraded, true);

    // Upgraded means SIGNED, not merely tolerated: it verifies with the key,
    // and it verifies as keyed.
    const after = new Log(dir, { hmacKey: key }).verifyChain();
    assert.equal(after.ok, true);
    assert.equal(after.keyed, true);
    assert.notEqual(after.accept_unsigned, true);
  });

  it("upgrading one ledger does not make the process accept another", () => {
    // `upgradeLegacyHead()` used to set STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD on the
    // live process env for the duration of its own verify. A process-wide
    // switch is a process-wide switch however briefly it is held — and a
    // `finally` that restores it is one thrown exception away from not.
    const a = ledger("stwin-unsigned-a-");
    const b = ledger("stwin-unsigned-b-");
    stripHeadMac(a.dir);
    stripHeadMac(b.dir);

    const envBefore = process.env.STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD;
    assert.equal(new Log(a.dir, { hmacKey: a.key }).upgradeLegacyHead().ok, true);

    assert.equal(process.env.STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD, envBefore,
      "the upgrade changed an accept-unsigned switch in the process environment");
    const other = new Log(b.dir, { hmacKey: b.key }).verifyChain();
    assert.equal(other.ok, false, "a second ledger was accepted on the first one's migration");
    assert.equal(other.reason, "head auth missing");
  });

  it("`stwin log` refuses a stripped head with the variable set in its environment", () => {
    // Rule 6 — the layer the defect lives at is also the CLI, because the fix
    // is only worth what the front door does with it. This is the command a
    // human runs to ask whether the history is sound; pre-fix it printed
    // `chain intact but UNKEYED` and exited 0 over a head nothing had signed.
    const { repo, dir, home } = ledger("stwin-unsigned-cli-", ".stwin");

    const env = scrubbedStwinEnv({
      STWIN_REPO: repo,
      HOME: home,
      STWIN_KEY_HOME: scratch("stwin-unsigned-cli-keys-"),
      NO_COLOR: "1",
      STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD: "1",
    });
    const run = () => ran("node", [CLI, "log"], { cwd: repo, encoding: "utf8", env }, "stwin log");

    // The healthy half first, so the refusal below is a contrast and not just
    // an assertion that the command is broken for some other reason.
    const sound = run();
    assert.equal(sound.status, 0, `a signed ledger must read clean:\n${sound.stdout}${sound.stderr}`);
    assert.match(sound.stdout, /chain intact · keyed head auth/);

    stripHeadMac(dir);

    const r = run();
    assert.equal(r.status, EXIT_FORGED,
      `expected exit ${EXIT_FORGED} on an unsigned head, got ${r.status}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /CHAIN BROKEN/);
    assert.doesNotMatch(r.stdout, /chain intact/,
      "the variable made `stwin log` call an unauthenticated head intact");
  });
});

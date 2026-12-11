/**
 * AN OVERSIZE EVENT IS REFUSED BEFORE IT IS WRITTEN.
 *
 * `Log.append()` wrote and fsynced an event and only then checked that it had
 * landed, by reading the last `LEDGER_TAIL_WINDOW` (64 KB) bytes back through
 * `tailEvent()`. A record larger than that window comes back as `null`, which
 * `append()` read as "another writer appended inside this one's lock" and threw
 * `LedgerCorrupt` — after the bytes were already on disk and before `head.json`
 * was moved. The ledger then held an event its head did not describe, every
 * later command saw a head that disagreed with the chain, and the mission read
 * as forged for good: `stwin status` exited 8 on every call.
 *
 * The record that did it was ordinary: one Bash heredoc copied into
 * `target.command` of an `EffectProposed`. One large shell command, and a
 * customer's governed mission was gone, with the hook treating the failed
 * status as ungoverned.
 *
 * Now the line is serialised before the file is opened, and a line over the
 * record ceiling is refused with a distinct `EventTooLarge` naming the type,
 * the size and the limit. Nothing is written: the ledger bytes and `head.json`
 * are unchanged, the next small append succeeds, and the chain verifies.
 *
 * `target.command` is NOT truncated anywhere to make it fit: exact-set
 * `shell.run` envelopes match the full command string, so a shortened command
 * would match an envelope the real one does not.
 *
 * Second half: the post-write landed check no longer throws when `tailEvent()`
 * returns `null` for a record within bounds; it falls back to a full read, as
 * `assertIntact()` already does, and still refuses a genuinely foreign head.
 *
 * Asserted in-process, keyed and unkeyed, and through the real CLI
 * (`stwin effect propose` then `stwin status`) in a temp repository with a temp
 * HOME and STWIN_KEY_HOME, keyed and unkeyed.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { scratch } from "./helpers/scratch.js";
import { scrubbedStwinEnv } from "./helpers/env.js";
import * as logmod from "../src/log.js";
import { fold } from "../src/state.js";

const { Log, LEDGER_TAIL_WINDOW } = logmod;
const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "stwin.js");
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");
const BIG = 70 * 1024;

/** A heredoc-shaped command, the way an agent's Bash call carries one. */
const heredoc = (bytes) => {
  const head = "cat > notes.txt <<'EOF'\n";
  const tail = "\nEOF";
  const line = "the quick brown fox jumps over the lazy dog 0123456789\n";
  let body = "";
  while (head.length + body.length + tail.length < bytes) body += line;
  return head + body.slice(0, bytes - head.length - tail.length) + tail;
};

const snapshot = (dir) => ({
  ledger: readFileSync(join(dir, "events.jsonl")),
  head: existsSync(join(dir, "head.json")) ? readFileSync(join(dir, "head.json")) : null,
});

const arms = [
  ["keyed", "a-ledger-hmac-key-for-this-test-0123456789"],
  ["unkeyed", null],
];

describe("an oversize event is refused before it is written", () => {
  for (const [arm, hmacKey] of arms) {
    test(`${arm}: a 70 KB EffectProposed throws EventTooLarge and leaves the ledger and head untouched`, () => {
      const dir = scratch(`stwin-oversize-${arm}-`);
      const home = scratch(`stwin-oversize-${arm}-home-`);
      const log = new Log(dir, { hmacKey, home });
      log.append("MissionCreated", { id: "m", goal: "g" }, "human");
      log.append("EffectProposed", { id: "eff_small", kind: "shell.run", target: { command: "ls" } });
      const before = snapshot(dir);
      assert.ok(before.head, "harness failure — no head.json after two appends");

      const command = heredoc(BIG);
      assert.ok(Buffer.byteLength(command) >= BIG, "harness failure — the command is not 70 KB");

      let err = null;
      try {
        log.append("EffectProposed", { id: "eff_big", kind: "shell.run", target: { command } });
      } catch (e) { err = e; }

      assert.ok(err, "a 70 KB event was appended without complaint");
      assert.equal(typeof logmod.EventTooLarge, "function", "src/log.js does not export EventTooLarge");
      assert.ok(err instanceof logmod.EventTooLarge,
        `an oversize event threw ${err?.name}: ${err?.message} — not EventTooLarge`);
      assert.notEqual(err.name, "LedgerCorrupt", "an oversize event is still reported as corruption");
      assert.equal(err.name, "EventTooLarge");
      assert.match(err.message, /EffectProposed/, `the refusal does not name the event type: ${err.message}`);
      assert.match(err.message, new RegExp(String(err.bytes)), `the refusal does not name the size: ${err.message}`);
      assert.match(err.message, new RegExp(String(err.limit)), `the refusal does not name the limit: ${err.message}`);
      assert.ok(err.bytes > BIG, `err.bytes ${err.bytes} is not the record's size`);
      assert.ok(err.limit <= LEDGER_TAIL_WINDOW, `the limit ${err.limit} exceeds the tail window ${LEDGER_TAIL_WINDOW}`);

      const after = snapshot(dir);
      assert.ok(after.ledger.equals(before.ledger),
        "the refused event reached events.jsonl — an orphaned record with no head");
      assert.ok(!after.ledger.includes(Buffer.from("eff_big")), "the refused event is on disk");
      assert.ok(after.head.equals(before.head), "head.json changed although nothing was appended");

      // The ledger is still a ledger: the next small append lands, the chain
      // verifies, and the fold sees every event that was accepted.
      const next = log.append("EffectProposed", { id: "eff_after", kind: "shell.run", target: { command: "pwd" } });
      assert.equal(next.seq, 3, "the next append did not continue the chain at seq 3");
      const v = log.verifyChain();
      assert.equal(v.ok, true, `the chain does not verify after a refused oversize event: ${JSON.stringify(v)}`);
      const events = log.read();
      assert.deepEqual(events.map((e) => e.payload.id), ["m", "eff_small", "eff_after"]);
      fold(events); // throws on a ledger it cannot fold
      // A fresh reader agrees: nothing about this ledger needs a rebuild.
      const v2 = new Log(dir, { hmacKey, home }).verifyChain();
      assert.equal(v2.ok, true, `a fresh reader rejects the ledger: ${JSON.stringify(v2)}`);
    });

    test(`${arm}: CONTROL — an event just under the ceiling is still written`, () => {
      const dir = scratch(`stwin-oversize-ctl-${arm}-`);
      const home = scratch(`stwin-oversize-ctl-${arm}-home-`);
      const log = new Log(dir, { hmacKey, home });
      log.append("MissionCreated", { id: "m", goal: "g" }, "human");
      // The two existing producers of large records budget their payload at
      // LEDGER_TAIL_WINDOW - 2048 (src/supervise.js, bin/stwin.js MissionCreated).
      // That budget must still fit.
      const command = "x".repeat(LEDGER_TAIL_WINDOW - 2048 - 100);
      const e = log.append("EffectProposed", { id: "eff_edge", kind: "shell.run", target: { command } });
      assert.equal(e.seq, 2);
      assert.equal(log.read().at(-1).payload.target.command, command, "the command was not kept whole");
      assert.equal(log.verifyChain().ok, true);
    });

    test(`${arm}: the landed check falls back to a full read when the tail window cannot settle it`, () => {
      const dir = scratch(`stwin-oversize-fallback-${arm}-`);
      const home = scratch(`stwin-oversize-fallback-${arm}-home-`);
      const log = new Log(dir, { hmacKey, home });
      log.append("MissionCreated", { id: "m", goal: "g" }, "human");

      // Make the tail window undecidable for exactly the post-write check: the
      // first tailEvent() calls of an append are assertIntact and headMeta,
      // the last is the landed check.
      const real = log.tailEvent.bind(log);
      let undecidable = false;
      log.tailEvent = (...a) => (undecidable ? null : real(...a));
      // Flip right before the write: assertIntact + headMeta have run by the
      // time the record is stamped, and the stamp comes from this.now().
      const realNow = log.now;
      log.now = () => { undecidable = true; return realNow(); };

      const e = log.append("EffectProposed", { id: "eff_ok", kind: "shell.run", target: { command: "ls" } });
      undecidable = false;
      log.now = realNow;
      assert.equal(e.seq, 2);
      assert.equal(log.verifyChain().ok, true, "the head was not moved after a fallback landed check");

      // And the fallback is still a check: a foreign record at the end is refused.
      // Another writer's line lands after this writer's write and before its
      // landed check — appended raw, because a second Log would wait on the
      // lock this one holds — and the tail window again cannot settle it.
      let intruded = false;
      log.tailEvent = (...a) => {
        if (!undecidable) return real(...a);
        if (!intruded) {
          intruded = true;
          appendFileSync(log.file, JSON.stringify({
            seq: 3, ts: realNow(), actor: "runtime", type: "EffectProposed",
            payload: { id: "eff_intruder" }, prev: e.hash, hash: "f".repeat(64),
          }) + "\n");
        }
        return null;
      };
      log.now = () => { undecidable = true; return realNow(); };
      assert.throws(
        () => log.append("EffectProposed", { id: "eff_late", kind: "file.read", target: { path: "y" } }),
        (err) => err.name === "LedgerCorrupt",
        "the fallback landed check accepted a head this writer did not write");
    });
  }
});

describe("the CLI refuses an oversize shell command by name and the mission survives", () => {
  for (const [arm, unkeyed] of [["keyed", false], ["unkeyed", true]]) {
    test(`${arm}: stwin effect propose with a 70 KB shell.run exits non-zero, and stwin status exits 0`, () => {
      const dir = scratch(`stwin-oversize-cli-${arm}-`);
      const home = scratch(`stwin-oversize-cli-${arm}-home-`);
      const keys = scratch(`stwin-oversize-cli-${arm}-keys-`);
      const g = (...a) => {
        const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
        assert.equal(r.status, 0, `harness failure — git ${a.join(" ")}: ${r.stderr}`);
      };
      g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
      g("config", "commit.gpgsign", "false");
      writeFileSync(join(dir, "contract.json"), JSON.stringify({
        version: 1, constraints: [], invariants: [], outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3,
      }));
      writeFileSync(join(dir, "stwin.policy.json"),
        JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
      g("add", "-A"); g("commit", "-q", "-m", "init");
      const env = scrubbedStwinEnv({
        HOME: home, STWIN_KEY_HOME: keys, STWIN_REPO: dir, NO_COLOR: "1",
        STWIN_ALLOW_UNKEYED_LEDGER: unkeyed ? "1" : "0",
        MORNING_HOME: join(home, ".morning"),
      });
      if (!unkeyed) delete env.STWIN_LEDGER_HMAC_KEY;
      const cli = (...args) => spawnSync(process.execPath, [CLI, ...args],
        { cwd: dir, encoding: "utf8", env, maxBuffer: 16 * 1024 * 1024 });
      const must = (what, ...args) => {
        const r = cli(...args);
        assert.equal(r.status, 0, `harness failure — ${what} exited ${r.status}\n${plain(r.stdout)}\n${plain(r.stderr)}`);
        return r;
      };
      must("stwin start", "start", "make done.txt");
      must("stwin status (before)", "status");
      const ledger = join(dir, ".stwin", "events.jsonl");
      const headFile = join(dir, ".stwin", "head.json");
      assert.ok(existsSync(ledger), `harness failure — no ledger at ${ledger}`);
      const before = { ledger: readFileSync(ledger), head: readFileSync(headFile) };

      const r = cli("effect", "propose", JSON.stringify({
        kind: "shell.run", target: { command: heredoc(BIG) }, idempotencyKey: "big-heredoc",
      }));
      const out = plain(r.stdout) + plain(r.stderr);
      assert.notEqual(r.status, 0, `an oversize shell.run was accepted:\n${out.slice(0, 2000)}`);
      assert.notEqual(r.status, 8, `the oversize propose reported the ledger as forged:\n${out.slice(0, 2000)}`);
      assert.match(out, /EventTooLarge/, `the refusal is not named:\n${out.slice(0, 2000)}`);
      assert.doesNotMatch(out, /LedgerCorrupt|another writer appended/,
        `the oversize propose blamed a concurrent writer:\n${out.slice(0, 2000)}`);

      const after = { ledger: readFileSync(ledger), head: readFileSync(headFile) };
      assert.ok(after.ledger.equals(before.ledger), "the refused effect left bytes in events.jsonl");
      assert.ok(after.head.equals(before.head), "the refused effect moved head.json");

      const s = cli("status");
      assert.equal(s.status, 0,
        `stwin status after a refused oversize propose exited ${s.status} (8 = forged):\n` +
        `${plain(s.stdout)}\n${plain(s.stderr)}`);
      // CONTROL: the mission still takes an ordinary effect.
      // No policy rule matches it, so it queues for a human (exit 4) — which is
      // the ledger accepting it, not refusing it.
      const small = cli("effect", "propose",
        JSON.stringify({ kind: "file.write", target: { path: "done.txt" }, idempotencyKey: "done-1" }));
      assert.ok([0, 4].includes(small.status),
        `CONTROL: an ordinary effect after the refusal exited ${small.status}\n${plain(small.stdout)}\n${plain(small.stderr)}`);
      assert.ok(readFileSync(ledger).length > after.ledger.length, "CONTROL: the ordinary effect did not reach the ledger");
      must("stwin status (after)", "status");
    });
  }
});

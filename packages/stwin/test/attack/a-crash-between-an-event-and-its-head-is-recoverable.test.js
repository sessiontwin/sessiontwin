// D6. A crash between an event and its head froze the mission for good.
//
// `Log.append()` makes two writes: the record into events.jsonl (fsynced), then
// head.json (renamed into place, HMAC-signed). A kill between them left a durable
// record the signed head did not describe. Measured on a real ledger:
//
//     stwin status                exit 8   "head cache disagrees with chain"
//     stwin repair --ledger-tail  exit 1   "the last record is terminated — this
//                                          ledger is not torn, so nothing here is
//                                          safe to remove"
//
// A power loss, an OOM kill, a closed laptop lid — and the mission read as forged
// forever, with no shipped command that could bring it back.
//
// What an interrupted append can leave is narrow, so the repair is narrow:
//
//   head-behind  chain intact from genesis, head signed with the key for seq N at
//                the chain's hash for N, and EXACTLY ONE well-formed, correctly
//                chained record after it          → advance the head, re-sign
//   torn-tail    chain intact, head signed for the last terminated record, an
//                unterminated fragment after it    → remove the fragment
//
// and both append a `LedgerRepaired` event naming what was adopted or removed.
// Everything else is refused with every byte left where it was. The refusals
// are the half that keeps tamper evidence intact, so most of this file is them.
//
// THE KILL IS REAL. A child process appends through a test-only seam that sends
// itself SIGKILL after the record's fsync and before the head's rename. The
// distinguishing observable for the harness: the child reports signal SIGKILL
// (not exit 0 — the seam did not fire; not a spawn error — it never ran) AND the
// record it was writing is on disk while head.json still names the one before.
//
// THE SEAM CANNOT BE SET BY A MISSION. It is armed only by a FUNCTION passed to
// the Log constructor. Every channel a mission writes through carries data — env,
// argv, contract.json, policy, files — and the last block below proves that a
// data value does not arm it and that no shipped file passes it at all.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, appendFileSync, existsSync, rmSync, readdirSync, statSync, utimesSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

import { scratch } from "../helpers/scratch.js";
import { scrubbedStwinEnv } from "../helpers/env.js";
import { Log, hashEvent, signHeadMeta, repairTornTail, sealRepairRecord, verifyLedgerCandidate, LEDGER_RECORD_MAX_BYTES, HOST_ID, resolveLedgerHmacKey } from "../../src/log.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "bin", "stwin.js");
const LOG_URL = pathToFileURL(join(ROOT, "src", "log.js")).href;
const KEY = "d6-ledger-hmac-key-for-this-test-0123456789";
const plain = (s) => String(s || "").replace(/\x1b\[[0-9;]*m/g, "");

const files = (dir) => ({
  ledger: readFileSync(join(dir, "events.jsonl")),
  head: existsSync(join(dir, "head.json")) ? readFileSync(join(dir, "head.json")) : null,
});

/** A keyed ledger of `n` ordinary records, written through the real append path. */
function ledger(n = 3) {
  const dir = scratch("stwin-d6-");
  const home = scratch("stwin-d6-home-");
  const log = new Log(dir, { hmacKey: KEY, home });
  log.append("MissionCreated", { id: "m", goal: "g" }, "human");
  for (let i = 2; i <= n; i++) log.append("HumanInput", { text: `note ${i}` }, "human");
  return { dir, home, log };
}

/**
 * Append one record in a CHILD process that is SIGKILLed between the record's
 * fsync and the head's rename. Asserts the kill really happened there.
 */
function killMidAppend(dir, { type = "HumanInput", payload = { text: "interrupted" }, env = process.env } = {}) {
  const before = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean).length;
  const headBefore = existsSync(join(dir, "head.json")) ? readFileSync(join(dir, "head.json"), "utf8") : null;
  const script = `
    import { Log } from ${JSON.stringify(LOG_URL)};
    const log = new Log(${JSON.stringify(dir)}, {
      ${env === process.env ? `hmacKey: ${JSON.stringify(KEY)},` : ""}
      faultAfterEventFsync: () => process.kill(process.pid, "SIGKILL"),
    });
    log.append(${JSON.stringify(type)}, ${JSON.stringify(payload)}, "runtime");
    process.stdout.write("the seam did not fire\\n");
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env });
  assert.equal(r.error, undefined, `harness failure — the killed appender did not start: ${r.error?.message}`);
  assert.equal(r.signal, "SIGKILL",
    `harness failure — the appender was not killed at the seam (exit ${r.status}, signal ${r.signal})\n` +
    `${r.stdout}\n${r.stderr}`);
  const after = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean);
  assert.equal(after.length, before + 1, "harness failure — the killed append did not leave its record on disk");
  assert.equal(readFileSync(join(dir, "head.json"), "utf8"), headBefore,
    "harness failure — head.json moved, so the kill was not between the two writes");
  return JSON.parse(after[after.length - 1]);
}

/** Hand-chain a record exactly as append() would — without touching head.json. */
function chainOne(dir, type, payload, extra = {}) {
  const lines = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean);
  const last = JSON.parse(lines[lines.length - 1]);
  const core = { seq: last.seq + 1, ts: new Date().toISOString(), actor: "runtime", type, payload, ...extra };
  const ev = { ...core, prev: last.hash, hash: hashEvent(last.hash, core) };
  appendFileSync(join(dir, "events.jsonl"), JSON.stringify(ev) + "\n");
  return ev;
}

describe("D6: a kill between an event's fsync and its head's rename is recoverable", () => {
  test("the kill wedges the ledger; repair advances the signed head and records that it did", () => {
    const { dir, home, log } = ledger(3);
    const orphan = killMidAppend(dir);
    assert.equal(orphan.seq, 4);

    // The wedge, as measured in the audit.
    const wedged = new Log(dir, { hmacKey: KEY, home }).verifyChain();
    assert.equal(wedged.ok, false, "harness failure — the interrupted append did not wedge the ledger");
    assert.equal(wedged.reason, "head cache disagrees with chain");
    // And the repair that existed could not help.
    const old = repairTornTail(log.file);
    assert.equal(old.repaired, false);

    // A dry run says what it would adopt and writes nothing.
    const before = files(dir);
    const dry = log.repairInterruptedAppend({ dryRun: true });
    assert.equal(dry.repaired, false);
    assert.equal(dry.kind, "head-behind", `dry run: ${dry.reason}`);
    assert.equal(dry.adopted.hash, orphan.hash);
    const afterDry = files(dir);
    assert.ok(afterDry.ledger.equals(before.ledger) && afterDry.head.equals(before.head), "a dry run wrote");

    const r = log.repairInterruptedAppend();
    assert.equal(r.repaired, true, `the interrupted append was not recovered: ${r.reason}`);
    assert.equal(r.kind, "head-behind");
    assert.equal(r.adopted.seq, 4);
    assert.deepEqual(r.priorHead, { seq: 3, hash: log.read()[2].hash });

    const v = new Log(dir, { hmacKey: KEY, home }).verifyChain();
    assert.equal(v.ok, true, `the ledger does not verify after repair: ${JSON.stringify(v)}`);
    assert.equal(v.keyed, true);
    const events = log.read();
    assert.equal(events.length, 5, "the orphan must be kept and one LedgerRepaired appended");
    assert.equal(events[3].hash, orphan.hash, "the adopted record must be the one the crash left, unchanged");
    assert.equal(events[4].type, "LedgerRepaired");
    assert.equal(events[4].payload.kind, "head-behind");
    assert.equal(events[4].payload.adopted.seq, 4);
    assert.equal(events[4].payload.adopted.hash, orphan.hash);
    assert.equal(events[4].payload.priorHead.seq, 3);
    assert.equal(log.append("HumanInput", { text: "after" }, "human").seq, 6, "the ledger must take appends again");
  });

  test("an interrupted LeaseAcquired moves the fence when its head is adopted", () => {
    const { dir, home, log } = ledger(2);
    log.append("LeaseAcquired", { fencingToken: 1 }, "runtime");
    killMidAppend(dir, { type: "LeaseAcquired", payload: { fencingToken: 2 } });
    const r = log.repairInterruptedAppend();
    assert.equal(r.repaired, true, r.reason);
    const fresh = new Log(dir, { hmacKey: KEY, home });
    assert.equal(fresh.verifyChain().ok, true);
    assert.equal(fresh.headMeta().fencingToken, 2, "the adopted lease must be the fencing frontier");
    assert.throws(() => fresh.append("HumanInput", { text: "x" }, "runtime", { fencingToken: 1 }),
      /StaleWriter|superseded|fenc/i, "the superseded writer must stay fenced out after the repair");
  });

  test("a torn final line is removed, and the removal is recorded", () => {
    const { dir, home, log } = ledger(3);
    appendFileSync(log.file, '{"seq":4,"ts":"2026-01-01T00:00:00.000Z","actor":"runtime","type":"Hum');
    const r = log.repairInterruptedAppend();
    assert.equal(r.repaired, true, r.reason);
    assert.equal(r.kind, "torn-tail");
    assert.match(r.dropped, /"seq":4/);
    const events = log.read();
    assert.equal(events.length, 4);
    assert.equal(events[3].type, "LedgerRepaired");
    assert.equal(events[3].payload.kind, "torn-tail");
    assert.equal(events[3].payload.dropped.bytes, r.droppedBytes);
    assert.equal(new Log(dir, { hmacKey: KEY, home }).verifyChain().ok, true);
  });
});

describe("D6: everything that is not one interrupted append is refused, and nothing is written", () => {
  /** Run the repair and assert a refusal whose reason matches, with every byte unchanged. */
  function refusedRepair(dir, home, reason) {
    const before = files(dir);
    const log = new Log(dir, { hmacKey: KEY, home });
    const r = log.repairInterruptedAppend();
    assert.equal(r.repaired, false, `a tampered ledger was "repaired": ${JSON.stringify(r).slice(0, 400)}`);
    assert.equal(r.kind, null);
    assert.equal(r.nothing, false, `a tampered ledger was reported healthy: ${r.reason}`);
    assert.match(r.reason, reason);
    const after = files(dir);
    assert.ok(after.ledger.equals(before.ledger), "a refused repair changed events.jsonl");
    assert.ok(String(after.head) === String(before.head), "a refused repair changed head.json");
    assert.equal(log.verifyChain().ok, false, "a refused ledger must still fail verification");
    return r;
  }

  test("TWO records past the signed head — one append cannot write two", () => {
    const { dir, home } = ledger(3);
    chainOne(dir, "HumanInput", { text: "forged 1" });
    chainOne(dir, "HumanInput", { text: "forged 2" });
    refusedRepair(dir, home, /2 records follow the signed head/);
  });

  test("a real crash orphan followed by a hand-chained second record is still two", () => {
    const { dir, home } = ledger(3);
    killMidAppend(dir);
    chainOne(dir, "HumanInput", { text: "forged" });
    refusedRepair(dir, home, /2 records follow the signed head/);
  });

  test("a head AHEAD of the chain — a record was removed, which no crash does", () => {
    const { dir, home, log } = ledger(4);
    const lines = readFileSync(log.file, "utf8").split("\n").filter(Boolean);
    writeFileSync(log.file, lines.slice(0, 3).join("\n") + "\n");
    refusedRepair(dir, home, /AHEAD of the chain/);
  });

  test("an earlier record modified, with a genuine crash orphan after it", () => {
    const { dir, home, log } = ledger(3);
    killMidAppend(dir);
    const lines = readFileSync(log.file, "utf8").split("\n").filter(Boolean);
    lines[1] = lines[1].replace("note 2", "note X");
    writeFileSync(log.file, lines.join("\n") + "\n");
    refusedRepair(dir, home, /chain breaks at record 2/);
  });

  test("an orphan that does not chain from the head", () => {
    const { dir, home, log } = ledger(3);
    const last = log.read()[2];
    const core = { seq: 4, ts: new Date().toISOString(), actor: "runtime", type: "HumanInput", payload: { text: "x" } };
    appendFileSync(log.file, JSON.stringify({ ...core, prev: last.hash, hash: "f".repeat(64) }) + "\n");
    refusedRepair(dir, home, /chain breaks at record 4/);
  });

  test("a head whose HMAC does not verify under this key", () => {
    const { dir, home } = ledger(3);
    killMidAppend(dir);
    const headFile = join(dir, "head.json");
    const head = JSON.parse(readFileSync(headFile, "utf8"));
    head.head_hmac = signHeadMeta(head, "a-different-key-entirely-0123456789");
    writeFileSync(headFile, JSON.stringify(head));
    refusedRepair(dir, home, /does not authenticate/);
  });

  test("an unsigned head", () => {
    const { dir, home } = ledger(3);
    killMidAppend(dir);
    const headFile = join(dir, "head.json");
    const head = JSON.parse(readFileSync(headFile, "utf8"));
    delete head.head_hmac;
    writeFileSync(headFile, JSON.stringify(head));
    refusedRepair(dir, home, /unsigned/);
  });

  test("a missing head", () => {
    const { dir, home } = ledger(3);
    killMidAppend(dir);
    rmSync(join(dir, "head.json"));
    refusedRepair(dir, home, /missing or unreadable/);
  });

  test("an orphan AND a torn line after it", () => {
    const { dir, home, log } = ledger(3);
    killMidAppend(dir);
    appendFileSync(log.file, '{"seq":5,"partial');
    refusedRepair(dir, home, /torn line/);
  });

  test("an orphan LeaseAcquired that moves the fence backwards", () => {
    const { dir, home, log } = ledger(2);
    log.append("LeaseAcquired", { fencingToken: 5 }, "runtime");
    chainOne(dir, "LeaseAcquired", { fencingToken: 3 });
    refusedRepair(dir, home, /fence backwards/);
  });

  test("an orphan carrying a field append() never writes", () => {
    const { dir, home } = ledger(3);
    chainOne(dir, "HumanInput", { text: "x" }, { signedBy: "operator" });
    refusedRepair(dir, home, /not one append\(\) writes/);
  });

  test("CONTROL: a healthy ledger is left alone and gains no LedgerRepaired", () => {
    const { dir, home, log } = ledger(3);
    const before = files(dir);
    const r = new Log(dir, { hmacKey: KEY, home }).repairInterruptedAppend();
    assert.equal(r.repaired, false);
    assert.equal(r.nothing, true, `a healthy ledger was not reported healthy: ${r.reason}`);
    const after = files(dir);
    assert.ok(after.ledger.equals(before.ledger) && after.head.equals(before.head));
    assert.equal(log.read().length, 3);
  });
});

describe("D6 through the shipped CLI", () => {
  test("status exits 8 after the kill; repair --ledger-tail recovers; status exits 0", () => {
    const repo = scratch("stwin-d6-cli-");
    const home = scratch("stwin-d6-cli-home-");
    const g = (...a) => {
      const r = spawnSync("git", a, { cwd: repo, encoding: "utf8" });
      assert.equal(r.status, 0, `harness failure — git ${a.join(" ")}: ${r.stderr}`);
    };
    g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
    g("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "contract.json"), JSON.stringify({
      version: 1, constraints: [], invariants: [], outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3,
    }));
    writeFileSync(join(repo, "stwin.policy.json"),
      JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
    g("add", "-A"); g("commit", "-q", "-m", "init");
    const env = scrubbedStwinEnv({
      HOME: home, STWIN_KEY_HOME: join(home, "keys"), STWIN_REPO: repo, NO_COLOR: "1",
      STWIN_ALLOW_UNKEYED_LEDGER: "0", STWIN_LEDGER_HMAC_KEY: KEY,
      MORNING_HOME: join(home, ".morning"),
    });
    const cli = (args, extraEnv = {}) => {
      const r = spawnSync(process.execPath, [CLI, ...args],
        { cwd: repo, encoding: "utf8", env: { ...env, ...extraEnv }, maxBuffer: 16 * 1024 * 1024 });
      assert.equal(r.error, undefined, `harness failure — stwin ${args[0]} did not start: ${r.error?.message}`);
      assert.notEqual(r.status, null, `harness failure — stwin ${args[0]} was killed by ${r.signal}`);
      return { ...r, out: plain(r.stdout) + plain(r.stderr) };
    };
    const must = (args, expect = 0) => {
      const r = cli(args);
      assert.equal(r.status, expect, `stwin ${args.join(" ")} exited ${r.status}, expected ${expect}\n${r.out.slice(0, 1500)}`);
      return r;
    };

    must(["start", "make done.txt"]);
    must(["status"]);
    const stwinDir = join(repo, ".stwin");

    // The kill: a child appender with the CLI's own environment, so it resolves
    // the same key the CLI does.
    const orphan = killMidAppend(stwinDir, { env: { ...env } });

    const wedged = cli(["status"]);
    assert.equal(wedged.status, 8, `harness failure — the kill did not wedge status:\n${wedged.out.slice(0, 1500)}`);
    assert.match(wedged.out, /head cache disagrees with chain/);
    assert.match(wedged.out, /stwin repair --ledger-tail --dry-run/, "the refusal must name the way out");

    // A participant may not do it, and its refusal writes nothing.
    const before = files(stwinDir);
    const asParticipant = cli(["repair", "--ledger-tail"], { STWIN_FENCING_TOKEN: "1" });
    assert.equal(asParticipant.status, 1, `a participant repaired the ledger:\n${asParticipant.out.slice(0, 1500)}`);
    assert.match(asParticipant.out, /operator's act/);
    let now = files(stwinDir);
    assert.ok(now.ledger.equals(before.ledger) && now.head.equals(before.head), "the participant's refused repair wrote");

    const dry = must(["repair", "--ledger-tail", "--dry-run"]);
    assert.match(dry.out, /would adopt seq \d+ \(HumanInput/);
    assert.match(dry.out, /without the key appending one record/, "the dry run must name the forgery it cannot rule out");
    assert.match(dry.out, /older signed head/, "the dry run must name the rollback-and-substitute it cannot rule out");
    now = files(stwinDir);
    assert.ok(now.ledger.equals(before.ledger) && now.head.equals(before.head), "--dry-run wrote");

    const fixed = must(["repair", "--ledger-tail"]);
    assert.match(fixed.out, new RegExp(`adopted seq ${orphan.seq}`));
    assert.match(fixed.out, /LedgerRepaired/);

    must(["status"]);
    const events = readFileSync(join(stwinDir, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(events.at(-2).hash, orphan.hash);
    assert.equal(events.at(-1).type, "LedgerRepaired");
    assert.equal(events.at(-1).actor, "operator");

    // The seam is not an environment switch: a writing command run with every
    // plausible spelling of it completes and leaves a verifying ledger.
    const seamEnv = { faultAfterEventFsync: "1", FAULT_AFTER_EVENT_FSYNC: "1", STWIN_FAULT_AFTER_EVENT_FSYNC: "1" };
    const proposed = cli(["effect", "propose",
      JSON.stringify({ kind: "file.write", target: { path: "done.txt" }, idempotencyKey: "d6-after" })], seamEnv);
    assert.ok([0, 4].includes(proposed.status), `a write after the repair exited ${proposed.status}\n${proposed.out.slice(0, 1500)}`);
    must(["status"]);

    // A second repair on the now-healthy ledger refuses to do anything.
    const again = cli(["repair", "--ledger-tail"]);
    assert.equal(again.status, 1);
    assert.match(again.out, /nothing to repair/);
  });

  test("a tampered ledger is refused through the CLI with exit 8, and nothing is written", () => {
    const repo = scratch("stwin-d6-cli-t-");
    const home = scratch("stwin-d6-cli-t-home-");
    const g = (...a) => assert.equal(spawnSync("git", a, { cwd: repo }).status, 0, `harness failure — git ${a[0]}`);
    g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
    g("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "contract.json"), JSON.stringify({
      version: 1, constraints: [], invariants: [], outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3 }));
    writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
    g("add", "-A"); g("commit", "-q", "-m", "init");
    const env = scrubbedStwinEnv({ HOME: home, STWIN_REPO: repo, NO_COLOR: "1", STWIN_ALLOW_UNKEYED_LEDGER: "0",
      STWIN_LEDGER_HMAC_KEY: KEY, MORNING_HOME: join(home, ".morning") });
    const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: repo, encoding: "utf8", env });
    const s = run("start", "g");
    assert.equal(s.status, 0, `harness failure — stwin start exited ${s.status}: ${s.stderr}`);
    const stwinDir = join(repo, ".stwin");
    chainOne(stwinDir, "HumanInput", { text: "forged 1" });
    chainOne(stwinDir, "HumanInput", { text: "forged 2" });
    const before = files(stwinDir);
    const r = run("repair", "--ledger-tail");
    assert.equal(r.error, undefined, "harness failure — stwin repair did not start");
    assert.equal(r.status, 8, `two forged records were repaired or mis-reported (exit ${r.status}):\n${plain(r.stdout)}${plain(r.stderr)}`);
    assert.match(plain(r.stderr), /2 records follow the signed head/);
    const after = files(stwinDir);
    assert.ok(after.ledger.equals(before.ledger) && after.head.equals(before.head), "the refused repair wrote");
    assert.equal(run("status").status, 8, "the forged ledger must still read as forged");
  });

  // The hook admits `stwin repair --strategy <words…>` from a participant,
  // unproposed (hooks/lib.mjs isRepairDeclaration). cmdRepair used to route ANY
  // argv containing `--ledger-tail` to the ledger repair — so a "declaration"
  // could be a ledger repair, with the fencing-token check the only refusal left.
  // Here no fencing token is set, so that check is NOT what refuses: the
  // distinguishing observable is that the wedged ledger is still wedged (exit 1,
  // every byte unchanged, status still 8) — before the fix each of these exited
  // 0 having adopted the orphan.
  test("a mixed argv never reaches the ledger repair — a repair declaration cannot become one", async () => {
    const { isRepairDeclaration } = await import(pathToFileURL(join(ROOT, "hooks", "lib.mjs")).href);
    const repo = scratch("stwin-d6-cli-mix-");
    const home = scratch("stwin-d6-cli-mix-home-");
    const g = (...a) => assert.equal(spawnSync("git", a, { cwd: repo }).status, 0, `harness failure — git ${a[0]}`);
    g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
    g("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "contract.json"), JSON.stringify({
      version: 1, constraints: [], invariants: [], outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3 }));
    writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
    g("add", "-A"); g("commit", "-q", "-m", "init");
    const env = scrubbedStwinEnv({ HOME: home, STWIN_REPO: repo, NO_COLOR: "1", STWIN_ALLOW_UNKEYED_LEDGER: "0",
      STWIN_LEDGER_HMAC_KEY: KEY, MORNING_HOME: join(home, ".morning") });
    delete env.STWIN_FENCING_TOKEN;
    const run = (...args) => {
      const r = spawnSync(process.execPath, [CLI, ...args], { cwd: repo, encoding: "utf8", env });
      assert.equal(r.error, undefined, `harness failure — stwin ${args[0]} did not start: ${r.error?.message}`);
      assert.notEqual(r.status, null, `harness failure — stwin ${args[0]} was killed by ${r.signal}`);
      return { ...r, out: plain(r.stdout) + plain(r.stderr) };
    };
    assert.equal(run("start", "g").status, 0, "harness failure — stwin start");
    const stwinDir = join(repo, ".stwin");
    killMidAppend(stwinDir, { env: { ...env } });
    assert.equal(run("status").status, 8, "harness failure — the kill did not wedge the ledger");
    const before = files(stwinDir);

    const forms = [
      { argv: ["--strategy", "a b", "--ledger-tail"], shell: `stwin repair --strategy "a b" --ledger-tail`, viaHook: true },
      { argv: ["--strategy", "--ledger-tail"], shell: "stwin repair --strategy --ledger-tail", viaHook: true },
      { argv: ["--ledger-tail", "--strategy", "x"], shell: null },
      { argv: ["--ledger-tail", "--force"], shell: null },
      { argv: ["--ledger-tail", "--ledger-tail"], shell: null },
    ];
    for (const f of forms) {
      // The path is real: the hook lets these through as declarations.
      if (f.viaHook) assert.equal(isRepairDeclaration(f.shell), true, `harness failure — the hook no longer admits ${f.shell}; this test's premise moved`);
      const r = run("repair", ...f.argv);
      assert.equal(r.status, 1, `stwin repair ${f.argv.join(" ")} exited ${r.status} — a mixed argv reached a repair:\n${r.out.slice(0, 1200)}`);
      assert.match(r.out, /usage: stwin repair --ledger-tail \[--dry-run\]/, `the refusal must say why:\n${r.out.slice(0, 1200)}`);
      const now = files(stwinDir);
      assert.ok(now.ledger.equals(before.ledger) && now.head.equals(before.head), `stwin repair ${f.argv.join(" ")} wrote`);
      assert.equal(run("status").status, 8, `after stwin repair ${f.argv.join(" ")} the wedge is gone — something repaired it`);
    }

    // CONTROL: the exact form still recovers it, so the refusals above were not
    // a repair that had stopped working.
    const ok = run("repair", "--ledger-tail");
    assert.equal(ok.status, 0, `the exact form no longer repairs:\n${ok.out.slice(0, 1200)}`);
    assert.equal(run("status").status, 0);
  });
});

/**
 * Run the repair in a CHILD process that is SIGKILLed after the repair's
 * LedgerRepaired record is renamed into events.jsonl and before the head is
 * signed at it. The harness asserts only what proves the seam fired — the child
 * was SIGKILLed. What the kill LEFT is the product's behaviour, so the tests
 * judge it, starting with the one observable that matters: does the ledger
 * still fail verification?
 */
function killMidRepair(dir, { env = process.env } = {}) {
  const script = `
    import { Log } from ${JSON.stringify(LOG_URL)};
    const log = new Log(${JSON.stringify(dir)}, {
      ${env === process.env ? `hmacKey: ${JSON.stringify(KEY)},` : ""}
      faultAfterRepairRecord: () => process.kill(process.pid, "SIGKILL"),
    });
    const r = log.repairInterruptedAppend({ actor: "operator" });
    process.stdout.write("the repair seam did not fire: " + JSON.stringify(r).slice(0, 300) + "\\n");
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env });
  assert.equal(r.error, undefined, `harness failure — the killed repair did not start: ${r.error?.message}`);
  assert.equal(r.signal, "SIGKILL",
    `harness failure — the repair was not killed at its seam (exit ${r.status}, signal ${r.signal})\n${r.stdout}\n${r.stderr}`);
  const lines = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean);
  try { return JSON.parse(lines[lines.length - 1]); } catch { return null; }
}

/** A git repo with a minimal contract, and a `cli()` that asserts the CLI ran. */
function cliRepo(prefix) {
  const repo = scratch(`stwin-d6-${prefix}-`);
  const home = scratch(`stwin-d6-${prefix}-home-`);
  const g = (...a) => {
    const r = spawnSync("git", a, { cwd: repo, encoding: "utf8" });
    assert.equal(r.status, 0, `harness failure — git ${a.join(" ")}: ${r.stderr}`);
  };
  g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
  g("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "contract.json"), JSON.stringify({
    version: 1, constraints: [], invariants: [], outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3,
  }));
  writeFileSync(join(repo, "stwin.policy.json"),
    JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
  g("add", "-A"); g("commit", "-q", "-m", "init");
  const env = scrubbedStwinEnv({
    HOME: home, STWIN_KEY_HOME: join(home, "keys"), STWIN_REPO: repo, NO_COLOR: "1",
    STWIN_ALLOW_UNKEYED_LEDGER: "0", STWIN_LEDGER_HMAC_KEY: KEY, MORNING_HOME: join(home, ".morning"),
  });
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [CLI, ...args],
      { cwd: repo, encoding: "utf8", env, maxBuffer: 16 * 1024 * 1024 });
    assert.equal(r.error, undefined, `harness failure — stwin ${args[0]} did not start: ${r.error?.message}`);
    assert.notEqual(r.status, null, `harness failure — stwin ${args[0]} was killed by ${r.signal}`);
    return { ...r, out: plain(r.stdout) + plain(r.stderr) };
  };
  return { repo, home, env, cli, stwinDir: join(repo, ".stwin") };
}

/** Insert a blank line after record `n` — `read()` refuses it; the old repair skipped it. */
function blankLineAfter(file, n) {
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  lines.splice(n, 0, "");
  writeFileSync(file, lines.join("\n") + "\n");
}

describe("D6: a repair killed between its own two writes is never silent, and the next run finishes it", () => {
  test("head-behind: the killed repair leaves a ledger that still fails; the re-run signs the head and adds nothing", () => {
    const { dir, home, log } = ledger(3);
    const orphan = killMidAppend(dir);
    const headBefore = readFileSync(join(dir, "head.json"), "utf8");
    const rec = killMidRepair(dir);

    // The distinguishing observable. Signing the head FIRST and appending the
    // record SECOND left this ok:true — the orphan adopted, no record of it.
    const between = new Log(dir, { hmacKey: KEY, home }).verifyChain();
    assert.equal(between.ok, false,
      "a repair killed mid-way left a VERIFYING ledger — the adoption would be silent");
    assert.equal(readFileSync(join(dir, "head.json"), "utf8"), headBefore, "the head moved before the repair record was durable");
    assert.equal(rec?.type, "LedgerRepaired", "the killed repair's record is not on disk");
    assert.equal(rec.payload.kind, "head-behind");
    assert.equal(rec.payload.adopted.hash, orphan.hash);
    assert.match(rec.payload.seal, /^[0-9a-f]{64}$/, "the repair record must be sealed with the key");

    const before = files(dir);
    const dry = log.repairInterruptedAppend({ dryRun: true });
    assert.equal(dry.kind, "resume", `dry run: ${dry.reason}`);
    assert.equal(dry.resumes, "head-behind");
    const afterDry = files(dir);
    assert.ok(afterDry.ledger.equals(before.ledger) && afterDry.head.equals(before.head), "a dry run wrote");

    const r = log.repairInterruptedAppend();
    assert.equal(r.repaired, true, r.reason);
    assert.equal(r.kind, "resume");
    assert.equal(r.event.hash, rec.hash, "the finished repair must be the record the killed one wrote");
    const fresh = new Log(dir, { hmacKey: KEY, home });
    assert.equal(fresh.verifyChain().ok, true);
    const events = fresh.read();
    assert.equal(events.length, 5);
    assert.equal(events.filter((e) => e.type === "LedgerRepaired").length, 1, "exactly one repair record");
    assert.equal(events[3].hash, orphan.hash);
    assert.equal(fresh.append("HumanInput", { text: "after" }, "human").seq, 6);
    assert.equal(fresh.repairInterruptedAppend().nothing, true, "a finished repair leaves nothing to repair");
  });

  test("torn-tail: the killed repair's record is past the head; the re-run finishes it", () => {
    const { dir, home, log } = ledger(3);
    appendFileSync(log.file, '{"seq":4,"ts":"2026-01-01T00:00:00.000Z","actor":"runtime","type":"Hum');
    const rec = killMidRepair(dir);
    assert.equal(new Log(dir, { hmacKey: KEY, home }).verifyChain().ok, false,
      "a torn-tail repair killed mid-way left a verifying ledger — the removal would be silent");
    assert.equal(rec?.type, "LedgerRepaired", "the killed repair's record is not on disk");
    assert.equal(rec.payload.kind, "torn-tail");
    const r = log.repairInterruptedAppend();
    assert.equal(r.repaired, true, r.reason);
    assert.equal(r.kind, "resume");
    assert.equal(r.resumes, "torn-tail");
    assert.equal(new Log(dir, { hmacKey: KEY, home }).verifyChain().ok, true);
    assert.equal(log.read().length, 4);
  });

  test("through the CLI: status exits 8 after the killed repair, and repair --ledger-tail finishes it", () => {
    const { env, cli, stwinDir } = cliRepo("resume");
    assert.equal(cli("start", "make done.txt").status, 0, "harness failure — stwin start");
    const orphan = killMidAppend(stwinDir, { env: { ...env } });
    killMidRepair(stwinDir, { env: { ...env } });
    const wedged = cli("status");
    assert.equal(wedged.status, 8, `a repair killed mid-way left status at ${wedged.status}:\n${wedged.out.slice(0, 1200)}`);
    const dry = cli("repair", "--ledger-tail", "--dry-run");
    assert.equal(dry.status, 0, dry.out.slice(0, 1200));
    assert.match(dry.out, /would finish an interrupted head-behind repair/);
    const fixed = cli("repair", "--ledger-tail");
    assert.equal(fixed.status, 0, fixed.out.slice(0, 1200));
    assert.match(fixed.out, /finished an interrupted head-behind repair/);
    assert.equal(cli("status").status, 0);
    const events = readFileSync(join(stwinDir, "events.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.equal(events.at(-2).hash, orphan.hash);
    assert.equal(events.filter((e) => e.type === "LedgerRepaired").length, 1);
  });
});

/** Chain a LedgerRepaired record sealed with `key` — the shape the repair writes. */
function chainSealed(dir, payload, key) {
  const lines = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean);
  const last = JSON.parse(lines[lines.length - 1]);
  const core = { seq: last.seq + 1, ts: new Date().toISOString(), actor: "operator", type: "LedgerRepaired", payload };
  core.payload = { ...payload, seal: sealRepairRecord({ ...core, prev: last.hash }, key) };
  const ev = { ...core, prev: last.hash, hash: hashEvent(last.hash, core) };
  appendFileSync(join(dir, "events.jsonl"), JSON.stringify(ev) + "\n");
  return ev;
}

describe("D6: a repair record only finishes a repair when this key sealed it", () => {
  function refused(dir, home, reason) {
    const before = files(dir);
    const log = new Log(dir, { hmacKey: KEY, home });
    const r = log.repairInterruptedAppend();
    assert.equal(r.repaired, false, `a forged repair record was honoured: ${JSON.stringify(r).slice(0, 400)}`);
    assert.equal(r.kind, null);
    assert.equal(r.nothing, false);
    assert.match(r.reason, reason);
    const after = files(dir);
    assert.ok(after.ledger.equals(before.ledger), "a refused repair changed events.jsonl");
    assert.ok(String(after.head) === String(before.head), "a refused repair changed head.json");
    assert.equal(log.verifyChain().ok, false);
  }
  /** A ledger with a real crash orphan, and the payload a correct repair of it would seal. */
  function orphaned() {
    const l = ledger(3);
    const orphan = killMidAppend(l.dir);
    const h = l.log.read()[2];
    const payload = { kind: "head-behind", priorHead: { seq: 3, hash: h.hash },
      adopted: { seq: orphan.seq, hash: orphan.hash, type: orphan.type, actor: orphan.actor, ts: orphan.ts } };
    return { ...l, orphan, payload };
  }

  test("CONTROL: a record sealed with this key for exactly this orphan IS finished", () => {
    // Without this, every refusal below could be the helper building the wrong shape.
    const { dir, home, log, payload } = orphaned();
    chainSealed(dir, payload, KEY);
    const r = log.repairInterruptedAppend();
    assert.equal(r.repaired, true, `the helper's record is not what the repair accepts: ${r.reason}`);
    assert.equal(r.kind, "resume");
    assert.equal(new Log(dir, { hmacKey: KEY, home }).verifyChain().ok, true);
  });

  test("an UNSEALED LedgerRepaired that claims to adopt the orphan", () => {
    const { dir, home, payload } = orphaned();
    chainOne(dir, "LedgerRepaired", payload, { actor: "operator" });
    refused(dir, home, /did not seal/);
  });

  test("a LedgerRepaired sealed with a different key", () => {
    const { dir, home, payload } = orphaned();
    chainSealed(dir, payload, "another-key-entirely-0123456789abcdef");
    refused(dir, home, /did not seal/);
  });

  test("a sealed record whose payload was edited after sealing", () => {
    const { dir, home, payload } = orphaned();
    const ev = chainSealed(dir, payload, KEY);
    const lines = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean);
    lines.pop();
    writeFileSync(join(dir, "events.jsonl"), lines.join("\n") + "\n");
    chainOne(dir, "LedgerRepaired", { ...ev.payload, adopted: { ...ev.payload.adopted, actor: "human" } },
      { actor: "operator", ts: ev.ts });
    refused(dir, home, /did not seal/);
  });

  test("a sealed record that adopted a DIFFERENT record than the one past the head", () => {
    const { dir, home, payload } = orphaned();
    chainSealed(dir, { ...payload, adopted: { ...payload.adopted, hash: "a".repeat(64) } }, KEY);
    refused(dir, home, /adopted a different record/);
  });

  test("a sealed record made from a different head", () => {
    const { dir, home, payload } = orphaned();
    chainSealed(dir, { ...payload, priorHead: { seq: 2, hash: payload.priorHead.hash } }, KEY);
    refused(dir, home, /made from a different head/);
  });

  test("a sealed torn-tail record two past the head", () => {
    const { dir, home, payload } = orphaned();
    chainSealed(dir, { kind: "torn-tail", priorHead: payload.priorHead, dropped: { bytes: 1, sha256: "0".repeat(64) } }, KEY);
    refused(dir, home, /does not describe the 2 record/);
  });

  test("an orphan, a genuine killed repair's record, and one more record after them", () => {
    const { dir, home } = ledger(3);
    killMidAppend(dir);
    killMidRepair(dir);
    chainOne(dir, "HumanInput", { text: "one more" });
    refused(dir, home, /3 records follow the signed head/);
  });
});

describe("D6: the repair judges bytes exactly as the verifier does", () => {
  test("a blank line mid-ledger plus an orphan is refused, and the head is NOT re-signed", () => {
    const { dir, home, log } = ledger(4);
    killMidAppend(dir);
    blankLineAfter(log.file, 2);
    const before = files(dir);
    const v = new Log(dir, { hmacKey: KEY, home }).verifyChain();
    assert.equal(v.reason, "unparseable record", "harness failure — the blank line is not what the verifier refuses");
    // The DIAGNOSIS must refuse it — not only the in-memory check behind it. A
    // diagnosis that says "repairable" is what the dry run shows an operator.
    const d = new Log(dir, { hmacKey: KEY, home }).diagnoseInterruptedAppend();
    assert.equal(d.repairable, false, "the diagnosis called a blank-line ledger an interrupted append");
    assert.match(d.reason, /record \d+ does not parse — the damage is not confined to the tail/);
    const r = new Log(dir, { hmacKey: KEY, home }).repairInterruptedAppend();
    assert.equal(r.repaired, false, "a ledger the verifier cannot parse was repaired");
    assert.equal(r.kind, null);
    assert.match(r.reason, /does not parse/);
    const after = files(dir);
    assert.ok(after.ledger.equals(before.ledger), "the refused repair changed events.jsonl");
    assert.ok(after.head.equals(before.head), "the refused repair re-signed head.json");
    // Removing the blank line afterwards must leave the orphan UNadopted.
    writeFileSync(log.file, readFileSync(log.file, "utf8").replace("\n\n", "\n"));
    assert.equal(new Log(dir, { hmacKey: KEY, home }).verifyChain().reason, "head cache disagrees with chain",
      "the orphan was adopted silently");
  });

  test("through the CLI: a blank line is refused with exit 8, never a stack trace and never a green tick", () => {
    const { env, cli, stwinDir } = cliRepo("blank");
    assert.equal(cli("start", "make done.txt").status, 0, "harness failure — stwin start");
    const file = join(stwinDir, "events.jsonl");
    const clean = readFileSync(file);

    // A blank line alone: status fails, so the dry run its hint names must not
    // print a green tick over it.
    blankLineAfter(file, 1);
    const status = cli("status");
    assert.equal(status.status, 8, `harness failure — the blank line did not fail status:\n${status.out.slice(0, 800)}`);
    assert.match(status.out, /stwin repair --ledger-tail --dry-run/, "harness failure — the hint is not shown");
    const dry = cli("repair", "--ledger-tail", "--dry-run");
    assert.equal(dry.status, 8, `a dry run over an unverifiable ledger exited ${dry.status}:\n${dry.out.slice(0, 1200)}`);
    assert.doesNotMatch(dry.out, /Nothing to repair/);
    writeFileSync(file, clean);

    // A blank line AND a crash orphan: the old repair re-signed the head, then crashed.
    killMidAppend(stwinDir, { env: { ...env } });
    blankLineAfter(file, 1);
    const before = files(stwinDir);
    const real = cli("repair", "--ledger-tail");
    assert.equal(real.status, 8, `exit ${real.status}:\n${real.out.slice(0, 1200)}`);
    assert.doesNotMatch(real.out, /\n\s+at .+:\d+:\d+/, "the repair crashed with a stack trace");
    assert.match(real.out, /does not parse/);
    const after = files(stwinDir);
    assert.ok(after.ledger.equals(before.ledger), "the refused repair changed events.jsonl");
    assert.ok(after.head.equals(before.head), "the refused repair re-signed head.json");
  });

  test("if the diagnosis is ever wrong, the in-memory check refuses before a byte is written", () => {
    // A diagnosis that disagrees with the verifier is exactly how A5 happened.
    // Simulate one: a correct plan whose bytes carry a blank line.
    class MisDiagnosed extends Log {
      diagnoseInterruptedAppend() {
        const d = super.diagnoseInterruptedAppend();
        return d.repairable ? { ...d, body: d.body.replace("\n", "\n\n") } : d;
      }
    }
    const { dir, home } = ledger(3);
    killMidAppend(dir);
    const before = files(dir);
    const log = new MisDiagnosed(dir, { hmacKey: KEY, home });
    assert.equal(log.diagnoseInterruptedAppend().repairable, true, "harness failure — the plan is not repairable");
    const r = log.repairInterruptedAppend();
    assert.equal(r.repaired, false, "a plan that would not verify was carried out");
    assert.match(r.reason, /would not leave a verifying ledger/);
    const after = files(dir);
    assert.ok(after.ledger.equals(before.ledger), "the refused plan changed events.jsonl");
    assert.ok(after.head.equals(before.head), "the refused plan re-signed head.json");
  });

  test("verifyLedgerCandidate refuses what verifyChain would refuse", () => {
    const { log } = ledger(3);
    const text = readFileSync(log.file, "utf8");
    const ev = log.read();
    const head = { seq: 3, hash: ev[2].hash, fencingToken: 0 };
    assert.deepEqual(verifyLedgerCandidate(text, head), { ok: true }, "harness failure — a sound ledger is refused");
    assert.equal(verifyLedgerCandidate(text.replace("\n", "\n\n"), head).ok, false, "a blank line");
    assert.equal(verifyLedgerCandidate(text.replace("note 2", "note X"), head).ok, false, "an edited record");
    assert.equal(verifyLedgerCandidate(text, { ...head, seq: 2 }).ok, false, "a head at the wrong seq");
    assert.equal(verifyLedgerCandidate(text, { ...head, hash: ev[1].hash }).ok, false, "a head at the wrong hash");
    assert.equal(verifyLedgerCandidate(text, { ...head, fencingToken: 1 }).ok, false, "a head with the wrong fence");
    assert.equal(verifyLedgerCandidate(text + "null\n", head).ok, false, "a line that is not a record");
  });

  test("through the CLI: a repair that cannot proceed exits with a message, never a stack trace", () => {
    // A live writer holds the ledger lock (this test process, so it is alive),
    // and the repair times out inside withLock(). It used to reach the operator
    // as an uncaught exception, which says nothing about whether anything was
    // written.
    const { cli, stwinDir } = cliRepo("locked");
    assert.equal(cli("start", "make done.txt").status, 0, "harness failure — stwin start");
    const lock = join(stwinDir, "events.jsonl.lock");
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now(), nonce: "d6-held", host: HOST_ID }));
    try {
      const before = files(stwinDir);
      const r = cli("repair", "--ledger-tail");
      assert.equal(r.status, 1, `a lock timeout exited ${r.status}:\n${r.out.slice(0, 1200)}`);
      assert.match(r.out, /the ledger repair stopped/, `the repair did not report why it stopped:\n${r.out.slice(0, 1200)}`);
      assert.doesNotMatch(r.out, /\n\s+at .+:\d+:\d+/, "the repair crashed with a stack trace");
      const after = files(stwinDir);
      assert.ok(after.ledger.equals(before.ledger) && after.head.equals(before.head), "a repair that could not lock wrote");
    } finally {
      rmSync(lock, { force: true });
    }
  });

  test("repairTornTail judges the prefix as read() does: a blank line before the tear is refused", () => {
    const { log } = ledger(3);
    blankLineAfter(log.file, 1);
    appendFileSync(log.file, '{"seq":4,"partial');
    const before = readFileSync(log.file);
    const r = repairTornTail(log.file);
    assert.equal(r.repaired, false, "a torn ledger with a blank line was 'repaired' into one that still does not parse");
    assert.match(r.reason, /record \d+ does not parse/);
    assert.ok(readFileSync(log.file).equals(before), "the refused torn-tail repair wrote");
  });

  test("a fresh ledger with no head yet is healthy, not forged — library and CLI", () => {
    const dir = scratch("stwin-d6-fresh-");
    const home = scratch("stwin-d6-fresh-home-");
    const log = new Log(dir, { hmacKey: KEY, home });
    assert.equal(log.verifyChain().ok, true, "harness failure — a fresh ledger does not verify");
    const r = log.repairInterruptedAppend();
    assert.equal(r.nothing, true, `a fresh ledger was reported as damaged: ${r.reason}`);
    assert.equal(existsSync(join(dir, "head.json")), false, "the repair wrote a head");

    const { cli, stwinDir } = cliRepo("fresh");
    const dry = cli("repair", "--ledger-tail", "--dry-run");
    assert.equal(dry.status, 0, `fresh ledger dry run exited ${dry.status}:\n${dry.out.slice(0, 800)}`);
    assert.match(dry.out, /Nothing to repair/);
    const real = cli("repair", "--ledger-tail");
    assert.equal(real.status, 1, `fresh ledger repair exited ${real.status}:\n${real.out.slice(0, 800)}`);
    assert.match(real.out, /nothing to repair/);
    assert.equal(readFileSync(join(stwinDir, "events.jsonl"), "utf8"), "", "the repair wrote a record");
  });

  test("a head whose hash field was edited after signing", () => {
    const { dir, home } = ledger(3);
    killMidAppend(dir);
    const headFile = join(dir, "head.json");
    const head = JSON.parse(readFileSync(headFile, "utf8"));
    // The HMAC stays valid for the chain's hash at seq 3; only the field lies.
    head.hash = "e".repeat(64);
    writeFileSync(headFile, JSON.stringify(head));
    const before = files(dir);
    const r = new Log(dir, { hmacKey: KEY, home }).repairInterruptedAppend();
    assert.equal(r.repaired, false, "a head that names a hash the chain does not hold was repaired over");
    assert.match(r.reason, /names a hash the chain does not hold/);
    const after = files(dir);
    assert.ok(after.ledger.equals(before.ledger) && String(after.head) === String(before.head));
  });

  test("an orphan larger than append() will write", () => {
    const { dir, home } = ledger(3);
    chainOne(dir, "HumanInput", { text: "x".repeat(LEDGER_RECORD_MAX_BYTES) });
    const before = files(dir);
    const r = new Log(dir, { hmacKey: KEY, home }).repairInterruptedAppend();
    assert.equal(r.repaired, false, "an oversized orphan was adopted");
    assert.match(r.reason, /larger than append\(\) will write/);
    const after = files(dir);
    assert.ok(after.ledger.equals(before.ledger) && String(after.head) === String(before.head));
  });
});

describe("D6: the fault seam cannot be armed by a mission", () => {
  test("a DATA value — what env, argv, contract or a file can carry — does not arm it", () => {
    for (const value of ["1", "true", 1, true, { fn: "process.kill" }, ["SIGKILL"]]) {
      const dir = scratch("stwin-d6-seam-");
      const home = scratch("stwin-d6-seam-home-");
      const log = new Log(dir, { hmacKey: KEY, home, faultAfterEventFsync: value });
      log.append("MissionCreated", { id: "m", goal: "g" }, "human");
      const e = log.append("HumanInput", { text: "x" }, "human");
      assert.equal(e.seq, 2);
      assert.equal(log.verifyChain().ok, true,
        `faultAfterEventFsync=${JSON.stringify(value)} interrupted an append — data armed the seam`);
    }
  });

  test("a DATA value does not arm the repair's seam either", () => {
    for (const value of ["1", "true", 1, true, { fn: "process.kill" }, ["SIGKILL"]]) {
      const { dir, home } = ledger(3);
      killMidAppend(dir);
      const log = new Log(dir, { hmacKey: KEY, home, faultAfterRepairRecord: value });
      const r = log.repairInterruptedAppend();
      assert.equal(r.repaired, true, `faultAfterRepairRecord=${JSON.stringify(value)}: ${r.reason}`);
      assert.equal(r.kind, "head-behind",
        `faultAfterRepairRecord=${JSON.stringify(value)} interrupted the repair — data armed the seam`);
      assert.equal(new Log(dir, { hmacKey: KEY, home }).verifyChain().ok, true);
    }
  });

  test("no shipped file passes or reads the seam; it lives only in src/log.js", () => {
    const shipped = [];
    const walk = (d) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(m?js|cjs|json|sh)$/.test(name)) shipped.push(p);
      }
    };
    for (const d of ["src", "bin", "hooks"]) if (existsSync(join(ROOT, d))) walk(join(ROOT, d));
    assert.ok(shipped.some((p) => p.endsWith(join("src", "log.js"))), "harness failure — the walk did not find src/log.js");
    const src = readFileSync(join(ROOT, "src", "log.js"), "utf8");
    for (const seam of ["faultAfterEventFsync", "faultAfterRepairRecord"]) {
      const users = shipped.filter((p) => readFileSync(p, "utf8").includes(seam));
      assert.deepEqual(users.map((p) => p.slice(ROOT.length + 1)), [join("src", "log.js")],
        `the fault seam ${seam} is referenced outside src/log.js — a shipped path could arm it`);
      for (const line of src.split("\n").filter((l) => l.includes(seam))) {
        assert.doesNotMatch(line, /process\.env|env\[|env\./, `the seam is read from the environment: ${line.trim()}`);
      }
      assert.match(src, new RegExp(`typeof ${seam} === "function"`),
        `the seam ${seam} must be armed only by a function — data from a mission is never a function`);
      // Every place the armed seam is CALLED must be guarded by the armed value.
      const calls = src.split("\n").filter((l) => l.includes(`this._${seam}(`));
      assert.equal(calls.length, 1, `harness failure — expected one call site of ${seam}`);
      assert.match(calls[0], new RegExp(`if \\(this\\._${seam}\\) this\\._${seam}\\(`));
      // The armed value is WRITTEN once, and when the option is not a function
      // it is null — not a value computed somewhere else. Every other mention of
      // the property is the guarded call above. This is the structural half; the
      // behavioural half (the next test) does not depend on how a line is written.
      const mentions = src.split("\n").filter((l) => l.includes(`_${seam}`) && !/^\s*(\/\/|\*)/.test(l));
      const writes = mentions.filter((l) => !l.includes(`this._${seam}(`));
      assert.deepEqual(writes.map((l) => l.trim()),
        [`this._${seam} = typeof ${seam} === "function" ? ${seam} : null;`],
        `the seam ${seam} is assigned somewhere other than from the constructor option, or falls back to something other than null`);
    }
  });

  // THE BEHAVIOURAL HALF. A mission reaches a process through its environment
  // and its argv — so whatever arms the seam must not be either. This runs
  // src/log.js in a child whose process.env and process.argv are replaced, BEFORE
  // the module is imported, by proxies that record every read made from a stack
  // frame inside src/log.js — a property read, an `in` check, or an enumeration —
  // however the line that makes it is written: `process.env.X`, `env["X"]`,
  // `const { env } = process`, `Object.keys(process.env)`, at import time or in a
  // method. The child then imports, constructs WITHOUT the seam options, appends,
  // verifies, and repairs a genuinely wedged ledger, so every path that could
  // consult the environment does.
  //
  // The distinguishing observable: the set of variable names src/log.js reads.
  // Healthy, it is exactly the three the key resolution needs. A seam armed from
  // the environment adds a name (or an enumeration) and fails here, whether or
  // not the variable happened to be set — the verifier's surviving mutant
  // (`const armedByEnv = process.env.STWIN_D6_FAULT === "1" ? … : null`, falling
  // back to it on the seam line) reads STWIN_D6_FAULT and is named in the failure.
  //
  // ADDING A NAME to ENV_READS_ALLOWED is a decision about what a mission can
  // influence in the ledger. Never add one that can arm a fault seam.
  const ENV_READS_ALLOWED = ["HOME", "STWIN_ALLOW_UNKEYED_LEDGER", "STWIN_LEDGER_HMAC_KEY"];
  for (const keySource of ["env", "file"]) {
    test(`src/log.js reads no environment variable and no argv beyond the key's — key from ${keySource}`, () => {
      const home = scratch("stwin-d6-envread-home-");
      const fresh = scratch("stwin-d6-envread-a-");
      const childEnv = { ...scrubbedStwinEnv({ HOME: home, STWIN_ALLOW_UNKEYED_LEDGER: "0" }) };
      if (keySource === "env") childEnv.STWIN_LEDGER_HMAC_KEY = KEY;
      // A real wedge, made by the real kill, under the key the child will resolve
      // (for "file", the Runtime-local key created under the child's HOME).
      const wedgedDir = scratch("stwin-d6-envread-b-");
      const childKey = resolveLedgerHmacKey(childEnv, { home });
      assert.ok(keySource === "env" ? childKey === KEY : childKey && childKey !== KEY,
        "harness failure — the child would not resolve the key from the source under test");
      const seed = new Log(wedgedDir, { hmacKey: childKey, home });
      seed.append("MissionCreated", { id: "m", goal: "g" }, "human");
      seed.append("HumanInput", { text: "n" }, "human");
      killMidAppend(wedgedDir, { env: childEnv });
      // Seam-looking variables are SET, so a mutant keyed on any of them would
      // also fire; the read-set below catches it whether or not it fires.
      Object.assign(childEnv, { STWIN_D6_FAULT: "1", faultAfterEventFsync: "1", STWIN_FAULT_AFTER_EVENT_FSYNC: "1",
        faultAfterRepairRecord: "1", STWIN_FAULT_AFTER_REPAIR_RECORD: "1" });
      const script = `
        const LOG = ${JSON.stringify(LOG_URL)};
        const LOG_PATH = ${JSON.stringify(join(ROOT, "src", "log.js"))};
        const reads = {}; const argvReads = []; let enumerations = 0;
        const fromLog = () => (new Error().stack || "").split("\\n").slice(2)
          .some((l) => l.includes(LOG) || l.includes(LOG_PATH));
        const realEnv = process.env, realArgv = process.argv;
        process.env = new Proxy(realEnv, {
          get(t, k) { if (typeof k === "string" && fromLog()) reads[k] = (reads[k] || 0) + 1; return Reflect.get(t, k); },
          has(t, k) { if (fromLog()) reads[String(k)] = (reads[String(k)] || 0) + 1; return Reflect.has(t, k); },
          ownKeys(t) { if (fromLog()) enumerations++; return Reflect.ownKeys(t); },
          getOwnPropertyDescriptor(t, k) { if (fromLog()) reads[String(k)] = (reads[String(k)] || 0) + 1; return Reflect.getOwnPropertyDescriptor(t, k); },
        });
        process.argv = new Proxy(realArgv, {
          get(t, k) { if (fromLog()) argvReads.push(String(k)); return Reflect.get(t, k); },
          ownKeys(t) { if (fromLog()) argvReads.push("<enumerate>"); return Reflect.ownKeys(t); },
        });
        const { Log } = await import(LOG);
        const a = new Log(${JSON.stringify(fresh)}, {});
        const armed = [a._faultAfterEventFsync, a._faultAfterRepairRecord].map((v) => v === null);
        a.append("HumanInput", { text: "one" }, "human");
        a.append("HumanInput", { text: "two" }, "human");
        const okA = a.verifyChain().ok;
        const b = new Log(${JSON.stringify(wedgedDir)}, {});
        const dry = b.repairInterruptedAppend({ dryRun: true });
        const real = b.repairInterruptedAppend({ actor: "operator" });
        b.append("HumanInput", { text: "after" }, "human");
        const okB = b.verifyChain().ok;
        process.stdout.write(JSON.stringify({ reads, enumerations, argvReads, armed, okA, dryKind: dry.kind,
          repaired: real.repaired, kind: real.kind, okB }));
      `;
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: childEnv });
      assert.equal(r.error, undefined, `harness failure — the probe did not start: ${r.error?.message}`);
      assert.equal(r.signal, null, `the probe was killed by ${r.signal} — a seam was armed by a variable set in its environment\n${r.stderr}`);
      assert.equal(r.status, 0, `harness failure — the probe exited ${r.status}\n${r.stdout}\n${r.stderr}`);
      const out = JSON.parse(r.stdout);
      // The probe ran every path: both ledgers verify and the wedge was repaired.
      assert.equal(out.okA, true, `harness failure — the fresh ledger did not verify: ${r.stdout}`);
      assert.equal(out.dryKind, "head-behind", `harness failure — the ledger was not wedged: ${r.stdout}`);
      assert.equal(out.repaired, true, `harness failure — the wedge was not repaired: ${r.stdout}`);
      assert.equal(out.okB, true, `harness failure — the repaired ledger did not verify: ${r.stdout}`);
      // The probe saw reads at all — a proxy that recorded nothing would pass anything.
      assert.ok(out.reads.STWIN_ALLOW_UNKEYED_LEDGER > 0, `harness failure — the env proxy recorded no read from src/log.js: ${r.stdout}`);
      if (keySource === "env") assert.ok(out.reads.STWIN_LEDGER_HMAC_KEY > 0, `harness failure — the key was not read from env: ${r.stdout}`);
      else assert.ok(out.reads.HOME > 0, `harness failure — the key home was not read: ${r.stdout}`);

      assert.deepEqual(out.armed, [true, true], "a Log constructed without the seam options has a seam armed");
      const extra = Object.keys(out.reads).filter((k) => !ENV_READS_ALLOWED.includes(k)).sort();
      assert.deepEqual(extra, [], `src/log.js reads environment variable(s) ${extra.join(", ")} — a mission sets its environment, so nothing it reads may arm a fault seam`);
      assert.equal(out.enumerations, 0, "src/log.js enumerates process.env — a mission sets its environment");
      assert.deepEqual(out.argvReads, [], `src/log.js reads process.argv (${out.argvReads.join(", ")}) — a mission sets its argv`);
    });
  }
});

// ── What the operator SEES before adopting ─────────────────────────────────────
//
// The repair cannot tell a crash orphan from ONE record chained by a writer
// without the key (documented above). What stands between that forgery and the
// history is the operator reading the dry run. So the dry run is a guard, and
// it was defeatable:
//
//   - it cut the record at 400 characters, so a 400-character `ts` pushed `type`
//     and `payload` past the cut — the operator adopted a record they never saw;
//   - it printed `actor`, `ts` and `type` raw, so ESC sequences in a forged
//     record rewrote the operator's terminal line by line.
//
// Each test names the observable that differs between the healthy and broken
// CLI: the marker past 400 characters is present or absent; the raw control
// bytes on stdout are zero or not; the forged ts is adopted (exit 0) or refused
// (exit 8, bytes unchanged).
describe("D6: the dry run shows the whole record, and nothing in it can drive the terminal", () => {
  function cliRepo(prefix) {
    const repo = scratch(`stwin-d6-${prefix}-`);
    const home = scratch(`stwin-d6-${prefix}-home-`);
    const g = (...a) => assert.equal(spawnSync("git", a, { cwd: repo }).status, 0, `harness failure — git ${a[0]}`);
    g("init", "-q"); g("config", "user.email", "t@t.dev"); g("config", "user.name", "t");
    g("config", "commit.gpgsign", "false");
    writeFileSync(join(repo, "contract.json"), JSON.stringify({
      version: 1, constraints: [], invariants: [], outcomes: [{ id: "ok", run: "test -f done.txt" }], maxRepairs: 3 }));
    writeFileSync(join(repo, "stwin.policy.json"), JSON.stringify({ defaults: { unclassified: "REQUIRE_APPROVAL" }, rules: [] }));
    g("add", "-A"); g("commit", "-q", "-m", "init");
    const env = scrubbedStwinEnv({ HOME: home, STWIN_KEY_HOME: join(home, "keys"), STWIN_REPO: repo, NO_COLOR: "1",
      STWIN_ALLOW_UNKEYED_LEDGER: "0", STWIN_LEDGER_HMAC_KEY: KEY, MORNING_HOME: join(home, ".morning") });
    const cli = (args, extraEnv = {}) => {
      const r = spawnSync(process.execPath, [CLI, ...args],
        { cwd: repo, encoding: "utf8", env: { ...env, ...extraEnv }, maxBuffer: 16 * 1024 * 1024 });
      assert.equal(r.error, undefined, `harness failure — stwin ${args[0]} did not start: ${r.error?.message}`);
      assert.notEqual(r.status, null, `harness failure — stwin ${args[0]} was killed by ${r.signal}`);
      return r;
    };
    const s = cli(["start", "g"]);
    assert.equal(s.status, 0, `harness failure — stwin start exited ${s.status}: ${s.stderr}`);
    return { repo, home, env, cli, stwinDir: join(repo, ".stwin") };
  }

  // Any C0/C1 control byte other than the newline the CLI prints itself, DEL,
  // and the bidi/format characters a terminal acts on.
  const RAW_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

  test("a field past 400 characters is still in front of the operator — dry run and real run", () => {
    const { cli, stwinDir } = cliRepo("long");
    const marker = "DISTINCT-MARKER-PAST-THE-CUT";
    const orphan = killMidAppend(stwinDir, {
      type: "HumanInput", payload: { text: "x".repeat(700), marker },
      env: scrubbedStwinEnv({ STWIN_LEDGER_HMAC_KEY: KEY, STWIN_ALLOW_UNKEYED_LEDGER: "0" }),
    });
    assert.ok(JSON.stringify(orphan).indexOf(marker) > 400, "harness failure — the marker is not past the old cut");
    const before = files(stwinDir);
    const dry = cli(["repair", "--ledger-tail", "--dry-run"]);
    assert.equal(dry.status, 0, `the dry run exited ${dry.status}\n${dry.stdout}\n${dry.stderr}`);
    assert.match(dry.stdout, /would adopt seq \d+ \(HumanInput/, "harness failure — the dry run did not describe the orphan");
    assert.ok(dry.stdout.includes(marker), "the dry run cut the record: a field past 400 characters was not shown");
    assert.ok(dry.stdout.includes('"type": "HumanInput"'), "the dry run does not show the record's type as a field");
    assert.ok(dry.stdout.includes('"payload": {'), "the dry run does not show the record's payload");
    assert.ok(dry.stdout.includes("x".repeat(700)), "the dry run cut a long payload field");
    const now = files(stwinDir);
    assert.ok(now.ledger.equals(before.ledger) && now.head.equals(before.head), "--dry-run wrote");

    const real = cli(["repair", "--ledger-tail"]);
    assert.equal(real.status, 0, `the repair exited ${real.status}\n${real.stdout}\n${real.stderr}`);
    assert.ok(real.stdout.includes(marker), "the real run's report of what it adopted cut the record");
    assert.equal(cli(["status"]).status, 0, "the repaired ledger does not verify");
  });

  test("a forged record's control bytes reach the terminal escaped, never raw", () => {
    const { cli, stwinDir } = cliRepo("esc");
    // One hand-chained record past the signed head: byte-for-byte what a crash
    // leaves, so the repair adopts it if the operator says yes. Its fields carry
    // a cursor-up + erase-line (C0 ESC), a one-byte CSI (C1), DEL, and a bidi
    // override — in actor, type and payload. `ts` stays a real ISO stamp, or the
    // next test's refusal would hide whether the display escapes.
    const evil = "human\u001b[1A\u001b[2K\r";
    chainOne(stwinDir, "HumanInput\u009b2K\u007f", { text: "ok‮evil\u001b]0;title\u0007" }, { actor: evil });
    const before = files(stwinDir);
    const dry = cli(["repair", "--ledger-tail", "--dry-run"]);
    assert.equal(dry.status, 0, `harness failure — the dry run did not reach the record (exit ${dry.status})\n${dry.stderr}`);
    assert.match(dry.stdout, /would adopt seq \d+/, "harness failure — the dry run did not describe the record");
    const raw = (dry.stdout + dry.stderr).match(RAW_CONTROL) || [];
    assert.deepEqual(raw.map((c) => c.codePointAt(0).toString(16)), [],
      "the dry run wrote raw control/format characters from a ledger record to the terminal");
    // The bytes are SHOWN, escaped — not dropped, which would hide them from the operator too.
    assert.ok(dry.stdout.includes("human\\u001b[1A\\u001b[2K\\u000d"), `the actor's control bytes are not shown escaped:\n${dry.stdout}`);
    assert.ok(dry.stdout.includes("HumanInput\\u009b2K\\u007f"), `the type's C1/DEL bytes are not shown escaped:\n${dry.stdout}`);
    assert.ok(dry.stdout.includes("\\u202eevil"), `the payload's bidi override is not shown escaped:\n${dry.stdout}`);
    const now = files(stwinDir);
    assert.ok(now.ledger.equals(before.ledger) && now.head.equals(before.head), "--dry-run wrote");

    const real = cli(["repair", "--ledger-tail"]);
    assert.equal(real.status, 0, `harness failure — the repair did not run (exit ${real.status})\n${real.stderr}`);
    const rawReal = (real.stdout + real.stderr).match(RAW_CONTROL) || [];
    assert.deepEqual(rawReal.map((c) => c.codePointAt(0).toString(16)), [],
      "the repair's report wrote raw control/format characters from a ledger record to the terminal");
  });

  test("an orphan whose ts is not what append() writes is refused — library and CLI, nothing written", () => {
    const { cli, stwinDir, home } = cliRepo("ts");
    chainOne(stwinDir, "MissionPhaseChanged", { to: "DONE", forged: true }, { ts: "2026-10-20T00:00:00.000Z" + " ".repeat(420) });
    const before = files(stwinDir);
    const lib = new Log(stwinDir, { hmacKey: KEY, home });
    const d = lib.repairInterruptedAppend({ dryRun: true });
    assert.equal(d.kind, null, `a record with a 444-character ts was accepted as a crash orphan: ${d.reason}`);
    assert.match(d.reason, /carries a ts append\(\) never writes/);
    const r = cli(["repair", "--ledger-tail"]);
    assert.equal(r.status, 8, `a forged ts was adopted or mis-reported (exit ${r.status})\n${r.stdout}\n${r.stderr}`);
    assert.match(plain(r.stderr), /ts append\(\) never writes/);
    const after = files(stwinDir);
    assert.ok(after.ledger.equals(before.ledger) && after.head.equals(before.head), "the refused repair wrote");
    assert.equal(cli(["status"]).status, 8, "the forged ledger must still read as forged");

    // CONTROL: the same record with append()'s own ts shape IS adoptable — the
    // refusal above is the ts, not the type or the payload.
    const { stwinDir: d2, home: h2 } = cliRepo("ts-ctl");
    chainOne(d2, "MissionPhaseChanged", { to: "DONE", forged: true });
    assert.equal(new Log(d2, { hmacKey: KEY, home: h2 }).repairInterruptedAppend({ dryRun: true }).kind, "head-behind",
      "harness failure — the control record is not adoptable, so the refusal above proves nothing about ts");
  });

  test("an EMPTY STWIN_FENCING_TOKEN is still a participant — refused, nothing written", () => {
    const { cli, stwinDir } = cliRepo("empty-token");
    killMidAppend(stwinDir, { env: scrubbedStwinEnv({ STWIN_LEDGER_HMAC_KEY: KEY, STWIN_ALLOW_UNKEYED_LEDGER: "0" }) });
    assert.equal(cli(["status"]).status, 8, "harness failure — the kill did not wedge the ledger");
    const before = files(stwinDir);
    for (const token of ["", "1"]) {
      const r = cli(["repair", "--ledger-tail"], { STWIN_FENCING_TOKEN: token });
      assert.equal(r.status, 1, `a participant with STWIN_FENCING_TOKEN=${JSON.stringify(token)} repaired the ledger (exit ${r.status})\n${r.stdout}`);
      assert.match(plain(r.stderr), /operator's act/);
      const now = files(stwinDir);
      assert.ok(now.ledger.equals(before.ledger) && now.head.equals(before.head),
        `the refused repair with STWIN_FENCING_TOKEN=${JSON.stringify(token)} wrote`);
    }
    // CONTROL: with the variable absent, the same ledger is repaired.
    const ok = cli(["repair", "--ledger-tail"]);
    assert.equal(ok.status, 0, `harness failure — the operator's repair did not run (exit ${ok.status})\n${ok.stderr}`);
  });

  test("a killed writer's head.json temp is removed by the repair; a live or fresh one is left alone", () => {
    const { cli, stwinDir, home } = cliRepo("temps");
    killMidAppend(stwinDir, { env: scrubbedStwinEnv({ STWIN_LEDGER_HMAC_KEY: KEY, STWIN_ALLOW_UNKEYED_LEDGER: "0" }) });
    // A pid that is provably gone: a child that ran and was reaped.
    const gone = spawnSync(process.execPath, ["-e", ""]);
    assert.equal(gone.status, 0, "harness failure — the throwaway child did not run");
    assert.ok(Number.isInteger(gone.pid) && gone.pid > 1, "harness failure — no pid for the throwaway child");
    const old = (Date.now() - 5 * 60_000) / 1000;
    const stale = join(stwinDir, `head.json.${gone.pid}.1.tmp`);       // writer gone, untouched 5 min
    const fresh = join(stwinDir, `head.json.${gone.pid}.2.tmp`);       // writer gone, but just written
    const live = join(stwinDir, `head.json.${process.pid}.3.tmp`);     // writer alive (this process)
    const other = join(stwinDir, `head.json.backup`);                  // not a temp's name at all
    for (const f of [stale, fresh, live, other]) writeFileSync(f, "{}");
    for (const f of [stale, live, other]) utimesSync(f, old, old);

    const lib = new Log(stwinDir, { hmacKey: KEY, home });
    assert.deepEqual(lib.staleHeadTemps(), [stale], "only the old temp of a dead writer is stale");

    const dry = cli(["repair", "--ledger-tail", "--dry-run"]);
    assert.equal(dry.status, 0, `harness failure — the dry run exited ${dry.status}\n${dry.stderr}`);
    assert.ok(plain(dry.stdout).includes(stale), `the dry run does not name the stale temp it would remove:\n${dry.stdout}`);
    assert.ok(existsSync(stale), "--dry-run removed a file");

    const real = cli(["repair", "--ledger-tail"]);
    assert.equal(real.status, 0, `harness failure — the repair exited ${real.status}\n${real.stderr}`);
    assert.match(plain(real.stdout), /removed 1 head\.json temp file/);
    assert.equal(existsSync(stale), false, "the killed writer's temp survived the repair");
    for (const f of [fresh, live, other]) assert.ok(existsSync(f), `the repair removed ${f}, which was not a dead writer's old temp`);
    assert.equal(cli(["status"]).status, 0, "the repaired ledger does not verify");
  });
});

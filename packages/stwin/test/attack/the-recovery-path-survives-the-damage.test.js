// `stwin log` survives the ledger it exists to show you.
//
// `status` refuses a damaged ledger with, verbatim:
//
//     ✗ the ledger failed its integrity check at seq 9 — …
//       read the damage:  stwin log
//
// and `stwin log` — the one command constructed with `tolerateDamage: true`
// precisely so it can open what everything else refuses — then died:
//
//     src/log.js:144
//           catch { throw new LedgerCorrupt(`record ${i+1} does not parse`, i+1); }
//     LedgerCorrupt: the ledger is corrupt: record 7 does not parse
//
// `read()` throws on the first unparseable record, and it was the first thing
// `cmdLog` called — before `verifyChain()` could say a word. So the runtime
// directed the operator to a command that crashed, at the exact moment they
// were trying to find out what had happened to their mission.
//
// A recovery path that cannot survive the thing it recovers from is not a
// recovery path. This is R7's shape twice over: the instruction was decoration,
// and the crash was a refusal nobody could act on.
//
// Fixed in `cmdLog` rather than in `read()`: every other caller SHOULD refuse a
// ledger it cannot parse, and loosening the shared reader for one command would
// quietly loosen it for all of them.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startedMission } from "../helpers/mission.js";
import { scratch } from "../helpers/scratch.js";
import { Log, LedgerCorrupt, parseLedgerText } from "../../src/log.js";

const EXIT_FORGED = 8;

describe("the recovery path survives the damage", () => {
  test("`stwin log` shows a ledger with an unparseable record, and exits nonzero", () => {
    const m = startedMission({ prefix: "stwin-damaged-log-" });
    try {
      appendFileSync(join(m.repo, ".stwin", "events.jsonl"), "this is not json\n");

      const r = m.cli("log");
      const out = r.stdout + r.stderr;

      // R5: it must have actually read the ledger, not died early. A crash also
      // exits nonzero, which is why the content is what is asserted.
      assert.match(out, /MissionCreated/,
        `\`stwin log\` printed no events at all — it never read the ledger:\n${out}`);
      assert.match(out, /UNPARSEABLE/,
        "the record that could not be read is the most important line in the output");
      assert.doesNotMatch(out, /^\s+at .+:\d+:\d+$/m, `a raw stack trace reached the user:\n${out}`);
      assert.doesNotMatch(out, /LedgerCorrupt:/, "the exception class is not an explanation");

      assert.equal(r.status, EXIT_FORGED,
        `a damaged ledger must exit ${EXIT_FORGED}, got ${r.status}`);
    } finally { m.cleanup(); }
  });

  test("the command `status` sends you to is the command that works", () => {
    // The two halves have to agree. `status` naming a command that crashes is
    // worse than naming none, because it costs the operator the time to try it.
    const m = startedMission({ prefix: "stwin-damaged-advice-" });
    try {
      const ledger = join(m.repo, ".stwin", "events.jsonl");
      const lines = readFileSync(ledger, "utf8").trim().split("\n");
      lines[1] = "{ truncated";                      // damage in the middle, not the tail
      writeFileSync(ledger, lines.join("\n") + "\n");

      const status = m.cli("status");
      assert.equal(status.status, EXIT_FORGED, "status must refuse a damaged ledger");
      const advice = (status.stdout + status.stderr).match(/read the damage:\s+stwin (\w+)/);
      assert.ok(advice, `status must tell the operator where to look:\n${status.stdout}${status.stderr}`);

      const r = m.cli(advice[1]);
      assert.doesNotMatch(r.stdout + r.stderr, /^\s+at .+:\d+:\d+$/m,
        `\`stwin ${advice[1]}\` — the command status recommends — crashed:\n${r.stdout}${r.stderr}`);
      assert.match(r.stdout + r.stderr, /UNPARSEABLE/,
        "the recommended command must actually show the damage");
    } finally { m.cleanup(); }
  });

  test("an undamaged ledger is unaffected", () => {
    const m = startedMission({ prefix: "stwin-log-control-" });
    try {
      const r = m.must(["log"], { what: "stwin log" });
      assert.match(r.stdout, /chain intact/, "a healthy ledger must still report intact");
      assert.doesNotMatch(r.stdout, /UNPARSEABLE/, "a healthy ledger has no unreadable records");
    } finally { m.cleanup(); }
  });
});

// Arguments a human types at a shell prompt are input, not exceptions.
//
//     stwin effect propose            SyntaxError: "undefined" is not valid JSON
//     stwin record                    SyntaxError: Unexpected end of JSON input
//                                     — and its usage check ran AFTER the parse,
//                                       so the message it exists to print was
//                                       unreachable
//     stwin start "g" --contract      TypeError [ERR_INVALID_ARG_TYPE]
//     stwin start "g" --envs          TypeError: Cannot read properties of
//                                     undefined (reading 'split')
describe("a typo is answered, not thrown", () => {
  const noStackTrace = (r, what) => {
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 1, `${what} should exit 1, got ${r.status}\n${out}`);
    for (const leak of [/^\s+at .+:\d+:\d+$/m, /\bTypeError\b/, /\bSyntaxError\b/, /node:path/, /node:internal/]) {
      assert.doesNotMatch(out, leak, `${what}: a raw exception reached the user\n${out}`);
    }
  };

  for (const flag of ["--contract", "--policy", "--envs", "--as", "--budget-usd", "--budget-wall", "--budget-irreversible"]) {
    test(`\`start\` refuses ${flag} with no value`, () => {
      const m = startedMission({ prefix: "stwin-dangling-" });
      try {
        const r = m.cli("start", "another goal", flag);
        noStackTrace(r, `start ${flag}`);
        assert.match(r.stdout + r.stderr, new RegExp(`${flag} needs a value`),
          "the refusal must name the flag");
      } finally { m.cleanup(); }
    });
  }

  test("`effect propose` with no argument prints usage, not a JSON error", () => {
    const m = startedMission({ prefix: "stwin-propose-noarg-" });
    try {
      const r = m.cli("effect", "propose");
      noStackTrace(r, "effect propose");
      assert.match(r.stdout + r.stderr, /usage: stwin effect propose/, "it must show how to call it");
    } finally { m.cleanup(); }
  });

  test("`record` with no argument prints its usage — the check used to be unreachable", () => {
    const m = startedMission({ prefix: "stwin-record-noarg-" });
    try {
      const r = m.cli("record");
      noStackTrace(r, "record");
      assert.match(r.stdout + r.stderr, /usage: stwin record/, "the usage check ran after the parse");
    } finally { m.cleanup(); }
  });

  test("`record` with malformed JSON says so, and says how to quote it", () => {
    const m = startedMission({ prefix: "stwin-record-badjson-" });
    try {
      const r = m.cli("record", "decision", "{oops}");
      noStackTrace(r, "record decision {oops}");
      assert.match(r.stdout + r.stderr, /not valid JSON/, "it must name the problem");
    } finally { m.cleanup(); }
  });

  test("a well-formed record still lands in the ledger", () => {
    const m = startedMission({ prefix: "stwin-record-control-" });
    try {
      m.must(["record", "assumption", JSON.stringify({ text: "the API is idempotent" })],
        { what: "stwin record assumption" });
      assert.equal(m.count("AssumptionRecorded"), 1, "a valid record must be appended");
    } finally { m.cleanup(); }
  });
});

// A line that PARSES is not therefore a record.
//
// `parseLedgerText` accepted any JSON value, so the line `null` parsed — and
// every reader then dereferenced it. `walkChain` destructured it, so
// `verifyChain()`, whose contract is a verdict and not an exception, threw
// `TypeError: Cannot destructure property 'prev' of 'e' as it is null`; and
// `stwin status`, `stwin repair` and `stwin log` (the command `status` sends you
// to) all exited 1 with a stack trace instead of the integrity verdict.
//
// The distinguishing observables: verifyChain() RETURNS `{ok:false}` (broken: it
// throws a TypeError); the CLI exits 8 (broken: 1) with no stack trace, and
// `stwin log` shows the line as UNPARSEABLE.
describe("a line that parses but is not a record is damage, not a crash", () => {
  for (const line of ["null", "5", "[]", "\"text\""]) {
    test(`the parser refuses ${line} as a record, by name`, () => {
      assert.throws(() => parseLedgerText(`${line}\n`),
        (e) => e instanceof LedgerCorrupt && e.line === 1 && /record 1 is not a record/.test(e.message));
    });
  }

  test("verifyChain() returns a verdict on a ledger holding `null`", () => {
    const dir = scratch("stwin-null-record-");
    const log = new Log(dir, { home: scratch("stwin-null-record-home-") });
    log.append("MissionCreated", { id: "mi_N", goal: "g" });
    appendFileSync(join(dir, "events.jsonl"), "null\n");
    let v;
    assert.doesNotThrow(() => { v = log.verifyChain(); }, "verifyChain() threw instead of returning a verdict");
    assert.equal(v.ok, false, "a ledger holding a non-record verified");
    assert.equal(v.seq, 2, "the verdict does not name the record that is not one");
  });

  for (const where of ["tail", "middle"]) {
    test(`the CLI refuses a \`null\` record at the ${where} with the integrity verdict, not a stack trace`, () => {
      const m = startedMission({ prefix: `stwin-null-${where}-` });
      try {
        const ledger = join(m.repo, ".stwin", "events.jsonl");
        if (where === "tail") appendFileSync(ledger, "null\n");
        else {
          const lines = readFileSync(ledger, "utf8").trim().split("\n");
          lines[1] = "null";
          writeFileSync(ledger, lines.join("\n") + "\n");
        }
        for (const cmd of ["status", "repair", "log"]) {
          const r = m.cli(cmd);
          const out = r.stdout + r.stderr;
          assert.doesNotMatch(out, /^\s+at .+:\d+:\d+$/m, `\`stwin ${cmd}\` crashed:\n${out}`);
          assert.doesNotMatch(out, /\bTypeError\b/, `\`stwin ${cmd}\`: a raw exception reached the user\n${out}`);
          assert.equal(r.status, EXIT_FORGED, `\`stwin ${cmd}\` must exit ${EXIT_FORGED}, got ${r.status}\n${out}`);
        }
        if (where === "middle") {
          const shown = m.cli("log").stdout.replace(/\x1b\[[0-9;]*m/g, "");
          assert.match(shown, /^\s*2 UNPARSEABLE\s+null$/m, "`stwin log` must show the non-record as damage");
        }
      } finally { m.cleanup(); }
    });
  }
});

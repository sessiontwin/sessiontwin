/**
 * AN IDLE WATCH SWEEPS WHAT NOTHING ELSE DOES — AND "IDLE" IS NOT WHAT IT
 * LOOKED LIKE ON THE REPO THIS WAS MEASURED ON.
 *
 * THE MEASURED GAP. `applyDefaults()` (stwin/src/decisions.js) is called from
 * every one of its real call sites inside `src/supervise.js`'s own run loop —
 * so a decision's declared default is applied at its deadline for exactly as
 * long as a mission is actively running this repository. `stwin sweep`
 * (bin/stwin.js, cmdSweep) exists precisely to reach the same predicate from
 * OUTSIDE a mission — "settle every decision whose deadline has passed, from
 * a shell, with nothing running" — but before this change nothing on this
 * machine ever invoked it. Measured on sessiontwin's own
 * `.stwin/events.jsonl`: ten `DecisionQueued` events with deadlines roughly
 * two days past their declared deadline and zero `DecisionResolved` events.
 * `startDecisionBridge` (lib/decision-bridge.js) only ever ticks beside a
 * claimed mission — but the live `morning watch` on that repo was not sitting
 * in `watchLoop`'s `empty` branch either: its own heartbeat read `phase:
 * "start", empty: false` for nineteen consecutive cycles, because
 * `localLedgerOccupant` (lib/run.js) refuses a new claim for as long as the
 * ledger already holds a non-terminal mission. A fix gated on `result.empty`
 * would have swept nothing on the exact repository it was written for.
 *
 * THE FIX has two halves, held to two different standards:
 *
 *   sweepExpiredDecisions   a thin, fail-soft wrapper around the REAL
 *                           `stwin sweep` CLI — never a second copy of
 *                           `applyDefaults`'s due predicate (see the file
 *                           header on `repo-lock.js`'s "one implementation,
 *                           one place to get it right"). Proven against a
 *                           REAL hash-chained ledger, not a stub, because
 *                           "the runtime performs the transition" is the
 *                           claim under test.
 *
 *   watchLoop, unconditionally, every cycle — beside `managementTick`, not
 *                           behind `result.empty`. A mechanism nothing calls
 *                           is worth nothing (the lesson
 *                           `driveManagementTick`'s own wiring test —
 *                           `test/a-refused-management-tick-is-not-a-tick
 *                           .test.js`, "M22 THE WIRING" — already holds this
 *                           codebase to), and a mechanism gated on the wrong
 *                           predicate is worth the same nothing, quietly.
 *                           Driven here as the REAL loop, with an injected
 *                           spy AND, separately, with nothing injected at
 *                           all — so the suite cannot pass on a spy that
 *                           merely proves it can call a spy.
 *
 * THE DISTINGUISHING OBSERVABLE is never "did it crash". It is: how many
 * `DecisionResolved` records the real ledger gained, whether
 * `openLocalDecisions` still lists the question afterwards, how many times
 * the real `watchLoop` called the sweep — including on the exact
 * `localLedgerOccupant` refusal this was measured against, never only on a
 * genuinely empty cycle — and that a throwing sweep does not take the loop
 * down, paired, per rule 5, with the case where the same harness DOES see a
 * call.
 */
import { it, beforeEach, afterEach } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

import { Log } from "stwin";
import { queue } from "stwin/decisions";

import { sweepExpiredDecisions, openLocalDecisions } from "../lib/decision-bridge.js";
import { watchLoop } from "../lib/watch.js";

process.env.MORNING_CREDENTIAL_STORE = "file";

const HERE = dirname(fileURLToPath(import.meta.url));
const WATCH_SRC = readFileSync(join(HERE, "../lib/watch.js"), "utf8");

let home;
let prevHome;
const dirs = [];

/** A real git repo with no ledger yet — `queueDecision` builds one on demand. */
function newRepo() {
  const dir = mkdtempSync(join(tmpdir(), "morning-sweep-repo-"));
  execFileSync("git", ["init", "-q", dir]);
  dirs.push(dir);
  return dir;
}

/** A real hash-chained ledger with one proposed effect and one queued
 *  question. `deadlineMs` is relative to now — negative means already due. */
function queueDecision(dir, {
  effectId = "eff_ship_release",
  kind = "net.publish",
  question = "Ship the release with no one at the keyboard?",
  byDefault = "deny",
  deadlineMs = -60_000,
  reason = "policy: nobody answered in time",
} = {}) {
  const log = new Log(join(dir, ".stwin"));
  if (log.read().length === 0) {
    log.append("MissionCreated", { id: "m_local", goal: "ship without stalling on silence" });
  }
  log.append("EffectProposed", { id: effectId, kind, target: { path: "release/manifest.json" } });
  return { log, ...queue(log, { effectId, question, byDefault, deadlineMs, reason }) };
}

function ledgerEvents(dir) {
  return new Log(join(dir, ".stwin")).read();
}

function resolvedRecords(dir) {
  return ledgerEvents(dir).filter((e) => e.type === "DecisionResolved").map((e) => e.payload);
}

/** A `runCli`/`stwin(...)` stand-in that records every call. */
function spyCli(result = { ok: true, status: 0, stdout: "", stderr: "" }) {
  const calls = [];
  const run = async (args, opts) => {
    calls.push({ args, opts });
    return typeof result === "function" ? result(args, opts) : result;
  };
  return { calls, run };
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "morning-sweep-home-"));
  dirs.push(home);
  prevHome = process.env.HOME;
  process.env.HOME = home;
  // 0700, as a linked machine's ~/.morning is (link chmods it). Without the
  // mode this was 0777 & ~umask — 0775 under the Debian/Ubuntu umask 002 —
  // and `link()` below writes a token into it directly, a state morning never
  // produces, which the SEC-30 credential store rightly refuses.
  mkdirSync(join(home, ".morning", "locks"), { recursive: true, mode: 0o700 });
});

afterEach(() => {
  process.env.HOME = prevHome;
});

process.on("exit", () => {
  for (const d of dirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

/* ───────────────────────────── sweepExpiredDecisions itself ───────────── */

describe("sweepExpiredDecisions — the function watchLoop calls every cycle", () => {
  it("settles a real decision past its deadline through the real `stwin sweep`", async () => {
    const repo = newRepo();
    const { id, byDefault } = queueDecision(repo);
    const lines = [];

    const r = await sweepExpiredDecisions({ repo, log: (l) => lines.push(l) });

    assert.equal(r.ok, true);
    assert.equal(r.settled, true);
    const resolved = resolvedRecords(repo);
    assert.equal(resolved.length, 1, "the real ledger gained exactly one DecisionResolved");
    assert.equal(resolved[0].id, id);
    assert.equal(resolved[0].choice, byDefault);
    assert.equal(resolved[0].author, "default", "not `human`, and not `runtime`");
    assert.deepEqual(openLocalDecisions(repo), [], "no longer open — the deadline was honoured");
    assert.ok(lines.some((l) => /settled/.test(l)), lines.join("\n"));
  });

  it("is idempotent — a second sweep finds nothing, writes nothing, says nothing new", async () => {
    const repo = newRepo();
    queueDecision(repo);
    const first = await sweepExpiredDecisions({ repo, log: () => {} });
    assert.equal(first.settled, true);

    const lines = [];
    const second = await sweepExpiredDecisions({ repo, log: (l) => lines.push(l) });
    const third = await sweepExpiredDecisions({ repo, log: (l) => lines.push(l) });

    assert.equal(second.ok, true);
    assert.equal(second.settled, false);
    assert.equal(third.settled, false);
    assert.equal(resolvedRecords(repo).length, 1, "still exactly one DecisionResolved");
    assert.deepEqual(lines, [], "a quiet sweep is not news on every idle tick");
  });

  it("a decision not yet due is left alone", async () => {
    const repo = newRepo();
    const { id } = queueDecision(repo, { deadlineMs: 3_600_000 });
    const r = await sweepExpiredDecisions({ repo, log: () => {} });
    assert.equal(r.ok, true);
    assert.equal(r.settled, false);
    assert.deepEqual(resolvedRecords(repo), []);
    assert.deepEqual(openLocalDecisions(repo).map((d) => d.id), [id], "still theirs, deadline not yet reached");
  });

  it("no repo — no call, no crash", async () => {
    const cli = spyCli();
    const r = await sweepExpiredDecisions({ repo: null, runCli: cli.run });
    assert.deepEqual(r, { ok: true, ran: false });
    assert.equal(cli.calls.length, 0);
  });

  /* A repo with no mission ledger has nothing that could be due. `stwin sweep`
   * answers it with a refusal ("no mission here"), and the watch logged that
   * refusal as "`stwin sweep` failed" every fifteen seconds on every idle
   * worker — measured 2026-10-01 on both live watches, hundreds of lines an
   * hour, each one a failure that was not one. The contract above says a sweep
   * that finds nothing due "says nothing to the log"; these hold it to that. */
  it("no ledger at all — no call, nothing logged, not a failure", async () => {
    const bare = mkdtempSync(join(tmpdir(), "morning-sweep-bare-"));
    try {
      const lines = [];
      const cli = spyCli({ ok: false, status: 1, stdout: "", stderr: "✗ no mission here" });
      const r = await sweepExpiredDecisions({ repo: bare, runCli: cli.run, log: (l) => lines.push(l) });
      assert.deepEqual(r, { ok: true, ran: false });
      assert.equal(cli.calls.length, 0, "an idle worker with no mission must not run a sweep that can only refuse");
      assert.deepEqual(lines, [], "nothing was due, so nothing may be said");
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("an empty ledger file — the same: nothing could be due", async () => {
    const bare = mkdtempSync(join(tmpdir(), "morning-sweep-empty-"));
    try {
      mkdirSync(join(bare, ".stwin"), { recursive: true });
      writeFileSync(join(bare, ".stwin", "events.jsonl"), "\n");
      const cli = spyCli({ ok: false, status: 1, stdout: "", stderr: "✗ no mission here" });
      const r = await sweepExpiredDecisions({ repo: bare, runCli: cli.run, log: () => {} });
      assert.deepEqual(r, { ok: true, ran: false });
      assert.equal(cli.calls.length, 0);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  it("a failing `stwin sweep` is named, never thrown", async () => {
    const lines = [];
    const cli = spyCli({ ok: false, status: 1, stdout: "", stderr: "the ledger chain is broken" });

    const repo = withLedger();
    let r;
    try {
      r = await sweepExpiredDecisions({ repo, runCli: cli.run, log: (l) => lines.push(l) });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }

    assert.equal(r.ok, false);
    assert.equal(r.ran, true);
    assert.match(r.error, /ledger chain is broken/);
    assert.ok(lines.some((l) => /stwin sweep. failed/.test(l)), lines.join("\n"));
  });

  it("a CLI that throws is absorbed here — the idle loop above must never see it", async () => {
    const lines = [];
    const run = async () => { throw new Error("ENOENT: spawn stwin"); };

    const repo = withLedger();
    let r;
    try {
      r = await sweepExpiredDecisions({ repo, runCli: run, log: (l) => lines.push(l) });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }

    assert.equal(r.ok, false);
    assert.equal(r.ran, true);
    assert.match(r.error, /ENOENT/);
    assert.ok(lines.some((l) => /crashed/.test(l)), lines.join("\n"));
  });
});

/** A throwaway repo whose ledger holds one event — the sweep is reached. */
function withLedger() {
  const dir = mkdtempSync(join(tmpdir(), "morning-sweep-ledger-"));
  mkdirSync(join(dir, ".stwin"), { recursive: true });
  writeFileSync(join(dir, ".stwin", "events.jsonl"), '{"seq":1,"type":"MissionCreated","payload":{}}\n');
  return dir;
}

/* ──────────────────────────────── the wiring watch.js does ────────────── */

/**
 * A fake cloud, exactly the shape `test/a-worker-that-refuses-in-silence-is-a
 * -frozen-screen.test.js` already uses: a real loopback HTTP server, so the
 * REAL `cloudPending` round-trips over a socket rather than a stubbed
 * `globalThis.fetch`. `demo: true` skips `doctor()` (irrelevant to this
 * suite) so the only network call before the idle branch is `action:
 * "pending"`, answered with `count: 0` — a genuinely empty queue, not a
 * mocked shortcut around it.
 */
function fakeCloudServer() {
  const asked = [];
  let pendingBody = { ok: true, count: 0, missions: [] };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { /* recorded as unknown */ }
      asked.push(String(body.action || "unknown"));
      const out = body.action === "pending" ? pendingBody : { ok: true };
      const payload = JSON.stringify(out);
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  return { server, asked, setPending(v) { pendingBody = v; } };
}

function link(apiBase) {
  mkdirSync(join(home, ".morning"), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, ".morning", "cloud.json"),
    `${JSON.stringify({ workspace_id: "ws-sweep-wire", api_base: apiBase, credential_store: "file" })}\n`,
    { mode: 0o600 },
  );
  writeFileSync(join(home, ".morning", "cli.token.ws-sweep-wire"), "stwin_sweep_wire_test\n", { mode: 0o600 });
}

describe("THE WIRING — watchLoop calls the sweep every cycle, not only when idle", () => {
  let cloud;
  let apiBase;

  beforeEach(async () => {
    cloud = fakeCloudServer();
    await new Promise((r) => cloud.server.listen(0, "127.0.0.1", r));
    apiBase = `http://127.0.0.1:${cloud.server.address().port}/api/functions`;
    link(apiBase);
  });

  afterEach(async () => {
    cloud.server.closeAllConnections?.();
    await new Promise((r) => cloud.server.close(() => r()));
  });

  it("calls sweepDecisions exactly once on a genuinely empty cycle, with the repo being watched", async () => {
    const repo = newRepo();
    const calls = [];
    const prevErr = console.error;
    console.error = () => {};
    let out;
    try {
      out = await watchLoop({
        repo,
        demo: true,
        once: true,
        rotateLog: () => ({ rotated: false }),
        managementTick: async () => ({ state: "not_linked" }),
        sweepDecisions: async (opts) => {
          calls.push(opts);
          return { ok: true, ran: true, settled: false };
        },
      });
    } finally {
      console.error = prevErr;
    }
    assert.equal(out.empty, true, "harness failure — this must be the genuinely-empty cycle under test");
    assert.equal(calls.length, 1, "exactly one sweep attempt per cycle");
    assert.equal(calls[0].repo, repo);
  });

  /* THE ACTUAL SHAPE THIS WAS MEASURED AGAINST. `morning watch` on
   * sessiontwin is not idle in the `result.empty` sense — it refuses a new
   * claim, every cycle, because `localLedgerOccupant` (lib/run.js) finds a
   * non-terminal mission already on the ledger. A wiring that only fired on
   * `result.empty` would have called this test's spy zero times on the exact
   * repository the whole change was written for. */
  it("calls sweepDecisions on a `localLedgerOccupant` refusal too — the shape actually measured", async () => {
    const repo = newRepo();
    queueDecision(repo, { deadlineMs: 3_600_000 }); // an open, non-terminal local mission
    const calls = [];
    const prevErr = console.error;
    console.error = () => {};
    let out;
    try {
      out = await watchLoop({
        repo,
        demo: true,
        once: true,
        rotateLog: () => ({ rotated: false }),
        managementTick: async () => ({ state: "not_linked" }),
        sweepDecisions: async (opts) => {
          calls.push(opts);
          return { ok: true, ran: true, settled: false };
        },
      });
    } finally {
      console.error = prevErr;
    }
    assert.equal(out.ok, false);
    assert.equal(out.phase, "start", "harness failure — this must be the occupied-ledger refusal under test");
    assert.equal(out.empty, undefined, "and specifically NOT the `empty` branch");
    assert.equal(calls.length, 1, "the refusal to claim must not also refuse to sweep");
    assert.equal(calls[0].repo, repo);
  });

  it("survives a sweepDecisions that throws — the cycle still returns, and says so", async () => {
    const repo = newRepo();
    const lines = [];
    const prevErr = console.error;
    console.error = (l) => lines.push(l);
    let out;
    try {
      out = await watchLoop({
        repo,
        demo: true,
        once: true,
        rotateLog: () => ({ rotated: false }),
        managementTick: async () => ({ state: "not_linked" }),
        sweepDecisions: async () => { throw new Error("sweep exploded"); },
      });
    } finally {
      console.error = prevErr;
    }
    assert.equal(out.empty, true, "the loop's own cycle result is unaffected");
    assert.ok(lines.some((l) => /decision sweep crashed/.test(l)), lines.join("\n"));
  });

  it("END TO END — no spy anywhere: a `localLedgerOccupant` refusal still honours the deadline", async () => {
    const repo = newRepo();
    const { id, byDefault } = queueDecision(repo);
    const prevErr = console.error;
    console.error = () => {};
    let out;
    try {
      out = await watchLoop({
        repo,
        demo: true,
        once: true,
        rotateLog: () => ({ rotated: false }),
        managementTick: async () => ({ state: "not_linked" }),
        // sweepDecisions intentionally NOT injected: the default, real
        // `sweepExpiredDecisions`, spawning the real vendored `stwin` CLI.
      });
    } finally {
      console.error = prevErr;
    }
    // The claim was correctly refused — a new mission must not start on an
    // occupied ledger. That refusal is exactly the state that used to leave
    // the decision stuck; it must not also block the sweep.
    assert.equal(out.ok, false);
    assert.equal(out.phase, "start");
    const resolved = resolvedRecords(repo);
    assert.equal(resolved.length, 1, "the worker settled it despite refusing to claim anything new");
    assert.equal(resolved[0].id, id);
    assert.equal(resolved[0].choice, byDefault);
    assert.equal(resolved[0].author, "default");
    assert.deepEqual(openLocalDecisions(repo), [], "the company is not left waiting on a decision it already made");
  });

  it("a repo with nothing overdue costs nothing extra — no DecisionResolved appears from thin air", async () => {
    const repo = newRepo();
    const { id } = queueDecision(repo, { deadlineMs: 3_600_000 });
    const prevErr = console.error;
    console.error = () => {};
    let out;
    try {
      out = await watchLoop({
        repo,
        demo: true,
        once: true,
        rotateLog: () => ({ rotated: false }),
        managementTick: async () => ({ state: "not_linked" }),
      });
    } finally {
      console.error = prevErr;
    }
    assert.equal(out.phase, "start");
    assert.deepEqual(resolvedRecords(repo), []);
    assert.deepEqual(openLocalDecisions(repo).map((d) => d.id), [id]);
  });
});

describe("MUTATION — remove the call from the loop and this goes red", () => {
  it("the call runs unconditionally, before the branch that decides ok/empty/failed", () => {
    const start = WATCH_SRC.indexOf("tick = await managementTick({ nowMs: now() });");
    const end = WATCH_SRC.indexOf('if (typeof onResult === "function") onResult(result);');
    assert.notEqual(start, -1, "harness failure — could not find the managementTick call");
    assert.notEqual(end, -1, "harness failure — could not find the branch that follows");
    const betweenTickAndBranch = WATCH_SRC.slice(start, end);
    assert.match(
      betweenTickAndBranch,
      /await sweepDecisions\(\{ repo \}\);/,
      "the sweep must run on every cycle, beside managementTick, before ok/empty is branched on",
    );

    // And the negative control: it must NOT live inside the idle-only branch,
    // which is exactly the gap this suite exists to close.
    const idleStart = WATCH_SRC.indexOf("} else if (result.empty) {");
    const idleEnd = WATCH_SRC.indexOf('} else if (once) {');
    assert.ok(idleStart > -1 && idleEnd > idleStart, "harness failure — could not locate the idle branch");
    assert.doesNotMatch(
      WATCH_SRC.slice(idleStart, idleEnd),
      /sweepDecisions\(/,
      "gating this on result.empty would miss the localLedgerOccupant refusal this was measured on",
    );
  });

  it("`sweepDecisions` defaults to the real `sweepExpiredDecisions`, not a no-op", () => {
    assert.match(WATCH_SRC, /sweepDecisions = sweepExpiredDecisions/);
    assert.match(WATCH_SRC, /import \{ startDecisionBridge, sweepExpiredDecisions \} from ".\/decision-bridge.js";/);
  });
});

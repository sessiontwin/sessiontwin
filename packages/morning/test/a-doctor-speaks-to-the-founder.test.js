/**
 * DOCTOR HONESTY: A SKIPPED CHECK IS NEVER OK, AND THE ROW IS IN THEIR WORDS.
 *
 * Two findings from 2026-09-17 (product-bar audit):
 *
 *   1. `lib/doctor.js` states the rule — "a skipped check is NEVER `ok:
 *      true`" — and `watch.js`'s `logCheck` skipped with `ok: true`. A row
 *      nobody measured, green. Rule 11: that is a check that stopped
 *      existing, not one that failed.
 *
 *   2. `morning doctor` printed this company's own bookkeeping to whoever
 *      ran it: "BLOCKED-ON-OPS", "F0", "BACKLOG.md § needs-operator", and a
 *      370-character isolation paragraph written for the operator of this
 *      repository. A stranger who installed the tarball cannot act on any of
 *      it. Same truth, founder words; every prior assertion re-anchored,
 *      none dropped (`watch-drives-workspace-advance.test.js`).
 *
 * MUTATION (each alone, full suite, restore): `logCheck`'s skip back to
 * `ok: true` → the first two tests red. Put "BLOCKED-ON-OPS" back in
 * `companyClockCheck`'s detail → the clock tests red. Pass
 * `isoAssert.reason` straight through in `isolationCheck` → the isolation
 * tests red.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { isolationCheck, checkState, cloudChecks, doctor } from "../lib/doctor.js";
import { workerChecks, companyClockCheck, watchAgentLogPath } from "../lib/watch.js";

const LIB = join(dirname(fileURLToPath(import.meta.url)), "..", "lib");
const OPS_VOCABULARY = /BLOCKED-ON-OPS|\bF0\b|BACKLOG\.md|needs-operator|option [A-C]\b/;

/** The runtime's own 370-character refusal, verbatim (participant-isolate.js). */
const RUNTIME_ISOLATION_REASON = "participant isolation required, and no isolated participant can currently do governed work: "
  + "provisioning 'stwin-agent' lets the launch start and it then cannot append to the ledger, because the ledger HMAC key "
  + "is in the operator's home and the participant is a different uid. Today the working option is same-uid — "
  + "STWIN_ALLOW_SAME_UID_PARTICIPANT=1 with STWIN_PARTICIPANT_SAME_UID=1 — which gives you the governed path WITHOUT uid "
  + "isolation. See BACKLOG.md § needs-operator for the decision this is waiting on.";

const noLaunchctl = () => ({ status: 127, stdout: "", stderr: "launchctl: not found" });

describe("a skipped check is never ok: true", () => {
  it("Worker log size on a platform with no launchd log is a skip, and a skip is not ok", () => {
    /* Hermetic, and deliberately hostile. Until 2026-09-28 this test pointed
     * at the real checkout under the real HOME, so its verdict depended on
     * whether THIS Mac's launchd happened to have written
     * ~/Library/Logs/morning/watch-<key>.log for that path: red on the
     * founder's machine, green in a worktree. A launchd-shaped log is now
     * PLANTED where the Mac branch would read it. On linux there is no
     * launchd, so that file is not this platform's worker log and must not
     * be reported as one — the row stays a skip even with bytes on disk. */
    const home = mkdtempSync(join(tmpdir(), "doctor-linux-home-"));
    const repo = mkdtempSync(join(tmpdir(), "doctor-linux-repo-"));
    const prevHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const planted = watchAgentLogPath(repo);
      assert.ok(planted.startsWith(home), `harness — the planted log must live under the temp HOME: ${planted}`);
      mkdirSync(dirname(planted), { recursive: true });
      writeFileSync(planted, "a launchd log from some other life of this machine\n");
      const log = workerChecks(repo, { launchctl: noLaunchctl, platform: "linux", agents: [] }).find((c) => c.name === "Worker log size");
      assert.ok(log);
      assert.equal(log.state, "skip", `a launchd path on linux is not this worker's log: ${log.detail}`);
      assert.equal(checkState(log), "skip");
      assert.equal(log.ok, false, "a skipped check is never ok: true");
      assert.equal(log.required, false, "and it does not change the exit code");
      assert.match(log.detail, /no launchd log on linux/);
    } finally {
      process.env.HOME = prevHome;
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("every `state: \"skip\"` row in doctor.js and watch.js carries ok: false — the rule, checked against the source", () => {
    for (const file of ["doctor.js", "watch.js"]) {
      const src = readFileSync(join(LIB, file), "utf8");
      let at = 0;
      let seen = 0;
      while ((at = src.indexOf('state: "skip"', at)) >= 0) {
        seen += 1;
        // The `ok:` of the same object literal is within a few lines above —
        // except in doctor.js's `REACH` table, whose rows are shapes with a
        // function-valued `detail` and whose `ok` is derived once, below the
        // table, as `shape.state === "pass"`; that derivation is asserted
        // separately.
        // Comments are stripped first: a comment that QUOTES the rule
        // ("never `ok: true`") is not the row's field.
        const before = src.slice(Math.max(0, at - 600), at).replace(/\/\/[^\n]*/g, "");
        const open = before.lastIndexOf("{");
        const after = src.slice(at, at + 200);
        if (/detail: \(\) =>/.test(after)) { at += 1; continue; }
        const ok = before.slice(open).match(/\bok:\s*(true|false)\b/);
        assert.ok(ok, `${file}: a skip row near offset ${at} has no ok: in its object`);
        assert.equal(ok[1], "false", `${file}: skip row near offset ${at} is ok: ${ok[1]}`);
        at += 1;
      }
      assert.ok(seen > 0, `${file} has skip rows to check`);
    }
    const doctorSrc = readFileSync(join(LIB, "doctor.js"), "utf8");
    assert.match(doctorSrc, /ok: shape\.state === "pass"/, "the REACH table derives ok from state, so a skip is never ok");
  });

  it("the cloud rows on an unlinked machine are skips, and none is ok", async () => {
    // "Unlinked" is a state of HOME (see the clock row below), and under the
    // real HOME this read the founder's ~/.morning/cloud.json and asked the login
    // keychain for their token — loop round 4 measured `security
    // find-generic-password -s sessiontwin.morning.cli` from this test. An empty
    // HOME is the unlinked machine the test names.
    const prevHome = process.env.HOME;
    const home = mkdtempSync(join(tmpdir(), "doctor-unlinked-cloud-home-"));
    let checks;
    try {
      process.env.HOME = home;
      checks = await cloudChecks({ env: { MORNING_DOCTOR_NO_NETWORK: "1" }, fetchImpl: () => { throw new Error("never called"); } });
    } finally {
      process.env.HOME = prevHome;
      rmSync(home, { recursive: true, force: true });
    }
    for (const c of checks) {
      if (checkState(c) === "skip") assert.equal(c.ok, false, `${c.name} skipped with ok: true`);
    }
  });
});

describe("the company clock row is in founder words", () => {
  // "Unlinked" is a state of HOME, not of `env`: `loadCloudConfig` reads
  // ~/.morning/cloud.json and `resolveMachineAdvanceToken` fills the service
  // token from ~/.morning/sessiontwin-service.env, both via homedir(). On a
  // machine that IS linked (the founder's Mac) `env: {}` alone measured them
  // real, linked row and never reached the unlinked branch. So the state the
  // test names is pinned: an empty HOME, the way
  // `watch-drives-workspace-advance.test.js` does it. Their real row is still
  // graded below, by "the whole local doctor, on this machine".
  it("unlinked: not running here, why, and what to type — no ops vocabulary", () => {
    const prevHome = process.env.HOME;
    const home = mkdtempSync(join(tmpdir(), "doctor-unlinked-home-"));
    let c;
    try {
      process.env.HOME = home;
      c = companyClockCheck({ env: {}, nowMs: Date.now() });
    } finally {
      process.env.HOME = prevHome;
      rmSync(home, { recursive: true, force: true });
    }
    assert.equal(c.ok, false);
    assert.equal(c.state, "warn");
    assert.doesNotMatch(c.detail, OPS_VOCABULARY, c.detail);
    assert.doesNotMatch(c.fix, OPS_VOCABULARY, c.fix);
    assert.match(c.detail, /not running on this machine/);
    assert.match(c.detail, /not linked/);
    assert.match(c.fix, /morning link --token/);
    assert.match(c.fix, /SESSIONTWIN_SERVICE_TOKEN/);
    assert.doesNotMatch(c.detail, /is ticking/, "never claims the company is ticking");
  });
});

describe("the isolation row is in founder words", () => {
  it("isolation required and no isolated user: the 370-char runtime paragraph becomes one sentence the user can act on", () => {
    const c = isolationCheck(
      { require: true, status: "incomplete", participant_user: null, user_source: "none" },
      { ok: false, reason: RUNTIME_ISOLATION_REASON },
    );
    assert.equal(c.name, "Participant isolation");
    assert.equal(c.ok, false, "the truth is unchanged: this machine cannot do governed work as configured");
    assert.doesNotMatch(c.detail, OPS_VOCABULARY, c.detail);
    assert.doesNotMatch(c.fix, OPS_VOCABULARY, c.fix);
    assert.ok(c.detail.length <= 300, `one row, not a paragraph: ${c.detail.length} chars`);
    assert.match(c.detail, /isolation is required/);
    assert.match(c.detail, /no isolated user/);
    assert.match(c.detail, /read anything you can/, "same-uid is named for what it is");
    // The way out is a fix, and it still names the exact variables.
    assert.match(c.fix, /STWIN_ALLOW_SAME_UID_PARTICIPANT=1/);
    assert.match(c.fix, /STWIN_PARTICIPANT_SAME_UID=1/);
  });

  it("same-uid chosen deliberately: says what the agent can read, not \"scrub+0700 only\"", () => {
    const c = isolationCheck(
      { require: false, status: "incomplete", participant_user: null, user_source: "none" },
      { ok: true, reason: null },
    );
    assert.equal(c.ok, true);
    assert.equal(c.warning, true, "still a warning — no isolation is a fact worth a symbol");
    assert.doesNotMatch(c.detail, /scrub\+0700|absolute path/);
    assert.match(c.detail, /runs as your own user/);
    assert.match(c.detail, /read anything you can/);
    assert.match(c.detail, /~\/\.stwin and ~\/\.morning/);
    assert.match(c.detail, /not a hostile agent/, "what 0700 does NOT protect against is said");
  });

  it("an isolated user that is set and works is reported as such", () => {
    const c = isolationCheck(
      { require: true, status: "user", participant_user: "stwin-agent", user_source: "env" },
      { ok: true, reason: null },
    );
    assert.equal(c.ok, true);
    assert.match(c.detail, /separate OS user \(stwin-agent, from env\)/);
  });

  it("an isolated user that is set and broken names the user and the runtime's reason, minus the bookkeeping", () => {
    const c = isolationCheck(
      { require: true, status: "user", participant_user: "stwin-agent", user_source: "env" },
      { ok: false, reason: "sudo -u stwin-agent true failed: a password is required. See BACKLOG.md § needs-operator for the decision this is waiting on." },
    );
    assert.equal(c.ok, false);
    assert.match(c.detail, /stwin-agent/);
    assert.match(c.detail, /a password is required/);
    assert.doesNotMatch(c.detail, OPS_VOCABULARY, c.detail);
    assert.ok(c.fix);
  });
});

describe("the whole local doctor, on this machine, leaks no ops vocabulary", () => {
  it("no row's detail or fix names BLOCKED-ON-OPS, F0, BACKLOG.md or needs-operator", () => {
    const d = doctor(process.cwd(), { buildGraph: false, probeVersions: false });
    for (const c of d.checks) {
      assert.doesNotMatch(String(c.detail || ""), OPS_VOCABULARY, `${c.name}: ${c.detail}`);
      assert.doesNotMatch(String(c.fix || ""), OPS_VOCABULARY, `${c.name}: ${c.fix}`);
    }
    const iso = d.checks.find((c) => c.name === "Participant isolation");
    assert.ok(iso);
    assert.ok(iso.detail.length <= 300, `${iso.detail.length} chars`);
    assert.ok(iso.threat_model, "the threat model is still carried on the row");
  });
});

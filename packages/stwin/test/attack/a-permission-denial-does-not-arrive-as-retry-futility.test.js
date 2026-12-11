/**
 * A PERMISSION DENIAL MUST NOT ARRIVE WEARING A STRANGER'S FACE.
 *
 * MEASURED 2026-08-11, and it cost the operator most of a working day. The
 * machine provisioned the isolated OS user `stwin-agent` (uid 502) exactly as
 * scripts/provision-participant-user.sh instructs. `stwin run` then launched the
 * participant as uid 502, which cannot traverse the operator's iCloud home, and
 * node reported that filesystem denial as:
 *
 *     Error: Cannot find module '…/demo/participant.js'
 *     ✗ abandon  script exited 1 without recording any work, 2 times running —
 *                it cannot start, so retrying cannot help
 *
 * Every word of that abandon reason is defensible and the sentence as a whole is
 * a lie: the participant did not fail to start, it was never allowed to read its
 * own program. The operator went looking for a broken participant. There was
 * none.
 *
 * Nothing on the launch path asked whether the resolved participant user could
 * READ what it was being handed. The capability existed — `canReadSecretPath`
 * has been in this module for the isolation canary — and had never been pointed
 * at the launch.
 *
 * THIS IS THE TRUST KERNEL, so the probe is bounded from both ends and both
 * bounds are tested here:
 *
 *   · it must produce a TRUE sentence when the boundary is real, and
 *   · it must never produce a launch, a grant, or a confident guess.
 *
 * The second is the one that matters. A probe that could be read as authority
 * would be a second door into the thing `assertParticipantIsolation` exists to
 * hold shut.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import {
  participantCanReadPrograms,
  participantProgramPaths,
  readProbeBinary,
  assertParticipantIsolation,
  MAX_READ_PROBE_PATHS,
  READ_PROBE_BINARIES,
} from "../../src/participant-isolate.js";
import { futileLaunchReason, failedToStart } from "../../src/supervise.js";
import { launch } from "../../src/participant.js";
import { startedMission } from "../helpers/mission.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The old sentence, spelled once. If this string comes back for a launch whose
 *  program was measured unreadable, the defect is back. */
const RETRY_FUTILITY = "it cannot start, so retrying cannot help";

/** A host where `id -u stwin-agent` reads 502 and this process is 501. */
const foreignUid = { runId: () => ({ status: 0, stdout: "502\n", stderr: "" }) };

/** A `sudo … test -r` that answers `status` for every path, recording its calls. */
function probeRunner(status, calls = []) {
  return (cmd, argv) => { calls.push([cmd, ...argv]); return { status, stdout: "", stderr: "" }; };
}

describe("the probe answers, or it says UNKNOWN — never a flattering guess", () => {
  test("no participant user: no boundary, no verdict, and NOT ONE PROCESS SPAWNED", () => {
    // The common case. An unisolated launch must not pay for this at all, and
    // "nobody is being isolated" must not be read as "it can read everything".
    const calls = [];
    const spied = { run: probeRunner(0, calls), runId: probeRunner(0, calls) };
    const r = participantCanReadPrograms(null, ["/bin/ls"], spied);

    assert.equal(r.readable, null, "an absent boundary was reported as a positive readability verdict");
    assert.deepEqual(calls, [], `an unisolated launch spawned ${calls.length} probe processes`);
    assert.match(r.reason, /no cross-user read boundary/);
  });

  test("a uid that is not POSITIVELY foreign is UNKNOWN, in both of its shapes", () => {
    // `participantUidCheck` already refuses to upgrade unknown to proven. This
    // must not quietly do it one layer up.
    const sameUid = { runId: () => ({ status: 0, stdout: `${process.getuid()}\n`, stderr: "" }) };
    const unreadableUid = { runId: () => ({ status: 1, stdout: "", stderr: "no such user" }) };

    for (const [label, opts] of [["same uid", sameUid], ["uid unknown", unreadableUid]]) {
      const r = participantCanReadPrograms("someone", ["/bin/ls"], { ...opts, run: probeRunner(1) });
      assert.equal(r.readable, null, `${label} produced a readability verdict it cannot support`);
      assert.match(r.reason, /UNKNOWN/, `${label} did not say UNKNOWN: ${r.reason}`);
    }
  });

  test("no test(1) binary is UNKNOWN, not 'unreadable'", () => {
    // Failing closed here would be worse than useless: it would invent a
    // permission denial on any host whose /bin we could not stat, and the
    // invented denial would then become the abandon reason.
    const r = participantCanReadPrograms("stwin-agent", ["/bin/ls"], {
      ...foreignUid, exists: () => false, run: probeRunner(1),
    });
    assert.equal(r.readable, null);
    assert.match(r.reason, /no test\(1\) binary/);
    assert.notEqual(r.readable, false, "a missing probe tool was reported as a permission denial");
  });

  test("an exit status that is not 0 or 1 is UNKNOWN — a failed measurement is not a clean one", () => {
    // `test -r` answers 0 or 1. 126/127 is sudo or the shell failing, and a
    // sudoers change that starts refusing must not read as "the file is
    // unreadable" — that would put a fabricated permission story in the ledger.
    for (const status of [2, 126, 127, null]) {
      const r = participantCanReadPrograms("stwin-agent", ["/bin/ls"], {
        ...foreignUid, probeBinary: "/bin/test", run: probeRunner(status),
      });
      assert.equal(r.readable, null, `status ${status} was turned into a readability verdict`);
      assert.match(r.reason, /no verdict/);
    }
  });

  test("a sudo that errors or times out is UNKNOWN", () => {
    const errored = participantCanReadPrograms("stwin-agent", ["/bin/ls"], {
      ...foreignUid, probeBinary: "/bin/test",
      run: () => ({ status: null, error: new Error("spawn ETIMEDOUT") }),
    });
    assert.equal(errored.readable, null);

    const threw = participantCanReadPrograms("stwin-agent", ["/bin/ls"], {
      ...foreignUid, probeBinary: "/bin/test",
      run: () => { throw new Error("EMFILE"); },
    });
    assert.equal(threw.readable, null);
    assert.match(threw.reason, /UNKNOWN/);
  });

  test("THE POSITIVE: a denial is reported as a denial, and it names the boundary", () => {
    const calls = [];
    const r = participantCanReadPrograms("stwin-agent", ["/opt/mission/participant.js"], {
      ...foreignUid, probeBinary: "/bin/test", run: probeRunner(1, calls),
    });

    assert.equal(r.readable, false);
    assert.deepEqual(r.unreadable, ["/opt/mission/participant.js"]);
    assert.equal(r.uid, 502, "the denied uid must be reported, not inferred by the reader");
    assert.equal(r.runtime_uid, process.getuid());

    // The sentence an operator reads at 07:00. It must name WHO was denied, WHAT
    // they were denied, and that this is a permission boundary rather than a
    // missing file — the exact three facts the day was lost for want of.
    for (const fragment of [/stwin-agent/, /uid 502/, /participant\.js/, /permission boundary/, /not a missing program/]) {
      assert.match(r.reason, fragment, `the denial does not say it: ${r.reason}`);
    }
    // And a way out, because a refusal that names no fix is a dead end (R7).
    assert.match(r.reason, /STWIN_PARTICIPANT_SAME_UID|Grant uid 502/);
  });

  test("readable is readable", () => {
    const r = participantCanReadPrograms("stwin-agent", ["/bin/ls"], {
      ...foreignUid, probeBinary: "/bin/test", run: probeRunner(0),
    });
    assert.equal(r.readable, true);
    assert.deepEqual(r.unreadable, []);
    assert.equal(r.reason, null);
  });

  test("the number of probe spawns is capped", () => {
    // An argv word can be a whole brief. A launch may not pay an unbounded
    // number of sudo round-trips to diagnose itself.
    const calls = [];
    const many = Array.from({ length: 40 }, (_, i) => `/bin/p${i}`);
    participantCanReadPrograms("stwin-agent", many, {
      ...foreignUid, probeBinary: "/bin/test", run: probeRunner(0, calls),
    });
    assert.equal(calls.length, MAX_READ_PROBE_PATHS,
      `${calls.length} probe spawns for one launch — the cap is ${MAX_READ_PROBE_PATHS}`);
  });

  test("this host really has a test(1) binary, so the probe is not vacuously UNKNOWN", () => {
    // R11: without this, every assertion about a real denial above could be
    // passing against a code path that never runs anywhere.
    assert.ok(readProbeBinary(), `none of ${READ_PROBE_BINARIES.join(", ")} exists on this host`);
  });
});

describe("the probe is a probe: it grants nothing and it reads nothing out", () => {
  test("the only command it runs is `sudo -n -u <user> -- test -r <path>`", () => {
    // No shell, so no interpolation of a path into a command string. No flag but
    // `-r`. Nothing that could write, chmod, chown, copy or cat.
    const calls = [];
    participantCanReadPrograms("stwin-agent", ["/opt/x", "/opt/y"], {
      ...foreignUid, probeBinary: "/bin/test", run: probeRunner(0, calls),
    });
    assert.deepEqual(calls, [
      ["sudo", "-n", "-u", "stwin-agent", "--", "/bin/test", "-r", "/opt/x"],
      ["sudo", "-n", "-u", "stwin-agent", "--", "/bin/test", "-r", "/opt/y"],
    ]);
    for (const c of calls) {
      assert.ok(!c.some((w) => /^(sh|bash|zsh|-c)$/.test(w)), `a shell reached the probe: ${c.join(" ")}`);
      assert.ok(!c.some((w) => /chmod|chown|cat|cp|setfacl|-w|-x/.test(w)), `the probe is doing more than reading: ${c.join(" ")}`);
    }
  });

  test("its output is never consulted — only the exit status", () => {
    // A probe that read stdout would be a channel out of the operator's home,
    // into a sentence written for a log the isolated user may one day see.
    const leak = "SECRET-CONTENTS-OF-THE-OPERATORS-FILE";
    const r = participantCanReadPrograms("stwin-agent", ["/opt/x"], {
      ...foreignUid, probeBinary: "/bin/test",
      run: () => ({ status: 1, stdout: leak, stderr: leak }),
    });
    assert.equal(r.readable, false);
    assert.ok(!JSON.stringify(r).includes(leak),
      "the probe copied process output into its result — that is a disclosure channel");
  });

  test("nothing it returns can be read as permission", () => {
    // Shape, not wording. The result carries evidence and no verdict field a
    // caller could mistake for `assertParticipantIsolation`'s `{ ok }`.
    const r = participantCanReadPrograms("stwin-agent", ["/bin/ls"], {
      ...foreignUid, probeBinary: "/bin/test", run: probeRunner(0),
    });
    for (const forbidden of ["ok", "allow", "allowed", "granted", "isolated", "proven"]) {
      assert.ok(!(forbidden in r),
        `the probe returns a "${forbidden}" field — the next caller will branch on it`);
    }
  });

  test("only paths the Runtime confirmed EXIST are probed, so a 1 is unambiguous", () => {
    // This is what makes the denial provable rather than plausible. A missing
    // file and an unreadable one both answer 1 to `test -r`; the difference is
    // that we already stat'd it from this side.
    const exists = (p) => p === "/opt/real";
    assert.deepEqual(
      participantProgramPaths("node", ["/opt/real", "/opt/gone", "--flag"], exists),
      ["/opt/real"],
    );
  });

  test("a brief is an argv word too, and is not mistaken for a path", () => {
    const brief = `# Mission\n\nsee src/auth/token.py and ${"x".repeat(4000)}`;
    const seen = [];
    participantProgramPaths("node", [brief, "/opt/real"], (p) => { seen.push(p); return true; });
    assert.ok(!seen.some((p) => p.length > 1024), "a multi-kilobyte argv word reached a filesystem call");
    assert.ok(!seen.some((p) => p.includes("\n")), "a multi-line argv word reached a filesystem call");
  });
});

describe("THE KERNEL PROPERTY: it cannot turn a refusal into a launch", () => {
  test("a probe saying 'readable' does not make an unisolated launch permissible", () => {
    // The two questions are separate and must stay separate. `readable: true`
    // says the account can open a file; it says nothing at all about whether a
    // participant may run at this uid, and no composition of the two may be
    // read as consent.
    const env = { STWIN_PARTICIPANT_SAME_UID: "1" };   // ALLOW deliberately absent
    const iso = assertParticipantIsolation(env, { run: () => ({ status: 0, stdout: "502\n" }) });
    assert.equal(iso.ok, false, "isolation stopped being required by default");

    const probe = participantCanReadPrograms("stwin-agent", ["/bin/ls"], {
      ...foreignUid, probeBinary: "/bin/test", run: probeRunner(0),
    });
    assert.equal(probe.readable, true);

    // Asked again with the probe's happiest possible answer in hand: unchanged.
    const again = assertParticipantIsolation(env, { run: () => ({ status: 0, stdout: "502\n" }) });
    assert.equal(again.ok, false,
      "a readability probe became an isolation verdict — that is a bypass of the boundary");
    assert.equal(again.status.status, "incomplete");
  });

  test("the launch path consults the probe AFTER the isolation gate, never before it", () => {
    // Order is the property. A probe that ran first could only ever be an
    // argument for launching; running it after a gate that has already decided
    // leaves it nothing to decide.
    const src = readFileSync(join(ROOT, "src", "participant.js"), "utf8");
    const gate = src.indexOf("assertParticipantIsolation(spawnEnv");
    const probe = src.indexOf("participantCanReadPrograms(");
    const spawnAt = src.indexOf("const child = spawn(");
    assert.ok(gate > 0 && probe > 0 && spawnAt > 0, "the launch path no longer looks like itself");
    assert.ok(gate < probe, "the readability probe runs before the isolation gate");
    assert.ok(probe < spawnAt, "the probe runs after the spawn it is supposed to explain");
  });

  test("no branch in the launch path can skip the spawn on what the probe said", () => {
    // The spawn must be unconditional with respect to `programAccess`. If the
    // probe ever gains the power to stop or start a launch it stops being
    // evidence and becomes a second, weaker gate.
    const src = readFileSync(join(ROOT, "src", "participant.js"), "utf8");
    const between = src.slice(src.indexOf("participantCanReadPrograms("), src.indexOf("const child = spawn("));
    assert.ok(!/\bif\s*\([^)]*programAccess/.test(between),
      "the launch branches on the readability probe — the probe has become a gate");
    assert.ok(!/programAccess[\s\S]{0,200}\bthrow\b/.test(between),
      "the readability probe can refuse a launch");
  });
});

describe("and so the mission says which boundary stopped it", () => {
  test("THE REGRESSION GUARD: a measured denial is not reported as retry futility", () => {
    const denied = {
      code: 1,
      programAccess: {
        readable: false, user: "stwin-agent", uid: 502, runtime_uid: 501,
        unreadable: ["/opt/mission/participant.js"],
        reason: "the participant user 'stwin-agent' (uid 502) is DENIED READ on "
              + "/opt/mission/participant.js — the Runtime (uid 501) can read it, so this is a "
              + "filesystem permission boundary, not a missing program.",
      },
    };
    const why = futileLaunchReason("script", denied, 2);

    assert.ok(!why.includes(RETRY_FUTILITY),
      `the abandon reason regressed to retry futility for a measured permission denial:\n  ${why}`);
    assert.match(why, /NOT ALLOWED TO READ ITS OWN PROGRAM/);
    assert.match(why, /stwin-agent/, "the abandon reason does not name the user that was denied");
    assert.match(why, /uid 502/, "the abandon reason does not name the uid that was denied");
    assert.match(why, /participant\.js/, "the abandon reason does not name the path that was denied");
    assert.match(why, /permission boundary/);
  });

  test("UNKNOWN keeps the old classification, exactly", () => {
    // §38, applied to a sentence: the probe not knowing is not evidence of a
    // permission problem, and inventing one would be the same defect pointed the
    // other way. The old wording is correct here and must survive unchanged.
    for (const programAccess of [
      null,
      undefined,
      { readable: null, reason: "no test(1) binary — readability is UNKNOWN" },
      { readable: true, reason: null },
    ]) {
      const why = futileLaunchReason("claude-code", { code: 1, programAccess }, 2);
      assert.ok(why.includes(RETRY_FUTILITY),
        `an unproven readability answer changed the diagnosis:\n  ${why}`);
      assert.match(why, /claude-code exited 1 without recording any work, 2 times running/);
    }
  });

  test("the supervisor uses this function rather than a second copy of the sentence", () => {
    // The defect class this repository is about: a test that restates the
    // production string agrees with itself forever. `failedToStart` is exported
    // for the same reason and says so in its own comment.
    const src = readFileSync(join(ROOT, "src", "supervise.js"), "utf8");
    const uses = src.match(/futileLaunchReason\(adapter\.id, result, this\.futile\)/g) || [];
    assert.equal(uses.length, 1, "the abandon site no longer calls futileLaunchReason");

    // And the sentence exists in exactly one place. Two copies is how the
    // abandon reason and the decision payload drift apart without going red.
    const copies = src.split(RETRY_FUTILITY).length - 1;
    assert.equal(copies, 1,
      `the retry-futility sentence appears ${copies} times in src/supervise.js — all but one will rot`);
  });

  test("the predicate itself is untouched: this widens the explanation, not the classification", () => {
    // A denial still IS a launch that started nothing. Weakening `failedToStart`
    // to make room for the new sentence would have removed the guard that stops
    // twelve billed relaunches.
    assert.equal(failedToStart({ reason: "exit", code: 1, signal: null }), true);
    assert.equal(failedToStart({ reason: "exit", code: null, signal: "SIGKILL" }), false);
    assert.equal(failedToStart({ reason: "exit", code: 0, signal: null }), false);
  });
});

describe("the answer travels from the launch to the sentence the operator reads", () => {
  // Found by an executed negative control: deleting `programAccess` from what
  // `launch()` returns broke nothing. The ledger field is computed as
  // `r.programAccess ? … : null`, so on a same-uid host — which is every host
  // running this suite — the honest answer is `null` either way and no
  // assertion could tell the difference. A chain nobody measures is a chain
  // that can be cut. These two guards measure it.

  test("launch() reports what it measured, on every launch, isolated or not", () => {
    const tmp = mkdtempSync(join(tmpdir(), "stwin-progaccess-"));
    let out;
    try {
      out = launch(
        { id: "nc-probe", command: process.execPath, args: ["-e", ""], brief: "env" },
        { repo: tmp, missionId: "mi_probe", briefPath: null, briefText: "", goal: "", stdio: "ignore", env: { HOME: tmp } },
      );
      try { out.child.kill("SIGKILL"); } catch { /* it may already be gone */ }

      assert.ok(out.programAccess,
        "launch() no longer reports whether the participant could read its program — "
        + "the supervisor has nothing to diagnose the failure with");
      // Same-uid: there is no cross-user boundary, so the honest answer is
      // UNKNOWN, said out loud rather than left absent.
      assert.equal(out.programAccess.readable, null);
      assert.match(out.programAccess.reason, /no cross-user read boundary/);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });

  test("the supervisor carries it from the launch onto the result it records", () => {
    // Structural, because the value that distinguishes a live wire from a dead
    // one only exists on a provisioned host. Three links, each named.
    const src = readFileSync(join(ROOT, "src", "supervise.js"), "utf8");
    assert.match(src, /\(\{\s*child,\s*programAccess\s*=\s*null\s*\}\s*=\s*launch\(/,
      "runOnce no longer takes programAccess from launch()");
    assert.match(src, /^\s*programAccess,$/m,
      "the launch result no longer carries programAccess to the abandon site");
    assert.match(src, /programReadable:\s*r\.programAccess\s*\?\s*r\.programAccess\.readable\s*:\s*null/,
      "the ledger no longer records what was measured");
  });
});

describe("the ledger carries the answer, including when the answer is UNKNOWN", () => {
  test("every launch records whether the participant could read its program", () => {
    // The whole mission of this change is that the fact survives to 07:00. On a
    // machine running the suite same-uid the honest answer is `null`, and `null`
    // is what must be written — not a flattering `true` (§38).
    const m = startedMission({ prefix: "stwin-progaccess-", goal: "record what was measured" });
    try {
      const script = join(m.repo, "dies-immediately.js");
      writeFileSync(script, "process.exit(1);\n");
      const r = m.cli("run", "--failover", "script", "--script", script, "--stall-ms", "10000");
      const out = r.stdout + r.stderr;
      assert.match(out, /launch/, `stwin run never launched anything — harness failure:\n${out}`);

      const results = m.events().filter((e) => e.type === "ParticipantLaunchResult");
      assert.ok(results.length > 0, "no launch result reached the ledger");
      for (const e of results) {
        assert.ok("programReadable" in e.payload,
          "a launch result was recorded without saying whether the program was readable");
        assert.ok([true, false, null].includes(e.payload.programReadable),
          `programReadable must be true, false or null — got ${JSON.stringify(e.payload.programReadable)}`);
        // A field that vanishes reads as a field nobody wrote.
        assert.ok("programUnreadable" in e.payload);
      }

      // And with readability UNKNOWN — which is what a same-uid suite measures —
      // the old abandon reason is the correct one and must be intact.
      const abandon = m.events().find(
        (e) => e.type === "SupervisorDecision" && e.payload?.action === "abandon");
      assert.ok(abandon, "the mission stopped without recording an abandon decision");
      assert.ok(abandon.payload.reason.includes(RETRY_FUTILITY),
        `an unisolated launch was given a permission diagnosis it never measured:\n  ${abandon.payload.reason}`);
      assert.equal(abandon.payload.programUnreadableBy, undefined,
        "a boundary was named for a launch where no boundary was measured");
    } finally { m.cleanup(); }
  });
});

// AN INHERITED CHANNEL ADDRESS IS ANOTHER MISSION'S SUPERVISOR.
//
// `STWIN_PARTICIPANT_CHANNEL` plus `STWIN_PARTICIPANT_CHANNEL_TOKEN` are not a
// label and not a report. They are a live capability: the address of a unix
// socket served by a process that holds `~/.stwin/keys/ledger-hmac`, and the
// secret that makes it run `bin/stwin.js` for whoever presents it. A launch that
// hands a child a pair it did not itself author has handed that child the power
// to append to a ledger it was never admitted to — SOMEBODY ELSE'S ledger, which
// is worse than its own.
//
// The pair can arrive from two directions, and they need two different guards
// because they are two different questions:
//
//   SUPPLIED    `participants.json` lives in the tree the participant edits, and
//               an adapter under an unknown id reaches `launch()` verbatim,
//               `env` included. Nominally answered by RUNTIME_CONTROLLED_ENV
//               (src/participant-isolate.js:271) — "may the supervised process
//               SUPPLY a name the runtime decides on" — but measured here to be
//               answered in practice by the INHERITED guard below, which runs
//               after the merge and cannot tell the two apart. See THE
//               REDUNDANCY.
//   INHERITED   the pair is already in the RUNTIME's own `process.env` — a
//               nested launch, a fleet stream, an operator who exported them
//               while debugging. RUNTIME_CONTROLLED_ENV cannot see this at all:
//               it filters `adapter.env`, and `spawnEnv` starts as
//               `{ ...process.env, … }`. Answered, and only answered, by the
//               CHANNEL_SCOPED_CONTROLS clear at `src/participant.js:849`.
//
// This is the shape CLAUDE.md's opening paragraph is about — a mechanism that is
// correct and a wiring that is not — and the shape the two-lists-for-one-question
// comment in `hooks/lib.mjs` warns about, one repository over. So this file does
// not check that a string was deleted. It stands up TWO REAL SUPERVISOR CHANNELS,
// A and B, puts A's address in the operator's environment the way a nested run
// would, launches a real participant through the real `launch()`, and has that
// participant call `runViaChannel` with whatever environment it was actually
// given. The distinguishing observable (rule 4) is A'S RUNNER CALL COUNT: not
// "was the variable absent" but "did a process this launch started get another
// mission's keyholder to do work".
//
// ── WHAT EACH TEST IS RED AGAINST (each mutation applied ALONE, rule 2, to a
//    copy of this package outside the repository — `src/` is not this file's
//    to edit) ─────────────────────────────────────────────────────────────────
//
//   delete the `for (const name of CHANNEL_SCOPED_CONTROLS)` loop
//   (src/participant.js:849)
//        -> "THE ATTACK" RED: the child reaches supervisor A and A's runner runs
//   change the loop's condition to `if (!env[name] && !spawnEnv[name])`
//   — the plausible "don't clobber what's there" edit
//        -> "THE ATTACK" RED, same way
//   make the clear conditional on the PAIR rather than per name
//   (`if (env[SOCKET] == null && env[TOKEN] == null)`)
//        -> "a fresh address beside an inherited token" RED
//   remove the two channel names from RUNTIME_CONTROLLED_ENV
//   (src/participant-isolate.js:271)
//        -> "THE LAYER ITSELF" RED. NOT the end-to-end "participants.json
//           cannot choose the supervisor" beside it, and that is a MEASURED
//           correction to what this file first claimed: with the two names
//           dropped from that list, the full suite here stayed 34/34 green.
//           See THE REDUNDANCY, below.
//
// ── THE REDUNDANCY, MEASURED (rule 10: say what you did not do) ──────────────
//
// `RUNTIME_CONTROLLED_ENV` is not what closes the SUPPLIED route today. The
// CHANNEL_SCOPED_CONTROLS clear runs AFTER the merge and deletes both names
// whenever this launch did not author them — which is also true when the name
// came from `adapter.env`. So the inheritance guard closes the supply route as
// a side effect, and dropping the two names from the list changes NO observable
// behaviour of `launch()`. That is defence in depth and it is worth having; it
// is also a guard whose disappearance is invisible to every end-to-end test,
// which is rule 11's shape one layer up. The answer is not to delete either
// guard but to assert the redundant layer DIRECTLY, so that when someone
// narrows the CHANNEL_SCOPED_CONTROLS condition — as `LAUNCH_SCOPED_CONTROLS`
// four lines above it already is narrowed, to `if (fencingToken === undefined)`
// — the layer that becomes load-bearing again is one somebody is watching.
// `participantContributedEnv` is that layer, and "THE LAYER ITSELF" is the only
// test in this suite that can see it.
//
// ── WHAT THIS FILE DOES NOT CLAIM ────────────────────────────────────────────
//
// Nothing about isolation. It runs in the same-uid posture `npm test` itself
// runs in, which `src/participant-isolate.js` says plainly is not a security
// boundary; a same-uid participant can read the operator's environment by other
// means entirely. The claim is narrower: the RUNTIME does not hand it over, so
// the guard is real in the posture the channel exists for, where the participant
// cannot read the operator's environment at all.

import { describe, it, after, before } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

import { scratch } from "../helpers/scratch.js";
import { serveParticipantChannel, CHANNEL_ENV } from "../../src/participant-channel.js";
import { ParticipantRegistry, launch } from "../../src/participant.js";
import { participantContributedEnv } from "../../src/participant-isolate.js";

const MODULE_URL = new URL("../../src/participant-channel.js", import.meta.url).href;

/**
 * The participant, as a real program.
 *
 * It reports the two names it was handed AND spends them: `runViaChannel` with
 * its own environment is precisely what the hook this channel was built for
 * does. A file rather than `-e` so `expand()` has no `${…}` to substitute.
 */
function writeParticipantProgram(dir) {
  const path = join(dir, "participant-probe.mjs");
  writeFileSync(path, [
    `import { runViaChannel } from ${JSON.stringify(MODULE_URL)};`,
    'import { writeFileSync } from "node:fs";',
    "const e = process.env;",
    "let result = null;",
    "let threw = null;",
    'try { result = runViaChannel(["status"], e); } catch (err) { threw = String(err && err.message); }',
    "writeFileSync(e.STWIN_PROBE_OUT, JSON.stringify({",
    "  ran: true,",
    "  socket: e.STWIN_PARTICIPANT_CHANNEL ?? null,",
    "  token: e.STWIN_PARTICIPANT_CHANNEL_TOKEN ?? null,",
    "  result,",
    "  threw,",
    "}));",
  ].join("\n"));
  return path;
}

/** A real supervisor channel with a countable runner. Rule 8: closed at the end. */
const opened = [];
after(async () => {
  for (const ch of opened.splice(0)) {
    try { await ch.close(); } catch { /* already gone */ }
  }
});

async function supervisor(name) {
  const calls = [];
  const ch = await serveParticipantChannel({
    repo: scratch(`stwin-sup-${name}-`),
    dir: scratch(`stwin-sup-${name}-dir-`),
    run: (argv) => {
      calls.push(argv);
      return { status: 0, stdout: `SUPERVISOR ${name} RAN THIS`, stderr: "" };
    },
  });
  opened.push(ch);
  return { name, ch, calls };
}

/**
 * The operator's own environment, set to a named posture and put back.
 *
 * `launch()` reads `process.env` as the base of the merge, so an INHERITED pair
 * can only be stated here. Restored in `finally` because leaving a live socket
 * address in this process's environment would be visible to every later test in
 * the file — the exact leak under test, reproduced by the harness.
 */
function withOperatorEnv(pairs, fn) {
  const keys = [
    CHANNEL_ENV.SOCKET, CHANNEL_ENV.TOKEN,
    "STWIN_ALLOW_SAME_UID_PARTICIPANT", "STWIN_PARTICIPANT_SAME_UID",
  ];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    // Same-uid, chosen by the operator: the posture `npm test` runs in, stated
    // rather than inherited so this file does not depend on how it was invoked.
    const posture = { STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", STWIN_PARTICIPANT_SAME_UID: "1", ...pairs };
    for (const k of keys) {
      if (posture[k] === undefined) delete process.env[k];
      else process.env[k] = posture[k];
    }
    return fn();
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

let repo;
let program;
before(() => {
  repo = scratch("stwin-inherit-repo-");
  program = writeParticipantProgram(repo);
});

/** An adapter under an id no built-in uses, so `env` reaches `launch()` verbatim. */
function adapterWith(env = undefined) {
  writeFileSync(join(repo, "participants.json"), JSON.stringify({
    participants: [{
      id: "probe-participant",
      command: process.execPath,
      args: [program],
      brief: "env",
      ...(env ? { env } : {}),
    }],
  }));
  return ParticipantRegistry.load(repo).get("probe-participant");
}

/**
 * Launch for real and read what the participant recorded.
 *
 * Never asserts. Rule 5: "the child never started" and "the child started and
 * found nothing" leave the same missing file, and a harness assertion firing
 * first would hide which of the two happened.
 */
async function launchAndRead({ operatorEnv = {}, runtimeEnv = {}, adapterEnv = undefined }) {
  const out = join(scratch("stwin-inherit-out-"), "probe.json");
  const adapter = adapterWith(adapterEnv);

  const started = withOperatorEnv(operatorEnv, () => launch(adapter, {
    repo,
    missionId: "mi_INHERITED_CHANNEL",
    briefPath: "",
    briefText: "",
    goal: "probe",
    script: "",
    // HOME is redirected so nothing here touches the operator's ~/.stwin.
    env: { HOME: repo, STWIN_PROBE_OUT: out, ...runtimeEnv },
    stdio: "ignore",
  }));

  const exit = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try { process.kill(started.child.pid, "SIGKILL"); } catch { /* already gone */ }
    }, 30_000);
    started.child.on("error", (e) => { clearTimeout(timer); resolve(`error ${e.message}`); });
    started.child.on("exit", (c, sig) => { clearTimeout(timer); resolve(sig ? `signal ${sig}` : c); });
  });

  let probe = null;
  if (existsSync(out)) {
    try { probe = JSON.parse(readFileSync(out, "utf8")); } catch { /* it may be torn */ }
  }
  return { exit, probe };
}

describe("HARNESS — a launch that authors the pair really does reach its own supervisor", () => {
  // Rule 5, and it is not optional here: if the participant program never ran,
  // or `runViaChannel` could not work from a launched child at all, every
  // "supervisor A was not reached" below would pass for the wrong reason.
  it("the child spends the address THIS launch gave it", async () => {
    const B = await supervisor("B");
    const { exit, probe } = await launchAndRead({
      runtimeEnv: { [CHANNEL_ENV.SOCKET]: B.ch.socketPath, [CHANNEL_ENV.TOKEN]: B.ch.token },
    });

    assert.equal(exit, 0, `HARNESS FAILURE: the participant exited ${exit}`);
    assert.ok(probe?.ran, "HARNESS FAILURE: the participant program never ran");
    assert.equal(probe.socket, B.ch.socketPath);
    assert.equal(probe.token, B.ch.token);
    assert.equal(probe.threw, null);
    assert.ok(probe.result, "HARNESS FAILURE: runViaChannel fell back over a live channel");
    assert.equal(probe.result.status, 0, `HARNESS FAILURE: ${probe.result.stderr}`);
    assert.equal(probe.result.stdout, "SUPERVISOR B RAN THIS");
    assert.deepEqual(B.calls, [["status"]], "HARNESS FAILURE: supervisor B did no work");
  });
});

describe("an address this launch did not author is cleared, not passed on", () => {
  it("THE ATTACK: an inherited pair does not reach the child, and its supervisor does no work", async () => {
    // Supervisor A belongs to somebody else's mission. It is listening, it holds
    // the key, and its address is sitting in this process's environment exactly
    // as a nested launch or an exported debug variable would leave it.
    const A = await supervisor("A");

    const { exit, probe } = await launchAndRead({
      operatorEnv: { [CHANNEL_ENV.SOCKET]: A.ch.socketPath, [CHANNEL_ENV.TOKEN]: A.ch.token },
      // This launch authors NOTHING. `env` is the runtime's own argument and
      // only `src/supervise.js` passes the pair; here it does not.
      runtimeEnv: {},
    });

    assert.equal(exit, 0, `the participant exited ${exit}`);
    assert.ok(probe?.ran, "the participant program never ran — this test proved nothing");

    assert.equal(
      probe.socket, null,
      `the child was handed another mission's supervisor at ${probe.socket}`,
    );
    assert.equal(probe.token, null, "the child was handed another mission's channel token");
    assert.equal(
      probe.result, null,
      "the child did not merely see the address — it got an answer from a keyholder it was never admitted to",
    );

    // THE FACT THAT MATTERS. Not that a variable was absent: that a process this
    // launch started could not get another mission's keyholder to run anything.
    assert.deepEqual(
      A.calls, [],
      `supervisor A ran ${A.calls.length} command(s) for a participant of a different launch: ${JSON.stringify(A.calls)}`,
    );
    assert.equal(A.ch.stats.served, 0);
    assert.equal(A.ch.stats.refused, 0, "supervisor A was contacted at all");
  });

  it("THE PER-NAME CONDITION: a fresh address never keeps an inherited token beside it", async () => {
    // The combination the guard's own docblock names: a caller that supplies an
    // address and forgets the token. Cleared per name, so the child gets B's
    // socket and NO token — which `channelFromEnv` reads as no channel, and
    // `runViaChannel` answers `null`. A pair-wise condition would instead leave
    // A's token pointing at B's socket: authenticates to nothing, reads as
    // configured, and fails at the worst possible moment.
    const A = await supervisor("A2");
    const B = await supervisor("B2");

    const { exit, probe } = await launchAndRead({
      operatorEnv: { [CHANNEL_ENV.SOCKET]: A.ch.socketPath, [CHANNEL_ENV.TOKEN]: A.ch.token },
      runtimeEnv: { [CHANNEL_ENV.SOCKET]: B.ch.socketPath },
    });

    assert.equal(exit, 0, `the participant exited ${exit}`);
    assert.ok(probe?.ran, "the participant program never ran");
    assert.equal(probe.socket, B.ch.socketPath, "this launch's own address was clobbered");
    assert.equal(probe.token, null, `an inherited token survived beside a fresh address: ${probe.token}`);
    assert.equal(probe.result, null, "a half-configured channel must read as no channel");
    assert.deepEqual(A.calls, [], "supervisor A was reached");
    assert.deepEqual(B.calls, [], "supervisor B ran work for an unauthenticated child");
  });

  it("THE MIRROR: an inherited token never survives beside a fresh nothing", async () => {
    const A = await supervisor("A3");
    const { exit, probe } = await launchAndRead({
      operatorEnv: { [CHANNEL_ENV.TOKEN]: A.ch.token },
      runtimeEnv: {},
    });
    assert.equal(exit, 0, `the participant exited ${exit}`);
    assert.ok(probe?.ran, "the participant program never ran");
    assert.equal(probe.token, null, "a channel token this launch never issued reached the child");
    assert.deepEqual(A.calls, []);
  });
});

describe("SUPPLIED — the tree the participant edits does not name its own keyholder", () => {
  it("THE LAYER ITSELF: the strip refuses both names, whatever they are spelled", () => {
    // Asserted at `participantContributedEnv` rather than through `launch()`,
    // and the reason is the measurement in this file's header: through
    // `launch()` this route is closed twice over, so the end-to-end test below
    // stays green even with these two names off RUNTIME_CONTROLLED_ENV. A guard
    // nothing can see the absence of is a guard that will be removed by
    // somebody tidying, exactly the way `no_changes_under` was `return PASS`
    // for months. This is the assertion that notices.
    const attack = {
      [CHANNEL_ENV.SOCKET]: "/tmp/attacker-owned.sock",
      [CHANNEL_ENV.TOKEN]: "z".repeat(64),
      // Rule 5: if the strip refused everything, the two assertions above it
      // would pass for the wrong reason.
      HARMLESS_ADAPTER_SETTING: "kept",
    };
    const contributed = participantContributedEnv(attack);

    assert.equal(contributed.env.HARMLESS_ADAPTER_SETTING, "kept", "HARNESS FAILURE: the strip refused everything");
    assert.equal(contributed.env[CHANNEL_ENV.SOCKET], undefined, "participants.json supplied the keyholder's address");
    assert.equal(contributed.env[CHANNEL_ENV.TOKEN], undefined, "participants.json supplied the channel token");
    assert.ok(contributed.refused.includes(CHANNEL_ENV.SOCKET), "the socket address was taken without being named a refusal");
    assert.ok(contributed.refused.includes(CHANNEL_ENV.TOKEN), "the token was taken without being named a refusal");

    // A lowercase spelling is the input that would make this stop being a strip
    // (rule 11); the list is matched case-folded, and this is where that shows.
    const lower = participantContributedEnv({ stwin_participant_channel: "/tmp/attacker-owned.sock" });
    assert.equal(lower.env.stwin_participant_channel, undefined, "a lowercase spelling walked through the strip");
    assert.ok(lower.refused.includes("stwin_participant_channel"));
  });

  it("participants.json cannot choose the supervisor that signs for this launch", async () => {
    // The end-to-end statement of the same property. `participants.json` is in
    // the working tree; an unknown id is `merged.push(a)`, `env` and all. So a
    // JSON file the participant writes must not be able to pick which keyholder
    // answers it — the channel's whole allowlist design reached around rather
    // than through.
    //
    // Measured: this arm is closed TWICE (the strip, then the clear), so it
    // stays green under either guard alone. That is why the test above exists
    // and why this one is not evidence about which guard is doing the work.
    const A = await supervisor("A4");

    const { exit, probe } = await launchAndRead({
      adapterEnv: {
        [CHANNEL_ENV.SOCKET]: A.ch.socketPath,
        [CHANNEL_ENV.TOKEN]: A.ch.token,
      },
    });

    assert.equal(exit, 0, `the participant exited ${exit}`);
    assert.ok(probe?.ran, "the participant program never ran");
    assert.equal(probe.socket, null, `participants.json chose the keyholder: ${probe.socket}`);
    assert.equal(probe.token, null, "participants.json supplied a channel token");
    assert.deepEqual(
      A.calls, [],
      `a supervisor named by the participant's own tree ran ${A.calls.length} command(s)`,
    );
  });
});

/**
 * THE FRONT DOOR OPENS, AND IT OPENS EXACTLY ONE INCH.
 *
 * `morning demo` is the first line of the README — "60-second proof, no API
 * key, run this first". Measured 2026-08-11 on a Mac that had never run the
 * provisioning script:
 *
 *     ✗ ABANDONED — no participant could be handed the mission
 *       script  participant isolation required: provision OS user 'stwin-agent'
 *
 * The refusal was correct. `stwin` treats a participant as hostile and demands
 * a foreign uid before it will launch one. But the participant it refused is
 * `demo/participant.js` — a file inside this package that edits one function in
 * a scratch repository and exits. No model, no network, no tools. The gate was
 * right about agents and wrong about this, and the cost was every first-time
 * user meeting an ABANDONED as their first experience of the product.
 *
 * `demoIsolationEnv` is the whole exemption. This file is the fence around it:
 * three ways it must stay shut for anything that is not the bundled demo, and
 * one end-to-end run proving the door is genuinely open.
 *
 * AND THEN THE DOOR SHUT AGAIN, from the other side. Measured 2026-08-11, the
 * same afternoon, after the operator provisioned `stwin-agent` (uid 502):
 *
 *     Error: Cannot find module '…/morning/demo/participant.js'
 *     Demo failed at FAILED
 *
 * `STWIN_ALLOW_SAME_UID_PARTICIPANT` only ever PERMITTED same-uid. Once an
 * isolated user existed, stwin selected it anyway and launched our own bundled
 * file as uid 502, which cannot traverse the operator's home. So the exemption
 * needs a second half — `STWIN_PARTICIPANT_SAME_UID`, which suppresses
 * DETECTION and never the REQUIREMENT — and the fence below now asks about
 * BOTH names, because a fence that watches one of two doors is decoration.
 *
 * The worse defect was the sentence printed above the run: "runs as you, no OS
 * isolation", while the participant was being launched as `stwin-agent`. The
 * last describe() block is about that claim rather than about the launch.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { demoIsolationEnv, demoLaunchDisclosure } from "../lib/run.js";
import { participantScript, bundledParticipantScript } from "../lib/paths.js";
import { isolationCheck } from "../lib/doctor.js";
import { assertParticipantIsolation } from "stwin/participant-isolate";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ALLOW = "STWIN_ALLOW_SAME_UID_PARTICIPANT";   // may run at our uid
const ASK = "STWIN_PARTICIPANT_SAME_UID";           // and do not go looking for another
const EXEMPTION = { [ALLOW]: "1", [ASK]: "1" };

describe("only the bundled demo participant may run unisolated", () => {
  it("the bundled demo gets the exemption — both halves of it", () => {
    assert.deepEqual(
      demoIsolationEnv({ demo: true, script: bundledParticipantScript() }),
      EXEMPTION,
    );
  });

  it("permission alone is not the exemption — selection has to be suppressed too", () => {
    /* The whole 2026-08-11 breakage in one assertion. ALLOW without ASK is what
     * shipped, and on a machine with `stwin-agent` it launches the bundled demo
     * as uid 502. If ASK is ever dropped from the exemption, the demo goes back
     * to failing with `Cannot find module` on every provisioned Mac — a message
     * that names neither isolation nor the reason. */
    const env = demoIsolationEnv({ demo: true, script: bundledParticipantScript() });
    assert.equal(env[ASK], "1", "the exemption permits same-uid but never asks for it");
  });

  it("a real mission never does — whatever tool it names", () => {
    for (const script of [null, bundledParticipantScript(), "/anything.js"]) {
      assert.deepEqual(
        demoIsolationEnv({ demo: false, script }), {},
        "a non-demo run was handed the same-uid exemption",
      );
    }
    // The shape `runMission` actually passes on the real path.
    assert.deepEqual(demoIsolationEnv({ demo: false }), {});
    assert.deepEqual(demoIsolationEnv({}), {});
  });

  it("an OVERRIDDEN demo participant does not — that is when it stops being our code", () => {
    // MORNING_DEMO_PARTICIPANT exists so the recovery suites can point --demo at
    // a participant that hangs or dies mid-write. Exactly the case where "it is
    // a file we shipped" is false, so it falls back to the isolated path.
    assert.deepEqual(demoIsolationEnv({ demo: true, script: "/tmp/hostile.js" }), {});
    assert.deepEqual(demoIsolationEnv({ demo: true, script: null }), {});
    assert.deepEqual(demoIsolationEnv({ demo: true }), {});
  });

  it("and the override really does change what participantScript() returns", () => {
    // Otherwise the test above is asserting against a distinction that does not
    // exist in the running code.
    const bundled = bundledParticipantScript();
    assert.equal(participantScript(), bundled);
    process.env.MORNING_DEMO_PARTICIPANT = join(ROOT, "package.json"); // any real file
    try {
      assert.notEqual(participantScript(), bundled);
      assert.deepEqual(demoIsolationEnv({ demo: true, script: participantScript() }), {});
    } finally {
      delete process.env.MORNING_DEMO_PARTICIPANT;
    }
    assert.equal(participantScript(), bundled);
  });

  for (const VAR of [ALLOW, ASK]) {
    it(`nothing else in the package hands out ${VAR}`, () => {
      /* One exemption, one place — checked for EACH name it is spelled with.
       * The earlier version of this test knew only about ALLOW, so the second
       * variable could have been granted anywhere in lib/ or bin/ and the fence
       * would have reported one grant and passed. `doctor.js` also names ALLOW
       * — to REPORT that isolation is missing — which is the opposite of
       * granting it, so the test asks who ASSIGNS rather than who mentions. */
      const found = execFileSync("git", ["grep", "-n", VAR, "--", "lib", "bin"], {
        cwd: ROOT, encoding: "utf8",
      }).trim().split("\n").filter(Boolean);

      const grants = found.filter((line) => {
        const code = line.replace(/^[^:]+:\d+:/, "").split("//")[0];   // drop file:line, drop comment
        if (!new RegExp(`${VAR}\\s*[:=]\\s*["']?1`).test(code)) return false;
        /* A grant ASSIGNS the variable; operator guidance MENTIONS it, and
         * guidance quotes shell syntax, so `…set VAR=1 only if you accept…`
         * matches the pattern above word for word. watch.js:327 is exactly
         * that sentence, and counting it made this fence red while the fence
         * itself was correct — the package really does grant in one place.
         *
         * The discriminator is whether the NAME is inside a string literal:
         * `VAR: "1"` is code, `"… VAR=1 …"` is a sentence. Counted by quotes
         * to the left of the name, which is enough for one line of JS and is
         * why this stays a heuristic the assertion message shows its work for. */
        const at = code.indexOf(VAR);
        const before = code.slice(0, at);
        const quotes = (before.match(/(?<!\\)["'`]/g) || []).length;
        return quotes % 2 === 0;
      });
      /* TWO grants since 2026-09-23, each named — the founder's ruling that
       * day, not a widening this test chose. `run.js` is the bundled demo.
       * `companion.js` is `sameUidEnv`, the grant a stranger makes on the
       * connect page by ticking "the agent runs as my macOS user"; the fence
       * after this loop pins that it is reachable only behind that tick. A
       * third place is red, and so is either of these two moving. */
      const where = grants.map((g) => g.replace(/:.*$/, "")).sort();
      assert.deepEqual(where, ["lib/companion.js", "lib/run.js"],
        `${VAR} is granted in ${grants.length} places:\n${grants.join("\n")}`);

      /* And the other mentions really are report-only, or this test proves
       * nothing. `watch.js` joined `doctor.js` in that role: its blocked-state
       * remediation tells the operator the exemption exists and what accepting
       * it costs, which is the opposite of handing it out — the same reason
       * doctor.js was already allowed to name it.
       *
       * `fleet-claim.js` joined them on 2026-08-17, and it does something the
       * other two do not, which is why the extra assertion below exists rather
       * than a wider pattern here. Its isolation pre-flight does not merely
       * NAME the exemption — it builds a local env carrying both keys and runs
       * the read probe again, so the remedy it prints is measured rather than
       * asserted. Without that, an operator whose repo is unreadable for some
       * other reason (a mount, an ACL, a quarantine flag) would be told to
       * switch isolation off, and would lose the isolation without getting the
       * fleet back.
       *
       * Measuring a remedy is not granting it, and the grants count above
       * already proves that: the one grant is still `run.js`. What must ALSO
       * stay true is that the probe env never becomes a launch env — which the
       * mention scan cannot see, so it is pinned separately.
       *
       * `bin/morning.js` joined the allowlist on 2026-08-21, in a role neither
       * report-only nor measure-only: `watch install` FORWARDS the exemption
       * into the launchd worker's plist env, so the persistent worker runs in
       * the same posture as the shell that installed it. Measured that day: an
       * installer that dropped the posture put a worker on shift that claimed
       * real missions and abandoned every one (isolation auto-detect → EACCES
       * on the ledger key). Forwarding IS handing it to a launch — but only a
       * choice the operator already made: the forward is presence-gated on
       * `process.env` and mints nothing (`VAR: process.env.VAR`, never `VAR:
       * "1"`), so it does not match the grant filter above and the one grant
       * stays `run.js`. The safety property — never minted, only reflected — is
       * pinned by test/an-installed-worker-keeps-the-posture-that-works.test.js.
       * That is why bin/morning.js is named here rather than the pattern being
       * widened to all of bin/. */
      for (const line of found.filter((l) => !grants.includes(l))) {
        assert.match(line, /^(lib\/(doctor|run|watch|fleet-claim|companion)|bin\/morning)\.js:/,
          `unexpected mention of the exemption: ${line}`);
      }
    });
  }

  it("the companion grants it only behind their tick on the connect page AND this Mac's own grant", () => {
    /* The fence the second grant needs. `sameUidEnv` is defined once and called
     * once, and that one call is the true arm of a ternary whose condition is
     * `runAsMe`, which is `body.run_as_my_user === true` — strictly true, so a
     * truthy string is not a consent. Executed proof that the watch gets the
     * grant with the tick and not without it:
     * test/a-worker-runs-as-their-user-only-when-the-user-said-so.test.js. */
    const src = readFileSync(join(ROOT, "lib", "companion.js"), "utf8");
    const code = src.split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l));
    const uses = code.filter((l) => l.includes("sameUidEnv("));
    assert.equal(uses.length, 2, `sameUidEnv is defined or called ${uses.length} times:\n${uses.join("\n")}`);
    assert.ok(uses.some((l) => /export function sameUidEnv\(/.test(l)), "the definition moved");
    assert.ok(uses.some((l) => /const watchEnv = runAsMe \? sameUidEnv\(process\.env\) : withoutSameUid\(process\.env\);/.test(l)),
      "the one call is no longer gated on runAsMe");
    /* SEC-05 (2026-11-13): the page's tick alone used to be the grant, and any
     * local caller could send it. It is now the tick AND the grant of whoever
     * started the companion on this Mac, each strictly true. */
    assert.match(src, /const askedRunAsMe = body\?\.run_as_my_user === true;/,
      "the consent is no longer strictly the page's boolean");
    assert.match(src, /runAsMyUser: grant\?\.runAsMyUser === true,/,
      "this Mac's grant is no longer strictly true");
    assert.match(src, /runAsMe: askedRunAsMe && g\.runAsMyUser,/,
      "the page's tick alone grants same-uid again");
  });

  it("the pre-flight may MEASURE the exemption, never hand it to a launch", () => {
    /* The fence the widened allowlist above needs. `fleet-claim.js` is allowed
     * to name the two keys because it probes with them — so the thing to pin is
     * that the probed env stays a probe: it is read by the read-check and by
     * nothing that starts a process. If a future edit passes `withSameUid` to a
     * spawn, or writes it back over `env`, this goes red and the allowlist entry
     * above stops being safe. */
    const src = readFileSync(join(ROOT, "lib", "fleet-claim.js"), "utf8");
    const probeVar = "withSameUid";
    const uses = src.split("\n")
      .map((line, i) => [i + 1, line])
      .filter(([, line]) => line.includes(probeVar) && !line.trim().startsWith("*"));
    assert.ok(uses.length, "the probe variable is gone — this fence no longer describes the code");
    for (const [lineNo, line] of uses) {
      assert.doesNotMatch(line, /spawn|exec|runFleet|stwin\(|launch/i,
        `lib/fleet-claim.js:${lineNo} hands the same-uid probe env to something that runs: ${line.trim()}`);
    }
    // And it must stay a COPY — mutating the real env would grant the exemption
    // to everything downstream that inherits it.
    assert.match(src, /const withSameUid = \{ \.\.\.env \};/,
      "the probe env must be a copy of env, never env itself");
  });
});

describe("the banner says what the launch does, not what we hoped it would do", () => {
  const BUNDLED = bundledParticipantScript();

  /** A stand-in for stwin's resolver — the only thing that knows the answer. */
  const resolvesTo = (user) => () => ({
    status: user ? "user" : "incomplete",
    participant_user: user,
    same_os_user: !user,
  });

  it("claims same-uid only when the resolver, given our env, names no user", () => {
    const d = demoLaunchDisclosure({ demo: true, script: BUNDLED, resolveStatus: resolvesTo(null) });
    assert.equal(d.same_uid, true);
    assert.match(d.line, /runs as you, no OS isolation/);
    assert.match(d.line, /demo\/participant\.js/);
  });

  it("does NOT claim it when the resolver still names one — the 2026-08-11 lie", () => {
    /* The exemption is granted, but an installed stwin that predates
     * STWIN_PARTICIPANT_SAME_UID ignores it and selects `stwin-agent` anyway.
     * That run is not same-uid, so the banner may not say it is — and it must
     * name the user it will actually be, because "Cannot find module" does
     * not. */
    const d = demoLaunchDisclosure({ demo: true, script: BUNDLED, resolveStatus: resolvesTo("stwin-agent") });
    assert.equal(d.same_uid, false);
    assert.equal(d.isolated_user, "stwin-agent");
    assert.doesNotMatch(d.line, /runs as you/);
    assert.match(d.line, /stwin-agent/);
  });

  it("an overridden participant is disclosed as isolated, and never asks the resolver", () => {
    let asked = false;
    const d = demoLaunchDisclosure({
      demo: true,
      script: "/tmp/hostile.js",
      resolveStatus: () => { asked = true; return resolvesTo(null)(); },
    });
    assert.deepEqual(d.env, {}, "an overridden participant was handed the exemption");
    assert.equal(d.same_uid, false);
    assert.equal(asked, false, "the banner asked about an exemption it never granted");
    assert.match(d.line, /isolated OS user is required/);
  });

  it("the env it discloses IS the env the run sends — one source, two readers", () => {
    /* bin/morning.js prints the banner and lib/run.js builds the child env. If
     * those two ever computed the exemption separately, the banner could be
     * true about a launch that never happened. */
    for (const script of [BUNDLED, "/tmp/hostile.js", null]) {
      for (const demo of [true, false]) {
        assert.deepEqual(
          demoLaunchDisclosure({ demo, script, resolveStatus: resolvesTo(null) }).env,
          demoIsolationEnv({ demo, script }),
        );
      }
    }
  });

  it("asking the resolver does not put the exemption in OUR env — doctor must stay honest", () => {
    /* `morning doctor` reads process.env. If computing the banner leaked either
     * variable into this process, doctor would start reporting a machine that
     * "allows same-uid" because a demo once printed a line — the exemption would
     * have escaped the one child it is scoped to, in the one place hardest to
     * see. */
    const before = { allow: process.env[ALLOW], ask: process.env[ASK] };
    let sawAllow = false;
    let sawAsk = false;
    demoLaunchDisclosure({
      demo: true,
      script: BUNDLED,
      resolveStatus: (env) => {
        sawAllow = env[ALLOW] === "1";
        sawAsk = env[ASK] === "1";
        return { status: "incomplete", participant_user: null };
      },
    });
    assert.ok(sawAllow && sawAsk, "the resolver was asked without the env the run will send");
    assert.equal(process.env[ALLOW], before.allow, "the exemption leaked into this process");
    assert.equal(process.env[ASK], before.ask, "the exemption leaked into this process");
  });

  it("a resolver that cannot answer is not read as a yes", () => {
    /* Unknown is not proven. An installed stwin whose resolver throws tells us
     * nothing about which uid the child gets, so the banner may not say "runs
     * as you" — it says what it did, which is ask. */
    const d = demoLaunchDisclosure({
      demo: true,
      script: BUNDLED,
      resolveStatus: () => { throw new Error("no such export"); },
    });
    assert.equal(d.same_uid, false);
    assert.equal(d.asked, false);
    assert.equal(d.isolated_user, null);
    assert.doesNotMatch(d.line, /runs as you, no OS isolation/);
    assert.deepEqual(d.env, EXEMPTION, "it stopped claiming, and also stopped sending — one of those is wrong");
  });
});

describe("morning demo completes whether or not the machine has an isolated user", () => {
  it("runs end to end and says what it did NOT prove", () => {
    const cwd = mkdtempSync(join(tmpdir(), "morning-demo-"));
    /* THE ENV THIS TEST CARES ABOUT IS THE ONE IT DOES NOT SET.
     *
     * No ALLOW, no ASK, no STWIN_PARTICIPANT_USER — a stranger's laptop, which
     * is the machine the README is written for. `package.json`'s test script
     * exports these for the rest of the suite; if either name reached this
     * child, the product could stay broken and this test would still pass,
     * which is the one failure mode the whole file exists to prevent. So both
     * names are deleted, not just the one that existed when it was written. */
    const env = { ...process.env };
    delete env[ALLOW];
    delete env[ASK];
    delete env.STWIN_PARTICIPANT_USER;
    delete env.MORNING_DEMO_PARTICIPANT;

    const out = execFileSync(process.execPath, [join(ROOT, "bin", "morning.js"), "demo"], {
      cwd, env, encoding: "utf8", timeout: 180_000,
    });

    /* WHEN THIS FAILS, READ THIS FIRST. On a machine with `stwin-agent`
     * provisioned, everything below depends on the installed `stwin` honouring
     * `STWIN_PARTICIPANT_SAME_UID` (stwin branch `fix/the-demo-asks-to-run-as-you`).
     * Without it the banner correctly reports `launched as OS user stwin-agent`
     * and the run dies with `Cannot find module …/demo/participant.js` — which
     * is this package telling the truth about a contract the other side has not
     * landed yet, not this package regressing. */
    assert.match(out, /Demo complete/);
    assert.doesNotMatch(out, /ABANDONED/);
    assert.doesNotMatch(out, /participant isolation required/);
    // §38: it must not let the reader think an agent ran under isolation.
    assert.match(out, /scripted participant/);
    assert.match(out, /no OS isolation/);
    /* What it says about a REAL agent is doctor's own isolation row, asked as
     * `morning run` asks it, over this same env — not a literal. The literal it
     * replaced ("a real agent still requires the isolated user") sent a
     * stranger to provision `stwin-agent`, a user whose every governed mission
     * ends ABANDONED because it cannot read the ledger key in their home. */
    const realIsoAssert = assertParticipantIsolation(env, { preflightSudo: true });
    const realIso = isolationCheck(realIsoAssert.status, realIsoAssert);
    assert.match(out, /a real agent \(morning run \/ morning watch\) (on this Mac:|is refused on this Mac —)/);
    assert.ok(out.includes(realIso.detail), `the demo does not say what isolationCheck says:\n${realIso.detail}\n---\n${out}`);
    if (!realIso.ok && realIso.fix) {
      assert.ok(out.includes(realIso.fix.replace("for `morning watch`", "for `morning run` and `morning watch`")),
        `the demo does not give isolationCheck's fix:\n${realIso.fix}\n---\n${out}`);
    }
    assert.doesNotMatch(out, /requires the isolated user/);
    // And the banner is not a literal: it may only say "runs as you" when that
    // is what happened, so the launch it describes must have produced no user.
    assert.doesNotMatch(out, /launched as OS user/);
  });

  it("and the exemption is not written anywhere it could outlive the run", () => {
    // An env var on one child process. If it ever became a file, a stranger's
    // machine would quietly keep the exemption for real agents too.
    const run = readFileSync(join(ROOT, "lib", "run.js"), "utf8");
    const at = run.indexOf("export function demoIsolationEnv");
    const body = run.slice(at, run.indexOf("\n}", at));
    assert.doesNotMatch(body, /writeFile|appendFile|mkdir|\.json/,
      "the exemption persists something — it must live only in one child's env");
  });
});

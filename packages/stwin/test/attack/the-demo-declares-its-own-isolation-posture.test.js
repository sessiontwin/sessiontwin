/**
 * THE DEMO DECLARES ITS ISOLATION POSTURE, AND THE EXEMPTION CANNOT BE WIDENED.
 *
 * MEASURED 2026-08-11, on this machine, minutes after `stwin-agent` (uid 502)
 * was provisioned exactly as scripts/provision-participant-user.sh instructs:
 *
 *     $ npm run night
 *     Error: Cannot find module '…/demo/participant.js'
 *     ✗ abandon  script exited 1 without recording any work, 2 times running
 *     exit 7
 *
 * The file exists and is tracked. `demo/unattended.sh` declared no isolation
 * posture at all, so `stwin run` inherited auto-detection, launched the demo's
 * own bundled participant as uid 502, and uid 502 cannot traverse the operator's
 * iCloud home. Provisioning the security feature broke the product's overnight
 * demo, and the runtime blamed the participant for it.
 *
 * The fix is an exemption, which means the only interesting question is how far
 * it reaches. It must cover the bundled script and nothing else — and "nothing
 * else" has to be a property of the shape, not a promise in a comment, because
 * the next person to edit this file will not have read the comment.
 *
 * THE PROPERTIES, each tested below:
 *   1. it is a PREFIX on one command, never `export`ed — no other command in the
 *      demo, and no `stwin doctor` in the operator's shell, is affected
 *   2. its subject is the bundled participant, at a path derived from where the
 *      script itself lives, with no environment override
 *   3. it cannot turn a refusal into a launch — the kernel property, asked of
 *      the resolver these two variables actually reach
 *   4. isolation status keeps reporting the machine honestly everywhere else
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  participantIsolationStatus,
  participantIsolationPosture,
  sameUidParticipantAllowed,
  isolationRequired,
} from "../../src/participant-isolate.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEMO = join(ROOT, "demo");

const ALLOW = "STWIN_ALLOW_SAME_UID_PARTICIPANT";   // may run at our uid
const ASK = "STWIN_PARTICIPANT_SAME_UID";           // and do not go looking for another

/** Every demo entry point in package.json's scripts, by file. */
const SCRIPTS = ["run.sh", "unattended.sh", "twin.sh"];

const read = (f) => readFileSync(join(DEMO, f), "utf8");

/** The demos that actually hand a participant to the supervisor. */
function callsStwinRun(body) {
  return /\$\{STWIN\[@\]\}"?\s+run\b/.test(body);
}

describe("every demo says what its isolation posture is", () => {
  test("the scripts this test reasons about still exist", () => {
    // R11: without this, a renamed demo turns every assertion below into a
    // statement about an empty set and the suite stays green.
    for (const f of SCRIPTS) assert.ok(existsSync(join(DEMO, f)), `demo/${f} is gone`);
    assert.equal(SCRIPTS.filter((f) => callsStwinRun(read(f))).length, 1,
      "exactly one demo is supposed to call `stwin run`; that changed, and so must the exemption");
  });

  test("none of them is silent about it", () => {
    // Silence is what caused the defect: a script that declares nothing inherits
    // auto-detection, and auto-detection is right for a real mission and wrong
    // for a bundled script. A demo that needs no exemption must SAY it needs
    // none, so the next reader does not have to re-derive it on a provisioned
    // machine at midnight.
    for (const f of SCRIPTS) {
      const body = read(f);
      const declares = body.includes(ALLOW) || /ISOLATION POSTURE/.test(body);
      assert.ok(declares,
        `demo/${f} declares no isolation posture — on a provisioned host it inherits one`);
    }
  });

  test("only the demo that launches a supervised participant carries the exemption", () => {
    for (const f of SCRIPTS) {
      const body = read(f);
      if (callsStwinRun(body)) continue;
      assert.ok(!body.includes(ALLOW) && !body.includes(ASK),
        `demo/${f} carries a same-uid exemption but launches no participant — `
        + "an exemption that reads on nothing is one nobody will notice becoming live");
    }
  });
});

describe("the exemption reaches one command, and it is the bundled participant's", () => {
  const body = read("unattended.sh");

  test("both halves are present, because permission is not selection", () => {
    // ALLOW alone was the original bug: it PERMITTED same-uid but never asked
    // for it, so auto-detect still chose `stwin-agent` and the launch broke.
    assert.ok(body.includes(ALLOW), `demo/unattended.sh does not permit same-uid (${ALLOW})`);
    assert.ok(body.includes(ASK), `demo/unattended.sh does not ask for same-uid (${ASK})`);
  });

  test("it is a prefix on one command, and is never exported", () => {
    // `export` would hand the exemption to every child of the script, including
    // `stwin status`, `stwin report` and anything a future step adds. A prefix
    // dies with the one process it was written for.
    for (const v of [ALLOW, ASK]) {
      assert.doesNotMatch(body, new RegExp(`export[^\\n]*\\b${v}\\b`),
        `demo/unattended.sh exports ${v} — every later command in the demo inherits it`);
    }
    const lines = body.split("\n").filter((l) => !l.trim().startsWith("#") && l.includes(ALLOW));
    assert.equal(lines.length, 1,
      `${ALLOW} appears on ${lines.length} live lines; the exemption is meant to be one command`);
    assert.match(lines[0], new RegExp(`^${ALLOW}=1 ${ASK}=1 \\\\$`),
      `the exemption is not a bare command prefix: ${lines[0]}`);
  });

  test("its subject is the bundled participant, not something the environment picks", () => {
    // The line the prefix continues onto must run the script that ships in this
    // package, at a path derived from the script's own location. If it ever
    // takes its participant from the environment, the demo becomes a way to run
    // arbitrary code at the operator's uid with ~/.stwin readable.
    const i = body.split("\n").findIndex((l) => !l.trim().startsWith("#") && l.includes(ALLOW));
    const command = body.split("\n")[i + 1];
    assert.match(command, /--script "\$HERE\/participant\.js"/,
      `the exempted command does not name the bundled participant: ${command}`);
    assert.match(command, /--failover script\b/,
      `the exempted command does not pin the participant to the scripted one: ${command}`);
    // `$HERE` is `cd "$(dirname "$0")" && pwd` — the script's own directory.
    assert.match(body, /HERE="\$\(cd "\$\(dirname "\$0"\)" && pwd\)"/,
      "$HERE stopped being derived from the script's own location");
    assert.ok(existsSync(join(DEMO, "participant.js")),
      "the exemption names demo/participant.js, which does not exist");
  });

  test("no other command in the demo is inside the exemption", () => {
    // Every stwin invocation except the exempted one must see the machine as it
    // is — `start`, `report`, `status`, and anything added later.
    const live = body.split("\n").filter((l) => !l.trim().startsWith("#"));
    const exempted = live.filter((l) => l.includes(ALLOW));
    const stwinCalls = live.filter((l) => /\$\{STWIN\[@\]\}/.test(l));
    assert.ok(stwinCalls.length > 1, "the demo runs only one stwin command — this guard measures nothing");
    assert.equal(exempted.length, 1,
      `${exempted.length} commands carry the exemption; exactly one is allowed`);
  });
});

describe("and the exemption cannot turn a refusal into a launch", () => {
  test("THE PROPERTY: asking without permitting is REFUSED, not granted", () => {
    // This is the whole safety case for `ASK`. It suppresses DETECTION and never
    // the REQUIREMENT, so the worst it can do to a production machine is stop it.
    const provisioned = { run: () => ({ status: 0, stdout: "502\n", stderr: "" }) };
    const env = { [ASK]: "1" };   // permission deliberately absent

    assert.equal(sameUidParticipantAllowed(env), false, "the fixture permits same-uid by accident");
    assert.equal(isolationRequired(env), true, "isolation stopped being required by default");

    const status = participantIsolationStatus(env, provisioned);
    assert.equal(status.status, "incomplete",
      "asking to skip detection produced a COMPLETE isolation status — the demo flag became a bypass");
    assert.equal(status.participant_user, null);
  });

  test("the two variables together buy exactly what permission alone already decided", () => {
    const provisioned = { run: () => ({ status: 0, stdout: "502\n", stderr: "" }) };
    const both = participantIsolationStatus({ [ASK]: "1", [ALLOW]: "1" }, provisioned);
    assert.equal(both.require, false);
    assert.equal(both.same_os_user, true);
    assert.equal(both.participant_user, null);
  });

  test("outside the exemption, a provisioned host still isolates and still says so", () => {
    // `stwin doctor` in the operator's shell must keep reporting the machine
    // honestly. The demo changed one process's environment; it changed no
    // default, wrote nothing to disk, and must not have moved this.
    const provisioned = { run: () => ({ status: 0, stdout: "502\n", stderr: "" }), runId: () => ({ status: 0, stdout: "502\n" }) };
    const status = participantIsolationStatus({}, provisioned);
    assert.equal(status.participant_user, "stwin-agent");
    assert.equal(status.user_source, "auto");
    assert.equal(status.same_os_user, false);

    const posture = participantIsolationPosture({}, provisioned);
    assert.equal(posture.posture, "PROVISIONED");
    assert.equal(posture.path_isolation_proven, true,
      "a foreign uid was read and the posture still refuses to claim it");
  });

  test("and the demo's own posture is reported as the opt-in it is, never as isolation", () => {
    // The one thing a demo may not do is print a security claim it does not
    // have. With the exemption in force the honest posture is
    // SAME-UID-ALLOWED-BY-ENV, and `path_isolation_proven` is false.
    const provisioned = { run: () => ({ status: 0, stdout: "502\n", stderr: "" }) };
    const posture = participantIsolationPosture({ [ASK]: "1", [ALLOW]: "1" }, provisioned);
    assert.equal(posture.posture, "SAME-UID-ALLOWED-BY-ENV");
    assert.equal(posture.path_isolation_proven, false,
      "the demo exemption was reported as proven path isolation");
    assert.match(posture.disclosure, /NO path isolation/);
  });
});

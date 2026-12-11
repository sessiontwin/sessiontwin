/**
 * THE SAME-UID DISCLOSURE NAMES THE MOVED MORNING HOME.
 *
 * An operator who runs a participant at their own uid is told which secrets that
 * participant can read by absolute path. Three strings say it:
 *   · participantIsolationStatus().note, require=false (ALLOW same-uid);
 *   · participantIsolationStatus().note, require=true (the way-out sentence);
 *   · participantIsolationPosture().disclosure, SAME-UID-ALLOWED-BY-ENV.
 *
 * Each named only `~/.morning`. An operator who moved morning's state with
 * MORNING_HOME (the isolated-worker and container recipes do this) keeps them
 * live machine credential THERE, so the sentence the user reads to decide whether to
 * accept a same-uid participant described a directory that no longer holds the
 * secret. The threat model already names both (`participantIsolationThreatModel`,
 * built from morningStateDirs over the operator's controls); these three did not.
 *
 * What these tests hold:
 *   · MORNING_HOME valid (absolute, outside any repository) → each text names
 *     that path AND still names `~/.morning` (a credential left behind in the
 *     default dir is still a credential).
 *   · MORNING_HOME unset → each text is byte-identical to main's.
 *   · MORNING_HOME relative, or inside a git repository → morning refuses it, so
 *     no secret lives there, and the text does not name it.
 *   · MORNING_HOME present only in the participant-facing env while
 *     `opts.operatorEnv` lacks it → not named: the operator's controls decide.
 *
 * Every call uses a temporary HOME and `skipAutoDetect`, so no sudo probe runs
 * and the real `~/.morning` is never consulted.
 *
 * RED ON MAIN (stwin 2fd7346, recorded 2026-10-08): the three "names the moved
 * path" assertions fail — the moved MORNING_HOME path is absent from the note
 * (require=false and require=true) and from the disclosure. The unset, relative,
 * in-repo and participant-only cases pass on main, as they must: they pin that
 * the fix changes nothing else.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  participantIsolationStatus,
  participantIsolationPosture,
} from "../src/participant-isolate.js";

// Copied verbatim from main (stwin 2fd7346, src/participant-isolate.js ~:849-852, ~:997-999).
const MAIN_NOTE_REQUIRED =
  "Participant isolation required by default. Provision stwin-agent (scripts/provision-participant-user.sh) or set STWIN_PARTICIPANT_USER. "
  + "Note: a provisioned isolated participant cannot perform governed effects — it cannot read the ledger key, and the mission is ABANDONED. "
  + "To do governed work, choose same-UID deliberately: STWIN_ALLOW_SAME_UID_PARTICIPANT=1 (the participant then runs as you and can read ~/.stwin/ and ~/.morning/ by absolute path).";
const MAIN_NOTE_ALLOWED =
  "Same-UID allowed (STWIN_ALLOW_SAME_UID_PARTICIPANT or REQUIRE=0). Env scrubbing + 0700 dirs apply; ~/.stwin/ and ~/.morning/ remain readable by absolute path.";
const MAIN_DISCLOSURE =
  "NO path isolation: the participant runs at the Runtime uid by explicit operator opt-in "
  + "(STWIN_ALLOW_SAME_UID_PARTICIPANT / STWIN_REQUIRE_PARTICIPANT_ISOLATION=0). "
  + "Env scrubbing and 0700 dirs apply; ~/.stwin and ~/.morning stay readable by absolute path.";

const OPTS = Object.freeze({ skipAutoDetect: true, preflightSudo: false });

let root, home, moved, repo, inRepo;

before(() => {
  root = mkdtempSync(join(tmpdir(), "stwin-moved-morning-disclosure-"));
  home = join(root, "home");
  mkdirSync(home, { recursive: true });
  moved = join(root, "elsewhere", "morning-state");
  mkdirSync(moved, { recursive: true });
  repo = join(root, "a-repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  inRepo = join(repo, "state");
  mkdirSync(inRepo, { recursive: true });
});

after(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

/** A complete env — never process.env, so the runner's own vars cannot leak in. */
function envWith(extra) {
  return { HOME: home, PATH: process.env.PATH, ...extra };
}

/** The three texts, each in its same-UID branch. */
function texts(extra, opts = {}) {
  const allowEnv = envWith({ STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", ...extra });
  const requireEnv = envWith({ ...extra });
  const allowOpts = { ...OPTS, ...(opts.allowOperatorEnv ? { operatorEnv: opts.allowOperatorEnv } : {}) };
  const requireOpts = { ...OPTS, ...(opts.requireOperatorEnv ? { operatorEnv: opts.requireOperatorEnv } : {}) };

  const allowed = participantIsolationStatus(allowEnv, allowOpts);
  const required = participantIsolationStatus(requireEnv, requireOpts);
  const posture = participantIsolationPosture(allowEnv, allowOpts);

  // The branches under test, asserted so a branch change cannot pass silently.
  assert.equal(allowed.status, "incomplete");
  assert.equal(allowed.require, false);
  assert.equal(required.status, "incomplete");
  assert.equal(required.require, true);
  assert.equal(posture.posture, "SAME-UID-ALLOWED-BY-ENV");

  return { noteAllowed: allowed.note, noteRequired: required.note, disclosure: posture.disclosure };
}

describe("the same-UID disclosure names the moved morning home", () => {
  it("MORNING_HOME unset: all three texts are byte-identical to main", () => {
    const t = texts({});
    assert.equal(t.noteAllowed, MAIN_NOTE_ALLOWED);
    assert.equal(t.noteRequired, MAIN_NOTE_REQUIRED);
    assert.equal(t.disclosure, MAIN_DISCLOSURE);
  });

  it("MORNING_HOME empty: byte-identical to main", () => {
    const t = texts({ MORNING_HOME: "" });
    assert.equal(t.noteAllowed, MAIN_NOTE_ALLOWED);
    assert.equal(t.noteRequired, MAIN_NOTE_REQUIRED);
    assert.equal(t.disclosure, MAIN_DISCLOSURE);
  });

  it("MORNING_HOME valid: each text names the moved path and still names ~/.morning", () => {
    const t = texts({ MORNING_HOME: moved });
    // All three reported at once, so the red names every text that omits it.
    const missing = Object.entries(t).filter(([, text]) => !text.includes(moved)).map(([name]) => name);
    assert.deepEqual(missing, [], `texts that do not name the moved MORNING_HOME ${moved}: ${missing.join(", ")}`);
    for (const [name, text] of Object.entries(t)) {
      assert.ok(text.includes("~/.morning"), `${name} must still name ~/.morning; got: ${text}`);
      assert.ok(text.includes("~/.stwin"), `${name} must still name ~/.stwin; got: ${text}`);
      assert.match(text, / by absolute path/, `${name} keeps its claim; got: ${text}`);
    }
  });

  it("MORNING_HOME equal to the default <HOME>/.morning: one directory, text unchanged", () => {
    const t = texts({ MORNING_HOME: join(home, ".morning") });
    assert.equal(t.noteAllowed, MAIN_NOTE_ALLOWED);
    assert.equal(t.noteRequired, MAIN_NOTE_REQUIRED);
    assert.equal(t.disclosure, MAIN_DISCLOSURE);
  });

  it("MORNING_HOME relative: ignored, the path is not named, text unchanged", () => {
    const t = texts({ MORNING_HOME: "elsewhere/morning-state" });
    for (const [name, text] of Object.entries(t)) {
      assert.ok(!text.includes("elsewhere/morning-state"), `${name} must not name a relative MORNING_HOME; got: ${text}`);
    }
    assert.equal(t.noteAllowed, MAIN_NOTE_ALLOWED);
    assert.equal(t.noteRequired, MAIN_NOTE_REQUIRED);
    assert.equal(t.disclosure, MAIN_DISCLOSURE);
  });

  it("MORNING_HOME inside a git repository: ignored, the path is not named, text unchanged", () => {
    const t = texts({ MORNING_HOME: inRepo });
    for (const [name, text] of Object.entries(t)) {
      assert.ok(!text.includes(inRepo), `${name} must not name an in-repo MORNING_HOME; got: ${text}`);
    }
    assert.equal(t.noteAllowed, MAIN_NOTE_ALLOWED);
    assert.equal(t.noteRequired, MAIN_NOTE_REQUIRED);
    assert.equal(t.disclosure, MAIN_DISCLOSURE);
  });

  it("MORNING_HOME only in the participant env, operatorEnv lacks it: not named", () => {
    const t = texts(
      { MORNING_HOME: moved },
      {
        allowOperatorEnv: envWith({ STWIN_ALLOW_SAME_UID_PARTICIPANT: "1" }),
        requireOperatorEnv: envWith({}),
      },
    );
    for (const [name, text] of Object.entries(t)) {
      assert.ok(!text.includes(moved), `${name} must not name a participant-supplied MORNING_HOME; got: ${text}`);
    }
    assert.equal(t.noteAllowed, MAIN_NOTE_ALLOWED);
    assert.equal(t.noteRequired, MAIN_NOTE_REQUIRED);
    assert.equal(t.disclosure, MAIN_DISCLOSURE);
  });

  it("MORNING_HOME in operatorEnv only (participant env lacks it): named", () => {
    const t = texts(
      {},
      {
        allowOperatorEnv: envWith({ STWIN_ALLOW_SAME_UID_PARTICIPANT: "1", MORNING_HOME: moved }),
        requireOperatorEnv: envWith({ MORNING_HOME: moved }),
      },
    );
    const missing = Object.entries(t).filter(([, text]) => !text.includes(moved)).map(([name]) => name);
    assert.deepEqual(missing, [], `texts that do not name the operator's MORNING_HOME: ${missing.join(", ")}`);
    for (const [name, text] of Object.entries(t)) {
      assert.ok(text.includes("~/.morning"), `${name} must still name ~/.morning; got: ${text}`);
    }
  });
});

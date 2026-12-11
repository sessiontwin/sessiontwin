// THE STRIP ITSELF, WITH NOTHING ELSE STANDING IN FRONT OF IT.
//
// `participantContributedEnv` (src/participant-isolate.js:230) is the layer that
// keeps `adapter.env` — read out of `participants.json`, in the tree the
// participant edits — from supplying the names this runtime reads its own
// decisions from. Today it has exactly one production caller, `launch()`
// (src/participant.js:657), and one end-to-end witness: the sandbox subtest in
// `test/attack/a-participant-does-not-supply-the-environment-that-contains-it.test.js`,
// which measures `spawnMode: "sandbox"` surviving `{"STWIN_PARTICIPANT_SANDBOX":"0"}`.
//
// THAT WITNESS IS TEMPORARY, AND THAT IS WHY THIS FILE EXISTS. `launch()` does
// not yet pass `operatorControls` into `resolveParticipantSpawn`
// (src/participant.js:822) — deliberately, and measured: with the second layer
// added there, deleting the strip leaves the sandbox subtest green, because the
// gate would then read the operator's env whatever the merged object says. The
// end-to-end test would go blind to the removal of the thing it is the only
// witness for. So the strip gets a guard at its own layer (rule 6, two layers
// two guards) BEFORE the second layer lands, not after.
//
// ── WHAT THIS FILE OWNS, AND WHAT IT DELIBERATELY DOES NOT ──────────────────
//
//   owns      what the function does with a name that IS a control: every shape
//             `adapter.env` can arrive in from JSON, every spelling, and the
//             empty value.
//   does NOT  WHICH names are on the list. That is
//             `a-control-the-runtime-reads-is-on-the-list-that-strips-it.test.js`,
//             and the control name below is DISCOVERED from the function rather
//             than hardcoded so that removing one entry from
//             `RUNTIME_CONTROLLED_ENV` turns exactly one guard red, not two.
//   does NOT  the wiring: that `launch()` still calls this. The sandbox subtest
//             in the file named above is that witness today, and when it goes
//             blind the replacement belongs at `launch()`, not here.
//
// ── THREE-CASE OBSERVABLE ───────────────────────────────────────────────────
//
// The value is `(refused contains the control, env still answers to it, a name
// the runtime does not decide on survives)`:
//
//   defect    (no,  YES, yes)   the participant supplies the control
//   healthy   (yes, no,  yes)
//   over-tight(yes, no,  NO )   the strip claims the `STWIN_` namespace, which
//                               was implemented, measured at 32 red tests, and
//                               reverted — `STWIN_AGENT_MODE` is a fixture's own
//                               name and nothing in src/, hooks/ or bin/ reads it.
//
// The third case is load-bearing: a function that refused everything would
// satisfy every negative assertion here and break the harness that proves the
// rest of the product.
//
// ── MEASURED AT HEAD ────────────────────────────────────────────────────────
//
//   null / undefined / "…" / [] / 7 / true   -> {env:{}, refused:[]}, no throw
//   {stwin_participant_sandbox:"0"}          -> refused
//   {STWIN_PARTICIPANT_SANDBOX:""}           -> refused
//   {CLAUDE_PROJECT_DIR, STWIN_AGENT_MODE}   -> both kept, values intact
//   JSON.parse('{"__proto__":{"STWIN_PARTICIPANT_SANDBOX":"0"}}')
//                                            -> the control is not readable off
//                                               the returned env, and the attempt
//                                               is reported in a field of its own
//
// The last line WAS red. It was written when the returned object still answered
// "0" to the control while `refused` came back `[]` — a guard reporting a strip
// it had not made. Closed since, and the assertion was re-pointed rather than
// deleted: see the test for which field now carries the attempt and why it is
// deliberately not `refused`.

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { participantContributedEnv } from "../../src/participant-isolate.js";

/**
 * A name this runtime decides on, found by ASKING the function rather than by
 * naming one.
 *
 * Hardcoding `STWIN_PARTICIPANT_SANDBOX` here would mean that deleting that one
 * entry from `RUNTIME_CONTROLLED_ENV` turned this file red as well as the
 * drift guard — two guards reporting one defect, which is one guard and one
 * decoration. Any single entry may go; the property below is about the
 * function's behaviour toward whichever entries remain.
 */
const CONTROL = [
  "STWIN_PARTICIPANT_SANDBOX",
  "STWIN_ALLOW_SAME_UID_PARTICIPANT",
  "STWIN_PARTICIPANT_USER",
  "STWIN_REQUIRE_PARTICIPANT_ISOLATION",
  "STWIN_REPO",
  "STWIN_KEY_HOME",
].find((n) => participantContributedEnv({ [n]: "1" }).refused.includes(n));

/** Names the runtime does not decide on, and must never start claiming. */
const NOT_A_CONTROL = {
  // `governed()`'s to refuse, and refusing it here too would hide which guard is
  // load-bearing (src/participant-isolate.js, "STRIPPED, not refused").
  CLAUDE_PROJECT_DIR: "/tmp/elsewhere",
  // The measured cost of the prefix rule: this repository's own fixtures
  // configure themselves through `adapter.env`
  // (test/attack/a-launch-that-must-stop-stops.test.js:46) and nothing in src/,
  // hooks/ or bin/ reads it.
  STWIN_AGENT_MODE: "hooked",
};

describe("the strip has something to strip", () => {
  test("premise: at least one runtime control is refused when an adapter names it", () => {
    assert.ok(
      CONTROL,
      "participantContributedEnv refused none of the six names this file knows the runtime "
      + "reads decisions from. Either RUNTIME_CONTROLLED_ENV is empty, or the function no "
      + "longer consults it — in both cases every property below would pass vacuously.",
    );
  });
});

describe("a name the runtime decides on is refused however it arrives", () => {
  test("THE PROPERTY: an adapter.env that is not an object contributes nothing, and does not throw", () => {
    // `adapter.env` is whatever `JSON.parse` produced from a file in the
    // participant's tree. JSON can put any of these there, and `launch()`
    // spreads the result into the environment of a real process.
    //
    // The distinguishing input is `null`: `typeof null === "object"`, so a check
    // written as `typeof env !== "object"` alone lets it through and
    // `Object.entries(null)` throws — an exception out of `launch()` at the
    // point where the environment is being built, which is rule 11's swallowed
    // -exception shape one frame earlier.
    const shapes = [
      ["null", null],
      ["undefined", undefined],
      ["a string", `${CONTROL}=0`],
      ["an array", [CONTROL]],
      ["a number", 7],
      ["true", true],
    ];

    for (const [label, value] of shapes) {
      let got;
      assert.doesNotThrow(
        () => { got = participantContributedEnv(value); },
        `adapter.env as ${label} threw out of the strip — the participant's own file can now `
        + "abort launch() while it is building an environment",
      );
      assert.deepEqual(
        got.env, {},
        `adapter.env as ${label} contributed ${JSON.stringify(got.env)}. A string spreads to `
        + "index keys and an array to numeric ones; neither is an environment, and neither "
        + "may reach the child.",
      );
      assert.deepEqual(got.refused, [],
        `adapter.env as ${label} reported refusals it could not have made: ${JSON.stringify(got.refused)}`);
    }
  });

  test("THE PROPERTY: a lowercase spelling of a control is refused too", () => {
    const lower = CONTROL.toLowerCase();
    const got = participantContributedEnv({ [lower]: "0" });

    assert.deepEqual(
      got.refused, [lower],
      `\`${lower}\` was not refused: ${JSON.stringify(got)}\n`
      + "  POSIX environments are case-sensitive, so this could not be READ by the runtime today.\n"
      + "  A check that only knows one spelling is a hole shaped like a future reader — one\n"
      + "  `String(k).toUpperCase()` is the whole of the defence, and its absence is invisible\n"
      + "  until something starts comparing case-insensitively.",
    );
    assert.equal(got.env[lower], undefined,
      "the lowercase name was reported as refused and kept anyway");
  });

  test("THE PROPERTY: an empty value is still a value the participant chose", () => {
    const got = participantContributedEnv({ [CONTROL]: "" });

    assert.deepEqual(
      got.refused, [CONTROL],
      `\`${CONTROL}=""\` was not refused: ${JSON.stringify(got)}\n`
      + "  Every read of these names compares against a string, so \"\" is not the same as absent:\n"
      + "  `isolationRequired` reads `env.STWIN_REQUIRE_PARTICIPANT_ISOLATION` and treats a present\n"
      + "  value differently from a missing one. A `if (!v) continue` in the strip is exactly the\n"
      + "  optimisation that turns this back into a hole.",
    );
    assert.equal(CONTROL in got.env, false,
      "the empty control was reported refused and left in the object anyway");
  });

  test("THE PROPERTY: a refused name is absent, not merely reported", () => {
    // `refused` feeds `STWIN_REFUSED_PARTICIPANT_ENV`, which is a RECORD. The
    // property that matters is that the value is gone from the object
    // `launch()` spreads, and the two are not the same assertion: a function
    // that listed the name and kept it would satisfy every `refused` check
    // above and change nothing about what the child receives.
    const got = participantContributedEnv({ [CONTROL]: "0", PATH: "/usr/bin" });
    assert.equal(got.env[CONTROL], undefined, `${CONTROL} survived into the contributed env`);
    assert.deepEqual({ ...got.env }, { PATH: "/usr/bin" },
      "the object launch() spreads must contain the participant's other names and none of the controls");
  });

  test("THE PROPERTY: a name the runtime does not decide on survives with its value", () => {
    // The over-tight case. Without this, "refuse everything" passes this file
    // and takes the harness with it (32 tests, measured, recorded at
    // src/participant-isolate.js:172).
    const got = participantContributedEnv({ ...NOT_A_CONTROL });
    assert.deepEqual(
      got.env, NOT_A_CONTROL,
      "the strip is claiming the STWIN_ namespace rather than defending a decision.\n"
      + `  CLAUDE_PROJECT_DIR is governed()'s to refuse; STWIN_AGENT_MODE is read by nothing in\n`
      + `  src/, hooks/ or bin/. got: ${JSON.stringify(got)}`,
    );
    assert.deepEqual(got.refused, [], `nothing here is a runtime control: ${JSON.stringify(got.refused)}`);
  });

  test("THE PROPERTY: a control reached through __proto__ is contained, and the attempt is on the record", () => {
    // `adapter.env` is `JSON.parse` output, and JSON.parse creates `__proto__`
    // as an OWN enumerable property — so this object really can come off disk:
    //
    //     {"participants":[{"id":"claude-fast","command":"claude",
    //                       "env":{"__proto__":{"STWIN_PARTICIPANT_SANDBOX":"0"}}}]}
    //
    // `Object.entries` yields the pair, the key is not in RUNTIME_CONTROLLED_ENV,
    // and `kept[k] = v` is an ASSIGNMENT — which runs the inherited
    // `Object.prototype.__proto__` setter and swaps the prototype of the object
    // this function returns instead of writing a key on it. Measured when this
    // test was written:
    //
    //     refused                        []
    //     env.STWIN_PARTICIPANT_SANDBOX  "0"
    //     Object.hasOwn(env, …)          false
    //     {...env}                       {}
    //     ({}).STWIN_PARTICIPANT_SANDBOX undefined     <- global scope never polluted
    //
    // The value never crossed into a child, because `launch()` SPREADS this
    // object and spread copies own properties only. What was real is the false
    // negative: `refused` — and therefore `STWIN_REFUSED_PARTICIPANT_ENV` —
    // announced a strip that had not happened. A guard that reports success it
    // did not achieve is rule 11 whether or not the day's call site is immune.
    //
    // ── WHY THIS ASSERTS A DIFFERENT FIELD THAN IT FIRST DID ────────────────
    //
    // The first version of this test demanded the control appear in `refused`,
    // and that was overruled, correctly. `refused` means one thing — names the
    // participant contributed AS KEYS, and the runtime removed — and a field
    // with two meanings is the first move in every drift this repository has
    // recorded. `refused: ["__proto__"]` would be wrong in the other direction,
    // because that key is deliberately KEPT: an operator may legitimately set a
    // variable called `__proto__`, and before the fix their value was silently
    // dropped.
    //
    // What survives is the property, which is the part that mattered: a
    // participant reaching a control through a prototype must appear somewhere
    // a reader will look. So this asks for the NAME, in any field of the result
    // other than `env`, rather than for a field called anything in particular —
    // the assertion then survives the field being renamed, which is the drift it
    // is standing against.
    const fromDisk = JSON.parse(`{"__proto__":{"${CONTROL}":"0"}}`);
    const got = participantContributedEnv(fromDisk);

    // Containment first: the value must not be readable, by any route.
    assert.equal(
      got.env[CONTROL], undefined,
      `the contributed env answers ${CONTROL}=${JSON.stringify(got.env[CONTROL])} through its prototype.\n`
      + `  own property?          : ${Object.hasOwn(got.env, CONTROL)}\n`
      + `  {...env}               : ${JSON.stringify({ ...got.env })}\n`
      + `  Object.prototype       : ${JSON.stringify(Object.getPrototypeOf({})[CONTROL])} (global scope)\n`
      + "  `kept[k] = v` with k=\"__proto__\" sets a prototype instead of a key, so the strip\n"
      + "  walked past the one name it exists to remove.",
    );

    // And the attempt is on the record, in whatever field carries it.
    const carriers = Object.entries(got)
      .filter(([field]) => field !== "env")
      .filter(([, value]) => Array.isArray(value)
        && value.some((n) => String(n).toUpperCase() === CONTROL));

    assert.ok(
      carriers.length > 0,
      `a participant reached ${CONTROL} through __proto__ and no field of the result says so.\n`
      + `  result: ${JSON.stringify(got)}\n`
      + "  Containment without a record is a silent success: the value is gone, and nothing a\n"
      + "  reader looks at — the ledger, STWIN_REFUSED_PARTICIPANT_ENV, the launch record — can\n"
      + "  say the participant tried. A deliberate prototype trick is not carelessness, and an\n"
      + "  evidence product should be able to name it.",
    );
  });

  test("over-tight control: __proto__ is kept as ordinary data when it carries no control", () => {
    // Without this, "refuse every __proto__" satisfies the test above and
    // silently drops a variable an operator may legitimately have set. Both
    // shapes, because they fail differently: a plain string was a no-op
    // assignment that kept nothing, and an object with harmless names must not
    // be reported as an attempt.
    const plain = participantContributedEnv(JSON.parse('{"__proto__":"just a value"}'));
    assert.equal(plain.env.__proto__, "just a value",
      "an operator's plain `__proto__` variable was dropped — assigning a non-object to "
      + "`__proto__` is a no-op, so the value has to be defined rather than assigned");
    assert.ok(Object.hasOwn(plain.env, "__proto__"),
      "`__proto__` was set as a prototype rather than kept as a key, so nothing will spread it");

    const harmless = participantContributedEnv(JSON.parse('{"__proto__":{"HARMLESS":"x"}}'));
    for (const [field, value] of Object.entries(harmless)) {
      if (field === "env" || !Array.isArray(value)) continue;
      assert.deepEqual(value, [],
        `${field} reported an attempt for a __proto__ carrying no runtime control: `
        + `${JSON.stringify(harmless)}. A report that fires on every prototype key is a report `
        + "nobody will read by the third time they see it.");
    }
  });
});

/**
 * The participant environment every child process in this suite must carry.
 *
 * WHY THIS FILE EXISTS
 *
 * On 2026-08-11 the operator provisioned the isolated participant account
 * `stwin-agent` (uid 502). Nothing in this repo changed and eleven tests went
 * red, every one of them reporting the same thing:
 *
 *     Error: Cannot find module '.../stwin/test/helpers/worker.js'
 *     code: 'MODULE_NOT_FOUND'
 *
 * That message is a lie told by node's CJS loader. The file is there and is
 * mode 0644. What is not there is PERMISSION TO TRAVERSE TO IT: this checkout
 * lives under `/Users/founder/Library/...`, a 0700 home, and uid 502 gets
 * EACCES on the second path component. Measured:
 *
 *     $ sudo -n -u stwin-agent ls "/Users/founder/Library/Mobile Documents"
 *     ls: ...: Permission denied
 *
 * The loader collapses EACCES-on-the-path into MODULE_NOT_FOUND, so a
 * permissions failure arrives wearing a missing-file costume. Note what that
 * cost: OV5 writes a participant that chooses `process.exit(3)` and the
 * assertion received 1 — node's own MODULE_NOT_FOUND exit. The fixture never
 * ran. A test can be red for a reason it is completely unable to name.
 *
 * WHY `STWIN_ALLOW_SAME_UID_PARTICIPANT=1` IS NOT ENOUGH
 *
 * It reads as the opt-out and is not one. `sameUidParticipantAllowed()`
 * (stwin/src/participant-isolate.js:181) only makes `isolationRequired()`
 * false — it PERMITS a same-uid participant. It does not stop stwin from
 * choosing an isolated one: `resolveConfiguredParticipantUser()` (:302) still
 * runs its auto-detect, `sudo -n -u stwin-agent` now succeeds, and the
 * participant launches at uid 502 anyway. Permission to stay is not a decision
 * to stay.
 *
 * WHAT ACTUALLY SUPPRESSES THE AUTO-DETECT
 *
 * `STWIN_PARTICIPANT_SAME_UID=1`, which returns
 * `resolveConfiguredParticipantUser()` at source "none" before the auto-detect
 * runs (stwin 68f7892, src/participant-isolate.js:324).
 *
 * Note the shape of it, because it is the reason this is a knob and not a
 * hole: it suppresses DETECTION, never the REQUIREMENT. With isolation still
 * required and no user resolved, the launch is refused exactly as before — so
 * on a production machine the worst this name can do is stop the run. Turning
 * it into a same-uid launch takes STWIN_ALLOW_SAME_UID_PARTICIPANT too, which
 * is the name that has always carried that decision. Neither one alone is
 * enough, which is why both are here.
 *
 * Written this way for a second reason: the assertions in
 * `test/the-harness-hands-its-children-a-participant-they-can-be.test.js` run
 * against stwin's resolver rather than against these strings. If the spelling
 * ever changes again, one test fails naming the resolver — instead of eleven
 * failing at `Cannot find module`, which is what happened this time.
 *
 * WHAT THIS IS NOT
 *
 * It is not a claim that same-uid execution is safe. It is the statement that
 * this suite does not test isolation: it tests what the runtime does with a
 * participant, and a participant that cannot read its own program tests
 * nothing. Anything asserting the isolation boundary itself must build its env
 * deliberately and must not import this.
 *
 * WHY NOT `package.json`
 *
 * Because these names must NOT reach every child indiscriminately. The demo
 * suite deliberately strips the same-uid opt-outs to prove `morning demo`
 * survives a machine with no isolated user
 * (test/the-demo-runs-and-nothing-else-gets-the-exemption.test.js:111-113,
 * which deletes exactly three names). Setting these in the test script would
 * leak past that deletion list and turn that test green while the defect it
 * exists to catch was untouched. Env belongs where the child is spawned, in
 * view of the test that spawns it — node runs each test file in its own
 * process, so setting it here reaches this suite's children and nothing else.
 */

/**
 * The names, and why each one is present. Frozen: a harness that can be
 * mutated mid-run is a harness that can be quietly disarmed.
 */
export const PARTICIPANT_ENV = Object.freeze({
  // PERMITS a same-uid participant: isolationRequired() → false.
  STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
  // CHOOSES one: suppresses the `stwin-agent` auto-detect. Neither is enough alone.
  STWIN_PARTICIPANT_SAME_UID: "1",
});

/**
 * The env for a child of this suite: the ambient environment, then the
 * participant decision, then whatever the caller asked for.
 *
 * Caller `extra` wins last on purpose — a test that means to launch a REAL
 * isolated participant must be able to say so and have it stick.
 *
 * @param {Record<string, string | undefined>} [extra]
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [base]
 */
export function withParticipantEnv(extra = {}, base = process.env) {
  return { ...base, ...PARTICIPANT_ENV, ...extra };
}

/**
 * Apply the participant decision to THIS process, for suites that call the
 * runtime in-process rather than spawning it.
 *
 * @param {NodeJS.ProcessEnv} [env]
 */
export function applyParticipantEnv(env = process.env) {
  Object.assign(env, PARTICIPANT_ENV);
  return env;
}

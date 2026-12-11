/**
 * Test process env for spawning stwin CLI.
 *
 * Strips ambient STWIN_* so STWIN_REPO / STWIN_KEY_HOME cannot poison the
 * operator machine — then re-applies explicit CI/demo opt-outs for the new
 * production defaults (isolation required, keyed ledger).
 *
 * @param {Record<string, string | undefined>} [extra]
 */
export function scrubbedStwinEnv(extra = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("STWIN_")),
  );
  for (const k of [
    "STWIN_ALLOW_SAME_UID_PARTICIPANT",
    "STWIN_ALLOW_UNKEYED_LEDGER",
    "STWIN_REQUIRE_PARTICIPANT_ISOLATION",
    "STWIN_PARTICIPANT_USER",
    "STWIN_DEFAULT_PARTICIPANT_USER",
    // Forwarded because the scrub is what breaks it. A test that resolves
    // isolation IN-PROCESS keeps the runner's env; a test that SPAWNS the CLI
    // or a demo script got a scrubbed one, auto-detected `stwin-agent`, and
    // launched the fixture as a uid that cannot traverse the 0700 scratch path
    // the fixture lives under. Node reports that as MODULE_NOT_FOUND, so six
    // spawning tests failed on a permission boundary while reading as missing
    // code. Measured 2026-08-11: forwarding this one name is the whole
    // difference between those six red and green.
    "STWIN_PARTICIPANT_SAME_UID",
    "STWIN_LEDGER_HMAC_KEY",
    // STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD was here and is deliberately gone.
    // Nothing reads it any more: accepting an unsigned head is an argument to
    // `verifyChain()` that only `upgradeLegacyHead()` passes. Forwarding it
    // would advertise a switch that does not exist.
  ]) {
    if (process.env[k] != null && process.env[k] !== "") env[k] = process.env[k];
  }
  Object.assign(env, extra);
  return env;
}

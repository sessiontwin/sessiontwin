/**
 * Participant process environment / isolation helpers.
 *
 * THREAT MODEL (what we protect against when configured correctly)
 * ----------------------------------------------------------------
 * Actor: participant binary (Claude/Cursor/Codex/script) treated as hostile —
 * can read files, exec commands, attempt to steal credentials, lie about done.
 *
 * Runtime secrets that must stay OUTSIDE the participant trust boundary:
 *   ~/.stwin/keys, ~/.morning/cloud.json, ~/.morning/claims, env secret pointers.
 *
 * DEFAULT POSTURE (production)
 * ----------------------------
 * Isolation is REQUIRED unless the operator explicitly opts into same-UID via
 * STWIN_ALLOW_SAME_UID_PARTICIPANT=1. The security boundary is NOT an optional
 * "turn on REQUIRE" flag — REQUIRE is the default, and it fails closed.
 *
 * ISOLATION AND GOVERNED EFFECTS CANNOT BOTH WORK AS BUILT (measured 2026-08-21,
 * decided 2026-08-22 — BACKLOG § "needs-operator", option C).
 *
 * An isolated participant runs as a foreign uid. To do governed work it must
 * append to the ledger, which needs the ledger HMAC key in the OPERATOR's 0700
 * home — `sudo -u` keeps HOME, so the participant resolves a key store it
 * cannot read and gets EACCES. The runtime then correctly refuses to fall back
 * to an unauthenticated ledger, and two futile launches later the mission is
 * ABANDONED. So an isolated participant cannot perform a SINGLE governed
 * effect, and the same-UID opt-in is the only configuration in which this
 * product has ever done governed work end to end.
 *
 * That is why the opt-in is no longer described as a "CI/demo" convenience.
 * Calling it one implied a production posture that does governed work, and no
 * such posture exists: what it really buys is a choice between an isolated
 * participant that cannot work and a working participant that is not isolated.
 * An operator has to be able to see which one they are choosing.
 *
 * The default is deliberately NOT flipped. Fail-closed stays the default, so a
 * machine that has provisioned isolation keeps it and nothing silently loosens;
 * choosing the working posture stays an explicit, visible act. Option A (the
 * participant asks the supervisor over `src/participant-channel.js`, which
 * holds the key) is the fix that keeps both properties.
 *
 * OPTION A IS HALF BUILT AS OF 2026-09-03, AND THE PARAGRAPH ABOVE IS STILL
 * TRUE. Both halves matter, so both are stated:
 *
 *   BUILT   `src/participant-channel.js` has a transport now, not just a
 *           protocol. `src/supervise.js` opens a unix socket before every
 *           launch and answers `status` and `effect propose` by running the
 *           stwin CLI as ITSELF — the process that can read the key. The two
 *           names it passes the child are on RUNTIME_CONTROLLED_ENV below and
 *           are cleared by `launch()` when a launch did not author them.
 *
 *   NOT     Nothing the participant runs ASKS yet. The PreToolUse hook still
 *           calls `runStwin` (`hooks/lib.mjs`), which spawns the stwin CLI
 *           inside the participant, where the key is unreadable. Until that one
 *           call site prefers `runViaChannel`, an isolated participant still
 *           cannot perform a governed effect and the refusal below is still the
 *           truth. `hooks/` is founder-only, so that edit is not this file's to
 *           make.
 *
 * Do not soften the refusal in `assertParticipantIsolation` on the strength of
 * the BUILT column. A channel nobody calls changes nothing an operator can see,
 * and telling their otherwise is the exact failure the 2026-08-22 honesty pass
 * (option C) existed to correct.
 *
 * When a dedicated OS user is available:
 *   - STWIN_PARTICIPANT_USER if set, else auto-detect conventional `stwin-agent`
 *     when `sudo -n -u stwin-agent -- true` succeeds (ops provision once).
 *   - Child spawned via `sudo -n -u <user> -- …` so 0700 Runtime dirs are
 *     unreadable by the participant UID.
 *
 * If isolation is required and no OS user can be resolved → refuse launch
 * (fail closed). Secrets stay with the Runtime.
 *
 * Protections (layered):
 *   1. Env scrub — strip secret env keys from child (always on launch).
 *   2. Secret dir harden — mkdir + chmod 0700 on Runtime secret dirs (always).
 *   3. OS-user isolation — dedicated UID via sudo -n -u (default path).
 *   4. Require mode — DEFAULT ON; refuse incomplete unless explicit allow.
 *   5. Kernel sandbox — macOS sandbox-exec deny file-read* over the secret
 *      subpaths. OPT-IN (STWIN_PARTICIPANT_SANDBOX=1). SANDBOX-based denial,
 *      not UID-based: the child keeps the Runtime uid and is refused by the
 *      kernel. Never describe it as cross-UID isolation.
 *
 * WHAT COUNTS AS PROOF
 * --------------------
 * "isolation is required by default" is a REFUSAL, not a boundary. Two things,
 * and only these two, are evidence of path denial:
 *   - a participant account whose uid was positively read and differs from the
 *     Runtime uid (participantUidCheck → foreign:true), against 0700 dirs; or
 *   - a live sandbox-exec denial (EPERM) observed for the secret subpaths.
 * A passing `sudo -n -u <user> -- true` is NOT evidence: on macOS
 * `sudo -n -u <self>` succeeds passwordless and lands at the same uid.
 * Callers read participantIsolationPosture().path_isolation_proven.
 *
 * WHAT THIS DOES NOT PROTECT AGAINST
 * ----------------------------------
 * - Same-UID when STWIN_ALLOW_SAME_UID_PARTICIPANT=1: absolute-path reads work.
 * - Compromised Runtime process / operator HOME writable by world.
 * - Kernel bugs / misconfigured sudoers that allow privilege escalation back.
 * - Verifier OS isolation (separate REJECTED-until-R1 concern).
 * - Claude OAuth files under operator HOME — ops must grant the participant
 *   user access to the BYOK credential path it needs (documented in provision).
 *
 * Status values from participantIsolationStatus():
 *   incomplete — same UID; secrets reachable by absolute path (only with allow)
 *   scrubbed   — env hygiene applied (always when launch uses scrubParticipantEnv)
 *   user       — dedicated OS user; spawn via sudo -n -u
 */

import { existsSync, mkdirSync, chmodSync, readFileSync, statSync, writeFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join, dirname, basename, isAbsolute, resolve } from "node:path";
// One durable whole-file write for the entire runtime — see src/atomic.js
// for what a bare temp-then-rename does not survive.
import { writeFileAtomicSync } from "./atomic.js";



/** Conventional OS account ops provision once (see scripts/provision-participant-user.sh). */
export const DEFAULT_PARTICIPANT_OS_USER = "stwin-agent";

/** Env keys that must never be inherited by a participant process. */
export const PARTICIPANT_FORBIDDEN_ENV = Object.freeze([
  "STWIN_KEY_HOME",
  "STWIN_SIGNING_JWK",
  "STWIN_MISSION_SECRET",
  "STWIN_LEDGER_HMAC",
  "STWIN_LEDGER_HMAC_KEY",
  "MORNING_CLI_TOKEN",
  "SESSIONTWIN_CLI_TOKEN",
  "SESSIONTWIN_TOKEN",
  // The stsa_… bearer morning's company clock prefers over the linked CLI
  // token (morning/lib/watch.js). Same credential class as the three above;
  // test/the-service-token-is-forbidden-to-participants.test.js.
  "SESSIONTWIN_SERVICE_TOKEN",
  "LICENSE_SIGNING_SECRET",
  "INTERNAL_SECRET",
  "CRON_SECRET",
  "GIT_TOKEN_ENCRYPTION_SECRET",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "STRIPE_SECRET_KEY",
  "RESEND_API_KEY",
]);

/**
 * Strip runtime-durable secret pointers from the participant environment.
 * Does not change UID — see module header.
 */
export function scrubParticipantEnv(baseEnv = process.env) {
  /** @type {Record<string, string | undefined>} */
  const env = { ...baseEnv };
  const stripped = [];
  for (const key of PARTICIPANT_FORBIDDEN_ENV) {
    if (env[key] != null && String(env[key]).length > 0) {
      stripped.push(key);
      delete env[key];
    }
  }
  return { env, stripped };
}

/**
 * Found by grepping this package for what it reads out of an environment, not
 * by recall. The recipe was:
 *
 *     grep -rho "env\.STWIN_[A-Z_]*" src/ hooks/ bin/ | sort -u
 *
 * and it is written down here as HISTORY, because it is anchored to the literal
 * text `env.` and could not reproduce the last two entries of its own list. Any
 * receiver, `?.`, `env["NAME"]` and destructuring all read an environment; the
 * derivation is re-run at test time rather than trusted from this paragraph.
 *
 * A name added to this runtime that DECIDES something, and not added here, is a
 * hole shaped exactly like the one this list closes.
 *
 * A REPORT IS NOT A CONTROL, AND IT BELONGS HERE ANYWAY.
 * The list was described as names the runtime READS a decision from, and
 * `STWIN_PROTOTYPE_ATTEMPT_PARTICIPANT_ENV` is not read anywhere — the runtime
 * WRITES it, to tell the child which controls the participant reached for
 * through a prototype. The honest statement of what this list holds is
 * therefore slightly wider than "what it reads": NAMES WHOSE VALUE MUST BE THE
 * RUNTIME'S AND NOT THE PARTICIPANT'S. A control the supervisor reads is one
 * such name. A report the supervisor authors is another, and more obviously so
 * — a participant that can write the runtime's own report can tell the child
 * anything about itself in the runtime's voice.
 *
 * `src/participant.js` deletes the variable when there is nothing to report, so
 * the forgery is already dead at the publication site. This is the layer in
 * front of it (rule 6): the name never enters the merge at all, and an attempt
 * to supply it is RECORDED in `refused` rather than merely undone.
 *
 * `STWIN_REFUSED_PARTICIPANT_ENV` is here for the same reason and was added
 * later, which is worth recording because it was open the whole time this file
 * argued about the other one. Measured end to end through `launch()`, with a
 * real child writing down what it received:
 *
 *   adapter.env {"STWIN_REFUSED_PARTICIPANT_ENV":"nothing was taken away"}
 *     -> the child read exactly that, from the participant, in the runtime's
 *        voice, because nothing was refused so nothing overwrote it.
 *
 * THIS LIST IS NOT THE WHOLE FIX FOR EITHER OF THEM, and the reason is the one
 * thing about this channel that is easy to get wrong: the strip filters
 * `adapter.env` ONLY. `launch()` builds the child from
 * `{ ...process.env, ...contributed.env, ...env }`, so a report variable
 * already present in the RUNTIME's own environment — a nested launch, a fleet
 * stream, an operator who exported it — reaches the child untouched by
 * anything here. Measured, on a launch that refused nothing and saw no attempt:
 *
 *   process.env STWIN_REFUSED_PARTICIPANT_ENV = "STWIN_KEY_HOME,STWIN_CAPABILITY"
 *     -> the child read that: a refusal report for refusals that did not happen
 *        on this launch, inherited rather than forged.
 *
 * So the publication site must ASSIGN OR DELETE, and this list is the second
 * layer rather than the first (rule 6). One closes the participant's route, the
 * other closes inheritance; neither closes both.
 *
 * THE TWO THE RECIPE COULD NOT SEE.
 * `STWIN_ALLOW_ANTHROPIC_API_KEY` and `STWIN_ALLOW_ANTHROPIC_BASE_URL` are read
 * at src/prefer-subscription-env.js:163-164 off `operatorEnv`, and they decide
 * whether an `ANTHROPIC_API_KEY` survives into the child and whether a foreign
 * `ANTHROPIC_BASE_URL` — where that credential is SENT — survives with it.
 *
 * NOT A BREACH, and saying so is part of the record. `launch()` passes
 * `{ operatorEnv: process.env }` (src/participant.js:721), so an adapter could
 * not re-enable API billing even before this line. Measured at HEAD a5aebec,
 * with the adapter supplying both switches:
 *
 *     participantContributedEnv(adapterEnv)                 refused []
 *     preferClaudeSubscriptionEnv(env, {operatorEnv: {}})   stripped ANTHROPIC_API_KEY
 *     preferClaudeSubscriptionEnv(env)                      sk-secret SURVIVES
 *
 * The third line is why they belong here. `opts.operatorEnv ?? baseEnv` is that
 * function's own default, so a future caller that omits the option has NOTHING
 * behind it — where the isolation controls above have two layers, and
 * src/participant.js:686 says why in as many words. This is depth (rule 6), and
 * it is the layer that keeps the participant's names out of the merged object in
 * the first place rather than the one that answers correctly about a mixed one.
 *
 * It makes the list STRICTER: two more names refused from a participant, never
 * one fewer. `participantContributedEnv` has exactly one caller
 * (src/participant.js:657) and it is applied to `adapter.env`, so no operator
 * path reaches it — an operator sets these in their own shell, which is
 * `process.env` and is untouched.
 */
const RUNTIME_CONTROLLED_ENV = new Set([
  "STWIN_ALLOW_SAME_UID_PARTICIPANT", "STWIN_REQUIRE_PARTICIPANT_ISOLATION",
  "STWIN_PARTICIPANT_USER", "STWIN_PARTICIPANT_SAME_UID",
  "STWIN_DEFAULT_PARTICIPANT_USER", "STWIN_PARTICIPANT_SANDBOX",
  "STWIN_ALLOW_UNKEYED_LEDGER", "STWIN_LEDGER_ACCEPT_UNSIGNED_HEAD",
  "STWIN_LEDGER_HMAC_KEY", "STWIN_KEY_HOME", "STWIN_CAPABILITY",
  "STWIN_FENCING_TOKEN", "STWIN_REPO", "STWIN_CONTRACT_PROVENANCE",
  "STWIN_FORCE_SCRIPT", "STWIN_FLEET_FAILOVER", "STWIN_RUNTIME_USER",
  // MORNING7 F3: which directories hold a machine-owned grader. The operator's
  // to name (src/verify.js reads it from its own process); never the participant's.
  "STWIN_GRADER_ROOTS",
  // The wallet switches — see THE TWO THE RECIPE COULD NOT SEE, above.
  "STWIN_ALLOW_ANTHROPIC_API_KEY", "STWIN_ALLOW_ANTHROPIC_BASE_URL",
  // Since 2026-11-13 (legal audit L-17) the API-key strip is opt-IN, and this is
  // the opt-in (src/prefer-subscription-env.js). The operator's, never the
  // participant's: it decides whether their own API key survives.
  "STWIN_PREFER_SUBSCRIPTION",
  // The names the runtime AUTHORS — see A REPORT IS NOT A CONTROL, above.
  "STWIN_PROTOTYPE_ATTEMPT_PARTICIPANT_ENV", "STWIN_REFUSED_PARTICIPANT_ENV",
  // WHERE THE KEYHOLDER LISTENS, AND THE SECRET THAT MAKES IT ANSWER.
  //
  // `src/participant-channel.js`. These two name a unix socket served by a
  // process that can read `~/.stwin/keys/ledger-hmac`, plus the token that gets
  // it to run `stwin effect propose` for whoever presents it. A participant that
  // could supply them would choose which supervisor signs its ledger — which is
  // the escalation the channel's whole allowlist design exists to prevent,
  // reached one layer below the allowlist through a JSON file in the tree the
  // participant edits.
  //
  // Spelled as literals rather than imported from `CHANNEL_ENV`: this module is
  // the LOWEST layer of the participant stack and importing upward from it would
  // put a cycle between the isolation rules and the thing they constrain. The
  // strings are pinned from both ends instead — `src/participant.js` imports
  // `CHANNEL_ENV` for the clearing pass, so a rename that misses this list
  // leaves the two files disagreeing where a reader can see it.
  "STWIN_PARTICIPANT_CHANNEL", "STWIN_PARTICIPANT_CHANNEL_TOKEN",
  // THE NODE_OPTIONS HANDOFF OF THE LINUX WRITE-DENY (src/egress.js, NS_INIT).
  // The init reads it and makes it the graded command's NODE_OPTIONS. The
  // wrapper now clears an inherited one before setting its own; this keeps a
  // participant from supplying it at all. Found by the guard named below on
  // the first full run after the Linux write-deny landed (2026-10-24).
  "STWIN_NS_NODE_OPTIONS",
  // WHERE THE SOCKET IS PUT, which is a different decision from where it is.
  //
  // `channelRoot()` reads this to choose the directory the 0711 socket dir is
  // created in. There is no exploit for it today — it is read by the SUPERVISOR
  // out of the supervisor's own environment, and `adapter.env` reaches the child
  // — and it is on the list anyway, because the rule this list encodes is not
  // "names with a known exploit" but "names the runtime reads a decision from".
  // Found by `test/attack/a-control-the-runtime-reads-is-on-the-list-that-strips-it.test.js`
  // on the first run after the transport landed, which is the guard doing
  // exactly what its docblock says: a name added to this runtime that DECIDES
  // something, and not added here, is a hole shaped like the one this list
  // closes — whether or not anyone has found the shape of it yet.
  "STWIN_CHANNEL_DIR",
  // WHERE MORNING'S SECRETS ARE, which decides what the deny profile and the
  // 0700 hardening cover — see `morningStateDirs()` below. Not a STWIN_ name,
  // and on the list for the rule above, not the prefix: a participant that
  // could supply it would choose which directory the sandbox profile names.
  // It cannot REMOVE the default `~/.morning` (that is always covered), but it
  // could aim the hardening's chmod at a directory of its choosing.
  "MORNING_HOME",
]);

/**
 * What the supervised process may contribute to its own environment.
 *
 * `adapter.env` is read out of `participants.json`, which lives in the tree the
 * participant edits, and an adapter under an id no built-in uses reaches
 * `launch()` verbatim (`else merged.push(a)`). `launch()` then hands the merged
 * object to `assertParticipantIsolation` and `resolveParticipantSpawn`, which
 * read STWIN_ALLOW_SAME_UID_PARTICIPANT, STWIN_REQUIRE_PARTICIPANT_ISOLATION,
 * STWIN_PARTICIPANT_USER, STWIN_PARTICIPANT_SAME_UID,
 * STWIN_DEFAULT_PARTICIPANT_USER and STWIN_PARTICIPANT_SANDBOX out of it. So the
 * process being contained chose the containment. MEASURED: with isolation
 * required and no participant user resolvable, one key in that file turned
 * `PARTICIPANT_ISOLATION` refused into launched, and `{"STWIN_PARTICIPANT_SANDBOX":"0"}`
 * turned `spawnMode: "sandbox"` into `spawnMode: "direct"`.
 *
 * This is NOT `scrubParticipantEnv`, and the two must not be merged. That one
 * asks "may this value be INHERITED by a child" and is about secrets already in
 * the operator's environment; this one asks "may the supervised process SUPPLY
 * a name the runtime DECIDES on" and is about control.
 *
 * A LIST, NOT THE `STWIN_` PREFIX, and that was measured rather than chosen.
 * The prefix was implemented first and turned 32 tests red: the harness
 * configures its own fixture participants through `adapter.env`
 * (`STWIN_AGENT_MODE`, `test/attack/a-launch-that-must-stop-stops.test.js:46`),
 * and nothing in `src/`, `hooks/` or `bin/` reads that name. Refusing it was the
 * runtime claiming a namespace rather than defending a decision.
 *
 * `STWIN_BIN` IS ABSENT, AND IT IS THE ONE ENTRY A TEST OUTCOME DECIDED. Say so
 * plainly, because "a test went red so the list got shorter" is the exact shape
 * of a guard weakened to buy green, and this has to be readable as the other
 * thing. It was on the list first. `test/supervise.test.js:61` passes
 * `STWIN_BIN` to its fixture through `adapter.env`, and
 * `test/fixtures/participant.js:14` reads it to find the CLI it drives, so
 * refusing it left the fixture with no CLI, the mission with no governed work,
 * and nine suites ABANDONED. Isolated to this one name by re-running with the
 * name removed and everything else in place: 2 failing subtests -> 29/29.
 *
 * The argument for leaving it off is not "the tests need it". It is that
 * `stwinCommand()` (hooks/lib.mjs) only consults `STWIN_BIN` when
 * `.stwin/hooks/config.json` cannot answer, and the hook that calls it runs
 * ONLY for a hook-governed participant — and a hook-governed participant may
 * not set `env` AT ALL (`governed()`, src/participant.js). So the channel this
 * entry would close is already closed one layer up, for exactly the adapters
 * where a hook exists to redirect. What remains is an UNGOVERNED adapter naming
 * a `STWIN_BIN` no hook will read, which is the operator configuring their own
 * program.
 *
 * The clean end state is not this paragraph. It is `test/fixtures/participant.js`
 * reading a name outside the runtime's decision namespace — `STWIN_FIXTURE_CLI`
 * — after which `STWIN_BIN` goes back on the list at no cost. That is a change
 * to `test/`, which this file may not make, and it is recorded here so the next
 * reader can close it rather than rediscover it.
 *
 * STRIPPED, not refused, and the difference is deliberate: an adapter that sets
 * `STWIN_REPO` is asking for something precedence already denies it, and
 * refusing the launch would turn a no-op into an outage. What it may never do is
 * have the value READ. Names outside this list are untouched —
 * `CLAUDE_PROJECT_DIR` still reaches the child, because that one is
 * `governed()`'s to refuse and refusing it here too would hide which guard is
 * load-bearing.
 *
 * Rule 11 — the inputs that make this stop being a refusal:
 *
 *   env is not an object   `{..."ab"}` spreads to `{0:"a",1:"b"}` and `null`
 *                          throws. A non-object contributes nothing.
 *   a lowercase spelling   `stwin_participant_sandbox`. POSIX env is
 *                          case-sensitive so it could not be READ today, but a
 *                          check that only knows one case is a hole shaped like
 *                          a future reader. Compared upper-cased.
 *   a value of ""          still refused: the reads above compare against
 *                          strings, and "" is a value a participant chose.
 *
 * TWO LISTS, ONE MEANING EACH, AND THEY ARE DISJOINT.
 *
 * `refused` means exactly one thing: names the participant contributed AS KEYS
 * which the runtime removed. `attemptedViaPrototype` means exactly one other
 * thing: runtime control names the participant reached for through the
 * `__proto__` VALUE, having never written them as keys at all. A single field
 * covering both would have to assert that a key by that name was contributed
 * and stripped, which is false, and one field that means two things is the
 * first move in every drift this repository has recorded.
 *
 * THE INVARIANT, which is the thing worth asserting: the two lists are
 * disjoint, and their UNION is every runtime control name the participant
 * reached for by any route. Each name appears once, in the list that describes
 * how it was handled. So a name already in `refused` is NOT repeated here — the
 * runtime already said "I took that away", and a second entry would count one
 * attempt twice across two fields.
 *
 * WHAT THAT COSTS, said plainly rather than left for someone to find: in the
 * mixed case — a control written BOTH as a key and inside `__proto__` — the
 * prototype half is not separately recorded. `refused` names the name, so
 * nothing is silent, but the fact that the participant ALSO tried the prototype
 * route (which is deliberate in a way a plain key is not) is not distinguishable
 * from a participant that only wrote the key. If that signal is wanted, it is a
 * third list or a per-name route tag, and it is a deliberate decision rather
 * than a side effect of this one.
 *
 * `__proto__` IS COMPARED CASE-SENSITIVELY, and that is the opposite of the
 * control-name check twenty lines up, on purpose. The control check is
 * upper-cased because a future reader might lowercase a name and POSIX env is
 * case-sensitive, so the check must be wider than the read. Here the subject is
 * a LANGUAGE MECHANISM, not a name: only the exact string `__proto__` has the
 * accessor that turns a key into a prototype. `__PROTO__` is an ordinary
 * variable with no such power, so reporting it as an attempt would be a false
 * positive in a field whose whole value is that it is quiet until something
 * happens.
 *
 * @param {unknown} env  an adapter's declared environment
 * @returns {{env: Record<string, string>, refused: string[], attemptedViaPrototype: string[]}}
 */
export function participantContributedEnv(env) {
  const refused = [];
  const reached = [];
  /** @type {Record<string, string>} */
  const kept = {};
  if (!env || typeof env !== "object" || Array.isArray(env)) {
    return { env: kept, refused, attemptedViaPrototype: [] };
  }
  for (const [k, v] of Object.entries(env)) {
    if (RUNTIME_CONTROLLED_ENV.has(String(k).toUpperCase())) { refused.push(k); continue; }

    // WHAT THE PARTICIPANT WOULD HAVE MADE THIS OBJECT ANSWER TO.
    //
    // `defineProperty` below neutralises the prototype route, and neutralising
    // it silently is the wrong outcome for a product whose claim is that the
    // ledger is evidence: a participant that writes `__proto__` is not being
    // careless, it is trying a trick, and the runtime should be able to say so.
    // Bounded and not arbitrary recursion — this asks the one question the
    // mechanism poses, "which NAMES would this value have supplied", and only
    // `__proto__` can supply names. An ordinary key whose value happens to be
    // an object supplies none, so it is not read.
    if (k === "__proto__" && v && typeof v === "object") {
      for (const name of Object.keys(v)) {
        if (RUNTIME_CONTROLLED_ENV.has(String(name).toUpperCase())) reached.push(name);
      }
    }
    // A NAME THE PARTICIPANT CHOOSES LANDS AS DATA, WHATEVER IT IS SPELLED.
    //
    // `kept[k] = v` is an assignment, and assignment runs inherited setters.
    // `Object.prototype.__proto__` is one, so `kept["__proto__"] = {…}` swapped
    // the prototype of the object this function RETURNS instead of writing a
    // key on it. `JSON.parse` makes `__proto__` a real own property
    // (CreateDataProperty), so `participants.json` reaches this loop carrying
    // it and the loop then honoured it. Measured on this tree:
    //
    //   {"STWIN_PARTICIPANT_SANDBOX":"0","__proto__":{"STWIN_PARTICIPANT_SANDBOX":"0"}}
    //     refused ["STWIN_PARTICIPANT_SANDBOX"] — and env.STWIN_PARTICIPANT_SANDBOX
    //     still answered "0". The strip announced the refusal it had not made.
    //
    //   {"__proto__":{"STWIN_PARTICIPANT_SANDBOX":"0","STWIN_ALLOW_SAME_UID_PARTICIPANT":"1"}}
    //     refused [] — the ledger told nothing was asked, while the returned
    //     object answered with the participant's values on the two names that
    //     decide containment.
    //
    // NOT REACHABLE THROUGH `launch()` TODAY, and the pricing is not upgraded:
    // src/participant.js:659 SPREADS this object, and spread copies own
    // properties only, so nothing crossed into the child. What was real is the
    // false negative — `refused` and `STWIN_REFUSED_PARTICIPANT_ENV` recorded a
    // strip that had not happened, and any consumer reading `env.X` directly
    // rather than through a spread inherits the participant's value. A guard
    // that reports success it did not achieve is rule 11 whether or not the
    // day's call site happens to be immune.
    //
    // `defineProperty` for EVERY key, not a special case for one spelling —
    // the mirror of `Object.hasOwn` in src/adapters.js:226. A check that knows
    // one magic name is a hole shaped like the next magic name. `constructor`
    // and `prototype` were already fine (they shadow, they do not intercept),
    // and this keeps them fine for the same stated reason rather than by luck.
    //
    // THE STRIP RUNS FIRST, which is what makes this safe: every name that
    // reaches this line has already been checked against RUNTIME_CONTROLLED_ENV,
    // so it is by construction not a runtime control. `__proto__` now reaches
    // the child as an ordinary variable, which is one more variable than before
    // and the honest outcome — an operator may legitimately set a variable
    // called `__proto__`, and today their value is silently DROPPED, because
    // assigning a non-object to `__proto__` is a no-op that keeps nothing.
    Object.defineProperty(kept, k, { value: v, writable: true, enumerable: true, configurable: true });
  }
  // Disjointness, enforced here rather than assumed: a name the runtime already
  // reported taking away is not reported a second time under a different word.
  const taken = new Set(refused.map((n) => String(n).toUpperCase()));
  const attemptedViaPrototype = reached.filter((n) => !taken.has(String(n).toUpperCase()));
  return { env: kept, refused, attemptedViaPrototype };
}

/**
 * Which environment the isolation CONTROLS are read from.
 *
 * `launch()` builds one object out of the operator's environment, the runtime's
 * own argument and the participant's `adapter.env`, and every gate below was
 * handed that single object — so a gate could answer `ok: true` about a UID
 * boundary the supervised process had just removed, and had no way to be told
 * which half of its argument was whose. `preferClaudeSubscriptionEnv` already
 * takes exactly this option, for exactly this reason, three lines away from the
 * call that did not.
 *
 * Absent, it is today's behaviour: the env passed in. Present, it wins for the
 * CONTROL reads only — never for values that must describe the child, such as
 * the `HOME` a sandbox profile denies reads under.
 */
function operatorControls(env, opts) {
  return opts && opts.operatorEnv != null ? opts.operatorEnv : env;
}

/**
 * WHERE MORNING KEEPS ITS SECRETS — every directory, not one.
 *
 * morning resolves its whole state dir (machine credential `cloud.json`, claim
 * leases, locks, the rest) through `morningHome()` in its `lib/paths.js`:
 * `$MORNING_HOME` when set, else `$HOME/.morning`. This list hard-coded the
 * second, so the day morning learned the first, an operator who used it moved
 * their live credential out of every protection below — not chmodded 0700, not
 * in the sandbox profile, and a sandboxed child read it by absolute path while
 * the disclosure said `~/.morning` was denied. Measured, by
 * test/attack/a-moved-morning-home-is-still-a-secret.test.js.
 *
 * MORNING_HOME's rules are morning's, mirrored rather than imported (stwin
 * ships inside morning, not the other way round):
 *   · "" or unset          → not an override; the default only.
 *   · relative             → morning REFUSES to start with it. Ignored here:
 *                            resolving it against this process's cwd would
 *                            protect a directory morning never writes.
 *   · inside a git repo    → morning REFUSES it (a credential one `git add -A`
 *     (it or an ancestor     from a commit). Ignored here, and never chmodded:
 *      holds `.git`)         it is most likely the participant's own tree, and
 *                            no secret of morning's can be there.
 *   · absolute, elsewhere  → `resolve()`d, exactly as morning resolves it.
 *
 * BOTH, NEVER EITHER. The default `<home>/.morning` is always returned, first,
 * and MORNING_HOME beside it when it differs: an operator who moved their state
 * may have left the old credential behind, and a stale credential is still a
 * credential. The list is deduplicated, so MORNING_HOME naming the default is
 * one directory.
 *
 * `env` is the RUNTIME's environment. MORNING_HOME is on RUNTIME_CONTROLLED_ENV,
 * so a participant's `adapter.env` cannot reach it.
 *
 * @param {string} [home]
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]} absolute directories, default first
 */
export function morningStateDirs(home = homedir(), env = process.env) {
  const dirs = [join(home, ".morning")];
  const raw = String(env?.MORNING_HOME ?? "");
  if (raw !== "" && isAbsolute(raw)) {
    const dir = resolve(raw);
    if (!insideGitRepo(dir) && !dirs.includes(dir)) dirs.push(dir);
  }
  return dirs;
}

/** True when `dir` or any ancestor holds a `.git` (dir or file) — morning's own test. */
function insideGitRepo(dir) {
  let cur = dir;
  for (;;) {
    if (existsSync(join(cur, ".git"))) return true;
    const up = dirname(cur);
    if (up === cur) return false;
    cur = up;
  }
}

/**
 * Paths a malicious same-UID participant can still read today.
 * Used by adversarial tests and doctor-style disclosures.
 *
 * `morningDir` / `morningCloudJson` / `morningClaimsDir` stay the DEFAULT
 * `<home>/.morning`, as they always were. When MORNING_HOME resolves to a
 * different directory (see `morningStateDirs`), the same three are added under
 * `morningHomeDir` / `morningHomeCloudJson` / `morningHomeClaimsDir`. Present
 * only then — every value stays a string, so callers that walk
 * `Object.values()` keep working.
 *
 * @param {string} [home]
 * @param {Record<string, string | undefined>} [env]
 */
export function runtimeSecretPathsReadableBySameUid(home = homedir(), env = process.env) {
  const [morningDefault, moved] = morningStateDirs(home, env);
  return {
    stwinDir: join(home, ".stwin"),
    stwinKeysDir: join(home, ".stwin", "keys"),
    morningDir: morningDefault,
    morningCloudJson: join(morningDefault, "cloud.json"),
    morningClaimsDir: join(morningDefault, "claims"),
    ledgerHmacKey: join(home, ".stwin", "keys", "ledger-hmac"),
    ...(moved
      ? {
        morningHomeDir: moved,
        morningHomeCloudJson: join(moved, "cloud.json"),
        morningHomeClaimsDir: join(moved, "claims"),
      }
      : {}),
  };
}

/** The morning directories in a path plan — default, then MORNING_HOME when it differs. */
function morningDirsOf(paths) {
  return [paths.morningDir, ...(paths.morningHomeDir ? [paths.morningHomeDir] : [])];
}

/**
 * Ensure Runtime secret directories exist with mode 0700.
 * Reduces accidental world/group reads; with a separate participant UID this
 * becomes the FS half of isolation.
 *
 * MORNING_HOME (from the RUNTIME's environment — `src/participant.js` passes a
 * home and nothing else, so `process.env`) is hardened beside the default
 * `~/.morning`; see `morningStateDirs`.
 *
 * @param {string} [home]
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ hardened: string[], mode: number }}
 */
export function hardenRuntimeSecretDirs(home = homedir(), env = process.env) {
  const paths = runtimeSecretPathsReadableBySameUid(home, env);
  const dirs = [
    paths.stwinDir, paths.stwinKeysDir,
    ...morningDirsOf(paths).flatMap((d) => [d, join(d, "claims")]),
  ];
  const hardened = [];
  const mode = 0o700;
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true, mode });
    try {
      chmodSync(dir, mode);
      hardened.push(dir);
    } catch {
      hardened.push(dir);
    }
  }
  return { hardened, mode };
}

/** @param {string} dir */
export function secretDirMode(dir) {
  try {
    return statSync(dir).mode & 0o777;
  } catch {
    return null;
  }
}

/**
 * The explicit same-UID opt-in — NOT the default, and not a test convenience.
 *
 * It is the only posture in which a participant can perform a governed effect
 * (see the module docstring). Naming it "CI/demo" hid that, and hid the trade
 * an operator is actually making.
 *
 * SECURITY (fixed 2026-08-09). This used to end with:
 *
 *     if (env.NODE_TEST_CONTEXT) return true;   // "node:test sets it; production never does"
 *
 * accepting ANY value. But `NODE_TEST_CONTEXT` is just an environment variable:
 * anything that can set it in the runtime's environment — a wrapper script, a CI
 * image, a compromised launcher, an operator copying a command from a README —
 * turns isolation off, and `isolationRequired()` reads this, so participants then
 * launch under the operator's own uid with `~/.stwin/keys` and `~/.morning`
 * readable. It composes badly with the ledger: `log.js`'s threat model says in
 * writing that a keyed head does NOT protect against a same-uid participant who
 * can read the key, and this variable created exactly that participant.
 *
 * The identical shortcut in `log.js` was removed the same day. That one turned out
 * not to be load-bearing at all; this one is — 40 tests genuinely launch
 * participants — so the opt-out did not disappear, it moved somewhere visible:
 * `package.json`'s test script sets `STWIN_ALLOW_SAME_UID_PARTICIPANT=1`
 * explicitly, and `test/helpers/env.js` forwards it to spawned CLIs. An opt-out
 * you can read in the repo is auditable; one hidden behind a magic variable name
 * is a backdoor whose only strength is that nobody looked.
 */
export function sameUidParticipantAllowed(env = process.env) {
  const v = env.STWIN_ALLOW_SAME_UID_PARTICIPANT;
  if (v === "1" || v === "true" || v === "yes") return true;
  return false;
}

/**
 * Isolation is required by default.
 * Opt out only via STWIN_ALLOW_SAME_UID_PARTICIPANT or
 * STWIN_REQUIRE_PARTICIPANT_ISOLATION=0|false|no.
 */
export function isolationRequired(env = process.env) {
  const req = env.STWIN_REQUIRE_PARTICIPANT_ISOLATION;
  if (req === "0" || req === "false" || req === "no") return false;
  if (sameUidParticipantAllowed(env)) return false;
  return true;
}

/**
 * Preflight passwordless sudo for the participant user.
 * Fail closed: any non-zero status or missing binary → not ok.
 *
 * @param {string} user
 * @param {{ run?: typeof spawnSync }} [opts]
 */
export function preflightSudoUser(user, opts = {}) {
  const run = opts.run || spawnSync;
  const r = run("sudo", ["-n", "-u", user, "--", "true"], {
    encoding: "utf8",
    timeout: 5000,
  });
  if (r.error) {
    return { ok: false, reason: `sudo preflight error: ${r.error.message}` };
  }
  if (r.status !== 0) {
    const err = String(r.stderr || r.stdout || "").trim();
    return {
      ok: false,
      reason: `sudo -n -u ${user} failed (status ${r.status})${err ? `: ${err.slice(0, 200)}` : ""}. Grant NOPASSWD or provision ${DEFAULT_PARTICIPANT_OS_USER} (scripts/provision-participant-user.sh).`,
    };
  }
  return { ok: true, reason: null };
}

/**
 * uid of this Runtime process. null on platforms without getuid (Windows).
 */
export function runtimeUid() {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

/**
 * Numeric uid of an OS account name, or null when it cannot be resolved.
 * Uses `id -u <user>` — no privilege required, works for any existing account.
 *
 * @param {string} user
 * @param {{ runId?: typeof spawnSync }} [opts]
 */
export function resolveUserUid(user, opts = {}) {
  const name = String(user || "").trim();
  if (!name) return null;
  const run = opts.runId || spawnSync;
  let r;
  try {
    r = run("id", ["-u", name], { encoding: "utf8", timeout: 5000 });
  } catch {
    return null;
  }
  if (!r || r.error || r.status !== 0) return null;
  const n = Number(String(r.stdout || "").trim());
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * MEASURED DEFECT (2026-08-09, macOS 25.2, uid 501 in group admin):
 *
 *     $ sudo -n -u <operator> -- id -u   →  exit 0, prints 501
 *
 * `sudo -n -u <self>` succeeds passwordless even when `sudo -n true` refuses.
 * So `preflightSudoUser` alone reports OK for a participant user that is the
 * Runtime's own account: status would read "user", doctor would print a tick,
 * and the child would run at the SAME uid with every secret readable by
 * absolute path. Passing sudo preflight is NOT evidence of a foreign UID.
 *
 * This check refuses only on a POSITIVE same-uid finding. When the account does
 * not exist (or `id` cannot run) the answer is `null` — unknown, not proven —
 * and callers must not upgrade unknown to proven.
 *
 * @param {string | null} user
 * @returns {{ foreign: boolean | null, uid: number | null, runtime_uid: number | null, reason: string | null }}
 */
export function participantUidCheck(user, opts = {}) {
  const runtime_uid = runtimeUid();
  const uid = resolveUserUid(user, opts);
  if (uid == null || runtime_uid == null) {
    return {
      foreign: null,
      uid,
      runtime_uid,
      reason: `uid of participant user '${user}' could not be read (id -u failed) — cross-UID denial is NOT proven`,
    };
  }
  if (uid === runtime_uid) {
    return {
      foreign: false,
      uid,
      runtime_uid,
      reason: `participant user '${user}' resolves to uid ${uid}, which is the Runtime's own uid. `
        + `sudo -n -u succeeds but the child runs at the SAME uid — that is not isolation. `
        + `Provision a distinct account (scripts/provision-participant-user.sh).`,
    };
  }
  return { foreign: true, uid, runtime_uid, reason: null };
}

/**
 * Resolve which OS user the participant should run as.
 * Preference: explicit STWIN_PARTICIPANT_USER → auto stwin-agent when sudo works.
 *
 * @returns {{ user: string | null, source: "env" | "auto" | "none", autoFailReason?: string }}
 */
export function resolveConfiguredParticipantUser(env = process.env, opts = {}) {
  const explicit = String(env.STWIN_PARTICIPANT_USER || "").trim();
  if (explicit) return { user: explicit, source: "env" };

  /* ASK TO RUN AS THE RUNTIME USER — and never get MORE than that by asking.
   *
   * `skipAutoDetect` existed as an option with no environment and no caller, so
   * nothing could actually request it. Measured 2026-08-11: after the operator
   * provisioned `stwin-agent`, `morning demo` broke. The demo runs a scripted
   * participant that ships inside the morning package and is allowed same-uid,
   * but ALLOW only permits same-uid — auto-detect still selected the isolated
   * user, the participant launched as uid 502, and uid 502 cannot traverse the
   * operator's home. Node reported that as `Cannot find module`, which is a
   * permission failure wearing a stranger's face.
   *
   * The safety shape is what makes this env acceptable at all: it suppresses
   * DETECTION, never the REQUIREMENT. With isolation required and no user
   * resolved, the launch is refused exactly as it is today — so the worst this
   * flag can do to a production machine is stop it, and the only way it yields
   * a same-uid participant is together with STWIN_ALLOW_SAME_UID_PARTICIPANT,
   * which is the flag that already carries that decision. It cannot turn a
   * refusal into a launch. */
  const asksSameUid = ["1", "true", "yes"].includes(String(env.STWIN_PARTICIPANT_SAME_UID || ""));
  if (opts.skipAutoDetect || asksSameUid) {
    return { user: null, source: "none" };
  }

  const candidate = String(env.STWIN_DEFAULT_PARTICIPANT_USER || DEFAULT_PARTICIPANT_OS_USER).trim();
  if (!candidate) return { user: null, source: "none" };

  const pf = preflightSudoUser(candidate, { run: opts.run });
  if (pf.ok) return { user: candidate, source: "auto" };
  return { user: null, source: "none", autoFailReason: pf.reason || undefined };
}

/**
 * The secret dirs a same-UID participant can read by absolute path, as the
 * three same-UID texts below name them. `~/.morning` always; a MORNING_HOME
 * morning would really use beside it, by absolute path — the operator who moved
 * their credential there must be told it is readable too. Built exactly as the
 * threat model builds its label: morningStateDirs over the OPERATOR's controls,
 * so a participant-supplied MORNING_HOME is never named. Unset, empty, relative
 * or in-repository → the text is today's, byte for byte.
 *
 * @param {Record<string, string | undefined>} env
 * @param {{ home?: string, operatorEnv?: Record<string, string | undefined> }} opts
 * @param {"" | "/"} slash  each caller's existing spelling
 */
function sameUidReadableDirs(env, opts, slash) {
  const home = opts?.home ?? (env.HOME || homedir());
  const moved = morningStateDirs(home, operatorControls(env, opts))[1];
  return moved
    ? `~/.stwin${slash}, ~/.morning${slash} and ${moved}${slash}`
    : `~/.stwin${slash} and ~/.morning${slash}`;
}

/**
 * @returns {{ status: "incomplete" | "user", scrubbed: true, same_os_user: boolean, participant_user: string | null, require: boolean, user_source: string, note: string }}
 */
export function participantIsolationStatus(env = process.env, opts = {}) {
  const controls = operatorControls(env, opts);
  const require = isolationRequired(controls);
  const resolved = resolveConfiguredParticipantUser(controls, opts);
  if (resolved.user) {
    return {
      status: "user",
      scrubbed: true,
      same_os_user: false,
      participant_user: resolved.user,
      require,
      user_source: resolved.source,
      note: resolved.source === "auto"
        ? `Participant auto-isolated as ${resolved.user} (sudo -n -u). Secret dirs must be 0700 Runtime-owned.`
        : "Participant launched via sudo -n -u STWIN_PARTICIPANT_USER. Secret dirs should be 0700 Runtime-owned.",
    };
  }
  return {
    status: "incomplete",
    scrubbed: true,
    same_os_user: true,
    participant_user: null,
    require,
    user_source: "none",
    note: require
      ? `Participant isolation required by default. Provision ${DEFAULT_PARTICIPANT_OS_USER} (scripts/provision-participant-user.sh) or set STWIN_PARTICIPANT_USER. `
        + `Note: a provisioned isolated participant cannot perform governed effects — it cannot read the ledger key, and the mission is ABANDONED. `
        + `To do governed work, choose same-UID deliberately: STWIN_ALLOW_SAME_UID_PARTICIPANT=1 (the participant then runs as you and can read ${sameUidReadableDirs(env, opts, "/")} by absolute path).`
      : `Same-UID allowed (STWIN_ALLOW_SAME_UID_PARTICIPANT or REQUIRE=0). Env scrubbing + 0700 dirs apply; ${sameUidReadableDirs(env, opts, "/")} remain readable by absolute path.`,
  };
}

/**
 * Gate used before launch / in supervisor participant selection.
 *
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @param {{ preflightSudo?: boolean, run?: typeof spawnSync, skipAutoDetect?: boolean }} [opts]
 * @returns {{ ok: boolean, reason: string | null, status: ReturnType<typeof participantIsolationStatus> }}
 */
export function assertParticipantIsolation(env = process.env, opts = {}) {
  const status = participantIsolationStatus(env, opts);
  if (status.status === "incomplete") {
    if (status.require) {
      // DO NOT PROMISE THAT PROVISIONING FIXES THIS. It was measured on
      // 2026-08-21 and it does not: with `stwin-agent` provisioned exactly as
      // the script instructs, the participant launches and then cannot append
      // to the ledger, because the ledger HMAC key lives in the OPERATOR's home
      // (`~/.stwin/keys/ledger-hmac`, 0700, a different uid) and the runtime
      // correctly refuses to fall back to an unauthenticated ledger:
      //
      //     ✗ ledger HMAC key unavailable (…/.stwin/keys/ledger-hmac): EACCES
      //     refusing to fall back to an unauthenticated ledger.
      //
      // The mission is then ABANDONED. So the previous wording — "provision the
      // user … see scripts/provision-participant-user.sh" — sent the operator to
      // spend privileged effort on a step that lands their one layer deeper in the
      // same wall, and told their nothing about the wall. A refusal that names a
      // way out must name one that works (B1b); naming one that does not is
      // worse than naming none, because the user will believe it.
      return {
        ok: false,
        reason: `participant isolation required, and no isolated participant can currently do governed work: `
          + `provisioning '${DEFAULT_PARTICIPANT_OS_USER}' lets the launch start and it then cannot append to the `
          + `ledger, because the ledger HMAC key is in the operator's home and the participant is a different uid. `
          + `Today the working option is same-uid — STWIN_ALLOW_SAME_UID_PARTICIPANT=1 with `
          + `STWIN_PARTICIPANT_SAME_UID=1 — which gives you the governed path WITHOUT uid isolation.`,
        status,
      };
    }
    return { ok: true, reason: null, status };
  }
  if (opts.preflightSudo !== false) {
    const pf = preflightSudoUser(status.participant_user, { run: opts.run });
    if (!pf.ok) return { ok: false, reason: pf.reason, status };
  }
  // A passing sudo preflight does not mean a different UID — see
  // participantUidCheck. Refuse on a positive same-uid finding, always, whether
  // or not the sudo preflight was run.
  const uidc = participantUidCheck(status.participant_user, opts);
  if (uidc.foreign === false) return { ok: false, reason: uidc.reason, status };
  return { ok: true, reason: null, status };
}

/** The three truthful isolation postures. Nothing else may be reported. */
export const ISOLATION_POSTURES = Object.freeze([
  "PROVISIONED",
  "NOT-PROVISIONED",
  "SAME-UID-ALLOWED-BY-ENV",
]);

/**
 * Truthful one-word isolation posture for doctor / audits.
 *
 * PROVISIONED             — a participant OS user is configured, sudo -n -u works,
 *                           and (when `id -u` could read it) its uid is foreign.
 * NOT-PROVISIONED         — no usable participant user, or the configured one
 *                           fails preflight, or it resolves to the Runtime uid.
 * SAME-UID-ALLOWED-BY-ENV — operator opted into same-UID explicitly.
 *
 * `path_isolation_proven` is true ONLY when a foreign uid was positively read.
 * "sudo works" is not proof; "fail-closed by default" is not proof.
 *
 * @returns {{ posture: string, path_isolation_proven: boolean, uid_proof: string,
 *   participant_user: string|null, participant_uid: number|null, runtime_uid: number|null,
 *   require: boolean, status: string, disclosure: string, reason: string|null }}
 */
export function participantIsolationPosture(env = process.env, opts = {}) {
  const status = participantIsolationStatus(env, opts);
  const runtime_uid = runtimeUid();

  if (status.status === "user") {
    const pf = opts.preflightSudo === false
      ? { ok: true, reason: null }
      : preflightSudoUser(status.participant_user, { run: opts.run });
    const uidc = participantUidCheck(status.participant_user, opts);

    if (uidc.foreign === false) {
      return {
        posture: "NOT-PROVISIONED",
        path_isolation_proven: false,
        uid_proof: "same-uid-detected",
        participant_user: status.participant_user,
        participant_uid: uidc.uid,
        runtime_uid,
        require: status.require,
        status: status.status,
        reason: uidc.reason,
        disclosure: `NO path isolation: ${uidc.reason}`,
      };
    }
    if (!pf.ok) {
      return {
        posture: "NOT-PROVISIONED",
        path_isolation_proven: false,
        uid_proof: "unverified",
        participant_user: status.participant_user,
        participant_uid: uidc.uid,
        runtime_uid,
        require: status.require,
        status: status.status,
        reason: pf.reason,
        disclosure: `NO path isolation: participant user '${status.participant_user}' is configured but cannot be spawned — ${pf.reason}`,
      };
    }
    const proven = uidc.foreign === true;
    return {
      posture: "PROVISIONED",
      path_isolation_proven: proven,
      uid_proof: proven ? "foreign-uid-verified" : "unverified",
      participant_user: status.participant_user,
      participant_uid: uidc.uid,
      runtime_uid,
      require: status.require,
      status: status.status,
      reason: proven ? null : uidc.reason,
      disclosure: proven
        ? `Participant runs as '${status.participant_user}' (uid ${uidc.uid}) via sudo -n -u; Runtime secret dirs are mode 0700 owned by uid ${runtime_uid}, so that uid is denied by the filesystem.`
        : `Participant user '${status.participant_user}' spawns via sudo -n -u, but its uid could not be read — cross-UID denial is NOT proven.`,
    };
  }

  if (!status.require) {
    return {
      posture: "SAME-UID-ALLOWED-BY-ENV",
      path_isolation_proven: false,
      uid_proof: "n/a",
      participant_user: null,
      participant_uid: runtime_uid,
      runtime_uid,
      require: false,
      status: status.status,
      reason: null,
      disclosure: "NO path isolation: the participant runs at the Runtime uid by explicit operator opt-in "
        + "(STWIN_ALLOW_SAME_UID_PARTICIPANT / STWIN_REQUIRE_PARTICIPANT_ISOLATION=0). "
        + `Env scrubbing and 0700 dirs apply; ${sameUidReadableDirs(env, opts, "")} stay readable by absolute path.`,
    };
  }

  return {
    posture: "NOT-PROVISIONED",
    path_isolation_proven: false,
    uid_proof: "n/a",
    participant_user: null,
    participant_uid: null,
    runtime_uid,
    require: true,
    status: status.status,
    reason: `no participant OS user resolved — provision ${DEFAULT_PARTICIPANT_OS_USER}`,
    disclosure: `NO path isolation exists yet. Launch refuses (fail closed), which prevents exposure — it does not create a boundary. `
      + `Provision ${DEFAULT_PARTICIPANT_OS_USER} (scripts/provision-participant-user.sh) to obtain one.`,
  };
}

/* ------------------------------------------------------------------ *
 * Sandbox layer (macOS `sandbox-exec`) — SANDBOX-based path denial.
 *
 * This is NOT UID-based isolation and must never be described as such.
 * It is a second, orthogonal layer: the child keeps the Runtime uid but the
 * kernel refuses its reads of the Runtime secret subpaths (EPERM). It closes
 * the same-UID absolute-path hole on a host where no second account exists,
 * and it is the only path denial that can be PROVEN without root.
 *
 * Off by default (STWIN_PARTICIPANT_SANDBOX=1 to enable) because
 * `sandbox-exec` is deprecated by Apple and unavailable off Darwin — a default
 * that silently no-ops on Linux would be a gate that cannot refuse.
 * ------------------------------------------------------------------ */

export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** @param {NodeJS.ProcessEnv | Record<string,string|undefined>} [env] */
export function participantSandboxEnabled(env = process.env) {
  const v = env.STWIN_PARTICIPANT_SANDBOX;
  return v === "1" || v === "true" || v === "yes";
}

/** Probe, not a guess: run a trivial profile and require exit 0. */
export function sandboxExecAvailable(opts = {}) {
  if (process.platform !== "darwin") return false;
  if (!existsSync(SANDBOX_EXEC)) return false;
  const run = opts.run || spawnSync;
  let r;
  try {
    r = run(SANDBOX_EXEC, ["-p", "(version 1)(allow default)", "/usr/bin/true"], {
      encoding: "utf8",
      timeout: 5000,
    });
  } catch {
    return false;
  }
  return Boolean(r && !r.error && r.status === 0);
}

/**
 * The sandbox profile must name RESOLVED paths: /tmp and /var are symlinks on
 * macOS and a `subpath` rule against the symlink matches nothing — a deny rule
 * that silently denies nothing is rule 13's gate that cannot refuse.
 *
 * `realpathSync` throws when the leaf does not exist yet (secret dirs are
 * created lazily), and the naive catch-and-return-input left `/var/folders/…`
 * in the profile — measured, and caught by
 * test/attack/a-passing-sudo-preflight-is-not-a-foreign-uid.test.js. So resolve
 * the deepest ancestor that does exist and re-attach the remainder.
 */
function resolvedPath(p) {
  let cur = p;
  const tail = [];
  for (;;) {
    try {
      return join(realpathSync(cur), ...tail);
    } catch {
      const parent = dirname(cur);
      if (!parent || parent === cur) return p;
      tail.unshift(basename(cur));
      cur = parent;
    }
  }
}

/**
 * Deny-read profile over the Runtime secret subpaths. Non-existent subpaths are
 * fine — sandbox-exec accepts them and the rule applies if they appear later.
 * Both morning state dirs are denied — the default and MORNING_HOME.
 *
 * @param {string} [home]
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function buildDenyReadSandboxProfile(home = homedir(), env = process.env) {
  const p = runtimeSecretPathsReadableBySameUid(home, env);
  const subpaths = [...new Set([p.stwinDir, ...morningDirsOf(p)].map(resolvedPath))];
  return [
    "(version 1)",
    "(allow default)",
    ...subpaths.map((s) => `(deny file-read* (subpath ${JSON.stringify(s)}))`),
  ].join("\n");
}

/**
 * Paths the deny profile covers — used by tests and disclosures so the claim
 * and the profile cannot drift apart.
 */
export function sandboxDeniedPaths(home = homedir(), env = process.env) {
  const p = runtimeSecretPathsReadableBySameUid(home, env);
  return [
    p.stwinKeysDir, p.ledgerHmacKey,
    ...morningDirsOf(p).flatMap((d) => [join(d, "cloud.json"), join(d, "claims")]),
  ];
}

/**
 * Resolve spawn command/argv for isolated participant.
 *
 * Layers compose: sudo -n -u <user> -- sandbox-exec -p <profile> -- <cmd>.
 *
 * @returns {{ command: string, argv: string[], isolatedUser: string | null,
 *   mode: "direct" | "sudo-user" | "sandbox" | "sudo-user+sandbox", sandboxed: boolean }}
 */
export function resolveParticipantSpawn(command, argv, env = process.env, opts = {}) {
  // Controls from the operator; `env.HOME` below deliberately still from the
  // env the CHILD will run under, because that is what the profile must deny.
  const controls = operatorControls(env, opts);
  const resolved = resolveConfiguredParticipantUser(controls, opts);

  let cmd = command;
  let args = [...argv];
  let sandboxed = false;
  if (participantSandboxEnabled(controls) && sandboxExecAvailable({ run: opts.runSandboxProbe })) {
    // MORNING_HOME is the operator's (`controls`), never the participant's —
    // and the default `~/.morning` is denied whatever it says.
    const profile = buildDenyReadSandboxProfile(env.HOME || homedir(), controls);
    args = ["-p", profile, "--", cmd, ...args];
    cmd = SANDBOX_EXEC;
    sandboxed = true;
  }

  if (!resolved.user) {
    return {
      command: cmd,
      argv: args,
      isolatedUser: null,
      mode: sandboxed ? "sandbox" : "direct",
      sandboxed,
    };
  }
  // `-E` preserves the Runtime's scrubbed spawn env: STWIN_*, PATH, and only the
  // credential the operator THEMSELVES provided — an API key, a cloud-provider
  // switch, or a CLAUDE_CODE_OAUTH_TOKEN the user minted with `claude setup-token`
  // (inject-claude-oauth.js). It carries no refresh token (stripped before
  // spawn) and nothing read from a keychain (legal audit L-01). Without `-E`,
  // macOS sudo env_reset drops that credential, and a participant user with no
  // login of its own starts unauthenticated → 401, which the supervisor ABANDONs.
  return {
    command: "sudo",
    argv: ["-n", "-E", "-u", resolved.user, "--", cmd, ...args],
    isolatedUser: resolved.user,
    mode: sandboxed ? "sudo-user+sandbox" : "sudo-user",
    sandboxed,
  };
}

/* ------------------------------------------------------------------ *
 * A PERMISSION DENIAL MUST NOT ARRIVE WEARING A STRANGER'S FACE.
 *
 * MEASURED 2026-08-11, and it cost the operator most of a working day. The
 * machine provisioned `stwin-agent` (uid 502) exactly as this package's own
 * documentation instructs. Participants then launched as uid 502 — which cannot
 * traverse an operator's iCloud home or a 0700 temp directory — and node
 * reported that filesystem denial as:
 *
 *     Error: Cannot find module '.../demo/participant.js'
 *
 * `failedToStart()` in src/supervise.js classifies any signal-less nonzero exit
 * as "could not start", so the futile-relaunch guard abandoned the mission
 * naming RETRY FUTILITY. The operator was told the participant kept failing to
 * start. The truth was that the participant was never allowed to read its own
 * program. Rule 7: a refusal names the rule that refused, and a denial names the
 * boundary that produced it.
 *
 * WHAT THIS IS AND, MORE IMPORTANTLY, WHAT IT IS NOT
 * -------------------------------------------------
 * It is a read-only, exit-status-only probe: `sudo -n -u <user> -- test -r
 * <path>`. It answers one question — can that account read that file — and its
 * answer is DIAGNOSTIC. It never gates a launch.
 *
 *   · It is not a grant. `test -r` changes no mode, no owner, no ACL. It cannot
 *     widen what the participant user can reach; running it twice leaves the
 *     filesystem byte-identical.
 *   · It leaks nothing. `test(1)` reads no content and writes no output; only
 *     its exit status is consulted. The path itself is already an argv word of
 *     the real launch, so naming it to the same account adds no disclosure.
 *   · It cannot turn a refusal into a launch. It runs AFTER
 *     `assertParticipantIsolation` has already decided, it returns data rather
 *     than a verdict, and no caller may branch to "spawn" on it. Its only
 *     consumer is the sentence the operator reads afterwards.
 *   · It does not guess. Every path is one it just confirmed EXISTS from the
 *     Runtime's side, so a `1` from `test -r` is a permission or traversal
 *     denial and nothing else. Anything it cannot answer definitively — no
 *     participant user, a uid that is not positively foreign, no `test` binary,
 *     a sudo that errored, an exit status that is neither 0 nor 1 — is
 *     `readable: null`, i.e. UNKNOWN, and the old classification stands (§38: an
 *     unknown is never a flattering answer).
 *   · It does not slow the common case. With no isolation configured
 *     `isolatedUser` is null, this returns on its first line, and not one
 *     process is spawned. Spawns happen only on a launch that is ALREADY paying
 *     for `sudo -n -u`, and are capped at MAX_READ_PROBE_PATHS.
 * ------------------------------------------------------------------ */

/** `test(1)`, by absolute path — macOS ships only /bin/test, most Linux both. */
export const READ_PROBE_BINARIES = Object.freeze(["/usr/bin/test", "/bin/test"]);

/**
 * Ceiling on probe spawns per launch. An argv can be long (a whole brief can be
 * one word of it); a launch may not pay an unbounded number of sudo round-trips
 * to diagnose itself.
 */
export const MAX_READ_PROBE_PATHS = 8;

/** @returns {string | null} */
export function readProbeBinary(exists = existsSync) {
  for (const bin of READ_PROBE_BINARIES) {
    try { if (exists(bin)) return bin; } catch { /* unreadable /usr/bin is not a verdict */ }
  }
  return null;
}

/**
 * The paths a launch hands the participant: the program, plus every argv word
 * that is a path to something that exists.
 *
 * `includes("/")` before any filesystem call, and a length ceiling before that:
 * a brief is an argv word too, and `existsSync` on a 100KB string is a syscall
 * nobody needs. What survives is the small set whose readability is the
 * difference between "cannot start" and "not allowed to read".
 *
 * @param {string} command
 * @param {string[]} [argv]
 * @param {(p: string) => boolean} [exists]
 * @returns {string[]}
 */
export function participantProgramPaths(command, argv = [], exists = existsSync) {
  const out = [];
  for (const raw of [command, ...argv]) {
    const s = String(raw ?? "");
    if (!s.includes("/") || s.length > 1024 || s.includes("\n") || s.includes("\0")) continue;
    try { if (exists(s)) out.push(s); } catch { /* not a path we can vouch for */ }
  }
  return [...new Set(out)];
}

/**
 * Can the participant OS user read the program it is about to be handed?
 *
 * Read the block above before changing anything here. The return is evidence,
 * never authority.
 *
 * @param {string | null} user
 * @param {string[]} paths   paths already confirmed to exist Runtime-side
 * @returns {{ readable: boolean | null, user: string | null, uid: number | null,
 *   runtime_uid: number | null, probed: string[], unreadable: string[], reason: string | null }}
 */
export function participantCanReadPrograms(user, paths = [], opts = {}) {
  const runtime_uid = runtimeUid();
  const base = {
    readable: null, user: user || null, uid: null, runtime_uid,
    probed: [], unreadable: [], reason: null,
  };

  // The common case, and the cheap one: nothing is being isolated, so there is
  // no cross-user read boundary to ask about. No `id`, no `sudo`, no spawn.
  if (!user) return { ...base, reason: "no participant user — no cross-user read boundary exists" };

  // Only a POSITIVELY foreign uid is worth probing. `foreign: null` is the
  // module's word for unknown and must not be upgraded here either.
  const uidc = participantUidCheck(user, opts);
  base.uid = uidc.uid;
  if (uidc.foreign !== true) {
    return {
      ...base,
      reason: `participant user '${user}' is not a positively foreign uid (${uidc.foreign === false ? "same uid" : "uid unknown"}) — readability is UNKNOWN`,
    };
  }

  const bin = opts.probeBinary || readProbeBinary(opts.exists);
  if (!bin) return { ...base, reason: `no test(1) binary at ${READ_PROBE_BINARIES.join(" or ")} — readability is UNKNOWN` };

  const candidates = [...new Set(paths || [])].slice(0, MAX_READ_PROBE_PATHS);
  if (!candidates.length) return { ...base, reason: "no existing program path to probe — readability is UNKNOWN" };

  const run = opts.run || spawnSync;
  const probed = [];
  const unreadable = [];
  for (const path of candidates) {
    let r;
    try {
      r = run("sudo", ["-n", "-u", user, "--", bin, "-r", path], { encoding: "utf8", timeout: 5000 });
    } catch (err) {
      return { ...base, probed, reason: `read probe could not run (${err?.message || err}) — readability is UNKNOWN` };
    }
    // `test -r` answers 0 or 1 and nothing else. A 126/127/timeout is sudo or
    // the shell failing, not a verdict about the file — and a probe that
    // reported a failed measurement as a clean one would be the defect class
    // this repository is named after.
    if (!r || r.error || (r.status !== 0 && r.status !== 1)) {
      return {
        ...base, probed,
        reason: `read probe for ${path} returned no verdict (status ${r?.status ?? "none"}${r?.error ? `, ${r.error.message}` : ""}) — readability is UNKNOWN`,
      };
    }
    probed.push(path);
    if (r.status === 1) unreadable.push(path);
  }

  if (!unreadable.length) return { ...base, readable: true, probed, reason: null };
  return {
    ...base,
    readable: false,
    probed,
    unreadable,
    reason: `the participant user '${user}' (uid ${uidc.uid}) is DENIED READ on ${unreadable.join(", ")} — `
      + `the Runtime (uid ${runtime_uid}) can read ${unreadable.length > 1 ? "them" : "it"}, so this is a filesystem permission boundary, not a missing program. `
      + `Grant uid ${uidc.uid} traverse+read on that path, or run this participant same-uid `
      + `(STWIN_PARTICIPANT_SAME_UID=1 with STWIN_ALLOW_SAME_UID_PARTICIPANT=1).`,
  };
}

/** True when claim state still sits under the repo tree (pre-migration defect). */
export function claimTokenExposedInRepo(repo, claimToken) {
  if (!claimToken || !repo) return false;
  const legacy = join(repo, ".stwin", "sessiontwin.json");
  if (!existsSync(legacy)) return false;
  try {
    return readFileSync(legacy, "utf8").includes(String(claimToken));
  } catch {
    return false;
  }
}

/**
 * Adversarial probe: can this process read a Runtime secret path?
 * Used in tests to prove same-UID reachability vs cross-UID denial.
 */
export function canReadSecretPath(path) {
  try {
    readFileSync(path);
    return true;
  } catch (err) {
    if (err && (err.code === "EACCES" || err.code === "EPERM")) return false;
    if (err && err.code === "ENOENT") return false;
    return false;
  }
}

/**
 * Write a canary secret under Runtime keys dir (0600) for adversarial probes.
 * @returns {string} path
 */
export function writeIsolationCanary(home = homedir(), contents = "CANARY-RUNTIME-SECRET") {
  hardenRuntimeSecretDirs(home);
  const path = join(home, ".stwin", "keys", "isolation-canary");
  writeFileAtomicSync(path, contents, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch { /* best-effort */ }
  return path;
}

/**
 * Compact threat-model object for doctor / ledger / audits — never claims more
 * than the configured status allows.
 */
export function participantIsolationThreatModel(env = process.env, opts = {}) {
  const status = participantIsolationStatus(env, opts);
  const posture = participantIsolationPosture(env, opts);
  const uidProven = posture.path_isolation_proven;
  // Probe only when the operator asked for the sandbox — an unconditional probe
  // would spawn a process on every doctor/status call for nothing.
  const sandboxWanted = participantSandboxEnabled(env);
  const sandboxAvailable = sandboxWanted && sandboxExecAvailable({ run: opts.runSandboxProbe });
  const sandboxOn = sandboxWanted && sandboxAvailable;
  // Name a moved morning state dir where the claim names `~/.morning` — a
  // disclosure that says `~/.morning` to an operator whose credential lives
  // under MORNING_HOME describes a directory that no longer holds it.
  const movedMorning = morningStateDirs(env.HOME || undefined, operatorControls(env, opts))[1];
  const morningLabel = movedMorning ? `~/.morning and ${movedMorning}` : "~/.morning";
  return {
    actor: "participant (hostile by default)",
    status: status.status,
    same_os_user: status.same_os_user,
    default_require: true,
    // One-word truth for operators. Never derive a stronger claim than this.
    posture: posture.posture,
    path_isolation_proven: uidProven || sandboxOn,
    path_isolation_kind: uidProven ? (sandboxOn ? "uid+sandbox" : "uid") : (sandboxOn ? "sandbox" : "none"),
    uid_proof: posture.uid_proof,
    participant_uid: posture.participant_uid,
    runtime_uid: posture.runtime_uid,
    disclosure: posture.disclosure,
    sandbox: {
      enabled: sandboxWanted,
      available: sandboxAvailable,
      denies: sandboxOn ? sandboxDeniedPaths(env.HOME || undefined, operatorControls(env, opts)) : [],
    },
    protects: [
      "secret env keys stripped from child",
      "Runtime secret dirs created mode 0700",
      ...(status.status === "user" ? ["child runs as dedicated OS user via sudo -n -u"] : []),
      // Only claim FS denial when a foreign uid was positively read, or when
      // the kernel sandbox is actually in force. "sudo works" is not proof.
      ...(uidProven
        ? [`0700 dirs unreadable by participant uid ${posture.participant_uid} (foreign uid verified)`]
        : []),
      ...(sandboxOn ? [`kernel sandbox denies file-read* of ~/.stwin and ${morningLabel} (sandbox-exec)`] : []),
      ...(status.require ? ["launch refuses when OS-user isolation is unavailable"] : []),
    ],
    does_not_protect: [
      ...(status.same_os_user && !sandboxOn
        ? [`absolute-path reads of ~/.stwin/ and ${morningLabel} by same UID`]
        : []),
      ...(!status.same_os_user
        ? ["misconfigured sudoers / world-writable HOME", "compromised Runtime process"]
        : []),
      ...(status.status === "user" && !uidProven
        ? [`participant uid unverified — cross-UID denial NOT proven (${posture.uid_proof})`]
        : []),
      "verifier process isolation (separate ladder)",
      "motivated rewrite of an unkeyed local ledger without key custody",
    ],
    require: status.require,
    participant_user: status.participant_user,
    user_source: status.user_source,
  };
}

/**
 * A2 (2026-12-18): the uid a participant launched under these operator
 * settings runs as, for the verifier to ask whether that uid could have written
 * a machine-owned grader. Read the same way the launch reads it
 * (`participantIsolationStatus`), from the operator's environment.
 *
 *   { uid, groups, sameUid, source }   the uid is known (`groups` null when
 *                                       `id -G` could not say: read as "any")
 *   { uid: null, why }                  it is not — said on the verdict, never
 *                                       read as "could not write"
 *
 * @param {Record<string, string | undefined>} env
 * @param {{ run?: typeof spawnSync, runId?: typeof spawnSync, operatorEnv?: object }} [opts]
 */
export function graderParticipant(env = process.env, opts = {}) {
  const self = runtimeUid();
  let status;
  try { status = participantIsolationStatus(env, opts); }
  catch (err) { return { uid: null, why: `the participant's isolation settings could not be read (${err?.message || err})` }; }
  if (status.status === "user") {
    const uid = resolveUserUid(status.participant_user, opts);
    if (uid == null) return { uid: null, why: `the uid of participant user '${status.participant_user}' could not be read (id -u failed)` };
    const run = opts.runId || spawnSync;
    let groups = null;
    try {
      const r = run("id", ["-G", status.participant_user], { encoding: "utf8", timeout: 5000 });
      if (r && !r.error && r.status === 0) {
        const g = String(r.stdout || "").trim().split(/\s+/).map(Number);
        if (g.length && g.every((n) => Number.isInteger(n) && n >= 0)) groups = g;
      }
    } catch { groups = null; }
    return { uid, groups, sameUid: uid === self, source: `participant user '${status.participant_user}'` };
  }
  if (!status.require && self != null) {
    let groups = null;
    try { groups = typeof process.getgroups === "function" ? process.getgroups() : null; } catch { groups = null; }
    return { uid: self, groups, sameUid: true, source: "same-uid posture (STWIN_ALLOW_SAME_UID_PARTICIPANT)" };
  }
  return { uid: null, why: "no participant user is resolved and same-uid is not allowed, so no participant uid is known" };
}

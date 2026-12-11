// Effect adapters.
//
// An adapter answers three questions about a kind of effect, and refusing to
// answer any of them is itself an answer:
//
//   How bad is it if this happens twice?      → reversibility class
//   How do I find out whether it landed?      → probe
//   How do I undo it?                         → compensation
//
// The third may legitimately be null. The second may not: an effect with no
// probe is `UNKNOWN`-on-crash *by definition*, and the runtime treats that as a
// fact about the world rather than a gap to paper over. That is why
// `no-probe-no-production` is a policy rule people actually write.
//
// This table is the beginning of the thing that eventually has to exist for
// every API anyone lets an agent touch: a public statement of what each call
// does when it fails halfway.

import {
  vetProbe, bindVerifier, trustedVerifiers,
  UnboundProbeCommand, UnboundExecutable, EXECUTABLE_SPEC_TYPES,
} from "./effects.js";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export const REVERSIBILITY = ["PURE", "REVERSIBLE", "COMPENSABLE", "IRREVERSIBLE"];

/**
 * @typedef {object} Adapter
 * @property {string} kind
 * @property {string} reversibility
 * @property {(target:object, ctx:object)=>object|null} probe   readback spec, or null if none exists
 * @property {(target:object, ctx:object)=>object|null} [compensate]
 * @property {boolean} [repeatable]  a second run under this identity is a second
 *                                   ATTEMPT, not a second effect on the world
 * @property {string} note   why this classification, in one line
 */

/**
 * Turn a NAME a proposal supplied into a command this repository owns, or
 * refuse loudly.
 *
 * The refusal is the point. Dropping the probe instead would leave the effect
 * merely unresolvable — survivable, silent, and exactly how the original defect
 * lasted. A participant that hands over a command string is making a mistake
 * worth naming: `stwin` will not run text that arrived in a proposal.
 *
 * @param {string} field  the target field, for the message
 * @param {*} name        what the proposal put there
 * @param {object} ctx    carries `repo`
 * @param {string} type   the executable spec type to build
 */
function named(field, name, ctx, type) {
  const raw = name === undefined || name === null ? "" : String(name).trim();
  if (!raw) return null;                       // not asked for at all
  const bound = bindVerifier(raw, ctx.repo);
  if (!bound) throw new UnboundProbeCommand(field, raw, [...trustedVerifiers(ctx.repo).keys()]);
  return { type, ...bound };
}

/**
 * The contract outcome a command IS, or null.
 *
 * Exact, after trimming, and exact on purpose. A prefix or a substring match
 * would let `npm test && curl evil` name `tests` and be graded by it — the
 * command that ran and the command that verifies would be different commands,
 * which is the shape of every defect this file's `named()` exists to prevent.
 * One outcome, or nothing.
 *
 * A duplicate id is already dropped by `trustedVerifiers`, so a name here
 * identifies exactly one command or does not resolve at all.
 */
function contractOutcomeRun(command, ctx) {
  const ran = typeof command === "string" ? command.trim() : "";
  if (!ran || !ctx?.repo) return null;
  for (const [id, entry] of trustedVerifiers(ctx.repo)) {
    if (entry.run === ran) return { type: "command_succeeds", ...bindVerifier(id, ctx.repo) };
  }
  return null;
}

/**
 * Each package manager's dependency record, in the order the manager itself
 * prefers them, and the one it writes when the repository has none yet.
 *
 * `writes: null` means the manager puts nothing in the tree (pip installs into
 * an environment), so with no record present there is nothing here to ask and
 * the effect stays honestly UNKNOWN rather than borrowing a witness.
 */
const INSTALL_RECORDS = {
  npm:  { records: ["npm-shrinkwrap.json", "package-lock.json"], writes: "package-lock.json" },
  yarn: { records: ["yarn.lock"], writes: "yarn.lock" },
  pnpm: { records: ["pnpm-lock.yaml"], writes: "pnpm-lock.yaml" },
  bun:  { records: ["bun.lock", "bun.lockb"], writes: "bun.lock" },
  pip:  { records: ["requirements.txt", REQUIREMENTS, "poetry.lock"], writes: null },
};
INSTALL_RECORDS.pip3 = INSTALL_RECORDS.pip;
function REQUIREMENTS(repo) {
  try {
    return readdirSync(repo).filter((n) => /^requirements[A-Za-z0-9._-]*\.txt$/.test(n)).sort();
  } catch { return []; }
}

/**
 * The `file_exists` witness for an install that named no lockfile, or null.
 *
 * The command is read for ONE thing: which manager it starts with, after any
 * leading `VAR=value` words. That word selects a row of `INSTALL_RECORDS`; no
 * other text from the command reaches the probe, so the path is always one of
 * the table's own relative names (or a `requirements*.txt` the repository
 * itself holds, read from its top directory). A command that does not START
 * with a manager — `cd elsewhere && npm install` — installs somewhere this
 * repository's record does not describe, and gets no witness.
 *
 * Rule 11 — what makes this stop being a check: a witness that exists whatever
 * happened. When the repository has no record yet, the witness is the file the
 * manager WRITES, so the probe answers FAILED until the install produced it.
 */
function installRecord(command, repo) {
  if (typeof command !== "string" || !repo) return null;
  const words = command.trim().split(/\s+/);
  let i = 0;
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
  const row = Object.hasOwn(INSTALL_RECORDS, words[i] || "") ? INSTALL_RECORDS[words[i]] : null;
  if (!row) return null;
  for (const r of row.records) {
    for (const name of typeof r === "function" ? r(repo) : [r]) {
      try { if (statSync(join(repo, name)).isFile()) return { type: "file_exists", path: name }; } catch { /* absent */ }
    }
  }
  return row.writes ? { type: "file_exists", path: row.writes } : null;
}

/** @type {Record<string, Adapter>} */
export const ADAPTERS = {
  "file.read": {
    kind: "file.read", reversibility: "PURE",
    probe: () => null,
    repeatable: true,
    note: "reads change nothing, so there is nothing to resolve",
  },

  // `dirs` is the one target shape `hooks/lib.mjs` builds for a shell
  // `mkdir [-p] <in-tree dirs>` it has fully decomposed (2026-10-03). It needs
  // its own witness: `file_exists` on `t.path` would ask about a field that
  // target does not carry (rule 11 — a check that ceased to exist), and with
  // several operands one path would vouch for all of them. `dirs_exist` asks
  // about every directory named, and that each is a directory.
  "file.write": {
    kind: "file.write", reversibility: "REVERSIBLE",
    probe: (t) => (t.dirs !== undefined
      ? { type: "dirs_exist", dirs: t.dirs }
      : t.expectContains
      ? { type: "file_contains", path: t.path, needle: t.expectContains }
      : t.expectAbsent
        ? { type: "file_absent_string", path: t.path, needle: t.expectAbsent }
        : { type: "file_exists", path: t.path }),
    note: "the filesystem can be read back directly",
  },

  // Two observables under one kind, because `git add` is classified `vcs.commit`
  // ("staging is part of committing", hooks/lib.mjs) and staging does not move
  // HEAD. Probing the index for a commit — or HEAD for a staging — is how both
  // resolved FAILED on the first live model run while the work sat committed.
  //
  // The discriminator is the command's leading verb, matched only when this
  // table can see the whole of it. Anything it cannot read stays on the commit
  // probe, whose own negative branch is now honest about not knowing.
  "vcs.commit": {
    kind: "vcs.commit", reversibility: "REVERSIBLE",
    probe: (t) => (/^\s*git\s+(add|stage)\b/.test(String(t.command || "")) && !/\bcommit\b/.test(String(t.command || ""))
      ? { type: "git_staged" }
      : { type: "git_trailer" }),
    compensate: () => ({ type: "git_revert" }),
    note: "git itself is the witness: a trailer or a moved HEAD for a commit, the index for a staging",
  },

  // The default policy `stwin init` writes has ALLOWed `vcs.branch` since it was
  // written (src/init.js:132) while this table had no entry for it — so an
  // effect the operator's own policy PERMITTED resolved `UNKNOWN` and
  // quarantined the mission. Permission and resolvability are two different
  // tables, and they had drifted apart with nothing comparing them.
  //
  // REVERSIBLE, not PURE: creating a branch changes the repository, and undoing
  // it is a real action (`git branch -D`) rather than a no-op.
  //
  // Two operations under one kind since 2026-09-17, when hooks/lib.mjs started
  // emitting it: `op: "create"` (the default, and what every effect proposed
  // before that date means) and `op: "switch"` — `git checkout <existing>`.
  // They need DIFFERENT witnesses. Probing a switch with `git_branch_exists`
  // would answer COMMITTED before the command ran, because the branch existed
  // already — a check that has ceased to exist, rule 11 — so a switch is
  // probed by where HEAD points. And a switch has NO compensation here:
  // `git_branch_delete` on the branch you merely moved to would destroy
  // somebody's branch, which is the opposite of undoing.
  "vcs.branch": {
    kind: "vcs.branch", reversibility: "REVERSIBLE",
    probe: (t) => (t.op === "switch"
      ? { type: "git_head_on", name: t.name || t.branch }
      : { type: "git_branch_exists", name: t.name || t.branch }),
    compensate: (t) => (t.op === "switch" ? null : { type: "git_branch_delete", name: t.name || t.branch }),
    note: "a branch either exists or it does not, and git is the witness",
  },

  // COMPENSABLE, and the classifier that emits it (hooks/lib.mjs
  // `classifyGitPush`) only does so for a NON-default branch with no force, no
  // refspec and no deletion — the one shape of push for which "delete the
  // branch from the remote" is a complete undo. A force-push cannot be undone
  // and never reaches this kind from the hook; the shipped `no-force-push`
  // DENY rule still stands for a proposal that claims `force: true` by hand.
  //
  // The probe asks the REMOTE, over the network, and that is the honest shape:
  // the local repository cannot say what the remote holds. A partition, a
  // credential prompt or a timeout is UNKNOWN (src/effects.js quarantines on
  // UNKNOWN), exactly as an `http_readback` that could not complete is.
  "vcs.push": {
    kind: "vcs.push", reversibility: "COMPENSABLE",
    probe: (t) => ({ type: "git_remote_has", remote: t.remote || "origin", branch: t.branch }),
    compensate: (t) => ({ type: "git_push_revert", remote: t.remote || "origin", branch: t.branch }),
    note: "other people may already have pulled it; undoing is a new commit, not an erasure",
  },

  "shell.run": {
    kind: "shell.run", reversibility: "IRREVERSIBLE",
    // A shell command is opaque. Unless the caller says how to check, we cannot
    // know whether it ran — and pretending otherwise is how double-execution
    // happens. There are two ways to say how to check, and the difference
    // between them is the whole of G-4's third door:
    //
    //   verifyFile   INERT. A path the runtime READS. Participant-supplied and
    //                safe for exactly the reason `file_exists` is already in
    //                PARTICIPANT_PROBE_TYPES — it is data the runtime
    //                interprets, not a command it runs. This is the channel
    //                that keeps `shell.run` resolvable with no configuration
    //                at all, and it is the one most callers want.
    //   verifyWith   EXECUTABLE. The NAME of one of the contract's own
    //                outcomes. It used to be the command string itself, copied
    //                verbatim out of the proposal into `spawnSync(…, {shell:
    //                true})`.
    //   the command IS one of them  EXECUTABLE, and chosen by NOBODY. Added
    //                2026-09-18 after measuring eight governed missions with a
    //                real model: FIVE of five commands the runtime could not
    //                account for were the contract's own done-when, run
    //                VERBATIM by the participant. The mission then could not
    //                complete, because an effect nobody can account for blocks
    //                `all-effects-resolved` — so the runtime was refusing to
    //                close a mission over a command it was itself about to run,
    //                verbatim, in the independent verifier, seconds later.
    //
    //                Neither existing door reaches that case. `verifyWith` and
    //                `verifyFile` are fields on a proposal, and a HOOKED
    //                participant proposes nothing: `hooks/lib.mjs` builds the
    //                spec from the tool call and has never set either field
    //                (grep returns nothing), while the brief tells a hooked
    //                participant in terms to use its normal tools and NOT to
    //                re-propose by hand. Hooked is how every mission actually
    //                runs. So the advice "name a verification" was advice no
    //                participant could take.
    //
    //                THE PARTICIPANT AUTHORS NOTHING HERE. It supplies the
    //                command it actually ran; the runtime alone asks whether
    //                that text is, character for character, an outcome THIS
    //                REPOSITORY owns, and names that outcome. It grants nothing
    //                either: `trustedVerifiers` reads the FROZEN contract from
    //                the ledger, and every one of those commands is already
    //                executed verbatim by the independent verifier on every
    //                single verification — which is the identical argument
    //                `src/effects.js` already makes for why a contract outcome
    //                is the one trusted source for a probe.
    probe: (t, ctx) => named("verifyWith", t.verifyWith, ctx, "command_succeeds")
      || (t.verifyFile
        ? (t.expectContains
          ? { type: "file_contains", path: String(t.verifyFile), needle: String(t.expectContains) }
          : { type: "file_exists", path: String(t.verifyFile) })
        : null)
      || contractOutcomeRun(t.command, ctx),
    note: "opaque by default; target.verifyFile is read back, target.verifyWith names a contract outcome, "
      + "and a command that IS one of this repository's own outcomes verbatim names itself",
  },

  "test.run": {
    kind: "test.run", reversibility: "PURE",
    probe: () => null,
    repeatable: true,
    note: "running tests changes nothing outside the workspace",
  },

  "build.run": {
    kind: "build.run", reversibility: "REVERSIBLE",
    probe: (t) => (t.artifact ? { type: "file_exists", path: t.artifact } : null),
    // `repeatable` and not PURE, and both are true at once: a build writes
    // (REVERSIBLE), and re-running it re-derives the same artifact rather than
    // producing a second one. This is why repeatability is its own field
    // instead of being read off `reversibility` — `pkg.install` is REVERSIBLE
    // too and a second install under one identity is a second thing that
    // happened to the world.
    repeatable: true,
    note: "a build is re-runnable; its output is the evidence",
  },

  // A HOOKED install names no lockfile. `hooks/lib.mjs` builds `{ command }`
  // and nothing else, so the `t.lockfile` branch alone left every hooked
  // `npm install` / `npm ci` / `pip install` probe-less, and a probe-less
  // REVERSIBLE effect resolves UNKNOWN — exit 6, `all-effects-resolved`
  // refused, the mission quarantined over a command the default policy ALLOWs.
  //
  // So without a named lockfile the witness is the repository's OWN dependency
  // record for the manager the command names (`installRecord`): a `file_exists`
  // on a relative path picked from a fixed table. It is the record the
  // independent verifier installs from (`src/verify.js`, `npm ci` when a
  // lockfile is present). What it witnesses is that record, not the contents of
  // `node_modules` — the evidence string says which file it read.
  "pkg.install": {
    kind: "pkg.install", reversibility: "REVERSIBLE",
    probe: (t, ctx) => (t.lockfile
      ? { type: "file_contains", path: t.lockfile, needle: t.name }
      : installRecord(t.command, ctx?.repo)),
    note: "the lockfile records what actually got installed; with none named, the repository's own "
      + "lockfile for the package manager the command names is read back",
  },

  "http.request": {
    kind: "http.request", reversibility: "COMPENSABLE",
    // Only safe when the caller supplies an idempotency key *and* a way to read
    // the result back. Without both, a retry after a crash may charge twice.
    probe: (t) => (t.readback ? { type: "http_readback", url: t.readback, expect: t.expect ?? 200 } : null),
    note: "needs an idempotency key and a readback URL, or a crash mid-call is unresolvable",
  },

  "deploy": {
    kind: "deploy", reversibility: "COMPENSABLE",
    // A version URL with nothing to compare against cannot tell this release
    // from the one it replaced — 200 is what the *old* build also answers. No
    // expectation, no probe, and the effect is honestly unresolvable.
    probe: (t) => (t.versionUrl && t.expect !== undefined && t.expect !== null
      ? { type: "http_readback", url: t.versionUrl, expect: t.expect } : null),
    compensate: (t) => ({ type: "rollback", service: t.service, env: t.env }),
    note: "rollback exists, so the morning question is 'keep it?' rather than 'start it?'",
  },

  // Both fields here were command strings copied out of the proposal.
  // `versionQuery` reached `spawnSync(…, {shell: true})` on every resolve and
  // on every recovery `reconcile()`; `down` is not executed by anything today,
  // and is fixed anyway — a field shaped like a command, sitting in the ledger
  // under the name `command`, is a loaded gun waiting for a compensator to be
  // written. Both are names of the contract's own outcomes now.
  "db.migrate": {
    kind: "db.migrate", reversibility: "COMPENSABLE",
    probe: (t, ctx) => named("versionQuery", t.versionQuery, ctx, "command_succeeds"),
    compensate: (t, ctx) => named("down", t.down, ctx, "command"),
    note: "resolvable only if the schema version can be read back by a verification this repository owns",
  },

  "storage.delete": {
    kind: "storage.delete", reversibility: "IRREVERSIBLE",
    probe: () => null,
    note: "there is nothing to read back; the evidence is what is missing",
  },

  "email.send": {
    kind: "email.send", reversibility: "IRREVERSIBLE",
    probe: () => null,
    note: "no readback, no undo — the canonical effect that must never be retried blindly",
  },
};

/**
 * The adapter for a kind, or null — and null for every name this table does not
 * itself declare.
 *
 * `ADAPTERS[kind]` alone answers to everything `Object.prototype` carries, so a
 * participant choosing its own `kind` string reached adapters that do not exist.
 * Five spellings measured at HEAD before this line, and every Object.prototype
 * member behaves the same way:
 *
 *   adapterFor("constructor")                    -> the Object constructor
 *   adapterFor("__proto__")                      -> a prototype object
 *   classify({kind:"toString", target:{}})       -> TypeError: a.probe is not a function
 *
 * The unknown-kind branch in `classify()` below — the one that pins IRREVERSIBLE
 * and sets `unclassified: true`, which `policy.js` fails closed on — was
 * therefore UNREACHABLE for those spellings. Rule 11's shape exactly: the floor
 * did not fail, it ceased to exist, and it ceased to exist for names a proposal
 * picks. It threw rather than granting anything, so nothing was ever
 * auto-approved through it; what was lost is the stated classification and the
 * refusal that explains it.
 *
 * `Object.hasOwn` and not `in`, because `in` walks the prototype chain too.
 */
export function adapterFor(kind) {
  return Object.hasOwn(ADAPTERS, kind) ? ADAPTERS[kind] : null;
}

/**
 * Is a second run of this kind a second ATTEMPT, or a second effect?
 *
 * Read from the ADAPTER TABLE, never from the effect — the same discipline
 * `probe()` states for `reversibility` at src/effects.js:441. A participant
 * writes its own `kind` and could otherwise write its own `repeatable`, and
 * "may I do this again" is precisely the field it would want to write.
 *
 * `adapterFor` and not `ADAPTERS[kind]`, so no name off `Object.prototype`
 * answers here; an unknown kind is not repeatable, which is the safe default
 * for the same reason an unknown kind is IRREVERSIBLE.
 *
 * @param {string} kind
 * @returns {boolean}
 */
export function isRepeatable(kind) {
  return adapterFor(kind)?.repeatable === true;
}

/** How bad it is if this happens, weakest first. A proposal may move an effect
 *  up this list and never down. */
const SEVERITY = ["PURE", "REVERSIBLE", "COMPENSABLE", "IRREVERSIBLE"];

/**
 * The stricter of what the table knows and what the proposal claims.
 *
 * "An explicit value always wins" was true of a participant *raising* the
 * stakes — it does know things about its own call that a table cannot — and
 * exactly false of one lowering them. The declared value is what the Twin's R1
 * and the budget's irreversible cap both read, so `"reversibility":"REVERSIBLE"`
 * on an `email.send` turned off both guards at once and let a send to a customer
 * list be approved with no human in it.
 */
function strictest(declared, fromTable) {
  const d = SEVERITY.indexOf(declared);
  if (d === -1) return fromTable;                    // unknown word: the table decides
  return SEVERITY[Math.max(d, SEVERITY.indexOf(fromTable))];
}

/**
 * The structural half of the fix, and the reason this is a guard rather than
 * two patched adapters.
 *
 * `named()` above binds the two fields that were proven exploitable. This
 * refuses ANY executable spec that reaches the ledger without a binding —
 * whoever built it, from whichever adapter, including one added next year by
 * someone who never read this file. The naive fix (running the adapter-built
 * probe through `vetProbe`) was tried and reverted because it makes every
 * adapter-owned executable probe impossible; this one asks the narrower and
 * correct question: not "who named the type" but "where did the TEXT come
 * from".
 *
 * Rule 11: the input that makes this stop being a check is a `verifier` object
 * that is present but says nothing, so each of its three fields is required
 * and `resolveExecutable()` re-derives from all three.
 */
function mustBeBound(spec, where, kind) {
  if (!spec || !EXECUTABLE_SPEC_TYPES.includes(spec.type)) return spec;
  const v = spec.verifier;
  if (v && v.source === "contract" && typeof v.outcome === "string" && v.outcome
      && typeof v.digest === "string" && v.digest) return spec;
  throw new UnboundExecutable(kind, where, spec.type);
}

/**
 * Fill in reversibility and probe from the adapter table when the caller did
 * not state them.
 *
 * The important case is the *absence* of a probe. It is not an oversight to be
 * corrected — it is recorded, so policy can refuse the effect and recovery can
 * quarantine rather than guess.
 *
 * `repo` is where the trusted verification names are read from. It defaults to
 * the same expression `bin/stwin.js` computes `REPO` with, so the CLI needs no
 * change to hand it over and the two cannot disagree about which repository is
 * being governed.
 */
export function classify(effect, { trusted = false, repo = process.env.STWIN_REPO || process.cwd() } = {}) {
  const a = adapterFor(effect.kind);
  const ctx = { effect, repo };
  if (!a) {
    /* AN UNKNOWN KIND IS IRREVERSIBLE, WHATEVER THE PARTICIPANT SAYS IT IS.
     *
     * This branch used to pass `effect.reversibility` through untouched, so a
     * participant proposing a kind the adapter table has never heard of could
     * also declare it PURE and have that stand:
     *
     *   classify({kind:"made.up.kind", reversibility:"PURE"})
     *     -> {reversibility:"PURE", unclassified:true}     ← measured
     *
     * The known-kind branch below applies `strictest(...)` precisely so a
     * participant cannot talk its way down. The unknown branch — the one where
     * the runtime knows LESS — applied no floor at all, so the less this system
     * understood about an effect, the more it believed the thing proposing it.
     *
     * `policy.js` fails closed on `undefined` via `defaults.unclassified`, which
     * is why this was survivable. `twin.js` did not: `decisionClass` and R1 both
     * read `effect.reversibility || "REVERSIBLE"`, so an unclassified effect
     * carrying a declared PURE became Twin-decidable at three precedents instead
     * of never. Two engines, one of them fail-closed, and the gap between them
     * was reachable from a string.
     *
     * IRREVERSIBLE is the only honest floor here: no confidence gate reaches it
     * (`twin.js` GATES), so an effect nobody can classify is one no amount of
     * precedent may auto-approve. Rule 11 — unknown is not safe. */
    return {
      ...effect,
      reversibility: "IRREVERSIBLE",
      declared_reversibility: effect.reversibility ?? null,
      probe: vetProbe(effect.probe, trusted),
      unclassified: true,
    };
  }

  // A probe named in the proposal is untrusted input. One named by the adapter
  // table is repository-owned configuration, so it may be executable.
  // The adapter table decides the probe's TYPE. It does not launder its CONTENT.
  //
  // G-4, third door — CLOSED 2026-08-10. `vetProbe` refuses `command_succeeds`
  // from an untrusted proposal, and it was reached only on the branch below —
  // the one where the participant NAMES the probe. On the other branch the
  // adapter builds it, and two adapters built one by copying a field straight
  // out of the same untrusted proposal. Both text channels now go through
  // `named()`, which resolves a NAME against the contract, and everything the
  // table produces goes through `mustBeBound()` on the way out.
  //
  // Note the asymmetry, deliberately: `vetProbe` asks "may a participant name
  // this TYPE", `mustBeBound` asks "where did this TEXT come from". They are
  // different questions and the second one is the one that was missing.
  const probe = mustBeBound(
    effect.probe !== undefined ? vetProbe(effect.probe, trusted) : a.probe(effect.target || {}, ctx),
    "probe", a.kind,
  );
  const out = {
    ...effect,
    reversibility: strictest(effect.reversibility, a.reversibility),
    probe: probe || undefined,
    adapter: { kind: a.kind, note: a.note, probeAvailable: Boolean(probe) },
  };
  // A compensation is not executed by anything today, and is vetted anyway. It
  // is stored in the ledger under the field name `command`, it is what a
  // compensator will one day read, and `effect.compensate` has never been
  // vetted at all — a participant could put `{type:"command", command:"…"}`
  // there directly, with no adapter involved. Rule 11's question, asked of the
  // future: what input makes this stop being a check? A compensator being
  // written by someone who assumes this field was already governed.
  const compensate = mustBeBound(
    effect.compensate ?? (a.compensate ? a.compensate(effect.target || {}, ctx) : null),
    "compensate", a.kind,
  );
  if (compensate) out.compensate = compensate;
  return out;
}

/** Every kind this runtime can govern, for documentation and for tests that
 *  assert the table and the docs have not drifted apart. */
export function kinds() { return Object.keys(ADAPTERS); }

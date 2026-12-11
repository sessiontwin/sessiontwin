// The effect lifecycle. This is the only place the system touches the world.
//
//   propose -> evaluate -> authorize -> START (fsync) -> ...world... -> resolve
//                                       ^^^^^^^^^^^^^^
//              the only crash-ambiguous window in the entire system

import { createHash } from "node:crypto";
import { canonical } from "./log.js";
// Cyclic with `adapters.js` (which imports `vetProbe` from here), and safe
// because both directions are used at CALL time, never during module
// evaluation — ESM live bindings resolve it. Reading the class from the table
// rather than copying the PURE kinds into this file is deliberate: a second
// copy is the drift this module already warns about elsewhere.
//
// `adapterFor` and not `ADAPTERS[kind]`: the bare index answers to every name
// `Object.prototype` carries, and the participant chooses `kind`.
import { adapterFor, isRepeatable } from "./adapters.js";
// The same executor the independent verifier uses for a contract's own
// commands, and for the same reason: a predicate that is EXECUTED through a
// shell is a predicate that can become a second command. `command_succeeds`
// was the last `spawnSync(str, { shell: true })` left in the runtime after
// G-4 removed the others from `init` and `verify`.
import { runCommand, isRemoteProvenance, childEnv, verifierPathEntries } from "./command.js";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, existsSync, statSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, dirname, basename, relative, sep } from "node:path";

/**
 * Probe types a *participant* may name in its own proposal.
 *
 * `command_succeeds` is deliberately absent. The participant is outside the
 * trust boundary — that is the whole security model — so a probe it supplies
 * must be data the runtime interprets, never a command the runtime runs. Until
 * this list existed, a participant could smuggle an arbitrary shell command
 * into a routine file.write and the runtime executed it during recovery.
 *
 * Executable probes are legitimate, but only from repository-owned
 * configuration: the adapter table (`src/adapters.js`) or the frozen contract.
 */
export const PARTICIPANT_PROBE_TYPES = [
  "file_exists", "file_sha", "file_contains", "file_absent_string", "git_trailer", "git_remote_has",
  // Reads the index and the worktree through fixed argument vectors below; it
  // interprets no participant-supplied string, exactly like its siblings here.
  "git_staged",
];

/**
 * One line of git output, or `null` when git could not answer.
 *
 * `null` is a distinct answer from `""` and the callers depend on it: an empty
 * string is "git answered, and the answer is nothing", while `null` is "the
 * question could not be asked". Collapsing the two is what turns "I cannot
 * tell" into a confident FAILED, which is the defect this helper exists to
 * stop repeating. Arguments are a fixed vector — never a shell string.
 */
function gitLine(cwd, args) {
  try {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    if (r.error || r.status !== 0) return null;
    return String(r.stdout).trim();
  } catch { return null; }
}

/**
 * Ask git a question whose "no" is exit 1, and keep the difference between a
 * "no" and a failure to ask.
 *
 * `gitLine` folds every non-zero exit into `null`, which is right for its
 * callers (any failure there is "could not ask"). Two probes are different:
 * for `rev-parse --verify --quiet` and `symbolic-ref --quiet`, exit 1 IS the
 * answer (no such ref; HEAD is detached), while exit 128 is git refusing the
 * repository — dubious ownership, a corrupt HEAD, not a repository — and a
 * spawn error or a signal is git not running at all. Only the first may settle
 * as FAILED. Folding them made both probes answer FAILED with a cause git
 * never reported, and FAILED wakes nobody.
 *
 * Returns `{ status: 0, out }`, `{ status: 1, out }`, or `{ why }` — `why`
 * being git's own first stderr line where it gave one. Fixed argv, no shell.
 */
function gitAnswer(cwd, args) {
  let r;
  try {
    r = spawnSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    return { why: `git could not be run: ${e?.code || e?.message || e}` };
  }
  if (r.error) return { why: `git could not be run: ${r.error.code || r.error.message}` };
  if (r.signal) return { why: `git was stopped by ${r.signal}` };
  if (r.status === 0 || r.status === 1) return { status: r.status, out: String(r.stdout ?? "").trim() };
  const line = String(r.stderr ?? "").split("\n").map((l) => l.trim()).find(Boolean);
  return { why: line || `git exited ${r.status}` };
}

export class UntrustedProbe extends Error {
  constructor(type) {
    super(`a participant may not supply a "${type}" probe — it would be executed by the runtime. ` +
          `Executable probes must come from the adapter table or the contract.`);
    this.name = "UntrustedProbe";
  }
}

/**
 * A proposal asked for a verification this repository does not own.
 *
 * A SUBCLASS of `UntrustedProbe` on purpose. `bin/stwin.js` catches exactly
 * that class around `classify()`, records `EffectDenied{rule:"untrusted-probe"}`
 * and exits 3 — a loud refusal that names the way out. A new sibling class
 * would have fallen through that catch as an uncaught exception, turning a
 * refusal into a crash, which is rule 7 backwards.
 */
export class UnboundProbeCommand extends UntrustedProbe {
  constructor(field, name, known) {
    super("command_succeeds");
    this.name = "UnboundProbeCommand";
    this.field = field;
    this.message =
      `target.${field} = ${JSON.stringify(name)} is not a verification this repository owns. ` +
      `It is the NAME of one of the contract's own outcomes, never a command — the runtime will not ` +
      `execute text that arrived in a proposal. ` +
      (known.length
        ? `This contract owns: ${known.join(", ")}.`
        : `This contract declares no locally authored outcome to name, so this effect has no executable probe available.`);
  }
}

/**
 * The adapter table produced something the runtime would EXECUTE, and it is not
 * bound to any verification this repository owns.
 *
 * Unreachable through the shipped table — every executable spec it can build
 * goes through `bindVerifier`. It exists so that the day someone adds an
 * adapter that copies a target field into a `command`, the effect is refused at
 * `classify()` instead of being spawned at `resolve`. Also a subclass, for the
 * same catch-site reason as above.
 */
export class UnboundExecutable extends UntrustedProbe {
  constructor(kind, where, type) {
    super(type);
    this.name = "UnboundExecutable";
    this.message =
      `the "${kind}" adapter produced a ${where} of type "${type}", which the runtime executes, ` +
      `bound to no verification this repository owns. An executable spec must name a contract ` +
      `outcome so the command can be re-derived from the repository at the moment it runs; ` +
      `a literal command string in a proposal is not a command this runtime will spawn.`;
  }
}

/**
 * A participant-named probe asked the runtime to read a file outside the
 * repository it governs.
 *
 * A subclass of `UntrustedProbe` for the catch-site reason `UnboundProbeCommand`
 * gives: `bin/stwin.js` records exactly that class as
 * `EffectDenied{rule:"untrusted-probe"}`. Its own message, because the parent's
 * says the probe "would be executed" — a path probe is read, not run, and a
 * refusal that misnames itself is §38's problem.
 */
export class ProbePathOutsideRepo extends UntrustedProbe {
  constructor(type, path) {
    super(type);
    this.name = "ProbePathOutsideRepo";
    this.message =
      `a participant-named "${type}" probe may read only a path inside this repository, ` +
      `relative, with no "..", "." or empty segment and no trailing "/"; ${JSON.stringify(path)} is not one. ` +
      `The runtime will not read a file outside the repository on a participant's behalf.`;
  }
}

/** The probe types that read a file named by `probe.path`. */
const PATH_PROBE_TYPES = ["file_exists", "file_sha", "file_contains", "file_absent_string"];

/**
 * Strip or reject a probe that arrived from an untrusted proposal.
 *
 * Two questions, both about who NAMED the probe: may a participant name this
 * TYPE, and — for the four probes that read `probe.path` — is the path one a
 * participant may point the runtime at. The path check is `repoRelativeSpelling`:
 * a non-empty string with no NUL, not absolute, and every `/`-separated segment
 * a plain name — no `..`, no `.`, no empty segment, so no `//` and no trailing
 * `/`. That is stricter than the `..`/absolute check `dirs_exist` applies inside
 * `probe()`, for the reason `repoRelativeSpelling` gives. Without it, `{type:"file_sha", path:"/…/.morning/token",
 * expect:<guess>}` made the runtime's UID a content oracle on the operator's
 * own files, at resolve and again in recovery.
 *
 * The spelling is all this can see. A symlink inside the repository that
 * points out of it passes here and is caught in `probe()`, which compares real
 * paths at the moment it reads.
 * @param {object|undefined} probe
 * @param {boolean} trusted  true when the probe came from repo-owned config
 */
export function vetProbe(probe, trusted = false) {
  if (!probe || trusted) return probe;
  if (!PARTICIPANT_PROBE_TYPES.includes(probe.type)) throw new UntrustedProbe(probe.type);
  if (PATH_PROBE_TYPES.includes(probe.type)) {
    const path = probe.path;
    if (!repoRelativeSpelling(path)) throw new ProbePathOutsideRepo(probe.type, path);
    // The stamp is how `probe()` — at resolve, and again in recovery, reading
    // the probe back out of the ledger — knows a participant named this path,
    // and so holds it to the repository by REAL path. The runtime writes it
    // here, over anything the proposal carried, so a participant can neither
    // remove it nor forge the runtime's absence of it. An adapter-built probe
    // never passes through this line and is never stamped: it keeps today's
    // behaviour, which is what keeps a hooked Write to `/tmp/scratch.txt`
    // resolving COMMITTED.
    return { ...probe, namedBy: PARTICIPANT_NAMED };
  }
  return probe;
}

/** The value `vetProbe` stamps on a participant-named path probe. */
export const PARTICIPANT_NAMED = "participant";

/**
 * A non-empty string, not absolute, every `/`-separated segment a plain name:
 * no `..`, no `.`, no empty segment — so no trailing `/` and no `//`. Spelling
 * only; real paths are `probe()`'s.
 *
 * The `.`/empty refusal is not tidiness. `innocent.txt/` (innocent.txt a link
 * to a file outside the repository) once passed here: lstat of the slashed
 * spelling follows the link and throws ENOTDIR, the walk-up in `realInside`
 * read that as "not present" and re-joined the name WITHOUT the slash, and the
 * probe then read the link (swarm batch 4, BACKLOG #52). One spelling, one
 * string: a path that `join` would rewrite is a path this refuses.
 */
function repoRelativeSpelling(path) {
  return typeof path === "string" && path !== "" && !path.includes("\0") && !isAbsolute(path)
    && path.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

/**
 * The file a path probe would read, by its REAL path, or `null` when that file
 * cannot be confirmed inside the repository — either it resolves outside, or
 * an lstat other than ENOENT stopped the runtime from looking.
 *
 * Real paths on both sides: `cwd` may be the `/var/…` spelling of a
 * `/private/var/…` tree (macOS), and a repo-relative spelling may be a link
 * whose target is outside. A path that does not exist yet resolves through its
 * deepest existing ancestor, so an absent in-repo file is still answered
 * (FAILED), while a link that cannot be resolved — dangling, or a loop — is
 * `null`: answering FAILED for it would tell the caller whether its outside
 * target exists.
 *
 * Applied only to a path probe a participant NAMED (`namedBy` stamped by
 * `vetProbe`). An adapter-built probe is out of this lane's reach on purpose:
 * holding it here turned an ordinary hooked Write to a file outside the
 * repository — which policy ALLOWs as `file.write` — from COMMITTED into
 * UNKNOWN, and an UNKNOWN effect blocks the mission and is quarantined.
 */
function realInside(cwd, full) {
  let root;
  try { root = realpathSync(cwd); } catch { return null; }
  let head = full;
  const tail = [];
  let real;
  for (;;) {
    // Only ENOENT is "not there yet, ask the parent". Every other lstat error
    // — ENOTDIR (a component is a file, or a link to one), EACCES, ELOOP,
    // ENAMETOOLONG — means the runtime could not look, and the answer to
    // that is `null` (UNKNOWN), never "absent". Climbing past ENOTDIR is what
    // carried `innocent.txt/` to the link it named.
    const seen = lstatCode(head);
    if (seen === "present") {
      try { real = realpathSync(head); } catch { return null; }
      break;
    }
    if (seen !== "ENOENT") return null;
    const parent = dirname(head);
    if (!parent || parent === head) return null;
    tail.unshift(basename(head));
    head = parent;
  }
  const file = tail.length ? join(real, ...tail) : real;
  const rel = relative(root, file);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  // The exact string the read will use is the one checked. When the walk
  // climbed, `file` did not exist a moment ago; if it exists now it must be
  // its own real path (not a link), and if it still does not, it must be
  // absent by ENOENT and nothing else.
  const now = lstatCode(file);
  if (now === "present") {
    let again;
    try { again = realpathSync(file); } catch { return null; }
    if (again !== file) return null;
  } else if (now !== "ENOENT") {
    return null;
  }
  return file;
}

/** "present" when lstat succeeds, else the error's code (or "ERROR"). */
function lstatCode(path) {
  try { lstatSync(path); return "present"; }
  catch (err) { return err && typeof err.code === "string" ? err.code : "ERROR"; }
}

// ─────────────────────────────────────────── executable probe provenance ──
//
// G-4, third door — closed here and in `classify()` (src/adapters.js).
//
// `vetProbe` above refuses `command_succeeds` when a participant NAMES the
// probe. It was bypassed when an ADAPTER BUILT the probe, because two adapters
// built one by copying a field straight out of the same untrusted proposal:
// `shell.run` from `target.verifyWith`, `db.migrate` from `target.versionQuery`
// (and its compensation from `target.down`). Executed 2026-08-10, before the
// fix:
//
//   direct {probe:{type:"command_succeeds",…}}                → UntrustedProbe ✓
//   via    {target:{command:"npm test",
//                   verifyWith:"touch /tmp/SENTINEL"}}        → {"type":"command_succeeds",
//                                                               "command":"touch /tmp/SENTINEL"} ✗
//
// The TYPE was repo-owned. The COMMAND STRING was not, and the command string
// is the part that executes. Reachable with no human on the loop because the
// default policy's `contract-commands` rule ALLOWs on `target.command` while
// the runtime executed `target.verifyWith` — the field the policy authorises
// and the field the runtime runs were different fields.
//
// THE RULE. A command the runtime executes is selected, BY NAME, from
// verifications this repository already owns. A participant may choose which
// one runs; it may never author the text of one.
//
// THE TRUSTED SOURCE is the contract's own outcomes, and the choice is not
// arbitrary:
//
//   · they are already executed, verbatim, by the independent verifier on
//     every single verification — so making one available as a probe grants
//     nothing that was not already going to run. That is the identical
//     argument `contractCommandRule` (src/init.js) ships with.
//   · they already carry `provenance`, so an outcome that arrived over the
//     network is excluded here by the same `isRemoteProvenance` the verifier
//     and `init` use. A command this machine did not author is not a command
//     this machine will run unattended.
//   · `contract.json` is in the hooks' PROTECTED set, and the copy read first
//     is the one frozen into the hash-chained ledger at `MissionCreated` —
//     written before the participant existed.
//
// WHY THE MARKER CANNOT BE FORGED. It is not a flag that means "trust me". A
// bound probe carries the outcome's NAME and a digest of its text, and
// `resolveExecutable` below re-derives the command from the repository at
// execution time and runs THAT — never the string carried in the probe. So:
//
//   · a participant writing `verifier:{source:"contract",…}` into its own
//     proposal gains nothing: the probe type is still refused by `vetProbe`,
//     and if it were not, the command executed would still be the contract's.
//   · a participant naming an outcome that does not exist is refused at
//     `classify()`, loudly, before anything is authorised.
//   · a participant that edits `contract.json` after the effect is authorised
//     moves the digest, and the probe refuses rather than running the new text.
//   · the marker survives `.stwin/events.jsonl` round-tripping because it is
//     ordinary JSON whose meaning is re-checked against the world, not asserted.

/** Probe and compensation types the runtime EXECUTES rather than reads. */
export const EXECUTABLE_SPEC_TYPES = ["command_succeeds", "command"];

/**
 * The contract this mission is actually being graded against.
 *
 * The ledger first: `MissionCreated` froze the contract before any participant
 * ran, and the log is hash-chained and (by default) HMAC-keyed. `contract.json`
 * is the fallback for a repository with no mission yet — `stwin init` writes
 * it, and the hooks protect it.
 */
function frozenContract(repo) {
  const ledger = join(String(repo ?? ""), ".stwin", "events.jsonl");
  if (existsSync(ledger)) {
    let contract = null;
    let body = "";
    // "THERE IS NO LEDGER" AND "I COULD NOT READ THE LEDGER" ARE NOT THE SAME FACT.
    //
    // This was `catch { body = ""; }`. An events.jsonl that EXISTS and cannot be
    // read then produced an empty body, no `MissionCreated`, a null contract,
    // and a silent fall-through to `contract.json` — so the frozen contract, the
    // whole point of which is that it was sealed before any participant ran,
    // quietly became whatever is on disk now. Rule 11's third shape: the check
    // does not fail, it ceases to exist, and the permissive answer is the one
    // left standing.
    //
    // The fall-through itself is correct and stays — a repository with no
    // mission yet has no ledger, and `contract.json` is the right answer there.
    // What is refused is the fall-through taken for the WRONG REASON. Returning
    // null is fail-closed by construction: `trustedVerifiers` yields an empty
    // map, `bindVerifier` answers null, a `verifyWith` name binds to nothing, and
    // the effect keeps no probe — which now reaches a human rather than being
    // graded against a contract nobody froze.
    try { body = readFileSync(ledger, "utf8"); }
    catch { return null; }
    for (const line of body.split("\n")) {
      if (!line || !line.includes("MissionCreated")) continue;
      try {
        const e = JSON.parse(line);
        if (e && e.type === "MissionCreated" && e.payload && e.payload.contract) contract = e.payload.contract;
      } catch { /* a torn last line is not a contract */ }
    }
    if (contract) return contract;
  }
  try { return JSON.parse(readFileSync(join(String(repo ?? ""), "contract.json"), "utf8")); }
  catch { return null; }
}

/**
 * The verification commands this repository owns, by name.
 *
 * A duplicate id is DROPPED rather than resolved first-wins: two outcomes
 * answering to one name means the name does not identify a command, and a
 * reference that cannot identify what it will run is not a reference (rule 11
 * — the input that makes a check stop being a check).
 *
 * @returns {Map<string,{run:string, provenance:string|null, shell:boolean}>}
 */
export function trustedVerifiers(repo) {
  const c = frozenContract(repo);
  const out = new Map();
  const dupes = new Set();
  for (const o of Array.isArray(c?.outcomes) ? c.outcomes : []) {
    if (!o || typeof o !== "object") continue;
    const id = typeof o.id === "string" ? o.id.trim() : "";
    const run = typeof o.run === "string" ? o.run.trim() : "";
    if (!id || !run) continue;
    // A predicate this machine did not author is not one it will run unattended.
    if (isRemoteProvenance(o.provenance)) continue;
    if (out.has(id)) { dupes.add(id); continue; }
    out.set(id, { run, provenance: o.provenance ?? null, shell: o.shell === true });
  }
  for (const d of dupes) out.delete(d);
  return out;
}

/** A digest over the NAME and the TEXT together, so neither can be swapped for
 *  the other's sake after the effect was authorised. */
export function verifierSeal(outcome, run) {
  return createHash("sha256").update(`stwin-verifier-v1\n${outcome}\n${run}`).digest("hex").slice(0, 16);
}

/**
 * Bind a name a participant supplied to a command this repository owns.
 * @returns {{command:string, verifier:{source:string, outcome:string, digest:string}}|null}
 *          null when the repository owns no verification by that name
 */
export function bindVerifier(name, repo) {
  const key = typeof name === "string" ? name.trim() : "";
  if (!key) return null;
  const entry = trustedVerifiers(repo).get(key);
  if (!entry) return null;
  return {
    command: entry.run,
    verifier: { source: "contract", outcome: key, digest: verifierSeal(key, entry.run) },
  };
}

/** Is this working copy under a mission, i.e. is anything here governed? */
function governed(cwd) {
  return existsSync(join(String(cwd ?? ""), ".stwin", "events.jsonl"));
}

/**
 * What this executable spec is allowed to run, re-derived from the repository.
 *
 * The command carried in the spec is never the command that runs; it is
 * compared against the repository's own and discarded. Two views that could
 * drift are collapsed into one before anything is spawned.
 */
export function resolveExecutable(spec, cwd) {
  const v = spec && spec.verifier;
  if (!v) {
    // Unbound. Inside a governed mission this cannot legitimately happen —
    // `classify()` refuses to emit one — so it is refused here too rather than
    // executed on the strength of having got this far.
    if (governed(cwd)) {
      return { ok: false, why: "the command is not bound to any verification this repository owns" };
    }
    return { ok: true, command: String(spec?.command ?? ""), shell: false, provenance: null };
  }
  if (v.source !== "contract") return { ok: false, why: `unknown verification source ${JSON.stringify(v.source)}` };
  const name = String(v.outcome ?? "");
  const entry = trustedVerifiers(cwd).get(name);
  if (!entry) return { ok: false, why: `this repository owns no verification named ${JSON.stringify(name)}` };
  if (verifierSeal(name, entry.run) !== v.digest) {
    return { ok: false, why: `the verification named ${JSON.stringify(name)} changed after this effect was authorised` };
  }
  // These two lines are ONE guard, and mutation testing says so out loud.
  // Mutating the return to `spec.command ?? entry.run` alone SURVIVES, because
  // by the time control reaches it the check above has proven the two strings
  // identical — an equivalent mutant, not a hole (measured 2026-08-10, twice,
  // via two different rewrites). Removing BOTH is caught by six assertions.
  // Keep them together: the check makes tampering LOUD, and the return makes it
  // HARMLESS if the check is ever weakened.
  if (spec.command !== undefined && spec.command !== entry.run) {
    return { ok: false, why: `the recorded command and this repository's own ${JSON.stringify(name)} disagree` };
  }
  // The repository's text, not the spec's.
  return { ok: true, command: entry.run, shell: entry.shell, provenance: entry.provenance };
}

/**
 * Vet a readback address before the runtime dereferences it.
 *
 * `http_readback` is absent from PARTICIPANT_PROBE_TYPES, so a participant
 * cannot name the probe — but it supplies `target.readback` / `target.versionUrl`,
 * so it does supply the *address*. That address is fetched by the runtime,
 * unattended, during recovery. Without this, a crashed participant could point
 * the runtime at the cloud metadata endpoint and have the result written to a
 * ledger someone later reads.
 *
 * Returns `shown` — origin and path only. Query strings and fragments carry
 * tokens, and evidence is permanent.
 */
export function readbackUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { return { ok: false, reason: "not a URL" }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, reason: `refusing scheme ${u.protocol}` };
  }
  if (u.username || u.password) return { ok: false, reason: "credentials embedded in the URL" };
  return { ok: true, href: u.href, shown: `${u.origin}${u.pathname}` };
}

/**
 * The child program. One GET, no redirects followed, bounded body, and a
 * single JSON line on stdout. It never throws: a transport failure prints
 * `{error}` so the parent can keep UNKNOWN distinct from FAILED — a DNS
 * failure reported as "the deploy did not land" is a claim we cannot support.
 */
const READBACK = `
const [url, ms] = process.argv.slice(1);
fetch(url, { redirect: "manual", signal: AbortSignal.timeout(Number(ms)) })
  .then(async (r) => {
    let body = "";
    try { body = (await r.text()).slice(0, 4096); } catch { body = ""; }
    process.stdout.write(JSON.stringify({ status: r.status, body }));
  })
  .catch((e) => process.stdout.write(JSON.stringify({ error: String(e && e.message || e).slice(0, 200) })));
`;

/**
 * Stable identity for an effect. The same (kind, idempotency key) always yields
 * the same id, which is what makes a retry after a crash recognisable as the
 * same intent rather than a second one.
 * @returns {string}
 */
export function effectId(kind, idempotencyKey, target = null) {
  // The target is part of the identity.
  //
  // This hashed kind and key alone, and the CLI required neither — so `undefined`
  // was hashed for every proposal and every effect of a kind shared one id. A
  // staging deploy and a production deploy landed under the same identity: the
  // human was shown the staging one, approved it, and the approval was recorded
  // against the production one. The ledger then held a single id that was both
  // denied and approved and could no longer say what had happened to it.
  //
  // Canonical, so key order in the target cannot change identity, and idempotency
  // is unaffected: the same effect proposed twice still hashes the same.
  return "ef_" + createHash("sha256")
    .update(kind + "|" + idempotencyKey + "|" + canonical(target))
    .digest("hex").slice(0, 8);
}

/**
 * The only two statuses that free an identity for another attempt: the ledger
 * asked the world and got an answer.
 *
 * An ALLOWLIST, not a list of live statuses to exclude, and that is rule 11
 * applied to this guard. The live set is `PROPOSED`, `AUTHORIZED`, `DEFERRED`
 * (waiting on a human — `state.js` `DecisionQueued`) and `STARTED`, and a
 * denylist of those four would have silently admitted the next status anyone
 * adds. Here a status this file has not been told about refuses, which is the
 * direction an unknown must fail in.
 *
 * `UNKNOWN` is deliberately absent: an unresolved ambiguity quarantines the
 * mission and is the one thing a new attempt must not overwrite. `DENIED` is
 * absent because policy said no, and re-asking is not how that changes.
 */
const OUTCOME_KNOWN = ["COMMITTED", "FAILED"];

/**
 * May this identity be proposed again?
 *
 * `effectId` is a pure function of (kind, idempotencyKey, target) — that is what
 * makes a retry after a crash recognisable as the same intent. The hooks derive
 * the key from the command string alone (`hooks/lib.mjs:2762`), so
 * `npm test` has ONE identity for the life of a mission.
 *
 * Both refusal layers then read "this identity exists" as "this identity is
 * spoken for", and they were the same sentence for two different situations.
 * Measured on a live governed mission 2026-09-02: the participant ran `npm test`,
 * it exited 1 because dependencies were not installed, it ran `npm install`,
 * and the identical `npm test` was refused —
 *
 *     effect ef_95cd392d already exists and is STARTED — an identity …
 *
 * — for the rest of the mission. The participant did what anyone would: it
 * varied the string (`npm run test`, `npm run test --silent=false`), which no
 * longer classified `test.run` but `shell.run`, IRREVERSIBLE, and queued a human
 * for each one. A duplicate guard that cannot be satisfied is a guard that
 * manufactures approvals, which is the scarcest thing this project has.
 *
 * The distinction it was missing:
 *
 *   in flight    the first attempt has not finished. A second proposal is a
 *                DOUBLE EXECUTION and stays refused, for every kind. This is
 *                `5-c` and it is not being weakened.
 *   settled      the ledger already says what happened. For a kind the adapter
 *                table calls `repeatable`, a fresh proposal is the next ATTEMPT
 *                of one intent, and refusing it protects nothing: `test.run` is
 *                PURE, so running the suite again is the same not-changing-
 *                anything it did the first time.
 *
 * Everything else — `pkg.install`, `file.write`, `vcs.commit`, `shell.run` —
 * keeps today's refusal at both layers, settled or not.
 *
 * Read from the RECORDED kind rather than a new proposal's claim: the kind is
 * inside the identity, so they cannot differ, and reading the ledger's copy
 * means there is no path from participant input into this answer at all.
 *
 * @param {object|undefined|null} existing  the folded effect this identity names
 * @returns {boolean}  true when a fresh proposal may enter the lifecycle
 */
export function reattemptable(existing) {
  if (!existing) return true;                                  // nothing to collide with
  if (!OUTCOME_KNOWN.includes(existing.status)) return false;  // 5-c: still live, or unanswered
  return isRepeatable(existing.kind);
}

/**
 * WHY an effect cannot be resolved — the sentence a human is woken with.
 *
 * E3 (`spec/decisions/E3.json`) is the only decision class that INTERRUPTS
 * rather than queues: "any UNKNOWN effect quarantines the mission and raises
 * exactly one interrupt, carrying the precise question", with `why_unresolvable`
 * named in its audit record. One string for every reason is not a precise
 * question, and the imprecision has a measured cost.
 *
 * A real mission (2026-08-30, 726 events) was killed mid-`npm test`, resolved
 * that effect UNKNOWN, and quarantined. The verdict was RIGHT: in that
 * repository `npm test` runs a build first, and the mission's own transcript
 * records `prepared: 1136 file copies across 18 functions` before a single test
 * ran. But the sentence was "no probe available for this effect kind", which
 * reads as a missing RUNTIME CAPABILITY — so a night went into looking for the
 * gap in this file, when the truth was that `shell.run` has carried a readback
 * channel since it was written and the proposal named neither half of it.
 * README.md already says which half to name; the refusal did not.
 *
 * The reason comes from the adapter's own `note`, which lives in the same object
 * literal as the probe it describes, so it cannot drift from that probe the way
 * a second copy of the sentence would.
 *
 * Rule 11 — what makes this stop being a reason and start being noise: a `kind`
 * that names something the table does not own. `adapterFor` is what refuses
 * those now; before it did, `ADAPTERS["constructor"]` was truthy and this would
 * have printed "no probe for undefined: undefined".
 *
 * The VERDICT is untouched. Every branch here returns UNKNOWN, and this function
 * is never reached for a kind the table calls PURE.
 */
function whyUnresolvable(kind, adapter) {
  if (adapter) return `no probe for ${adapter.kind}: ${adapter.note}`;
  return typeof kind === "string" && kind
    ? `no probe: "${kind}" is not a kind this runtime has an adapter for, so there is nothing it can ask the world`
    : "no probe: this effect names no kind, so there is nothing the runtime can ask the world";
}

/**
 * Ask the world whether an effect landed.
 *
 * Never consults the agent, its return value, or its beliefs. An effect with no
 * probe resolves `UNKNOWN` — which quarantines the mission rather than being
 * assumed to have worked.
 * @param {object} effect  carrying `.probe`
 * @param {string} cwd     repository root; relative probe paths resolve against it
 * @returns {{outcome: "COMMITTED"|"FAILED"|"UNKNOWN", evidence: string}}
 */
export function probe(effect, cwd) {
  const p = effect.probe;
  if (!p || p.type === "none") {
    // "No probe" means two different things, and conflating them stalls every
    // mission that reads anything.
    //
    //   opaque   (shell.run, IRREVERSIBLE) — we cannot know what happened.
    //            UNKNOWN is the honest answer and quarantine is the right one.
    //   PURE     (file.read, test.run) — there is nothing to know. The adapter
    //            table says it in as many words: "reads change nothing, so there
    //            is nothing to resolve."
    //
    // Every read used to land in the first case. Measured on a live mission
    // (~/stwin-live-8): five PURE effects resolved UNKNOWN, `all-effects-resolved`
    // refused forever, and a mission whose contract had PASSED and whose fix was
    // committed died as ABANDONED. Governing reads — which this build now does —
    // is what made a latent incoherence load-bearing.
    //
    // The class is read from the ADAPTER TABLE, never from the effect. A
    // participant proposes its own `reversibility`, so trusting the payload here
    // would let it claim PURE on a deploy and have the runtime record COMMITTED
    // without looking at anything.
    const a = adapterFor(effect.kind);
    if (a?.reversibility === "PURE") {
      return { outcome: "COMMITTED", evidence: "pure effect — nothing was changed, so nothing is unresolved" };
    }
    return { outcome: "UNKNOWN", evidence: whyUnresolvable(effect.kind, a) };
  }
  let at = (rel) => (isAbsolute(rel) ? rel : join(cwd, rel));
  // A path a PARTICIPANT named is read at its real path, and only inside the
  // repository: `vetProbe` refused the absolute and `..` spellings, and this
  // catches the spelling that is in the repository while the file is not (a
  // link). Outside it, the honest answer is UNKNOWN — the runtime did not look,
  // and it says why without the outcome or a hash of the file it declined to
  // read. Adapter-built probes carry no stamp and keep `at` as it was.
  if (p.namedBy === PARTICIPANT_NAMED && PATH_PROBE_TYPES.includes(p.type)) {
    const full = repoRelativeSpelling(p.path) ? join(cwd, p.path) : null;
    const inside = full ? realInside(cwd, full) : null;
    if (!inside) {
      // One sentence for every way `realInside` declines: a link whose real
      // path leaves the repository, and an lstat the runtime could not complete
      // (EACCES on an in-repo file under an unsearchable directory, ENOTDIR,
      // ELOOP). "is not a file inside this repository" was false for the
      // second — the file can be in the repository — and splitting the two
      // would tell a participant which kind of thing its link points at. Each
      // is true as written: the path could not be confirmed as in-repo.
      return { outcome: "UNKNOWN", evidence: `not read: ${JSON.stringify(p.path)} could not be confirmed as a file inside this repository` };
    }
    // Every read asks again, and reads only the string it checked: a path that
    // resolves differently between the check and the read (a link created
    // under it in between) is UNKNOWN through the catch below, not read.
    at = () => {
      if (realInside(cwd, full) !== inside) throw new Error(`not read: ${JSON.stringify(p.path)} changed while it was being probed`);
      return inside;
    };
  }

  try {
    switch (p.type) {
      case "git_trailer": {
        // Ask git directly: is there a commit carrying this effect's id?
        const out = execFileSync(
          "git", ["log", "--format=%H", "-n", "60", `--grep=Stwin-Effect-Id: ${effect.id}`],
          { cwd, encoding: "utf8" }
        ).trim();
        if (out) return { outcome: "COMMITTED", evidence: `commit ${out.split("\n")[0].slice(0, 7)}` };

        // The trailer is absent. That is NOT evidence the commit did not happen.
        //
        // This returned FAILED, unconditionally, for the entire life of the
        // probe — and every test fixture in this repository writes the trailer
        // itself (`test/fixtures/participant.js:37`, `test/helpers/worker.js:153`),
        // so 937 green tests never once exercised the case that matters. The
        // first live model run did, in 64 seconds: `git add` and `git commit`
        // both resolved FAILED with "no commit carries this effect id" while
        // `git log` showed the commit sitting in HEAD, the contract passing, and
        // an independent verifier returning PASS.
        //
        // No participant this runtime does not itself author will write an stwin
        // trailer. Claude Code writes its own `Co-Authored-By:`; Cursor writes
        // nothing. So the strong evidence is the exception, not the rule, and a
        // probe whose negative branch is "I found no trailer" was answering a
        // question nobody asked.
        //
        // FAILED means "I checked, and it did not happen". Not finding the
        // marker we hoped for is "I could not tell", and the whole product is
        // the difference between those two sentences. So:
        //
        //   trailer present            COMMITTED — strongest, names the sha
        //   HEAD moved since start     COMMITTED — a commit landed, no trailer
        //   HEAD unchanged since start FAILED    — checked, nothing was committed
        //   no baseline to compare     UNKNOWN   — cannot tell, and says so
        //
        // The baseline is written by the runtime at `EffectStarted`
        // (bin/stwin.js), the fsync'd moment before the call is allowed to touch
        // the world — never by the participant, which is what keeps this from
        // being the agent grading itself.
        const before = effect.headBefore;
        if (!before) {
          return { outcome: "UNKNOWN", evidence: "no stwin trailer, and no HEAD baseline to compare against" };
        }
        const now = gitLine(cwd, ["rev-parse", "HEAD"]);
        if (now === null) {
          return { outcome: "UNKNOWN", evidence: "no stwin trailer, and HEAD could not be read" };
        }
        return now !== before
          ? { outcome: "COMMITTED", evidence: `commit ${now.slice(0, 7)} — HEAD moved from ${before.slice(0, 7)} (no stwin trailer)` }
          : { outcome: "FAILED", evidence: `HEAD is still ${before.slice(0, 7)} — nothing was committed` };
      }

      // `git add` is classified `vcs.commit` ("staging is part of committing",
      // hooks/lib.mjs) but it does not move HEAD, so the trailer probe answered
      // FAILED for every successful staging command — the second half of the
      // same live defect. Staging changes the INDEX, so the index is what gets
      // asked.
      case "git_staged": {
        const staged = gitLine(cwd, ["diff", "--cached", "--name-only"]);
        if (staged === null) return { outcome: "UNKNOWN", evidence: "the index could not be read" };
        if (staged) {
          const names = staged.split("\n").filter(Boolean);
          return {
            outcome: "COMMITTED",
            evidence: `staged ${names[0]}${names.length > 1 ? ` +${names.length - 1} more` : ""}`,
          };
        }
        // Nothing is staged. Two different worlds produce that, and guessing
        // between them is exactly the failure this probe is being fixed for:
        // the add was a no-op because the index already matched, or it never
        // ran. A tree with no difference at all settles it; anything else does
        // not, and says so.
        const dirty = gitLine(cwd, ["status", "--porcelain"]);
        if (dirty === null) return { outcome: "UNKNOWN", evidence: "the working tree could not be read" };
        return dirty === ""
          ? { outcome: "COMMITTED", evidence: "nothing left to stage — the index already matches HEAD" }
          : { outcome: "UNKNOWN", evidence: "nothing is staged and the tree still differs — cannot tell whether the add ran" };
      }

      case "file_sha": {
        if (!existsSync(at(p.path))) return { outcome: "FAILED", evidence: "file absent" };
        const sha = createHash("sha256").update(readFileSync(at(p.path))).digest("hex");
        return sha === p.expect
          ? { outcome: "COMMITTED", evidence: `sha256 ${sha.slice(0, 12)} matches expected` }
          : { outcome: "FAILED", evidence: `sha256 ${sha.slice(0, 12)} != expected ${p.expect.slice(0, 12)}` };
      }

      case "file_contains": {
        if (!existsSync(at(p.path))) return { outcome: "FAILED", evidence: "file absent" };
        const body = readFileSync(at(p.path), "utf8");
        return body.includes(p.needle)
          ? { outcome: "COMMITTED", evidence: `content present in ${p.path}` }
          : { outcome: "FAILED", evidence: `content absent from ${p.path}` };
      }

      case "file_absent_string": {
        if (!existsSync(at(p.path))) return { outcome: "FAILED", evidence: "file absent" };
        const body = readFileSync(at(p.path), "utf8");
        return !body.includes(p.needle)
          ? { outcome: "COMMITTED", evidence: `"${p.needle}" no longer in ${p.path}` }
          : { outcome: "FAILED", evidence: `"${p.needle}" still present` };
      }

      // The one probe that leaves the machine. Runs in a child process so the
      // probe path stays synchronous — making probe() async would ripple through
      // reconcile() and every caller, for one case. See readbackUrl() for why
      // the URL is vetted first: the type comes from the adapter table, but the
      // *address* comes from the participant.
      case "http_readback": {
        const u = readbackUrl(p.url);
        if (!u.ok) return { outcome: "UNKNOWN", evidence: `readback not attempted: ${u.reason}` };
        // Nothing to compare against is not a failure — it is an unanswerable
        // question, and saying so is the point of this runtime.
        if (p.expect === undefined || p.expect === null || p.expect === "") {
          return { outcome: "UNKNOWN", evidence: `readback declared no expectation for ${u.shown}` };
        }
        const timeoutMs = Number.isFinite(p.timeoutMs) && p.timeoutMs > 0 ? p.timeoutMs : 10_000;
        const r = spawnSync(process.execPath, ["-e", READBACK, u.href, String(timeoutMs)],
          { encoding: "utf8", timeout: timeoutMs + 5_000, stdio: ["ignore", "pipe", "ignore"] });
        if (r.error || r.signal) {
          return { outcome: "UNKNOWN", evidence: `readback did not complete: ${r.error?.message || r.signal}` };
        }
        let got;
        try { got = JSON.parse(String(r.stdout).trim().split("\n").pop()); }
        catch { return { outcome: "UNKNOWN", evidence: `readback produced no verdict for ${u.shown}` }; }
        if (got.error) return { outcome: "UNKNOWN", evidence: `readback did not complete: ${got.error}` };

        if (typeof p.expect === "number") {
          return got.status === p.expect
            ? { outcome: "COMMITTED", evidence: `GET ${u.shown} → ${got.status}` }
            : { outcome: "FAILED", evidence: `GET ${u.shown} → ${got.status}, expected ${p.expect}` };
        }
        const needle = String(p.expect);
        return String(got.body).includes(needle)
          ? { outcome: "COMMITTED", evidence: `GET ${u.shown} → ${got.status}, body carries the expected marker` }
          : { outcome: "FAILED", evidence: `GET ${u.shown} → ${got.status}, expected marker absent from body` };
      }

      // The witness for a shell `mkdir` the hook decomposed (adapter table,
      // `file.write` with `dirs`). Every named directory must exist AS a
      // directory; one missing is FAILED and names it. A list this probe cannot
      // read — empty, non-string, absolute, or carrying `..` — is UNKNOWN,
      // never COMMITTED: the hook only ever builds repo-relative entries, so
      // anything else did not come from it. Not a participant probe type.
      case "dirs_exist": {
        const dirs = p.dirs;
        if (!Array.isArray(dirs) || !dirs.length
            || dirs.some((d) => typeof d !== "string" || !d || isAbsolute(d) || d.split("/").includes(".."))) {
          return { outcome: "UNKNOWN", evidence: `not a directory list this probe can read: ${JSON.stringify(dirs)}` };
        }
        const absent = dirs.filter((d) => {
          try { return !statSync(at(d)).isDirectory(); } catch { return true; }
        });
        return absent.length
          ? { outcome: "FAILED", evidence: `not a directory: ${absent.join(", ")}` }
          : { outcome: "COMMITTED", evidence: `${dirs.length} director${dirs.length === 1 ? "y" : "ies"} present: ${dirs.join(", ")}` };
      }

      case "file_exists":
        return existsSync(at(p.path))
          ? { outcome: "COMMITTED", evidence: `${p.path} exists` }
          : { outcome: "FAILED", evidence: `${p.path} absent` };

      // Does the remote hold this branch? Asked of the REMOTE, over the
      // network, because nothing local can answer it — which makes this the
      // one git probe whose "could not look" is a real outcome. Three answers:
      //   COMMITTED   the remote lists the ref
      //   FAILED      the remote answered and does not list it
      //   UNKNOWN     the remote did not answer — partition, a credential
      //               prompt (`GIT_TERMINAL_PROMPT=0` turns it into a failure
      //               rather than a hang), a timeout, an unknown remote
      // UNKNOWN quarantines (E3), which is the same path an `http_readback`
      // that could not complete takes. This case used to let the exception
      // fall to the outer catch, which also answers UNKNOWN; it is spelled out
      // now so the evidence names the network rather than "probe threw".
      //
      // `remote` and `branch` are participant-suppliable (PARTICIPANT_PROBE_TYPES),
      // and both reach git as ARGUMENTS after `--heads`; a value starting with
      // `-` would still be read by git as an option (`--upload-pack=<program>`
      // runs a program). Refused by shape rather than trusted.
      case "git_remote_has": {
        const remote = String(p.remote ?? "");
        const branch = String(p.branch ?? "");
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) return { outcome: "UNKNOWN", evidence: `not a remote name: ${JSON.stringify(remote)}` };
        if (!/^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(branch) || branch.includes("..")) return { outcome: "UNKNOWN", evidence: `not a branch name: ${JSON.stringify(branch)}` };
        const r = spawnSync("git", ["ls-remote", "--heads", remote, `refs/heads/${branch}`], {
          cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20_000,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        });
        if (r.error || r.signal || r.status !== 0) {
          const why = r.error?.code === "ETIMEDOUT" || r.signal ? "timed out" : String(r.stderr || "").trim().split("\n")[0] || `exit ${r.status}`;
          return { outcome: "UNKNOWN", evidence: `${remote} did not answer for ${branch} — ${why}` };
        }
        const out = String(r.stdout).trim();
        return out
          ? { outcome: "COMMITTED", evidence: `${remote}/${branch} at ${out.slice(0, 7)}` }
          : { outcome: "FAILED", evidence: `${remote} has no ${branch}` };
      }

      // Is HEAD on this branch? The witness for a SWITCH (`vcs.branch` with
      // `op: "switch"`), built only by the adapter table. `git_branch_exists`
      // cannot serve here: the branch existed before the command ran.
      case "git_head_on": {
        if (!p.name) return { outcome: "UNKNOWN", evidence: "no branch name to check" };
        // `--quiet` makes a detached HEAD exit 1 with nothing printed. Only that
        // is "detached"; anything else is git failing to read HEAD (see gitAnswer).
        const a = gitAnswer(cwd, ["symbolic-ref", "--quiet", "HEAD"]);
        if (a.why !== undefined) return { outcome: "UNKNOWN", evidence: `HEAD could not be read to check for ${p.name} — ${a.why}` };
        if (a.status === 1) return { outcome: "FAILED", evidence: `HEAD is detached, not on ${p.name}` };
        const head = a.out;
        return head === `refs/heads/${String(p.name)}`
          ? { outcome: "COMMITTED", evidence: `HEAD is on ${p.name}` }
          : { outcome: "FAILED", evidence: `HEAD is on ${head.replace(/^refs\/heads\//, "")}, not ${p.name}` };
      }

      // Does this branch exist in the local repository?
      //
      // Built only by the `vcs.branch` adapter, never accepted from a
      // participant — it is deliberately absent from PARTICIPANT_PROBE_TYPES,
      // because it runs git. The name is passed as an argument, never
      // interpolated into a shell string, for the reason `available()` documents
      // at length: `requires` reached a shell once and executed what came after
      // the separator.
      case "git_branch_exists": {
        if (!p.name) return { outcome: "UNKNOWN", evidence: "no branch name to check" };
        // `git rev-parse --verify --quiet` exits 1, printing nothing, for an
        // absent ref. That is an ANSWER — the branch is not there. Exit 128, a
        // signal or a spawn error is git failing to look, and "no branch named
        // X" would be a cause nobody observed (see gitAnswer).
        const a = gitAnswer(cwd, ["rev-parse", "--verify", "--quiet", String(p.name)]);
        if (a.why !== undefined) return { outcome: "UNKNOWN", evidence: `could not check for branch ${p.name} — ${a.why}` };
        if (a.status === 0 && a.out) return { outcome: "COMMITTED", evidence: `${p.name} at ${a.out.slice(0, 7)}` };
        if (a.status === 1 && !a.out) return { outcome: "FAILED", evidence: `no branch named ${p.name}` };
        return { outcome: "UNKNOWN", evidence: `git answered exit ${a.status} with ${a.out ? "output" : "no output"} for branch ${p.name} — cannot tell` };
      }

      // The escape hatch for opaque effects: a command that exits zero iff the
      // effect landed. Cheap, and it turns an UNKNOWN into a definite answer.
      //
      // The command is re-derived from the repository here, at the moment of
      // execution, rather than taken from the probe — see the provenance block
      // above. And it runs as ARGV, through the same executor the independent
      // verifier uses, so a string that would need a shell to become a second
      // command is refused instead of interpreted. This was the runtime's last
      // `spawnSync(str, { shell: true })`.
      case "command_succeeds": {
        const bound = resolveExecutable(p, cwd);
        if (!bound.ok) {
          // Loud, and never FAILED: refusing to run a probe is not evidence
          // about the world. UNKNOWN quarantines, which is the honest outcome.
          return { outcome: "UNKNOWN", evidence: `probe not run — ${bound.why}` };
        }
        // Same shape as http_readback's timeout 60 lines up: `timeoutMs: 0`
        // means "no timeout" to spawnSync, and a probe that can hang forever
        // is a guard that can be removed.
        const timeoutMs = Number.isFinite(p.timeoutMs) && p.timeoutMs > 0 ? p.timeoutMs : 30_000;
        // The command is the repository's own text, but the FILE a bare name in
        // it runs was decided by the raw PATH, from cwd = the repository. An
        // empty entry (a trailing `:`), `.`, or `<repo>/node_modules/.bin`
        // (which `npm run` adds) resolved the contract's `stwin-landed` to the
        // executable the mission can write, and it ran with this process's
        // environment during resolve and recovery. Measured 2026-11-15, all
        // three. The same answer e99e565 gave capability.js's broker: the
        // child's PATH is `verifierPathEntries` with the repository as the
        // denied root. Only PATH changes. A probe that checks a remote effect
        // may need the operator's credentials, so the rest of the environment
        // is the one it had.
        const env = { ...childEnv(), PATH: verifierPathEntries(process.env.PATH, [cwd || process.cwd()]).join(":") };
        const attempt = runCommand(bound.command, {
          cwd, timeoutMs, shell: bound.shell, provenance: bound.provenance, env,
        });
        if (attempt.refused) {
          return { outcome: "UNKNOWN", evidence: `probe not run — ${String(attempt.refused).split("\n")[0]}` };
        }
        const r = attempt.result;
        if (r.error || r.signal) return { outcome: "UNKNOWN", evidence: `probe command did not complete: ${r.error?.message || r.signal}` };
        return r.status === 0
          ? { outcome: "COMMITTED", evidence: `\`${bound.command}\` exited 0` }
          : { outcome: "FAILED", evidence: `\`${bound.command}\` exited ${r.status}` };
      }

      default:
        return { outcome: "UNKNOWN", evidence: `unknown probe type ${p.type}` };
    }
  } catch (err) {
    return { outcome: "UNKNOWN", evidence: `probe threw: ${err.message}` };
  }
}

/**
 * Mint a short-lived credential scoped to exactly one authorised effect.
 *
 * The point is not the token. It is that a denied effect has no token at all,
 * so "denied" is a fact about the world rather than a request the agent honours.
 * @returns {{token: string, scope: string, expiresAt: string}}
 */
export function mintCapability(effect, ttlSeconds = 300) {
  return {
    token: "cap_" + createHash("sha256")
      .update(effect.id + effect.idempotencyKey + String(Date.now()))
      .digest("hex").slice(0, 16),
    scope: `${effect.kind}:${JSON.stringify(effect.target)}`,
    expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
  };
}

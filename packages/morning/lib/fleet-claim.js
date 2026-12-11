/**
 * fleet-claim — run a CLAIMED Company OS mission as a fleet, or refuse it.
 *
 * ── THE MEASURED PROBLEM ────────────────────────────────────────────────────
 *
 * `stwin fleet` works. Measured 2026-08-16 on a scratch repo: two streams, each
 * in its own git worktree and branch, 2/2 verified in 6.8s, both merged onto
 * `fleet/<id>/integration`, anti-collision by non-overlapping `path_prefix`.
 * `morning fleet --streams-file …` drives it from this package.
 *
 * `morning watch` could not reach any of that. Measured the same night:
 * `grep -c fleet lib/watch.js` → 0. Every claimed mission went to `runMission`,
 * one participant, one stream, whatever the mission actually was. A fleet
 * enqueued in Mission Control was run as a single mission and closed as one.
 *
 * ── AND THE TRAP THAT COMES FIRST ───────────────────────────────────────────
 *
 * The first live fleet run on this machine returned 0/2. Every stream died with
 *
 *     no brief at STWIN_BRIEF=…
 *
 * and the brief file was there. The cause is the machine's documented isolation
 * state: `resolveConfiguredParticipantUser` auto-detects the provisioned
 * `stwin-agent` (uid 502), this checkout sits under a 0700 home, uid 502 cannot
 * traverse to it, and so each participant dies unable to read its own brief.
 * With both same-uid keys set — what `~/.morning/sessiontwin-service.env` sets,
 * and what `stwin`'s own `npm test` script sets — the identical run passes 2/2.
 *
 * So the failure the operator sees is N identical deaths and an unexplained
 * `0/N`, produced by burning N launches to re-measure one fact that was knowable
 * before the first one. `participantCanReadRepo` (lib/fleet.js) already answers
 * that question for `morning fleet`; this file asks it for `morning watch`,
 * BEFORE a stream is launched, and refuses the whole fleet with the remedy
 * rather than spending the launches.
 *
 * There is exactly one answer to "can the participant read this repo", it lives
 * in lib/fleet.js, and this file imports it. What is added here is the second
 * half the operator needs and that function deliberately does not carry: what
 * to DO, measured on this machine rather than asserted.
 *
 * ── WHAT THIS FILE WILL NOT DO ──────────────────────────────────────────────
 *
 * It never invents a stream, a goal, a `done_when` or a `path_prefix`. A claim
 * marked `fleet` that carries no streams is UNKNOWN (§38) and the mission goes
 * back to the queue — a decomposition this machine made up would be a plan
 * nobody authored, executed as if the founder had.
 *
 * It never closes a partial fleet as a success (§21). Three streams verified out
 * of five is `3/5`, and it is `passed: false`, no matter what any single stream
 * or any snapshot says. If the tally could not be read at all, that is UNKNOWN
 * and it is sent as null — never as zero, and never as complete.
 *
 * It never executes a string the network authored. A fleet's parent `done_when`
 * and EVERY stream's `done_when` reach `spawnSync(…, {shell: true})` through
 * stwin's `parentContract` / `streamContract`. That is the G-4 chain, and the
 * choke point that breaks it — `resolveClaimedDoneWhen` — is the same one
 * `runMission` uses. A fleet claim is N+1 done_whens off the wire instead of
 * one, which makes it the larger version of the same hole, not a different one.
 *
 * ── AND IT FAILS SOFT FOR THE MACHINE ───────────────────────────────────────
 *
 * A cloud outage may not kill a running fleet. The streams have already run and
 * their worktrees and branches exist on disk; a close that does not land is
 * recorded as pending and retried by `flushPendingCloud`, exactly as
 * `runMission` and `runFleet` already record theirs. Loud for the operator,
 * soft for the machine.
 */
import { mkdirSync } from "node:fs";
import { mkdirWithin, writeFileNoFollow } from "./fs-trust.js";
import { homedir } from "node:os";
import { join, posix as posixPath } from "node:path";

import { validateStreams, prefixesOverlap } from "stwin/fleet/parse-streams";
// The runtime's own write-lease cap. Read, never restated: `fleetRun` clamps to
// this and `bin/stwin.js` documents it as "max parallel writers (1–2)". A second
// literal `2` in this file would be a copy that can drift from the lease table
// that actually enforces it.
import { MAX_WRITERS } from "stwin/fleet/leases";

import { runFleet, participantCanReadRepo, decisionsPendingFrom, fleetReportBodyLines } from "./fleet.js";
import { resolveClaimedDoneWhen } from "./done-when.js";
import { morningPathForDisplay } from "./paths.js";
import { cloudSteps, cloudClose, cloudClaim } from "./cloud.js";
import { readLocalEvents, eventsToSteps, inferOutcome } from "./ledger.js";
import { stwinReportSnapshot } from "./stwin.js";
import { saveCloudState, archiveTerminalLedger, ensureHooks, isDefinitiveClaimLoss } from "./run.js";
import { resolveRepoIdentity } from "./repo.js";

/**
 * How often a claimed fleet renews its lease while its streams run — the same
 * 12 s `runMission`'s `syncDelta` renews on. The plane treats `leased_at` older
 * than MACHINE_CLAIM_TTL_SECONDS (900) as expired and offers the mission to the
 * next worker that asks; a fleet that never renewed was claimable by a second
 * worker on the same repo fifteen minutes into its own run (audit F68).
 */
export const FLEET_LEASE_RENEW_MS = 12_000;

/**
 * Where a claimed fleet's decomposition is written.
 *
 * Inside the repo's own `.stwin/` working area, and NOT under any stream's
 * `path_prefix` — see `refusesSelfWritablePrefix` below. `stwin fleet init`
 * reads this file once and freezes it into `.stwin/fleet/manifest.json` before
 * `fleet run` launches anything, so the manifest a stream is graded against
 * cannot be edited by a stream. Writing it to `/tmp`, or anywhere a participant
 * could reach first, would put the plan and the thing being planned in the same
 * hands.
 */
export const FLEET_CLAIM_DIR = join(".stwin", "fleet-claim");

/**
 * The two names that turn this machine's isolation off, and the one file an
 * installed worker reads them from.
 *
 * They are named in the refusal on purpose, and the choice is not free: the
 * refusal in `participantCanReadRepo` deliberately does NOT name them, so that
 * `who hands out the same-uid exemption` has one answer (lib/run.js grants it,
 * lib/doctor.js describes it). This file is not a third grantor — it grants
 * nothing and changes no environment. It reports a MEASUREMENT: with these two
 * set, this repo becomes readable on this machine. An operator told only "grant
 * stwin-agent access to a 0700 home" at 3am has been given a remedy that needs
 * an admin and a reboot; the user also needs to know the door their own service file
 * already has, and what it costs.
 */
export const SAME_UID_KEYS = Object.freeze([
  "STWIN_ALLOW_SAME_UID_PARTICIPANT",
  "STWIN_PARTICIPANT_SAME_UID",
]);

/**
 * The file `applyMorningServiceEnv` fills a launchd worker's environment from,
 * as a person should read it — under MORNING_HOME when that is set
 * (lib/paths.js), so the remedy below names the file the worker really reads.
 */
export const serviceEnvFileForDisplay = () => morningPathForDisplay("sessiontwin-service.env");

/**
 * Is this claimed mission a FLEET?
 *
 * Recognition is by an EXPLICIT marker and nothing else. Not by the executor,
 * not by the shape of the goal, not by "it has more than one of something".
 * A mission run as a fleet is run in N worktrees on N branches; inferring that
 * from a mission that did not say so would be this machine choosing an
 * execution model for work the founder described differently.
 *
 * `claimed.mission` is the public mission row (`publicMission`, minus
 * `lease_holder`), so a `fleet` column added server-side arrives there; a
 * top-level `fleet` is the same word in the same vocabulary `cloudStart`
 * already sends. Both are read; neither is invented.
 *
 * RE-MEASURED 2026-08-17, and the 2026-08-16 note that used to sit here is now
 * wrong in the direction that matters: it said the deployed `report` sends
 * NEITHER `fleet` nor `streams`, so this returned false for every real claim.
 * The deployed function sends BOTH. Driven live against the real cloud on this
 * machine: a fleet enqueued by `start_fleet_mission` was claimed by `morning
 * watch` on its own and logged
 *
 *   ⛓ fleet — 2 streams · concurrency 2 (runtime cap 2)
 *
 * so `claimIsFleet` answered true and `runClaimedFleet` took the branch. A
 * comment that tells the next reader a wired path is dead is worse than no
 * comment; this one is dated because the answer is a measurement, not a fact.
 */
export function claimIsFleet(claimed) {
  const mission = claimed?.mission;
  // `=== true` on both, and a real boolean out: `"true"`, `1` and a truthy
  // object are all things a wire can carry, and none of them is the marker.
  return claimed?.fleet === true
    || (typeof mission === "object" && mission !== null && mission.fleet === true);
}

/** `max_streams` as the claim stated it, clamped to the runtime's own cap. */
export function fleetConcurrencyFrom(claimed, streamCount) {
  const raw = Number(claimed?.max_streams ?? claimed?.mission?.max_streams);
  const asked = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : streamCount;
  return Math.max(1, Math.min(asked, streamCount || 1, MAX_WRITERS));
}

function rawStreamsFrom(claimed) {
  for (const candidate of [claimed?.streams, claimed?.mission?.streams]) {
    if (Array.isArray(candidate)) return candidate;
  }
  return null;
}

/** The directory that holds the plan, the manifest, the ledger and the leases. */
const GUARDED = ".stwin";

/**
 * The name a case-insensitive, normalisation-insensitive filesystem resolves a
 * path segment to — or a superset of it, because this is only ever used to
 * REFUSE.
 *
 * `posix.normalize` answers for dot-segments and nothing else. On the default
 * macOS volume (case-insensitive APFS, which is where launchd runs this) `.STWIN`
 * and `.stwin` are one directory, and git agrees: with `core.ignorecase=true`,
 * `git checkout fleet/<id>/a -- .STWIN` — the promote command in
 * stwin/src/fleet/worktree.js — wrote a stream's committed `.STWIN/manifest.json`
 * over the operator's real `.stwin/manifest.json` (measured 2026-09-24, rc=0).
 * So the guard compares what the filesystem would open, not what was typed:
 *
 *   NFKC           — `.stwin` composed or decomposed, and compatibility forms
 *                    (U+017F LONG S, U+212A KELVIN SIGN) fold to plain ASCII
 *   Default_Ignorable_Code_Point stripped — the zero-width characters HFS+
 *                    ignores; the same idea as git's `core.protectHFS`, which
 *                    protects `.git` and nothing else
 *   upper→lower    — case, including the characters whose lower form is not
 *                    reached by `toLowerCase` alone
 *   trailing dots and spaces stripped — a name some filesystems drop
 *
 * The prefix handed downstream keeps its given spelling: on a case-SENSITIVE
 * volume `Docs` and `docs` are different directories, and rewriting one into the
 * other would promote a path the stream never wrote.
 */
function foldSegment(seg) {
  return String(seg)
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toUpperCase()
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[. ]+$/u, "");
}

/**
 * ONE SPELLING PER DIRECTORY, DECIDED BEFORE ANY GUARD LOOKS AT IT.
 *
 * Every path_prefix guard in this file and in the runtime is a STRING COMPARE:
 * `p === ".stwin"`, `a.startsWith(b + "/")`. The only normalisation either side
 * did was stwin's `normalizePrefix`, which strips a trailing `/` and nothing
 * else — so a directory has as many spellings as a wire can invent, and a string
 * compare answers about the spelling rather than about the directory.
 *
 * Measured 2026-09-17, against the unfixed code, with `path_prefix` taken
 * straight off the claim:
 *
 *   "./.stwin"      passed the self-writable refusal  (".stwin" !== "./.stwin")
 *   "src/../.stwin" passed it too
 *   prefixesOverlap("./src", "src") === false, so two streams were both given a
 *                   WRITE LEASE on the same directory
 *
 * The first is a stream with write access to the record of its own verdict — it
 * can rewrite the plan it is graded against, the manifest, the ledger and the
 * leases. The second is the anti-collision story of a fleet, silently off.
 *
 * So the spelling is decided ONCE, here, and every stream is rewritten to its
 * canonical form BEFORE `validateStreams` runs its overlap check, before
 * `refusesSelfWritablePrefix`, and therefore before the prefix is written into a
 * manifest or a write lease. A guard downstream that still compares strings is
 * then comparing strings that mean what they say.
 *
 * Refused outright, because none of them is a directory inside this repository
 * that a stream may own:
 *   absolute (`/etc`)            — not in the repo at all
 *   `.` / `` (normalises to `.`) — the whole repository, which contains .stwin
 *   `../…`                       — escapes the repository
 *   `.stwin` or under it         — the plan, the ledger, the leases
 *
 * @param {unknown} raw
 * @returns {{ok: true, prefix: string} | {ok: false, why: string}}
 */
export function canonicalPathPrefix(raw) {
  const given = String(raw ?? "").trim();
  const wholeRepo = {
    ok: false,
    why: `${JSON.stringify(given)} is the whole repository`
      + " — a stream that can write .stwin/ can rewrite the plan it is graded against",
  };
  if (!given) return wholeRepo;
  // `posix.normalize` keeps a leading slash and collapses `..`, so one pass
  // answers for every spelling. A trailing `/` goes the way stwin's own
  // `normalizePrefix` takes it, so the two agree on the last character too.
  const p = posixPath.normalize(given).replace(/\/+$/, "");
  // `""`, `"."` and `"/"` are all the repository root — including `"/"`, which
  // is absolute but is not "somewhere else": it is this stream asking for
  // everything, `.stwin/` included.
  if (p === "" || p === "." || p === "/") return wholeRepo;
  if (p.startsWith("/")) {
    return { ok: false, why: `${JSON.stringify(given)} is an absolute path — a stream owns a directory INSIDE the repository` };
  }
  if (p === ".." || p.startsWith("../")) {
    return { ok: false, why: `${JSON.stringify(given)} escapes the repository (it normalises to ${JSON.stringify(p)})` };
  }
  if (p === GUARDED || p.startsWith(`${GUARDED}/`) || foldSegment(p.split("/")[0]) === GUARDED) {
    return {
      ok: false,
      why: `${JSON.stringify(given)} normalises to ${JSON.stringify(p)}, which is inside ${GUARDED}/`
        + (p === GUARDED || p.startsWith(`${GUARDED}/`) ? "" : " on a case- or normalisation-insensitive filesystem")
        + " — a stream may not write the manifest, the ledger or the write leases",
    };
  }
  return { ok: true, prefix: p };
}

/**
 * Rewrite every stream's `path_prefix` to its canonical spelling, or refuse.
 *
 * Runs BEFORE `validateStreams`, so stwin's overlap check — the whole
 * anti-collision story — compares canonical strings rather than spellings.
 * A stream with NO `path_prefix` is passed through untouched: "missing
 * path_prefix" is stwin's refusal to make, and this must not pre-empt it with a
 * different sentence.
 *
 * @returns {{ok: true, streams: object[]} | {ok: false, error: string}}
 */
function canonicaliseStreamPrefixes(streams) {
  const out = [];
  for (const [i, s] of streams.entries()) {
    const key = s?.id || s?.stream_key || `stream[${i}]`;
    if (s?.path_prefix === undefined || s?.path_prefix === null || String(s.path_prefix).trim() === "") {
      out.push(s); // stwin says "missing path_prefix"; that is its sentence, not ours.
      continue;
    }
    const c = canonicalPathPrefix(s.path_prefix);
    if (!c.ok) return { ok: false, error: `stream ${key} has path_prefix ${c.why}` };
    out.push({ ...s, path_prefix: c.prefix });
  }
  return { ok: true, streams: out };
}

/**
 * Two streams may not own one directory under two spellings the filesystem
 * treats as the same name.
 *
 * `canonicaliseStreamPrefixes` decides dot-segments; it keeps case and Unicode
 * form as given, because on a case-SENSITIVE volume `Docs` and `docs` really are
 * two directories. But stwin's `prefixesOverlap` and leases.js `pathsConflict`
 * were plain string compares, and on the default macOS volume (case-insensitive
 * APFS, `core.ignorecase=true`) `src` and `SRC` are one directory. Measured
 * 2026-09-24: `("src","SRC")` planned ok, both streams leasable, and each
 * promote (`git checkout <branch> -- src` / `-- SRC`) overwrites the other.
 *
 * stwin now folds too (29fc504), and refuses first — but its sentence says
 * "a (src) and b (SRC)", never "stream a", so the refusal the founder reads no
 * longer named the streams the way every other refusal here does (measured
 * 2026-09-25, re-vendoring: five cases of the path_prefix test went red). So
 * this runs BEFORE the validator for the spelled-differently overlaps, and
 * again after it over everything, which costs nothing and does not depend on
 * the vendored runtime continuing to fold.
 *
 * So the overlap is asked again over every segment folded the way the
 * filesystem would open it (`foldSegment`: NFKC, ignorables stripped, case,
 * trailing dots/spaces). Folding is a superset of sameness, and this only ever
 * REFUSES, so a case-sensitive volume loses a fleet it could have run — never
 * the other way round. It re-canonicalises itself rather than trusting the
 * caller, for the same reason `refusesSelfWritablePrefix` does.
 */
function refusesFoldedOverlap(streams, { spelledDifferentlyOnly = false } = {}) {
  const folded = [];
  for (const [i, s] of streams.entries()) {
    const key = s?.stream_key || s?.id;
    /* Before stwin's validator runs, a stream with no id or no path_prefix is
     * stwin's to refuse, in stwin's words ("missing id", "missing
     * path_prefix"). After it, every stream has both, so nothing is skipped. */
    if (spelledDifferentlyOnly && (!key || s?.path_prefix === undefined || s?.path_prefix === null
      || String(s.path_prefix).trim() === "")) continue;
    const c = canonicalPathPrefix(s.path_prefix);
    if (!c.ok) return `stream ${key || `stream[${i}]`} has path_prefix ${c.why}`;
    folded.push({ key, given: s.path_prefix, c: c.prefix, f: c.prefix.split("/").map(foldSegment).join("/") });
  }
  for (let i = 0; i < folded.length; i++) {
    for (let j = i + 1; j < folded.length; j++) {
      const a = folded[i];
      const b = folded[j];
      /* A literal overlap (`src` and `src/inner`) is stwin's refusal, which
       * explains nesting and promotion; this one owns only the overlap that
       * exists solely because the filesystem folds the spelling. */
      if (spelledDifferentlyOnly
        && (a.c === b.c || a.c.startsWith(`${b.c}/`) || b.c.startsWith(`${a.c}/`))) continue;
      if (a.f === b.f || a.f.startsWith(`${b.f}/`) || b.f.startsWith(`${a.f}/`)) {
        return `path_prefix overlap: stream ${a.key} (${JSON.stringify(a.given)}) and stream ${b.key}`
          + ` (${JSON.stringify(b.given)}) are one directory on a case- or normalisation-insensitive`
          + " filesystem — two writers would each promote over the other's work";
      }
    }
  }
  return null;
}

/**
 * A stream may not be given a `path_prefix` that covers the plan it is graded
 * against, or the runtime state that grades it.
 *
 * `validateStreams` proves the streams do not collide with EACH OTHER. Nothing
 * proves they do not collide with `.stwin/` — where this file writes the
 * decomposition, where the manifest and the ledger live, and where the write
 * leases are kept. A stream holding `path_prefix: ".stwin"` (or the repo root)
 * is a participant with write access to the record of its own verdict.
 *
 * It re-canonicalises rather than trusting that `canonicaliseStreamPrefixes` ran
 * first. This is the last guard before a lease is written, and a guard whose
 * correctness depends on a caller that may be re-ordered later is not a guard.
 */
function refusesSelfWritablePrefix(streams) {
  for (const s of streams) {
    const c = canonicalPathPrefix(s.path_prefix);
    if (!c.ok) return `stream ${s.stream_key} has path_prefix ${c.why}`;
    if (c.prefix === GUARDED || prefixesOverlap(c.prefix, GUARDED)) {
      return `stream ${s.stream_key} has path_prefix ${JSON.stringify(s.path_prefix)}, which covers ${GUARDED}/`
        + " — a stream may not write the manifest, the ledger or the write leases";
    }
  }
  return null;
}

/**
 * Turn a claim into a fleet plan, or into a refusal. Pure: reads no disk except
 * the operator's own allowlist, spawns nothing, launches nothing.
 *
 * @param {object} claimed  the cloud claim response
 * @param {{home?: string, repo?: string|null}} [opts]  `repo` lets a typed parent
 *   done_when be refused when this package's verifier program is inside it
 * @returns {{fleet: false}
 *          |{fleet: true, ok: true, streams: object[], parent: {goal: string|null, doneWhen: string|null}, concurrency: number}
 *          |{fleet: true, ok: false, phase: string, error: string, blocked: {missing: string, why: string, do: string}}}
 */
export function planClaimedFleet(claimed, { home = homedir(), repo = null } = {}) {
  if (!claimIsFleet(claimed)) return { fleet: false };

  const missionId = claimed?.mission_id || claimed?.mission?.id || "(unknown mission)";
  const raw = rawStreamsFrom(claimed);
  /* The parent's bar as watch reads a single mission's: the plane stores a
   * typed bar as the verifier NAME in `done_when` and its parameters in
   * `done_when_typed`, and the claim carries both. Reading the name alone
   * refused `path-exists` on every claim of a fleet the plane had accepted —
   * and `done-when` releases the lease, so it looped (measured 2026-10-01). */
  const parentRaw = claimed?.done_when_typed || claimed?.done_when || null;

  /* §38. A fleet with no streams is not a fleet with one stream, and it is not a
   * fleet this machine may decompose on the founder's behalf. It is UNKNOWN. */
  if (!raw) {
    return {
      fleet: true,
      ok: false,
      phase: "fleet",
      error: `mission ${missionId} is marked fleet but carries no streams`,
      blocked: {
        missing: "the fleet's streams",
        why: `The claim for ${missionId} says fleet and carries no \`streams\` array.`
          + " morning will not invent a stream, a goal, a done_when or a path_prefix"
          + " — a decomposition nobody authored would run as if the founder had authored it."
          + " (Measured 2026-08-16: the deployed report function does not send this field yet.)",
        do: "Enqueue the fleet with its streams, or run the decomposition from this machine:"
          + " morning fleet --streams-file <path>."
          + " The mission has been returned to the queue, unattempted.",
      },
    };
  }
  if (!raw.length) {
    return {
      fleet: true,
      ok: false,
      phase: "fleet",
      error: `mission ${missionId} is marked fleet and its streams array is empty`,
      blocked: {
        missing: "at least one stream",
        why: `The claim for ${missionId} carries \`streams: []\`. An empty fleet is not a`
          + " one-stream fleet — nothing was asked for, so nothing is run.",
        do: "Enqueue the fleet with its streams, or run it from this machine:"
          + " morning fleet --streams-file <path>.",
      },
    };
  }

  /* BEFORE THE VALIDATOR, because the validator's overlap check is a string
   * compare: `prefixesOverlap("./src", "src")` is false, and two streams were
   * measured (2026-09-17) both receiving a write lease on the same directory
   * because of it. One spelling per directory, decided here, and every guard
   * downstream — stwin's overlap check, `refusesSelfWritablePrefix`, the
   * manifest, the leases — sees the canonical form. */
  const canonical = canonicaliseStreamPrefixes(raw);
  if (!canonical.ok) {
    return {
      fleet: true,
      ok: false,
      phase: "fleet",
      error: `mission ${missionId}: ${canonical.error}`,
      blocked: {
        missing: "a path_prefix that names a directory inside the repository",
        why: canonical.error,
        do: "Give every stream a path_prefix under the source it edits — a plain relative"
          + " directory, not `.`, not an absolute path, not `..`, and never inside `.stwin/`"
          + " — and re-queue.",
      },
    };
  }

  const foldedFirst = refusesFoldedOverlap(canonical.streams, { spelledDifferentlyOnly: true });
  if (foldedFirst) {
    return {
      fleet: true,
      ok: false,
      phase: "fleet",
      error: `mission ${missionId}: ${foldedFirst}`,
      blocked: {
        missing: "streams that own disjoint directories",
        why: foldedFirst,
        do: "Give each stream its own directory — not the same name in a different case or"
          + " Unicode form — and re-queue.",
      },
    };
  }

  let validated;
  try {
    validated = validateStreams({
      parent: { goal: claimed?.goal || null, done_when: parentRaw },
      streams: canonical.streams,
    });
  } catch (err) {
    /* stwin's own validator is the single answer to "is this a valid stream
     * set" — including the path_prefix overlap check that is the whole
     * anti-collision story. Re-implementing a looser copy here is how two
     * validators end up disagreeing about what ran. */
    return {
      fleet: true,
      ok: false,
      phase: "fleet",
      error: `mission ${missionId} carries streams the runtime refuses: ${err.message}`,
      blocked: {
        missing: "a valid fleet decomposition",
        why: `stwin refused these streams: ${err.message}`,
        do: "Fix the streams on the mission and re-queue it."
          + " Every stream needs an id, a goal, a done_when and a path_prefix,"
          + " and no two path_prefixes may overlap.",
      },
    };
  }

  const foldedOverlap = refusesFoldedOverlap(validated.streams);
  if (foldedOverlap) {
    return {
      fleet: true,
      ok: false,
      phase: "fleet",
      error: `mission ${missionId}: ${foldedOverlap}`,
      blocked: {
        missing: "streams that own disjoint directories",
        why: foldedOverlap,
        do: "Give each stream its own directory — not the same name in a different case or"
          + " Unicode form — and re-queue.",
      },
    };
  }

  const selfWritable = refusesSelfWritablePrefix(validated.streams);
  if (selfWritable) {
    return {
      fleet: true,
      ok: false,
      phase: "fleet",
      error: `mission ${missionId}: ${selfWritable}`,
      blocked: {
        missing: "streams that cannot rewrite the plan",
        why: selfWritable,
        do: "Give every stream a path_prefix under the source it edits, and re-queue.",
      },
    };
  }

  /* G-4, N+1 times. The parent contract and every stream contract put their
   * `done_when` through `spawnSync(…, {shell: true})` inside stwin's verifier.
   * `runMission` routes the single-mission case through this same resolver with
   * `provenance: "remote"`; a fleet that skipped it would be the identical hole,
   * widened by the number of streams. */
  const parentDoneWhen = resolveClaimedDoneWhen(parentRaw, { home, repo });
  if (!parentDoneWhen.ok) {
    return {
      fleet: true,
      ok: false,
      phase: "done-when",
      error: `fleet parent done_when refused: ${parentDoneWhen.error}`,
      blocked: parentDoneWhen.blocked,
    };
  }
  if (!parentDoneWhen.doneWhen) {
    /* `resolveClaimedDoneWhen` answers "absent" with a null, because a single
     * mission may fall back to this machine's local default. A FLEET PARENT has
     * no such default — `stwin fleet init` requires one and refuses without it.
     *
     * Measured, not reasoned about: a fleet enqueued with no top-level
     * done_when was accepted by the cloud, arrived here with `done_when: null`,
     * got written into the streams file as `"done_when": null`, and `fleet
     * init` refused it — once per watch cycle, forever, because `init` releases
     * the lease and the mission goes straight back on the queue. The refusal
     * has to happen HERE, before the lease is spent, and it has to name the way
     * out. The streams already refuse this way; the parent did not. */
    return {
      fleet: true,
      ok: false,
      phase: "done-when",
      error: `fleet ${missionId} parent has no done_when`,
      blocked: {
        missing: "a done_when for the fleet parent",
        why: "The parent contract grades the merged result of every stream, and this fleet names no check for it."
          + " morning will not pick one, and `stwin fleet init` will refuse it on every retry.",
        do: "Re-queue the fleet with a top-level done_when naming a verifier this machine knows.",
      },
    };
  }

  const streams = [];
  for (const s of validated.streams) {
    /* `repo` as the parent gets it. stwin's validateStreams accepts a typed
     * stream bar (an object or its JSON text); without `repo`, the same object
     * the parent's guard refuses was planned on a stream with a grader inside
     * the repo it verifies (measured 2026-10-01). */
    const resolved = resolveClaimedDoneWhen(s.done_when, { home, repo });
    if (!resolved.ok) {
      return {
        fleet: true,
        ok: false,
        phase: "done-when",
        error: `stream ${s.stream_key} done_when refused: ${resolved.error}`,
        blocked: {
          ...resolved.blocked,
          why: `Stream ${s.stream_key}: ${resolved.blocked.why}`,
        },
      };
    }
    if (!resolved.doneWhen) {
      /* `resolveClaimedDoneWhen` answers "absent" with a null and lets
       * runMission's own local default apply. A stream has no such default —
       * stwin requires one per stream — and choosing one here would be this
       * machine deciding what "done" means for work it did not define. */
      return {
        fleet: true,
        ok: false,
        phase: "done-when",
        error: `stream ${s.stream_key} has no done_when`,
        blocked: {
          missing: `a done_when for stream ${s.stream_key}`,
          why: "Every stream is graded by its own contract, and this one names no check."
            + " morning will not pick one for it.",
          do: `Give stream ${s.stream_key} a done_when and re-queue the fleet.`,
        },
      };
    }
    streams.push({
      id: s.stream_key,
      goal: s.goal,
      path_prefix: s.path_prefix,
      // THIS machine's command text. The wire only chose which one.
      done_when: resolved.doneWhen,
      /* `worker` is deliberately dropped. In stwin it is a fixture directive
       * (`STWIN_WORKER_EDIT`) that tells the script participant which file to
       * write; it is ignored by every live participant. Relaying one off the
       * wire would let a claim drive file writes through the demo worker. */
    });
  }

  return {
    fleet: true,
    ok: true,
    streams,
    parent: { goal: validated.parent.goal || claimed?.goal || null, doneWhen: parentDoneWhen.doneWhen },
    concurrency: fleetConcurrencyFrom(claimed, streams.length),
  };
}

/** @param {string} repo @param {string} missionId */
export function fleetStreamsPath(repo, missionId) {
  const safe = String(missionId || "mission").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
  return join(repo, FLEET_CLAIM_DIR, `${safe}.streams.json`);
}

/** Write the plan where `stwin fleet init` will read it. Returns the path. */
/* SEC-09 (2026-11-13): the plan is written inside their repository, which may
 * carry a committed symlink at that path. The default writer refuses a link at
 * the file or its directory instead of writing through it (lib/fs-trust.js). */
const writeNoFollow = (path, data, opts) => writeFileNoFollow(path, data, { mode: opts?.mode ?? 0o600 });

export function writeClaimedStreams(repo, missionId, plan, { write = writeNoFollow, mkdir } = {}) {
  const path = fleetStreamsPath(repo, missionId);
  // Every directory between the repo and the plan is made or checked one
  // component at a time and must not be a symlink (verifier round 2): a
  // committed `.stwin -> <elsewhere>` would otherwise carry the plan out.
  if (mkdir) mkdir(join(repo, FLEET_CLAIM_DIR), { recursive: true, mode: 0o700 });
  else mkdirWithin(repo, join(repo, FLEET_CLAIM_DIR), { mode: 0o700 });
  write(path, `${JSON.stringify({
    parent: { goal: plan.parent.goal, done_when: plan.parent.doneWhen },
    streams: plan.streams,
  }, null, 2)}\n`, { mode: 0o600 });
  return path;
}

/**
 * Can a participant on THIS machine read this repo — and if not, what fixes it?
 *
 * The verdict comes from `participantCanReadRepo`; there is no second answer to
 * that question here. What is added is the remedy, and it is MEASURED rather
 * than asserted: the same probe is re-run against an environment carrying the
 * two same-uid keys, and the refusal only claims they would help when they did.
 *
 * UNKNOWN does not block (§38). A sudoers policy that declines the probe is not
 * evidence about the filesystem, and stopping a fleet on a measurement that
 * never happened would be manufacturing the failure this gate exists to find.
 * The doubt is returned so the caller can print it.
 *
 * @returns {{ok: true, verdict: string, user: string|null, warn?: string}
 *          |{ok: false, verdict: "unreadable", user: string|null, error: string, remedy_measured: boolean, blocked: object}}
 */
export function fleetIsolationPreflight(repo, { env = process.env, canRead = participantCanReadRepo } = {}) {
  const direct = canRead(repo, { env });
  if (direct.verdict === "ok") return { ok: true, verdict: "ok", user: direct.user };
  if (direct.verdict === "unknown") {
    return { ok: true, verdict: "unknown", user: direct.user, warn: direct.reason };
  }

  /* Would the two keys actually fix THIS machine? Ask, do not assume. If the
   * repo is unreadable for some other reason — a mount, a quarantine flag, an
   * ACL — then telling the operator to switch isolation off would be a remedy
   * that costs them the isolation and does not return the fleet. */
  const withSameUid = { ...env };
  for (const key of SAME_UID_KEYS) withSameUid[key] = "1";
  const remedyMeasured = canRead(repo, { env: withSameUid }).verdict === "ok";

  const user = direct.user;
  const sameUidRemedy = remedyMeasured
    ? `Or, if this machine is meant to run participants as you: set ${SAME_UID_KEYS.join(" and ")}`
      + ` (both — the first PERMITS a same-uid participant, the second stops the auto-detect`
      + ` choosing '${user}'; neither alone is enough) in ${serviceEnvFileForDisplay()},`
      + ` which is the file an installed morning worker reads and the only door that survives a`
      + ` launchd restart. MEASURED just now on this machine: with both set, ${repo} is readable.`
      + ` It gives up OS isolation for every participant here, so it is the second answer, not the first.`
    : `The two same-uid keys (${SAME_UID_KEYS.join(", ")}) were tried against this repo just now`
      + ` and did NOT make it readable — so this is not the isolation auto-detect, and setting them`
      + ` would cost the isolation without returning the fleet.`;

  return {
    ok: false,
    verdict: "unreadable",
    user,
    error: direct.reason,
    remedy_measured: remedyMeasured,
    blocked: {
      missing: "a participant that can read this repo",
      why: `${direct.reason}\n`
        + "  Refused before the first stream: every stream would die the same way"
        + " (`no brief`, or `Cannot find module`), and N identical deaths reported as 0/N"
        + " is the same measurement taken N times at the cost of N launches.",
      do: `Grant '${user}' a path it can traverse to ${repo} (a 0700 home is not one),`
        + ` or move the repo somewhere it can reach — \`morning doctor\` reports this machine's`
        + ` isolation state.\n  ${sameUidRemedy}`,
    },
  };
}

/**
 * What the fleet actually did, read from `stwin fleet report`.
 *
 * `formatFleetReport` (stwin/src/fleet/report.js:20) prints exactly one line of
 * the form `  N/M streams verified · Q quarantined · F failed` on every run,
 * including a run where all three are zero. So a failure to match does not mean
 * a clean fleet; it means the report did not run or no longer prints what we
 * parse. `null` is the only honest value for that, and it is the same shape
 * `decisionsPendingFrom` already uses for the `Needs you:` count on the same
 * line — one report, two measurements, one discipline.
 *
 * @param {string} reportText
 * @returns {{verified: number, total: number, quarantined: number, failed: number}|null}
 */
export function fleetTallyFrom(reportText) {
  /* The line itself, anchored at both ends, and only ever one of them: the
   * header line echoes the claim's goal verbatim, and a goal that quotes a
   * tally used to BE the tally (see `fleetReportBodyLines`). */
  const lines = fleetReportBodyLines(reportText);
  if (!lines) return null;
  const hits = lines
    .map((l) => l.match(
      /^\s*(\d+)\/(\d+)\s+streams verified\s*·\s*(\d+)\s+quarantined\s*·\s*(\d+)\s+failed(?:\s*·\s*Needs you:\s*\d+)?\s*$/,
    ))
    .filter(Boolean);
  if (hits.length !== 1) return null;
  const m = hits[0];
  const [verified, total, quarantined, failed] = m.slice(1, 5).map(Number);
  if (![verified, total, quarantined, failed].every(Number.isFinite)) return null;
  return { verified, total, quarantined, failed };
}

/**
 * The close a fleet is entitled to (§21).
 *
 * The rule is ONE-WAY: this may downgrade a claimed pass, and may never upgrade
 * anything. A fleet that verified 3 of 5 streams closes `passed: false` no
 * matter what the runtime snapshot says about the last verdict it saw, because
 * "the mission completed" and "three fifths of the mission completed" are
 * different facts and only one of them is true. A tally that could not be read
 * is UNKNOWN: nulls travel, nothing is upgraded, and the summary says so rather
 * than letting a reader infer zero.
 *
 * @param {{tally: object|null, snapshot: object|null, outcome: object}} args
 */
export function fleetCloseOutcome({ tally, snapshot, outcome } = {}) {
  const runtimePassed = snapshot?.passed ?? outcome?.passed ?? false;
  const runtimeStatus = snapshot?.status ?? outcome?.status ?? "failed";
  const baseSummary = String(snapshot?.summary || outcome?.summary || "").trim();

  if (!tally) {
    return {
      // Unmeasured streams cannot certify a fleet. `false` here is not a claim
      // that it failed — `status` and the summary carry that — it is the refusal
      // to send a `passed` this machine did not measure.
      passed: false,
      status: runtimeStatus === "refused" ? "refused" : "failed",
      refused: outcome?.refused === true,
      complete: null,
      streams: { verified: null, total: null, quarantined: null, failed: null },
      summary: [
        baseSummary,
        "FLEET STREAM TALLY UNKNOWN — `stwin fleet report` printed no `N/M streams verified` line."
        + " Not zero, not complete: unmeasured.",
      ].filter(Boolean).join("\n"),
      downgraded: runtimePassed === true,
    };
  }

  const complete = tally.total > 0 && tally.verified === tally.total;
  const line = `FLEET ${tally.verified}/${tally.total} streams verified`
    + ` · ${tally.quarantined} quarantined · ${tally.failed} failed`;

  if (!complete) {
    return {
      passed: false,
      status: runtimeStatus === "refused" ? "refused" : "failed",
      refused: outcome?.refused === true,
      complete: false,
      streams: { ...tally },
      summary: [line, "A partial fleet is a partial fleet, not a success.", baseSummary]
        .filter(Boolean).join("\n"),
      downgraded: runtimePassed === true,
    };
  }

  return {
    passed: runtimePassed === true,
    status: runtimeStatus,
    refused: outcome?.refused === true,
    complete: true,
    streams: { ...tally },
    summary: [line, baseSummary].filter(Boolean).join("\n"),
    downgraded: false,
  };
}

/**
 * Run a claimed fleet end to end: plan, refuse or launch, close honestly.
 *
 * Returns the same shape `runMission` returns, so `watchOnceLocked`'s existing
 * post-run handling — release on a pre-launch phase, surface `blocked`, flush
 * pending cloud — applies without a second copy of it.
 *
 * Every collaborator is injectable for the same reason the decision bridge's
 * are: the only way to prove the pre-flight refuses BEFORE a launch is to hand
 * it a launcher that throws if it is ever called.
 */
export async function runClaimedFleet({
  repo,
  claimed,
  demo = false,
  executorUri,
  failover,
  home = homedir(),
  env = process.env,
  runFleetFn = runFleet,
  canRead = participantCanReadRepo,
  writeStreams = writeClaimedStreams,
  pushSteps = cloudSteps,
  close = cloudClose,
  saveState = saveCloudState,
  snapshotFn = stwinReportSnapshot,
  readEvents = readLocalEvents,
  archiveLedger = archiveTerminalLedger,
  ensureHooksFn = ensureHooks,
  machineId = null,
  tools = null,
  renewClaim = cloudClaim,
  renewEveryMs = FLEET_LEASE_RENEW_MS,
  signal = null,
} = {}) {
  const missionId = claimed?.mission_id || null;

  const plan = planClaimedFleet(claimed, { home, repo });
  if (!plan.fleet) {
    return { ok: false, phase: "fleet", error: "runClaimedFleet called for a mission that is not a fleet" };
  }
  if (!plan.ok) {
    return { ok: false, phase: plan.phase, error: plan.error, blocked: plan.blocked, mission_id: missionId };
  }

  /* BEFORE THE FIRST LAUNCH. Not after the first stream fails, and not after N
   * of them fail identically. */
  const reach = fleetIsolationPreflight(repo, { env, canRead });
  if (!reach.ok) {
    console.error(`\n  ✗ fleet refused — ${reach.error}`);
    return {
      ok: false,
      phase: "participant-isolation",
      error: reach.error,
      blocked: reach.blocked,
      participant_user: reach.user,
      mission_id: missionId,
    };
  }
  if (reach.warn) {
    console.error(`  ⚠ ${reach.warn} — continuing, and this is a guess, not a check`);
  }

  /* YESTERDAY'S EVIDENCE IS NOT TODAY'S SECOND MISSION.
   *
   * `stwin fleet init` refuses outright if `.stwin/events.jsonl` holds ANY
   * events (coordinator.js `fleetStart`). The single-mission path has cleared
   * that for a long time — `ensureStartedLocked` calls `archiveTerminalLedger`
   * first — but the fleet path never did, so a fleet claimed into a repo whose
   * last mission ended COMPLETED or ABANDONED died with
   *
   *   ✗ a mission already exists — fleet requires a clean .stwin
   *
   * and, because `init` releases the lease, watch re-claimed and re-refused it
   * once per cycle, forever. Measured on this machine against a real cloud
   * fleet, not reasoned about.
   *
   * It MOVES the directory to `<git-dir>/morning/archives/<phase>-<id>-<ts>`
   * and never deletes: that abandoned ledger is somebody's unreviewed work,
   * and `archiveTerminalLedger` refuses to touch anything still EXECUTING or
   * VERIFYING. Out of the working tree, because in it the next mission's code
   * graph and its diff read yesterday's evidence as their own context.
   *
   * It also has to happen BEFORE `beforeCount` is taken, or the watermark is
   * measured against the OLD mission's events and this fleet reports a
   * stranger's outcome as its own. */
  /* Stopped before anything was touched: nothing ran, nothing to archive. */
  if (signal?.aborted) {
    return { ok: false, phase: "abort", error: "fleet aborted (SIGINT/SIGTERM) before launch", mission_id: missionId, aborted: true };
  }

  const archived = archiveLedger(repo, snapshotFn(repo));
  if (archived.archived) {
    console.log(`  ⤓ archived a ${archived.phase} ledger — a finished mission is not a second one`);
    /* Archiving carries `.stwin/hooks/` away with the directory while
     * `.claude/settings.json` still names those paths, and the next launch
     * abandons with "hook would fail open". Reinstalling is not optional here;
     * it is the other half of the same move. */
    const hooks = ensureHooksFn(repo, failover || "claude-code");
    if (!hooks.ok) {
      return {
        ok: false,
        phase: "hooks",
        error: `hooks could not be reinstalled after archiving the previous ledger: ${hooks.error}`,
        blocked: {
          missing: "governed hooks in .stwin/hooks",
          why: "The previous ledger was archived and its hooks went with it, so this repo is no longer governed.",
          do: `Run \`stwin hooks install --claude --force\` in ${repo} and re-queue the fleet.`,
        },
        mission_id: missionId,
      };
    }
  }

  const streamsFile = writeStreams(repo, missionId || "claimed", plan);
  const beforeCount = readEvents(repo).length;

  console.log(`  ⛓ fleet — ${plan.streams.length} streams · concurrency ${plan.concurrency}`
    + ` (runtime cap ${MAX_WRITERS})`);

  /* THE LEASE IS HELD FOR AS LONG AS THE STREAMS RUN, NOT FOR 900 SECONDS.
   *
   * Same heartbeat, same rule as `runMission`: renew with the claim token on a
   * fixed cadence; a transport failure is retried on the next tick; a
   * definitive refusal (403/404/409 — another worker holds it, or the mission
   * is terminal) aborts the fleet, and nothing is pushed or closed with a
   * token that no longer holds anything. */
  let leaseLost = null;
  const runAbort = new AbortController();
  /* THE OPERATOR'S STOP REACHES THE STREAMS (2026-11-13). The only signal
   * `stwin fleet run` was given was this lease-loss controller, so a SIGTERM
   * to `morning watch` (launchd stop, systemd stop, uninstall, logout) aborted
   * the watch's controller and nothing listening to it: the fleet ran on, the
   * supervisor SIGKILLed everything 60s later, and the claim was never
   * released. Same forwarding as `runMission`'s `forwardAbort`
   * (test/a-claimed-fleet-stops-when-the-watch-is-stopped.test.js). */
  const forwardAbort = () => runAbort.abort();
  if (signal) signal.addEventListener("abort", forwardAbort, { once: true });
  let renewTimer = null;
  if (missionId && claimed?.claim_token) {
    renewTimer = setInterval(async () => {
      if (leaseLost) return;
      try {
        const renew = await renewClaim({
          missionId,
          repo: resolveRepoIdentity(repo),
          claimToken: claimed.claim_token,
          ...(machineId ? { machineId } : {}),
          ...(tools ? { tools } : {}),
        });
        if (isDefinitiveClaimLoss(renew)) {
          leaseLost = renew.error || "claim lease lost";
          runAbort.abort();
        }
      } catch {
        /* transient — the next tick retries, the lease is still ours */
      }
    }, renewEveryMs);
  }

  /* `cloud: false`. The mission already exists and this machine already holds
   * its lease; letting `runFleet` call `cloudStart` would mint a SECOND mission
   * for the same work and close that one instead. The close below is bound to
   * the claim. */
  let out;
  try {
    out = await runFleetFn({
      repo,
      streamsFile,
      goal: plan.parent.goal || claimed?.goal,
      doneWhen: plan.parent.doneWhen,
      cloud: false,
      failover: failover || "script",
      concurrency: plan.concurrency,
      demo,
      signal: runAbort.signal,
    });
  } finally {
    if (renewTimer) clearInterval(renewTimer);
    signal?.removeEventListener?.("abort", forwardAbort);
  }

  /* The cloud gave the fleet to someone else while it ran. `watch` reads
   * `lease_lost` and abandons the local claim without a release (our token
   * would be refused). A loss the operator's own stop coincided with is the
   * stop's, as in `runMission`. */
  if (leaseLost && !signal?.aborted) {
    console.error(`  ☁ claim lease lost mid-run — fleet stopped: ${leaseLost}`);
    return {
      ok: false,
      phase: "lease-lost",
      error: `claim lease lost mid-run: ${leaseLost}`,
      exit: out?.exit ?? 130,
      report: out?.report || "",
      mission_id: missionId,
      lease_lost: true,
      lease_lost_when: "mid-run",
    };
  }

  /* The operator stopped the watch. Nothing is pushed or closed: the streams
   * were cut off mid-flight, so there is no fleet verdict to send, and
   * `watchOnceLocked` releases the claim on `aborted` so the mission goes back
   * to the queue instead of sitting Working until its TTL. */
  if (signal?.aborted) {
    console.error("  ⏹ fleet stopped (SIGINT/SIGTERM) — releasing the claim, nothing closed");
    return {
      ok: false,
      phase: "abort",
      error: "fleet aborted (SIGINT/SIGTERM)",
      exit: out?.exit ?? 130,
      report: out?.report || "",
      mission_id: missionId,
      aborted: true,
    };
  }

  /* The fleet never started — `stwin fleet init` refused the manifest, or the
   * runtime's own isolation gate stopped it. Nothing ran, so there is nothing to
   * close: hand the lease back with the phase watch.js already releases on,
   * rather than writing a FAILED verdict for work that was never attempted. */
  if (!out?.ok && (out?.phase === "init" || out?.phase === "participant-isolation")) {
    return {
      ok: false,
      phase: out.phase,
      error: out.error,
      report: out.report || "",
      mission_id: missionId,
      ...(out.participant_user ? { participant_user: out.participant_user } : {}),
    };
  }

  const reportText = out?.report || "";
  const tally = fleetTallyFrom(reportText);

  if (!missionId) {
    return { ...out, phase: out?.ok ? "COMPLETE" : (out?.phase || "FAILED"), fleet: { tally } };
  }

  const events = readEvents(repo);
  const steps = eventsToSteps(events, beforeCount).map((s) => ({
    ...s,
    payload: { ...(s.payload || {}), fleet: true },
  }));

  const snapshot = snapshotFn(repo);
  const verdict = fleetCloseOutcome({ tally, snapshot, outcome: inferOutcome(events) });
  if (verdict.downgraded) {
    console.error("  ⚠ the runtime reported a pass, the fleet did not finish — closing as a partial fleet");
  }
  // Same discipline, same line of the same report: null means unmeasured.
  const decisionsPending = decisionsPendingFrom({ ok: reportText.trim().length > 0, stdout: reportText });

  /* The close body is built once, because it is sent once and, if it does not
   * land, recorded once: a fleet has no single-mission verdict to regrade, so
   * the retry must re-send THIS body (the fleet tally's verdict), never let
   * `syncToCloud` regrade the repo's ledger through `stwin report` (debt S1).
   * It is built BEFORE the step push, because a push that fails records it
   * too: the retry of a `steps`-phase fleet pushes what did not land and then
   * closes with this body (debt S1 remainder). The streams have already run,
   * so nothing the push does can change the verdict. */
  const closeBody = {
    passed: verdict.passed,
    refused: verdict.refused || undefined,
    status: verdict.status,
    summary: verdict.summary.slice(0, 4000),
    runtime_snapshot: {
      ...(snapshot || {}),
      fleet: true,
      fleet_streams: verdict.streams,
      fleet_complete: verdict.complete,
      decisions_pending: decisionsPending,
    },
    executor: executorUri,
  };
  for (let i = 0; i < steps.length; i += 20) {
    /* `cloudPost` rethrows every transport error that is not a timeout. Thrown
     * out of here, watch.js would release a fleet that already ran as "run
     * crashed" and queue it to run again — so a throw is a failed push. */
    const pushed = await Promise.resolve()
      .then(() => pushSteps(missionId, steps.slice(i, i + 20), { claimToken: claimed?.claim_token }))
      .catch((e) => ({ ok: false, error: String(e?.message || e) }));
    if (!pushed?.ok) {
      /* Fail soft for the machine: the streams ran, their branches exist, and a
       * sync that did not land is recorded as pending rather than thrown away. */
      console.error(`  ☁ fleet step sync failed: ${pushed?.error || "unknown"}`);
      /* `saveState` replaces the whole claim file, so this record carries
       * everything the retry needs (debt S1 remainder): the claim token, the
       * steps that did not land, and the fleet's close body. Without them the
       * retry fell through to `syncToCloud`, tokenless and graded by `stwin
       * report`, and the plane refused it with "claim_token required". Now
       * `flushPendingCloud` sends it to `retryRecordedClose`, which pushes
       * `pending_steps` first and closes with `pending_close` after. */
      saveState(repo, {
        mission_id: missionId,
        goal: plan.parent.goal || claimed?.goal,
        before_count: beforeCount,
        executor: executorUri,
        fleet: true,
        closed: false,
        ...(claimed?.claim_token ? { claim_token: claimed.claim_token } : {}),
        pending_steps: steps.slice(i),
        pending_close: { mission_id: missionId, ...closeBody },
        pending_error: pushed?.error || "fleet step sync failed",
        pending_phase: "steps",
        updated_at: new Date().toISOString(),
      });
      return {
        ok: false,
        phase: "cloud",
        error: pushed?.error || "fleet step sync failed",
        report: reportText,
        exit: out?.exit,
        mission_id: missionId,
        fleet: { tally },
      };
    }
  }

  const closed = await Promise.resolve().then(() => close(missionId, {
    ...closeBody,
    claimToken: claimed?.claim_token,
  })).catch((e) => ({ ok: false, error: String(e?.message || e) })); // same reason as the step push above

  /* `saveState` replaces the whole claim file. A close that did not land keeps
   * what its retry needs, exactly as a scan's does (audit F72): the claim token
   * (without it the retry can only 403, every watch cycle) and the close body
   * `flushPendingCloud` re-sends through `retryRecordedClose`. */
  saveState(repo, {
    mission_id: missionId,
    goal: plan.parent.goal || claimed?.goal,
    before_count: beforeCount,
    last_synced_index: events.length,
    executor: executorUri,
    fleet: true,
    closed: Boolean(closed?.ok),
    ...(closed?.ok
      ? { status: closed.status, closed_at: new Date().toISOString() }
      : {
          ...(claimed?.claim_token ? { claim_token: claimed.claim_token } : {}),
          pending_close: { mission_id: missionId, ...closeBody },
          pending_error: closed?.error || "fleet close failed",
          pending_phase: "close",
          updated_at: new Date().toISOString(),
        }),
  });
  if (!closed?.ok) {
    console.error(`  ☁ fleet close failed: ${closed?.error || "unknown"}`);
    console.error(`  ☁ retry: morning report will resume mission ${missionId}`);
  }

  return {
    ok: Boolean(out?.ok) && verdict.complete === true,
    phase: verdict.complete === true ? "COMPLETE" : "FAILED",
    error: out?.error,
    exit: out?.exit,
    report: reportText,
    mission_id: missionId,
    fleet: { tally, complete: verdict.complete, passed: verdict.passed },
    cloud: closed,
  };
}

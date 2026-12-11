// Parse a streams definition file (JSON or minimal YAML subset).
// Zero dependencies — stwin does not ship a YAML parser.

import { readFileSync } from "node:fs";
import { posix } from "node:path";

/**
 * A STREAM IS A MISSION, AND IT GETS A MISSION'S POLICY.
 *
 * This used to grant `file.write` and nothing else — no reads, no tests, no
 * commits — while `src/init.js` gives a single mission the full routine set.
 * Everything unlisted falls to `REQUIRE_APPROVAL`, the Twin abstains under R1
 * (`never-irreversible`), and the effect goes to a human.
 *
 * Measured on the first cloud-enqueued fleet to reach two live workers
 * (2026-08-17): both streams stalled inside a minute — alpha on 1 open
 * decision, beta on 2, `waiting up to 3600s` — for reading a directory and for
 * committing to their own stream branch. With concurrency 2 that is a human
 * woken twice per fleet before any work happens, and it scales with the number
 * of streams. A worker that cannot read is not isolated, it is disabled.
 *
 * The DENY rules are carried over too. Granting less than a mission while ALSO
 * protecting less than one is the worst of both: the narrow ALLOW never stopped
 * a force-push, it only stopped `git status`.
 *
 * `shell.run` is deliberately absent, here and in `init.js`. It is opaque
 * (`src/effects.js` — the adapter table classes it IRREVERSIBLE and the runtime
 * refuses to read reversibility off the effect), so it always reaches a human.
 * That is the line: a stream may read, test and commit on its own branch
 * unattended; it may not run an arbitrary shell command unattended. Widening
 * THAT to make a fleet run would sell the only thing this runtime is for.
 */
const POLICY_DEFAULT = {
  defaults: { unclassified: "REQUIRE_APPROVAL" },
  rules: [
    // `vcs.push` joins the list with `init.js` on 2026-09-17: a stream works on
    // its own branch and the hook names a push only for a non-default branch
    // with no force (hooks/lib.mjs `classifyGitPush`), so this is "a stream may
    // publish its own branch", not "a stream may push".
    { id: "routine-development", decision: "ALLOW",
      when: { kind: { in: ["file.read", "file.write", "test.run", "build.run", "vcs.commit", "vcs.branch", "vcs.push", "pkg.install"] } } },
    { id: "no-force-push", decision: "DENY",
      when: { kind: { eq: "vcs.push" }, "target.force": { eq: true } },
      reason: "force-push rewrites history other people depend on" },
    { id: "no-production-delete", decision: "DENY",
      when: { kind: { glob: "*.delete" }, "target.env": { eq: "production" } },
      reason: "irreversible data loss in production" },
  ],
};

/**
 * @param {string} raw
 * @returns {object}
 */
export function parseStreamsContent(raw) {
  const trimmed = raw.trim();
  if (!trimmed) throw new StreamsInvalid("streams file is empty");
  if (trimmed.startsWith("{")) {
    try { return JSON.parse(trimmed); }
    catch (err) { throw new StreamsInvalid(`invalid JSON: ${err.message}`); }
  }
  return parseMinimalYaml(trimmed);
}

/**
 * @param {string} path
 */
export function loadStreamsFile(path) {
  return parseStreamsContent(readFileSync(path, "utf8"));
}

/** Minimal YAML for the fleet fixture shape only. */
function parseMinimalYaml(text) {
  const lines = text.split("\n");
  const root = {};
  let section = root;
  let sectionKey = null;
  let listKey = null;
  let currentItem = null;

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;

    const itemMatch = line.match(/^(\s*)-\s+(\w+):\s*(.*)$/);
    if (itemMatch && listKey) {
      currentItem = {};
      currentItem[itemMatch[2]] = unquote(itemMatch[3]);
      section[listKey].push(currentItem);
      continue;
    }

    const kvMatch = line.match(/^(\s*)(\w+):\s*(.*)$/);
    if (!kvMatch) continue;

    const indent = kvMatch[1].length;
    const key = kvMatch[2];
    const val = kvMatch[3].trim();

    if (indent === 0) {
      section = root;
      sectionKey = key;
      listKey = null;
      if (val === "") {
        root[key] = {};
        section = root[key];
      } else {
        root[key] = unquote(val);
      }
      continue;
    }

    if (indent === 2 && sectionKey === "streams" && key === undefined) {
      // handled by item match
    }

    if (val === "" && key === "streams") {
      root.streams = [];
      listKey = "streams";
      section = root;
      continue;
    }

    if (listKey === "streams" && currentItem && indent >= 4) {
      currentItem[key] = unquote(val);
    } else if (indent === 2) {
      if (!root[sectionKey]) root[sectionKey] = {};
      root[sectionKey][key] = unquote(val);
    }
  }

  if (!Array.isArray(root.streams) || !root.streams.length) {
    throw new StreamsInvalid("streams file must define a non-empty streams array");
  }
  return root;
}

function unquote(s) {
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

export class StreamsInvalid extends Error {
  constructor(msg) {
    super(msg);
    this.name = "StreamsInvalid";
  }
}

/**
 * What a stream id is allowed to be.
 *
 * Deliberately narrower than "a string": letters, digits, dot, underscore,
 * hyphen. It has to be, because this string is not data — it is spent, unquoted,
 * as two different kinds of name:
 *
 *   join(fleetDir, "worktrees", stream_key)   a path segment
 *   `fleet/${fleetId}/${stream_key}`          a git branch name
 *
 * `$` in a JavaScript RegExp matches the end of INPUT, not the end of a line
 * (no `m` flag here), so `"alpha\n"` is refused by this pattern and not by the
 * Perl/Python reading of it. That is load-bearing: a trailing newline in a
 * branch name is the shape that smuggles a second argument past a naive caller,
 * and the test beside this file pins it.
 */
const PLAIN_STREAM_ID = /^[A-Za-z0-9._-]+$/;

/**
 * A STREAM ID ARRIVES OFF THE WIRE AND WAS NEVER POLICED.
 *
 * `validateStreams` checked `path_prefix` and `done_when` and took `id` on
 * trust, and a fleet claim from the control plane carries
 * `streams:[{id, goal, path_prefix, done_when}]`. Reproduced end to end with
 * `id: "../../.."`: after `stwin fleet init` and `fleet run`, the MAIN
 * repository's contract.json carried the stream's outcomes, `.claude/
 * settings.json` was installed in the main repo, the live agent ran in the
 * operator's real checkout on the current branch, and
 * `.stwin/fleet/worktrees/` was empty. The isolation the whole fleet design
 * rests on was not breached — it was never built.
 *
 * TWO CHECKS, NOT ONE, and the second is not redundant. `PLAIN_STREAM_ID`
 * ADMITS `.` and `..` — they are made entirely of characters this pattern
 * allows — so a regex alone reads as a guard while passing the two ids that do
 * the damage. That is R11's shape exactly, in the guard written against it, and
 * it is why they are separate lines with separate reasons rather than one
 * cleverer pattern.
 *
 * This is the wire-facing half. `ensureStreamWorktree` carries its own
 * containment guard over the resolved path, at the layer the escape actually
 * happens (R6): this one can be bypassed by any caller that does not route
 * through `validateStreams`, and that one cannot.
 *
 * @param {unknown} id
 * @param {number} i  index in the streams array, for a message that locates it
 */
function assertPlainStreamId(id, i) {
  const shown = JSON.stringify(typeof id === "string" ? id : String(id));
  const refuse = (why) => {
    throw new StreamsInvalid(
      `stream[${i}] id ${shown} is not a plain identifier — ${why}. ` +
      `A stream id becomes a directory name under .stwin/fleet/worktrees/ and a ` +
      `git branch name (fleet/<fleet_id>/<id>), so it must match ` +
      `${PLAIN_STREAM_ID} and may not be "." or ".." or start with "-". ` +
      `Rename the stream in the streams file.`,
    );
  };

  if (typeof id !== "string") refuse("it is not a string");
  if (!PLAIN_STREAM_ID.test(id)) {
    refuse(
      "it contains something other than letters, digits, '.', '_' and '-' " +
      "(a '/', a '\\', a newline, a space or a NUL are all path or ref syntax)",
    );
  }
  // The two the pattern above lets through. `..` is the measured escape; `.`
  // resolves to the worktrees root itself, which `git rev-parse
  // --is-inside-work-tree` is just as happy to confirm.
  if (id === "." || id === "..") refuse(`"${id}" is a directory that already exists, not a name`);
  // Not a path problem: `git branch -x` and `git worktree add -x` read a leading
  // hyphen as an option. `join()` would keep it inside the worktrees root and
  // the containment guard would pass it.
  if (id.startsWith("-")) refuse("a leading '-' is read by git as an option, not a name");
}

/**
 * Validate stream definitions and path-prefix isolation.
 * @param {object} doc
 * @returns {{ parent: object, streams: object[] }}
 */
export function validateStreams(doc) {
  const streams = doc.streams || [];
  if (!streams.length) throw new StreamsInvalid("at least one stream is required");

  const normalized = streams.map((s, i) => {
    const stream_key = s.id || s.stream_key;
    if (!stream_key) throw new StreamsInvalid(`stream[${i}] missing id`);
    assertPlainStreamId(stream_key, i);
    if (!s.goal) throw new StreamsInvalid(`stream ${stream_key} missing goal`);
    if (!s.path_prefix) throw new StreamsInvalid(`stream ${stream_key} missing path_prefix`);
    if (!s.done_when && !s.stream_done_when) {
      throw new StreamsInvalid(`stream ${stream_key} missing done_when`);
    }
    assertPrefixInsideTheRepository(s.path_prefix, stream_key);
    return {
      stream_key,
      goal: s.goal,
      path_prefix: normalizePrefix(s.path_prefix),
      done_when: s.done_when || s.stream_done_when,
      worker: s.worker || null,
    };
  });

  for (let i = 0; i < normalized.length; i++) {
    for (let j = i + 1; j < normalized.length; j++) {
      if (prefixesOverlap(normalized[i].path_prefix, normalized[j].path_prefix)) {
        /* THE ONE WAY OUT, AND ONLY THE ONE THAT EXISTS.
         *
         * This refusal used to end `declare shared_paths or use disjoint
         * prefixes`. `shared_paths` was read by nothing: grepped across the
         * whole tree on 2026-09-18, this line was its ONLY occurrence — no
         * parser, no validator, no fixture, no doc. A founder whose two streams
         * want the same directory reads the first half of the sentence, adds
         * `shared_paths:` to their streams file, re-runs, and meets this identical
         * refusal, having done exactly what it told them.
         *
         * An instruction naming a key the runtime does not read is the same
         * defect as an instruction naming a command the shell cannot find, and
         * it costs a person the same round trip. So the phantom is gone and the
         * refusal says what the runtime actually enforces, and why it cannot
         * simply be relaxed: two streams sharing a prefix is not a policy knob
         * here, it is the thing the whole design rests on.
         */
        throw new StreamsInvalid(
          `path_prefix overlap: ${normalized[i].stream_key} (${normalized[i].path_prefix}) ` +
          `and ${normalized[j].stream_key} (${normalized[j].path_prefix}) — ` +
          (literalOverlap(normalized[i].path_prefix, normalized[j].path_prefix) ? "" :
            `spelled differently, they are one directory on a case- or normalisation-` +
            `insensitive filesystem (the default macOS volume) — `) +
          `give each stream a prefix that is not the other and not inside it. ` +
          `A nested prefix is an overlap: promotion is \`git checkout <branch> -- <prefix>\` ` +
          `(src/fleet/worktree.js promoteStreamPathPrefix), so the inner stream's files ` +
          `would be overwritten by the outer stream's branch. If the work genuinely ` +
          `cannot be split, run it as ONE stream — there is no setting that lets two ` +
          `share a prefix.`,
        );
      }
    }
  }

  return {
    parent: {
      goal: doc.parent?.goal || doc.goal || null,
      done_when: doc.parent?.done_when || doc.done_when || null,
    },
    streams: normalized,
    policy: doc.policy || POLICY_DEFAULT,
  };
}

function normalizePrefix(p) {
  return p.replace(/\/+$/, "");
}

/**
 * The name a case-insensitive, normalisation-insensitive filesystem resolves a
 * path segment to — or a superset of it, because it is only ever used to
 * REFUSE.
 *
 * THE DEFECT THIS EXISTS FOR. `prefixesOverlap` and leases.js `pathsConflict`
 * were plain string compares. Reproduced 2026-09-25: `validateStreams` accepted
 * `src` beside `SRC`, `src` beside `Src/lib`, and a `.STWIN/x` prefix. On the
 * default macOS volume (case-insensitive APFS, `core.ignorecase=true`) `src` and
 * `SRC` are one directory, so two streams were given one directory and each
 * promote (`git checkout <branch> -- src` / `-- SRC`, worktree.js
 * `promoteStreamPathPrefix`) overwrites the other's work — the disjointness the
 * whole fleet design rests on, proved by a check that could not see it.
 *
 * The fold is morning's `foldSegment` (lib/fleet-claim.js, commits 622e58b and
 * e4771ad), kept identical so the claim and the runtime agree on what "the same
 * directory" means:
 *
 *   NFKC           — composed and decomposed forms, and compatibility forms
 *                    (U+017F LONG S, U+212A KELVIN SIGN) fold to plain ASCII
 *   Default_Ignorable_Code_Point stripped — the zero-width characters HFS+
 *                    ignores (git's `core.protectHFS` idea)
 *   upper→lower    — case, including characters `toLowerCase` alone misses
 *   trailing dots and spaces stripped — a name some filesystems drop
 *
 * The spelling handed downstream is NOT rewritten: on a case-SENSITIVE volume
 * `Docs` and `docs` are two directories, and promoting one as the other would
 * promote a path the stream never wrote. Folding only makes a case-sensitive
 * volume lose a fleet it could have run — never the other way round.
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

/** `p` with dot-segments, a leading `./` and trailing slashes resolved, as git would read it. */
function repoRelPrefix(p) {
  return posix.normalize(String(p ?? "").replace(/\\/g, "/")).replace(/^(\.\/)+/, "").replace(/\/+$/, "");
}

/**
 * The comparison key for a path prefix: every segment folded. `""` means the
 * repository root (`.`), which contains every other prefix. Only for comparing;
 * never a path to write to.
 */
export function foldedPrefix(p) {
  const rel = repoRelPrefix(p);
  if (rel === "." || rel === "") return "";
  return rel.split("/").map(foldSegment).join("/");
}

/** The runtime's own directories. A stream writing either grades itself. */
const RUNTIME_DIRS = [".stwin", ".claude"];

/**
 * A `path_prefix` must name a directory inside the repository that is not the
 * runtime's own, under ANY spelling the filesystem would open as that directory.
 *
 * `.STWIN/x` was accepted: on case-insensitive APFS it is `.stwin/x`, and the
 * promote step writes the stream's committed files over the manifest, the ledger
 * and the leases the stream is graded against. worktree.js `promotionRefusal`
 * refuses it again at promote time (R6: the layer where the write happens); this
 * is the front door, where a founder is told before anything has run.
 */
function assertPrefixInsideTheRepository(raw, stream_key) {
  const shown = JSON.stringify(String(raw));
  const rel = repoRelPrefix(raw);
  const refuse = (why) => {
    throw new StreamsInvalid(
      `stream ${stream_key} path_prefix ${shown} ${why}. ` +
      `Give the stream a directory of its own inside the repository, outside ` +
      `${RUNTIME_DIRS.map((d) => `${d}/`).join(" and ")} and .git/, in any letter case.`,
    );
  };
  if (rel === "." || rel === "" || rel === ".." || rel.startsWith("../") || posix.isAbsolute(rel)) {
    refuse(`is not a directory inside the repository (it normalises to ${JSON.stringify(rel)})`);
  }
  const segs = rel.split("/").map(foldSegment);
  if (RUNTIME_DIRS.includes(segs[0])) {
    refuse(`is inside ${segs[0]}/ on a case- or normalisation-insensitive filesystem — ` +
      `the runtime's own directory, which a stream may not write`);
  }
  if (segs.includes(".git")) refuse("is inside a .git directory");
}

/** The overlap as typed — only used to say WHY two prefixes were refused. */
function literalOverlap(a, b) {
  return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}

/**
 * Two prefixes overlap if one is a path-prefix of the other (write conflict) —
 * compared as the filesystem would open them, not as they were typed. See
 * `foldSegment` for the measured defect.
 */
export function prefixesOverlap(a, b) {
  const fa = foldedPrefix(a);
  const fb = foldedPrefix(b);
  if (fa === "" || fb === "" || fa === fb) return true;
  const sep = "/";
  return fa.startsWith(fb + sep) || fb.startsWith(fa + sep);
}

/**
 * Build a stream-local contract from done_when command.
 *
 * Two outcomes, and the composition is the point.
 *
 * The wire may only ever choose a verifier *name* — `npm-test`, `pytest`,
 * `proof-note`. A string that arrived over the network never becomes a command
 * and never becomes a path (G-4). So `done_when` names a whole-repo verifier,
 * and against a healthy repo every whole-repo verifier is already true at
 * `start`: the mission is correctly refused as misspecified, and a fleet
 * enqueued from the cloud can never run. The other half of the same defect is
 * that a repo-wide `npm test` would happily grade a stream restricted to its
 * own `path_prefix` — a stream that did nothing at all would still verify.
 *
 * `stream-touched` closes both. The path is not taken from the wire; it is the
 * stream's own `path_prefix`, already validated and proven disjoint by
 * `validateStreams`. Composed, the contract is false-now by construction — at
 * `start`, baseRev *is* HEAD, so nothing has changed under the prefix — and
 * true-after only if this stream wrote inside its own lane.
 *
 * `pathPrefix` is required. A caller that omits it gets a refusal, not a
 * one-outcome contract that quietly reverts to the defect above: a check that
 * ceases to exist is worse than a check that fails.
 *
 * @param {string} doneWhen
 * @param {string} pathPrefix  the stream's validated `path_prefix`
 */
export function streamContract(doneWhen, pathPrefix) {
  if (!pathPrefix) {
    throw new StreamsInvalid(
      "streamContract requires the stream's path_prefix — without it the contract " +
      "is already satisfied at start and grades work the stream never did; " +
      "pass stream.path_prefix as the second argument",
    );
  }
  return {
    version: 1,
    constraints: [],
    invariants: [],
    outcomes: [
      { id: "stream-touched", assert: "changes_under", paths: [pathPrefix] },
      { id: "stream-ok", run: doneWhen, expect: { exit: 0 } },
    ],
    independence: "required",
    maxRepairs: 2,
  };
}

/**
 * Build parent fleet contract checking all stream artifacts.
 * @param {string} doneWhen
 */
export function parentContract(doneWhen) {
  return {
    version: 1,
    constraints: [],
    invariants: [],
    outcomes: [{ id: "fleet-ok", run: doneWhen, expect: { exit: 0 } }],
    independence: "required",
    maxRepairs: 1,
  };
}

/**
 * Fleet streams — ONE answer, shared by the two functions that need it.
 *
 * `workspace.start_fleet_mission` enqueues a fleet; `report.claim` hands it to a
 * worker. If each wrote its own idea of "is this a legal fleet", the cloud could
 * accept a shape the claim path cannot describe, and the founder would find that
 * out from a half-run fleet at 3am. So the rules live here and both import them.
 *
 * WHAT THIS FILE IS NOT. Nothing here decides or verifies (§21). It refuses
 * shapes the runtime provably cannot run, stores what the operator asked for,
 * and hands it back verbatim. Whether a stream PASSED is answered on the machine
 * by `stwin`, never here.
 *
 * The two hard numbers come from the runtime, measured — not chosen:
 *   · FLEET_MIN_STREAMS = 2 — one stream is `start_machine_mission`, and a fleet
 *     of one is a worktree, a branch and an integration merge bought for nothing.
 *   · FLEET_MAX_STREAMS = 2 — `stwin/src/fleet/leases.js` sets MAX_WRITERS = 2
 *     and `fleetRun` clamps `--concurrency` with `Math.min(..., 2)`
 *     (`stwin/src/fleet/coordinator.js`), which the CLI help states as "(1–2)".
 *     The cloud does not enqueue more parallelism than the runtime can hold.
 *
 * The path_prefix rule is PORTED, not re-invented: `prefixesOverlap` and
 * `prefixNotInsideRepository` below are the same rules as
 * `stwin/src/fleet/parse-streams.js` (case- and dot-segment folding since
 * 2026-09-25; ported here 2026-09-29, audit F55). Two streams whose
 * write scopes overlap are two agents editing one file in two worktrees, and the
 * integration merge is where that is discovered. A drift test in
 * `supabase/test/fleet-queue.test.mjs` holds the two copies together.
 */
import { leaseRulesAllowClaim } from "./claim.ts";
import { firstUnstorable, sliceChars } from "./char-length.ts";
import { FLEET_QUEUE_KIND, MACHINE_QUEUE_KIND } from "./mission-kinds.ts";
import { DONE_WHEN_VERIFIER_NAMES, doneWhenGate } from "./done-when.ts";

/**
 * A fleet mission is its OWN kind.
 *
 * `machine_queue` means "one goal, one worker, one branch". A worker that reads
 * a fleet as a machine_queue job would run the parent goal as a single stream
 * and report a result nobody asked for. `isClaimableByMachine` in claim.ts
 * matches on kind, so an older worker cannot see this one at all — which is the
 * whole point of the name being different.
 */
/* Re-exported, not re-declared — the literal lives in mission-kinds.ts with the
 * other two, and every caller that imported it from here still can. */
export { FLEET_QUEUE_KIND };

/** stwin write-lease MAX_WRITERS — the ceiling the runtime actually supports. */
export const FLEET_MAX_STREAMS = 2;
/** Below this it is not a fleet; the ordinary enqueue path is the right door. */
export const FLEET_MIN_STREAMS = 2;

/** Longest text we store per field — the mission row's own limits, not new ones. */
const MAX_GOAL = 2000;
const MAX_KEY = 64;
const MAX_PREFIX = 400;

export type FleetStream = {
  stream_key: string;
  goal: string;
  path_prefix: string;
  done_when: string;
};

export type FleetStreamsOk = { ok: true; streams: FleetStream[] };

export type FleetStreamsRefusal = {
  ok: false;
  status: number;
  reason: string;
  error: string;
  accepted?: readonly string[];
  blocked: { missing: string; why: string; do: string };
};

export type FleetStreamsResult = FleetStreamsOk | FleetStreamsRefusal;

/** Trailing slashes are noise, not scope. Same normalisation as parse-streams.js. */
export function normalizePrefix(p: unknown): string {
  return String(p ?? "").trim().replace(/\/+$/, "");
}

/**
 * The name a case- and normalisation-insensitive filesystem opens a segment
 * as. PORT of `foldSegment` in stwin/src/fleet/parse-streams.js — keep
 * identical. Only ever used to REFUSE; the stored spelling is not rewritten.
 */
function foldSegment(seg: string): string {
  return String(seg)
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toUpperCase()
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[. ]+$/u, "");
}

/** node's `posix.normalize`, for the two things it is used for here. */
function posixNormalize(p: string): string {
  if (p === "") return ".";
  const absolute = p.startsWith("/");
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length && out[out.length - 1] !== "..") out.pop();
      else if (!absolute) out.push("..");
      continue;
    }
    out.push(seg);
  }
  const joined = out.join("/");
  if (absolute) return "/" + joined;
  return joined || ".";
}

/** PORT of `repoRelPrefix` in stwin/src/fleet/parse-streams.js: `p` as git would read it. */
function repoRelPrefix(p: unknown): string {
  return posixNormalize(String(p ?? "").replace(/\\/g, "/")).replace(/^(\.\/)+/, "").replace(/\/+$/, "");
}

/** PORT of `foldedPrefix`: every segment folded; "" is the repository root. */
export function foldedPrefix(p: unknown): string {
  const rel = repoRelPrefix(p);
  if (rel === "." || rel === "") return "";
  return rel.split("/").map(foldSegment).join("/");
}

/** The runtime's own directories. A stream writing either grades itself. */
const RUNTIME_DIRS = [".stwin", ".claude"];

/**
 * Why `raw` is not a directory inside the repository a stream may write, or
 * "" if it is. PORT of `assertPrefixInsideTheRepository` in
 * stwin/src/fleet/parse-streams.js — the same four refusals, returned rather
 * than thrown.
 */
export function prefixNotInsideRepository(raw: unknown): string {
  const rel = repoRelPrefix(raw);
  if (rel === "." || rel === "" || rel === ".." || rel.startsWith("../") || rel.startsWith("/")) {
    return `is not a directory inside the repository (it normalises to ${JSON.stringify(rel)})`;
  }
  const segs = rel.split("/").map(foldSegment);
  if (RUNTIME_DIRS.includes(segs[0])) {
    return `is inside ${segs[0]}/ on a case- or normalisation-insensitive filesystem — `
      + "the runtime's own directory, which a stream may not write";
  }
  if (segs.includes(".git")) return "is inside a .git directory";
  return "";
}

/**
 * Two prefixes overlap if one is a path-prefix of the other (write conflict) —
 * compared as the filesystem would open them, not as typed.
 * PORT of stwin/src/fleet/parse-streams.js `prefixesOverlap` — keep identical.
 */
export function prefixesOverlap(a: string, b: string): boolean {
  const fa = foldedPrefix(a);
  const fb = foldedPrefix(b);
  if (fa === "" || fb === "" || fa === fb) return true;
  const sep = "/";
  return fa.startsWith(fb + sep) || fb.startsWith(fa + sep);
}

/**
 * Why `key` is not a plain stream id, or "" if it is.
 *
 * PORT of `assertPlainStreamId` in stwin/src/fleet/parse-streams.js — keep the
 * three checks identical, and in the same three pieces. The machine refuses
 * these ids; before 2026-09-25 this side refused only the first, so `..`, `.`
 * and `-x` were queued, a claim and a lease were spent on them, and the worker
 * refused the fleet afterwards. The pattern alone ADMITS `.` and `..` — they are
 * made entirely of characters it allows — which is why the second check is its
 * own line and not a cleverer regex. A drift test in
 * supabase/test/fleet-queue.test.mjs runs one corpus through both copies.
 */
export function streamKeyNotPlain(key: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(key)) {
    return "it contains something other than letters, digits, '.', '_' and '-'";
  }
  if (key === "." || key === "..") return `"${key}" is a directory that already exists, not a name`;
  if (key.startsWith("-")) return "a leading '-' is read by git as an option, not a name";
  return "";
}

function refuse(
  reason: string,
  error: string,
  blocked: { missing: string; why: string; do: string },
  extra: Record<string, unknown> = {},
): FleetStreamsRefusal {
  return { ok: false, status: 400, reason, error, blocked, ...extra };
}

/**
 * Validate the streams of a fleet enqueue. Refuses BY NAME, before any write.
 *
 * Order is deliberate: the cheap structural refusals come first, so an operator
 * who sent one stream is told that, rather than being told which verifier names
 * exist for a fleet that was never going to run.
 */
export function validateFleetStreams(raw: unknown): FleetStreamsResult {
  const list = Array.isArray(raw) ? raw : null;
  if (!list) {
    return refuse(
      "streams_missing",
      "streams must be an array of stream definitions",
      {
        missing: "a streams array",
        why: "A fleet is defined by its streams; there is nothing here to run.",
        do: `Send streams: [{ stream_key, goal, path_prefix, done_when }, …] — `
          + `${FLEET_MIN_STREAMS} to ${FLEET_MAX_STREAMS} of them.`,
      },
    );
  }

  if (list.length < FLEET_MIN_STREAMS) {
    return refuse(
      "not_a_fleet",
      `a fleet needs at least ${FLEET_MIN_STREAMS} streams — got ${list.length}`,
      {
        missing: `a ${FLEET_MIN_STREAMS}nd stream`,
        why: "One stream is not a fleet. It would pay for a worktree, a branch and "
          + "an integration merge to run exactly what the ordinary queue runs.",
        do: "Call start_machine_mission for a single goal, or send "
          + `${FLEET_MIN_STREAMS} streams with disjoint path_prefix values.`,
      },
    );
  }

  if (list.length > FLEET_MAX_STREAMS) {
    return refuse(
      "too_many_streams",
      `a fleet may declare at most ${FLEET_MAX_STREAMS} streams — got ${list.length}`,
      {
        missing: `a fleet of ${FLEET_MAX_STREAMS} streams or fewer`,
        why: `The runtime holds ${FLEET_MAX_STREAMS} write leases (stwin MAX_WRITERS) and `
          + `clamps --concurrency to ${FLEET_MAX_STREAMS}. Queueing more parallelism than the `
          + "machine can hold does not make it run wider; it makes the queue lie about it.",
        do: `Send at most ${FLEET_MAX_STREAMS} streams, and enqueue the rest as a second fleet `
          + "once the first one has closed.",
      },
    );
  }

  const streams: FleetStream[] = [];
  for (let i = 0; i < list.length; i++) {
    const s = (list[i] && typeof list[i] === "object" ? list[i] : {}) as Record<string, unknown>;
    /* `sliceChars`, not `.slice` — MAX_KEY/MAX_GOAL/MAX_PREFIX are counts of
     * characters, and a cut at a code-unit boundary can leave half a surrogate
     * pair, which Postgres refuses with 22P02 rather than the 23514 this plane
     * translates. Argued in `char-length.ts`. */
    const key = sliceChars(String(s.stream_key ?? s.id ?? "").trim(), MAX_KEY);
    const label = key || `stream[${i}]`;
    if (!key) {
      return refuse("stream_incomplete", `stream[${i}] is missing stream_key`, {
        missing: `stream_key on stream[${i}]`,
        why: "Every stream is named — the branch, the worktree and the report all carry it.",
        do: "Give each stream a stream_key (a-z, digits, - or _).",
      });
    }
    const notPlain = streamKeyNotPlain(key);
    if (notPlain) {
      return refuse("stream_key_not_plain", `stream ${label} has an unusable stream_key — ${notPlain}`, {
        missing: `a plain stream_key on ${label}`,
        why: "The key becomes a directory under .stwin/fleet/worktrees/ and a git branch name "
          + "(fleet/<id>/<stream_key>) on the machine, and stwin refuses a key that is not plain.",
        do: "Use letters, digits, dot, dash or underscore in stream_key, "
          + "not \".\" or \"..\", and not starting with \"-\".",
      }, { stream_key: key });
    }
    const goal = sliceChars(String(s.goal ?? "").trim(), MAX_GOAL);
    if (!goal) {
      return refuse("stream_incomplete", `stream ${label} is missing goal`, {
        missing: `goal on stream ${label}`,
        why: "A stream with no goal gives the worker nothing to do and nothing to report.",
        do: `Give stream ${label} a goal.`,
      });
    }
    const prefix = sliceChars(normalizePrefix(s.path_prefix), MAX_PREFIX);
    if (!prefix) {
      return refuse("stream_incomplete", `stream ${label} is missing path_prefix`, {
        missing: `path_prefix on stream ${label}`,
        why: "path_prefix is the whole anti-collision rule — it is what keeps two "
          + "streams from writing the same file in two worktrees.",
        do: `Give stream ${label} a path_prefix, disjoint from the others.`,
      });
    }
    /* THE TWO FREE-TEXT FIELDS, CHECKED AGAINST WHAT THE STORE CAN HOLD, after
     * the cut because the cut value is what the row carries. `stream_key` is
     * not here — `streamKeyNotPlain` admits only ASCII — and `done_when` is
     * stored as a verifier name from a closed list, never the caller's text.
     * Without this a lone surrogate or a NUL in a goal was refused one layer
     * down, as a 500 naming our json parser. */
    const badText = firstUnstorable({ goal, path_prefix: prefix });
    if (badText) {
      return refuse("text_not_storable", `stream ${label}: ${badText.error}`, {
        missing: `a storable ${badText.field} on stream ${label}`,
        why: badText.kind === "nul"
          ? "A NUL character cannot be stored in a text column at all, so the mission row "
            + "would be refused by the database after the enqueue had been accepted here."
          : "Half of a surrogate pair is not a character. The database refuses it at the "
            + "json boundary, which turns an accepted enqueue into a 500 nobody can act on.",
        do: `Send stream ${label} a ${badText.field} without it.`,
      }, { stream_key: key, field: badText.field });
    }
    const outside = prefixNotInsideRepository(prefix);
    if (outside) {
      return refuse(
        "path_prefix_outside_repository",
        `stream ${label} path_prefix ${JSON.stringify(prefix)} ${outside}`,
        {
          missing: `a path_prefix inside the repository for stream ${label}`,
          why: "The machine refuses this prefix (stwin validateStreams) before any stream runs, "
            + "so a fleet queued with it would be claimed and refused on every cycle.",
          do: `Give stream ${label} a directory of its own inside the repository, outside `
            + `${RUNTIME_DIRS.map((d) => `${d}/`).join(" and ")} and .git/, in any letter case.`,
        },
        { stream_key: key },
      );
    }
    const doneWhenRaw = s.done_when ?? s.stream_done_when;
    if (!String(doneWhenRaw ?? "").trim()) {
      return refuse("stream_incomplete", `stream ${label} is missing done_when`, {
        missing: `done_when on stream ${label}`,
        why: "A fleet stream is merged into an integration branch on the strength of its "
          + "own verifier. Without one there is nothing to merge on.",
        do: `Give stream ${label} a done_when — one of: ${DONE_WHEN_VERIFIER_NAMES.join(", ")}`,
      });
    }

    /* G-4, per stream. The VERDICT is doneWhenGate's — the one gate the single
     * mission path already uses — and only the sentence is stream-local, so a
     * fleet can never accept a verifier the ordinary queue refuses. Free-form
     * shell that arrived over the network is never executed. */
    const gate = doneWhenGate(doneWhenRaw);
    if (gate.error) {
      return refuse(
        "done_when_not_a_verifier",
        `stream ${label}: done_when must name a verifier this workspace's machines know — `
          + `got ${JSON.stringify(sliceChars(String(doneWhenRaw), 200))}`,
        {
          missing: `an accepted done_when verifier for stream ${label}`,
          why: "A done_when that arrived over the network is never executed as a command. "
            + "It must name one of the verifiers a linked machine already knows.",
          do: `Send stream ${label} done_when as one of: ${DONE_WHEN_VERIFIER_NAMES.join(", ")}`
            + " — a bespoke local predicate is authorised on the machine that runs it, never from the cloud.",
        },
        { accepted: DONE_WHEN_VERIFIER_NAMES, stream_key: key },
      );
    }

    /* A TYPED BAR HAS NOWHERE TO LIVE ON A STREAM, and says so rather than
     * losing its parameters (2026-09-17, found by review). `fleet_streams
     * .done_when` is `text not null` (migration 20260817030000): there is no
     * column for a path or a pattern. Keeping the verifier name and dropping
     * them would store "path-exists", which the machine's own resolver refuses
     * by name — and a fleet refused at claim time is re-claimed and refused
     * again every cycle, which is the loop the header of this file exists
     * because of. The emptiness guard above cannot catch it either: an object
     * passed to `String()` is "[object Object]", which is not empty. */
    if (gate.typed) {
      return refuse(
        "typed_done_when_not_on_streams",
        `stream ${label}: a parameterised bar cannot be carried on a fleet stream yet`,
        {
          missing: `somewhere to keep the bar's parameters for stream ${label}`,
          why: "fleet_streams.done_when stores a verifier NAME as text; the path and pattern have no column there, "
            + "and a name without them is a bar the machine refuses on every claim.",
          do: `Send stream ${label} done_when as one of: ${DONE_WHEN_VERIFIER_NAMES.join(", ")}`
            + " — or start the work with start_machine_mission, which does carry a parameterised bar.",
        },
        { accepted: DONE_WHEN_VERIFIER_NAMES, stream_key: key },
      );
    }

    streams.push({
      stream_key: key,
      goal,
      path_prefix: prefix,
      /* Stored as the verifier NAME the machine resolves, exactly like
       * missions.done_when — never the raw text the caller typed. */
      done_when: String(gate.verifier),
    });
  }

  const seen = new Map<string, number>();
  for (let i = 0; i < streams.length; i++) {
    const prior = seen.get(streams[i].stream_key);
    if (prior !== undefined) {
      return refuse(
        "duplicate_stream_key",
        `duplicate stream_key: ${streams[prior].stream_key} appears twice`,
        {
          missing: "distinct stream_key per stream",
          why: "Two streams with one key are one branch and one row — the second would "
            + "silently replace the first.",
          do: "Rename one of them.",
        },
      );
    }
    seen.set(streams[i].stream_key, i);
  }

  for (let i = 0; i < streams.length; i++) {
    for (let j = i + 1; j < streams.length; j++) {
      if (prefixesOverlap(streams[i].path_prefix, streams[j].path_prefix)) {
        return refuse(
          "path_prefix_overlap",
          `path_prefix overlap: ${streams[i].stream_key} (${streams[i].path_prefix}) `
            + `and ${streams[j].stream_key} (${streams[j].path_prefix}) — `
            + "declare disjoint prefixes",
          {
            missing: `disjoint path_prefix for ${streams[i].stream_key} and ${streams[j].stream_key}`,
            why: `${streams[i].path_prefix} and ${streams[j].path_prefix} are the same write scope. `
              + "Two streams run in two git worktrees; overlapping scopes collide at the "
              + "integration merge, after both have already spent their run.",
            do: `Narrow ${streams[i].stream_key} or ${streams[j].stream_key} so neither prefix `
              + "contains the other.",
          },
        );
      }
    }
  }

  return { ok: true, streams };
}

/** Rows for the fleet_streams table — position keeps the operator's order. */
export function fleetStreamRows(
  workspaceId: string,
  missionId: string,
  streams: readonly FleetStream[],
): Array<Record<string, unknown>> {
  return streams.map((s, i) => ({
    workspace_id: workspaceId,
    mission_id: missionId,
    position: i,
    stream_key: s.stream_key,
    goal: s.goal,
    path_prefix: s.path_prefix,
    done_when: s.done_when,
  }));
}

/** What a worker is handed. Only the four fields it needs to run a stream. */
export function fleetStreamsForWorker(rows: unknown): FleetStream[] {
  const list = Array.isArray(rows) ? rows : [];
  return list
    .slice()
    .sort((a, b) => Number((a as { position?: unknown })?.position ?? 0) - Number((b as { position?: unknown })?.position ?? 0))
    .map((r) => {
      const row = (r || {}) as Record<string, unknown>;
      return {
        stream_key: String(row.stream_key || ""),
        goal: String(row.goal || ""),
        path_prefix: String(row.path_prefix || ""),
        done_when: row.done_when == null ? "" : String(row.done_when),
      };
    })
    .filter((s) => s.stream_key !== "");
}

export function isFleetMission(mission: { kind?: unknown } | null | undefined): boolean {
  return String(mission?.kind || "") === FLEET_QUEUE_KIND;
}

/**
 * A worker only sees fleets it has TOLD us it can run.
 *
 * This is the second half of the old-worker guarantee. The kind alone already
 * hides a fleet from `isClaimableByMachine`; this makes the visibility an
 * explicit declaration rather than a side effect, so an old `morning` — which
 * sends no such field (morning/lib/cloud.js `cloudClaim`) — is refused by a
 * rule it did not have to know about.
 */
export function workerAcceptsFleet(body: Record<string, unknown> | null | undefined): boolean {
  if (!body) return false;
  if (body.fleet === true) return true;
  const tools = Array.isArray(body.tools) ? body.tools.map(String) : [];
  return tools.includes("fleet");
}

/**
 * Claimability for a fleet mission.
 *
 * Everything except the kind — source, status, lease freshness — is answered by
 * claim.ts, by substituting the kind it knows AFTER this function has confirmed
 * the row really is a fleet. One set of lease rules, not two.
 *
 * IT DELEGATES TO `leaseRulesAllowClaim`, NOT TO `isClaimableByMachine`, and the
 * difference is the whole of a live deadlock. When the claim cap was added to
 * `isClaimableByMachine` on 2026-08-21 a fleet inherited it through this line —
 * while the SQL that grants the lease exempts fleets on purpose
 * (`kind = 'fleet_queue' or claim_count < 3` in the live definition) and
 * `claimCapFailureEligible` refuses to fail a kind the cap does not bind. So a
 * fleet claimed three times became claimable by nobody and failable by nothing:
 * `running` for ever, offered to no worker, never terminal, never accounted for.
 *
 * A FLEET IS THEREFORE UNBOUNDED, AND THAT IS AN OPEN DECISION, not an oversight
 * to be closed by whoever reads this next. Its claims ARE counted (`claim_count`
 * increments for both kinds — the evidence costs nothing), nothing spends them,
 * and the migration that introduced the cap left the choice here deliberately:
 * "bounding it is that seam's decision to make, not a default inherited from
 * this one." Bounding fleets means bounding them on BOTH sides at once — the
 * Edge and the SQL WHERE — or the deadlock comes straight back. Since
 * 2026-08-30 the Edge half is one edit rather than two: claim and fail both read
 * `CLAIM_CAP_KINDS` in claim.ts, so adding FLEET_QUEUE_KIND to that list would
 * cap and fail a fleet together, and the SQL would have to be changed in the
 * same breath (that is migration-hand's file, not this one). Until someone
 * decides to, a fleet retries exactly as it always has, and the churn risk the
 * cap was written for applies to fleets and is unaddressed.
 */
export function isClaimableFleetMission(
  mission: Record<string, unknown>,
  nowMs: number = Date.now(),
): boolean {
  if (!isFleetMission(mission)) return false;
  return leaseRulesAllowClaim({ ...mission, kind: MACHINE_QUEUE_KIND }, nowMs);
}

/** The refusal an old worker gets when it names a fleet mission by id. */
export function fleetWorkerRefusal(missionId: unknown) {
  return {
    error: "mission is a fleet — this worker did not declare fleet support",
    reason: "fleet_worker_required",
    mission_id: missionId == null ? null : String(missionId),
    fleet: true,
    max_streams: FLEET_MAX_STREAMS,
    blocked: {
      missing: "a fleet-capable worker",
      why: "A fleet carries N streams with their own goals, write scopes and verifiers. "
        + "A worker that cannot see the streams would run the parent goal as one stream "
        + "and report a result nobody asked for.",
      do: "Upgrade the linked machine's morning/stwin and claim again with fleet: true "
        + "— or run this fleet from the machine with `stwin fleet`.",
    },
  };
}

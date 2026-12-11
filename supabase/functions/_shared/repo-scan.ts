/**
 * Repo scan — the mission kind that turns a repository into a company map.
 *
 * Stage 3 of the 2026-08-29 build plan. The founder's decision: the scan runs
 * on THEIR machine, where the repo already lives (it must — machine missions
 * require the clone), with a DETERMINISTIC executor. No Claude, no tokens, no
 * model: a map is Detected or it is nothing, and a model-produced map is
 * Inferred all the way down.
 *
 * What leaves the machine is the derived map only — paths, counts, digests.
 * Never file contents. The posture precedent is morning/lib/session-learnings
 * ("derived data goes up, code does not").
 *
 * The kind is LISTED, never widened — same rule 20260817040000 wrote for
 * fleet_queue: `isClaimableByMachine` matches on kind, so an older worker
 * cannot see a scan mission at all, which is the point of the name.
 */
import { MACHINE_QUEUE_KIND, SCAN_QUEUE_KIND } from "./mission-kinds.ts";

/* Re-exported, not re-declared. This module used to own the literal and to
 * import nothing at all; mission-kinds.ts owns it now and imports nothing
 * itself, so the property that mattered — no cycle — is unchanged, and callers
 * that read SCAN_QUEUE_KIND from here still do. */
export { SCAN_QUEUE_KIND };

/** The schema word stored on every map row this plane accepts. */
export const COMPANY_MAP_SCHEMA = "sessiontwin.company_map.v1";

/**
 * Maps larger than this are refused — a map is a summary, not an archive.
 *
 * The unit in the name is BYTES, and until 2026-09-01 the check below did not
 * measure bytes: it compared `JSON.stringify(map).length`, which counts UTF-16
 * code units. The two agree only for ASCII. A map whose paths are Hebrew, CJK,
 * or carry an accented directory name is ~2x its `.length` in UTF-8, so it could
 * pass this gate and still land well over 256 KB on the wire; for astral
 * characters (emoji in a filename) `.length` counts 2 where UTF-8 spends 4, so
 * the error ran the other way too. The honest description is not "off by two" —
 * it is that the check measured a different quantity than the one it named.
 *
 * THE NUMBER DID NOT MOVE, AND THAT IS A DECISION, NOT AN OVERSIGHT. 256 KB is
 * not an internal preference: `docs/ACCEPTANCE-23.md` grades criterion 1 on
 * "scan of a stranger repo → `company_map` row, schema-valid, ≤256 KB", so the
 * constant is the rubric's number and lowering it to compensate for the old
 * slack would be inventing a second bound. Measuring it correctly IS a
 * behaviour change: maps between 256 KB of code units and 256 KB of UTF-8 —
 * exactly the non-ASCII ones — were admitted yesterday and are refused today.
 * That direction is the correct one (the bound was never able to hold on
 * non-ASCII input), and it is safe to take now rather than later because
 * `public.company_maps` holds zero rows: nothing already stored becomes
 * retroactively illegal, and the first stranger repo we ever scan is the case
 * most likely to carry non-ASCII paths.
 *
 * The adjacent precedent is `scripts/criterion-1-company-map-of-a-stranger.mjs`,
 * which measures both and prints the disagreement rather than picking one. The
 * in-plane precedent is `session-learnings.ts:107-116`, which counts CODE
 * POINTS for the same reason in the opposite unit: its bound has to agree with
 * `char_length(statement) between 20 and 600` in Postgres. The rule both obey is
 * one rule — measure in the unit the thing you are agreeing with measures in,
 * and `.length` is almost never that unit.
 */
export const COMPANY_MAP_MAX_BYTES = 256 * 1024;

/**
 * The size of a map as the constant above names it: UTF-8 bytes of its JSON.
 *
 * `TextEncoder` is the instrument because it is the one Deno already has, it
 * encodes UTF-8 by specification (`TextEncoder.encoding` is always "utf-8"),
 * and it is the same encoding the row travels in. `Buffer.byteLength` is Node's
 * and does not exist here; a hand-rolled code-point tally would be a third
 * implementation of a thing the runtime already does correctly.
 *
 * Returns `null` for a value that cannot be serialised at all (a cycle, a
 * BigInt), because "unmeasurable" is not "small" — the caller refuses it.
 */
export function companyMapByteLength(map: unknown): number | null {
  let raw: string;
  try {
    raw = JSON.stringify(map) as string;
  } catch {
    return null;
  }
  if (typeof raw !== "string") return null;
  return new TextEncoder().encode(raw).length;
}

export function isScanMission(mission: { kind?: unknown } | null | undefined): boolean {
  return String(mission?.kind || "") === SCAN_QUEUE_KIND;
}

/**
 * A worker only sees scans it has TOLD us it can run — same two-layer
 * old-worker guarantee as fleet_streams.workerAcceptsFleet: the kind already
 * hides a scan from isClaimableByMachine; this makes visibility a declaration,
 * so an old morning (which sends no such field) is refused by a rule it never
 * had to know about.
 */
export function workerAcceptsScan(body: Record<string, unknown> | null | undefined): boolean {
  if (!body) return false;
  if (body.scan === true) return true;
  const tools = Array.isArray(body.tools) ? body.tools.map(String) : [];
  return tools.includes("scan");
}

/**
 * Claimability for a scan mission. Delegates lease rules to claim.ts by
 * substituting the kind it knows, AND keeps the machine claim cap — unlike a
 * fleet, a scan is capped exactly like machine_queue: the SQL says
 * `kind = 'fleet_queue' or claim_count < 3`, and a scanner that died three
 * times is broken, not unlucky.
 *
 * THE OTHER SIDE OF THAT CAP IS `claimCapFailureEligible` / the terminal UPDATE
 * in report/index.ts, and until 2026-08-30 it did not follow this line: a capped
 * scan was refused here AND matched by no failure path, so it sat `running` for
 * ever — the first thing a customer does, wedged with no exit. Both sides now
 * read `CLAIM_CAP_KINDS` (claim.ts), which is where a fourth capped kind goes.
 *
 * The claim.ts answer arrives as a PARAMETER, not an import, so this module
 * takes no direction on claim.ts and cannot become half of a cycle. Keep it
 * that way — a-company-map-carries-paths-and-counts-never-code.test.mjs pins the
 * delegation by counting the calls.
 *
 * The substituted kind is the CONSTANT since 2026-08-30. It was the bare string
 * "machine_queue" while claim.ts owned the literal and importing it back would
 * have closed a cycle; mission-kinds.ts owns it now and imports nothing, so the
 * hand-written copy has no reason left to exist.
 */
export function isClaimableScanMission(
  mission: Record<string, unknown>,
  isClaimableByMachine: (m: Record<string, unknown>, nowMs?: number) => boolean,
  nowMs: number = Date.now(),
): boolean {
  if (!isScanMission(mission)) return false;
  return isClaimableByMachine({ ...mission, kind: MACHINE_QUEUE_KIND }, nowMs);
}

/** The refusal an old worker gets when it names a scan mission by id. */
export function scanWorkerRefusal(missionId: unknown) {
  return {
    error: "mission is a repo scan — this worker did not declare scan support",
    reason: "scan_worker_required",
    mission_id: missionId == null ? null : String(missionId),
    scan: true,
    blocked: {
      missing: "a scan-capable worker",
      why: "A scan runs a deterministic local analyzer (graphify + git) and uploads a derived "
        + "map. A worker that cannot run it would hand the goal to a model participant and "
        + "produce an Inferred map where a Detected one was promised.",
      do: "Upgrade the linked machine's morning and claim again with scan: true.",
    },
  };
}

export type MapCheck = { ok: true } | { ok: false; error: string; reason: string };

/**
 * The §38 gate on an uploaded map: shape, size, and — the load-bearing one —
 * no file contents. A worker that tries to upload code bodies is refused, not
 * trimmed: trimming would certify the rest of a payload built by something
 * that did not understand the rule.
 */
export function checkCompanyMap(map: unknown): MapCheck {
  if (!map || typeof map !== "object" || Array.isArray(map)) {
    return { ok: false, reason: "map_not_object", error: "map must be a JSON object" };
  }
  const m = map as Record<string, unknown>;
  if (m.schema !== COMPANY_MAP_SCHEMA) {
    return {
      ok: false,
      reason: "map_schema_unknown",
      error: `map.schema must be ${COMPANY_MAP_SCHEMA}`,
    };
  }
  /* BYTES, not `.length` — see COMPANY_MAP_MAX_BYTES above for what that was
   * admitting and why the number itself did not move. The measurement stays
   * ahead of the contents walk: refusing an archive is cheaper than recursing
   * through one. */
  const bytes = companyMapByteLength(map);
  if (bytes === null) {
    /* Unserialisable — a cycle, a BigInt, a throwing toJSON. Deliberately the
     * EXISTING `map_not_object` code and not a new one: a value JSON cannot
     * represent is not a JSON object, which is exactly what that refusal says,
     * and a fresh refusal code with no test naming it is debt this module has
     * no business adding on the way past. Before this line the same input threw
     * out of `checkCompanyMap` uncaught; a refusal is the better answer. */
    return {
      ok: false,
      reason: "map_not_object",
      error: "map must be a JSON object — this one cannot be serialised to JSON at all",
    };
  }
  if (bytes > COMPANY_MAP_MAX_BYTES) {
    return {
      ok: false,
      reason: "map_too_large",
      error:
        `map exceeds ${COMPANY_MAP_MAX_BYTES} bytes — it is ${bytes} bytes of UTF-8 — `
        + "a map is a summary, not an archive",
    };
  }
  // Areas are the map's spine; each must be evidence-shaped: a path and
  // counts, never contents.
  const areas = m.areas;
  if (!Array.isArray(areas) || areas.length === 0) {
    return { ok: false, reason: "map_no_areas", error: "map.areas must be a non-empty array" };
  }
  for (const area of areas) {
    if (!area || typeof area !== "object") {
      return { ok: false, reason: "map_area_malformed", error: "every area must be an object" };
    }
    const a = area as Record<string, unknown>;
    if (typeof a.path !== "string" || !a.path.trim()) {
      return { ok: false, reason: "map_area_malformed", error: "every area needs a path" };
    }
    /* Review finding (2026-08-29): a ban list of six key NAMES checked one
     * level deep was a gate a renamed or nested payload walked through —
     * {snippet: "<file>"} or {meta: {body: "<code>"}} stored verbatim while
     * the migration promised "paths, counts and digests only". The walk is
     * recursive now, and — the half a rename cannot dodge — any string long
     * enough to BE content is refused regardless of what its key is called.
     * Paths, labels and language names all fit in 200 chars; code does not. */
    const carried = findCarriedContents(a, String(a.path));
    if (carried) return carried;
  }
  /* THE REST OF THE MAP IS WALKED TOO (audit F93). Only `areas[]` was, so
   * `{ files: [{ content: "<code>" }], readme: "<file>" }` beside a one-area
   * spine was stored verbatim — the promise "paths, counts and digests only"
   * held for the one key the gate happened to read. Every field but the two
   * checked above goes through the same walk: banned key names at any depth,
   * the top level included, and any string long enough to be contents. The
   * fields morning actually sends (repo, scanned_at, totals, graph) are short
   * facts and pass it. */
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(m)) {
    if (key !== "schema" && key !== "areas") rest[key] = value;
  }
  const outside = findCarriedContents(rest, "", 0, "the map outside areas");
  if (outside) return outside;
  return { ok: true };
}

/* ═══════════════════════════════════════════════════════════════════════════
 * THE OTHER SIDE OF THE BOUND — when the STORE refuses a map this file admitted
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * 20260901150000 put the size bound in the database as well, and its own header
 * says exactly how far the two instruments can disagree:
 *
 *     octet_length(map::text)  >=  TextEncoder(JSON.stringify(map)).length
 *
 * Postgres only ever ADDS — jsonb output is spaced (`{"a": 1}` where
 * `JSON.stringify` writes `{"a":1}`) and renders `1e+308` as 309 digits.
 * Measured 2026-09-01 at +8.00% on a realistic map and 41x on a numeric-heavy
 * one, with no fixture in twelve where Postgres measured less.
 *
 * That direction makes the constraint SOUND — it can never admit a map
 * `checkCompanyMap` would refuse — and INCOMPLETE: it can refuse a map
 * `checkCompanyMap` ACCEPTED, whenever compact size is above roughly 242726
 * bytes. That window was measured, not reasoned: a 262066-byte map, 78 bytes
 * inside this file's bound, was refused by the database at 282990.
 *
 * Until this function existed that case reached the caller as a 500 carrying
 * the Postgres string verbatim. Two things wrong with it, and the second is the
 * larger one:
 *
 *   1. A 500 says "we broke". This is the product working exactly as designed
 *      and refusing an oversize map — a 400 the caller already understands.
 *   2. The raw message NAMES THE SCHEMA. `new row for relation "company_maps"
 *      violates check constraint "company_maps_map_is_a_summary_not_an_archive"`
 *      hands whoever asked a table name, a constraint name, and the shape of
 *      what is checked. `skills-edge.ts:25-31` states the rule this obeys — a
 *      bound the caller can be told about must be answered in the caller's
 *      vocabulary, not the database's.
 *
 * WHY THE CONSTRAINT NAME AND NOT `23514` ALONE. `23514` is "some CHECK on some
 * relation refused this row". Answering every one of them `map_too_large` would
 * be this module asserting a size it has not measured — and the size is the one
 * thing it cannot measure, because the database's number is not in the error.
 * A future third constraint on this table (or one on a table a trigger writes)
 * would be reported to the founder as an oversize map, which is a false
 * statement of the kind §38 is about. So the class is required AND the name is
 * matched, and an unrecognised 23514 is deliberately left unmapped: the caller
 * gets the generic failure at the call site, with no database string in it.
 *
 * WHY THE MESSAGE DOES NOT QUOTE A NUMBER OF BYTES. `checkCompanyMap` already
 * said this map fits. Repeating its number as the reason for a refusal would
 * print a number that is BELOW the limit next to the word "exceeds". The store's
 * number is the one that bit and it is not carried in the error, so the refusal
 * names the mechanism instead of inventing a measurement.
 *
 * SAME SHAPE AS `isMissingVerdictColumn` (verdict-write.ts:626), and for the
 * same reason: a pure function over the error object, so the refusal is
 * graded without standing up Postgres and an Edge runtime.
 */
export const COMPANY_MAP_SIZE_CONSTRAINT = "company_maps_map_is_a_summary_not_an_archive";
export const COMPANY_MAP_OBJECT_CONSTRAINT = "company_maps_map_is_a_json_object";

/**
 * True when this error is a CHECK-constraint violation (SQLSTATE 23514).
 *
 * Both the `code` and the sentence are accepted. PostgREST forwards the
 * SQLSTATE as `code`, so that is the primary test — but a client or a future
 * transport that drops `code` would otherwise make this function silently
 * answer "not a check violation" and re-open the leak it exists to close, and a
 * guard that fails open on a missing field is the failure mode this repository
 * keeps writing down. Both of Postgres's two wordings are covered: the
 * INSERT-time `new row for relation "x" violates check constraint "c"` and the
 * ALTER-TABLE-time `check constraint "c" of relation "x" is violated by some
 * row`. Matching the phrase of only the first would have missed the second.
 */
function isCheckViolation(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  if (String(err.code || "") === "23514") return true;
  return /violates check constraint|check constraint .* is violated/i.test(String(err.message || ""));
}

/**
 * Translate a `company_maps` write failure into the refusal the caller already
 * understands, or `null` when this module does not recognise it.
 *
 * `null` is not "the write succeeded" and it is not "nothing is wrong" — it is
 * "do not put words in the database's mouth". The call site answers its own
 * generic failure there, without the database's string.
 */
export function mapStoreRefusal(
  err: { message?: string; code?: string; details?: string; hint?: string } | null | undefined,
): MapCheck | null {
  if (!isCheckViolation(err)) return null;
  /* The name can arrive in any of the three fields depending on how the error
   * was assembled on the way out; joining them is cheaper than guessing which. */
  const text = [err?.message, err?.details, err?.hint].map((s) => String(s || "")).join(" ");
  if (text.includes(COMPANY_MAP_SIZE_CONSTRAINT)) {
    return {
      ok: false,
      reason: "map_too_large",
      error:
        `This map is within ${COMPANY_MAP_MAX_BYTES} bytes as JSON, but the store keeps it in a `
        + "form that is always at least as large — spaced, with numbers written out in full — and "
        + "by that measure it is over. A map is a summary, not an archive: cut it down.",
    };
  }
  if (text.includes(COMPANY_MAP_OBJECT_CONSTRAINT)) {
    return {
      ok: false,
      reason: "map_not_object",
      error: "map must be a JSON object",
    };
  }
  return null;
}

const BANNED_CONTENT_KEYS = new Set(["content", "contents", "source", "body", "text", "code", "snippet", "diff", "patch"]);
/** The longest string a stored map's area may carry. `label_company_map`
 * refuses a longer one before the model lane is touched (F192): it names no
 * area a stored map can hold, and it would be sent on the plane's key. */
export const MAX_STRING_IN_AREA = 200;
const MAX_AREA_DEPTH = 4;

function findCarriedContents(
  node: unknown,
  path: string,
  depth = 0,
  subject = `area "${path}"`,
): { ok: false; error: string; reason: string } | null {
  if (depth > MAX_AREA_DEPTH) {
    return { ok: false, reason: "map_area_malformed", error: `${subject} nests deeper than a fact needs to` };
  }
  if (typeof node === "string") {
    if (node.length > MAX_STRING_IN_AREA) {
      return {
        ok: false,
        reason: "map_carries_contents",
        error: `${subject} carries a ${node.length}-char string — long enough to be file contents, whatever the key is called`,
      };
    }
    return null;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findCarriedContents(item, path, depth + 1, subject);
      if (hit) return hit;
    }
    return null;
  }
  if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (BANNED_CONTENT_KEYS.has(key.toLowerCase())) {
        return {
          ok: false,
          reason: "map_carries_contents",
          error: `${subject} carries "${key}" — file contents never leave the machine`,
        };
      }
      const hit = findCarriedContents(value, path, depth + 1, subject);
      if (hit) return hit;
    }
  }
  return null;
}

/* Exported 2026-10-03 so the opportunity rows of a scan (opportunities.ts) are
 * judged by THIS walk — the same banned keys, the same 200-char bound — and not
 * by a second copy of the privacy rule that could drift from this one. The
 * declaration above stays a plain `function`: root's criterion-1 decider cites
 * it by that exact text and line. */
export { findCarriedContents };

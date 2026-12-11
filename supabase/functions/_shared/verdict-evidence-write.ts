/**
 * THE INLET FOR THE FIVE EVIDENCE COLUMNS. `verdict-evidence.ts` is the outlet.
 *
 * Migration 20260830093000 added `pack_digest`, `skills_granted`,
 * `self_critique_path`, `self_critique_digest` and `attempt_cost` to
 * `public.verdicts`, said in its own words "NOTHING WRITES THESE YET", and
 * named this lane as the one that owes a writer. The reader shipped the same
 * morning (`verdict-evidence.ts:396`), the mission page renders all five, and
 * the local rig proved a digest can be computed on one side of the wire and
 * recomputed on the other — while every verdict the product wrote carried five
 * NULLs, because no code path ever put one in the row. Same shape as the skills
 * pipe that had a full transport and no inlet, one layer up.
 *
 * ── THE HARD QUESTION, ANSWERED BEFORE THE CODE ─────────────────────────────
 *
 * `pack_digest` is a hash of `<repo>/.claude/skills/**` on the CUSTOMER'S
 * MACHINE. The verdict is written in the cloud. There are only three places the
 * number could come from, and two of them are worse than nothing:
 *
 *   1. THE MACHINE SENDS IT. That is a worker's self-report about its own
 *      instructions, and this company does not take a worker's word for what it
 *      did. It is what this module accepts, and it is named a report and never
 *      a measurement — see `EvidenceRecord` below and the `machine_reported`
 *      list every `verify` response now carries.
 *
 *   2. THE CLOUD DERIVES IT FROM WHAT IT SENT IN THE CLAIM. Rejected, and the
 *      rejection is the important part. The tree that gets hashed is a
 *      SUPERSET of what the cloud sent: `materializeEmployee` writes
 *      `.claude/skills/employee/SKILL.md`, `materializeSkills` leaves a
 *      `.sessiontwin-skills.json` manifest beside it, a knowledge pack may be
 *      materialized into the same root, and the customer's own repository may
 *      already hold skills nobody here has ever seen. A cloud-side
 *      recomputation would therefore produce a DIFFERENT number wearing the
 *      same column name — a digest that nobody holding the tree can reproduce,
 *      in a column whose comment promises the opposite. That is not a weaker
 *      measurement; it is a fabricated one.
 *
 *   3. NOBODY WRITES IT. Honest, and useless, and it is where this was
 *      yesterday.
 *
 * So: the machine reports it, THAT IS A CLAIM AND NOT A MEASUREMENT, and the
 * whole design here is to keep the claim worth something anyway. What it is
 * worth is precisely this: the digest pins the exact instruction bytes at the
 * moment the work was graded, so a later edit to a SKILL.md becomes detectable
 * rather than invisible, and a second implementation in a different language on
 * the same tree either agrees or does not
 * (`scripts/local-plane/recompute-digest.sh`, which runs no line of morning's
 * code). What it is NOT worth: a machine that lies about the digest cannot be
 * caught from the cloud, and nothing in this file pretends otherwise.
 *
 * THE RECIPE, STATED CORRECTLY, BECAUSE THE WRONG ONE IS IN CIRCULATION.
 * `packDigest` (morning/lib/knowledge-pack.js:155-164) hashes, for each file in
 * sorted order: REL-PATH, NUL, CONTENT, NUL — deliberately, because "two packs
 * whose files are the same bytes under different names are not the same
 * instructions to an agent that reads them by name". The one-liner
 * `find … | sort | xargs cat | shasum -a 256` omits the path and CANNOT match;
 * it is a weaker digest and must never be used to check this column. It is
 * still printed in two places this lane does not own, both recorded in the
 * handoff rather than edited here.
 *
 * ── ONE OF THE FIVE IS NOT A SELF-REPORT, AND THAT IS THE POINT ─────────────
 *
 * `skills_granted` is the one column the cloud can fill from its own rows: it
 * KNOWS what it put in the claim, because it selected it. So it is recorded at
 * CLAIM time — which is the moment the column's comment names — into a
 * `mission_steps` row the worker cannot forge, and `verify` reads it back out
 * of storage exactly the way `decideVerdictRow` reads its verdict out of
 * storage rather than out of the request body.
 *
 * THE FORGERY THAT IS CLOSED, SAID PLAINLY. A worker can post steps. It cannot
 * post THIS step: `report/index.ts` step-write overwrites `payload.source` with
 * `"cli"` after spreading the caller's payload (report/index.ts:749), so
 * `source: "cloud_claim"` is unreachable from the wire. `skillsGrantedFromSteps`
 * requires that exact source and drops everything else. A worker that stuffs
 * `stwin_type: "SkillsGranted"` into a note gets a note.
 *
 * ── WHY THE DOLLAR SOURCE IS STAMPED HERE AND NEVER ACCEPTED ────────────────
 *
 * `MissionDetailView` headlines a verdict's `usd` only when its `usd_source`
 * survives `isLedgerCostSource`, and `"ledger:attempt_cost"` is on that
 * allowlist because that column is "written by the verify handler at verify
 * time, never by the worker being graded". A machine-reported dollar passed
 * through with the machine's own `usd_source` would launder a self-report into
 * a ledger measurement on the founder's screen. So the source is stamped by
 * this module, always, as `machine:self_report` — a string the renderer's own
 * guard refuses and reports as a refused source rather than hiding.
 *
 * Pure: values in, values out. No I/O, no clock, no database.
 */
import { sliceChars } from "./char-length.ts";

export type Row = Record<string, unknown>;

/** `mission_steps.payload.stwin_type` for the cloud's record of a grant. */
export const GRANT_STEP_TYPE = "SkillsGranted";

/**
 * `mission_steps.payload.source` for a row the CLOUD wrote at claim time.
 * Unreachable from a worker step write, which forces `source: "cli"`.
 */
export const CLOUD_CLAIM_SOURCE = "cloud_claim";

/** `mission_steps.payload.source` for a row the cloud wrote at verify time. */
export const CLOUD_VERIFY_SOURCE = "cloud_verify";

/** `stwin_type` of the note `verify` leaves saying what the evidence is worth. */
export const EVIDENCE_STEP_TYPE = "VerdictEvidence";

/** The machine said so. A claim about its own work. */
export const MACHINE_REPORTED = "machine_reported";

/** The cloud wrote it from rows only the cloud can write. */
export const CLOUD_RECORDED = "cloud_recorded";

/**
 * The `usd_source` stamped on any dollar figure a machine reports.
 *
 * Chosen so `MissionDetailView`'s `isLedgerCostSource` refuses it twice over:
 * it is absent from `LEDGER_COST_SOURCES` and it matches that function's
 * `self[-_]?report` rejection pattern. Changing this string to one on the
 * allowlist would put an unmeasured dollar in the founder's headline.
 */
export const MACHINE_COST_SOURCE = "machine:self_report";

/** Exactly what `packDigest()` returns and `recompute-digest.sh` prints. */
export const PACK_DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

/** `shasum -a 256` output, bare or prefixed. Both are the same 32 bytes. */
const CONTENT_DIGEST_RE = /^(?:sha256:)?[0-9a-f]{64}$/;

/** A `{slug, version}` pair as `verdicts.skills_granted` carries it. */
export type SkillGrantRecord = { slug: string; version: string | null };

function isRow(v: unknown): v is Row {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function payloadOf(step: Row): Row {
  return isRow(step.payload) ? step.payload : {};
}

function text(v: unknown, limit: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  return s.length > limit ? sliceChars(s, limit) : s;
}

/** A finite, non-negative number, or null. Never coerced, never defaulted. */
function measured(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

/**
 * `skills.version` is `integer not null default 1` in the database and
 * `SkillGrant.version` is `string | null` to the reader, which drops a number
 * on the floor (`verdict-evidence.ts` — `text(entry.version)`). So the pair is
 * recorded as a STRING here. Same version, spelled the way the only reader can
 * see it; a number would render as "version not recorded", which is a
 * different fact.
 */
function versionText(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return String(Math.floor(v));
  return text(v, 24);
}

/**
 * The pairs that actually travelled, in the order they travelled.
 *
 * `carried` is `employee.skills` — what `employeeForClaim` decided to send
 * AFTER its budget dropped anything over `MAX_CLAIM_SKILLS` /
 * `MAX_CLAIM_SKILL_CHARS`. The raw grant rows are only consulted for versions.
 * Recording the bound list rather than the bound-to list is the whole point: a
 * verdict must cite what the worker was holding, not what the company meant to
 * hand it, or the two dropped skills become the ones it is blamed for not using.
 */
export function grantedSkillPairs(
  carried: ReadonlyArray<unknown> | null | undefined,
  grantRows: ReadonlyArray<unknown> | null | undefined,
): SkillGrantRecord[] {
  const versions = new Map<string, string>();
  for (const row of Array.isArray(grantRows) ? grantRows : []) {
    if (!isRow(row)) continue;
    const slug = text(row.slug, 48);
    if (!slug) continue;
    const v = versionText(row.version);
    if (v !== null) versions.set(slug, v);
  }
  const out: SkillGrantRecord[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(carried) ? carried : []) {
    if (!isRow(entry)) continue;
    const slug = text(entry.slug, 48);
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    out.push({ slug, version: versions.get(slug) ?? null });
  }
  return out;
}

/**
 * The payload of the claim-time step. `source` is what makes it unforgeable —
 * see the header — so it is set here rather than left to the caller.
 */
export function grantStepPayload(
  pairs: ReadonlyArray<SkillGrantRecord> | null,
  opts?: { employee?: boolean; claimCount?: number | null },
): Row {
  const payload: Row = {
    stwin_type: GRANT_STEP_TYPE,
    source: CLOUD_CLAIM_SOURCE,
    /* A grant the claim could not read carries NO `skills` key at all, which
     * `skillsGrantedFromSteps` reads back as UNKNOWN. The step is still
     * written: it is the boundary that stops a re-claim's verdict from
     * reaching past it to the previous claim's list. */
    ...(pairs ? { skills: pairs.map((p) => ({ slug: p.slug, version: p.version })) } : {}),
    /* An empty list has two very different causes and the row says which:
     * an employee holding no active grants, or a mission with no employee on
     * it at all. Both are "carried nothing"; only one is a hiring question. */
    employee: opts?.employee !== false,
    recorded_by: CLOUD_RECORDED,
  };
  /* Which lease this grant belongs to — `missions.claim_count` as the claim
   * left it. `verify` accepts only the grant of the claim count the mission
   * holds now, so a claim whose own step never landed reads UNKNOWN rather
   * than as the claim before it. */
  const claimCount = opts?.claimCount;
  if (isClaimCount(claimCount)) payload.claim_count = claimCount;
  return payload;
}

function isClaimCount(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

/** What the founder reads on the timeline where the grant was recorded. */
export function grantStepTitle(
  pairs: ReadonlyArray<SkillGrantRecord> | null,
  opts?: { employee?: boolean },
): string {
  if (opts?.employee === false) return "No employee on this mission — nothing was carried";
  if (!pairs) return "Could not read what this employee carried — UNKNOWN";
  if (!pairs.length) return "Carried no skills into this mission";
  const names = pairs.map((p) => p.slug).join(", ");
  return `Carried ${pairs.length} skill${pairs.length === 1 ? "" : "s"}: ${names}`;
}

/**
 * The grant, read back out of storage. `null` means the cloud never recorded
 * one — UNKNOWN — and `[]` means it recorded that nothing was carried. The
 * column comment insists those are different facts and this is where the
 * difference is produced.
 *
 * The LAST cloud-written grant wins, for the same reason `storedHeadFromSteps`
 * takes the last: a mission can be re-claimed, and the claim that produced the
 * run being verified is the most recent one.
 *
 * "The last" is only the graded claim's own grant if that claim left a step,
 * and a claim whose step write failed leaves none. So when the mission's
 * current `claim_count` is known, only a step stamped with that same count is
 * read: anything older belongs to a previous lease, and citing it would name
 * what a DIFFERENT attempt carried (audit F249).
 */
export function skillsGrantedFromSteps(
  steps: ReadonlyArray<unknown> | null | undefined,
  opts?: { claimCount?: unknown },
): SkillGrantRecord[] | null {
  const wanted = opts?.claimCount;
  const claimCount = isClaimCount(wanted) ? wanted : null;
  const series: Row[] = [];
  for (const step of Array.isArray(steps) ? steps : []) {
    if (!isRow(step)) continue;
    const p = payloadOf(step);
    if (String(p.stwin_type || "") !== GRANT_STEP_TYPE) continue;
    // The forgery gate. A worker step can never carry this source.
    if (String(p.source || "") !== CLOUD_CLAIM_SOURCE) continue;
    if (claimCount !== null && p.claim_count !== claimCount) continue;
    series.push(step);
  }
  if (!series.length) return null;
  series.sort((a, b) => Number(a.seq || 0) - Number(b.seq || 0));
  const raw = payloadOf(series[series.length - 1]).skills;
  // A step that exists but carries no list is not a record of an empty grant.
  if (!Array.isArray(raw)) return null;
  const out: SkillGrantRecord[] = [];
  for (const entry of raw) {
    if (!isRow(entry)) continue;
    const slug = text(entry.slug, 48);
    if (!slug) continue;
    out.push({ slug, version: versionText(entry.version) });
  }
  return out;
}

/**
 * A repo-relative path, or nothing.
 *
 * An ABSOLUTE path is refused rather than stored, and that is a privacy rule
 * and not a formatting one: `/Users/<their name>/…` is the customer's machine
 * leaking into this company's database, and `morning/lib/scan-map.js:6` already
 * draws the line — "paths, counts and digests go up — file contents never" —
 * with paths meaning the repository's own. `..` is refused for the same reason:
 * a path that climbs out of the repository is describing something the mission
 * was never about.
 */
export function relativeEvidencePath(v: unknown): string | null {
  const s = text(v, 300);
  if (!s) return null;
  if (s.startsWith("/") || s.startsWith("~") || /^[a-zA-Z]:[\\/]/.test(s)) return null;
  if (/(^|[\\/])\.\.([\\/]|$)/.test(s)) return null;
  if (s.includes("\0")) return null;
  return s;
}

/** The exact `sha256:<64 hex>` `packDigest` produces, or nothing. */
export function packDigestValue(v: unknown): string | null {
  const s = text(v, 80);
  return s && PACK_DIGEST_RE.test(s) ? s : null;
}

/** `shasum -a 256` of the critique's bytes, bare or `sha256:`-prefixed. */
export function contentDigestValue(v: unknown): string | null {
  const s = text(v, 80);
  return s && CONTENT_DIGEST_RE.test(s) ? s : null;
}

/**
 * `{wall_seconds, input_tokens, output_tokens, usd}` — only the keys that
 * carried a real number, and `null` when none of them did.
 *
 * NEVER AN OBJECT OF ZEROS. A missing key is UNKNOWN, and a subscription
 * customer has no metered dollars at all, so inventing one would be fiction
 * under §38. `usd_source` is stamped, never accepted — see the header.
 */
export function attemptCostValue(v: unknown): Row | null {
  if (!isRow(v)) return null;
  const wall = measured(v.wall_seconds);
  const input = measured(v.input_tokens);
  const output = measured(v.output_tokens);
  const usd = measured(v.usd);
  if (wall === null && input === null && output === null && usd === null) return null;
  const out: Row = { source: MACHINE_REPORTED };
  if (wall !== null) out.wall_seconds = wall;
  if (input !== null) out.input_tokens = input;
  if (output !== null) out.output_tokens = output;
  if (usd !== null) {
    out.usd = usd;
    out.usd_source = MACHINE_COST_SOURCE;
  }
  return out;
}

/**
 * What `verify` was told, and by whom — the `lease_checked` shape, one artifact
 * out. A caller reading a Verdict must be able to learn what each field is
 * worth without having to know this file exists.
 */
export type EvidenceRecord = {
  /**
   * False when the insert had to fall back because this deployment has not had
   * migration 20260830093000 applied. Nothing was stored; the Verdict still was.
   */
  columns_present: boolean;
  /** Fields taken from the machine's own account of its work. Claims. */
  machine_reported: string[];
  /** Fields the cloud wrote from rows only the cloud can write. */
  cloud_recorded: string[];
  /**
   * ALWAYS FALSE, and it is a field rather than a comment for the same reason
   * `head_authenticated` is: no key exists on this side, nothing here was
   * recomputed by the cloud, and no surface may render this evidence as proof
   * (THE-COMPANY.md §21 §38).
   */
  evidence_authenticated: boolean;
};

export type VerdictEvidenceWrite = {
  /** Merged into the verdict insert. Empty when nothing was reported at all. */
  columns: Row;
  /** True when `columns` has at least one key — the retry only matters then. */
  any: boolean;
  record: EvidenceRecord;
};

/**
 * Shape the five columns for one verdict insert.
 *
 * `body` is the verify request — the machine's self-report. `steps` is the
 * ledger window `verify` already loaded, which is where the cloud's own record
 * of the grant lives. Nothing here refuses: evidence is not a gate, and a
 * malformed self-report must never be the reason a Verdict fails to be written.
 * An unusable field is simply not recorded, which is the same NULL the column
 * has carried since it was created and reads as "not captured".
 */
export function verdictEvidenceColumns(input: {
  body?: Row | null;
  steps?: ReadonlyArray<unknown> | null;
}, opts?: { claimCount?: unknown }): VerdictEvidenceWrite {
  const body = isRow(input.body) ? input.body : {};
  const columns: Row = {};
  const machine: string[] = [];
  const cloud: string[] = [];

  const pack = packDigestValue(body.pack_digest);
  if (pack !== null) {
    columns.pack_digest = pack;
    machine.push("pack_digest");
  }

  /* The critique digest is meaningless without the path it is a digest OF, and
   * the column comment says so: "NULL whenever self_critique_path is NULL".
   * Recording a lone digest would put an unattributable hash on the record. */
  const critiquePath = relativeEvidencePath(body.self_critique_path);
  if (critiquePath !== null) {
    columns.self_critique_path = critiquePath;
    machine.push("self_critique_path");
    const critiqueDigest = contentDigestValue(body.self_critique_digest);
    if (critiqueDigest !== null) {
      columns.self_critique_digest = critiqueDigest;
      machine.push("self_critique_digest");
    }
  }

  const cost = attemptCostValue(body.attempt_cost);
  if (cost !== null) {
    columns.attempt_cost = cost;
    machine.push("attempt_cost");
  }

  const granted = skillsGrantedFromSteps(input.steps, { claimCount: opts?.claimCount });
  if (granted !== null) {
    columns.skills_granted = granted;
    cloud.push("skills_granted");
  }

  return {
    columns,
    any: Object.keys(columns).length > 0,
    record: {
      columns_present: true,
      machine_reported: machine,
      cloud_recorded: cloud,
      evidence_authenticated: false,
    },
  };
}

/**
 * Did an insert fail because this deployment has no evidence columns?
 *
 * Edge functions and migrations deploy on separate commands, so a handler that
 * assumes a column applied two hours ago makes every Verdict fail on a plane
 * whose migration has not been pushed — and a Verdict that cannot be written is
 * strictly worse than one written without its evidence. Same shape, and the
 * same reason, as `isMissingVersionColumn` in `skills-edge.ts`.
 *
 * PostgREST answers an unknown column out of its schema cache (`PGRST204`);
 * Postgres answers `42703`. Both are matched, and only when the message names
 * one of the five columns — otherwise a DIFFERENT missing column would be
 * retried and the Verdict recorded under the wrong cause.
 */
export function isMissingEvidenceColumn(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  const msg = String(err.message || "").toLowerCase();
  const named = [
    "pack_digest",
    "skills_granted",
    "self_critique_path",
    "self_critique_digest",
    "attempt_cost",
  ].some((c) => msg.includes(c));
  if (!named) return false;
  const errCode = String(err.code || "");
  return (
    errCode === "42703"
    || errCode === "PGRST204"
    || msg.includes("does not exist")
    || msg.includes("schema cache")
    || msg.includes("could not find")
  );
}

/**
 * The sentence that travels WITH the evidence, onto the mission's own timeline.
 *
 * The five columns are read by a screen that shows a digest and a cost with no
 * word about where either came from, and `verdicts` has no column to hold that
 * word — provenance for four of the five would otherwise live only in a
 * response body nobody stores. So `verify` leaves one cloud-authored note, and
 * it is `kind: "note"` deliberately: this is a statement ABOUT evidence and can
 * never be mistaken for evidence, because `verdict-write.ts` reads only
 * `kind === "verify"`.
 */
export function evidenceStepTitle(record: EvidenceRecord): string {
  if (!record.columns_present) {
    return "Evidence not recorded — this plane has no evidence columns yet";
  }
  const m = record.machine_reported.length;
  const c = record.cloud_recorded.length;
  if (!m && !c) return "No evidence was recorded with this verdict";
  const parts: string[] = [];
  if (c) parts.push(`${c} recorded by the company`);
  if (m) parts.push(`${m} reported by the machine`);
  return `Evidence: ${parts.join(", ")}`;
}

/** The detail line under that title. Says what the machine's half is worth. */
export function evidenceStepDetail(record: EvidenceRecord): string {
  if (!record.columns_present) {
    return "The verdict was written; its evidence columns are not applied on this "
      + "deployment, so nothing was stored. Not a measurement of zero.";
  }
  const lines: string[] = [];
  if (record.cloud_recorded.length) {
    lines.push(
      `Recorded by the company from its own rows: ${record.cloud_recorded.join(", ")}.`,
    );
  }
  if (record.machine_reported.length) {
    lines.push(
      `Reported by the machine that ran the work: ${record.machine_reported.join(", ")}. `
      + "That is the worker's account of its own run, not something this side measured. "
      + "A pack digest can be checked against the tree it names by recomputing it there; "
      + "it cannot be checked from here.",
    );
  }
  if (!lines.length) lines.push("Nothing was reported and nothing was recorded.");
  lines.push("Nothing here is authenticated — no key on this side signs any of it.");
  return lines.join(" ");
}

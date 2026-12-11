/**
 * THE CONTEXT PACK — what one worker is told, and nothing else.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE PROBLEM IT SOLVES, MEASURED
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * A claimed mission hands the worker its goal, its done-when, and — since the
 * employee work landed — a `SKILL.md` naming its role and department. That is
 * everything. Nothing tells a content writer WHY this mission exists, WHAT
 * shipped, or WHETHER the thing it is about was verified or merely claimed.
 *
 * So the writer either invents the context (which is how a launch note ends up
 * describing a capability nobody ran — the exact defect `the-capability-is-the-
 * exit-code` skill exists for) or it reads the whole repository to find out,
 * which is the token bill.
 *
 * A ContextPack is the third option: the measured facts, compiled once, from
 * the Twin, before the worker starts.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE RULE THIS FILE IS SHAPED BY: EVERY FIELD IS A ROW
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Nothing in a pack is generated, summarised by a model, or inferred. Every
 * value traces to a row someone or something wrote and a verifier graded:
 *
 *   task        — the mission's own goal and done_when
 *   why_now     — the TwinDelta that caused this mission to be proposed, whose
 *                 facts are ids and counts, never prose
 *   product     — repositories, from `repositories` rows
 *   verified    — `verdicts` rows carrying the word PASS, with their evidence
 *                 counts and whether the head was authenticated
 *   standing    — `policies` and `founder_rulings` rows
 *   history     — `mission_outcomes` rows for the EARLIER missions on this
 *                 mission's own `missions.repo`, each joined to its
 *                 `missions.goal` and to a COUNT of its `verdicts` rows. The
 *                 verdict word and the counts, never a narrative: no column
 *                 anywhere holds WHY a mission ended as it did, so the pack
 *                 carries no sentence claiming to.
 *   provenance  — which fold produced this, at which seq, with which digest
 *
 * That is why the pack can be handed to a model without becoming a laundering
 * channel: a model reading it cannot be misled by an earlier model's opinion,
 * because no earlier model's opinion is in it.
 *
 * `verified` deliberately carries `head_authenticated`. The cloud RECORDS
 * stwin's verdict, it does not re-run it (`verdict-write.ts:9-32`), and a
 * writer told "engineering shipped X, verified" should be able to see the
 * difference between a verdict bound to a ledger head and one that was not.
 * Handing it the boolean is cheaper than handing it a footnote, and honest.
 *
 * It carries `attestation` for the same reason (audit v2 2026-10-20, F4): a
 * PASS whose verdict step the worker's own credential wrote is recorded, and
 * lands in this section, but it is `worker_attested` — no credential separate
 * from the worker vouched for it. Only `distinct_credential` (or an
 * authenticated head) is independent; null is a row that recorded neither,
 * and is never read as independent.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE BUDGET IS A REFUSAL, NOT A TRUNCATION
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Sections are dropped WHOLE, lowest priority first, and every dropped section
 * is NAMED in `dropped`. A pack that silently shortened a list would tell the
 * worker "these are the verified missions" when they were merely the first
 * few — a windowed count presented as a total, one layer down. A named drop
 * says "this section is not here", which the worker can act on by asking.
 *
 * `task` can never be dropped: a pack without the task is not a small pack, it
 * is a broken one, and `compileContextPack` returns it over budget rather than
 * pretend otherwise. The caller checks `over_budget` and refuses to attach it.
 *
 * The unit is UTF-8 BYTES, measured with TextEncoder — the same instrument and
 * the same lesson as `companyMapByteLength` in `repo-scan.ts`, where a
 * `.length` bound counted UTF-16 code units and admitted maps twice its own
 * limit whenever a path was not ASCII.
 */
import { canonicalTwinJson, twinDigest, type TwinDelta, type TwinSnapshotState } from "./twin-fold.ts";
import { sliceChars } from "./char-length.ts";

export const CONTEXT_PACK_SCHEMA = "sessiontwin.context_pack.v1";

/** 64 KB of UTF-8. A pack is a briefing, not an archive. */
export const CONTEXT_PACK_MAX_BYTES = 64 * 1024;

/**
 * Dropped in this order, lowest priority first. `task` and `provenance` are
 * absent from the list on purpose: neither may ever be dropped, because a pack
 * that cannot say what the job is, or which fold it came from, is not a
 * shorter pack.
 *
 * `history` was inserted BETWEEN `verified` and `standing`, which changes no
 * existing pair's relative order. The placement is an argument: what shipped
 * (`verified`) is background, how the last three attempts at this very
 * repository ended is closer to the job, and a ruling the founder wrote in them
 * own words (`standing`) outranks both. No cap was raised to make room — the
 * new section takes its turn in this list like every other one.
 */
export const CONTEXT_PACK_DROP_ORDER = Object.freeze(
  ["product", "verified", "history", "standing", "why_now"] as const,
);

export type ContextPackSection = typeof CONTEXT_PACK_DROP_ORDER[number];

/**
 * One earlier mission on this repository, as rows. Every field names its
 * column; nothing here is computed from anything but a count of rows.
 */
export type ContextPackHistory = {
  /** `missions.id` */
  mission_id: string;
  /** `missions.goal`, verbatim */
  goal: string | null;
  /** `mission_outcomes.verdict` — PASS | FAIL | INCONCLUSIVE | ABANDONED */
  verdict: string;
  /**
   * COUNT of `verdicts` rows carrying this `verdicts.mission_id`. A count of
   * GRADED attempts, not of launches, which no table records. `null` is
   * UNKNOWN — the count could not be taken — and is never 0, because 0 is the
   * true and different answer for a mission that was never graded at all.
   */
  attempts: number | null;
  /** `mission_outcomes.human_touches` — NOT NULL DEFAULT 0, so 0 is measured */
  human_touches: number | null;
  /**
   * `mission_outcomes.regressions` — NULLABLE since 20260906123000, and NULL
   * on every row written today: nothing in this product measures what broke
   * ELSEWHERE. NULL is NOT MEASURED and must never render as 0, which would
   * say the mission was measured and broke nothing.
   */
  regressions: number | null;
  /** `mission_outcomes.created_at` — when the outcome was written */
  ended_at: string | null;
};

export type ContextPackVerified = {
  mission_id: string;
  verdict: string;
  evidence_count: number;
  head_authenticated: boolean;
  /** The Twin's `attestation`, closed to its two words; anything else is null. */
  attestation: "distinct_credential" | "worker_attested" | null;
  repo: string | null;
};

export type ContextPack = {
  schema: string;
  task: {
    goal: string;
    done_when: string | null;
    department_id: string | null;
    mission_id: string | null;
  };
  why_now: {
    kind: string;
    subject_id: string;
    facts: Record<string, string | number | boolean | null>;
  } | null;
  product: {
    repositories: Array<{
      full_name: string | null;
      default_branch: string | null;
      language: string | null;
      has_tests: boolean | null;
    }>;
  } | null;
  verified: ContextPackVerified[] | null;
  /**
   * HOW THE EARLIER MISSIONS ON THIS REPOSITORY ENDED.
   *
   * THREE STATES, AND THEY ARE NOT THE SAME SENTENCE (§38):
   *
   *   null                      NOT LOOKED AT. The mission carries no
   *                             `missions.repo` to scope by, or the read
   *                             failed. Tell it apart from a budget drop by
   *                             `provenance.dropped`, which names that case.
   *   {repo, missions: []}      LOOKED AT `repo`, and no finished mission is
   *                             recorded for it.
   *   {repo, missions: [...]}   these, newest first.
   *
   * "No failures recorded" and "we did not look" are different sentences, and
   * a worker that cannot tell them apart will read the first as the second's
   * reassurance.
   */
  history: {
    /** `missions.repo` of THIS mission — the scope the rows were read under. */
    repo: string;
    missions: ContextPackHistory[];
  } | null;
  standing: {
    policies: Array<{ kind: string; params: Record<string, unknown> }>;
    rulings: Array<{ subject_kind: string; ruling: string; reason: string | null }>;
  } | null;
  provenance: {
    fold_version: string | null;
    twin_seq: number | null;
    twin_digest: string | null;
    /** Section names left out for budget, plus `standing.policies` when
     *  more policies were active than `CONTEXT_PACK_CAPS.policies` and the
     *  list was dropped whole rather than cut. Empty is the normal case. */
    dropped: string[];
    bytes: number;
    over_budget: boolean;
  };
};

export type CompileContextPackInput = {
  goal: unknown;
  doneWhen?: unknown;
  departmentId?: unknown;
  missionId?: unknown;
  twin?: TwinSnapshotState | null;
  twinSeq?: unknown;
  twinDigest?: unknown;
  /** The delta that caused this mission, when one did. */
  delta?: TwinDelta | null;
  policies?: Array<Record<string, unknown>> | null;
  rulings?: Array<Record<string, unknown>> | null;
  /** `missions.repo` of this mission. Absent ⇒ `history` is null, not empty. */
  repo?: unknown;
  /** Already-joined rows; see `loadContextPack` for the four reads. */
  history?: Array<Record<string, unknown>> | null;
  /** Which department's verified work is relevant. Defaults to all. */
  verifiedFromDepartment?: unknown;
  maxBytes?: number;
};

/** Caps INSIDE a section, applied before the whole-section budget. */
export const CONTEXT_PACK_CAPS = Object.freeze({
  verified: 10,
  repositories: 10,
  policies: 20,
  rulings: 10,
  /**
   * Ten earlier missions. The same number as `rulings` and for the same
   * reason: a worker that needs the eleventh-most-recent failure to avoid
   * repeating one is not being helped by a briefing, it is being handed an
   * archive. The list is ordered newest first, so the cap drops the OLDEST
   * missions — the attempt immediately before this one always survives it.
   */
  history: 10,
});

/**
 * A count, or null. The absent case is checked BEFORE the coercion because
 * `Number(null)` is `0` in JavaScript, not NaN — the trap that put
 * `"input_tokens": 0` into a live snapshot for tokens nobody had measured
 * (see `countOrNull` in twin-fold.ts, where the same fix is written out).
 * A `twin_seq: 0` would name a snapshot that cannot exist: seq starts at 1.
 */
function countOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function text(v: unknown, max: number): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  return s.length > max ? sliceChars(s, max) : s;
}

/**
 * UTF-8 bytes of the pack's canonical JSON, or `null` for a value that cannot
 * be serialised at all. Unmeasurable is not small — the caller refuses it.
 */
export function contextPackByteLength(pack: unknown): number | null {
  let raw: string;
  try {
    raw = canonicalTwinJson(pack);
  } catch {
    return null;
  }
  if (typeof raw !== "string") return null;
  return new TextEncoder().encode(raw).length;
}

/** The digest a worker records as proof of WHICH pack it was handed. */
export function contextPackDigest(pack: unknown): Promise<string> {
  return twinDigest(pack);
}

/**
 * Compile one pack. PURE — no client, no clock, no I/O — so a test executes it
 * and reads exactly what would be handed over.
 */
export function compileContextPack(input: CompileContextPackInput): ContextPack {
  const maxBytes = Number(input.maxBytes) > 0 ? Number(input.maxBytes) : CONTEXT_PACK_MAX_BYTES;
  const wantDept = text(input.verifiedFromDepartment, 40);

  const verifiedAll = (input.twin?.work?.verified || [])
    .filter((v) => v.verdict === "PASS")
    .filter((v) => (wantDept ? v.department_id === wantDept : true))
    .slice(-CONTEXT_PACK_CAPS.verified)
    .map((v) => ({
      mission_id: v.mission_id,
      verdict: v.verdict,
      evidence_count: v.evidence_count,
      head_authenticated: v.head_authenticated,
      /* Closed again here: a stored snapshot is a row, and an older fold or a
       * hand-written one can hold any word. */
      attestation: v.attestation === "distinct_credential" || v.attestation === "worker_attested"
        ? v.attestation
        : null,
      repo: v.repo,
    }));

  /* THE EARLIER MISSIONS ON THIS REPOSITORY.
   *
   * `repo` absent ⇒ `history: null`, which reads as NOT LOOKED AT. It must not
   * read as `{missions: []}`: a worker shown an empty list believes the
   * repository has no recorded failures, and "we did not look" is a different
   * sentence. The loader passes `repo` only when the scoping read actually
   * happened, which is what makes the distinction true rather than decorative.
   *
   * `countOrNull` on all three numbers for the reason its own docblock gives:
   * `Number(null)` is 0 in JavaScript, and a 0 here would say a mission was
   * graded zero times, or cost a human zero interventions, when nobody
   * measured either. */
  const historyRepo = text(input.repo, 200);
  const historyRows: ContextPackHistory[] = (input.history || [])
    .filter((h) => text(h?.mission_id, 80) && text(h?.verdict, 20))
    .slice(0, CONTEXT_PACK_CAPS.history)
    .map((h) => ({
      mission_id: String(h.mission_id),
      goal: text(h?.goal, 400),
      verdict: String(h.verdict),
      attempts: countOrNull(h?.attempts),
      human_touches: countOrNull(h?.human_touches),
      regressions: countOrNull(h?.regressions),
      ended_at: text(h?.ended_at, 40),
    }));

  /* THE POLICIES CAP IS A NAMED DROP, NOT A SLICE (audit F248, 2026-09-29).
   * This was `.slice(0, 20)` over an unordered read of `.limit(20)`: with 21
   * active policies the pack carried an arbitrary twenty and said nothing —
   * the silent shortening this file's header forbids. The loader now reads
   * one row past the cap, so more than the cap is detectable here; such a
   * list is dropped WHOLE and named `standing.policies` in `dropped`, and a
   * worker that sees the name knows it has not seen the standing rules. */
  const policiesOverCap = (input.policies || []).length > CONTEXT_PACK_CAPS.policies;

  const pack: ContextPack = {
    schema: CONTEXT_PACK_SCHEMA,
    task: {
      goal: String(input.goal ?? "").trim(),
      done_when: text(input.doneWhen, 400),
      department_id: text(input.departmentId, 40),
      mission_id: text(input.missionId, 80),
    },
    why_now: input.delta
      ? {
        kind: String(input.delta.kind),
        subject_id: String(input.delta.subject_id),
        facts: input.delta.facts || {},
      }
      : null,
    product: {
      repositories: (input.twin?.product?.repositories || [])
        .slice(0, CONTEXT_PACK_CAPS.repositories)
        .map((r) => ({
          full_name: r.full_name,
          default_branch: r.default_branch,
          language: r.language,
          has_tests: r.has_tests,
        })),
    },
    verified: verifiedAll,
    history: historyRepo ? { repo: historyRepo, missions: historyRows } : null,
    standing: {
      policies: policiesOverCap ? [] : (input.policies || [])
        .map((p) => ({
          kind: String(p?.kind ?? ""),
          params: (p?.params && typeof p.params === "object" ? p.params : {}) as Record<string, unknown>,
        })),
      rulings: (input.rulings || [])
        .slice(0, CONTEXT_PACK_CAPS.rulings)
        .map((r) => ({
          subject_kind: String(r?.subject_kind ?? ""),
          ruling: String(r?.ruling ?? ""),
          reason: text(r?.reason, 300),
        })),
    },
    provenance: {
      fold_version: input.twin?.fold_version ?? null,
      twin_seq: countOrNull(input.twinSeq),
      twin_digest: text(input.twinDigest, 64),
      dropped: [],
      bytes: 0,
      over_budget: false,
    },
  };

  /* Drop WHOLE sections, lowest priority first, naming each one. Re-measured
   * after every drop rather than estimated: an estimate that was wrong in the
   * safe direction would ship an over-budget pack while reporting a fit. */
  const dropped: string[] = policiesOverCap ? ["standing.policies"] : [];
  let bytes = contextPackByteLength(pack);
  for (const section of CONTEXT_PACK_DROP_ORDER) {
    if (bytes !== null && bytes <= maxBytes) break;
    if (pack[section] === null) continue;
    (pack as Record<string, unknown>)[section] = null;
    dropped.push(section);
    bytes = contextPackByteLength(pack);
  }

  pack.provenance.dropped = dropped;

  /* ── THE SELF-REFERENTIAL MEASUREMENT, SETTLED TO A FIXED POINT ──────────
   *
   * `provenance.bytes` is a number describing the document it is written
   * inside. Measure the pack while the field holds `0`, write the answer, and
   * the pack is now LARGER than the number it just recorded — measured, not
   * theorised: a 459-byte pack became 460 the moment "459" replaced "0", and
   * the first version of this function shipped that off-by-a-digit as its own
   * size. A pack that understates its size is a pack whose budget check can
   * pass at exactly the wrong moment.
   *
   * So it is iterated to a fixed point: write the measurement, re-measure,
   * repeat until the number stops moving. It converges in one or two steps
   * because only the decimal width of the number can change, and the width
   * grows at most once.
   *
   * The bound exists for the case that cannot happen — an oscillation across a
   * power-of-ten boundary — and when it fires the LARGER of the two readings
   * is kept. Over-reporting a size can only refuse a pack that would have
   * fitted; under-reporting ships one that does not. The safe direction is not
   * symmetric here and the code picks it deliberately. */
  /* BOTH self-referential fields settle together. `over_budget` is one too,
   * and missing that cost a second measured off-by-one: `false` is five bytes
   * and `true` is four, so flipping it after the size had settled changed the
   * size by one in the opposite direction. Two fields describing a document
   * they are inside have to reach their fixed point in the same loop, or each
   * one keeps invalidating the other. */
  let measured = contextPackByteLength(pack);
  for (let i = 0; i < 8 && measured !== null; i++) {
    pack.provenance.bytes = measured;
    pack.provenance.over_budget = measured > maxBytes;
    const again = contextPackByteLength(pack);
    if (again === null) { measured = null; break; }
    if (again === measured) break;
    measured = i === 7 ? Math.max(measured, again) : again;
  }
  /* `null` means it could not be serialised at all — a cycle, a BigInt.
   * Unmeasurable is over budget, never under it. */
  pack.provenance.bytes = measured ?? -1;
  pack.provenance.over_budget = measured === null || measured > maxBytes;
  return pack;
}

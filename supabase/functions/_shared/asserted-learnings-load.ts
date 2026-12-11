/**
 * THE ASSERTED LEARNINGS A CLAIM CARRIES — beside the context pack, never in it.
 *
 * `session_learnings` was written and never read. This is the read: at claim
 * time, the learnings a model asserted after OTHER missions on the same
 * `missions.repo`, newest first, each with the verdict word of the mission it
 * came from.
 *
 * The comment "Nothing reads this table yet" in migration
 * 20260830103000_a_learning_the_founder_paid_for_has_somewhere_to_land.sql is
 * superseded by this reader; applied migrations are immutable, so it stays.
 *
 * WHY NOT IN THE PACK. `context-pack.ts` holds one rule above all: nothing in a
 * pack is generated or summarised by a model, which is what lets a pack be
 * handed to a model without becoming a laundering channel. A learning is
 * exactly a model's sentence, `standing` locked to 'asserted'. So it travels as
 * its own claim field, `asserted_learnings`, and stwin renders it under its own
 * UNVERIFIED heading, below the rulings and the graded history. The pack's
 * digest and its guarantee are untouched.
 *
 * THE FALSIFICATION F-memory asks for: delete a row, claim again, and the line
 * is gone from the next brief. Nothing here caches.
 *
 * NEVER THROWS, for the reason `context-pack-load.ts` gives: the lease is
 * already taken, and a broken read must cost a thinner brief, not a claim.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { readMissionOutcomes } from "./mission-outcome-write.ts";
import { isMissingSessionLearningsRelation } from "./session-learnings.ts";

/** Newest first; a handful of hints, not an archive. The brief bounds it again by bytes. */
export const ASSERTED_LEARNINGS_CAP = 30;
/** The same window `context-pack-load.ts` scans for this repository's other missions. */
const MISSION_SCAN_CAP = 120;

const KINDS = new Set(["failure", "learning", "assumption"]);

/* Not exported (debt D5): read only for the type below. */
const ASSERTED_LEARNINGS_STATUSES = Object.freeze(
  ["loaded", "no_repo", "not_deployed", "load_failed"] as const,
);
export type AssertedLearningsStatus = typeof ASSERTED_LEARNINGS_STATUSES[number];

export type AssertedLearning = {
  /** `session_learnings.mission_id` */
  mission_id: string;
  /** `session_learnings.kind` — failure | learning | assumption */
  kind: string;
  /** `session_learnings.statement`, verbatim */
  statement: string;
  /** `mission_outcomes.verdict` of that mission; null is UNKNOWN (no outcome row, or unreadable) */
  verdict: string | null;
  /** `session_learnings.created_at` */
  created_at: string | null;
};

export type AssertedLearningsAttachment = {
  /**
   * null  — NOT LOOKED AT: the mission names no repository, or the read failed.
   * []    — looked at the newest 120 other missions on this repository and found
   *         no valid row (kind failure|learning|assumption, statement 20–600 chars).
   */
  asserted_learnings: AssertedLearning[] | null;
  asserted_learnings_status: AssertedLearningsStatus;
};

export async function loadAssertedLearnings(
  sr: SupabaseClient | null | undefined,
  input: { workspaceId: unknown; mission: Record<string, unknown> | null | undefined },
): Promise<AssertedLearningsAttachment> {
  const none = (status: AssertedLearningsStatus): AssertedLearningsAttachment => ({
    asserted_learnings: null,
    asserted_learnings_status: status,
  });
  try {
    if (!sr || typeof sr.from !== "function") return none("load_failed");
    const workspaceId = String(input.workspaceId ?? "").trim();
    const mission = input.mission || null;
    const missionId = String(mission?.id ?? "").trim();
    if (!workspaceId || !missionId) return none("load_failed");
    const repo = String(mission?.repo ?? "").trim();
    if (!repo) return none("no_repo");

    const { data: prior, error: priorErr } = await sr
      .from("missions")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("repo", repo)
      .neq("id", missionId)
      .order("created_at", { ascending: false })
      .limit(MISSION_SCAN_CAP);
    if (priorErr) return none("load_failed");
    const ids = (prior || []).map((m) => String((m as Record<string, unknown>).id ?? "")).filter(Boolean);
    if (!ids.length) return { asserted_learnings: [], asserted_learnings_status: "loaded" };

    const { data: rows, error: rowsErr } = await sr
      .from("session_learnings")
      .select("mission_id, kind, statement, standing, created_at")
      .eq("workspace_id", workspaceId)
      .in("mission_id", ids)
      .order("created_at", { ascending: false })
      .limit(ASSERTED_LEARNINGS_CAP);
    if (rowsErr) return none(isMissingSessionLearningsRelation(rowsErr) ? "not_deployed" : "load_failed");

    const valid = (rows || [])
      .map((r) => r as Record<string, unknown>)
      .filter((r) => r.standing === "asserted" && KINDS.has(String(r.kind)))
      .filter((r) => {
        const s = String(r.statement ?? "").trim();
        return s.length >= 20 && s.length <= 600;
      });

    const learnedFrom = [...new Set(valid.map((r) => String(r.mission_id)))];
    const outcomes = learnedFrom.length ? await readMissionOutcomes(sr, workspaceId, learnedFrom, learnedFrom.length) : [];
    const verdictOf = new Map<string, string>();
    for (const o of outcomes || []) if (o.verdict) verdictOf.set(o.mission_id, o.verdict);

    return {
      asserted_learnings: valid.map((r) => ({
        mission_id: String(r.mission_id),
        kind: String(r.kind),
        statement: String(r.statement).trim(),
        verdict: verdictOf.get(String(r.mission_id)) ?? null,
        created_at: r.created_at ? String(r.created_at) : null,
      })),
      asserted_learnings_status: "loaded",
    };
  } catch {
    return none("load_failed");
  }
}

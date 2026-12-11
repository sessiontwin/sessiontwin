/**
 * THE FREE PLAN'S MODEL-CALL ALLOWANCE — the meter, COUNTED before a call.
 *
 * Its own module, not a function in `model-lane-meter.ts`, on purpose: that
 * module's checked property is that it writes one row to one table and reads
 * nothing (`the-model-drafts-and-never-decides.test.mjs`). This one reads
 * exactly one number — a `head: true` count, no rows — from the same table, and
 * that is checked here too, by the same suite: nothing this module touches can
 * put a row of theirs in front of the model.
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { MODEL_LANE_CALLS_TABLE } from "./model-lane-meter.ts";
import { isFreePlan } from "./plan-limits.ts";

/*
 * Audit F229 (3/3 verifiers): the three lane actions spend the PLATFORM's
 * key, and this table was written after every call and read before none, so a
 * free-plan owner could drive unbounded paid calls. CTO DECISION 2026-09-29:
 * one named constant, counted from this meter, refused as a plan limit; paid
 * plans unchanged. Documented in docs/STRIPE.md ("What the free plan caps").
 *
 * The window is the last 24 hours, rolling — not a calendar day, so there is no
 * midnight at which a whole second allowance opens at once.
 *
 * NOT ATOMIC, and said so: the count is read before the call and the row is
 * written after it, so requests racing at the boundary can each read one under
 * the cap. The bound is the cap plus one concurrent burst, not the cap exactly.
 */
export const FREE_PLAN_MODEL_CALLS_PER_DAY = 200;
export const MODEL_LANE_ALLOWANCE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** What a lane action answers instead of calling the model. `null` = allowed. */
export type ModelLaneAllowanceRefusal = { status: number; body: Record<string, unknown> };

/**
 * May this workspace make one more model-lane call now?
 *
 * Only the `free` plan is counted — the same plan word, with the same
 * `founder` default, the free employee cap reads (`workspace/index.ts`
 * `hire_agent`). A count that cannot be read REFUSES: an unreadable meter is
 * not an empty one, and the refusal is a sentence, never the database's text.
 */
export async function modelLaneAllowanceRefusal(
  sr: SupabaseClient,
  workspace: { id?: unknown; plan?: unknown } | null | undefined,
  now: Date = new Date(),
): Promise<ModelLaneAllowanceRefusal | null> {
  if (!isFreePlan(workspace)) return null;
  const since = new Date(now.getTime() - MODEL_LANE_ALLOWANCE_WINDOW_MS).toISOString();
  let used: number | null = null;
  try {
    const { count, error } = await sr
      .from(MODEL_LANE_CALLS_TABLE)
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", String(workspace?.id || ""))
      .gte("created_at", since);
    if (!error && typeof count === "number") used = count;
  } catch {
    used = null;
  }
  if (used === null) {
    return {
      status: 503,
      body: {
        ok: false,
        reason: "model_lane_allowance_unreadable",
        error: "Today's model-call count could not be read, so this was not sent to the model. "
          + "Nothing was spent — try again in a moment.",
      },
    };
  }
  if (used >= FREE_PLAN_MODEL_CALLS_PER_DAY) {
    return {
      status: 402,
      body: {
        ok: false,
        reason: "free_plan_model_calls",
        error: `Free plan: ${FREE_PLAN_MODEL_CALLS_PER_DAY} model calls in any 24 hours, and this company has used them. `
          + "It frees up as the oldest calls pass 24 hours; upgrading lifts the limit.",
        used,
        limit: FREE_PLAN_MODEL_CALLS_PER_DAY,
      },
    };
  }
  return null;
}

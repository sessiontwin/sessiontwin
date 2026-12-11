/**
 * WHAT COMMIT IS PRODUCTION RUNNING? THERE WAS NO WAY TO ASK.
 *
 * `health` returned `{ok, service, platform, ts, db}`. To establish what had
 * actually been deployed, an investigator on 2026-09-04 had to probe `workspace`
 * with guessed action names and read the difference between `400 unknown action`
 * (the action is not there) and `403 service token cannot X` (it is) as an
 * instrument. That works exactly as long as the interesting change happens to
 * add a new action name, and not one moment longer. It could not answer whether
 * a given security fix was live.
 *
 * WHY THE STAMP IS BAKED INTO THE SOURCE AND NOT READ FROM AN ENV VAR.
 * `supabase functions deploy` uploads the files on disk. It has no flag that
 * sets function env; project secrets are a SEPARATE command (`supabase secrets
 * set`), and `supabase/README.md` documents deploying a single function by hand.
 * So a secret and the bundle it describes are two independently-updatable
 * things, and the drift is silent: deploy without re-setting the secret and
 * `health` reports, with total confidence, the commit that USED to be running.
 * A marker that is confidently wrong is worse than no marker — §38 No Fiction
 * treats a fabricated status string as a defect. A literal compiled into the
 * bundle cannot drift from the bundle, because it IS the bundle.
 *
 * WHY THE CHECKED-IN VALUE IS EMPTY AND MUST STAY EMPTY.
 * A commit cannot contain its own hash. Any SHA committed here is, by
 * construction, the hash of some EARLIER commit — a lie the moment the next
 * commit lands. The repository state is therefore the honest-absent state, and
 * the value is written at build time, immediately before the upload, by the
 * thing that already runs on the deploy path.
 *
 * NOTHING IS INFERRED WHEN THE STAMP IS MISSING. There is no fallback to a
 * build timestamp dressed as a commit, no stand-in word handed back in the slot
 * where a value goes, no default that reads as a value. Missing is `null` with
 * a sibling field naming which kind of missing it is. The test that guards this
 * scans the module for exactly those stand-in literals, which is why none of
 * them appear here even in prose.
 *
 * WHAT IS DELIBERATELY NOT HERE: branch name (names unreleased work), dirty
 * file list, and any path. A hex SHA and an instant, nothing else.
 *
 * WHY THERE IS A THIRD LITERAL, AND WHY IT IS NOT A FILE LIST.
 * Measured live on 2026-09-04: a deploy went out from a tree carrying
 * uncommitted work, the build path declined to write a SHA — correctly, because
 * a SHA taken from a dirty tree names a commit the plane is NOT running — and
 * the marker collapsed to the reason meaning nobody tried. Both statements are
 * true, but they send an investigator to different places: one says the deploy
 * path never stamps, the other says this particular deploy contained work that
 * exists in no commit, so there is nothing to check out and compare. The second
 * is the one that was the case. Distinguishing them needs one more bit from the
 * build path, and one bit is what it gets: whether the tree was dirty, not
 * WHICH files were, which would leak unreleased work into a public endpoint.
 *
 * The bit cannot be inferred from the two existing literals. An empty SHA with
 * a present timestamp would have meant it — and that shape is pinned to mean
 * `never_stamped`, deliberately: reading a reason out of which OTHER field
 * happens to be populated is the same inference this module refuses everywhere
 * else. A separate literal says the thing outright.
 */

/* ---------------------------------------------------------------------------
 * @generated — the three literals below are rewritten at build time. Do not
 * hand-edit them, and do not commit a non-empty value: see the header.
 * ------------------------------------------------------------------------ */
const STAMPED_COMMIT = "";
const STAMPED_AT = "";
const STAMPED_DIRTY = "";
/* ------------------------------------------------------------------------ */

/** Why a null field is null. Never used to fill a field that has a value. */
export type BuildAbsence =
  | "never_stamped"
  | "dirty_tree"
  | "malformed_commit"
  | "malformed_build_time";

export type BuildMarker = {
  /** Short git SHA, lowercase hex. `null` means absent — never a placeholder. */
  commit: string | null;
  /** ISO-8601 instant the bundle was stamped. `null` means absent. */
  built_at: string | null;
  /** True only when `commit` carries a real value. */
  stamped: boolean;
  /** Names the absence. `null` only when nothing is missing. */
  absent_because: BuildAbsence | null;
};

/** `git rev-parse --short HEAD` output, and nothing that is not that. */
const SHA = /^[0-9a-f]{7,40}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

/**
 * The one value the build path writes into the dirty literal, and the only
 * value read as set. A flag with a single accepted spelling cannot be
 * half-believed: anything else — empty, blank, or something a hand-edit
 * invented — is NOT set, and the marker falls back to the weaker statement that
 * is still true (no stamp was written) rather than asserting a condition of the
 * tree it cannot know. An unrecognised flag never upgrades a claim.
 */
const DIRTY = "1";

/**
 * Pure, so it can be driven through every arm without a build.
 *
 * A stamp that is present but not a SHA is treated as absent, not passed
 * through. The failure mode this exists to refuse is a hand-edited or
 * half-written stamp reaching a caller as though it were a measurement.
 *
 * `dirtyRaw` is optional so that the two-argument call — every caller that
 * predates the flag — keeps meaning exactly what it meant: nothing is claimed
 * about the tree.
 *
 * WHEN THE FLAG IS SET, IT WINS, INCLUDING OVER A VALID SHA. A dirty tree makes
 * the question this marker answers unanswerable: whatever was deployed exists
 * in no commit, so no SHA describes it and no SHA may be handed back as though
 * one did. That combination cannot arise from the build path, which zeroes the
 * SHA when the tree is dirty; it can only arise from a hand-edit, and the arm
 * that refuses it is the arm that matters most.
 */
export function readBuildStamp(
  commitRaw: unknown,
  atRaw: unknown,
  dirtyRaw?: unknown,
): BuildMarker {
  const commitStr = typeof commitRaw === "string" ? commitRaw.trim() : "";
  const atStr = typeof atRaw === "string" ? atRaw.trim() : "";
  const dirty = (typeof dirtyRaw === "string" ? dirtyRaw.trim() : "") === DIRTY;

  const commitOk = !dirty && SHA.test(commitStr);
  const atOk = !dirty && ISO.test(atStr);

  const commit = commitOk ? commitStr : null;
  const built_at = atOk ? atStr : null;

  let absent_because: BuildAbsence | null = null;
  if (dirty) absent_because = "dirty_tree";
  else if (!commitOk) absent_because = commitStr === "" ? "never_stamped" : "malformed_commit";
  else if (!atOk) absent_because = "malformed_build_time";

  return { commit, built_at, stamped: commitOk, absent_because };
}

/** The marker for THIS bundle. */
export function buildMarker(): BuildMarker {
  return readBuildStamp(STAMPED_COMMIT, STAMPED_AT, STAMPED_DIRTY);
}

/** The raw literals, so a test can prove the repository state is the empty one. */
export const RAW_STAMP: { commit: string; at: string; dirty: string } = {
  commit: STAMPED_COMMIT,
  at: STAMPED_AT,
  dirty: STAMPED_DIRTY,
};

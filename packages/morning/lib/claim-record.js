/**
 * WHAT THE PLANE SAID IT RECORDED WHEN IT HANDED OVER THE LEASE.
 *
 * The claim response carries `recorded: {step, carriage, errors}`
 * (`supabase/functions/report/index.ts`, the claim action;
 * `_shared/employee-grant.ts` `GrantRecord`). Those are the plane's own two
 * best-effort writes made at claim time: the unforgeable `SkillsGranted` step
 * and the `skill_carries` rows, one per granted skill. They are best-effort by
 * design, because the lease is already taken, and the plane says so rather
 * than failing the claim: "a `skill_carries` row that never landed reads
 * downstream as 'no skill was ever carried', which is a measurement of
 * nothing, so the worker is told".
 *
 * Morning never read it. A carriage row that did not land made this worker's
 * own carriage report (`reportSkillCarriage`) come back refused ("this mission
 * was granted no such skill") with nothing on the machine or on the timeline
 * saying why, so the founder saw a refusal and no cause.
 *
 * Now the plane's own answer is surfaced twice, in its own words:
 *   · one line in the run output, the moment the claim lands;
 *   · one `note` step on the mission's timeline (the ledger Mission Control
 *     reads), titled by what did not land and carrying the plane's fixed
 *     error words, never a guess about why.
 *
 * What is NOT a finding (§38, the plane's own convention): `recorded` absent
 * (a plane that predates the field), and `null` on either write, which is NOT
 * ATTEMPTED (no rows to write), not "fine" and not "failed". Only an explicit
 * `false`, or a non-empty `errors`, is reported. Never throws.
 */

/** The part of `recorded` this machine reports, or null when there is nothing to say. */
export function claimRecordFindings(recorded) {
  if (!recorded || typeof recorded !== "object" || Array.isArray(recorded)) return null;
  const errors = Array.isArray(recorded.errors)
    ? recorded.errors.map((e) => String(e ?? "").trim()).filter(Boolean).slice(0, 10)
    : [];
  const missing = [];
  if (recorded.step === false) missing.push("the SkillsGranted step");
  if (recorded.carriage === false) missing.push("the skill_carries rows");
  if (!missing.length && !errors.length) return null;
  return { missing, errors, step: recorded.step ?? null, carriage: recorded.carriage ?? null };
}

/** One line for the run output, or null. */
export function claimRecordLine(recorded) {
  const f = claimRecordFindings(recorded);
  if (!f) return null;
  const what = f.missing.length
    ? `${f.missing.join(" and ")} did not land`
    : "a write reported an error";
  const why = f.errors.length ? ` (${f.errors.join("; ")})` : "";
  const consequence = f.carriage === false
    ? " — this worker's skill-carriage report will be refused as \"no such skill\"; that refusal is the plane's missing row, not a skill that was not carried"
    : "";
  return `  ✗ the plane's record of this grant is incomplete: ${what}${why}${consequence}`;
}

/** The timeline step for the same finding, or null. */
export function claimRecordStep(recorded) {
  const f = claimRecordFindings(recorded);
  if (!f) return null;
  const what = f.missing.length ? `${f.missing.join(" and ")} not recorded` : "grant record reported an error";
  return {
    kind: "note",
    title: `Plane's grant record incomplete at claim: ${what}`,
    detail: f.errors.length ? f.errors.join("; ") : "the claim response named no error words",
    local_event: "ClaimRecordIncomplete",
    payload: { source: "claim", recorded: { step: f.step, carriage: f.carriage, errors: f.errors } },
  };
}

/**
 * Print the line and post the step for a claim that carries a finding.
 *
 * @param {{claimed: object, pushSteps: Function, log?: Function}} args
 * @returns {Promise<{reported: false} | {reported: true, line: string, posted: {ok: boolean, error?: string}}>}
 */
export async function surfaceClaimRecord({ claimed, pushSteps, log = (s) => console.error(s) } = {}) {
  try {
    const line = claimRecordLine(claimed?.recorded);
    if (!line) return { reported: false };
    log(line);
    const step = claimRecordStep(claimed.recorded);
    let posted;
    if (!claimed?.mission_id || !claimed?.claim_token || typeof pushSteps !== "function") {
      posted = { ok: false, error: "no mission id or claim token to post the note with" };
    } else {
      posted = await Promise.resolve()
        .then(() => pushSteps(claimed.mission_id, [step], { claimToken: claimed.claim_token }))
        .catch((e) => ({ ok: false, error: String(e?.message || e) }));
    }
    if (!posted?.ok) log(`  ☁ the note about it did not reach the timeline: ${posted?.error || "unknown"}`);
    return { reported: true, line, posted: { ok: Boolean(posted?.ok), ...(posted?.ok ? {} : { error: posted?.error || "unknown" }) } };
  } catch (e) {
    return { reported: false, error: String(e?.message || e) };
  }
}

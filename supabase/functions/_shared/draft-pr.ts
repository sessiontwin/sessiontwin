/**
 * A DRAFT PULL REQUEST, ASKED FOR — the plane's half of `missions.draft_pr`.
 *
 * `morning run --draft-pr` (morning/lib/draft-pr.js) pushes a new branch
 * `morning/<mission>` to the repository's remote after a PASS and opens a
 * DRAFT pull request with the receipt as its body. A mission queued from the
 * cloud could not ask for that: the worker hands runMission named fields only.
 * This module is the two places the plane touches the opt-in:
 *
 *   · the DOOR (`start_machine_mission`): `draftPrGate(body.draft_pr)`.
 *     Absent or null is "not asked". `true` and `false` are taken as sent.
 *     Anything else — "yes", 1, "true", {} — is REFUSED with a 400 rather
 *     than guessed at: a request to send their code somewhere is not inferred
 *     from a value that only looks like a yes, and silently reading it as no
 *     would answer 200 to a founder who believes the user asked.
 *
 *   · the CLAIM (`report` claim and its heartbeat): `draftPrForWorker(row)`.
 *     Only a stored `true` travels as `true`. A row with no column yet (a
 *     plane whose migration is unpushed), a NULL, or anything else is
 *     `false`, so the worker is never told yes by an absence.
 *
 * Nothing here pushes, calls GitHub, or decides that a PR will open. The
 * worker still refuses by name when the run did not PASS, the repository has
 * no remote, or gh is not signed in.
 */

export type DraftPrGate =
  | { ok: true; value: boolean }
  | { ok: false; status: 400; body: { error: string; reason: "draft_pr_not_boolean"; accepted: [true, false] } };

/** The door's reading of `body.draft_pr`. Only a JSON boolean is an answer. */
export function draftPrGate(raw: unknown): DraftPrGate {
  if (raw === undefined || raw === null) return { ok: true, value: false };
  if (raw === true || raw === false) return { ok: true, value: raw };
  return {
    ok: false,
    status: 400,
    body: {
      error: "draft_pr must be true or false — nothing was queued. Send true to ask for a draft pull request "
        + "after a PASS (it pushes a new branch to the repository's remote), or leave it out.",
      reason: "draft_pr_not_boolean",
      accepted: [true, false],
    },
  };
}

/** What the claim tells the worker. Only a stored `true` is a yes. */
export function draftPrForWorker(row: { draft_pr?: unknown } | null | undefined): boolean {
  return row?.draft_pr === true;
}

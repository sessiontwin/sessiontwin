/**
 * The calendar's rules, with no database attached.
 *
 * docs/SOCIAL-SUPER-AGENT.md §4 · §5 · §7. Two of these functions exist to make
 * a claim impossible rather than to make a feature work:
 *
 *   · `canBeLive` — Live means the platform returned an id and a URL. Nothing
 *     else may promote a post, and in particular "the worker said ok" may not.
 *   · `isDue` — a post with no time never becomes due, so a draft the founder
 *     abandoned mid-sheet cannot be published by the clock.
 *
 * §5.2 also forbids a vocabulary: no approve / pending / in review anywhere the
 * founder can see. `SCHEDULE_IS_APPROVAL` is here so the reason travels with
 * the code, and `FORBIDDEN_STATUS_WORDS` so a test can enforce it.
 */

/** §5.1 — every status the founder may be shown. */
export const SOCIAL_POST_STATUSES = Object.freeze([
  "scheduled",
  "publishing",
  "live",
  "failed",
  "unknown",
  "blocked",
] as const);

export type SocialPostStatus = (typeof SOCIAL_POST_STATUSES)[number];

/**
 * §4 — writing a time IS the founder's approval. There is no second yes, which
 * is why there is no approval status in the list above.
 */
export const SCHEDULE_IS_APPROVAL =
  "Scheduling is the approval. Dragging a card to a new time is a new approval.";

/** §5.1 — words that must never reach the founder on the happy path. */
export const FORBIDDEN_STATUS_WORDS = Object.freeze([
  "pending approval",
  "in review",
  "awaiting approval",
  "submit for review",
]);

/** Networks the data model accepts. Connecting one is S2; naming it is not. */
export const SOCIAL_NETWORKS = Object.freeze([
  "linkedin",
  "instagram",
  "facebook",
  "x",
  "tiktok",
  "youtube",
] as const);

export const MAX_BODY_LENGTH = 5000;
export const MAX_NETWORKS = SOCIAL_NETWORKS.length;

function cleanNetworks(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : [];
  const seen = new Set<string>();
  for (const n of raw) {
    const id = String(n || "").trim().toLowerCase();
    if ((SOCIAL_NETWORKS as readonly string[]).includes(id)) seen.add(id);
  }
  return [...seen].slice(0, MAX_NETWORKS);
}

/** An ISO instant, or null. Rejects "tomorrow", NaN, and empty string alike. */
export function parseWhen(value: unknown): string | null {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toISOString();
}

export type ComposeResult =
  | { ok: true; row: Record<string, unknown> }
  | { ok: false; error: string; reason: string };

/**
 * Validate one compose-sheet submission into a row.
 *
 * A post with text and no time is NOT rejected — §7 keeps it as `blocked` with
 * a named reason, because throwing away what the user typed to punish a missing
 * field is worse product than holding it where the user can see it. It simply never
 * becomes due.
 */
export function composeSocialPost(input: Record<string, unknown> = {}): ComposeResult {
  const body = String(input.body ?? "").trim();
  if (!body) {
    return { ok: false, error: "A post needs something to say.", reason: "empty_body" };
  }
  if (body.length > MAX_BODY_LENGTH) {
    return {
      ok: false,
      error: `A post is at most ${MAX_BODY_LENGTH} characters.`,
      reason: "body_too_long",
    };
  }
  const scheduled_at = parseWhen(input.scheduled_at);
  if (input.scheduled_at && !scheduled_at) {
    return {
      ok: false,
      error: "That is not a time this calendar can read.",
      reason: "unparsable_scheduled_at",
    };
  }
  const timezone = String(input.timezone || "").trim() || "UTC";
  return {
    ok: true,
    row: {
      body,
      scheduled_at,
      timezone,
      networks: cleanNetworks(input.networks),
      status: scheduled_at ? "scheduled" : "blocked",
      blocked_reason: scheduled_at ? null : "missing_scheduled_at",
    },
  };
}

/**
 * Is this post due? Never true without a time, and never true for a status the
 * clock does not own.
 */
export function isDue(
  post: Record<string, unknown> | null | undefined,
  nowIso: string,
): boolean {
  if (!post) return false;
  if (String(post.status) !== "scheduled") return false;
  const when = parseWhen(post.scheduled_at);
  if (!when) return false;
  const now = Date.parse(nowIso);
  if (!Number.isFinite(now)) return false;
  return Date.parse(when) <= now;
}

/**
 * §4 verification. The ONLY route from an attempt to Live.
 *
 * `ok: true` with an empty id is `unknown`, not Live — a request that was sent
 * and never confirmed is a thing the founder must be told about, not a thing to
 * round up.
 */
export function verdictFromAttempt(attempt: Record<string, unknown> | null | undefined): {
  status: SocialPostStatus;
  external_post_id: string | null;
  permalink: string | null;
} {
  const id = String(attempt?.post_id ?? attempt?.external_post_id ?? "").trim();
  const url = String(attempt?.permalink ?? "").trim();
  if (attempt?.ok === true && id && url) {
    return { status: "live", external_post_id: id, permalink: url };
  }
  if (attempt?.ok === false) {
    return { status: "failed", external_post_id: id || null, permalink: url || null };
  }
  return { status: "unknown", external_post_id: id || null, permalink: url || null };
}

/** Guard for any writer: may this row carry `live`? */
export function canBeLive(post: Record<string, unknown> | null | undefined): boolean {
  return Boolean(
    String(post?.permalink ?? "").trim() && String(post?.external_post_id ?? "").trim(),
  );
}

/**
 * Drag-to-reschedule. §5.1: the new time is a new approval, so this is a
 * founder-only write and it refuses to move a post that already went out.
 *
 * A POST THAT WENT OUT ON SOME NETWORKS IS MOVED ONLY FOR THE REST.
 *
 * `failed` and `unknown` are states this accepts, and a post can be either
 * while it is already live on one of the networks it named. Moving it used to
 * put every network back on the clock, and the next tick posted the live one a
 * second time. The new row now names only the networks still owed:
 *
 *   · `liveNetworks` — the networks with a live `social_publish_attempt`, for
 *     a caller that read that table — are taken off the row's `networks`;
 *   · without it, the row is trusted as the outcome writer left it:
 *     `postUpdateFromOutcome` already narrowed `networks` to the owed set when
 *     a pass went out on some of them;
 *   · when nothing is owed — every network it named already has it — the move
 *     is refused, `nothing_left_to_publish`, rather than scheduling a post
 *     whose only possible effect is a duplicate (or, with no networks, a post
 *     that blocks on the clock and tells them to pick one the user already has).
 */
export function reschedule(
  post: Record<string, unknown> | null | undefined,
  when: unknown,
  liveNetworks: readonly string[] | null = null,
): ComposeResult {
  const scheduled_at = parseWhen(when);
  if (!scheduled_at) {
    return { ok: false, error: "That is not a time this calendar can read.", reason: "unparsable_scheduled_at" };
  }
  const status = String(post?.status || "");
  if (status === "live") {
    return {
      ok: false,
      error: "This one is already out. Moving the card would not move the post.",
      reason: "already_live",
    };
  }
  if (status === "publishing") {
    return {
      ok: false,
      error: "This one is going out right now. Wait for it to land before moving it.",
      reason: "in_flight",
    };
  }
  const named = Array.isArray(post?.networks) ? post.networks.map(String) : [];
  const live = new Set((liveNetworks || []).map(String));
  const owed = named.filter((n) => !live.has(n));
  const wentOutSomewhere = live.size > 0 || canBeLive(post);
  if (wentOutSomewhere && !owed.length) {
    return {
      ok: false,
      error: "This one is already out on every network it named. Moving the card would post it twice.",
      reason: "nothing_left_to_publish",
    };
  }
  const row: Record<string, unknown> = { scheduled_at, status: "scheduled", blocked_reason: null };
  if (owed.length !== named.length) row.networks = owed;
  return { ok: true, row };
}

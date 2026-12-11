/**
 * `social.publish` — the standing policy, the adapter contract, and the verdict.
 *
 * docs/SOCIAL-SUPER-AGENT.md §4 · §8 · §9. This module is where the founder's
 * one standing approval is turned into a decision, and it is deliberately the
 * only place that decides. Three rules it will not bend:
 *
 *   1. NO TOKEN, NO PUBLISH. A network with no `connected` account is Blocked,
 *      by name, and the post does not go out (§3: "OAuth is the token for
 *      publish — without it the Super Agent cannot post").
 *   2. NO LEAD, NO PUBLISH. `social.publish` is an effect the Social lead runs.
 *      A workspace that never hired one has nobody to run it, and the queue
 *      says so rather than publishing as the company.
 *   3. LIVE ⇔ post_id AND permalink. Not "the adapter said ok", not HTTP 200,
 *      not an empty body. `verdictFromAttempt` in `social-post-edge.ts` owns
 *      that mapping and this module does not second-guess it.
 *
 * Pure. The caller supplies rows and calls the adapter; nothing here reaches a
 * network or a database, so every branch below is reachable from a test.
 */
import { verdictFromAttempt } from "./social-post-edge.ts";

/** §8 — what any publisher must return. Three shapes, no fourth. */
export type AdapterResult =
  | { ok: true; post_id: string; permalink: string }
  | { ok: false; retryable: boolean; error: string }
  | { ok: null; error: string };

export type AdapterFn = (input: {
  network: string;
  body: string;
  media: unknown[];
  account: Record<string, unknown>;
}) => Promise<AdapterResult>;

/** Why a post did not go out. Each is a sentence the founder can act on. */
export const BLOCKED_REASONS = Object.freeze({
  no_lead: "no_lead",
  no_account: "no_account",
  token_dead: "token_dead",
  no_networks: "no_networks",
  quiet_hours: "quiet_hours",
});

export type PolicyDecision =
  | { allow: true; networks: string[] }
  | { allow: false; reason: string; error: string; needs_you: boolean; network?: string };

function connectedAccount(accounts: Record<string, unknown>[], network: string) {
  return (accounts || []).find((a) => String(a.network) === network) || null;
}

/**
 * May this post go out right now?
 *
 * `needs_you` is set only for the cases §4 names as escalations. A post that
 * simply names no network is a thing the founder can fix in the compose sheet;
 * putting it in the judgment queue would make the one queue noisy with work
 * that is not a decision (§5.5).
 */
export function decidePublish({
  post,
  lead = null,
  accounts = [],
  now = new Date().toISOString(),
}: {
  post: Record<string, unknown>;
  lead?: Record<string, unknown> | null;
  accounts?: Record<string, unknown>[];
  now?: string;
}): PolicyDecision {
  if (!lead?.id) {
    return {
      allow: false,
      reason: BLOCKED_REASONS.no_lead,
      error: "Nobody runs Social. Hire the Social Super Agent and this goes out on schedule.",
      needs_you: true,
    };
  }
  const networks = Array.isArray(post.networks) ? post.networks.map(String) : [];
  if (!networks.length) {
    return {
      allow: false,
      reason: BLOCKED_REASONS.no_networks,
      error: "This post names no network. Pick one and it goes out at its time.",
      needs_you: false,
    };
  }
  // §4: scheduled_at was set by a founder. A row that reached the clock without
  // a creator is not covered by the standing approval, whatever its status says.
  if (!post.created_by) {
    return {
      allow: false,
      reason: BLOCKED_REASONS.no_lead,
      error: "No founder approval on record for this post — it was not scheduled by a person.",
      needs_you: true,
    };
  }

  const live: string[] = [];
  for (const network of networks) {
    const account = connectedAccount(accounts, network);
    if (!account) {
      return {
        allow: false,
        network,
        reason: BLOCKED_REASONS.no_account,
        error: `Blocked — connect ${network}. Nothing goes out on a network you have not connected.`,
        needs_you: true,
      };
    }
    if (String(account.status) !== "connected") {
      return {
        allow: false,
        network,
        reason: BLOCKED_REASONS.token_dead,
        error: `${network} needs reconnecting — its access expired.`,
        needs_you: true,
      };
    }
    const expires = account.token_expires_at ? Date.parse(String(account.token_expires_at)) : NaN;
    if (Number.isFinite(expires) && expires <= Date.parse(now)) {
      return {
        allow: false,
        network,
        reason: BLOCKED_REASONS.token_dead,
        error: `${network} needs reconnecting — its access expired.`,
        needs_you: true,
      };
    }
    live.push(network);
  }
  return { allow: true, networks: live };
}

/** A 401/403 from a platform means the credential died, not that the post is bad. */
export function isAuthFailure(result: AdapterResult): boolean {
  if (result?.ok !== false) return false;
  return /\b(401|403|unauthorized|invalid[_ ]token|expired)\b/i.test(String(result.error || ""));
}

export type PublishOutcome = {
  status: "live" | "failed" | "unknown";
  attempts: Array<{
    network: string;
    status: "live" | "failed" | "unknown";
    external_post_id: string | null;
    permalink: string | null;
    error: string | null;
  }>;
  /** Networks whose credential died — the caller marks these needs_reconnect. */
  reconnect: string[];
  /**
   * The link an EARLIER pass already put on the row: a post that went live on
   * one network and not on another keeps that network's permalink while the
   * rest wait (see `postUpdateFromOutcome`). Null when the row carried none.
   */
  already_live: { permalink: string; external_post_id: string } | null;
};

/**
 * Run one post through the adapter, once per network, and fold the results.
 *
 * The fold is deliberately pessimistic, and that is the whole point: a post is
 * Live only when EVERY network it named came back with an id and a URL. Two
 * networks where one landed and one silently vanished is not a published post,
 * and calling it Live because the first one worked is exactly the arithmetic
 * that turns a partial failure into a green card.
 */
export async function publishPost({
  post,
  accounts,
  networks,
  adapter,
}: {
  post: Record<string, unknown>;
  accounts: Record<string, unknown>[];
  networks: string[];
  adapter: AdapterFn;
}): Promise<PublishOutcome> {
  const attempts: PublishOutcome["attempts"] = [];
  const reconnect: string[] = [];

  for (const network of networks) {
    const account = connectedAccount(accounts, network);
    let result: AdapterResult;
    try {
      result = await adapter({
        network,
        body: String(post.body || ""),
        // Signed URLs the publisher can fetch — never the internal ids, which
        // mean nothing outside this database.
        media: Array.isArray(post.media_urls) ? post.media_urls : [],
        account: account || {},
      });
    } catch (e) {
      // A thrown adapter is not a published post and not a refusal either — the
      // request may or may not have landed, so it is Unknown.
      result = { ok: null, error: (e as Error)?.message || "adapter threw" };
    }
    if (isAuthFailure(result)) reconnect.push(network);
    const verdict = verdictFromAttempt(result as unknown as Record<string, unknown>);
    attempts.push({
      network,
      status: verdict.status as "live" | "failed" | "unknown",
      external_post_id: verdict.external_post_id,
      permalink: verdict.permalink,
      error: result.ok === true ? null : String((result as { error?: string }).error || "") || null,
    });
  }

  let status: PublishOutcome["status"] = "live";
  if (!attempts.length) status = "unknown";
  else if (attempts.some((a) => a.status === "failed")) status = "failed";
  else if (attempts.some((a) => a.status !== "live")) status = "unknown";

  const priorLink = String(post.permalink ?? "").trim();
  const priorId = String(post.external_post_id ?? "").trim();
  const already_live = priorLink && priorId ? { permalink: priorLink, external_post_id: priorId } : null;

  return { status, attempts, reconnect, already_live };
}

/**
 * The row update for a finished post. Only a fully-live outcome is written
 * `live`, so the table's CHECK and this function agree by construction rather
 * than by care.
 *
 * A POST THAT WENT OUT ON ONE NETWORK IS NOT A POST THAT WENT OUT NOWHERE.
 *
 * Two networks, LinkedIn live and X answering 503: the pessimistic fold above
 * says `failed`, and that is right — but this function used to write that
 * failure with `permalink: null` and the row's `networks` untouched. `failed`
 * is a state `reschedule` accepts, so moving the card put both networks back
 * on the clock and the next tick posted to LinkedIn a second time, under them
 * brand. A published post cannot be recalled.
 *
 * So a partly-live outcome is still written `failed` or `unknown` (no new
 * status word: the table's CHECK and the calendar know exactly six), but:
 *
 *   · `networks` is narrowed to the networks still OWED — the ones with no
 *     live attempt — so whatever moves this card next can only send it there;
 *   · a `failed` row keeps the first live permalink and post id, so the link
 *     that already exists is not erased from the row. An `unknown` row still
 *     carries none: "Unknown must never carry a link" stands;
 *   · `blocked_reason` says which network has it and which did not get it.
 *
 * A later pass keeps the first link (`already_live`), so finishing the owed
 * networks does not overwrite the permalink of the copy that went out first.
 */
export type PostUpdate = {
  status: PublishOutcome["status"];
  permalink: string | null;
  external_post_id: string | null;
  blocked_reason: string | null;
  /** Present only when this pass narrowed the post to the networks it still owes. */
  networks?: string[];
};

export function postUpdateFromOutcome(outcome: PublishOutcome): PostUpdate {
  const liveNow = outcome.attempts.filter((a) =>
    a.status === "live" && a.permalink && a.external_post_id);
  const firstNow = liveNow[0] || null;
  const head = outcome.already_live
    || (firstNow
      ? { permalink: String(firstNow.permalink), external_post_id: String(firstNow.external_post_id) }
      : null);
  if (outcome.status === "live" && head) {
    return {
      status: "live",
      permalink: head.permalink,
      external_post_id: head.external_post_id,
      blocked_reason: null,
    };
  }
  const failure = outcome.attempts.find((a) => a.status !== "live");
  if (!liveNow.length && !outcome.already_live) {
    return {
      status: outcome.status,
      permalink: null,
      external_post_id: null,
      blocked_reason: failure?.error || null,
    };
  }
  const owed = outcome.attempts.filter((a) => a.status !== "live").map((a) => a.network);
  const keepLink = outcome.status === "failed" && head;
  const update: PostUpdate = {
    status: outcome.status,
    permalink: keepLink ? head.permalink : null,
    external_post_id: keepLink ? head.external_post_id : null,
    blocked_reason: partlyLiveReason(liveNow.map((a) => a.network), outcome.attempts) || failure?.error || null,
  };
  // Only a pass that put the post on a NEW network narrows the row; a pass
  // that landed nowhere leaves the owed set the earlier pass wrote.
  if (liveNow.length) update.networks = owed;
  return update;
}

/** "Live on linkedin. x did not get it: platform returned 503." — or null. */
function partlyLiveReason(liveNetworks: string[], attempts: PublishOutcome["attempts"]): string | null {
  if (!liveNetworks.length) return null;
  const missed = attempts
    .filter((a) => a.status !== "live")
    .map((a) => (a.status === "unknown"
      ? `${a.network} sent no confirmation`
      : `${a.network} did not get it${a.error ? `: ${a.error}` : ""}`));
  return `Live on ${liveNetworks.join(", ")}. ${missed.join("; ")}.`;
}

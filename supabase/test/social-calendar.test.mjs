/**
 * S1 — the calendar persists, moves, and cannot lie about Live.
 * docs/SOCIAL-SUPER-AGENT.md §4 · §5 · §7 · §11.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const post = await import(
  pathToFileURL(join(ROOT, "functions/_shared/social-post-edge.ts")).href
);
const ws = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
const migration = readFileSync(
  join(ROOT, "migrations/20260822101500_social_post.sql"),
  "utf8",
);

describe("what + when is the whole compose sheet", () => {
  it("takes text and a time and calls it scheduled", () => {
    const r = post.composeSocialPost({
      body: "  Shipping today.  ",
      scheduled_at: "2026-08-25T09:00:00.000Z",
      timezone: "Asia/Jerusalem",
      networks: ["linkedin", "LinkedIn", "instagram"],
    });
    assert.equal(r.ok, true);
    assert.equal(r.row.body, "Shipping today.");
    assert.equal(r.row.scheduled_at, "2026-08-25T09:00:00.000Z");
    assert.equal(r.row.timezone, "Asia/Jerusalem");
    assert.deepEqual(r.row.networks, ["linkedin", "instagram"], "deduped, lowercased");
    assert.equal(r.row.status, "scheduled");
    assert.equal(r.row.blocked_reason, null);
  });

  it("refuses an empty post rather than scheduling nothing", () => {
    const r = post.composeSocialPost({ body: "   ", scheduled_at: "2026-08-25T09:00:00Z" });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "empty_body");
  });

  it("keeps text with no time as blocked, and says which field is missing", () => {
    const r = post.composeSocialPost({ body: "Half a thought" });
    assert.equal(r.ok, true);
    assert.equal(r.row.status, "blocked");
    assert.equal(r.row.blocked_reason, "missing_scheduled_at");
    assert.equal(r.row.scheduled_at, null);
  });

  it("does not accept a time it cannot read", () => {
    const r = post.composeSocialPost({ body: "hi", scheduled_at: "next tuesday" });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "unparsable_scheduled_at");
  });

  it("drops a network the adapter has never heard of", () => {
    const r = post.composeSocialPost({
      body: "hi",
      scheduled_at: "2026-08-25T09:00:00Z",
      networks: ["linkedin", "myspace"],
    });
    assert.deepEqual(r.row.networks, ["linkedin"]);
  });
});

describe("a post with no time never becomes due", () => {
  const NOW = "2026-08-25T10:00:00.000Z";

  it("is due once its time has passed", () => {
    assert.equal(
      post.isDue({ status: "scheduled", scheduled_at: "2026-08-25T09:00:00Z" }, NOW),
      true,
    );
  });

  it("is not due before then", () => {
    assert.equal(
      post.isDue({ status: "scheduled", scheduled_at: "2026-08-25T11:00:00Z" }, NOW),
      false,
    );
  });

  it("is never due without a time — the abandoned draft cannot publish itself", () => {
    assert.equal(post.isDue({ status: "blocked", scheduled_at: null }, NOW), false);
    assert.equal(post.isDue({ status: "scheduled", scheduled_at: null }, NOW), false);
  });

  it("does not re-publish what already went out", () => {
    for (const status of ["live", "failed", "publishing", "unknown"]) {
      assert.equal(
        post.isDue({ status, scheduled_at: "2026-08-01T09:00:00Z" }, NOW),
        false,
        `${status} must not be due`,
      );
    }
  });
});

describe("Live means a permalink, and nothing else does", () => {
  it("promotes only on an id AND a url", () => {
    const v = post.verdictFromAttempt({
      ok: true,
      post_id: "urn:li:share:1",
      permalink: "https://linkedin.com/feed/update/1",
    });
    assert.equal(v.status, "live");
    assert.equal(v.permalink, "https://linkedin.com/feed/update/1");
  });

  it("calls a 200 with no id Unknown, never Live", () => {
    assert.equal(post.verdictFromAttempt({ ok: true }).status, "unknown");
    assert.equal(post.verdictFromAttempt({ ok: true, post_id: "1" }).status, "unknown");
    assert.equal(
      post.verdictFromAttempt({ ok: true, permalink: "https://x/1" }).status,
      "unknown",
    );
  });

  it("calls an adapter error Failed", () => {
    assert.equal(post.verdictFromAttempt({ ok: false, error: "401" }).status, "failed");
  });

  it("calls a missing attempt Unknown rather than assuming either way", () => {
    assert.equal(post.verdictFromAttempt(null).status, "unknown");
    assert.equal(post.verdictFromAttempt({ ok: null }).status, "unknown");
  });

  it("guards any writer: a row without both facts cannot be Live", () => {
    assert.equal(post.canBeLive({ permalink: "https://x/1", external_post_id: "1" }), true);
    assert.equal(post.canBeLive({ permalink: "https://x/1" }), false);
    assert.equal(post.canBeLive({ external_post_id: "1" }), false);
    assert.equal(post.canBeLive({ permalink: "  ", external_post_id: "1" }), false);
    assert.equal(post.canBeLive(null), false);
  });
});

describe("dragging a card is a new approval, not a request for one", () => {
  it("moves a scheduled post and keeps it scheduled", () => {
    const r = post.reschedule(
      { status: "scheduled", scheduled_at: "2026-08-25T09:00:00Z" },
      "2026-08-26T14:30:00Z",
    );
    assert.equal(r.ok, true);
    assert.equal(r.row.scheduled_at, "2026-08-26T14:30:00.000Z");
    assert.equal(r.row.status, "scheduled");
  });

  it("un-blocks a draft by giving it a time", () => {
    const r = post.reschedule(
      { status: "blocked", blocked_reason: "missing_scheduled_at" },
      "2026-08-26T14:30:00Z",
    );
    assert.equal(r.ok, true);
    assert.equal(r.row.status, "scheduled");
    assert.equal(r.row.blocked_reason, null);
  });

  it("refuses to move something that already went out", () => {
    const r = post.reschedule({ status: "live" }, "2026-08-26T14:30:00Z");
    assert.equal(r.ok, false);
    assert.equal(r.reason, "already_live");
    assert.match(r.error, /already out/);
  });

  it("refuses to move something mid-flight", () => {
    assert.equal(post.reschedule({ status: "publishing" }, "2026-08-26T14:30:00Z").reason, "in_flight");
  });
});

describe("the vocabulary the founder never sees", () => {
  it("has no approval status at all", () => {
    assert.deepEqual(
      [...post.SOCIAL_POST_STATUSES],
      ["scheduled", "publishing", "live", "failed", "unknown", "blocked"],
    );
  });

  it("keeps review words out of the calendar's own module", () => {
    // Comments blanked first: a docstring is allowed to NAME the ban, and a
    // scan that reads prose as product copy would have to choose between an
    // unexplained rule and a false failure.
    const src = readFileSync(join(ROOT, "functions/_shared/social-post-edge.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, " ")
      .replace(/\/\/[^\n]*/g, " ")
      .toLowerCase();
    for (const word of post.FORBIDDEN_STATUS_WORDS) {
      const hits = src.split(word).length - 1;
      assert.equal(hits, 1, `"${word}" appears ${hits}× in code — it may only be listed as forbidden`);
    }
  });

  it("offers no approve action on the edge", () => {
    assert.doesNotMatch(ws, /action === "social_post_approve"/);
    assert.doesNotMatch(ws, /action === "approve_social/);
  });
});

describe("the table refuses the lie even if a handler stops checking", () => {
  it("cannot store Live without a permalink and an id", () => {
    assert.match(
      migration,
      /check \(status <> 'live' or \(permalink is not null and external_post_id is not null\)\)/,
    );
  });

  it("cannot store a scheduled post with no time", () => {
    assert.match(migration, /check \(status = 'blocked' or scheduled_at is not null\)/);
  });

  it("is workspace-scoped and fails closed", () => {
    assert.match(migration, /workspace_id uuid not null references public\.workspaces/);
    assert.match(migration, /enable row level security/);
    assert.match(migration, /social_post_anon_deny[\s\S]*using \(false\)/);
    assert.match(migration, /social_post_authenticated_deny[\s\S]*using \(false\)/);
  });

  it("only lists the six statuses the founder may see", () => {
    assert.match(
      migration,
      /check \(status in \('scheduled', 'publishing', 'live', 'failed', 'unknown', 'blocked'\)\)/,
    );
  });
});

describe("the edge scopes every read and write to one workspace", () => {
  it("scopes every social query to one workspace", () => {
    // Counted over the whole file rather than a slice: a handler added later
    // must be caught too, and an exact count would only pin today's layout.
    const CHAIN = /\.from\("(social_post|social_account|social_publish_attempt|social_media|social_slot)"\)([\s\S]{0,900}?);/g;
    const unscoped = [];
    let m;
    while ((m = CHAIN.exec(ws))) {
      const [, table, chain] = m;
      // An insert carries workspace_id in the row rather than in a filter.
      // A write carries the tenant in the ROW; a read carries it in a filter.
      // Both count — what must never happen is neither.
      const scoped = chain.includes('.eq("workspace_id", workspaceId)')
        || /(insert|upsert)\(\{[\s\S]*?workspace_id: workspaceId/.test(chain);
      if (!scoped) unscoped.push(`${table}: ${chain.slice(0, 90).replace(/\s+/g, " ")}`);
    }
    assert.deepEqual(unscoped, [], `every social query must name the workspace:\n  ${unscoped.join("\n  ")}`);
  });

  it("reaches the permission gate before writing", () => {
    const create = ws.slice(ws.indexOf('action === "social_post_create"'));
    const gate = create.indexOf("requireOwnerMutation");
    const write = create.indexOf('from("social_post").insert');
    assert.ok(gate > -1 && write > gate, "iam must run before the insert");
  });

  it("sanitizes rows and downgrades an unopenable Live to Unknown", () => {
    assert.match(ws, /function publicSocialPost/);
    assert.match(ws, /claimsLive && !canBeLive\(row\) \? "unknown" : row\.status/);
    assert.doesNotMatch(ws, /created_by: row\.created_by/);
  });
});

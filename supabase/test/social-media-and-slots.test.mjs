/**
 * Photos, videos, and fixed hours — the founder's own description of the
 * product: "I schedule posts and it publishes automatically at set times, from
 * the descriptions and images or videos I gave it."
 *
 * docs/SOCIAL-SUPER-AGENT.md §3 · §5.2 · §6 · §8 · §13.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const media = await import(pathToFileURL(join(ROOT, "functions/_shared/social-media-edge.ts")).href);
const slot = await import(pathToFileURL(join(ROOT, "functions/_shared/social-slot-edge.ts")).href);
const ws = readFileSync(join(ROOT, "functions/workspace/index.ts"), "utf8");
const mediaSql = readFileSync(join(ROOT, "migrations/20260822133000_social_media.sql"), "utf8");
const slotSql = readFileSync(join(ROOT, "migrations/20260822140000_social_slot.sql"), "utf8");

describe("what the user can attach", () => {
  it("takes the photo and video types the networks accept", () => {
    assert.equal(media.planUpload("image/jpeg", 1024).kind, "image");
    assert.equal(media.planUpload("video/mp4", 1024).kind, "video");
    assert.equal(media.planUpload("video/quicktime", 1024).ext, "mov");
  });

  it("refuses a type it cannot publish, and names what it can", () => {
    const r = media.planUpload("application/pdf", 1024);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "unsupported_type");
    assert.match(r.error, /JPEG, PNG, WebP, GIF, MP4 and MOV/);
  });

  it("refuses an oversized file before a byte moves", () => {
    const r = media.planUpload("image/png", 50 * 1024 * 1024);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "too_large");
    assert.match(r.error, /8 MB/);
    // Video gets its own, larger ceiling.
    assert.equal(media.planUpload("video/mp4", 50 * 1024 * 1024).ok, true);
    assert.equal(media.planUpload("video/mp4", 500 * 1024 * 1024).reason, "too_large");
  });

  it("refuses a file whose size did not come through", () => {
    assert.equal(media.planUpload("image/png", 0).reason, "unknown_size");
    assert.equal(media.planUpload("image/png", "big").reason, "unknown_size");
  });

  it("puts every file behind its own workspace prefix", () => {
    assert.equal(media.storagePath("ws-1", "m-1", "jpg"), "ws-1/m-1.jpg");
  });
});

describe("an upload that did not finish cannot be scheduled", () => {
  const ready = { id: "m1", status: "ready", kind: "image" };

  it("accepts media that actually arrived", () => {
    assert.equal(media.checkPostMedia([ready], ["linkedin"]).ok, true);
  });

  it("refuses a pending file rather than scheduling against bytes that may not exist", () => {
    const r = media.checkPostMedia([{ id: "m1", status: "pending", kind: "image" }], ["linkedin"]);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "media_not_ready");
    assert.match(r.error, /did not finish/);
  });

  it("says how many of them failed when only some did", () => {
    const r = media.checkPostMedia([ready, { id: "m2", status: "failed", kind: "image" }], ["linkedin"]);
    assert.match(r.error, /1 of 2/);
  });

  it("refuses Instagram with no photo — at compose, not at 09:00", () => {
    const r = media.checkPostMedia([], ["instagram"]);
    assert.equal(r.ok, false);
    assert.equal(r.reason, "media_required");
    assert.match(r.error, /instagram/);
    // Text-only is fine where the network allows it.
    assert.equal(media.checkPostMedia([], ["linkedin"]).ok, true);
  });

  it("checks media again at publish time, and blocks rather than posting text", () => {
    const due = ws.slice(ws.indexOf('action === "social_publish_due"'));
    assert.match(due, /const ready = checkPostMedia\(rows \|\| \[\], decision\.networks\);/);
    assert.match(due, /reason: ready\.reason/);
  });
});

describe("the upload is only 'ready' after someone looked", () => {
  it("records a pending row when the upload is merely allowed", () => {
    const up = ws.slice(ws.indexOf('action === "social_media_upload_url"'), ws.indexOf('action === "social_media_confirm"'));
    assert.match(up, /status: "pending"/);
    assert.match(up, /createSignedUploadUrl/);
    assert.doesNotMatch(up, /status: "ready"/, "nothing is ready before the bytes arrive");
  });

  it("checks the bucket before claiming the file is there", () => {
    const confirm = ws.slice(ws.indexOf('action === "social_media_confirm"'), ws.indexOf('action === "social_post_list"'));
    const look = confirm.indexOf(".list(prefix");
    const claim = confirm.indexOf('status: "ready"');
    assert.ok(look > -1 && claim > look, "look in storage before marking ready");
    assert.match(confirm, /reason: "object_missing"/);
    assert.match(confirm, /status: "failed"/);
  });

  it("hands the publisher a short-lived signed URL, not a public file", () => {
    assert.match(ws, /const SOCIAL_MEDIA_URL_TTL_SEC = \d+;/);
    assert.match(ws, /createSignedUrl\(String\(row\.storage_path\), SOCIAL_MEDIA_URL_TTL_SEC\)/);
    assert.match(mediaSql, /values \('social-media', 'social-media', false\)/, "the bucket is private");
  });

  it("will not publish half the attachments", () => {
    assert.match(ws, /reason: "media_unreadable"/);
    assert.match(ws, /mediaUrls\.length !== \(rows \|\| \[\]\)\.length/);
  });

  it("cannot store ready without a confirmation timestamp", () => {
    assert.match(mediaSql, /check \(status <> 'ready' or confirmed_at is not null\)/);
    assert.match(mediaSql, /enable row level security/);
  });
});

describe("fixed hours", () => {
  const TUE_9_JLM = { weekday: 1, hour: 9, minute: 0, timezone: "Asia/Jerusalem", active: true };

  it("resolves a weekly slot to a real instant", () => {
    // Tuesday 09:00 Jerusalem in August (UTC+3) is 06:00Z.
    assert.equal(slot.nextSlot([TUE_9_JLM], "2026-08-24T12:00:00Z")?.at ?? null, "2026-08-25T06:00:00.000Z");
  });

  it("survives daylight saving instead of drifting an hour twice a year", () => {
    // The same 09:00 local is a different instant in winter (UTC+2).
    assert.equal(slot.zoneOffsetMinutes(new Date("2026-01-15T12:00:00Z"), "Asia/Jerusalem"), 120);
    assert.equal(slot.zoneOffsetMinutes(new Date("2026-07-15T12:00:00Z"), "Asia/Jerusalem"), 180);
    const winter = slot.nextSlot([TUE_9_JLM], "2026-01-12T12:00:00Z")?.at ?? null;
    assert.equal(winter, "2026-01-13T07:00:00.000Z", "09:00 local, not a fixed UTC hour");
  });

  it("skips an hour that is already taken instead of stacking two posts on it", () => {
    const taken = ["2026-08-25T06:00:00.000Z"];
    const next = slot.nextSlot([TUE_9_JLM], "2026-08-24T12:00:00Z", taken)?.at ?? null;
    assert.equal(next, "2026-09-01T06:00:00.000Z", "the following Tuesday");
  });

  it("picks the soonest of several slots", () => {
    const slots = [TUE_9_JLM, { ...TUE_9_JLM, weekday: 0, hour: 8 }];
    assert.equal(slot.nextSlot(slots, "2026-08-24T00:00:00Z")?.at ?? null, "2026-08-24T05:00:00.000Z");
  });

  it("ignores a retired slot", () => {
    assert.equal(slot.nextSlot([{ ...TUE_9_JLM, active: false }], "2026-08-24T12:00:00Z"), null);
  });

  it("says nothing rather than guessing when there are no slots", () => {
    assert.equal(slot.nextSlot([], "2026-08-24T12:00:00Z"), null);
    assert.equal(slot.nextSlot([TUE_9_JLM], "not a time"), null);
  });

  it("refuses a timezone it does not know instead of silently using UTC", () => {
    const r = slot.composeSlot({ weekday: 1, hour: 9, timezone: "Middle/Earth" });
    assert.equal(r.ok, false);
    assert.equal(r.reason, "unknown_timezone");
    assert.equal(slot.composeSlot({ weekday: 1, hour: 9, timezone: "" }).reason, "unknown_timezone");
  });

  it("refuses a time that is not one", () => {
    assert.equal(slot.composeSlot({ weekday: 9, hour: 9, timezone: "UTC" }).reason, "bad_weekday");
    assert.equal(slot.composeSlot({ weekday: 1, hour: 25, timezone: "UTC" }).reason, "bad_time");
    assert.equal(slot.composeSlot({ weekday: 1, hour: 9, minute: 99, timezone: "UTC" }).reason, "bad_time");
  });

  it("reads back as words the user recognises", () => {
    assert.equal(slot.slotLabel(TUE_9_JLM), "Tue 09:00 Asia/Jerusalem");
  });
});

describe("a rhythm is not a content calendar", () => {
  it("generates no words — §13 forbids auto-generated calendars", () => {
    const src = readFileSync(join(ROOT, "functions/_shared/social-slot-edge.ts"), "utf8");
    assert.doesNotMatch(src, /body:|post:|generate|draft/i);
    assert.match(slotSql, /a slot never invents a post/i);
  });

  it("only fills a slot with something the user wrote", () => {
    const create = ws.slice(ws.indexOf('action === "social_post_create"'), ws.indexOf('action === "social_post_reschedule"'));
    // use_next_slot resolves a TIME; the body still comes from their request.
    assert.match(create, /if \(!requestedAt && body\.use_next_slot\)/);
    assert.match(create, /body: body\.body/);
    assert.match(create, /reason: "no_free_slot"/);
  });

  it("says which is wrong: no slots at all, or all of them taken", () => {
    const create = ws.slice(ws.indexOf('action === "social_post_create"'), ws.indexOf('action === "social_post_reschedule"'));
    assert.match(create, /Every fixed hour in the next two weeks is taken/);
    assert.match(create, /You have no fixed hours yet/);
  });

  it("retires a fixed hour and keeps the posts already in it", () => {
    const retire = ws.slice(ws.indexOf('action === "social_slot_retire"'));
    assert.match(retire, /active: false/);
    assert.match(retire, /Posts already scheduled at that time keep it/);
  });

  it("cannot hold two slots claiming the same hour", () => {
    assert.match(slotSql, /unique \(workspace_id, weekday, hour, minute\)/);
    assert.match(ws, /reason: "slot_exists"/);
  });
});

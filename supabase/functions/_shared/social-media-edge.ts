/**
 * What may be uploaded, and what each network needs. Pure.
 *
 * docs/SOCIAL-SUPER-AGENT.md §5.2 · §8. Two jobs, and the second is the one
 * that earns its place:
 *
 *   1. Refuse a file this product cannot publish, at upload time, while the
 *      founder is still looking at the screen.
 *   2. Refuse to SCHEDULE a post whose networks require media it does not have
 *      — §8 says Instagram and TikTok are media-only. Discovering that at
 *      09:00 on the day, from a platform rejection, is the worst possible time
 *      to learn it, and "required media missing for that network" is named in
 *      §4 as a Needs You case precisely because it must not be a silent skip.
 */

export const MEDIA_BUCKET = "social-media";

/** Types the publisher can actually carry. Anything else is refused by name. */
export const ALLOWED_MEDIA = Object.freeze({
  "image/jpeg": { kind: "image", ext: "jpg" },
  "image/png": { kind: "image", ext: "png" },
  "image/webp": { kind: "image", ext: "webp" },
  "image/gif": { kind: "image", ext: "gif" },
  "video/mp4": { kind: "video", ext: "mp4" },
  "video/quicktime": { kind: "video", ext: "mov" },
} as Record<string, { kind: "image" | "video"; ext: string }>);

/**
 * Caps, chosen from the tightest MVP network rather than the loosest.
 *
 * A file that this product accepts and LinkedIn then rejects has only moved
 * the failure later, to a moment the founder is not watching.
 */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

/** §8 — networks that will not accept a text-only post. */
export const MEDIA_REQUIRED_NETWORKS = Object.freeze(["instagram", "tiktok"]);

/** §8 — networks that take a single image only, no video, in MVP. */
export const VIDEO_CAPABLE_NETWORKS = Object.freeze(["instagram", "tiktok", "youtube", "facebook", "x", "linkedin"]);

export type UploadPlan =
  | { ok: true; kind: "image" | "video"; ext: string; max_bytes: number }
  | { ok: false; error: string; reason: string };

/**
 * May this file be uploaded at all?
 *
 * @param mimeType the browser's declared type
 * @param byteSize declared size — checked here so an oversized upload is
 *   refused before a signed URL is minted, not after 200 MB have moved
 */
export function planUpload(mimeType: unknown, byteSize: unknown): UploadPlan {
  const mime = String(mimeType || "").trim().toLowerCase();
  const spec = ALLOWED_MEDIA[mime];
  if (!spec) {
    return {
      ok: false,
      reason: "unsupported_type",
      error: `This product can publish JPEG, PNG, WebP, GIF, MP4 and MOV. ${mime || "That file"} is not one of them.`,
    };
  }
  const max = spec.kind === "video" ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  const size = Number(byteSize);
  if (!Number.isFinite(size) || size <= 0) {
    return { ok: false, reason: "unknown_size", error: "The file's size did not come through — nothing was uploaded." };
  }
  if (size > max) {
    const mb = Math.floor(max / (1024 * 1024));
    return {
      ok: false,
      reason: "too_large",
      error: `That ${spec.kind} is larger than ${mb} MB, which is more than the networks accept.`,
    };
  }
  return { ok: true, kind: spec.kind, ext: spec.ext, max_bytes: max };
}

/** `<workspace_id>/<media_id>.<ext>` — tenant prefix first, always. */
export function storagePath(workspaceId: string, mediaId: string, ext: string): string {
  return `${String(workspaceId)}/${String(mediaId)}.${String(ext)}`;
}

export type MediaCheck =
  | { ok: true; media: Record<string, unknown>[] }
  | { ok: false; error: string; reason: string };

/**
 * Are these media rows usable for these networks, right now?
 *
 * A `pending` row is NOT usable: the bytes may never have arrived. Saying so at
 * compose time is the whole point — the alternative is a post that looks
 * scheduled and cannot go out.
 */
export function checkPostMedia(
  media: Record<string, unknown>[],
  networks: string[],
): MediaCheck {
  const rows = media || [];
  const notReady = rows.filter((m) => String(m.status) !== "ready");
  if (notReady.length) {
    return {
      ok: false,
      reason: "media_not_ready",
      error: notReady.length === rows.length
        ? "The upload did not finish. Try the file again — nothing was scheduled."
        : `${notReady.length} of ${rows.length} files did not finish uploading.`,
    };
  }
  const needsMedia = (networks || []).filter((n) => MEDIA_REQUIRED_NETWORKS.includes(String(n)));
  if (needsMedia.length && !rows.length) {
    return {
      ok: false,
      reason: "media_required",
      error: `${needsMedia.join(" and ")} will not take a post without a photo or video. Add one, or unpick that network.`,
    };
  }
  const hasVideo = rows.some((m) => String(m.kind) === "video");
  if (hasVideo) {
    const cannot = (networks || []).filter((n) => !VIDEO_CAPABLE_NETWORKS.includes(String(n)));
    if (cannot.length) {
      return {
        ok: false,
        reason: "video_unsupported",
        error: `${cannot.join(" and ")} cannot take a video in this version.`,
      };
    }
  }
  return { ok: true, media: rows };
}

/** What the browser sees. The storage path is not a secret, but it is not useful either. */
export function publicSocialMedia(row: Record<string, unknown>) {
  return {
    id: row.id,
    kind: row.kind,
    mime_type: row.mime_type,
    byte_size: row.byte_size ?? null,
    status: row.status,
    created_at: row.created_at ?? null,
  };
}

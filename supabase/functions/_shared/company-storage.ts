/**
 * A DELETED COMPANY'S FILES LEAVE WITH IT.
 *
 * `delete_workspace` (and `delete_account`, which routes into it) removes a
 * company with one statement on `workspaces`, and every tenant table cascades.
 * Files are not rows: an object in Supabase Storage is not referenced by a
 * foreign key, so the cascade removed the `social_media` rows and left the
 * uploaded images and videos in the bucket — personal data surviving the
 * deletion (the 2026-09-27 data-map draft, §3.1, question 2; the
 * retention inventory in 20260927150000 names the same gap).
 *
 * THE BUCKETS, enumerated from the code and the migrations, not guessed. The
 * only `insert into storage.buckets` in supabase/migrations is
 * `social-media` (20260822133000_social_media.sql), and the only
 * `sr.storage.from(...)` calls in supabase/functions all name `MEDIA_BUCKET`
 * (social-media-edge.ts), whose keys are minted by `storagePath()` as
 * `<workspace_id>/<media_id>.<ext>`. A bucket added later is not covered until
 * it is added to `COMPANY_STORAGE_BUCKETS` below; the suite
 * `a-deleted-companys-files-leave-with-it.test.mjs` scans the migrations and
 * the functions for bucket names and fails when one is missing here.
 *
 * THE ORDER: files FIRST, rows after. If the files cannot all be removed, the
 * caller deletes no row and answers with an error — the company, its
 * `social_media` rows and the owner's ability to retry all remain. The other
 * order would be unrecoverable: with the rows gone, the owner no longer has a
 * company to call `delete_workspace` on, and nothing on this plane would ever
 * look for the files again. The cost of files-first, named: a failure part
 * way through leaves some files removed and the rows still pointing at them
 * (a `social_media` row whose object is gone). The deletion was asked for, so
 * that is the lesser harm, and the retry removes the rest.
 *
 * THE SCOPE is exactly one company: the listing prefix is `<workspace_id>/`
 * WITH the trailing slash, so company `abc` never lists `abc2/...`. An id that
 * is empty or carries anything outside [A-Za-z0-9-] — a `/` would widen or
 * shift the prefix, and `%` / `_` are LIKE wildcards in the platform's
 * `storage.search` — is refused before any call.
 *
 * FAIL CLOSED: a listing error, a removal error, a removal that answers with
 * neither data nor error, or a re-listing that still finds files for the
 * company is a failure carrying the bucket, the stage and the error. Nothing
 * is swallowed.
 *
 * NOT done here, named: an upload whose signed URL was issued before the
 * deletion and whose PUT lands after this sweep writes an object under a
 * company that no longer exists. Signed upload URLs are short-lived, and
 * nothing on this plane sweeps for that case today.
 *
 * Objects are removed through the Storage API (`remove`), never by deleting
 * rows of `storage.objects` in SQL — that would leave the bytes in the
 * backing store. `storage` is duck-typed so this runs under `node --test`
 * against a stub, for the reason deletion.ts gives.
 */
import { MEDIA_BUCKET } from "./social-media-edge.ts";
import { sliceChars } from "./char-length.ts";

/** Every bucket that holds per-company files, and how its keys are prefixed. */
export const COMPANY_STORAGE_BUCKETS: readonly { bucket: string; keyedBy: string }[] = Object.freeze([
  { bucket: MEDIA_BUCKET, keyedBy: "<workspace_id>/<media_id>.<ext> — storagePath(), social-media-edge.ts" },
]);

type StorageError = { message?: string } | null | undefined;
type ListedEntry = { name?: string; id?: string | null };
type Bucket = {
  list: (path: string, opts?: Record<string, unknown>) => Promise<{ data: ListedEntry[] | null; error: StorageError }>;
  remove: (paths: string[]) => Promise<{ data: unknown[] | null; error: StorageError }>;
};
export type StorageClient = { from: (bucket: string) => Bucket };

export type StorageRemoval =
  | { ok: true; removed: Record<string, number> }
  | { ok: false; bucket: string | null; stage: string; error: string; removed: Record<string, number> };

const PAGE = 1000; // the Storage API's page and removal limit
const MAX_DEPTH = 8;

/** `<workspace_id>/` — the one prefix a company's files live under, or null when the id is unsafe. */
export function companyStoragePrefix(workspaceId: unknown): string | null {
  const id = typeof workspaceId === "string" ? workspaceId : "";
  if (!/^[A-Za-z0-9-]+$/.test(id)) return null;
  return `${id}/`;
}

const msg = (e: StorageError | unknown, fallback: string) =>
  sliceChars(String((e as { message?: string })?.message || fallback), 300);

/** Every object key under `folder` (which ends in "/"), paginated, folders walked. */
async function listKeys(bucket: Bucket, folder: string, depth = 0): Promise<{ keys: string[] } | { error: string }> {
  if (depth > MAX_DEPTH) return { error: `folders nested deeper than ${MAX_DEPTH} under ${folder}` };
  const keys: string[] = [];
  for (let offset = 0; ; offset += PAGE) {
    let res;
    try {
      res = await bucket.list(folder, { limit: PAGE, offset, sortBy: { column: "name", order: "asc" } });
    } catch (e) {
      return { error: msg(e, "the storage listing threw") };
    }
    if (res?.error) return { error: msg(res.error, "the storage listing failed") };
    if (!Array.isArray(res?.data)) return { error: "the storage listing returned no entries array" };
    for (const entry of res.data) {
      const name = String(entry?.name ?? "");
      if (!name || name.includes("/")) return { error: `the storage listing returned an unusable name under ${folder}` };
      /* A folder comes back with a null id (the platform's placeholder). */
      if (entry.id == null) {
        const inner = await listKeys(bucket, `${folder}${name}/`, depth + 1);
        if ("error" in inner) return inner;
        keys.push(...inner.keys);
      } else {
        keys.push(`${folder}${name}`);
      }
    }
    if (res.data.length < PAGE) return { keys };
  }
}

/**
 * Remove every object this company holds in every bucket in
 * `COMPANY_STORAGE_BUCKETS`, then list again to prove none is left.
 * Called BEFORE the company's rows are deleted; a `{ ok: false }` means the
 * caller deletes nothing.
 */
export async function removeCompanyStorage(storage: StorageClient, workspaceId: unknown): Promise<StorageRemoval> {
  const removed: Record<string, number> = {};
  const prefix = companyStoragePrefix(workspaceId);
  if (!prefix) {
    return { ok: false, bucket: null, stage: "prefix", error: "the company id is not a safe storage prefix", removed };
  }
  for (const { bucket: name } of COMPANY_STORAGE_BUCKETS) {
    removed[name] = 0;
    let bucket: Bucket;
    try {
      bucket = storage.from(name);
    } catch (e) {
      return { ok: false, bucket: name, stage: "list", error: msg(e, "the storage client threw"), removed };
    }
    const listed = await listKeys(bucket, prefix);
    if ("error" in listed) return { ok: false, bucket: name, stage: "list", error: listed.error, removed };
    for (const key of listed.keys) {
      /* Built from the prefix above, so this cannot fail — kept because a
       * removal outside the company is the one mistake this file exists to
       * never make. */
      if (!key.startsWith(prefix)) {
        return { ok: false, bucket: name, stage: "list", error: "a listed key is outside this company", removed };
      }
    }
    for (let i = 0; i < listed.keys.length; i += PAGE) {
      const chunk = listed.keys.slice(i, i + PAGE);
      let res;
      try {
        res = await bucket.remove(chunk);
      } catch (e) {
        return { ok: false, bucket: name, stage: "remove", error: msg(e, "the storage removal threw"), removed };
      }
      if (res?.error) return { ok: false, bucket: name, stage: "remove", error: msg(res.error, "the storage removal failed"), removed };
      if (!Array.isArray(res?.data)) {
        return { ok: false, bucket: name, stage: "remove", error: "the storage removal answered with no result", removed };
      }
      removed[name] += chunk.length;
    }
    /* LOOK AFTER REMOVING. A removal that answered without error is not the
     * files being gone; the listing is. */
    const after = await listKeys(bucket, prefix);
    if ("error" in after) return { ok: false, bucket: name, stage: "verify", error: after.error, removed };
    if (after.keys.length) {
      return {
        ok: false, bucket: name, stage: "verify",
        error: `${after.keys.length} file(s) are still in the bucket after removal`, removed,
      };
    }
  }
  return { ok: true, removed };
}

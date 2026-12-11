/**
 * Phase 2 — browser talks to 127.0.0.1 only.
 * Helper is a local double-click / URL-scheme open. Token is never in this file.
 */

export const HELPER_SCHEME = "sessiontwin-connect";
export const HELPER_OPEN_HREF = `${HELPER_SCHEME}://start`;
/* One folder, zipped: the helper and the worker tarball beside it.
 * Built into dist/ by bin/bundle-worker.js; a deploy refuses to ship without it. */
export const HELPER_DOWNLOAD_HREF = "/helper/SessionTwin-Connect.zip";

export function helperOpenHref() {
  return HELPER_OPEN_HREF;
}

export function helperDownloadHref() {
  return HELPER_DOWNLOAD_HREF;
}

/** Parse git remote URLs into normalized owner/name (lowercase). Isomorphic — no node imports. */

/**
 * The only shape GitHub actually issues: two segments, each of
 * `[A-Za-z0-9._-]`. Anchored, because an unanchored test is a test of a
 * substring.
 */
const FULL_NAME = /^[a-z0-9._-]+\/[a-z0-9._-]+$/;

/**
 * `owner/name`, or null.
 *
 * IT REJECTS. It used to TRUNCATE, and the difference was a real hole.
 *
 *   normalizeFullName("acme/allowed/../../victim/x")  ->  "acme/allowed"
 *
 * `s.split("/", 2)` keeps the first two segments and throws the rest away, so
 * the allowlist was handed a string that matched while the CALLER kept the
 * original. `functions/repo/entry.js` interpolates that original straight into
 * `https://api.github.com/repos/${repo}`, and `fetch`/`URL` resolve the dot
 * segments — so an allowlisted `acme/allowed` became a request to
 * `victim-org/private-repo`, carrying the platform PAT, returning existence and
 * the token's effective permissions. Variants steered off `/repos` entirely
 * (`.../../../user`, `.../../../orgs/<victim>/repos`).
 *
 * A normaliser that silently discards part of its input is a normaliser that
 * answers a different question than the one it was asked. Anything that is not
 * exactly two well-formed segments is now `null`, and every caller already
 * treats `null` as "not a repository".
 *
 * `.git` is stripped first because that suffix is part of how a remote URL
 * spells a name, not part of the name.
 */
export function normalizeFullName(repo) {
  const s = String(repo || "").trim().toLowerCase().replace(/\.git$/, "");
  if (!s || !FULL_NAME.test(s)) return null;
  const [owner, name] = s.split("/");
  /* Guarded even though the character class already excludes them: `.` and
   * `..` are legal `[a-z0-9._-]+` and are exactly the two names that make a
   * path traversal. */
  if (owner === "." || owner === ".." || name === "." || name === "..") return null;
  return `${owner}/${name}`;
}

/** @param {string} url */
export function parseRemoteUrl(url) {
  const s = String(url || "").trim().replace(/\.git$/, "");
  if (!s) return null;

  const scp = s.match(/^[^@]+@[^:]+:([^/]+)\/(.+)$/);
  if (scp) return normalizeFullName(`${scp[1]}/${scp[2]}`);

  try {
    const u = new URL(s.includes("://") ? s : `https://${s}`);
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length >= 2) {
      return normalizeFullName(`${parts[parts.length - 2]}/${parts[parts.length - 1]}`);
    }
  } catch {
    /* fall through */
  }

  const slash = s.match(/([^/]+\/[^/]+)$/);
  return slash ? normalizeFullName(slash[1]) : null;
}

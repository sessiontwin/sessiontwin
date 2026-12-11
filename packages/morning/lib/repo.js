import { git } from "./git.js";
import { basename } from "node:path";

/**
 * A repo id from path segments: every segment, lower-cased, joined with "/".
 * The plane's `normalizeRepoId` (sessiontwin/supabase/functions/_shared/claim.ts)
 * keeps the whole path — `grp/sub/app` stays `grp/sub/app` — and matches it
 * exactly, so the Mac announces the whole path too, never the last two
 * segments: those would merge `grp1/sub/app` and `grp2/sub/app` into one id.
 * @param {string[]} segments
 */
function repoId(segments) {
  const parts = segments.filter(Boolean);
  if (parts.length < 2 || parts.some((p) => p.includes("@"))) return null;
  return parts.join("/").replace(/\.git$/, "").toLowerCase();
}

/** @param {string} url */
export function parseRemoteUrl(url) {
  const s = String(url || "").trim().replace(/\.git$/, "");
  if (!s) return null;

  // scp syntax (`user@host:path`) only when there is no scheme:
  // `ssh://git@ssh.github.com:443/acme/app` matches it too, and read that way
  // its port became the owner ("443/acme/app").
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  if (!hasScheme) {
    const scp = s.match(/^[^@/]+@[^:/]+:(.+)$/);
    if (scp) return repoId(scp[1].split("/"));
  }

  try {
    const u = new URL(hasScheme ? s : `https://${s}`);
    const parts = u.pathname.split("/");
    // A network remote (ssh://, https://, git://): the whole path after the
    // host, the same rule as the scp form above, so both forms of one repo
    // name one identity. Anything else is a local path, where the last two
    // directories stand in for owner/name, as they always have.
    if (hasScheme && u.protocol !== "file:") return repoId(parts);
    return repoId(parts.filter(Boolean).slice(-2));
  } catch {
    /* fall through */
  }

  return null;
}

/** @param {string} repoPath */
export function resolveRepoIdentity(repoPath) {
  try {
    const url = git(repoPath, ["remote", "get-url", "origin"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return parseRemoteUrl(url) || basename(repoPath);
  } catch {
    return basename(repoPath);
  }
}

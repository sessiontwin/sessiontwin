/**
 * Social Super Agent — founder-facing copy and the one department id.
 *
 * docs/SOCIAL-SUPER-AGENT.md §2 · §3. The founder language is settled: an
 * employee IS a Super Agent, and hiring Social IS hiring the person who runs
 * Social. Nothing here may offer to "promote a specialist later", and nothing
 * here may say approve / pending / in review — §5.2 forbids that vocabulary on
 * the happy path, and the cheapest way to keep it out of the product is to
 * keep the words out of the module the product renders from.
 */

export const SOCIAL_DEPARTMENT_ID = "social";

/** The role title stamped at hire. Matches `_shared/social-lead-edge.ts`. */
export const SOCIAL_ROLE_TITLE = "Social Super Agent";

/** @param {string|null|undefined} departmentId */
export function isSocialDepartment(departmentId) {
  return String(departmentId || "").trim() === SOCIAL_DEPARTMENT_ID;
}

/**
 * The one sentence the Hire card makes. §2.
 * No approval vocabulary, no promise that a post is live.
 */
export const SOCIAL_HIRE_PROMISE =
  "You set what and when. They publish. No approval loop.";

/**
 * Authority line on the offer step.
 *
 * Social has no "Specialist" branch: the founder is not choosing between a
 * lead and a specialist, so the copy does not present a choice the user does not
 * have.
 */
export function socialAuthorityCopy() {
  return "Runs Social — owns the outcome. Hiring them is hiring the lead; there is nothing to promote later.";
}

/**
 * What the founder is told about publishing at the moment of hire.
 *
 * §2: "If Social is hired but no network is connected: person is real, calendar
 * is usable, publish is Blocked — connect LinkedIn (named). Not green-empty."
 * Hire happens before Connect, so this always reports the blocked state rather
 * than implying a post can go out.
 */
export function socialFirstWorkCopy() {
  return "Publishing needs a connected account. Until you connect one, the calendar accepts posts and nothing goes out — nothing is queued yet.";
}

/** §2 runtime line: a cloud capability, never the founder's Mac. */
export function socialRuntimeCopy() {
  return " Publishes from the cloud on your connected accounts — not from this machine, and not as SessionTwin.";
}

/**
 * A LIVE POST'S ADDRESS, ONLY WHEN IT IS AN https LINK (D4, 2026-10-29).
 *
 * `permalink` is whatever the publishing adapter stored. SocialView drew it as
 * an href with no scheme check, so a `javascript:` or `data:` value would have
 * become a link on the founder's own page. MissionDetailView already refuses
 * to turn a stored string into an href unless it is an exact https address
 * (`draftPrOutcomeLine`); this is the same lock here. Platforms differ, so the
 * host is not pinned: the scheme must be https, the URL must parse with a
 * host, and nothing that could break out of an attribute is allowed.
 *
 * @param {unknown} raw
 * @returns {string|null} the address to link, or null to draw no link
 */
export function httpsPermalink(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (!s.startsWith("https://") || /[\s"'<>\\]/.test(s)) return null;
  let u;
  try { u = new URL(s); } catch { return null; }
  return u.protocol === "https:" && u.hostname ? s : null;
}

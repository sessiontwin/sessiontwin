/**
 * WHICH MACHINE THE OFFICE IS TALKING ABOUT, SAID ONLY AS FAR AS IT IS KNOWN.
 *
 * The office used to say "this Mac" everywhere, and a stranger on Linux read
 * "Bring this Mac in", "Approve this Mac" and "Work paused — this Mac is
 * offline" about a machine that was not a Mac (stranger walk, 2026-10-24).
 * The plane does not record a machine's operating system, so a status about
 * the company's machine says "machine". The only platform the office can see
 * is the one its own page runs on, read here from the browser, and it is used
 * for one decision: whether the macOS helper download applies to the machine
 * the user is sitting at.
 *
 * Honest-display rule: "Mac" is said only when the browser says macOS. An
 * unreadable platform is null — "this machine", never a guess.
 */

/** "macOS" | "Linux" | "Windows" | "ChromeOS" | null, from a navigator-shaped object. */
export function detectPlatform(nav = typeof navigator === "undefined" ? undefined : navigator) {
  const raw = String(nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || "").toLowerCase();
  if (!raw) return null;
  if (/iphone|ipad|ipod|android/.test(raw)) return null;
  if (/mac/.test(raw)) return "macOS";
  if (/cros|chrome os|chromeos/.test(raw)) return "ChromeOS";
  if (/win/.test(raw)) return "Windows";
  if (/linux|x11|ubuntu|fedora|debian/.test(raw)) return "Linux";
  return null;
}

/** The macOS helper download applies only where the page itself runs on macOS. */
export function helperAppliesHere(platform) {
  return platform === "macOS";
}

/**
 * What the connect door says about the download, by platform. null means the
 * helper is the path and nothing needs saying; otherwise a sentence naming the
 * platform it saw (or that it could not tell) and the terminal path instead.
 */
export function helperNotice(platform) {
  if (helperAppliesHere(platform)) return null;
  const seen = platform ? `This page is running on ${platform}` : "This page cannot tell which system this machine runs";
  return `${seen}, and the helper below is a macOS download. On any other machine, connect from a terminal on that machine: install the worker (morning), then run \`morning connect\` and approve the code it prints.`;
}

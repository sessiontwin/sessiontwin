/** Workspace CLI tokens — morning link authenticates without a browser session. */

export const CLI_TOKEN_PREFIX = "stwin_";

/** @param {string} raw */
export async function hashCliToken(raw) {
  const data = new TextEncoder().encode(`sessiontwin-cli-v1:${String(raw).trim()}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** @returns {string} */
export function mintCliToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${CLI_TOKEN_PREFIX}${hex}`;
}

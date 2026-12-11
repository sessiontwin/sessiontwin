/** CLI token mint/hash — matches sessiontwin/base44/shared/cli-token.js */

export const CLI_TOKEN_PREFIX = "stwin_";

export async function hashCliToken(raw: string): Promise<string> {
  const data = new TextEncoder().encode(`sessiontwin-cli-v1:${String(raw).trim()}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function mintCliToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${CLI_TOKEN_PREFIX}${hex}`;
}

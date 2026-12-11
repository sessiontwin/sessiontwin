export const SERVICE_TOKEN_PREFIX = "stsa_";
const SERVICE_TOKEN_HASH_DOMAIN = "sessiontwin-service-account-v1:";

export async function hashServiceToken(raw: string): Promise<string> {
  const data = new TextEncoder().encode(`${SERVICE_TOKEN_HASH_DOMAIN}${String(raw).trim()}`);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function mintServiceToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${SERVICE_TOKEN_PREFIX}${hex}`;
}

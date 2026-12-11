/** Cursor stays Blocked until LIVE-PROVEN. Codex/Gemini stay ungoverned. */

export function refuseBlockedExecutor(executor: unknown): { error: string } | null {
  const e = String(executor || "").trim().toLowerCase();
  if (e === "cli://codex" || e === "cli://gemini") {
    return { error: "Codex/Gemini are ungoverned — not founder-available" };
  }
  if (e === "cli://cursor") {
    return { error: "Cursor is Blocked until LIVE-PROVEN" };
  }
  return null;
}

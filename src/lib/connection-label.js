import { companyMacState } from "./company-mac-state.js";

/** Short connection summary for company switcher rows. */
export function formatConnectionLabel(health) {
  const state = companyMacState(health);
  if (state.id === "unknown" || state.id === "not_connected") return "Setup incomplete";
  const w = health?.workspace;
  const bits = [state.label];
  if (w?.github_connected) {
    bits.push(w.github_login ? `@${w.github_login}` : "GitHub");
  }
  if ((w?.repos_registered || 0) > 0) {
    bits.push(`${w.repos_registered} repo${w.repos_registered === 1 ? "" : "s"}`);
  }
  return bits.join(" · ");
}

export function connectionLabelIncomplete(health) {
  return formatConnectionLabel(health) === "Setup incomplete";
}

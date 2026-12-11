/**
 * Company OS deep links — `/os?view=&id=`.
 *
 * Until Wave 3 every left-nav destination was React state only. Inbound
 * `?section=` was honoured but never written back, so refresh lost the screen
 * and nothing could be bookmarked. Canonical query key is `view=`; `section=`
 * remains an inbound alias for older bookmarks.
 */

const LEGACY_SECTION = {
  company: "overview",
  health: "overview",
  team: "employees",
  departments: "employees",
  hire: "employees",
};

/** Public URL tokens → internal section ids. */
const VIEW_TO_SECTION = {
  brief: "brief",
  overview: "overview",
  objectives: "objectives",
  objective: "objective",
  missions: "missions",
  mission: "mission",
  "needs-you": "decisions",
  decisions: "decisions",
  employees: "employees",
  employee: "employee",
  chat: "chat",
  map: "map",
  superagents: "superagents",
  superagent: "superagent",
  customers: "customers",
  connections: "connections",
  memory: "memory",
  policies: "policies",
  twin: "twin",
  settings: "settings",
};

/** Internal section → public `view=` token (needs-you is the founder-facing name). */
const SECTION_TO_VIEW = {
  decisions: "needs-you",
  brief: "brief",
  overview: "overview",
  objectives: "objectives",
  objective: "objective",
  missions: "missions",
  mission: "mission",
  employees: "employees",
  employee: "employee",
  chat: "chat",
  map: "map",
  superagents: "superagents",
  superagent: "superagent",
  customers: "customers",
  connections: "connections",
  memory: "memory",
  policies: "policies",
  twin: "twin",
  settings: "settings",
};

export const OS_DEEP_LINK_VIEWS = Object.freeze(Object.keys(VIEW_TO_SECTION));

/**
 * @param {string|null|undefined} raw
 * @returns {string}
 */
export function normalizeOsSection(raw) {
  if (!raw) return "brief";
  const token = String(raw).trim().toLowerCase();
  if (VIEW_TO_SECTION[token]) return VIEW_TO_SECTION[token];
  if (LEGACY_SECTION[token]) return LEGACY_SECTION[token];
  return token;
}

/**
 * @param {string} section internal section id
 * @returns {string} public view token
 */
export function viewForSection(section) {
  const s = normalizeOsSection(section);
  return SECTION_TO_VIEW[s] || s;
}

/**
 * @param {URLSearchParams|{get:(k:string)=>string|null}} searchParams
 * @returns {{ section: string, id: string|null, view: string }}
 */
export function parseOsDeepLink(searchParams) {
  const get = (k) => (searchParams && typeof searchParams.get === "function"
    ? searchParams.get(k)
    : null);
  const rawView = get("view") || get("section");
  const section = normalizeOsSection(rawView);
  const idRaw = get("id");
  const id = idRaw && String(idRaw).trim() ? String(idRaw).trim().slice(0, 200) : null;
  return { section, id, view: viewForSection(section) };
}

/**
 * Build the query string for the current OS screen (no leading `?`).
 * @param {{ section?: string, view?: string, id?: string|null }} opts
 */
export function buildOsDeepLinkQuery({ section, view, id } = {}) {
  const params = new URLSearchParams();
  const v = view || viewForSection(section || "brief");
  params.set("view", v);
  if (id) params.set("id", String(id).slice(0, 200));
  return params.toString();
}

/**
 * Which selection field an `id=` belongs to for this view.
 * @param {string} section
 * @returns {"objective"|"mission"|"employee"|"superagent"|"case"|null}
 */
export function deepLinkIdKind(section) {
  const s = normalizeOsSection(section);
  if (s === "objective" || s === "objectives") return "objective";
  if (s === "mission" || s === "missions") return "mission";
  if (s === "employee" || s === "employees" || s === "chat") return "employee";
  if (s === "superagent" || s === "superagents") return "superagent";
  if (s === "customers") return "case";
  return null;
}

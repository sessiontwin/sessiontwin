/* WHICH ROSTER AGENT AN EMPLOYEE RUNS AS — the plane half of
 * docs/launch/integration/ROSTER-WIRING.md (2026-10-21, sessiontwin-workspace).
 *
 * morning ships 64 roster agents at `employees/agents/<slug>.md`. The cloud
 * chooses WHICH one does an employee's work by storing ONE slug on the hire
 * (`agents.roster_slug`, migration 20261021120000). It never stores or sends
 * agent TEXT: the machine resolves the slug against its own pinned copy, so the
 * roster files can keep improving without this table changing.
 *
 * ONE PLACE, EVERY DOOR. The design put `rosterSlugFor` in the SPA's
 * `hireAgent`. The plane is where every door actually converges — the /os hire
 * panel, formation's `approvedHires`, the connect preview, and any API or MCP
 * client that posts `hire_agent` or `employee_create` directly — so the choice
 * is made here, server-side, for every hire. A caller may still NAME a slug
 * (`body.roster_slug`), and that name is checked against `ROSTER_SLUGS` before
 * any write (`resolveHireRoster`).
 *
 * THE CHOICE IS STORED, NEVER RE-DERIVED AT CLAIM TIME (design §2.1.6): a
 * later edit to this table must not silently re-staff an existing employee.
 * Rows hired before the column existed get the same answer through
 * `planRosterBackfill`, which writes nothing until the user names the employees.
 *
 * FIT, per row (design §2.2):
 *   exact        same work
 *   rule         the department default (possibly a title rule)
 *   nearest      the closest roster role; the scope differs, so `gap` says how
 *   gap          no roster role does this work; slug null, the template stays
 *   no-delivery  a roster role exists, but this department's executor is not
 *                Claude Code on a Mac (social runs from the cloud)
 *   founder      the user named the slug themselves and it is not the one this table
 *                would have chosen
 *
 * `gap` is a sentence, written whenever the fit is not `exact`/`rule`, so the
 * row itself says what the roster lacked. It is never shown as the work's
 * quality; it is the record of a mapping decision.
 */

/** morning's own shape for a roster slug (design §3.2). */
export const ROSTER_SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;

/** The 64 file names in morning's `employees/agents/`, bound by
 * test/every-title-a-founder-can-hire-names-a-roster-role.test.js. */
export const ROSTER_SLUGS: readonly string[] = Object.freeze([
  "account-executive", "account-manager", "ai-engineer", "backend-engineer",
  "brand-designer", "brand-strategist", "ceo", "cfo",
  "chief-of-staff", "chief-product-officer", "cmo", "code-reviewer",
  "community-manager", "content-marketer", "coo", "copywriter",
  "cto", "customer-success-manager", "data-analyst", "data-engineer",
  "data-scientist", "developer-advocate", "engineering-manager", "finance-operations",
  "fpa-analyst", "frontend-engineer", "full-stack-engineer", "grc-compliance-manager",
  "growth-marketer", "head-of-customer", "head-of-design", "head-of-people",
  "head-of-sales", "investor-relations", "it-systems-administrator", "legal-counsel",
  "lifecycle-marketer", "ml-engineer", "mobile-engineer", "onboarding-implementation-specialist",
  "paid-acquisition-manager", "partnerships-bd", "platform-engineer", "pr-communications-manager",
  "pricing-packaging-manager", "product-designer", "product-manager", "product-marketing-manager",
  "qa-engineer", "recruiter", "revenue-operations", "sales-development-representative",
  "sales-engineer", "security-engineer", "seo-specialist", "site-reliability-engineer",
  "social-media-manager", "software-architect", "support-specialist", "technical-program-manager",
  "technical-writer", "ui-visual-designer", "ux-researcher", "ux-writer",
]);
const SLUG_SET = new Set(ROSTER_SLUGS);

export const ROSTER_FITS = Object.freeze(["exact", "rule", "nearest", "gap", "no-delivery", "founder"] as const);
export type RosterFit = typeof ROSTER_FITS[number];
export const ROSTER_SOURCES = Object.freeze(["hire", "backfill", "founder"] as const);
export type RosterSource = typeof ROSTER_SOURCES[number];

/** Bound by the migration's `agents_roster_gap_length` check. */
export const ROSTER_GAP_MAX_CHARS = 400;

/** `[department_id, role title, slug | null, fit, gap note | null]`. */
export type RosterRow = readonly [string, string, string | null, RosterFit, string | null];

/* THE TABLE — design §2.2, 77 rows across 18 departments, validated there
 * against the 64 file names by scratchpad/rw/map.mjs. The first row of each
 * department is its DEFAULT: the template's own title. */
export const ROSTER_MAP: readonly RosterRow[] = Object.freeze([
  ["ceo", "Chief of Staff", "chief-of-staff", "exact", null],
  ["ceo", "Executive Assistant", null, "gap",
    "no roster role does calendar and inbox work; it is outside the roster's scope, so the department template stays"],
  ["ceo", "Strategy Analyst", "ceo", "nearest", "the roster has no strategy analyst; nearest is ceo"],

  ["founder-brand", "Founder Brand", null, "gap",
    "no roster role writes as the founder (social-media-manager only recommends posting as a named person), so the department template stays"],
  ["founder-brand", "Brand Strategist", "brand-strategist", "nearest",
    "brand-strategist works on the company brand, not the founder's own voice"],
  ["founder-brand", "Ghostwriter", null, "gap",
    "no roster role writes as a named person; nearest would be social-media-manager, which only recommends it, so the department template stays"],
  ["founder-brand", "Conference Scout", null, "gap",
    "no roster role scouts conferences; nearest would be pr-communications-manager, so the department template stays"],
  ["founder-brand", "Investor Comms", "investor-relations", "exact", null],

  ["engineering", "Software Engineer", "full-stack-engineer", "rule", null],
  ["engineering", "Backend Engineer", "backend-engineer", "exact", null],
  ["engineering", "Frontend Engineer", "frontend-engineer", "exact", null],
  ["engineering", "QA Engineer", "qa-engineer", "exact", null],
  ["engineering", "DevOps", "platform-engineer", "exact", null],
  ["engineering", "AI Architect", "ai-engineer", "nearest",
    "the roster splits this role; ai-engineer builds, the architecture half is software-architect"],

  ["product", "Product Manager", "product-manager", "exact", null],
  ["product", "Product Analyst", "data-analyst", "nearest", "the roster has no product analyst; nearest is data-analyst (roster Data department)"],
  ["product", "User Research", "ux-researcher", "exact", null],

  ["design", "Designer", "product-designer", "exact", null],
  ["design", "Creative Director", "head-of-design", "nearest", "campaign creative belongs to brand-designer; nearest for direction is head-of-design"],
  ["design", "UI Designer", "ui-visual-designer", "exact", null],
  ["design", "Motion Designer", "brand-designer", "nearest", "the roster has no motion designer; brand-designer covers motion templates only"],

  ["research", "Researcher", null, "gap",
    "the roster has no desk researcher with provenance (data-scientist is quantitative, ux-researcher is user research), so the department template stays"],
  ["research", "Research Scientist", "data-scientist", "nearest", "the roster has no research scientist; nearest is data-scientist"],
  ["research", "ML Engineer", "ml-engineer", "exact", null],
  ["research", "Data Analyst", "data-analyst", "exact", null],

  ["security", "Security Engineer", "security-engineer", "exact", null],
  ["security", "Compliance Analyst", "grc-compliance-manager", "exact", null],

  ["marketing", "Marketing Lead", "product-marketing-manager", "nearest",
    "the roster has no marketing lead; the department's graded LAUNCH-NOTE is a claim aimed outward, so product-marketing-manager (cmo is the planning alternative)"],
  ["marketing", "Growth Strategist", "growth-marketer", "exact", null],
  ["marketing", "SEO Specialist", "seo-specialist", "exact", null],
  ["marketing", "Campaign Manager", "lifecycle-marketer", "nearest", "the roster has no campaign manager; nearest is lifecycle-marketer"],
  ["marketing", "Performance Marketing", "paid-acquisition-manager", "exact", null],
  ["marketing", "Partnership Manager", "partnerships-bd", "exact", null],

  ["content", "Content Writer", "technical-writer", "rule", null],
  ["content", "Technical Writer", "technical-writer", "exact", null],
  ["content", "Copywriter", "copywriter", "exact", null],
  ["content", "Video Script Writer", "social-media-manager", "nearest", "the roster has no script writer; nearest is social-media-manager"],
  ["content", "Newsletter Editor", "content-marketer", "exact", null],
  ["content", "Documentation Writer", "technical-writer", "exact", null],

  ["social", "Social Super Agent", null, "no-delivery",
    "social runs from the cloud executor, not Claude Code on a machine, so no roster agent can be delivered"],
  ["social", "Social Media Manager", "social-media-manager", "exact", null],
  ["social", "LinkedIn Manager", "social-media-manager", "exact", null],
  ["social", "X Manager", "social-media-manager", "exact", null],
  ["social", "YouTube Manager", "social-media-manager", "exact", null],
  ["social", "Community Manager", "community-manager", "exact", null],

  ["sales", "Sales Rep", "sales-development-representative", "rule", null],
  ["sales", "Account Executive", "account-executive", "exact", null],
  ["sales", "SDR", "sales-development-representative", "exact", null],
  ["sales", "Sales Ops", "revenue-operations", "exact", null],
  ["sales", "Solutions Engineer", "sales-engineer", "exact", null],

  ["growth", "Growth Strategist", "growth-marketer", "exact", null],
  ["growth", "Growth Operator", "growth-marketer", "exact", null],
  ["growth", "Growth Lead", "growth-marketer", "exact", null],
  ["growth", "Lifecycle Manager", "lifecycle-marketer", "exact", null],
  ["growth", "Experiment Analyst", "data-scientist", "exact", null],

  ["cs", "Customer Support", "support-specialist", "exact", null],
  ["cs", "Customer Operations", "support-specialist", "rule", null],
  ["cs", "CS Manager", "customer-success-manager", "exact", null],
  ["cs", "Support Engineer", "support-specialist", "exact", null],
  ["cs", "Onboarding Specialist", "onboarding-implementation-specialist", "exact", null],

  ["finance", "Finance", "cfo", "rule", null],
  ["finance", "Finance Lead", "cfo", "exact", null],
  ["finance", "Accountant", "finance-operations", "exact", null],
  ["finance", "FP&A Analyst", "fpa-analyst", "exact", null],

  /* Legal audit L-22 (2026-11-13): an AI is not counsel. The first legal row
   * is the department default (DEFAULT_ROW takes the first), so the template's
   * title leads. "Legal Counsel" / "General Counsel" stay as rows ONLY so an
   * employee hired under the old title before 2026-11-13 still resolves to the
   * same slug (planRosterBackfill, a re-read); no door offers them any more.
   * The slug `legal-counsel` is morning's file name, not a title shown here. */
  ["legal", "Legal drafting (not a lawyer)", "legal-counsel", "exact", null],
  ["legal", "Legal Drafts", "legal-counsel", "exact", null],
  ["legal", "Legal Counsel", "legal-counsel", "exact", null],
  ["legal", "General Counsel", "legal-counsel", "exact", null],
  ["legal", "Compliance Officer", "grc-compliance-manager", "exact", null],

  ["people", "People Lead", "head-of-people", "exact", null],
  ["people", "People Ops", "head-of-people", "exact", null],
  ["people", "Recruiter", "recruiter", "exact", null],
  ["people", "Culture Lead", "head-of-people", "nearest", "the roster has no culture lead; nearest is head-of-people"],

  ["analytics", "Analyst", "data-analyst", "exact", null],
  ["analytics", "Analytics Lead", "data-analyst", "exact", null],
  ["analytics", "Data Engineer", "data-engineer", "exact", null],

  ["operations", "Operations", "coo", "rule", null],
  ["operations", "Ops Manager", "coo", "exact", null],
  ["operations", "Systems Admin", "it-systems-administrator", "exact", null],
] as const);

/* TITLE RULES (design §2.2 "rule" rows): a title the table does not name, in
 * a department whose default has a stated refinement. */
const TITLE_RULES: Readonly<Record<string, ReadonlyArray<readonly [RegExp, string]>>> = Object.freeze({
  content: [[/\b(copy|copywriting|newsletter)\b/, "content-marketer"]],
  operations: [[/\b(system|systems|it|admin|administrator)\b/, "it-systems-administrator"]],
});

export function normalizeRoleTitle(raw: unknown): string {
  return typeof raw === "string" ? raw.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim() : "";
}
function normalizeDepartment(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}
/** "Site Reliability Engineer" → "site-reliability-engineer". */
function titleAsSlug(title: string): string {
  return title.replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
function clip(text: string): string {
  const chars = [...text];
  return chars.length > ROSTER_GAP_MAX_CHARS ? chars.slice(0, ROSTER_GAP_MAX_CHARS - 1).join("") + "…" : text;
}

const BY_KEY = new Map<string, RosterRow>();
const DEFAULT_ROW = new Map<string, RosterRow>();
for (const row of ROSTER_MAP) {
  const key = `${row[0]}::${normalizeRoleTitle(row[1])}`;
  if (!BY_KEY.has(key)) BY_KEY.set(key, row);
  if (!DEFAULT_ROW.has(row[0])) DEFAULT_ROW.set(row[0], row);
}

export type RosterChoice = {
  slug: string | null;
  fit: RosterFit;
  gap: string | null;
  /** The table row that answered, or null when a rule or the fallback did. */
  row: RosterRow | null;
};

/**
 * The roster slug for a hire, from its department and role title. Pure and
 * deterministic: the same two strings always give the same answer.
 *
 *   1. an unknown department → null and a recorded gap (never engineering);
 *   2. the exact `(department, title)` row;
 *   3. no title at all → the department default (its template's row);
 *   4. a title that IS a roster slug ("Site Reliability Engineer") → that role;
 *   5. a department title rule (content: copy/newsletter; operations: IT/admin);
 *   6. otherwise the department default as the NEAREST slug, with the gap
 *      written down — or null with the gap when the department has no
 *      roster role at all (founder-brand, research) or no delivery (social).
 */
export function rosterSlugFor(
  input: { department_id?: unknown; role_title?: unknown } | null | undefined,
): RosterChoice {
  const dept = normalizeDepartment(input?.department_id);
  const rawTitle = typeof input?.role_title === "string" ? input.role_title.trim() : "";
  const title = normalizeRoleTitle(rawTitle);
  const fallback = DEFAULT_ROW.get(dept);
  if (!fallback) {
    return {
      slug: null, fit: "gap", row: null,
      gap: clip(`department ${JSON.stringify(dept)} has no roster mapping, so no roster role was chosen`),
    };
  }
  const exact = title ? BY_KEY.get(`${dept}::${title}`) : undefined;
  if (exact) return { slug: exact[2], fit: exact[3], gap: exact[4], row: exact };
  if (!title) return { slug: fallback[2], fit: fallback[3], gap: fallback[4], row: fallback };

  const named = titleAsSlug(title);
  if (fallback[3] !== "no-delivery" && SLUG_SET.has(named)) {
    return { slug: named, fit: "exact", gap: null, row: null };
  }
  for (const [pattern, slug] of TITLE_RULES[dept] || []) {
    if (pattern.test(title)) return { slug, fit: "rule", gap: null, row: null };
  }
  const shown = JSON.stringify([...rawTitle].slice(0, 120).join(""));
  if (fallback[2] === null) {
    return {
      slug: null, fit: fallback[3], row: null,
      gap: clip(`role title ${shown} is not on the roster map, and ${dept} has no roster role: ${fallback[4] ?? "none"}`),
    };
  }
  return {
    slug: fallback[2], fit: "nearest", row: null,
    gap: clip(`role title ${shown} is not on the roster map; nearest is ${dept}'s default role, ${fallback[2]}`),
  };
}

export type RosterColumns = {
  roster_slug: string | null;
  roster_slug_source: RosterSource;
  roster_fit: RosterFit;
  roster_gap: string | null;
};

/**
 * What a hire stores, from what the caller sent and what the hire is.
 * `named` absent (undefined or null) → the plane chooses. Anything else must be
 * one of `ROSTER_SLUGS` exactly, or the hire is refused 400 BEFORE any write —
 * an empty string, a title, a path, a number or an array are each a refusal,
 * never "no choice", so no input turns this from a check into a pass.
 */
export function resolveHireRoster(
  named: unknown,
  hire: { department_id?: unknown; role_title?: unknown },
):
  | { ok: true; columns: RosterColumns }
  | { ok: false; status: 400; body: { error: string; reason: "roster_slug_unknown"; accepted: string[] } } {
  const chosen = rosterSlugFor(hire);
  if (named === undefined || named === null) {
    return {
      ok: true,
      columns: { roster_slug: chosen.slug, roster_slug_source: "hire", roster_fit: chosen.fit, roster_gap: chosen.gap },
    };
  }
  if (typeof named !== "string" || !ROSTER_SLUG_PATTERN.test(named) || !SLUG_SET.has(named)) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "roster_slug must be one of the roster's roles — nobody was hired",
        reason: "roster_slug_unknown",
        accepted: [...ROSTER_SLUGS],
      },
    };
  }
  const same = named === chosen.slug;
  return {
    ok: true,
    columns: {
      roster_slug: named,
      roster_slug_source: "founder",
      roster_fit: same ? chosen.fit : "founder",
      roster_gap: same ? chosen.gap : null,
    },
  };
}

/** A missing roster column on a plane whose migration is not pushed: 42703
 * from Postgres on a read, PGRST204 from PostgREST's schema cache on a write.
 * Only when the message names a roster column — any other missing column is a
 * different fault and must not be retried under this one's name. */
export function isMissingRosterColumn(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || "");
  const msg = String(err.message || "").toLowerCase();
  if (!/\broster_(slug|slug_source|fit|gap)\b/.test(msg)) return false;
  return code === "42703" || code === "PGRST204" || msg.includes("does not exist") || msg.includes("schema cache");
}

/** The slug as the machine may receive it: well-formed, or null. Membership is
 * the machine's to judge against its own pinned roster (design §7.6). */
export function rosterSlugForClaim(raw: unknown): string | null {
  return typeof raw === "string" && ROSTER_SLUG_PATTERN.test(raw) ? raw : null;
}

export type BackfillRow = {
  agent_id: string;
  display_name: string | null;
  department_id: string | null;
  role_title: string | null;
  slug: string | null;
  fit: RosterFit;
  gap: string | null;
};

/**
 * The backfill, as a plan (design §7.2). Only employees nobody has decided for
 * (`roster_slug_source` null) are proposed; each proposal is exactly what a
 * hire today would store; the list is sorted by agent id, so the same company
 * in any order is the same plan.
 */
export function planRosterBackfill(
  rows: ReadonlyArray<Record<string, unknown>> | null | undefined,
): BackfillRow[] {
  const out: BackfillRow[] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.id !== "string") continue;
    if (row.roster_slug_source != null) continue;
    const choice = rosterSlugFor(row);
    out.push({
      agent_id: row.id,
      display_name: typeof row.display_name === "string" ? row.display_name : null,
      department_id: typeof row.department_id === "string" ? row.department_id : null,
      role_title: typeof row.role_title === "string" ? row.role_title : null,
      slug: choice.slug,
      fit: choice.fit,
      gap: choice.gap,
    });
  }
  return out.sort((a, b) => (a.agent_id < b.agent_id ? -1 : a.agent_id > b.agent_id ? 1 : 0));
}

/** The four columns' report on a hire's answer. `stored: false` is a plane
 * whose migration is not pushed: the hire happened, the choice did not land,
 * and the answer says so instead of the slug vanishing quietly. */
export type RosterReport = {
  slug: string | null;
  source: RosterSource;
  fit: RosterFit;
  gap: string | null;
  stored: boolean;
  reason?: "roster_columns_missing";
};

/* `data` is the inserted row exactly as the caller's own `.select("*")` used
 * to give it — typed `any` on purpose, as `read-or-refuse.ts` types a query,
 * so a caller's later reads of the row type-check as they did before. */
// deno-lint-ignore no-explicit-any
type InsertResult = { data: any; error: { code?: string; message?: string } | null };
type AgentsInserter = {
  // deno-lint-ignore no-explicit-any
  from(table: "agents"): any;
};

/**
 * Insert an `agents` row WITH its roster columns. A plane that answers that a
 * roster column does not exist (`isMissingRosterColumn`) gets the same row
 * without them, once, and the report says `stored: false` — the employee is
 * not lost over a column, and the choice is not claimed as stored. Any other
 * error is returned exactly as the first insert gave it, so every caller's own
 * error handling (the free-seat 402, the rollback) sees what it always saw.
 */
export async function insertAgentWithRoster(
  sr: AgentsInserter,
  workspaceId: string,
  row: Record<string, unknown>,
  columns: RosterColumns,
): Promise<InsertResult & { roster: RosterReport }> {
  const report = (stored: boolean): RosterReport => ({
    slug: columns.roster_slug,
    source: columns.roster_slug_source,
    fit: columns.roster_fit,
    gap: columns.roster_gap,
    stored,
    ...(stored ? {} : { reason: "roster_columns_missing" as const }),
  });
  /* The company is named on the write itself, last, so no `row` a caller
   * builds can put an employee in another company's team. */
  const first = await sr.from("agents").insert({ ...row, ...columns, workspace_id: workspaceId }).select("*").maybeSingle();
  if (!first.error || !isMissingRosterColumn(first.error)) {
    return { data: first.data, error: first.error, roster: report(!first.error) };
  }
  const second = await sr.from("agents").insert({ ...row, workspace_id: workspaceId }).select("*").maybeSingle();
  return { data: second.data, error: second.error, roster: report(false) };
}

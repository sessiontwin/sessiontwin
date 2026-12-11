/* Who the worker is, and what it carries, handed over WITH the lease.
 *
 * The receiving end already existed: morning's `materializeEmployee` writes
 * `.claude/skills/employee/SKILL.md` from `claimed.employee`. The Supabase
 * claim never returned that field, so every live mission resolved
 * `no_employee` and wrote nothing — and `employeeLine()` renders `no_employee`
 * as null, so the operator never saw the refusal either. Measured 2026-08-27.
 *
 * Shaping lives here, apart from the query, so the refusals are testable
 * without a database.
 */
import { sliceChars } from "./char-length.ts";
import { rosterSlugForClaim } from "./roster-map.ts";

export type ClaimAgentRow = {
  id?: string | null;
  display_name?: string | null;
  role_title?: string | null;
  department_id?: string | null;
  /* `agents.roster_slug` (migration 20261021120000). Absent on a plane whose
   * migration is not pushed — `readEmployeeGrant` then reads without it. */
  roster_slug?: string | null;
};

export type ClaimSkillRow = {
  slug?: string | null;
  title?: string | null;
  trigger?: string | null;
  body?: string | null;
  status?: string | null;
};

export type ClaimSkill = {
  slug: string;
  title: string;
  trigger: string;
  body: string;
};

export type ClaimEmployee = {
  id: string | null;
  display_name: string | null;
  role_title: string | null;
  department_id: string | null;
  /* WHICH ROSTER AGENT THIS EMPLOYEE RUNS AS (docs/launch/integration/
   * ROSTER-WIRING.md §2): one of morning's `employees/agents/<slug>.md`,
   * chosen and stored at hire time (`_shared/roster-map.ts`). ALWAYS present:
   * `null` says the plane has no roster role for them (a recorded gap, an
   * unmigrated plane, or an employee nobody has backfilled) and the machine
   * runs the department template as before. An absent key would read the same
   * as an older plane, and the machine could not tell the two apart. Only the
   * slug travels — never agent text; morning resolves it against its own
   * pinned copy. */
  roster_slug: string | null;
  skills: ClaimSkill[];
  /* Observed stack postcard. Absent when the repository was never observed.
   * morning already renders this into SKILL.md when present. */
  code_context?: string;
  /* Set only when the budget dropped skills the employee is actually bound to.
   * A worker that carries four of six skills must not be told it carries all
   * six — the missing two are the ones it will be blamed for not using. */
  skills_dropped?: number;
  /* Set only when the grant read FAILED (audit F38). `skills` is then `[]`
   * because nothing was read, not because nothing is granted — a worker must
   * leave the skills it already holds as they are, never revoke them. */
  skills_unknown?: true;
};

/* One claim response is not a knowledge base. These bounds exist so a
 * workspace that binds thirty skills cannot make the claim payload the
 * reason a mission fails to start. */
export const MAX_CLAIM_SKILLS = 12;
export const MAX_CLAIM_SKILL_CHARS = 24_000;
export const MAX_CLAIM_CONTEXT_CHARS = 2_000;

/**
 * `repositories.understanding` is jsonb evidence, not a prompt. Cap it so a
 * bloated observation cannot become the reason a claim fails to start.
 * Absent or unreadable → null, never an empty string that looks like context.
 */
export function codeContextFromUnderstanding(understanding: unknown): string | null {
  if (!understanding || typeof understanding !== "object") return null;
  const raw = (understanding as { code_context_lines?: unknown }).code_context_lines;
  if (!Array.isArray(raw)) return null;
  const lines = raw.map((l) => String(l ?? "").trimEnd()).filter((l) => l.trim());
  if (!lines.length) return null;
  const joined = lines.join("\n");
  return joined.length > MAX_CLAIM_CONTEXT_CHARS
    ? sliceChars(joined, MAX_CLAIM_CONTEXT_CHARS)
    : joined;
}

function text(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length > limit ? sliceChars(trimmed, limit) : trimmed;
}

/** Active, bound, and complete. A skill missing its instruction is not a skill. */
export function shapeClaimSkills(rows: ClaimSkillRow[] | null | undefined): {
  skills: ClaimSkill[];
  dropped: number;
} {
  const usable: ClaimSkill[] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.status && row.status !== "active") continue;
    const slug = text(row?.slug, 48);
    const body = text(row?.body, 8_000);
    if (!slug || !body) continue;
    usable.push({
      slug,
      title: text(row?.title, 120) || slug,
      trigger: text(row?.trigger, 400),
      body,
    });
  }

  const kept: ClaimSkill[] = [];
  let chars = 0;
  for (const skill of usable) {
    if (kept.length >= MAX_CLAIM_SKILLS) break;
    if (chars + skill.body.length > MAX_CLAIM_SKILL_CHARS) break;
    chars += skill.body.length;
    kept.push(skill);
  }
  return { skills: kept, dropped: usable.length - kept.length };
}

/* THE WORKER'S DISK BUDGET, asked in the cloud (audit F35, CTO decision
 * 2026-09-29: "the cloud must record only the skills actually carried to
 * disk"). morning's `materializeSkills` (`morning/lib/knowledge-pack.js`,
 * docs/PLAN-EMPLOYEES.md §1) writes the `<role>-standard` skill whole and at
 * most `MAX_TASK_SKILLS` task skills sharing `TASK_SKILLS_BYTE_CEILING` bytes
 * of the SKILL.md it renders, admitted greedily in claim order. A claim of a
 * standard plus four 2.5-7.4 KB task skills fits the claim cap above and lands
 * two or three of them — and the cloud recorded all five as carried.
 *
 * A COPY, SO IT IS GRADED AGAINST THE ORIGINAL:
 * `supabase/test/the-cloud-records-only-the-skills-that-reach-disk.test.mjs`
 * runs morning's real `materializeSkills` over every shipped template and fails
 * the moment this disagrees with it. */
export const WORKER_MAX_TASK_SKILLS = 4;
export const WORKER_TASK_SKILLS_BYTE_CEILING = 6_000;
/** The sentence a hire answers for a granted skill the worker will not write. */
export const NOT_CARRIED_TO_DISK =
  `granted, but the employee's machine writes the role standard and at most ${WORKER_MAX_TASK_SKILLS} task skills `
  + `(${WORKER_TASK_SKILLS_BYTE_CEILING.toLocaleString("en-US")} B) beside it — this one does not fit and will not reach its disk`;
/* morning's `SKILL_SLUG` and `RESERVED_SKILL_SLUGS`. A skill morning refuses on
 * shape never enters its budget, so it must not enter this one either. */
const WORKER_SKILL_SLUG = /^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$/;
const WORKER_RESERVED_SKILL_SLUGS = new Set(["employee"]);

/**
 * Which of `skills` (the claim's `employee.skills`, in claim order) the worker
 * will write to disk. `carried` keeps a skill morning refuses on SHAPE — that
 * refusal is reported back on the wire with its own word — and removes only
 * the ones the task-skill budget drops, which morning never reports.
 * `notCarried` names those, in claim order.
 */
export function workerDiskSkills<T extends { slug?: unknown; title?: unknown; trigger?: unknown; body?: unknown }>(
  skills: ReadonlyArray<T> | null | undefined,
): { carried: T[]; notCarried: string[] } {
  const list = Array.isArray(skills) ? skills : [];
  const candidates: Array<{ index: number; slug: string; bytes: number }> = [];
  list.forEach((skill, index) => {
    const slug = String(skill?.slug || "").trim();
    const body = String(skill?.body || "").trim();
    if (!WORKER_SKILL_SLUG.test(slug) || WORKER_RESERVED_SKILL_SLUGS.has(slug) || !body) return;
    const trigger = String(skill?.trigger || "").trim();
    const title = String(skill?.title || "").trim() || slug;
    /* The exact SKILL.md morning renders, measured the way it measures it. */
    const content = ["---", `name: ${slug}`, `description: ${trigger || title}`, "---", "", `# ${title}`, "", body, ""]
      .join("\n");
    candidates.push({ index, slug, bytes: new TextEncoder().encode(content).length });
  });
  const standard = candidates.find((c) => c.slug.endsWith("-standard"));
  const dropped = new Set<number>();
  let taskBytes = 0;
  let taskCount = 0;
  for (const c of candidates) {
    if (c === standard) continue;
    if (taskCount < WORKER_MAX_TASK_SKILLS && taskBytes + c.bytes <= WORKER_TASK_SKILLS_BYTE_CEILING) {
      taskBytes += c.bytes;
      taskCount += 1;
    } else {
      dropped.add(c.index);
    }
  }
  return {
    carried: list.filter((_, i) => !dropped.has(i)),
    notCarried: list.filter((_, i) => dropped.has(i)).map((s) => String(s?.slug || "").trim()),
  };
}

/** Null when there is nothing worth carrying, so the worker writes no file. */
export function employeeForClaim(
  agent: ClaimAgentRow | null | undefined,
  skillRows?: ClaimSkillRow[] | null,
  opts?: { understanding?: unknown },
): ClaimEmployee | null {
  if (!agent || typeof agent !== "object") return null;

  const display_name = text(agent.display_name, 120) || null;
  const role_title = text(agent.role_title, 120) || null;
  const { skills, dropped } = shapeClaimSkills(skillRows);

  /* Mirrors materializeEmployee's `nothing_to_carry`: an employee with no name
   * and no role renders a SKILL.md that looks like context and is none. Skills
   * alone are still worth the trip. */
  if (!display_name && !role_title && skills.length === 0) return null;

  const employee: ClaimEmployee = {
    id: text(agent.id, 64) || null,
    display_name,
    role_title,
    department_id: text(agent.department_id, 64) || null,
    roster_slug: rosterSlugForClaim(agent.roster_slug),
    skills,
  };
  if (dropped > 0) employee.skills_dropped = dropped;
  const code_context = codeContextFromUnderstanding(opts?.understanding);
  if (code_context) employee.code_context = code_context;
  return employee;
}

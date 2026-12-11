/**
 * KNOWLEDGE PACKS — the founder's own method, handed to the employee.
 *
 * The product thesis is that an AI employee is worth more than a chat because
 * it carries the company's accumulated way of working (THE-COMPANY §22, §34).
 * Today it carries none: an `Agent` row has no capability, skill or knowledge
 * of any kind, so every mission starts from whatever the model happens to know.
 *
 * This module is the smallest thing that changes that, and it deliberately
 * builds NO new control plane:
 *
 *   ~/.morning/packs/<name>/…      the founder's material, on their machine
 *              ↓  materialize
 *   <repo>/.claude/skills/<name>/  where Claude Code already looks
 *
 * There is no Skill entity, no registry, no per-employee cron and no planner —
 * those are the named anti-goals (docs/GO.md). A pack is files, and the agent
 * that reads them is the one the customer already pays for.
 *
 * ── WHAT A PACK MUST NOT BE ALLOWED TO DO ───────────────────────────────────
 *
 * A pack is INPUT to an agent that will run with tools in a git repository, so
 * it is exactly the shape of thing that must not be trusted because it is
 * local. Two rules, both enforced below rather than documented and hoped for:
 *
 *   · A pack writes only inside `<repo>/.claude/skills/<name>/`. Entries are
 *     rejected on the way in if they escape it — `..`, an absolute path, or a
 *     symlink pointing out of the pack. "The founder wrote it" is not a reason
 *     to let a file land in `.git/hooks` or `~/.ssh`.
 *   · An EMPTY pack is a refusal, never a pass. `[].every()` is `true`, and
 *     this repository has already paid once for a probe that returned "no
 *     problems" because it examined nothing (see lib/executor-ready.js on
 *     `requiredBinaries` returning null rather than an empty list).
 *
 * ── WHY THE DIGEST EXISTS ───────────────────────────────────────────────────
 *
 * "The employee used my method" is a claim, and this company does not accept
 * claims (§21). The digest is over the exact bytes materialized, so a Verdict
 * can cite WHICH knowledge was in effect for a mission. Two runs that cite the
 * same digest saw the same instructions; a changed digest is a changed
 * employee, and that is a thing a founder is entitled to see.
 */
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
/* SEC-09 class (2026-11-15): every write and removal into the repository goes
 * through these — no symlink anywhere between the repo root and the path. */
import { assertNoLinkBetween, mkdirWithin, writeFileNoFollowWithin } from "./fs-trust.js";
const REPO_FILE = { mode: 0o644, dirMode: 0o755 };
import { join, relative, resolve, sep } from "node:path";
import { morningHome } from "./paths.js";
import { unsafeLearningReason } from "./session-learnings.js";

/** Where a founder keeps their material. One directory, not a database. */
export function packsRoot(env = process.env) {
  const explicit = String(env?.MORNING_PACKS_DIR || "").trim();
  if (explicit) return explicit;
  const home = String(env?.HOME || homedir() || "").trim();
  return join(morningHome({ env, home }), "packs");
}

/**
 * A pack name is a single path segment. Rejecting the rest here means the
 * traversal guard below is a second line, not the only one.
 */
export function isValidPackName(name) {
  const n = String(name ?? "").trim();
  if (!n || n.length > 64) return false;
  return /^[a-z0-9][a-z0-9._-]*$/i.test(n) && n !== "." && n !== "..";
}

/** True when `child` is inside `parent` — used for both reads and writes. */
function isInside(parent, child) {
  const rel = relative(resolve(parent), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(`..${sep}`) && !resolve(child).includes(`${sep}..${sep}`));
}

/**
 * Every regular file in a pack, as repo-relative entries, sorted.
 *
 * Symlinks are not followed and not copied. A symlink inside a pack is the
 * cheapest way to make `.claude/skills/x/notes.md` be `~/.ssh/id_ed25519`, and
 * the founder's own machine is precisely where such a link would be readable.
 */
export function readPackFiles(dir, { maxFiles = 200, maxBytes = 2_000_000 } = {}) {
  const out = [];
  const rejected = [];
  let total = 0;

  const walk = (current) => {
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch (err) {
      rejected.push({ path: current, why: err?.code || "unreadable" });
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = join(current, entry.name);
      const rel = relative(dir, abs);
      if (out.length >= maxFiles) {
        rejected.push({ path: rel, why: "too_many_files" });
        return;
      }
      // Never follow a link, and never copy one.
      let st;
      try {
        st = lstatSync(abs);
      } catch (err) {
        rejected.push({ path: rel, why: err?.code || "unreadable" });
        continue;
      }
      if (st.isSymbolicLink()) {
        rejected.push({ path: rel, why: "symlink" });
        continue;
      }
      if (!isInside(dir, abs)) {
        rejected.push({ path: rel, why: "escapes_pack" });
        continue;
      }
      if (st.isDirectory()) {
        walk(abs);
        continue;
      }
      if (!st.isFile()) {
        rejected.push({ path: rel, why: "not_a_regular_file" });
        continue;
      }
      total += st.size;
      if (total > maxBytes) {
        rejected.push({ path: rel, why: "pack_too_large" });
        return;
      }
      out.push({ rel, abs, bytes: st.size });
    }
  };

  walk(dir);
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files: out, rejected };
}

/**
 * sha256 over (relative path, bytes) for every file, in sorted order.
 *
 * The path is hashed as well as the content: two packs whose files are the
 * same bytes under different names are not the same instructions to an agent
 * that reads them by name.
 */
export function packDigest(files) {
  const h = createHash("sha256");
  for (const f of files) {
    h.update(f.rel, "utf8");
    h.update("\0");
    h.update(readFileSync(f.abs));
    h.update("\0");
  }
  return `sha256:${h.digest("hex")}`;
}

/**
 * Resolve a named pack, or refuse with a reason a founder can act on.
 *
 * Refusals are returned, never thrown, and never partially true: a pack that
 * cannot be read in full is not a pack that "mostly" applies.
 */
export function readPack(name, { env = process.env, root = null } = {}) {
  if (!isValidPackName(name)) {
    return {
      ok: false,
      reason: "bad_name",
      error: `"${name}" is not a pack name — use letters, digits, dot, dash or underscore`,
    };
  }
  const base = root || packsRoot(env);
  const dir = join(base, name);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return {
      ok: false,
      reason: "missing",
      error: `knowledge pack "${name}" is not on this machine`,
      fix: `create ${dir} — a SKILL.md plus whatever it references`,
    };
  }
  const { files, rejected } = readPackFiles(dir);
  if (!files.length) {
    // An empty pack applied silently would let a mission report that it ran
    // with the founder's method when it ran with nothing.
    return {
      ok: false,
      reason: "empty",
      error: `knowledge pack "${name}" has no readable files`,
      fix: `put a SKILL.md in ${dir}`,
      rejected,
    };
  }
  return {
    ok: true,
    name,
    dir,
    files,
    rejected,
    digest: packDigest(files),
    bytes: files.reduce((n, f) => n + f.bytes, 0),
  };
}

/** Where a pack lands in the working repository. */
export function packTargetDir(repo, name) {
  return join(repo, ".claude", "skills", name);
}

/**
 * Copy a resolved pack into the repo where Claude Code will read it.
 *
 * Replaces the target directory rather than merging: a pack that shrank must
 * not leave last run's instructions behind, still being read, attributed to a
 * digest that no longer contains them.
 */
export function materializePack(pack, repo, { onWrite = null } = {}) {
  if (!pack?.ok) return { ok: false, reason: pack?.reason || "unresolved", error: pack?.error };
  const target = packTargetDir(repo, pack.name);

  // The guard that matters: nothing lands outside the repo's skills directory.
  const skillsRoot = join(repo, ".claude", "skills");
  if (!isInside(skillsRoot, target)) {
    return { ok: false, reason: "escapes_repo", error: `refusing to write outside ${skillsRoot}` };
  }

  try {
    assertNoLinkBetween(repo, join(target, ".."));
    rmSync(target, { recursive: true, force: true });
    mkdirWithin(repo, target, { mode: 0o755 });
    for (const f of pack.files) {
      const dest = join(target, f.rel);
      if (!isInside(target, dest)) {
        return { ok: false, reason: "escapes_repo", error: `pack entry escapes the skill directory: ${f.rel}` };
      }
      mkdirWithin(repo, join(dest, ".."), { mode: 0o755 });
      cpSync(f.abs, dest, { dereference: false, errorOnExist: false });
      onWrite?.(f.rel);
    }
  } catch (err) {
    return { ok: false, reason: "write_failed", error: err?.message || String(err) };
  }

  // Re-read what actually landed. The digest a mission cites is the digest of
  // the bytes in the repo, not of the bytes we intended to put there.
  const landed = readPackFiles(target);
  const digest = packDigest(landed.files);
  return {
    ok: true,
    name: pack.name,
    target,
    files: landed.files.map((f) => f.rel),
    digest,
    matches_source: digest === pack.digest,
  };
}

/**
 * THE DIGEST OF THE WHOLE MATERIALIZED TREE — NOT OF ONE PACK.
 *
 * `materializePack.digest` covers only the ONE pack it just wrote. It cannot
 * cover more: `materializeEmployee` writes `.claude/skills/employee/SKILL.md`
 * and `materializeSkills` leaves `.sessiontwin-skills.json` beside its own
 * directories, in the SAME root, from calls that return independently of this
 * one and of each other. A Verdict's `pack_digest` is documented (the cloud's
 * `_shared/verdict-evidence-write.ts`) as "which knowledge was in effect for
 * this mission" — the whole root, not one materializer's slice — so it can
 * only be computed here, at the call site, after every materializer that
 * touches `.claude/skills/` has already run.
 * `sessiontwin/scripts/local-plane/materialize.mjs`'s `digestOfTree()` computes
 * the identical thing over the identical root with the identical two
 * functions below, for exactly this reason — read that file before changing
 * this one, they must never drift apart.
 *
 * Never throws, and an EMPTY tree is treated the same as a MISSING one: both
 * mean "no knowledge was in effect", and `packDigest([])` would otherwise
 * hand back the hash of nothing, dressed as a measurement. Absence is `null`,
 * never a placeholder — a digest that cannot be computed sends nothing, and
 * never blocks the call it would have ridden on.
 *
 * @param {string} repo
 * @returns {string|null}
 */
export function materializedTreeDigest(repo) {
  try {
    const root = join(repo, ".claude", "skills");
    if (!existsSync(root)) return null;
    const { files } = readPackFiles(root);
    if (!files.length) return null;
    return packDigest(files);
  } catch {
    return null;
  }
}

/** One line for the operator, or null when no pack was asked for. */
export function knowledgePackLine(applied) {
  if (!applied) return null;
  if (!applied.ok) return `  ✗ knowledge pack refused — ${applied.error}`;
  return `  ✦ knowledge pack "${applied.name}" → ${applied.files.length} file(s) · ${applied.digest.slice(0, 19)}…`;
}

/**
 * THE EMPLOYEE THE WORK WAS GIVEN TO, where the agent already reads.
 *
 * Hiring wrote an Agent row with a role, a department and a code context —
 * and until 2026-08-22 the cloud claim returned only `agent_id`, which this
 * worker persisted and never read. Grep this package and `stwin/src` for
 * `role_title`: before that change there were no hits at all. So an unhired
 * workspace executed exactly like a hired one, and the founder's central act
 * — hiring an employee — could not influence a single mission.
 *
 * (An autonomy field was a fourth candidate here: HirePanel.jsx's hire form
 * sends one, but `agents` has no matching column, so it was a producer and a
 * waiting consumer with no middle — measured 2026-08-30, docs/PLAN-EMPLOYEES
 * .md §1. Deleted at this end the same day; the producer is not this file.)
 *
 * This carries it the last step, through the mechanism that already exists: a
 * pack is files, and the place Claude Code already looks is
 * `<repo>/.claude/skills/<name>/`. No Skill entity, no registry, no new control
 * plane — the named anti-goals stay unbuilt.
 *
 * It is deliberately NOT part of the mission goal. The goal is recorded on the
 * ledger and read by the comprehension gate; rewriting it to carry identity
 * would change what the mission is on the record, to describe who is doing it.
 * Identity belongs beside the work, not inside the statement of it.
 *
 * Same guard as a pack: nothing is written outside the repo's skills root.
 *
 * @param {{id?:string, display_name?:string, role_title?:string,
 *          department_id?:string, code_context?:string}|null} employee
 * @param {string} repo
 */
/**
 * The supervised brief reads this exact file. Absent file ⇒ absent section.
 * Written only when the claim actually carried code_context — never an empty
 * heading that invites the agent to assume a stack.
 */
function writeRepoUnderstanding(repo, codeContext) {
  const text = String(codeContext || "").trim();
  const dest = join(repo, ".stwin", "repo-understanding.json");
  if (!isInside(repo, dest)) return;
  const lines = text.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
  if (!lines.length) {
    clearClaimedUnderstanding(dest);
    return;
  }
  writeFileNoFollowWithin(repo, dest, `${JSON.stringify({ lines, source: "claim" })}\n`, REPO_FILE);
}

/**
 * Add this machine's own observation — how this repository's tests are run,
 * and whether the mission's policy lets the employee run them unasked (see
 * lib/test-command-grant.js) — to the REPOSITORY section of the brief.
 *
 * Same file, same reader as the claim's `code_context` above, because that
 * section is the one a participant is guaranteed to read and "the tests run
 * with `npm test --prefix app`" is an observation about the tree. Written
 * AFTER `materializeEmployee`, which owns the claim's lines: those are kept,
 * this machine's previous lines (recorded by value in `morning_lines`) are
 * replaced, and a file that is neither the claim's nor ours is left alone.
 * An empty `lines` removes only what this machine wrote. A planted symlink at
 * the path is unlinked, never followed ("wx"). Never throws.
 *
 * `replace` narrows what is replaced: when it is an array, only this
 * machine's previous lines that appear in it (or in `lines`) are removed, and
 * every other line this machine wrote is kept. A RESUMED mission needs that:
 * it grants no test commands (the frozen policy keeps what it froze), so the
 * only lines it writes are the roster's — and replacing every machine line
 * dropped the "Tests: …" line the first launch wrote while the policy still
 * granted the command (review of cecaf82). Absent, every previous machine
 * line is replaced, as before.
 *
 * @param {string} repo
 * @param {string[]} lines
 * @param {{replace?: string[]}} [opts]
 * @returns {{written: boolean, error?: string}}
 */
export function writeRepoObservation(repo, lines, { replace } = {}) {
  const dest = join(repo, ".stwin", "repo-understanding.json");
  const mine = (Array.isArray(lines) ? lines : []).map((l) => String(l)).filter((l) => l.trim());
  try {
    if (!existsSync(join(repo, ".stwin")) && !mine.length) return { written: false };
    const inside = stwinDirInside(repo);
    if (!inside.ok) return { written: false, error: `${inside.error} — not written` };
    let prior = null;
    let isLink = false;
    try { isLink = lstatSync(dest).isSymbolicLink(); } catch { /* absent */ }
    if (!isLink && existsSync(dest)) {
      try { prior = JSON.parse(readFileSync(dest, "utf8")); } catch { prior = undefined; }
      if (!prior || (prior.source !== "claim" && prior.source !== "morning")) {
        return { written: false, error: `${dest} is not this machine's file — left as it is` };
      }
    }
    const priorOurs = Array.isArray(prior?.morning_lines) ? prior.morning_lines : [];
    // The machine lines removed: all of them, or — with `replace` — only the
    // named ones (and any equal to a line written now, so none is doubled).
    const ours = Array.isArray(replace)
      ? priorOurs.filter((l) => replace.includes(l) || mine.includes(l))
      : priorOurs;
    const keptOurs = priorOurs.filter((l) => !ours.includes(l));
    const kept = (Array.isArray(prior?.lines) ? prior.lines : []).filter((l) => !ours.includes(l));
    const claimKept = kept.filter((l) => !keptOurs.includes(l));
    rmSync(dest, { force: true });
    const next = [...kept, ...mine];
    if (!next.length) return { written: false };
    const morningLines = [...keptOurs, ...mine];
    writeFileNoFollowWithin(repo, dest, `${JSON.stringify({
      lines: next,
      source: prior?.source === "claim" && claimKept.length ? "claim" : "morning",
      ...(morningLines.length ? { morning_lines: morningLines } : {}),
    })}\n`, { ...REPO_FILE, exclusive: true });
    return { written: true };
  } catch (err) {
    return { written: false, error: String(err?.message || err).slice(0, 160) };
  }
}

/* A claim with no code_context must not leave the PREVIOUS claim's text for
 * the brief to read (audit F36): mission one's understanding is not mission
 * two's. Only a file this machine wrote (`source: "claim"`) is removed. */
function clearClaimedUnderstanding(dest) {
  try {
    // Never read or remove through a symlinked .stwin (SEC-09 class).
    assertNoLinkBetween(join(dest, "..", ".."), join(dest, ".."));
    if (lstatSync(dest).isSymbolicLink()) return;
    if (JSON.parse(readFileSync(dest, "utf8"))?.source === "claim") rmSync(dest, { force: true });
  } catch {
    // absent or unreadable — nothing of ours to remove
  }
}

/* The head `buildEmployeeContent` (in materializeEmployee) writes, and the only
 * proof on disk that an employee/SKILL.md is this machine's. */
const OWN_EMPLOYEE_HEAD = /^---\nname: employee\ndescription: Who you are on this mission\b/;

/* The identity a previous claim wrote, removed when this claim carries none
 * (audit F36). This path runs on EVERY unbound run, a local `morning run`
 * included, so it must never delete what the repository keeps for itself:
 * `RESERVED_SKILL_SLUGS` only stops a granted skill from taking the name, it
 * does not make `.claude/skills/employee/` ours. So only a regular SKILL.md
 * with the head above is removed, then the directory only if that left it
 * empty. A repository's own employee skill, its scripts, and anything added
 * beside our file are left where they are. */
function clearEmployee(repo) {
  const target = packTargetDir(repo, "employee");
  const file = join(target, "SKILL.md");
  if (isInside(join(repo, ".claude", "skills"), target) && isInside(target, file)) {
    try {
      assertNoLinkBetween(repo, target);
      if (lstatSync(target).isDirectory() && lstatSync(file).isFile()
          && OWN_EMPLOYEE_HEAD.test(readFileSync(file, "utf8"))) {
        rmSync(file, { force: true });
        if (readdirSync(target).length === 0) rmdirSync(target);
      }
    } catch {
      // absent or unreadable — nothing of ours to remove
    }
  }
  writeRepoUnderstanding(repo, "");
}

/**
 * ── THE DESIGNED CONTEXT BUDGET (docs/PLAN-EMPLOYEES.md §1) ─────────────────
 *
 * Measured worst case before this budget existed (2026-09-24, on today's code
 * — the trigger- and code_context-duplication cuts below were already live):
 * 12 skills of ~2,000 B bodies plus a full identity materialized to
 * **30,058 B across 14 files**, `employee/SKILL.md` alone 405 B. The doc's
 * own 12,000 B ceiling was not enforced anywhere; only the two duplications
 * were cut. This is the enforcement — of the TASK-SKILL half only, per the
 * orchestrator ruling below.
 *
 * The order a model meets these files in, and the budget for each:
 *   brief §CONTRACT (guaranteed read, not written by this module)
 *   → employee/SKILL.md         ≤   600 B   (EMPLOYEE_BYTE_CEILING, enforced)
 *   → <role>-standard skill     written WHOLE, never dropped (see below)
 *   → up to 4 task skills       ≤ 6,000 B total (MAX_TASK_SKILLS / TASK_SKILLS_BYTE_CEILING, enforced)
 *
 * ORCHESTRATOR RULING (M1 repair round, 2026-09-24): "the role standard is
 * never dropped." Measured against the real templates
 * (`sessiontwin/src/lib/department-templates.js`, `JSON.stringify(t.standard)
 * .length` per department): 17 of 18 run 4,120-7,835 B, only legal's
 * (1,914 B) fits `STANDARD_BYTE_CEILING` (4,000 B) as designed. Enforcing the
 * design number as a drop condition would ship a regression against every
 * real hire but one — a worker with no standard of work on disk, which is the
 * one thing this feature exists to carry. So `STANDARD_BYTE_CEILING` is kept
 * as the DESIGNED number (still named in `docs/PLAN-EMPLOYEES.md` §1 and
 * still worth measuring against — see `standardOverCeiling` below) but is no
 * longer a drop condition: the standard candidate, when one is present, is
 * always admitted and written in full, whatever its size. Only the
 * TASK-skill pool and the duplicate-text cuts (trigger echo, code_context
 * echo) are still enforced as ceilings that can drop or degrade content.
 * Whether 4,000/6,000/12,000 B are the right numbers for the real templates
 * is NOT decided here — it is a founder decision (this lane's
 * `needs_founder`), because narrowing them would still not fit 17 of 18 real
 * standards, and widening them changes a number a founder wrote down in the
 * plan doc.
 *
 * What a task skill does not fit is DROPPED, never truncated mid-sentence: a
 * half a paragraph of a skill read as instruction is worse than no skill at
 * all, because it looks complete and is not. Drops are counted, never
 * silent — see `budgetDropped` on `materializeSkills`' return and
 * `skillsLine`, which names the task-skill budget by name (never "the
 * 12,000 B budget" — no code path compares anything to 12,000; that number is
 * the sum of the three sub-budgets, never a check of its own).
 */
const EMPLOYEE_BYTE_CEILING = 600;
const STANDARD_BYTE_CEILING = 4_000;
const MAX_TASK_SKILLS = 4;
const TASK_SKILLS_BYTE_CEILING = 6_000;

/** The one convention this file takes from `docs/PLAN-EMPLOYEES.md` §1, and the
 * one `employee-template.ts`'s `standardSlugForRole` states it takes from here:
 * the role's standard of work is the skill whose slug is `<role>-standard`,
 * DERIVED server-side so a template cannot name its own standard. A skill
 * matching this shape is judged against `STANDARD_BYTE_CEILING`; everything
 * else is a task skill judged against the task-skill budget.
 *
 * RESIDUAL RISK, MEASURED RATHER THAN GUESSED AT: this function only sees a
 * suffix, not the employee's role, so a task skill slug that happened to end
 * in `-standard` and arrived before the real standard in claim order would
 * take the 4,000 B allowance meant for the standard, pushing the real
 * standard into the 6,000 B task pool (or off the budget entirely). Measured
 * against all 18 shipped `DEPARTMENT_TEMPLATES` today
 * (`sessiontwin/src/lib/department-templates.js`): zero task-skill slugs end
 * in `-standard`, so this is inert against every real hire on this machine
 * right now, not a live bug.
 *
 * The "obvious" fix — pass the employee's role in and require an EXACT match
 * against `<role>-standard` — was tried in this measurement and rejected: the
 * `role` field `standardSlugForRole` actually uses (e.g. `software-engineer`)
 * is a separate value from `role_title` (e.g. "Software Engineer") that this
 * claim never carries, and naively slugifying `role_title` to guess it is
 * WRONG for 2 of 18 templates today (`social` → `social-super-agent` vs.
 * shipped `social`; `analytics` → `analyst` vs. shipped `data-analyst`).
 * Guessing would misidentify the standard for those two departments on every
 * hire — worse than the suffix match it would replace. The real fix is
 * carrying `role` (the template slug) through the claim alongside
 * `role_title` — a producer-side change in
 * `supabase/functions/_shared/employee-claim.ts` / `report/index.ts`, outside
 * this file's territory. Left as a suffix match, documented, not silently
 * "fixed" with a change that would introduce a worse defect. */
function isStandardSlug(slug) {
  return typeof slug === "string" && slug.endsWith("-standard");
}

export function materializeEmployee(employee, repo) {
  // Both refusals below clear what a previous claim on this repo wrote: an
  // unbound mission two must not be briefed as mission one's employee.
  if (!employee || typeof employee !== "object") {
    clearEmployee(repo);
    return { ok: false, reason: "no_employee" };
  }
  const role = String(employee.role_title || "").trim();
  const name = String(employee.display_name || "").trim();
  // An employee with neither a name nor a role carries nothing an agent could
  // act on. Writing an empty skill would look like context and be none.
  if (!role && !name) {
    clearEmployee(repo);
    return { ok: false, reason: "nothing_to_carry" };
  }

  const target = packTargetDir(repo, "employee");
  const skillsRoot = join(repo, ".claude", "skills");
  if (!isInside(skillsRoot, target)) {
    return { ok: false, reason: "escapes_repo", error: `refusing to write outside ${skillsRoot}` };
  }

  const department = employee.department_id ? String(employee.department_id) : "";
  const id = employee.id ? String(employee.id) : "";

  /**
   * `role`/`display_name` are already length-capped upstream (120 characters
   * each, `employee-claim.ts`), but 120 + 120 + the fixed boilerplate can
   * still clear 600 B (measured: 720 B for role+name alone at max length,
   * without department or id). So this file degrades rather than refuses:
   * each level below drops exactly one whole, non-essential line — never a
   * partial one — in the order a reader would miss it least. Role and name
   * are never dropped and never truncated: a partial name is a wrong name,
   * not a smaller one. `description:` is never dropped either — it is the
   * field Claude Code reads to decide whether to load the skill at all.
   */
  function buildEmployeeContent({ includeBoilerplate, includeDept, includeId }) {
    const lines = [
      "---",
      "name: employee",
      `description: Who you are on this mission${role ? ` — ${role}` : ""}. Read before acting.`,
      "---",
      "",
      `# ${name || role}`,
      "",
    ];
    if (includeBoilerplate) {
      lines.push(
        "You are executing this mission as a named employee of this company, not as a",
        "general assistant. Act within this role.",
        "",
      );
    }
    if (role) lines.push(`- **Role:** ${role}`);
    if (name) lines.push(`- **Name:** ${name}`);
    if (includeDept && department) lines.push(`- **Department:** ${department}`);
    if (includeId && id) lines.push(`- **Employee id:** ${id}`);
    // `code_context` is NOT echoed into this file. It used to be written here
    // AND into `.stwin/repo-understanding.json` (below), byte-for-byte the same
    // text — measured 2026-08-30 as up to 2,000 B of pure duplication per claim
    // (docs/PLAN-EMPLOYEES.md §1). The brief (`stwin/src/brief.js` §REPOSITORY)
    // is the ONE document a participant is guaranteed to read, so that copy is
    // kept and this one is dropped. Tradeoff, stated rather than hidden: an
    // agent that reads only this SKILL.md and never the brief loses this
    // section entirely. Accepted deliberately — the brief is the guaranteed
    // read, this file is not.
    lines.push("");
    return lines.join("\n");
  }

  // Most complete first; the last level (role + name only) is the floor and
  // is used verbatim even if it is still over budget — see the comment above.
  const levels = [
    { includeBoilerplate: true, includeDept: true, includeId: true },
    { includeBoilerplate: true, includeDept: true, includeId: false },
    { includeBoilerplate: true, includeDept: false, includeId: false },
    { includeBoilerplate: false, includeDept: false, includeId: false },
  ];
  let content = null;
  let leanest = null;
  for (const level of levels) {
    const candidate = buildEmployeeContent(level);
    leanest = candidate;
    if (Buffer.byteLength(candidate, "utf8") <= EMPLOYEE_BYTE_CEILING) {
      content = candidate;
      break;
    }
  }
  if (content === null) content = leanest;

  try {
    assertNoLinkBetween(repo, join(target, ".."));
    const dest = join(target, "SKILL.md");
    if (!isInside(target, dest)) return { ok: false, reason: "escapes_repo" };
    // NEVER A RECURSIVE DELETE OF A DIRECTORY MORNING DID NOT WRITE (audit
    // morning-run-2; hand-port of morning 1cb59a5, the ownership half — the
    // symlink half is fs-trust's above). This was `rmSync(target, {recursive})`,
    // which deleted a repository's OWN `.claude/skills/employee/` tree,
    // untracked files included — what clearEmployee already refuses to do. The
    // same discipline as clearEmployee: employee/ is ours only when it is empty
    // or holds nothing but a regular SKILL.md with OWN_EMPLOYEE_HEAD. Anything
    // else is the repository's own: refused `name_taken`, left untouched. A
    // symlinked employee/ (below what assertNoLinkBetween checked) is refused
    // `escapes_repo`.
    let targetStat = null;
    try { targetStat = lstatSync(target); } catch { /* absent — ours to create */ }
    if (targetStat) {
      if (targetStat.isSymbolicLink()) {
        return { ok: false, reason: "escapes_repo", error: `${target} is a symlink` };
      }
      const entries = targetStat.isDirectory() ? readdirSync(target) : null;
      const ours = entries !== null && entries.every((e) => e === "SKILL.md")
        && (entries.length === 0
          || (lstatSync(dest).isFile() && OWN_EMPLOYEE_HEAD.test(readFileSync(dest, "utf8"))));
      if (!ours) {
        return { ok: false, reason: "name_taken", error: `${target} is the repository's own, not written by morning` };
      }
      rmSync(dest, { force: true });
    }
    mkdirWithin(repo, target, { mode: 0o755 });
    writeFileNoFollowWithin(repo, dest, content, REPO_FILE);
    writeRepoUnderstanding(repo, employee.code_context);
    return { ok: true, name: "employee", path: dest, role: role || null };
  } catch (err) {
    return { ok: false, reason: "write_failed", error: err?.message || String(err) };
  }
}

/* Same shape the cloud enforces on `skills.slug`, repeated here because this
 * side writes a directory name with it. A slug that reached disk unchecked
 * would be a path, not a name. */
const SKILL_SLUG = /^[a-z0-9]([a-z0-9-]{0,46}[a-z0-9])?$/;

/* `employee` is written by materializeEmployee from the same claim. A skill
 * allowed to take that name would silently replace who the worker is. */
const RESERVED_SKILL_SLUGS = new Set(["employee"]);

/* The slugs this machine wrote last time, so a revoked skill can be removed
 * without ever deleting a directory the founder or a pack put there. Only
 * names we recorded ourselves are eligible for removal. */
const SKILLS_MANIFEST = ".sessiontwin-skills.json";

function readManagedSlugs(skillsRoot) {
  return readSkillsManifest(skillsRoot).managed;
}

/* `employee` is the claim's employee id the managed set was written for, or
 * null when the writer named none (an older manifest, or a caller with no
 * employee). The set lives per REPOSITORY, so without it nothing says whose
 * skills are on disk (audit F38). */
function readSkillsManifest(skillsRoot) {
  try {
    const raw = readFileSync(join(skillsRoot, SKILLS_MANIFEST), "utf8");
    const parsed = JSON.parse(raw);
    return {
      managed: Array.isArray(parsed?.managed) ? parsed.managed.filter((s) => SKILL_SLUG.test(s)) : [],
      employee: typeof parsed?.employee === "string" && parsed.employee ? parsed.employee : null,
    };
  } catch {
    return { managed: [], employee: null };
  }
}

/**
 * Write the skills this employee carries where Claude Code will find them.
 *
 * One directory per skill, replaced rather than merged, for the same reason a
 * pack is: a skill that was retired must not keep instructing from last run's
 * copy.
 *
 * Revocation is the same requirement one step further out. Rewriting only the
 * skills that were granted would leave a skill the company took away still
 * sitting in the repository, still being read — the employee would carry it
 * precisely because nobody sent it. So the slugs written here are recorded,
 * and a recorded slug that is no longer granted is removed.
 *
 * TWO PASSES. Pass 1 is structural — is this even a skill (real slug,
 * un-reserved, an actual instruction)? That refusal is unrelated to size and
 * unchanged from before. Pass 2 is THE DESIGNED CONTEXT BUDGET
 * (`EMPLOYEE_BYTE_CEILING` and friends, above `materializeEmployee`): among
 * the structurally-valid candidates, the one shaped `<role>-standard` gets up
 * to `STANDARD_BYTE_CEILING`, and up to `MAX_TASK_SKILLS` of the rest share
 * `TASK_SKILLS_BYTE_CEILING`, admitted in the order the claim presented them.
 * A candidate that does not fit is dropped whole — counted in `budgetDropped`,
 * never truncated — so the two refusal classes (malformed vs. did-not-fit)
 * never blur: a slug can appear in `refused` or count toward `budgetDropped`,
 * never both, because pass 2 only ever sees candidates pass 1 already
 * accepted.
 */
export function materializeSkills(skills, repo, { employeeId = null } = {}) {
  const list = Array.isArray(skills) ? skills : [];
  const written = [];
  const refused = [];
  const removed = [];
  const skillsRoot = join(repo, ".claude", "skills");
  const previouslyManaged = readManagedSlugs(skillsRoot);

  // ── PASS 1 — structural validity. Exactly the checks this function always
  // made, just building a candidate instead of writing immediately, so budget
  // selection (pass 2) can run before anything touches disk.
  const candidates = [];
  for (const skill of list) {
    const slug = String(skill?.slug || "").trim();
    const body = String(skill?.body || "").trim();
    if (!SKILL_SLUG.test(slug)) {
      refused.push({ slug: slug || "(unnamed)", reason: "bad_slug" });
      continue;
    }
    if (RESERVED_SKILL_SLUGS.has(slug)) {
      refused.push({ slug, reason: "reserved_slug" });
      continue;
    }
    // A skill with a name and no instruction reads as capability and is none.
    if (!body) {
      refused.push({ slug, reason: "no_instruction" });
      continue;
    }

    const target = packTargetDir(repo, slug);
    if (!isInside(skillsRoot, target)) {
      refused.push({ slug, reason: "escapes_repo" });
      continue;
    }

    const trigger = String(skill?.trigger || "").trim();
    const title = String(skill?.title || "").trim() || slug;
    const lines = [
      "---",
      `name: ${slug}`,
      `description: ${trigger || title}`,
      "---",
      "",
      `# ${title}`,
      "",
    ];
    // The trigger is NOT repeated in the body. It used to be written both
    // into the frontmatter `description:` above AND echoed here as
    // "**When this applies:**" — measured 2026-08-30 as up to 4,800 B of
    // pure duplication across 12 skills (docs/PLAN-EMPLOYEES.md §1). Keep
    // the frontmatter copy: `description:` is the functional field Claude
    // Code reads to decide whether to load the skill at all, so it must
    // survive on its own — this line only saves bytes the model already saw.
    lines.push(body, "");
    const content = lines.join("\n");
    candidates.push({ slug, target, content, body, bytes: Buffer.byteLength(content, "utf8") });
  }

  // ── PASS 2 — the designed budget. `standardIdx` is the FIRST candidate
  // shaped `<role>-standard`; a template only ever authors one, so a second
  // same-shaped slug (should one ever arrive) is not given the standard's
  // treatment — it competes for the task-skill budget like anything else.
  const standardIdx = candidates.findIndex((c) => isStandardSlug(c.slug));
  const admitted = new Set();
  // Every candidate that passed PASS 1 (i.e. is still GRANTED by this claim)
  // but did not make it past the byte budget. Kept as slugs, not just a
  // count, so a caller downstream (`skill-carriage.js`) can tell "the claim
  // withdrew this skill" apart from "this machine's budget could not fit a
  // skill the claim still grants" — two different events that used to share
  // one bucket. See `skillsLine` and `skillCarriageEntries` for the halves
  // that read this.
  const budgetDroppedSlugs = [];
  let standardBytes = null;
  let standardOverCeiling = false;

  // ORCHESTRATOR RULING (M1 repair round, 2026-09-24): "the role standard is
  // never dropped." The standard candidate, when one is present, is always
  // admitted and written in full — STANDARD_BYTE_CEILING is measured and
  // reported (see `standardOverCeiling` on the return value, and
  // `docs/PLAN-EMPLOYEES.md` §1) but is no longer a condition for writing it.
  // Truncating it would be worse than either extreme: a half a standard reads
  // as complete and is not. See the module-level comment above
  // `materializeEmployee` for the measurement against real templates.
  if (standardIdx !== -1) {
    const standard = candidates[standardIdx];
    admitted.add(standard);
    standardBytes = standard.bytes;
    standardOverCeiling = standard.bytes > STANDARD_BYTE_CEILING;
  }

  let taskBytes = 0;
  let taskCount = 0;
  for (let i = 0; i < candidates.length; i++) {
    if (i === standardIdx) continue;
    const c = candidates[i];
    if (taskCount < MAX_TASK_SKILLS && taskBytes + c.bytes <= TASK_SKILLS_BYTE_CEILING) {
      admitted.add(c);
      taskBytes += c.bytes;
      taskCount += 1;
    } else {
      budgetDroppedSlugs.push(c.slug);
    }
  }
  const budgetDropped = budgetDroppedSlugs.length;
  const budgetDroppedSet = new Set(budgetDroppedSlugs);

  // ── WRITE. Only admitted candidates touch disk, in the claim's original
  // order — budget selection decided WHO, not what order they land in.
  const managedBefore = new Set(previouslyManaged);
  for (const c of candidates) {
    if (!admitted.has(c)) continue;
    // A directory under this slug that this machine did not record is the
    // repository's own skill (audit F37): replacing it would delete the team's
    // files, and recording it would let the next revoke delete the rest.
    // Refused, named, never touched. `name_taken` is a local word, not one of
    // the five wire refusals, so `skillCarriageEntries` keeps it unreportable.
    if (!managedBefore.has(c.slug) && existsSync(c.target)) {
      refused.push({ slug: c.slug, reason: "name_taken", error: `${c.target} is the repository's own, not written by morning` });
      continue;
    }
    try {
      assertNoLinkBetween(repo, join(c.target, ".."));
      rmSync(c.target, { recursive: true, force: true });
      mkdirWithin(repo, c.target, { mode: 0o755 });
      const dest = join(c.target, "SKILL.md");
      if (!isInside(c.target, dest)) {
        refused.push({ slug: c.slug, reason: "escapes_repo" });
        continue;
      }
      writeFileNoFollowWithin(repo, dest, c.content, REPO_FILE);
      /* `bytes` and `digest` are measured off the exact string just written —
       * never re-read from disk — so a report built from this entry can never
       * disagree with what this process itself put there. `digest` is BARE
       * hex, deliberately the opposite convention from `packDigest()` above
       * (`sha256:<hex>`): the carriage report this feeds
       * (`lib/skill-carriage.js`) sends it to a column the cloud checks with
       * `~ '^[0-9a-f]{64}$'`, not `~ '^sha256:'`. */
      written.push({ slug: c.slug, path: dest, bytes: c.bytes, digest: createHash("sha256").update(c.content, "utf8").digest("hex") });
    } catch (err) {
      refused.push({ slug: c.slug, reason: "write_failed", error: err?.message || String(err) });
    }
  }

  // A slug last written on a previous run and NOT written this run splits
  // into two different facts, and only one of them is "revoked":
  //   · genuinely revoked  — the claim no longer grants it at all (absent
  //     from `candidates`, i.e. `skills` this time). The company took it
  //     back; report it.
  //   · budget-dropped     — the claim still grants it (it is in
  //     `budgetDroppedSlugs`), it simply lost the byte budget this run. The
  //     stale copy still must not keep instructing the agent, so its
  //     directory is still removed — but calling that "revoked" would say
  //     the company withdrew a skill it did not, which is exactly the kind
  //     of status word §38 forbids inventing. Silence on this branch, not a
  //     second "revoked" line: it is already counted once, honestly, in
  //     `budgetDropped` / `budgetDroppedSlugs`.
  const granted = new Set(written.map((s) => s.slug));
  for (const slug of previouslyManaged) {
    if (granted.has(slug) || RESERVED_SKILL_SLUGS.has(slug)) continue;
    const target = packTargetDir(repo, slug);
    if (!isInside(skillsRoot, target)) continue;
    try {
      if (existsSync(target)) {
        assertNoLinkBetween(repo, join(target, ".."));
        rmSync(target, { recursive: true, force: true });
        if (!budgetDroppedSet.has(slug)) removed.push(slug);
      }
    } catch (err) {
      refused.push({ slug, reason: "revoke_failed", error: err?.message || String(err) });
    }
  }

  /* THE STANDARD ALSO TRAVELS IN THE BRIEF. The SKILL.md above is read only if
   * Claude Code decides to open it; the brief is the one document a participant
   * is guaranteed to read, and stwin's brief takes its `# STANDARD` section from
   * exactly one file (`standardOf`, stwin/src/supervise.js). Removed first and
   * written back only when this claim's standard was written, so a previous
   * employee's standard never survives into this mission's brief. */
  const standardWritten = standardIdx !== -1 && written.some((w) => w.slug === candidates[standardIdx].slug);
  const standardSeam = writeStandardSeam(repo, standardWritten ? candidates[standardIdx].body : null);
  if (standardSeam.error) refused.push({ slug: "(standard seam)", reason: "write_failed", error: standardSeam.error });

  /* Only leave a manifest where there is something to track. A repo that was
   * never given a skill keeps a clean .claude directory. */
  if (written.length || previouslyManaged.length) {
    try {
      writeFileNoFollowWithin(
        repo,
        join(skillsRoot, SKILLS_MANIFEST),
        `${JSON.stringify({
          managed: written.map((s) => s.slug).sort(),
          // Whose set this is, so an unread grant can keep it only for the
          // same employee (`applyEmployeeSkills`). Absent when none was named.
          ...(typeof employeeId === "string" && employeeId ? { employee: employeeId } : {}),
        }, null, 2)}\n`,
        REPO_FILE,
      );
    } catch (err) {
      refused.push({ slug: "(manifest)", reason: "write_failed", error: err?.message || String(err) });
    }
  }

  // `budgetDropped` is reported here, not folded into `refused`: it is not a
  // malformed skill and must never earn one of the six `refused` reason words
  // `skill-carriage.js` walks (`SKILL_CARRIAGE_REFUSALS`, frozen at five for
  // the wire). It is the same class of fact the cloud's own `skills_dropped`
  // already is — "arrived, was fine, did not fit" — but it is NOT the same
  // event: the cloud's drop and this machine's drop have different causes, so
  // `skillsLine` below reports them as two separate sentences rather than
  // folding them into one.
  return {
    ok: refused.length === 0,
    written,
    refused,
    removed,
    budgetDropped,
    budgetDroppedSlugs,
    // Measured, never enforced: the standard is always written whole (see
    // the ORCHESTRATOR RULING comment above), so these two fields exist for
    // reporting only — a caller (or a founder) can see the design ceiling was
    // exceeded without that fact ever having dropped or truncated anything.
    standardBytes,
    standardOverCeiling,
  };
}

/**
 * The employee's skills, applied to the repository, as the claim path does it.
 *
 * `skills_unknown: true` (audit F38) is the cloud saying its `employee_skills`
 * read FAILED: `skills: []` on that claim means "nothing was read", not "no
 * grants". Materializing it as-is removed every skill written last run and
 * logged "skills revoked" for a withdrawal nobody made.
 *
 * But the managed set on disk is recorded per repository, not per employee,
 * so "leave it as it is" is only safe when it was written for THIS employee.
 * Kept only when the manifest names this claim's employee id; every other case
 * — a different employee, a manifest with no owner, a claim with no id — fails
 * closed exactly as an empty grant does (the previous employee's skills and
 * standard never brief this mission), and the line says UNKNOWN, never
 * "revoked": nobody withdrew anything, the answer is not known.
 *
 * `applied: null` is NOT ATTEMPTED — nothing was materialized, so nothing is
 * reported as carried. Never throws beyond what `materializeSkills` would.
 *
 * @returns {{applied: object|null, line: string|null}}
 */
export function applyEmployeeSkills(employee, repo) {
  const employeeId = typeof employee?.id === "string" && employee.id ? employee.id : null;
  if (employee?.skills_unknown === true) {
    const skillsRoot = join(repo, ".claude", "skills");
    const onDisk = readSkillsManifest(skillsRoot);
    if (employeeId && onDisk.employee === employeeId) {
      return {
        applied: null,
        line: "  ? skills UNKNOWN — the company could not read this employee's grant; "
          + (onDisk.managed.length
            ? `the skills already written for this employee were left as they are (${onDisk.managed.join(", ")})`
            : "none are on disk, none were written"),
      };
    }
    const applied = materializeSkills([], repo, { employeeId });
    const cleared = applied.removed;
    const failed = applied.refused.map((bad) => `\n  ✗ skill refused — ${bad.slug}: ${bad.error || bad.reason}`).join("");
    return {
      applied,
      line: "  ? skills UNKNOWN — the company could not read this employee's grant; "
        + (cleared.length
          ? `the skills on disk (${cleared.join(", ")}) were not recorded as this employee's, so they were removed`
          : "none were written")
        + failed,
    };
  }
  const applied = materializeSkills(employee?.skills, repo, { employeeId });
  return { applied, line: skillsLine(applied, employee?.skills_dropped || 0) };
}

/**
 * Create `<repo>/.stwin` if needed and prove it is a real directory inside the
 * repository: a `.stwin` symlinked out of the repo (or onto the repo itself)
 * is refused, so nothing written "into .stwin" can land elsewhere. The one
 * copy of the containment guard both seam writers use (`writeStandardSeam`,
 * `materializeBriefSeams`; debt D6). Throws what `mkdirSync`/`realpathSync`
 * throw; each caller already turns a throw into its own never-throws result.
 *
 * @returns {{ok: true} | {ok: false, error: string}}
 */
function stwinDirInside(repo) {
  const stwinDir = join(repo, ".stwin");
  try {
    mkdirWithin(repo, stwinDir, { mode: 0o755 });
  } catch (e) {
    if (e?.code !== "ESYMLINK_REFUSED") throw e;
    // A symlinked .stwin is refused in the words the containment guard uses.
    let to = "elsewhere";
    try { to = realpathSync(stwinDir); } catch { /* dangling */ }
    return { ok: false, error: `.stwin resolves to ${to}, outside ${realpathSync(repo)} (${e.message})` };
  }
  const realRepo = realpathSync(repo);
  const realStwin = realpathSync(stwinDir);
  if (!lstatSync(realStwin).isDirectory() || !isInside(realRepo, realStwin) || realStwin === realRepo) {
    return { ok: false, error: `.stwin resolves to ${realStwin}, outside ${realRepo}` };
  }
  return { ok: true };
}

/** Where the runtime's brief reads the employee's standard (stwin `standardOf`). */
export const STANDARD_SEAM_RELATIVE_PATH = ".stwin/standard.md";

/**
 * Replace `.stwin/standard.md` with `body`, or only remove it when `body` is
 * null. The same guards as `materializeBriefSeams`: a `.stwin` that resolves
 * outside the repository is refused, and a planted symlink is unlinked, never
 * followed ("wx" creates only). Never throws.
 *
 * @returns {{written: boolean, error?: string}}
 */
function writeStandardSeam(repo, body) {
  const dest = join(repo, STANDARD_SEAM_RELATIVE_PATH);
  try {
    if (!existsSync(join(repo, ".stwin")) && body == null) return { written: false };
    const inside = stwinDirInside(repo);
    if (!inside.ok) return { written: false, error: `${inside.error} — standard not written` };
    rmSync(dest, { force: true });
    if (body == null) return { written: false };
    writeFileNoFollowWithin(repo, dest, `${body}\n`, { ...REPO_FILE, exclusive: true });
    return { written: true };
  } catch (err) {
    return { written: false, error: String(err?.message || err).slice(0, 160) };
  }
}

/**
 * One line for the operator.
 *
 * Unlike a pack, silence here is not acceptable: the whole reason skills
 * reached nobody for weeks is that the refusal rendered as nothing.
 */
export function skillsLine(applied, dropped = 0) {
  if (!applied) return null;
  const parts = [];
  if (applied.written?.length) {
    parts.push(`  ✦ skills → ${applied.written.map((s) => s.slug).join(", ")}`);
  }
  if (applied.removed?.length) {
    parts.push(`  ✦ skills revoked → ${applied.removed.join(", ")}`);
  }
  for (const bad of applied.refused || []) {
    parts.push(`  ✗ skill refused — ${bad.slug}: ${bad.error || bad.reason}`);
  }
  // Two DIFFERENT events, reported as two different sentences on purpose.
  // `dropped` is the cloud's own count (`employee.skills_dropped` — the
  // 12-skill/24,000-char claim cap) and the cloud is telling the truth when
  // it says those "were not sent": they never left the claim response.
  // `applied.budgetDropped` is the opposite direction — this machine's own
  // task-skill materialization budget (MAX_TASK_SKILLS / TASK_SKILLS_BYTE_
  // CEILING, `docs/PLAN-EMPLOYEES.md` §1) — and those skills WERE sent; they
  // arrived in the claim and this machine chose not to write them to disk.
  // Folding the two into one "were not sent" line (as this used to) told the
  // founder a false cause for the local drop and sent them to debug the
  // cloud's claim cap for a decision this machine made.
  //
  // Named by the actual mechanism, not "12,000 B": no code path compares
  // anything to 12,000 — that number is only the sum of the three sub-budgets
  // in the design doc. The role standard is never budget-dropped (see the
  // ORCHESTRATOR RULING at `materializeSkills`), so every skill counted here
  // is a task skill that lost the task-skill pool, and the sentence says so.
  if (dropped > 0) {
    parts.push(`  ✗ ${dropped} more skill${dropped === 1 ? "" : "s"} did not fit the claim and were not sent`);
  }
  const budgetDropped = applied.budgetDropped || 0;
  if (budgetDropped > 0) {
    parts.push(
      `  ✗ ${budgetDropped} task skill${budgetDropped === 1 ? "" : "s"} arrived but did not fit this machine's `
      + `task-skill budget (at most ${MAX_TASK_SKILLS} skills, ${TASK_SKILLS_BYTE_CEILING.toLocaleString()} B total), `
      + `so ${budgetDropped === 1 ? "it was" : "they were"} not written to disk`,
    );
  }
  if (applied.standardOverCeiling) {
    const over = applied.standardBytes ?? 0;
    parts.push(
      `  · the role standard was ${over.toLocaleString()} B, over the designed ${STANDARD_BYTE_CEILING.toLocaleString()} B `
      + `ceiling (docs/PLAN-EMPLOYEES.md §1) — written in full anyway, never dropped or truncated`,
    );
  }
  return parts.length ? parts.join("\n") : null;
}

/** One line for the operator, in the same voice as a pack's. */
export function employeeLine(applied) {
  if (!applied) return null;
  if (!applied.ok) {
    return applied.reason === "no_employee" || applied.reason === "nothing_to_carry"
      ? null
      : `  ✗ employee context refused — ${applied.error || applied.reason}`;
  }
  return `  ✦ employee context → ${applied.role || applied.name}`;
}

/**
 * THE RUN THAT CARRIES NOBODY, SAID OUT LOUD.
 *
 * `employeeLine` returns null for `no_employee` on purpose — and that null is
 * exactly why `morning run` shipped for weeks handing the agent no role and no
 * skills without a single character of output about it. `bin/morning.js` never
 * passed `employee` (it still does not; the CLI has nothing to pass), `run.js`
 * defaulted it to null, `materializeEmployee` answered `no_employee`, and the
 * renderer turned that into nothing. Seven separate defects this month share
 * that shape: a correct pipe whose invocation point is a silent no-op.
 *
 * So this is a SECOND renderer rather than a change to the first. `employeeLine`
 * answers "what happened to the employee we were given" and null is the honest
 * answer when there was none; this answers "is this run bound to anyone", which
 * is a different question with a different audience — the person reading the
 * terminal, who otherwise has no way to tell an unbound run from a bound one.
 *
 * It is a fact, not a warning. There is nothing wrong with running unbound; the
 * defect was being unable to see it.
 *
 * Three deliberate silences:
 *   · demo          the demo is a scripted tour, it has no company and no
 *                   employee by construction, and nagging through it is noise
 *                   in the first thing a new operator ever sees.
 *   · an employee   printed only when NOBODY arrived. A thin employee is a
 *                   different fact and gets a different line.
 *   · a refusal     `write_failed` and `escapes_repo` are already spoken by
 *                   `employeeLine`. Two lines for one event is not honesty.
 *
 * `provenance` decides the remedy, and getting that wrong would be its own
 * fiction: `morning watch` is the answer for a local run and an insult inside
 * one, because a claimed mission with no employee is an unhired workspace, and
 * the fix for that lives in Mission Control.
 *
 * @param {{ok?:boolean, reason?:string}|null} applied  what materializeEmployee returned
 * @param {{demo?:boolean, provenance?:string}} ctx
 * @returns {string|null}
 */
export function unboundRunLine(applied, { demo = false, provenance = "local" } = {}) {
  if (demo) return null;
  if (!applied || applied.ok) return null;
  if (applied.reason === "nothing_to_carry") {
    // An employee DID arrive, so skills may well have been written from the
    // same claim — this line must not claim they were not.
    return "  · unbound run — an employee arrived carrying neither a name nor a role, so nothing on this mission says who is doing it.";
  }
  if (applied.reason !== "no_employee") return null;
  return provenance === "local"
    ? "  · unbound run — no employee: no role and no skills reached the agent.\n"
      + "    `morning run` never carries one; `morning watch` takes the employee off the mission claim."
    : "  · unbound run — the claim carried no employee: no role and no skills reached the agent.\n"
      + "    Hire an employee in Mission Control and bind them to this repository.";
}

/* ═══════════════════════════════════════════════════════════════════════════
 * THE CONTEXT PACK — what the COMPANY knows, beside what the EMPLOYEE is.
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `materializeEmployee` above writes WHO this worker is: role, name,
 * department. The pack is the other half — what the company knows right now,
 * compiled on the cloud from the Twin and travelling with the lease.
 *
 * Two rules, both of them the same rule `writeRepoUnderstanding` follows:
 *
 * 1. IT IS NOT ECHOED INTO THE SKILL. A SKILL.md is always-loaded identity;
 *    the pack is per-mission fact, and a fact glued into an identity file
 *    outlives the mission it was true for. The 2026-09-03 note above records
 *    the same mistake being made with `code_context` and undone.
 *
 * 2. IT IS WRITTEN ONLY WHEN THE CLAIM ACTUALLY CARRIED ONE. An empty pack
 *    file is worse than none: it reads as "the company knows nothing", when
 *    the truth is that the cloud could not compile one (an unpushed
 *    migration, most often) and the worker should fall back to reading the
 *    repository. `context_pack_status` on the wire says which, and it is
 *    recorded beside the file so the reason survives the run.
 *
 * The digest is what makes this auditable: the same value the cloud computed,
 * written next to the pack, so a later reader can prove which pack a mission
 * was actually handed rather than which one the database holds today.
 */

/** Where a claimed pack lands. Beside `repo-understanding.json`, same root. */
export const CONTEXT_PACK_RELATIVE_PATH = ".stwin/context-pack.json";

/**
 * The `.stwin/` files stwin's brief reads (`founderRulingsOf`,
 * `missionHistoryOf`, `assertedLearningsOf` in stwin/src/supervise.js).
 * Until these were written, the pack reached the disk and no brief read it.
 */
export const BRIEF_SEAMS = Object.freeze({
  rulings: ".stwin/founder-rulings.json",
  history: ".stwin/mission-history.json",
  learnings: ".stwin/asserted-learnings.json",
});

const LEARNING_KINDS = new Set(["failure", "learning", "assumption"]);

/** The cloud's own cap on `asserted_learnings`; an oversized claim is cut here too. */
export const ASSERTED_LEARNINGS_CAP = 30;

/** One asserted-learning row as the claim carries it, or null if it is not one. */
function learningRow(r) {
  if (!r || typeof r !== "object") return null;
  const kind = String(r.kind || "");
  const statement = String(r.statement || "").trim();
  if (!LEARNING_KINDS.has(kind) || statement.length < 20 || statement.length > 600) return null;
  // SEC-20: the same gate extraction applies, at ingestion — the rows arrive
  // from the plane, which may hold rows this machine's extractor never saw.
  if (unsafeLearningReason(statement)) return null;
  return {
    kind,
    statement,
    mission_id: r.mission_id ? String(r.mission_id) : null,
    verdict: r.verdict ? String(r.verdict) : null,
    created_at: r.created_at ? String(r.created_at) : null,
  };
}

/**
 * Write the three brief seams from one claim. Every seam is REMOVED first and
 * only the ones the claim has rows for are written back: a file left by an
 * earlier claim in the same worktree would put another mission's rulings or
 * history into this mission's brief, and removing first means a write that
 * fails halfway (a full disk) leaves a thinner brief, never a stale one.
 *
 * Rulings and history are rows of the context pack, which carries nothing a
 * model wrote. Asserted learnings are NOT in the pack for exactly that reason —
 * they arrive beside it as `asserted_learnings`, and stwin renders them under
 * their own UNVERIFIED heading. `learnings`, when given, is the already-ordered
 * list to write (see `rankLearnings` in lib/hindsight.js); otherwise the claim's
 * own order, newest first, is kept. At most ASSERTED_LEARNINGS_CAP are kept.
 *
 * A `.stwin` that resolves outside the repository is refused outright; a seam
 * that is a symlink is unlinked, never followed.
 *
 * Never throws, and never refuses a mission: a thinner brief, not a stopped one.
 *
 * @returns {{written: string[], removed: string[], counts: {rulings:number, history:number, learnings:number}, error?: string}}
 */
export function materializeBriefSeams(repo, { contextPack = null, assertedLearnings = null, learnings = null } = {}) {
  const written = [];
  const gone = [];
  const counts = { rulings: 0, history: 0, learnings: 0 };
  const result = (error) => {
    const removed = gone.filter((rel) => !written.includes(rel));
    return error ? { written, removed, counts, error: String(error).slice(0, 160) } : { written, removed, counts };
  };
  try {
    const pack = contextPack && typeof contextPack === "object" ? contextPack : null;
    const rows = {
      rulings: Array.isArray(pack?.standing?.rulings) ? pack.standing.rulings.filter((r) => r && typeof r === "object") : [],
      history: Array.isArray(pack?.history?.missions) ? pack.history.missions.filter((r) => r && typeof r === "object") : [],
      learnings: (Array.isArray(learnings) ? learnings : Array.isArray(assertedLearnings) ? assertedLearnings : [])
        .map(learningRow).filter(Boolean).slice(0, ASSERTED_LEARNINGS_CAP),
    };
    const inside = stwinDirInside(repo);
    if (!inside.ok) return result(`${inside.error} — nothing written`);

    const failures = [];
    for (const rel of Object.values(BRIEF_SEAMS)) {
      const dest = join(repo, rel);
      let present = false;
      try { lstatSync(dest); present = true; } catch { /* absent */ }
      if (!present) continue;
      try { rmSync(dest, { force: true }); gone.push(rel); } catch (e) { failures.push(`${rel}: ${e?.code || e?.message || e}`); }
    }

    for (const [name, rel] of Object.entries(BRIEF_SEAMS)) {
      counts[name] = rows[name].length;
      if (!rows[name].length) continue;
      // "wx": create only — a symlink planted after the removal is not followed.
      writeFileNoFollowWithin(repo, join(repo, rel), `${JSON.stringify({ rows: rows[name], source: "claim", written_at: new Date().toISOString() })}\n`, { ...REPO_FILE, exclusive: true });
      written.push(rel);
    }
    return result(failures.length ? `not removed: ${failures.join("; ")}` : null);
  } catch (e) {
    return result(e?.message || e);
  }
}

/**
 * The run log's one line about the seams. Asserted learnings the cloud did not
 * look for are UNKNOWN, never "0": zero means it looked and found none.
 *
 * @param {{rulings:number, history:number, learnings:number}} counts
 * @param {{assertedLearnings?: unknown, status?: string|null}} [opts]
 */
export function briefSeamsLine(counts, { assertedLearnings = null, status = null } = {}) {
  const learned = Array.isArray(assertedLearnings)
    ? `${counts?.learnings ?? 0} asserted learning(s)`
    : `asserted learnings UNKNOWN (${status || "absent"})`;
  return `brief seams: ${counts?.rulings ?? 0} ruling(s) · ${counts?.history ?? 0} earlier mission(s) · ${learned}`;
}

/**
 * Write the pack a claim carried. Never throws — a pack is an optimisation,
 * and a mission that cannot start because its briefing failed to serialise is
 * strictly worse than one that reads the repository the old way.
 *
 * @param {string} repo
 * @param {{context_pack?:object|null, context_pack_digest?:string|null,
 *          context_pack_status?:string|null}|null} claimed
 * @returns {{written:boolean, reason:string, path?:string, digest?:string|null, bytes?:number|null}}
 */
export function materializeContextPack(repo, claimed) {
  try {
    if (!claimed || typeof claimed !== "object") return { written: false, reason: "no_claim" };
    const pack = claimed.context_pack;
    const status = String(claimed.context_pack_status || "").trim() || "absent";
    /* An absent pack is REPORTED, not silently skipped: `twin_relation_missing`
     * and `over_budget` are different problems with different fixes, and a run
     * log that says only "no pack" sends the reader to the wrong one. */
    if (!pack || typeof pack !== "object") return { written: false, reason: status };

    const dest = join(repo, CONTEXT_PACK_RELATIVE_PATH);
    if (!isInside(repo, dest)) {
      return { written: false, reason: "escapes_repo" };
    }
    const digest = String(claimed.context_pack_digest || "").trim() || null;
    const body = {
      pack,
      /* The cloud's digest, kept verbatim. NOT recomputed here: recomputing it
       * would only prove this file agrees with itself, where the point is to
       * prove it agrees with what the cloud sent. */
      digest,
      source: "claim",
      written_at: new Date().toISOString(),
    };
    const text = `${JSON.stringify(body)}\n`;
    writeFileNoFollowWithin(repo, dest, text, REPO_FILE);
    return {
      written: true,
      reason: "written",
      path: CONTEXT_PACK_RELATIVE_PATH,
      digest,
      bytes: Buffer.byteLength(text, "utf8"),
    };
  } catch (e) {
    return { written: false, reason: `write_failed: ${String(e?.message || e).slice(0, 120)}` };
  }
}

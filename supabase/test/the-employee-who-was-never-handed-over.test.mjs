/**
 * A skill nobody sends is not a skill the employee has.
 *
 * REGRESSION SOURCE — production, measured 2026-08-27. morning shipped
 * `materializeEmployee`, which writes .claude/skills/employee/SKILL.md from
 * `claimed.employee`, and it was covered by its own passing tests. The
 * Supabase claim response never contained an `employee` field at all, so on
 * every live mission the function received null, returned `no_employee`, and
 * wrote nothing. `employeeLine()` renders `no_employee` as null, so the
 * operator saw no refusal either: a built, tested, silent no-op.
 *
 * These tests fail if the claim payload is ever shaped so that a bound
 * employee or skill reaches the worker as nothing, or so that a worker is
 * told it carries skills that were dropped in transit.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const claim = await import(
  pathToFileURL(join(ROOT, "functions/_shared/employee-claim.ts")).href
);
const {
  employeeForClaim,
  shapeClaimSkills,
  codeContextFromUnderstanding,
  MAX_CLAIM_SKILLS,
  MAX_CLAIM_SKILL_CHARS,
  MAX_CLAIM_CONTEXT_CHARS,
} = claim;

const grant = await import(
  pathToFileURL(join(ROOT, "functions/_shared/employee-grant.ts")).href
);
const { readEmployeeGrant } = grant;

const agent = {
  id: "agent-1",
  display_name: "Maya",
  role_title: "Staff Engineer",
  department_id: "dept-eng",
};

const skill = (over = {}) => ({
  slug: "graphify-first",
  title: "Graphify before grep",
  trigger: "Any question about this codebase",
  body: "Run `graphify query` before broad reads.",
  status: "active",
  ...over,
});

describe("the employee is actually handed over", () => {
  it("carries the identity morning renders into SKILL.md", () => {
    const out = employeeForClaim(agent, []);
    assert.equal(out.display_name, "Maya");
    assert.equal(out.role_title, "Staff Engineer");
    assert.equal(out.department_id, "dept-eng");
    assert.equal(out.id, "agent-1");
  });

  it("returns null rather than an empty shell", () => {
    assert.equal(employeeForClaim(null), null);
    assert.equal(employeeForClaim(undefined), null);
    // No name, no role, no skills: writing this would look like context.
    assert.equal(employeeForClaim({ id: "a", department_id: "d" }, []), null);
  });

  it("still travels for a nameless agent that carries a skill", () => {
    const out = employeeForClaim({ id: "a" }, [skill()]);
    assert.ok(out, "a bound skill is worth the trip on its own");
    assert.equal(out.skills.length, 1);
  });
});

describe("skills survive the trip intact or are declared missing", () => {
  it("passes the instruction through verbatim", () => {
    const out = employeeForClaim(agent, [skill()]);
    assert.equal(out.skills[0].slug, "graphify-first");
    assert.equal(out.skills[0].body, "Run `graphify query` before broad reads.");
    assert.equal(out.skills[0].trigger, "Any question about this codebase");
  });

  it("drops a retired skill and a skill with no instruction", () => {
    const { skills } = shapeClaimSkills([
      skill({ slug: "retired-one", status: "retired" }),
      skill({ slug: "hollow", body: "   " }),
      skill(),
    ]);
    assert.deepEqual(skills.map((s) => s.slug), ["graphify-first"]);
  });

  it("titles a skill by its slug rather than shipping it blank", () => {
    const { skills } = shapeClaimSkills([skill({ title: "" })]);
    assert.equal(skills[0].title, "graphify-first");
  });

  it("says how many it dropped instead of implying the worker has them all", () => {
    const many = Array.from({ length: MAX_CLAIM_SKILLS + 3 }, (_, i) =>
      skill({ slug: `skill-${i}` }));
    const out = employeeForClaim(agent, many);
    assert.equal(out.skills.length, MAX_CLAIM_SKILLS);
    assert.equal(out.skills_dropped, 3);
  });

  it("bounds the payload by characters, not just by count", () => {
    const heavy = Array.from({ length: 6 }, (_, i) =>
      skill({ slug: `heavy-${i}`, body: "x".repeat(8_000) }));
    const out = employeeForClaim(agent, heavy);
    const chars = out.skills.reduce((sum, s) => sum + s.body.length, 0);
    assert.ok(chars <= MAX_CLAIM_SKILL_CHARS, `payload was ${chars} chars`);
    assert.ok(out.skills_dropped > 0, "dropping must be reported");
  });

  it("reports nothing dropped when nothing was", () => {
    const out = employeeForClaim(agent, [skill()]);
    assert.equal(out.skills_dropped, undefined);
  });
});

describe("repository understanding reaches the employee or stays absent", () => {
  it("joins observed lines onto the claim payload", () => {
    const out = employeeForClaim(agent, [], {
      understanding: { code_context_lines: ["- Repository — acme/app", "- Language — JavaScript"] },
    });
    assert.match(out.code_context, /acme\/app/);
    assert.match(out.code_context, /JavaScript/);
  });

  it("omits the field when nothing was observed — never an empty stack", () => {
    assert.equal(employeeForClaim(agent, []).code_context, undefined);
    assert.equal(codeContextFromUnderstanding(null), null);
    assert.equal(codeContextFromUnderstanding({}), null);
    assert.equal(codeContextFromUnderstanding({ code_context_lines: [] }), null);
  });

  it("caps a bloated observation so the claim still starts", () => {
    const huge = { code_context_lines: ["x".repeat(MAX_CLAIM_CONTEXT_CHARS + 80)] };
    const out = codeContextFromUnderstanding(huge);
    assert.ok(out.length <= MAX_CLAIM_CONTEXT_CHARS);
  });
});

describe("the claim handler still sends the field", () => {
  /*
   * REPOINTED 2026-09-03. `employeeForClaim`'s shaping call, the
   * `.select("understanding")` join and the `{ understanding }` argument all
   * moved out of `report/index.ts` into `_shared/employee-grant.ts`'s
   * `readEmployeeGrant` the same day, so a SECOND caller (`start`) could bind
   * an employee the same way instead of growing a private copy — see that
   * file's header. The three grep assertions this block used to run went
   * green for the wrong reason: `/employeeForClaim/` still matched, but only
   * a PROSE COMMENT at `report/index.ts:772` ("`employeeForClaim` returns
   * null for a row with no name…") that would stay green forever even if
   * `report/index.ts` stopped shaping an employee at all, and the other two
   * greps had moved out of this file entirely and were failing honestly.
   *
   * The source check below is real wiring, not a symbol that can survive in
   * a comment: `report/index.ts` must call the extraction, `bindEmployeeGrant`,
   * from BOTH the claim and the start branches, and the claim response must
   * still carry the field. The behavioural half — that `readEmployeeGrant`
   * actually folds `repositories.understanding` into `employee.code_context`
   * — is driven against a stub client below, which is the fix the handoff
   * asked for: "better than repointing a grep."
   */
  it("the claim response still carries the field, shaped by the real extraction", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(join(ROOT, "functions/report/index.ts"), "utf8");
    assert.match(src, /import \{ bindEmployeeGrant \} from "\.\.\/_shared\/employee-grant\.ts";/,
      "claim (and start) must shape an employee through the one extraction, not a private copy");
    const claimCalls = [...src.matchAll(/bindEmployeeGrant\(sr, \{/g)];
    assert.ok(claimCalls.length >= 2, "both the claim branch and the start branch must call it");
    assert.match(src, /^\s+employee,$/m, "claim response must carry the field");
  });
});

describe("readEmployeeGrant actually shapes an employee out of the database", () => {
  /** A stub `SupabaseClient` covering exactly the calls `readEmployeeGrant` makes. */
  function stubClient({ agent, skillRows = [], skillsError = null, understanding = null } = {}) {
    function builder(table) {
      const filters = [];
      const b = {
        select() { return b; },
        eq(col, val) { filters.push({ col, val }); return b; },
        async maybeSingle() {
          if (table === "agents") {
            const match = agent && filters.every((f) => String(agent[f.col] ?? "") === String(f.val));
            return { data: match ? agent : null, error: null };
          }
          if (table === "repositories") {
            return { data: understanding !== null ? { understanding } : null, error: null };
          }
          throw new Error(`stub: unexpected maybeSingle() on "${table}"`);
        },
        then(resolve, reject) {
          if (table !== "employee_skills") {
            return Promise.reject(new Error(`stub: unexpected bare await on "${table}"`)).catch(reject);
          }
          return Promise.resolve(
            skillsError ? { data: null, error: skillsError } : { data: skillRows, error: null },
          ).then(resolve, reject);
        },
      };
      return b;
    }
    return { from: builder };
  }

  // `.eq("id", opts.agentId).eq("workspace_id", opts.workspaceId)` is a real
  // second filter on the read — an agentRow with no workspace_id would never
  // match and every case below would silently read "employee not found"
  // regardless of what it is testing. Carrying it is the tenancy belt
  // `_shared/employee-grant.ts`'s own header names (line 112-119), reproduced
  // here rather than bypassed.
  const agentRow = {
    id: "agent-1", workspace_id: "ws-1", display_name: "Maya", role_title: "Staff Engineer", department_id: "dept-eng",
  };

  it("folds repositories.understanding into employee.code_context when present", async () => {
    const sr = stubClient({
      agent: agentRow,
      understanding: { code_context_lines: ["- Repository — acme/app", "- Language — JavaScript"] },
    });
    const { employee } = await readEmployeeGrant(sr, {
      workspaceId: "ws-1", missionId: "m-1", agentId: "agent-1", repo: "acme/app",
    });
    assert.ok(employee, "an employee with a name is worth the trip");
    assert.match(employee.code_context, /acme\/app/);
    assert.match(employee.code_context, /JavaScript/);
  });

  it("omits code_context — never an empty stack — when no repo was passed", async () => {
    const sr = stubClient({ agent: agentRow, understanding: { code_context_lines: ["- Repository — acme/app"] } });
    const { employee } = await readEmployeeGrant(sr, {
      workspaceId: "ws-1", missionId: "m-1", agentId: "agent-1", repo: null,
    });
    assert.equal(employee.code_context, undefined, "no repo means no repositories read at all");
  });

  it("returns null employee and [] granted — measured absence — when there is no agentId", async () => {
    const sr = stubClient({ agent: agentRow });
    const out = await readEmployeeGrant(sr, {
      workspaceId: "ws-1", missionId: "m-1", agentId: null, repo: "acme/app",
    });
    assert.equal(out.employee, null);
    assert.deepEqual(out.granted, []);
    assert.deepEqual(out.carries, []);
  });

  it("returns null granted — UNKNOWN, not measured absence — when the skills read itself fails", async () => {
    // The employee still shapes (the `agents` read succeeded); only the
    // GRANT is unknown, because the read that could fail is the one that did.
    const sr = stubClient({ agent: agentRow, skillsError: { message: "connection refused" } });
    const out = await readEmployeeGrant(sr, {
      workspaceId: "ws-1", missionId: "m-1", agentId: "agent-1", repo: null,
    });
    assert.ok(out.employee, "the agent row was readable — an employee still travels");
    assert.equal(out.granted, null, "the skills read failed — UNKNOWN, not []");
    assert.deepEqual(out.carries, []);
  });
});

/**
 * A FAILED GRANT READ IS NOT AN EMPTY GRANT.
 *
 * Audit F38 (2026-09-29): when the `agents` read in `readEmployeeGrant`
 * succeeded and the `employee_skills` read failed (a statement timeout, a
 * reset connection), `granted` was honestly null (UNKNOWN) — but the employee
 * handed to the worker still carried `skills: []`, which on the wire is
 * identical to "this employee holds no grants". morning then ran
 * `materializeSkills([])`, removed every skill it wrote last run, and logged
 * "skills revoked". The claim now says `skills_unknown: true`, and morning
 * leaves the managed set untouched on that flag (morning/test/…).
 *
 * Driven through the real `_shared/employee-grant.ts` with a minimal client
 * that answers the two reads the way PostgREST does.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const grant = await import(pathToFileURL(join(ROOT, "functions/_shared/employee-grant.ts")).href);

const AGENT = { id: "agent-1", display_name: "Dana", role_title: "Engineer", department_id: "engineering" };
const SKILL = { id: "sk-1", slug: "contract-review", title: "Contract review", trigger: "a contract", body: "Read it twice.", status: "active", version: 3 };

/** `skillsRead`: "ok" answers the grant, "fail" answers a statement timeout. */
function client(skillsRead) {
  return {
    from(table) {
      const b = {
        select() { return b; },
        eq() { return b; },
        maybeSingle: async () => (table === "agents" ? { data: AGENT, error: null } : { data: null, error: null }),
        then(ok, ko) {
          const out = table === "employee_skills"
            ? (skillsRead === "ok"
              ? { data: [{ skills: SKILL }], error: null }
              : { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } })
            : { data: null, error: null };
          return Promise.resolve(out).then(ok, ko);
        },
      };
      return b;
    },
  };
}

const read = (skillsRead) => grant.readEmployeeGrant(client(skillsRead), {
  workspaceId: "ws-1", missionId: "m-1", agentId: AGENT.id,
});

describe("readEmployeeGrant — the skills read fails", () => {
  it("CONTROL — the read succeeds: the skill travels, and nothing says unknown", async () => {
    const out = await read("ok");
    assert.deepEqual(out.employee.skills.map((s) => s.slug), ["contract-review"]);
    assert.equal(out.employee.skills_unknown, undefined);
    assert.ok(Array.isArray(out.granted) && out.granted.length === 1);
  });

  it("the read fails: granted is UNKNOWN, and the employee says its skills are unknown — never an empty grant alone", async () => {
    const out = await read("fail");
    assert.equal(out.granted, null);
    assert.ok(out.employee, "the employee itself was read and still travels");
    assert.equal(
      out.employee.skills_unknown, true,
      `employee.skills is ${JSON.stringify(out.employee.skills)} after a FAILED read with nothing saying so — `
      + "the worker cannot tell it from a revocation",
    );
    assert.deepEqual(out.carries, []);
  });
});

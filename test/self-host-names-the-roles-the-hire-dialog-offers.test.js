/*
 * SELF-HOST.md NAMES THE ROLES THE HIRE DIALOG OFFERS, BY THE NUMBERS IN THE CODE.
 *
 * Stranger walk 2026-10-29 (e2e step hire-roles): SELF-HOST.md said "each hire
 * runs as one of the 64 roles in morning's employees/agents/". The dialog
 * offered 18 departments and 19 roles to choose from. 64 is the number of role
 * FILES in the worker; what a stranger can hire is DEPARTMENT_IDENTITY in
 * supabase/functions/_shared/os-brief-edge.ts (the list the plane hands the
 * dialog), where Social skips the role step and hires its one role directly
 * (src/components/os/HirePanel.jsx, pickDepartment).
 *
 * DISTINGUISHING OBSERVABLE: the department and role counts SELF-HOST.md
 * states, against the counts read from DEPARTMENT_IDENTITY. A count that
 * cannot be read from the source fails the test as unreadable (rule 11), it
 * does not become zero.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const words = (s) => String(s).replace(/[`*]/g, "").replace(/\s+/g, " ").trim();

/** { departments, pickable, social } read from DEPARTMENT_IDENTITY's source text. */
function dialogCounts() {
  const src = read("supabase/functions/_shared/os-brief-edge.ts");
  const start = src.indexOf("export const DEPARTMENT_IDENTITY = Object.freeze([");
  assert.ok(start >= 0, "DEPARTMENT_IDENTITY is not where this test reads it — the count is unreadable, not zero");
  const block = src.slice(start, src.indexOf("]);", start));
  const rows = [...block.matchAll(/\{\s*id:\s*"([^"]+)"[^}]*?suggested_roles:\s*\[([^\]]*)\]\s*\}/g)];
  const declared = (block.match(/\{\s*id:/g) || []).length;
  assert.ok(declared > 0 && rows.length === declared, `read ${rows.length} of ${declared} department rows — the shape changed, so the count is unreadable`);
  const roles = (r) => (r[2].match(/"[^"]+"/g) || []).length;
  const social = rows.filter((r) => r[1] === "social");
  assert.equal(social.length, 1, "no Social row — the dialog's one-role department moved");
  const panel = read("src/components/os/HirePanel.jsx");
  assert.match(panel, /if \(isSocialDepartment\(id\)\) \{\s*setRole\(SOCIAL_ROLE_TITLE\)/, "Social no longer skips the role step — recount by hand");
  return {
    departments: rows.length,
    pickable: rows.filter((r) => r[1] !== "social").reduce((n, r) => n + roles(r), 0),
    pickableDepartments: rows.length - 1,
  };
}

test("SELF-HOST.md states the hire dialog's department and role counts from DEPARTMENT_IDENTITY, and not '64 roles' as what a hire runs as", () => {
  const c = dialogCounts();
  const md = words(read("SELF-HOST.md"));
  assert.doesNotMatch(md, /one of the 64 roles/i, "SELF-HOST.md still says each hire runs as one of the 64 roles");
  assert.match(md, new RegExp(`${c.departments} departments`), `SELF-HOST.md does not say the dialog offers ${c.departments} departments`);
  assert.match(md, new RegExp(`${c.pickable} roles to choose from in ${c.pickableDepartments}`), `SELF-HOST.md does not say ${c.pickable} roles to choose from in ${c.pickableDepartments} departments`);
  assert.match(md, /DEPARTMENT_IDENTITY/, "SELF-HOST.md does not cite where the number comes from");
});

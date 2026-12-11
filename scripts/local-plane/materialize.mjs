/**
 * The far side of the wire, executed: morning's OWN `materializeSkills` and
 * `packDigest`, imported unmodified from `morning/lib/knowledge-pack.js`.
 *
 * Node, not Deno, because that is what the customer's machine runs — the
 * transport under test ends in this process, not in the edge. Called by
 * `chain.js`, which hands it the `employee` payload exactly as the real
 * `claim` response produced it. Nothing here reshapes that payload: if the
 * claim carried the wrong thing, the wrong thing reaches disk and the check
 * above fails, which is the point.
 *
 *   node materialize.mjs write  <repo> '<employee json>'
 *   node materialize.mjs digest <repo>
 *
 * Prints one JSON object on stdout. Everything else goes to stderr, so a
 * diagnostic can never be parsed as a result.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { materializeSkills, packDigest, readPackFiles } from "../../packages/morning/lib/knowledge-pack.js";

const [mode, repo, employeeJson] = process.argv.slice(2);
if (!mode || !repo) {
  console.error("usage: materialize.mjs write|digest <repo> [employee json]");
  process.exit(2);
}

const skillsRoot = join(repo, ".claude", "skills");
const skillMd = join(skillsRoot, "tax-rounding", "SKILL.md");

/** morning's own walker and hash, over the whole materialized tree. */
function digestOfTree() {
  if (!existsSync(skillsRoot)) return { pack_digest: null, files: [] };
  const { files } = readPackFiles(skillsRoot);
  return {
    pack_digest: packDigest(files),
    files: files.map((f) => relative(repo, f.abs)),
  };
}

let result = {};

if (mode === "write") {
  const employee = employeeJson ? JSON.parse(employeeJson) : null;
  /* `employee?.skills` and nothing else. A default of `[]` here would make a
   * claim that carried NO employee at all look identical to a claim that
   * carried an employee with no skills, and those are different facts —
   * §38's own distinction, one hop out from the edge that keeps it. */
  const skills = employee === null ? null : (employee.skills ?? null);
  const applied = materializeSkills(skills ?? [], repo);
  result = {
    employee_present: employee !== null,
    skills_carried: Array.isArray(skills) ? skills.length : null,
    ok: applied.ok,
    written: applied.written.map((w) => relative(repo, w.path)),
    refused: applied.refused,
    removed: applied.removed,
  };
} else if (mode !== "digest") {
  console.error(`unknown mode ${mode}`);
  process.exit(2);
}

const tree = digestOfTree();

console.log(JSON.stringify({
  ...result,
  ...tree,
  skill_md_relative: relative(repo, skillMd),
  skill_md_exists: existsSync(skillMd),
  skill_md_bytes: existsSync(skillMd) ? readFileSync(skillMd).length : 0,
  skill_md: existsSync(skillMd) ? readFileSync(skillMd, "utf8") : null,
}));

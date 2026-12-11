/**
 * FORMATION SAID "STACK UNKNOWN UNTIL OBSERVE COMPLETES" ABOUT A REPO IT HAD READ.
 *
 * `register_repo` observes the repository and writes seven columns — `language`,
 * `framework`, `package_manager`, `has_tests`, `visibility`, `observed_at`,
 * `understanding` — and returns them, because that handler selects `*`.
 *
 * `list_repositories` / `list_repos` selected six columns, none of them
 * observational, and handed the row to `publicRepositoryRow`, which reads each
 * of the seven as `row.x ?? null`. An absent column becomes null, and that
 * mapper's own comment states what a null there means: *"a null still means 'not
 * observed' rather than a guessed default."*
 *
 * So the answer was right and the question was never asked. Every repository the
 * product had already read came back looking unread, on every load after the one
 * render that follows registration.
 *
 * This is the same shape as four defects closed earlier today: a row rebuilt
 * field by field on its way to a surface, missing the fields that decide what
 * the surface says. It is the reason the fix is a select and not a mapper
 * change — the mapper is correct, and making it invent a default would be the
 * lie the null exists to prevent.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(SUPA, rel), "utf8");
const snap = await import(pathToFileURL(join(SUPA, "functions/_shared/os-snapshot.ts")).href);

const WORKSPACE = read("functions/workspace/index.ts");

/** The columns `register_repo` writes and `publicRepositoryRow` reads back. */
const OBSERVED = [
  "language",
  "framework",
  "package_manager",
  "has_tests",
  "visibility",
  "observed_at",
  "understanding",
];

/** A repository row as it stands in Postgres after a real observe. */
const OBSERVED_ROW = Object.freeze({
  id: "r1",
  workspace_id: "w1",
  full_name: "acme/app",
  default_branch: "main",
  status: "active",
  created_at: "2026-08-24T10:00:00.000Z",
  language: "TypeScript",
  framework: "React",
  package_manager: "npm",
  has_tests: true,
  visibility: "private",
  observed_at: "2026-08-24T10:05:00.000Z",
  understanding: { summary: "A billing app" },
});

function listReposBlock() {
  const at = WORKSPACE.indexOf('if (action === "list_repositories" || action === "list_repos")');
  assert.ok(at > 0, "HARNESS: the list_repos handler was not found");
  const next = WORKSPACE.indexOf("if (action ===", at + 10);
  assert.ok(next > at, "HARNESS: list_repos is no longer followed by another action");
  return WORKSPACE.slice(at, next);
}

describe("PREMISE — the columns exist, are written, and are read back", () => {
  it("the migration adds all seven", () => {
    const sql = read("migrations/20260822160000_repository_observation.sql");
    for (const col of OBSERVED) {
      assert.match(sql, new RegExp(`add column if not exists ${col}\\b`), col);
    }
  });

  it("register_repo writes them", () => {
    const at = WORKSPACE.indexOf('action === "register_repo"');
    assert.ok(at > 0, "HARNESS: register_repo not found");
    const block = WORKSPACE.slice(at, at + 6000);
    for (const col of OBSERVED) {
      assert.match(block, new RegExp(`\\b${col}\\b`), `register_repo does not write ${col}`);
    }
  });

  it("and publicRepositoryRow reads a missing one as NOT OBSERVED", () => {
    const bare = snap.publicRepositoryRow({ id: "r1", full_name: "acme/app" });
    for (const col of OBSERVED) {
      assert.equal(bare[col], null, `${col} should be null when absent, not a default`);
    }
    // The mapper is correct and stays correct: absent must not become a guess.
    assert.equal(bare.language, null);
    assert.notEqual(bare.language, "Unknown");
  });
});

describe("THE DEFECT — the listing asked for none of them", () => {
  it("list_repos selects every column publicRepositoryRow will read", () => {
    const block = listReposBlock();
    /* The column list may be one string or several concatenated across lines —
     * the shape is the author's choice and the property is about the columns, so
     * this collects every quoted fragment inside the .select(...) call. */
    const at = block.indexOf(".select(");
    assert.ok(at > 0, "HARNESS: list_repos has no column list");
    const call = block.slice(at, block.indexOf(".eq(", at));
    const columns = [...call.matchAll(/"([^"]*)"/g)]
      .map((m) => m[1])
      .join("")
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    assert.ok(columns.includes("id"), `HARNESS: parsed no columns from ${call}`);
    const missing = OBSERVED.filter((c) => !columns.includes(c));
    assert.deepEqual(
      missing,
      [],
      "the listing drops these, so every observed repository comes back looking unread",
    );
  });

  it("a row that reached the mapper WITHOUT them is indistinguishable from unobserved", () => {
    // This is the whole defect, executable: the same repository, once as the DB
    // holds it and once as the old select shipped it.
    const shipped = {};
    for (const k of ["id", "workspace_id", "full_name", "default_branch", "status", "created_at"]) {
      shipped[k] = OBSERVED_ROW[k];
    }
    const asShipped = snap.publicRepositoryRow(shipped);
    const asHeld = snap.publicRepositoryRow(OBSERVED_ROW);
    for (const col of OBSERVED) {
      assert.equal(asShipped[col], null, `${col} survived a select that never asked for it`);
      assert.notEqual(asHeld[col], null, `${col} is present when the row carries it`);
    }
    assert.equal(asHeld.language, "TypeScript");
    assert.equal(asHeld.has_tests, true);
  });

  it("and the listing is still scoped and bounded exactly as it was", () => {
    const block = listReposBlock();
    assert.match(block, /\.eq\("workspace_id", workspaceId\)/, "the listing lost its tenancy scope");
    assert.match(block, /\.eq\("status", "active"\)/);
    assert.match(block, /\.limit\(100\)/);
  });
});

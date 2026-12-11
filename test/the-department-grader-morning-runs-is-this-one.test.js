/**
 * THE DEPARTMENT GRADER MORNING RUNS IS THIS ONE.
 *
 * `src/lib/department-grade.js` grades a non-engineering deliverable inside a
 * customer's repository (audit v2 F10). It does not run here: the worker runs
 * `morning/lib/department/department-grade.js`, a copy, because the worker
 * cannot reach this repository and the customer's repository must not carry
 * a grader its employee could edit. A copy is a thing that drifts, and the
 * drift that matters is silent: the plane describes one rule set to the
 * founder and the worker grades another.
 *
 * So the three files that travel — the grader and the two role modules it
 * imports — are held byte-identical here, and the grader is held to import
 * nothing else, so "the three files" stays the whole of it.
 *
 * If morning is not checked out beside this repository (or where
 * SESSIONTWIN_MORNING_DIR names it) this FAILS rather than skips, for the
 * reason `done-when-drift.test.js` gives: a drift check that quietly excuses
 * itself is a failed measurement printing as a clean one.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packagePath } from "../bin/packages.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..");
const TRAVELS = ["department-grade.js", "department-standard.js", "writer-standard.js"];

/* SESSIONTWIN_MORNING_DIR names a morning checkout that is not a sibling (a
 * worktree, a CI layout). When it is set it is the ONLY place looked: a named
 * checkout that is not there is a failure, not a cue to compare against
 * whichever morning happens to sit beside this one. */
const NAMED = process.env.SESSIONTWIN_MORNING_DIR;
const CANDIDATES = NAMED
  ? [join(NAMED, "lib", "department")]
  : [
    packagePath("morning", "lib", "department"),
  ];
const morningDir = CANDIDATES.find((p) => existsSync(p)) || null;

describe("the department grader that travels", () => {
  it("imports only node builtins and the two role modules beside it", () => {
    for (const name of TRAVELS) {
      const src = readFileSync(join(ROOT, "src", "lib", name), "utf8");
      const specifiers = [...src.matchAll(/^import\s[^;]*?from\s+"([^"]+)";/gms)].map((m) => m[1]);
      assert.ok(specifiers.length > 0, `HARNESS: read no imports from ${name}`);
      const foreign = specifiers.filter((s) => !s.startsWith("node:") && !TRAVELS.some((t) => s === `./${t}`));
      assert.deepEqual(foreign, [], `${name} imports ${foreign.join(", ")} — the copy in morning would not resolve it`);
    }
  });

  it("morning carries all three, byte for byte", () => {
    assert.ok(morningDir,
      `morning/lib/department not found — looked in:\n  ${CANDIDATES.join("\n  ")}\n`
      + "Set SESSIONTWIN_MORNING_DIR to a morning checkout that is not a sibling. "
        + "This test is what binds the grader the founder is told about to the one the worker runs. It fails rather than skips.");
    for (const name of TRAVELS) {
      const theirs = join(morningDir, name);
      assert.ok(existsSync(theirs), `morning does not carry ${name}`);
      assert.ok(
        readFileSync(theirs).equals(readFileSync(join(ROOT, "src", "lib", name))),
        `morning/lib/department/${name} differs from src/lib/${name} — copy it across; the worker grades with morning's`,
      );
    }
  });

  it("its byte ceiling is the one every generated department carries", async () => {
    const { DEPARTMENT_DOCUMENT_MAX_BYTES } = await import(pathToFileURL(join(ROOT, "src", "lib", "department-grade.js")).href);
    const { DEFAULT_MAX_ARTIFACT_BYTES } = await import(pathToFileURL(join(ROOT, "bin", "generate-department.js")).href);
    assert.equal(DEPARTMENT_DOCUMENT_MAX_BYTES, DEFAULT_MAX_ARTIFACT_BYTES);
  });

  it("the plane's departments are exactly the ones the grader knows", async () => {
    const { KNOWN_DEPARTMENTS } = await import(pathToFileURL(join(ROOT, "src", "lib", "department-standard.js")).href);
    const { DEPARTMENT_BAR_IDS } = await import(pathToFileURL(join(ROOT, "supabase", "functions", "_shared", "done-when.ts")).href);
    assert.deepEqual([...DEPARTMENT_BAR_IDS].sort(), [...KNOWN_DEPARTMENTS].sort());
  });
});

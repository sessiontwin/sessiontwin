/**
 * EVERY TITLE A FOUNDER CAN HIRE NAMES A ROSTER ROLE — or says it has none.
 *
 * docs/launch/integration/ROSTER-WIRING.md (2026-10-21) §2: an employee hired
 * in the Company OS is to run as one of the 64 roster agents in morning's
 * `employees/agents/<slug>.md`. The plane stores ONE slug on the hire
 * (`agents.roster_slug`), chosen by `rosterSlugFor` in
 * `supabase/functions/_shared/roster-map.ts` from the hire's department and
 * role title.
 *
 * Three doors put a title on a hire, and each keeps its titles in a different
 * file: the /os hire panel offers `DEPARTMENT_REGISTRY[].suggested_roles`
 * (src/lib/departments.js), a department template carries its `role_title`
 * (src/lib/department-templates.js), and formation proposes fixed drafts
 * (src/lib/formation-recommend.js). A title that reaches the map's FALLBACK
 * (the department default, recorded as a gap) is a title the table forgot —
 * so this file binds all three title lists to a row of the table, and binds
 * the table's slugs to the files that actually exist in morning.
 *
 * THE OBSERVABLE (CLAUDE.md rule 4). For each title, `rosterSlugFor(...).row`
 * is the table row that answered, or null when the fallback answered. A title
 * the table does not name reads null, and the assertion names the title.
 *
 * If morning is not on disk the drift half FAILS rather than skips, exactly as
 * test/done-when-drift.test.js does: a drift check that excuses itself is a
 * failed measurement printing as a clean one. `MORNING_ROOT` points it at a
 * morning checkout that is not this repository's sibling.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { DEPARTMENT_REGISTRY } from "../src/lib/departments.js";
import { DEPARTMENT_TEMPLATES } from "../src/lib/department-templates.js";
import { packagePath } from "../bin/packages.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const REPO = join(here, "..");
const map = await import(pathToFileURL(join(REPO, "supabase/functions/_shared/roster-map.ts")).href);
const { rosterSlugFor, ROSTER_SLUGS, ROSTER_MAP } = map;

/** Formation's drafts are literals inside two functions; read them where they are. */
function formationTitles() {
  const src = readFileSync(join(REPO, "src/lib/formation-recommend.js"), "utf8");
  const out = [];
  const re = /role_title:\s*"([^"]+)",\s*\n\s*department_id:\s*"([^"]+)"/g;
  for (const m of src.matchAll(re)) out.push({ department_id: m[2], role_title: m[1] });
  return out;
}

describe("every title a door can put on a hire is a row of the roster map", () => {
  const doors = [
    ...DEPARTMENT_REGISTRY.flatMap((d) => (d.suggested_roles || [])
      .map((role_title) => ({ door: "registry", department_id: d.id, role_title }))),
    ...Object.entries(DEPARTMENT_TEMPLATES)
      .map(([department_id, t]) => ({ door: "template", department_id, role_title: t.role_title })),
    ...formationTitles().map((t) => ({ door: "formation", ...t })),
  ];

  it("HARNESS: the three title lists were actually read", () => {
    const by = (door) => doors.filter((d) => d.door === door).length;
    assert.ok(by("registry") >= 50, `registry titles read: ${by("registry")}`);
    assert.equal(by("template"), 18, "one template per department");
    assert.ok(by("formation") >= 6, `formation drafts read: ${by("formation")} — the scrape no longer matches the file`);
  });

  it("no title falls through to the department default", () => {
    const fellThrough = doors
      .filter((d) => rosterSlugFor(d).row === null)
      .map((d) => `${d.door}: ${d.department_id} · ${d.role_title}`);
    assert.deepEqual(fellThrough, [], "these titles have no row in ROSTER_MAP");
  });

  it("every department in the registry has a decided default (a slug, or a recorded gap)", () => {
    for (const d of DEPARTMENT_REGISTRY) {
      const out = rosterSlugFor({ department_id: d.id, role_title: null });
      assert.ok(out.fit, `${d.id}: no fit decided`);
      if (out.slug === null) assert.ok(out.gap, `${d.id}: no slug and no recorded gap`);
    }
  });
});

describe("the roster map names only roles morning ships", () => {
  const CANDIDATES = [
    process.env.MORNING_ROOT ? join(process.env.MORNING_ROOT, "employees", "agents") : null,
    packagePath("morning", "employees", "agents"),
  ].filter(Boolean);
  const dir = CANDIDATES.find((p) => existsSync(p)) || null;

  it("morning's roster is on disk (or this file proves nothing and says so)", () => {
    assert.ok(dir, `morning/employees/agents not found — looked in:\n  ${CANDIDATES.join("\n  ")}\nset MORNING_ROOT`);
  });

  it("ROSTER_SLUGS is exactly the roster's file names", () => {
    if (!dir) return assert.fail("morning roster not on disk");
    const onDisk = readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3)).sort();
    assert.deepEqual([...ROSTER_SLUGS].sort(), onDisk);
  });

  it("every slug the table maps to is one of them", () => {
    const known = new Set(ROSTER_SLUGS);
    const stray = ROSTER_MAP.map((r) => r[2]).filter((s) => s !== null && !known.has(s));
    assert.deepEqual(stray, []);
  });
});

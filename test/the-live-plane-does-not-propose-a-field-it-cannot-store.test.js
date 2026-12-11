/**
 * A DELETED FIELD CAME BACK THROUGH A PORT, AND NOTHING WAS WATCHING.
 *
 * 2026-08-30. Three agents deleted the `autonomy_level` ghost at all three of
 * its ends — `HirePanel.jsx`'s hire form, the waiting branch in
 * `morning/lib/knowledge-pack.js`, and the audit closed with
 * `grep -rn autonomy_level sessiontwin/src/ sessiontwin/supabase/ morning/lib/`
 * → 0. That grep was correct and it was also a one-time snapshot: the very next
 * instruction ("port `base44/shared/formation-recommend.js` into `src/lib/`")
 * carried the field straight back in, because the porter recommends
 * `autonomy_level` on every role by construction — it did not know the field
 * had been ruled dead, because the ruling lived in a doc, not in a check that
 * runs. `git show 448c7ca:src/lib/formation-recommend.js` (this repository's
 * own committed history) carries 13 occurrences. This file is what makes that
 * count impossible to reach again without a red test naming the file.
 *
 * ── WHY THE FIELD IS DEAD ON THE LIVE PLANE, measured ────────────────────────
 *
 * `docs/PLAN-EMPLOYEES.md` §1 (the founder's recorded decision):
 * "autonomy_level | no column | HirePanel.jsx:371 | knowledge-pack.js:348
 * waiting branch | nothing — silent | DEAD WEIGHT → delete both ends."
 * Three facts, each checked below rather than trusted:
 *   1. `public.agents` (`supabase/migrations/*.sql`) has no `autonomy_level`
 *      column — proven by parsing the real migrations, not by citing the doc.
 *   2. `hire_agent` in `supabase/functions/workspace/index.ts` never reads
 *      `body.autonomy_level` — read it yourself at the action's own handler.
 *   3. `morning/lib/knowledge-pack.js:320` records the waiting branch was
 *      deleted, not merely unused.
 * A field with a producer and no column, no reader and no consumer is not a
 * feature waiting to be wired. It is a proposal the live plane throws away —
 * silently, because nothing on that path errors when a key goes unread.
 *
 * ── WHERE THE LINE IS DRAWN, AND WHY ─────────────────────────────────────────
 *
 * `autonomy_level` is NOT a lie everywhere. `base44/entities/Agent.json`
 * declares the column for real, and `base44/shared/hire-agent.js` /
 * `base44/shared/formation-recommend.js` read and write it legitimately for
 * that plane — `test/hire-agent.test.js`, `test/agent-membership-rls.test.js`,
 * `test/repo-company-path.test.js` and
 * `test/a-hire-that-reaches-no-runtime-is-a-record.test.js` all assert on it
 * there, on purpose, and none of them are touched by this file. Banning the
 * STRING everywhere would go red on that correct code within a week and get
 * deleted, which is worse than not existing.
 *
 * So the property this file holds is not "this string does not appear". It is
 * **"this field does not exist on the plane that cannot store it"** —
 * `two-planes-do-not-drift-silently.test.js`'s own vocabulary: `base44/*` is
 * one plane, `supabase/*` + `src/*` (the SPA it builds) + `morning/lib/*` (the
 * CLI that reads what hiring wrote) are the other. This file's territory is
 * exactly the second plane, walked by directory, not by file name:
 *
 *   src/                         — the SPA. Ships to the browser, becomes
 *                                   dist/assets/*.js (checked below too —
 *                                   guard-the-artifact-not-the-component: the
 *                                   component can be clean while the bundle
 *                                   still carries what a stale import pulled
 *                                   in).
 *   supabase/                    — the live backend, EXCEPT:
 *     supabase/migrations/       — schema definitions. A real column grant is
 *                                   written here on purpose (see the schema
 *                                   section below); banning the string here
 *                                   would make the field impossible to ever
 *                                   legitimately re-admit.
 *     supabase/test/             — `plane-test-mender`'s territory. A
 *                                   regression test asserting the API REFUSES
 *                                   `body.autonomy_level` would legitimately
 *                                   contain the literal string while proving
 *                                   the opposite of a leak; this file must not
 *                                   make that test impossible to write.
 *   morning/lib/                 — the CLI. Reads what hiring wrote.
 *   (any directory literally named `base44`, anywhere under the above, is
 *   skipped by construction — defence in depth, since none of today's three
 *   roots currently contains one.)
 *
 * ── RULE 11, ASKED OF THIS GUARD ──────────────────────────────────────────────
 *
 * "What input makes this stop being a check rather than fail?"
 *
 *   · A NEW FILE, name never seen before. The walker below recurses every
 *     directory under the three roots; it does not enumerate file names. The
 *     exact regression — `src/lib/formation-recommend.js` did not exist the
 *     morning this file was written — is reproduced as a live test: a file
 *     with a name the walker has never been told about, written to a
 *     `mkdtempSync` scratch directory outside this repository, is caught by
 *     the same `scanLivePlane` function real roots use. See "a brand-new file
 *     the walker has never seen is still caught" below.
 *   · A RENAME. `autonomy_level`, `autonomyLevel`, `autonomy-level`, the
 *     nested `{ autonomy: { level: … } }` shape, and the flattened
 *     `{ autonomy: "guided" }` shape (the same four wire values the field
 *     actually carries — `guided` / `balanced` / `supervised` / `high`, taken
 *     from `base44/shared/hire-agent.js` and `formation-recommend.js`
 *     themselves) are five separate rules, each proven to fire on its own
 *     sample and proven not to fire on the honest "autonomy" prose already
 *     living on this plane (`PoliciesView.jsx`, `knowledge-pack.js`,
 *     `brief-narrative.js`).
 *   · A COMMENT hiding the field. Comments are stripped before any rule runs,
 *     the same construction `no-fabricated-metrics.test.js` uses, so a
 *     citation of the banned string (like this very header, which lives
 *     outside every scanned root) can never itself trip a rule, and a live
 *     occurrence commented out is caught anyway.
 *   · A SCHEMA CHANGE nobody told this file about. The "no column" half of
 *     "cannot store it" was, until this file, an assumption cited from a doc.
 *     It is now derived by parsing `supabase/migrations/*.sql` directly (see
 *     below), with its own floor test proving the parser is not vacuous
 *     (it must find the 15 real, known columns) and its own proof that the
 *     SAME parser would catch a real grant of this column on a synthetic
 *     migration string, so a parser that silently stopped matching would be
 *     caught by that test before it could make the "no column" assertion
 *     meaningless.
 *
 * ── IF THE FIELD LEGITIMATELY GAINS A COLUMN ONE DAY ─────────────────────────
 *
 * The schema test below is written to say exactly what to do: do NOT delete
 * this file. A migration granting `agents.autonomy_level` flips exactly ONE
 * assertion red, with a message naming the three things to verify before
 * anything is loosened — the handler actually reads and persists it, the CLI
 * actually consumes it again — and instructs adding one narrow, named
 * exemption for the specific legitimate call site, the same way `base44/*` is
 * exempted here, never deleting the ban wholesale. That is the maintenance
 * path `no-fabricated-metrics.test.js`'s `ACCEPTED` map models: narrow the
 * rule to the proven case, do not widen it to make the red go away.
 *
 * ── GENERALISED OR PINNED ────────────────────────────────────────────────────
 *
 * Pinned, on purpose. The deeper property — "a field the live plane cannot
 * store must not be proposed by the live plane", for ANY field, not just this
 * one — would need a real schema-diffing engine: extract every column of
 * every table the live plane writes to (not just `agents`), extract every
 * object literal shape written into a `sr.from(<table>).insert(...)` /
 * `.update(...)` call across `supabase/functions/**`, and diff the two, live,
 * on every run. That is a static-analysis project of its own (real parsing,
 * not regex; a table→columns map that must stay current as 47 migrations
 * grow; a call-site extractor that must not choke on the dynamic literals
 * `hire_agent`'s handler already builds). This file buys the schema half of
 * that generality cheaply for the one table this regression touched
 * (`agentsTableColumns()` below is a real, tested extraction, not a hand-typed
 * list) and pins the field-detection half to the one instance that just burned
 * this company, with its five rename shapes. An honest narrow guard beats an
 * ambitious one nobody has proven.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import {
  readFileSync, readdirSync, existsSync,
  mkdtempSync, mkdirSync, writeFileSync, rmSync,
} from "node:fs";
import { join, dirname, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { packagePath } from "../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");        // sessiontwin/
const REPO = join(ROOT, "..");                                           // the monorepo root

/* ─────────────────────────── the walker ───────────────────────────────────
 *
 * Directory-based, not name-based: this is the whole answer to "does it catch
 * a file that does not exist yet". `skipDirs` is per-root because the reason
 * to skip differs per root (see header) and a shared blanket list would blur
 * that reasoning back together.
 */
const CODE_EXT = new Set([".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"]);
const ALWAYS_SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "coverage", "graphify-out", ".temp",
  // Defence in depth: the plane this field IS legitimate on. None of the
  // three roots below currently contains a directory by this name — proven
  // in "the exemption is not just luck of today's tree" below — so this line
  // is insurance against a future reorganisation, not today's reason it works.
  "base44",
]);

function* walkFiles(dir, skipDirs = new Set()) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (ALWAYS_SKIP_DIRS.has(entry.name) || skipDirs.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* walkFiles(full, skipDirs);
    } else if (CODE_EXT.has(extname(entry.name))) {
      yield full;
    }
  }
}

/* ─────────────────────────── comment stripping ─────────────────────────────
 * Identical construction to `no-fabricated-metrics.test.js`: a citation of the
 * banned string in a comment must not trip a rule, and code hidden behind a
 * comment must not escape one.
 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/([^:'"`\\])\/\/[^\n"'`]*$/gm, "$1");
}

/* ─────────────────────────── the field, and its renames ────────────────────
 * The wire values this field actually carries, everywhere it is legitimate
 * (base44/shared/hire-agent.js's own allow-list, plus "supervised" from
 * formation-recommend.js) — used only to make the flattened-rename rule
 * specific instead of banning the bare word "autonomy".
 */
const KNOWN_LEVEL_VALUES = ["guided", "balanced", "supervised", "high"];

const FIELD_RULES = [
  {
    id: "autonomy_level-literal",
    why: "no column on public.agents, no reader in hire_agent — this is the field this file exists for.",
    re: /\bautonomy_level\b/g,
  },
  {
    id: "autonomyLevel-camelCase-rename",
    why: "the same dead field, spelled as a JS identifier instead of a wire key.",
    re: /\bautonomyLevel\b/g,
  },
  {
    id: "autonomy-level-kebab-rename",
    why: "the same dead field, spelled for a URL param or CLI flag.",
    re: /\bautonomy-level\b/g,
  },
  {
    id: "nested-autonomy-level-rename",
    why: "the same proposal, one layer down — { autonomy: { level: … } } carries an identical dead field.",
    re: /(?:\bautonomy\b|["']autonomy["'])\s*:\s*\{[\s\S]{0,120}?\blevel\b/g,
  },
  {
    id: "flattened-autonomy-rename",
    why: "the same field with \"_level\" dropped — { autonomy: \"guided\" } (or balanced/supervised/high) is the identical proposal flattened.",
    re: new RegExp(`(?:\\bautonomy\\b|["']autonomy["'])\\s*:\\s*["'](?:${KNOWN_LEVEL_VALUES.join("|")})["']`, "g"),
  },
];

/** Every hit in one file's text, with 1-based line numbers, comments stripped. */
function scanText(text) {
  const stripped = stripComments(text);
  const hits = [];
  for (const rule of FIELD_RULES) {
    const re = new RegExp(rule.re.source, rule.re.flags);
    let m;
    while ((m = re.exec(stripped))) {
      const line = stripped.slice(0, m.index).split("\n").length;
      hits.push({ rule: rule.id, why: rule.why, line, match: m[0].slice(0, 100) });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return hits;
}

/* ─────────────────────────── the three live-plane roots ────────────────────
 * Computed once so both the real scan and the "roots never point at base44"
 * proof below read the same list.
 */
const LIVE_PLANE_ROOTS = [
  { label: "src", dir: join(ROOT, "src"), skipDirs: new Set() },
  {
    label: "supabase",
    dir: join(ROOT, "supabase"),
    // migrations: schema definitions — a real column grant belongs here.
    // test: plane-test-mender's territory; a refusal test may legitimately
    // cite the string while proving the opposite of a leak.
    skipDirs: new Set(["migrations", "test"]),
  },
  { label: "morning/lib", dir: packagePath("morning", "lib"), skipDirs: new Set() },
];

function scanLivePlane(roots) {
  const findings = [];
  let filesScanned = 0;
  for (const root of roots) {
    for (const file of walkFiles(root.dir, root.skipDirs)) {
      filesScanned++;
      const text = readFileSync(file, "utf8");
      for (const hit of scanText(text)) {
        findings.push({ file: relative(REPO, file), root: root.label, ...hit });
      }
    }
  }
  return { findings, filesScanned };
}

/* ─────────────────────────── the schema fact, derived ───────────────────────
 * "No column" is a claim about `public.agents`. It is proven here by parsing
 * the real migrations rather than cited from a doc — a heuristic line-scanner,
 * not a SQL parser, and honest about that: its own floor test below is what
 * keeps it from silently degrading into a check that finds nothing and always
 * passes.
 */
const MIGRATIONS_DIR = join(ROOT, "supabase", "migrations");
const NON_COLUMN_LINE = /^(unique|primary key|foreign key|check|constraint)\b/i;

function extractAgentsColumns(sql, into = new Set()) {
  const createMatch = /create\s+table\s+if\s+not\s+exists\s+public\.agents\s*\(([\s\S]*?)\n\);/i.exec(sql);
  if (createMatch) {
    for (const raw of createMatch[1].split("\n")) {
      const line = raw.trim().replace(/,\s*$/, "");
      if (!line || NON_COLUMN_LINE.test(line)) continue;
      const nameMatch = line.match(/^(\w+)\s+\S/);
      if (nameMatch) into.add(nameMatch[1]);
    }
  }
  const alterRe = /alter\s+table\s+public\.agents\b([\s\S]*?);/gi;
  let alterMatch;
  while ((alterMatch = alterRe.exec(sql))) {
    const colRe = /add\s+column\s+if\s+not\s+exists\s+(\w+)/gi;
    let colMatch;
    while ((colMatch = colRe.exec(alterMatch[1]))) into.add(colMatch[1]);
  }
  return into;
}

function agentsTableColumns() {
  const columns = new Set();
  if (!existsSync(MIGRATIONS_DIR)) return columns;
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort()) {
    extractAgentsColumns(readFileSync(join(MIGRATIONS_DIR, file), "utf8"), columns);
  }
  return columns;
}

/* ═══════════════════════════════ tests ═══════════════════════════════════ */

describe("the schema fact this guard rests on is derived, not assumed", () => {
  it("the migration parser is not vacuous — it finds the real, known agents columns", () => {
    const cols = agentsTableColumns();
    const KNOWN = [
      "id", "workspace_id", "display_name", "department_id", "repo",
      "environment_id", "executor_uri", "status", "created_at", "updated_at",
      "role_title", "hire_phase", "primary_mission_goal",
      "outcome_owner", "leads_department_id",
    ];
    for (const c of KNOWN) {
      assert.ok(cols.has(c), `parser did not find known real column "${c}" in public.agents — the extraction regex is broken, or the migrations moved. ` +
        `A parser that silently finds nothing would make every assertion below pass for free.`);
    }
    assert.ok(cols.size >= KNOWN.length, `only ${cols.size} agents columns found (expected >= ${KNOWN.length}): ${[...cols].sort().join(", ")}`);
  });

  it("the SAME parser would catch a real grant of this column, proven on a synthetic migration", () => {
    const viaAlter = extractAgentsColumns(
      "alter table public.agents\n  add column if not exists autonomy_level text;\n",
    );
    assert.ok(viaAlter.has("autonomy_level"), "the parser does not see an ADD COLUMN grant — it could not detect a legitimate future column either");

    const viaCreate = extractAgentsColumns(
      "create table if not exists public.agents (\n  id uuid primary key,\n  autonomy_level text\n);",
    );
    assert.ok(viaCreate.has("autonomy_level"), "the parser does not see a column in a fresh CREATE TABLE block");
  });

  it("public.agents has no autonomy_level column today — the premise this whole file rests on", () => {
    const cols = agentsTableColumns();
    assert.equal(
      cols.has("autonomy_level"),
      false,
      "supabase/migrations now grants agents.autonomy_level. The field is no longer dead " +
        "weight on the live plane and the whole premise of this file has changed. Do NOT " +
        "delete the ban below to make this pass. Instead: (1) confirm supabase/functions/" +
        "workspace/index.ts's hire_agent handler actually reads and persists body." +
        "autonomy_level — a column with no reader is the same defect wearing a schema; " +
        "(2) confirm morning/lib/knowledge-pack.js has a live consumer again, not a waiting " +
        "branch; (3) only then add ONE narrow, named exemption to FIELD_RULES for the " +
        "specific legitimate call site, reasoned the same way base44/** is exempted above — " +
        "never delete a rule wholesale to silence a red test (see stwin/CLAUDE.md rule 11).",
    );
  });
});

describe("the walker scans a real, non-trivial slice of the live plane", () => {
  it("finds hundreds of files across src/, supabase/, and morning/lib/", () => {
    const { filesScanned } = scanLivePlane(LIVE_PLANE_ROOTS);
    assert.ok(filesScanned > 200, `expected hundreds of live-plane files, saw ${filesScanned} — a walker finding almost nothing passes vacuously`);
  });

  it("the exemption is not just luck of today's tree — none of the three roots is, or is inside, a base44 directory", () => {
    for (const root of LIVE_PLANE_ROOTS) {
      assert.doesNotMatch(root.dir, /(^|\/)base44(\/|$)/, `${root.label} root resolves inside base44/ — the exemption has stopped meaning what this file says it means`);
    }
  });
});

describe("autonomy_level and its renames are not proposed on the live plane", () => {
  it("finds none of the five shapes in src/, supabase/ (excluding migrations/ and test/), or morning/lib/", () => {
    const { findings } = scanLivePlane(LIVE_PLANE_ROOTS);
    const report = findings
      .map((f) => `  ${f.file}:${f.line}  [${f.rule}]  ${JSON.stringify(f.match)}\n      ${f.why}`)
      .join("\n");
    assert.equal(
      findings.length,
      0,
      `THE autonomy_level GHOST IS BACK ON THE LIVE PLANE (${findings.length} hit(s)):\n${report}\n\n` +
        "This field has no column on public.agents (see the schema section above) and no " +
        "reader in hire_agent. If this arrived through a port (base44/shared → src/lib, the " +
        "way it did on 2026-08-30), the field belongs to the base44 side of that port only — " +
        "drop it on the way across, the way client-lib-hand's fix does.",
    );
  });
});

describe("the rules are proven, not assumed", () => {
  it("each rule catches its own sample", () => {
    const samples = {
      "autonomy_level-literal": 'autonomy_level: "guided",',
      "autonomyLevel-camelCase-rename": 'draft.autonomyLevel = "balanced";',
      "autonomy-level-kebab-rename": 'params.set("autonomy-level", "guided");',
      "nested-autonomy-level-rename": 'const draft = { autonomy: { level: "guided" } };',
      "flattened-autonomy-rename": 'const draft = { autonomy: "supervised" };',
    };
    for (const rule of FIELD_RULES) {
      const sample = samples[rule.id];
      assert.ok(sample, `no sample for rule ${rule.id}`);
      assert.ok(
        scanText(sample).some((h) => h.rule === rule.id),
        `rule ${rule.id} failed to catch its own sample: ${sample}`,
      );
    }
  });

  it("the rules do not fire on the honest 'autonomy' prose already living on the live plane", () => {
    const honest = [
      // src/components/os/views/PoliciesView.jsx:71
      "// button, so nobody expects this screen to buy them autonomy.",
      // morning/lib/knowledge-pack.js:320
      "// (An autonomy field was a fourth candidate here: HirePanel.jsx's hire form",
      // morning/lib/brief-narrative.js:32 and :63
      "//     laptop, unattended autonomy — are refused outright, whatever the facts say.",
      "  /\\bunattended autonomy\\b/i,",
      // plausible, unrelated future identifiers that merely contain the word
      "const AUTONOMOUS_RETRY_CAP = 3;",
      'function isAutonomousRun(mission) { return mission.source === "cli"; }',
      'assert.equal(card.autonomy, undefined);',
    ];
    for (const line of honest) {
      assert.deepEqual(scanText(line), [], `false positive on honest line: ${line}`);
    }
  });

  it("comment stripping hides no live occurrence and lets no citation trip a rule", () => {
    const mixed = stripComments(
      'const x = 1; // autonomy_level lives only in this comment now\n'
      + 'const y = { autonomy_level: "guided" };',
    );
    const lines = mixed.split("\n");
    assert.deepEqual(scanText(lines[0]), [], "a comment citing the string must not trip a rule");
    assert.ok(scanText(lines[1]).length > 0, "a live occurrence next to a comment must still be caught");
  });
});

describe("rule 11 — what makes this stop being a check", () => {
  it("a brand-new file the walker has never seen is still caught", () => {
    // The exact regression, reproduced structurally: a file with a name that
    // did not exist when this test was written, discovered by directory walk
    // alone. Written under the OS temp dir, never under this repository, and
    // removed in `finally` regardless of outcome.
    const scratch = mkdtempSync(join(tmpdir(), "autonomy-guard-newfile-"));
    try {
      const plantedDir = join(scratch, "src", "lib");
      mkdirSync(plantedDir, { recursive: true });
      const plantedFile = join(plantedDir, "a-file-nobody-had-named-yet.js");
      writeFileSync(
        plantedFile,
        'export function draft(role) {\n  return { role, autonomy_level: "guided" };\n}\n',
      );
      const { findings } = scanLivePlane([{ label: "scratch", dir: join(scratch, "src"), skipDirs: new Set() }]);
      assert.equal(findings.length, 1, `expected exactly one finding in the planted file, got ${findings.length}`);
      assert.match(findings[0].file, /a-file-nobody-had-named-yet\.js$/);
      assert.equal(findings[0].rule, "autonomy_level-literal");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("a directory literally named base44, nested inside a scanned root, is skipped", () => {
    const scratch = mkdtempSync(join(tmpdir(), "autonomy-guard-base44-"));
    try {
      const legitDir = join(scratch, "src", "base44", "shared");
      mkdirSync(legitDir, { recursive: true });
      writeFileSync(join(legitDir, "hire-agent.js"), 'export const x = { autonomy_level: "guided" };\n');
      const liveDir = join(scratch, "src", "lib");
      mkdirSync(liveDir, { recursive: true });
      writeFileSync(join(liveDir, "clean.js"), "export const y = 1;\n");

      const { findings, filesScanned } = scanLivePlane([{ label: "scratch", dir: join(scratch, "src"), skipDirs: new Set() }]);
      assert.equal(filesScanned, 1, "the base44-named directory must not even be walked");
      assert.deepEqual(findings, []);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("catches the exact regression this file exists for — the real committed lines, hardcoded so this proof never depends on git history staying reachable", () => {
    // Verbatim fragments of src/lib/formation-recommend.js as committed at
    // 448c7ca (`git show 448c7ca:src/lib/formation-recommend.js` carries 13
    // occurrences; four are reproduced here). Hardcoded rather than read from
    // git history so this test keeps proving the regression after the fix is
    // committed and that commit is no longer HEAD.
    const regression = [
      '          autonomy_level: "guided",',
      '      autonomy_level: "supervised",',
      '    autonomy_level: draft.autonomy_level === "supervised" ? "guided" : (draft.autonomy_level || "balanced"),',
      '        autonomy_level: p.autonomy_level,',
    ];
    for (const line of regression) {
      assert.ok(scanText(line).length > 0, `the guard would not have caught the actual regression line: ${line}`);
    }
  });

  it("the schema check would go silent on a swallowed exception, and does not", () => {
    // Rule 11's "swallowed exception" input, asked of extractAgentsColumns:
    // malformed SQL must not make the function return an empty set that then
    // makes the "no column" assertion trivially true forever.
    const cols = extractAgentsColumns("this is not sql at all");
    assert.equal(cols.size, 0, "malformed input correctly finds nothing");
    // and the real call site still requires >= 15 columns (proven above),
    // which a persistently-empty parser could never satisfy — so a silent
    // failure on the REAL migrations is caught by that floor, not by hope.
  });
});

describe("the built artifact does not ship the field either — guard the artifact, not the component", () => {
  const assetsDir = join(ROOT, "dist", "assets");
  const bundleFiles = existsSync(assetsDir)
    ? readdirSync(assetsDir).filter((f) => f.endsWith(".js"))
    : [];

  it("has a bundle to inspect, or says plainly that it did not run", (t) => {
    if (!bundleFiles.length) {
      t.skip("no dist/assets/*.js — bin/prepare.js's vite build did not run before this test; the artifact half of this guard did not run");
      return;
    }
    assert.ok(bundleFiles.length > 0);
  });

  it("dist/assets/*.js carries none of the five shapes (dist/base44/shared/*.js is a verbatim, legitimate copy of the base44 plane and is out of scope, same as base44/** in source)", (t) => {
    if (!bundleFiles.length) { t.skip("no bundle built"); return; }
    const leaks = [];
    for (const file of bundleFiles) {
      const code = readFileSync(join(assetsDir, file), "utf8");
      for (const hit of scanText(code)) {
        leaks.push(`dist/assets/${file}:${hit.line} [${hit.rule}] ${hit.match}`);
      }
    }
    assert.deepEqual(
      leaks,
      [],
      `THE SHIPPED BUNDLE carries the dead field even where src/ might not — the leak this rule ` +
      `exists for is a stale import pulling base44/shared/formation-recommend.js's shape into ` +
      `the SPA build:\n  ${leaks.join("\n  ")}`,
    );
  });
});

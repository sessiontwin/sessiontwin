/**
 * NO HIREABLE AI IS TITLED A LAWYER, AND NONE SCREENS PEOPLE (legal audit
 * 2026-11-13, L-22 and L-13).
 *
 * L-22: the Legal department offered "General Counsel" (registry, os brief)
 * and its template was titled "Legal Counsel" — a lawyer's title on an AI,
 * the DoNotPay pattern — while the template's own first line says "You are
 * not the company's lawyer". The titles now say what it is: "Legal Drafts",
 * "Legal drafting (not a lawyer)".
 *
 * L-13: the People template's stated purpose included "choosing between
 * candidates", and the registry's mission included "performance". Used on
 * real candidates or staff that is EU AI Act Annex III(4) territory. The
 * stated purpose now excludes it in words.
 *
 * THE OBSERVABLE: the titles every door offers, the legal template's own
 * disclaimer, and the people department's stated purpose (registry mission,
 * template standard body, template triggers), read from the modules the
 * product imports. Broken: "General Counsel" is offered and "choosing between
 * candidates" is a trigger. Fixed: neither, and the exclusion line is present.
 *
 * Rule 9: the title matcher is tested against re-cased, re-spaced and
 * re-ordered restatements below, so it pins meaning rather than formatting.
 *
 * Follow-up (2026-11-16): the roster files themselves —
 * packages/morning/employees/agents/{legal-counsel,recruiter}.md and their
 * plugins/workforce/agents/ copies — and the demo roster in
 * src/lib/dev-client.js. recruiter.md said "review our candidate pipeline"
 * and "pipeline reviews"; legal-counsel.md was headed "# Legal Counsel"; the
 * demo hired a "General Counsel". The slug `legal-counsel` is a file name, not
 * a title, and stays: roster-map.ts resolves both old titles to it.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { DEPARTMENT_REGISTRY } from "../src/lib/departments.js";
import { DEPARTMENT_REGISTRY as BASE44_REGISTRY } from "../base44/shared/departments.js";
import { DEPARTMENT_TEMPLATES } from "../src/lib/department-templates.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { DEPARTMENT_IDENTITY } = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/os-brief-edge.ts")).href);
const { rosterSlugFor } = await import(pathToFileURL(join(ROOT, "supabase/functions/_shared/roster-map.ts")).href);

/** A title that claims to be a lawyer. "(not a lawyer)" is the opposite claim. */
export function claimsToBeALawyer(title) {
  if (typeof title !== "string") return false;
  const t = title.normalize("NFKC").replace(/[\s_*-]+/g, " ").toLowerCase();
  if (/\b(counsel|counsellor|counselor|attorney|solicitor|barrister|advocate)\b/.test(t)) return true;
  return /\b(lawyer|legal adviser|legal advisor)\b/.test(t.replace(/\bnot an? (lawyer|legal advis[eo]r)\b/g, ""));
}

/** A stated purpose that includes judging a human candidate or employee. */
const JUDGES_PEOPLE = /choos\w*\s+between\s+candidates|screen\w*\s+(job\s+)?candidates|rank\w*\s+candidates|(evaluat|assess|judg)\w*\s+(an?\s+)?(employee|candidate)/i;
const EXCLUSION = /Not for screening, ranking or evaluating job candidates or employees\./i;

describe("the title matcher reads meaning, not formatting (rule 9)", () => {
  it("catches restatements of a lawyer's title", () => {
    for (const s of ["General Counsel", "general  counsel", "Counsel, General", "Legal-Counsel", "GENERAL\nCOUNSEL", "In-house Attorney", "Company Lawyer", "**Counsel**"]) {
      assert.ok(claimsToBeALawyer(s), `not caught: ${JSON.stringify(s)}`);
    }
  });
  it("CONTROL: leaves the honest titles alone", () => {
    for (const s of ["Legal Drafts", "Legal drafting (not a lawyer)", "Compliance Officer", "", null]) {
      assert.equal(claimsToBeALawyer(s), false, `false alarm: ${JSON.stringify(s)}`);
    }
  });
});

describe("L-22: no door offers a lawyer's title for an AI", () => {
  const offered = [
    ...DEPARTMENT_REGISTRY.flatMap((d) => (d.suggested_roles || []).map((t) => ["registry", t])),
    ...BASE44_REGISTRY.flatMap((d) => (d.suggested_roles || []).map((t) => ["base44 registry", t])),
    ...DEPARTMENT_IDENTITY.flatMap((d) => (d.suggested_roles || []).map((t) => ["os brief", t])),
    ...Object.values(DEPARTMENT_TEMPLATES).map((t) => ["template", t.role_title]),
  ];

  it("HARNESS: the title lists were read", () => {
    assert.ok(offered.length >= 70, `only ${offered.length} titles read`);
    assert.ok(offered.some(([, t]) => /legal/i.test(t)), "no legal title read at all — the guard is grading nothing");
  });

  it("no offered title claims to be a lawyer", () => {
    const bad = offered.filter(([, t]) => claimsToBeALawyer(t)).map(([d, t]) => `${d}: ${t}`);
    assert.deepEqual(bad, []);
  });

  it("the legal template still refuses lawyer status and legal advice in its own words", () => {
    const body = DEPARTMENT_TEMPLATES.legal.standard.body;
    assert.match(body, /You are not the company's lawyer/);
    assert.match(body, /Nothing you write is legal advice/);
  });

  it("the legal department's default roster row is the new title, and an old hire still resolves", () => {
    const def = rosterSlugFor({ department_id: "legal", role_title: null });
    assert.ok(def.row, "the legal department has no default row");
    assert.equal(claimsToBeALawyer(def.row[1]), false, `default legal row is titled ${def.row[1]}`);
    for (const legacy of ["General Counsel", "Legal Counsel"]) {
      assert.equal(rosterSlugFor({ department_id: "legal", role_title: legacy }).slug, "legal-counsel",
        `${legacy}: an employee hired before the rename no longer resolves to its roster slug`);
    }
  });
});

describe("L-13: the people department's stated purpose excludes judging people", () => {
  const people = DEPARTMENT_TEMPLATES.people;
  const registry = DEPARTMENT_REGISTRY.find((d) => d.id === "people");

  it("HARNESS: the people department exists in both places", () => {
    assert.ok(people?.standard?.body, "no people template");
    assert.ok(registry?.mission, "no people registry row");
  });

  it("the exclusion is the first line of the standard and is in the registry's mission", () => {
    assert.match(people.standard.body.split("\n")[0], EXCLUSION);
    assert.match(registry.mission, EXCLUSION);
  });

  it("no trigger, and no registry mission, names judging a candidate or employee as the purpose", () => {
    const stated = [
      ["standard trigger", people.standard.trigger],
      ...people.skills.map((s) => [`skill trigger: ${s.title}`, s.trigger]),
      ["registry mission", registry.mission.replace(EXCLUSION, "")],
    ];
    const bad = stated.filter(([, t]) => JUDGES_PEOPLE.test(t) || /\bperformance\b/i.test(t)).map(([w, t]) => `${w}: ${t}`);
    assert.deepEqual(bad, []);
  });

  /* The suggested tools are a stated purpose too: an applicant-tracking or
   * performance-review product offered to the People department says what it
   * is for. Ashby (applicant tracking) and Lattice (performance reviews) were
   * the two offered until 2026-11-16. The list names the category's products,
   * not only those two, so swapping one for its competitor is the same defect. */
  const SCREENING_OR_REVIEW_TOOLS = /\b(ashby|lattice|greenhouse|lever|workable|smartrecruiters|hirevue|teamtailor|recruitee|jobvite|icims|15five|culture\s*amp|leapsome|betterworks|small\s*improvements)\b/i;
  it("CONTROL: the tool matcher catches the category, re-cased and re-spaced", () => {
    for (const s of ["Ashby", "LATTICE", "Culture  Amp", "Greenhouse"]) assert.ok(SCREENING_OR_REVIEW_TOOLS.test(s), s);
    for (const s of ["Gmail", "Notion", "Slack", "Google Calendar"]) assert.equal(SCREENING_OR_REVIEW_TOOLS.test(s), false, s);
  });
  for (const [where, reg] of [["src/lib/departments.js", DEPARTMENT_REGISTRY], ["base44/shared/departments.js", BASE44_REGISTRY]]) {
    it(`${where}: the people department suggests no applicant-tracking or performance-review tool`, () => {
      const row = reg.find((d) => d.id === "people");
      assert.ok(row && Array.isArray(row.suggested_integrations), "HARNESS: no people row, or no suggested_integrations list");
      assert.deepEqual(row.suggested_integrations.filter((t) => SCREENING_OR_REVIEW_TOOLS.test(t)), []);
    });
  }
});

/* ── the roster files morning delivers, and the demo roster ─────────────── */

const ROSTER_DIRS = ["packages/morning/employees/agents", "plugins/workforce/agents"];
const rosterFile = (dir, slug) => readFileSync(join(ROOT, dir, `${slug}.md`), "utf8");
/** The parts of a roster file that state what the role is for: frontmatter
 *  description, the `# Title`, the intro paragraph, the checks. */
function stated(md) {
  const description = (/^description:\s*(.*)$/m.exec(md) || [, ""])[1];
  const title = (/^# (.+)$/m.exec(md) || [, ""])[1];
  const body = md.slice(md.indexOf("\n# "));
  return { description, title, body };
}
/** Judging people, in the words a roster file would use for it. */
const ROSTER_JUDGES_PEOPLE = new RegExp(`${JUDGES_PEOPLE.source}|candidate\\s+pipeline|pipeline\\s+reviews?(?![^.]*\\bdeal)|\\bshortlist\\w*\\s+(?:the\\s+)?candidates?|\\bscor\\w*\\s+(?:the\\s+|each\\s+)?candidates?`, "i");

describe("L-13 / L-22 in the roster files morning delivers", () => {
  it("the people matcher catches the old recruiter wording and leaves the exclusion alone (rule 9)", () => {
    for (const s of ["or review our candidate pipeline.", "outreach, pipeline reviews and offer packets", "Candidate  Pipeline", "shortlist the candidates", "scores each candidate"]) {
      assert.ok(ROSTER_JUDGES_PEOPLE.test(s), `not caught: ${JSON.stringify(s)}`);
    }
    for (const s of ["Not for screening, ranking or evaluating job candidates or employees.", "Pipeline review ends in one buyer outcome per deal", "interview loops and scorecard templates"]) {
      assert.equal(ROSTER_JUDGES_PEOPLE.test(s.replace(EXCLUSION, "")), false, `false alarm: ${JSON.stringify(s)}`);
    }
  });

  for (const dir of ROSTER_DIRS) {
    it(`${dir}/legal-counsel.md: its title claims no lawyer's status, and it says it gives no legal advice`, () => {
      const { title, body } = stated(rosterFile(dir, "legal-counsel"));
      assert.ok(title, "HARNESS: no # title read");
      assert.equal(claimsToBeALawyer(title), false, `the roster file is titled "${title}"`);
      assert.equal(claimsToBeALawyer((/^## What a strong (.+) checks$/m.exec(body) || [, ""])[1]), false, "the checks heading names a lawyer");
      assert.match(body, /nothing it writes is legal advice/);
    });

    it(`${dir}/recruiter.md: nothing states screening, ranking or reviewing candidates as its purpose, and it says so`, () => {
      const md = rosterFile(dir, "recruiter");
      const { description, body } = stated(md);
      assert.ok(description && body.length > 1000, "HARNESS: the recruiter file was not read");
      assert.match(description, EXCLUSION, "the description does not carry the exclusion");
      const bad = [["description", description.replace(EXCLUSION, "")], ["body", body]]
        .filter(([, t]) => ROSTER_JUDGES_PEOPLE.test(t))
        .map(([w, t]) => `${w}: ${ROSTER_JUDGES_PEOPLE.exec(t)[0]}`);
      assert.deepEqual(bad, []);
    });
  }

  it("the two copies of each roster file are the same file", () => {
    for (const slug of ["legal-counsel", "recruiter"]) {
      assert.equal(rosterFile(ROSTER_DIRS[0], slug), rosterFile(ROSTER_DIRS[1], slug), `${slug}.md differs between ${ROSTER_DIRS.join(" and ")}`);
    }
  });

  it("the demo roster (src/lib/dev-client.js) hires no AI under a lawyer's title", () => {
    const src = readFileSync(join(ROOT, "src/lib/dev-client.js"), "utf8");
    const titles = [...src.matchAll(/\brow\(\s*"[^"]*"\s*,\s*"[^"]*"\s*,\s*"([^"]*)"/g)].map((m) => m[1]);
    assert.ok(titles.length >= 5, `HARNESS: only ${titles.length} demo titles read`);
    assert.deepEqual(titles.filter(claimsToBeALawyer), []);
  });
});

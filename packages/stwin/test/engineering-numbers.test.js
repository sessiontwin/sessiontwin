// ENGINEERING.md said "11 states / 14 guarded transitions" for a month after
// src/lifecycle.js grew its fifteenth (VERIFYING → QUARANTINED, 2026-09-18).
// The transition table forty lines further down had fourteen rows, and the
// ASCII diagram drew an ABANDONED → ARCHIVED edge and a VERIFYING → EXECUTING
// edge that the code has never had. Nothing read any of the three against the
// code. CLAUDE.md rule 9: prose is code.
//
// This reads the headline counts, the table ROWS, the diagram's arrows and the
// file:line citations against src/lifecycle.js. A guard over the headline alone
// is not a guard over the document: the headline was fixed once while the table
// stayed a row short.
//
// What makes each check stop being a check (rule 11): a missing table, a missing
// diagram, an extractor that reads nothing. Each is asserted, not skipped.
//
// Not machine-checked, stated so nobody assumes otherwise: the diagram's
// vertical and box-drawn edges (the trunk into EXECUTING, REPAIRING's and
// QUARANTINED's way back). Only arrows drawn on one line — `A ──► B`,
// `B ◄── A`, `* ──► B` — are parsed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { STATES, TRANSITIONS } from "../src/lifecycle.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RAW = readFileSync(join(ROOT, "ENGINEERING.md"), "utf8");
const LIFECYCLE_SRC = readFileSync(join(ROOT, "src/lifecycle.js"), "utf8").split("\n");
const flat = (md) => md.replace(/[*_`]/g, "").replace(/\s+/g, " ");

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
const num = (s) => (/^\d+$/.test(s) ? Number(s) : WORDS.indexOf(s.toLowerCase()));
const key = (t) => `${t.from} → ${t.to}`;
const CODE = TRANSITIONS.map(key);

/** The rows of the lifecycle's transition table, as "FROM → TO" strings; null if there is no table. */
export function transitionRows(md) {
  const lines = md.split("\n");
  const head = lines.findIndex((l) => /^\|\s*Transition\s*\|\s*Guard/i.test(l));
  if (head < 0) return null;
  const rows = [];
  for (const l of lines.slice(head + 2)) {
    if (!l.startsWith("|")) break;
    // Strip code ticks and bold, not a lone `*`: that is the wildcard source.
    const cell = l.split("|")[1].replace(/`|\*\*/g, "").trim();
    rows.push(cell.replace(/\s*(→|->)\s*/, " → "));
  }
  return rows;
}

/** How the table's rows differ from the code's transition list. Empty arrays = agree. */
export function tableVersusCode(md) {
  const rows = transitionRows(md) ?? [];
  return {
    missing: CODE.filter((k) => !rows.includes(k)),
    extra: rows.filter((r) => !CODE.includes(r)),
    duplicated: rows.filter((r, i) => rows.indexOf(r) !== i),
  };
}

const diagramOf = (md) => md.split("```").find((b) => /DRAFT ──► PLANNED/.test(b)) ?? null;

/** Arrows drawn on one line of the diagram, as "FROM → TO". */
export function diagramArrows(block) {
  const out = [];
  for (const line of block.split("\n")) {
    for (const m of line.matchAll(/([A-Z_]+|\*) ──► (?=([A-Z_]+))/g)) out.push(`${m[1]} → ${m[2]}`);
    for (const m of line.matchAll(/([A-Z_]+) ◄── (?=([A-Z_]+))/g)) out.push(`${m[2]} → ${m[1]}`);
  }
  return out;
}

test("every number of states or transitions ENGINEERING.md states is the code's", () => {
  assert.ok(STATES.length > 0 && TRANSITIONS.length > 0, "src/lifecycle.js exported nothing to count");
  const doc = flat(RAW);
  const states = [...doc.matchAll(/\b(\d+|[a-z]+) states\b/gi)].map((x) => x[1]).filter((w) => num(w) >= 0);
  const transitions = [...doc.matchAll(/\b(\d+|[a-z]+) (?:guarded )?transitions\b/gi)].map((x) => x[1]).filter((w) => num(w) >= 0);
  assert.ok(states.length >= 2, `expected the headline and the Phase 4 count of states; found ${states.length}`);
  assert.ok(transitions.length >= 2, `expected the headline and the Phase 4 count of transitions; found ${transitions.length}`);
  for (const c of states) assert.equal(num(c), STATES.length, `ENGINEERING.md says "${c} states"; src/lifecycle.js has ${STATES.length}`);
  for (const c of transitions) assert.equal(num(c), TRANSITIONS.length, `ENGINEERING.md says "${c} transitions"; src/lifecycle.js has ${TRANSITIONS.length}`);
  const unguarded = TRANSITIONS.filter((t) => !Array.isArray(t.guards) || t.guards.length === 0).map(key);
  assert.deepEqual(unguarded, [], "a transition with no guard cannot be counted as a guarded transition");
});

test("the transition table has exactly one row per entry of TRANSITIONS in src/lifecycle.js", () => {
  const rows = transitionRows(RAW);
  assert.ok(rows, "ENGINEERING.md has no '| Transition | Guard ...' table — restore it, do not delete this guard");
  assert.deepEqual(tableVersusCode(RAW), { missing: [], extra: [], duplicated: [] });
  assert.equal(rows.length, TRANSITIONS.length);
});

test("the table guard refuses a table with a row deleted, and reads a re-formatted row the same", () => {
  const line = RAW.split("\n").find((l) => l.startsWith("| `VERIFYING → QUARANTINED`"));
  assert.ok(line, "the VERIFYING → QUARANTINED row this case plants against is gone");
  assert.deepEqual(tableVersusCode(RAW.replace(line + "\n", "")).missing, ["VERIFYING → QUARANTINED"]);
  const reformatted = RAW.replace(line, line.replace("`VERIFYING → QUARANTINED`", "**VERIFYING -> QUARANTINED**"));
  assert.deepEqual(transitionRows(reformatted), transitionRows(RAW), "an arrow spelled -> or bolded must read the same");
});

test("the lifecycle diagram names every state and draws no arrow the code does not have", () => {
  const block = diagramOf(RAW);
  assert.ok(block, "ENGINEERING.md's lifecycle diagram is gone");
  const absent = STATES.filter((s) => !new RegExp(`\\b${s}\\b`).test(block));
  assert.deepEqual(absent, [], "states in src/lifecycle.js the diagram never draws");
  const arrows = diagramArrows(block);
  assert.ok(arrows.length >= 6, `parsed only ${arrows.length} arrows from the diagram — the parser is reading nothing`);
  assert.deepEqual(arrows.filter((a) => !CODE.includes(a)), [], "arrows in the diagram that are not transitions in src/lifecycle.js");
  const wildcards = CODE.filter((k) => k.startsWith("* "));
  assert.deepEqual(wildcards.filter((k) => !arrows.includes(k)), [], "wildcard transitions the diagram does not list");
  // The plant: the edge the old diagram drew, and the code never had.
  assert.deepEqual(diagramArrows(`${block}\n  ABANDONED ──► ARCHIVED\n`).filter((a) => !CODE.includes(a)), ["ABANDONED → ARCHIVED"]);
});

test("every src/lifecycle.js:N citation in ENGINEERING.md points at the line it names", () => {
  const doc = flat(RAW);
  const cites = [...doc.matchAll(/src\/lifecycle\.js:(\d+)/g)];
  assert.ok(cites.length >= 3, `expected citations of STATES, TRANSITIONS and SETTLED; found ${cites.length}`);
  for (const c of cites) {
    const before = doc.slice(Math.max(0, c.index - 60), c.index);
    const names = [...before.matchAll(/\b(STATES|TRANSITIONS|SETTLED)\b/g)];
    assert.ok(names.length, `"${before}src/lifecycle.js:${c[1]}" cites a line without naming what is on it`);
    const name = names.at(-1)[1];
    const src = LIFECYCLE_SRC[Number(c[1]) - 1] ?? "";
    assert.match(src, new RegExp(`\\b${name} = `), `ENGINEERING.md cites ${name} at src/lifecycle.js:${c[1]}, which reads: ${src}`);
  }
});

test("ENGINEERING.md states no current test count", () => {
  // The "175 tests" sentence went stale and stayed. The one count allowed here is
  // the historical starting point in Phase 9, which says so ("stwin 0.1").
  const counts = flat(RAW).split(/(?<=[.!?])\s+/).filter((s) => /\b\d{2,5} tests\b/i.test(s));
  const current = counts.filter((s) => !/stwin 0\.1/.test(s));
  assert.deepEqual(current, [], "a test count in ENGINEERING.md rots unchecked");
});

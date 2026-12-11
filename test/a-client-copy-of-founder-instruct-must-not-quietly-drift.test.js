/**
 * THE FOUNDER-INSTRUCT GATE HAS ONE AUTHORITY, EVEN BEFORE IT HAS TWO HOMES.
 *
 * `base44/shared/founder-orchestrator.js` exports `isFounderInstruct(query)` —
 * a deterministic classifier (verb list + a length floor) deciding whether a
 * chat message is a command ("Check insurance emails and activate coverage")
 * or a question ("What happened overnight?"). `test/founder-orchestrator.test.js`
 * pins its behaviour — but ONLY against `base44/shared/founder-orchestrator.js`,
 * by importing that one file.
 *
 * `base44/functions/workspace/entry.js:680` INDEPENDENTLY RE-RUNS THE IDENTICAL
 * FUNCTION as the server-side validation gate for the `founder_instruct` action
 * — `if (!isFounderInstruct(instruction)) return ... 400 "not an instruct command"`.
 * If `src/lib/` grew its own copy of `isFounderInstruct` for client-side UI
 * decisions (e.g. deciding which send button to render), a drifted copy would
 * not just be untested — the client could confidently offer an action the
 * server then rejects, or silently swallow one the server would have accepted,
 * and neither side would ever see the other's answer.
 *
 * `client-lib-hand` refused to port this symbol for exactly this reason: a
 * second copy nothing checks, sitting next to a server gate that already runs
 * the original.
 *
 * ── THE PLANE THAT SENTENCE IS ABOUT IS RETIRED ──────────────────────────────
 *
 * MEASURED 2026-09-06, by reading the tree:
 *
 *   · `base44/functions/workspace/entry.js:680` still holds that gate, and
 *     base44 is the control plane this product LEFT. Nothing deploys it.
 *   · The live plane is `supabase/functions/workspace/index.ts`, and
 *     `grep -rn "isFounderInstruct\|INSTRUCT_VERBS" supabase/` returns NOTHING.
 *     Its `founder_instruct` handler gates on owner mutation, a non-empty
 *     instruction, done_when, an executor and a registered repo — never on
 *     instruct-ness.
 *   · The client half is very much alive: `src/components/FounderChatCore.jsx`,
 *     `src/components/os/ChatRail.jsx` and
 *     `src/components/os/views/EmployeeChatView.jsx` all import
 *     `isFounderInstruct` from `base44/shared/founder-orchestrator.js`, and
 *     ChatRail uses it to choose `fetchFounderInstruct` — which
 *     `src/lib/os-api.js` posts to the Supabase function as
 *     `action: "founder_instruct"`.
 *
 * So the stake this file used to state — "the client could offer an action the
 * server then rejects" — cannot happen on the live plane, because the live
 * plane does not disagree with anything. The real stake is the other one, and
 * it is worse: instruct-ness is now decided in ONE place, on the client, with
 * no second opinion anywhere. A drifted copy would not be caught by a server
 * 400; it would just silently change what the product treats as a command, and
 * a caller posting `action: "founder_instruct"` straight past the browser
 * enqueues a mission and burns a metered run for text the product does not
 * consider an instruction at all. (CODE READING. The live endpoint was not
 * called.) Whether that gate should exist server-side is a founder's question
 * and is not decided here; what is fixed here is that this file no longer
 * claims a server counterpart it does not have.
 *
 * The scan follows: it now reads every file under `src/` and under
 * `supabase/functions/`, not the flat `src/lib/` only. The three live importers
 * are components, so a hand copy landing beside them was outside the old scan's
 * window entirely — and a copy ported into the live plane, which is the fix
 * anyone would make, would have been outside it too.
 *
 * ── WHAT THIS FILE DOES ──────────────────────────────────────────────────────
 *
 * `isFounderInstruct` is a function, not a value, and it closes over a
 * MODULE-PRIVATE (non-exported) `INSTRUCT_VERBS` array — so unlike the other
 * two guards in this trio, there is no single expression to eval. This file
 * follows `supabase/test/a-hand-copy-does-not-quietly-outlive-its-migration.test.mjs`
 * instead: it reads the ACTUAL SOURCE TEXT off disk at test time, extracts BOTH
 * the quoted words out of `INSTRUCT_VERBS` (same technique as
 * `morning/test/plan-limits-drift.test.js`'s `parseUnlimitedRunPlans`) and the
 * full, brace-balanced, quote-aware text of the `isFounderInstruct` function
 * body — because a client copy could drift by changing either the verb
 * vocabulary or the decision logic around it, and a body-only digest would miss
 * the first — then pins a whitespace-normalized digest of the two concatenated.
 *
 *   1. asserts base44's own digest still matches what
 *      `test/founder-orchestrator.test.js` behaviourally assumes — an
 *      independent re-measurement, by a different code path (parse, not
 *      import), of the same fact that test already exercises;
 *   2. scans every source file under `src/` and `supabase/functions/`, at any
 *      depth, for a copy of `isFounderInstruct` — exported or module-private —
 *      and, if one exists, digests IT the same way and compares against
 *      base44's CURRENT digest, automatically, with no rewrite of this file
 *      required the day a copy appears. Today the scan finds nothing: measured
 *      2026-09-06, the only declaration in either tree is base44's own, and the
 *      three live callers import it rather than copying it.
 *
 * A migration — sorry, an edit — that only reformats `isFounderInstruct` or
 * `INSTRUCT_VERBS` moves the digest too, on purpose (whitespace is normalized
 * first, so pure re-indentation does not); a false alarm here costs one re-read
 * and a one-line re-pin, cheap next to a silent drift.
 *
 * FAILS rather than skips if `base44/shared/founder-orchestrator.js` is gone
 * entirely (`test/done-when-drift.test.js`'s own rule).
 *
 * ── RULE 11: GUARD THE GUARD ─────────────────────────────────────────────────
 *
 * Five synthetic-source tests never touch a real file: one proves the
 * brace-balanced, quote-aware function-body extractor handles nested braces
 * and braces hidden inside string literals (the trickiest part of this
 * parser); one proves the digest notices a changed body; one proves the
 * scan-then-compare PIPELINE fires end-to-end on a planted drift in a
 * throwaway temp directory, calling the exact same `driftReportsForFounderInstruct`
 * function the real check uses; and two prove the widened scan reaches a copy
 * nested where the real callers live, and reads a module-private copy while
 * ignoring a comment that merely names one.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { blankComments } from "./tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REAL_BASE44_PATH = join(ROOT, "base44/shared/founder-orchestrator.js");
/**
 * Everywhere a second answer to "is this an instruction" could live and ship.
 * `src/` because the three callers are components; `supabase/functions/`
 * because that is the live plane, and porting the gate there is exactly the
 * change someone would make on reading this file's header.
 */
const SCANNED_DIRS = [join(ROOT, "src"), join(ROOT, "supabase/functions")];

/**
 * Escape hatch for the proof step only: point this guard at a scratch copy and
 * watch it fail red without ever touching the real base44 file. Unset in every
 * normal run, including CI and `npm test` — the default is always the real
 * path above.
 */
const BASE44_PATH = process.env.SESSIONTWIN_TEST_FOUNDER_ORCHESTRATOR_SOURCE_PATH || REAL_BASE44_PATH;

/**
 * PINNED 2026-08-30, against `base44/shared/founder-orchestrator.js` as it
 * stands today. If a case below fails, re-read that file's `INSTRUCT_VERBS`
 * and `isFounderInstruct`, update the matching `src/lib/` copy (once one
 * exists) or `base44/functions/workspace/entry.js`'s gate on the evidence of
 * the change, then recompute and replace this pin.
 */
const EXPECTED_DIGEST = "9fa60eb13cc851e99130c3ade5ea8b81c63df7963db0965adcbd7bd60bf1e9f1";

/** The words `isFounderInstruct` closes over — not exported, so a client copy cannot import them and must carry its own. */
function extractInstructVerbs(source) {
  const m = /const\s+INSTRUCT_VERBS\s*=\s*\[([\s\S]*?)\];/.exec(source);
  if (!m) return null;
  return [...m[1].matchAll(/"([^"]*)"|'([^']*)'/g)].map((x) => x[1] ?? x[2]);
}

/**
 * Brace-balanced, quote-aware extraction of a top-level `export function
 * <name>(...) { ... }` declaration's full text. Quote-awareness matters
 * because `isFounderInstruct` itself contains a string literal, `"?"`, and a
 * hand copy could plausibly grow a brace inside a string or object literal
 * that a naive brace counter would mis-balance on.
 */
function extractFunctionBody(source, name) {
  const marker = `export function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) return null;
  const braceStart = source.indexOf("{", start);
  if (braceStart === -1) return null;
  let depth = 0;
  for (let i = braceStart; i < source.length; i++) {
    const c = source[i];
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      i++;
      while (i < source.length && source[i] !== quote) {
        if (source[i] === "\\") i++;
        i++;
      }
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return null;
}

function digest(text) {
  return createHash("sha256").update(text.replace(/\s+/g, " ").trim()).digest("hex");
}

/**
 * Verbs + function body, concatenated, so a drift in either the vocabulary or
 * the logic around it moves the digest. Returns null if either half of the
 * source could not be parsed.
 */
function founderInstructDigest(source) {
  const verbs = extractInstructVerbs(source);
  const body = extractFunctionBody(source, "isFounderInstruct");
  if (!verbs || !body) return null;
  return digest(`${JSON.stringify(verbs)}||${body}`);
}

/**
 * Every source file under `dir`, at any depth.
 *
 * WAS `readdirSync(dir).filter(f => f.endsWith(".js"))` — flat, and `.js` only,
 * pointed at `src/lib/`. The three files that actually call `isFounderInstruct`
 * are `.jsx` components two and three levels down, so the one place a hand copy
 * would plausibly land was the one place this never looked. Extensions widened
 * for the same reason: the live plane is TypeScript.
 */
function jsFilesIn(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const rel = entry.isDirectory() ? null : entry.name;
    if (entry.isDirectory()) {
      for (const nested of jsFilesIn(join(dir, entry.name))) out.push(join(entry.name, nested));
    } else if (/\.(js|jsx|mjs|ts|tsx)$/.test(rel)) {
      out.push(rel);
    }
  }
  return out;
}

function scanForExport(dir, exportPattern) {
  const hits = [];
  for (const file of jsFilesIn(dir)) {
    const source = readFileSync(join(dir, file), "utf8");
    /* Matched against live code. A comment saying "we deliberately do NOT
     * declare function isFounderInstruct here" is not a declaration, and this
     * repository has already paid once for a guard that could not tell the
     * difference — see test/absent-is-not-empty.test.js. */
    if (exportPattern.test(blankComments(source))) hits.push({ file, source });
  }
  return hits;
}

function driftReportsForFounderInstruct(dir, baseDigest) {
  const drifts = [];
  /* `export` is no longer required. A module-private copy is the SAME defect —
   * a second answer to "is this an instruction" that nothing compares — and it
   * lands in the branch below that says the guard could not parse it, which is
   * red, which is the safe direction. */
  for (const hit of scanForExport(dir, /\bfunction isFounderInstruct\b/)) {
    const clientDigest = founderInstructDigest(hit.source);
    if (clientDigest === null) {
      drifts.push(
        `${hit.file} declares isFounderInstruct but this guard could not find/parse both its `
        + "own INSTRUCT_VERBS and its isFounderInstruct body in the same file — a client copy "
        + "must carry its own verb list, since INSTRUCT_VERBS is not exported from base44.",
      );
      continue;
    }
    if (clientDigest !== baseDigest) {
      drifts.push(
        `${hit.file}'s isFounderInstruct (+ its INSTRUCT_VERBS) digests to ${clientDigest}; `
        + `base44/shared/founder-orchestrator.js's digests to ${baseDigest}. `
        + "NOTHING ON THE LIVE PLANE WILL DISAGREE WITH THE DRIFTED COPY: the server-side "
        + "re-run at base44/functions/workspace/entry.js:680 is on the RETIRED base44 plane, "
        + "and supabase/functions/workspace/index.ts has no instruct-ness gate at all "
        + "(measured 2026-09-06 — `isFounderInstruct` and `INSTRUCT_VERBS` appear nowhere "
        + "under supabase/). Whichever copy the caller happens to run is the whole decision, "
        + "and the three live importers are components, not src/lib. "
        + `Re-read base44/shared/founder-orchestrator.js and update ${hit.file} to match.`,
      );
    }
  }
  return drifts;
}

describe("isFounderInstruct has one authority until src/lib has its own copy", () => {
  it("base44/shared/founder-orchestrator.js is on disk — this guard fails rather than skips if it is gone", () => {
    assert.ok(
      existsSync(BASE44_PATH),
      `${BASE44_PATH} not found. If this is because the extraction finally happened and `
      + "base44 was deleted, this guard's job is done — retire it deliberately.",
    );
  });

  it("base44's isFounderInstruct + INSTRUCT_VERBS still digest to the pinned value", () => {
    const source = readFileSync(BASE44_PATH, "utf8");
    const value = founderInstructDigest(source);
    assert.ok(
      value !== null,
      `could not find/parse INSTRUCT_VERBS and isFounderInstruct in ${BASE44_PATH} — parser needs updating first.`,
    );
    assert.equal(
      value,
      EXPECTED_DIGEST,
      "base44/shared/founder-orchestrator.js's isFounderInstruct or INSTRUCT_VERBS changed "
      + "(digest mismatch). Re-read the file, confirm test/founder-orchestrator.test.js and "
      + "base44/functions/workspace/entry.js:680 still agree with the new behaviour, then "
      + `replace this file's EXPECTED_DIGEST with ${value}.`,
    );
  });

  it("guards the guard: brace-balanced extraction handles nested braces and braces hidden inside strings", () => {
    const src = 'export function isFounderInstruct(q) { const o = { a: "{not a brace}" }; return !!o; }\nexport function other() {}';
    const body = extractFunctionBody(src, "isFounderInstruct");
    assert.equal(body, 'export function isFounderInstruct(q) { const o = { a: "{not a brace}" }; return !!o; }');
  });

  it("guards the guard: a changed base44 body or verb list is caught by the same digest", () => {
    // Never touches the real file — a synthetic source string standing in for
    // a future founder-orchestrator.js that changed the length floor.
    const drifted = `
const INSTRUCT_VERBS = ["check", "activate"];
export function isFounderInstruct(query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q || q.length < 5) return false;
  return INSTRUCT_VERBS.some((v) => q.includes(v));
}`;
    const value = founderInstructDigest(drifted);
    assert.ok(value, "parser failed to read a syntactically valid synthetic isFounderInstruct");
    assert.notEqual(value, EXPECTED_DIGEST, "the digest did not notice a changed body/verb-list — this guard would be decorative");
  });

  it("the scan reads the directories the callers actually live in", () => {
    // Guards the guard. The old scan was flat `src/lib/*.js`; the three live
    // importers are `.jsx` components two and three levels down, so a scan that
    // silently reads nothing would report "no drift" about a tree it never
    // opened — Unknown printed as a clean bill of health. §38.
    for (const dir of SCANNED_DIRS) {
      const files = jsFilesIn(dir);
      assert.ok(files.length > 20, `${dir} scanned to ${files.length} files — the path is wrong`);
    }
    const src = jsFilesIn(join(ROOT, "src"));
    for (const rel of [
      "components/FounderChatCore.jsx",
      "components/os/ChatRail.jsx",
      "components/os/views/EmployeeChatView.jsx",
    ]) {
      assert.ok(src.includes(rel), `${rel} — a live caller of isFounderInstruct — is outside the scan`);
    }
  });

  it("no copy of isFounderInstruct anywhere that ships has silently drifted from base44", () => {
    const baseDigest = founderInstructDigest(readFileSync(BASE44_PATH, "utf8"));
    for (const dir of SCANNED_DIRS) {
      assert.deepEqual(driftReportsForFounderInstruct(dir, baseDigest), [], dir);
    }
  });

  it("guards the guard: the scan-then-compare pipeline fires end-to-end on a planted client-side drift", () => {
    const scratch = mkdtempSync(join(tmpdir(), "founder-instruct-drift-"));
    try {
      writeFileSync(
        join(scratch, "fixture.js"),
        'const INSTRUCT_VERBS = ["check", "activate"];\n'
        + "export function isFounderInstruct(query) {\n"
        + '  const q = String(query || "").trim().toLowerCase();\n'
        + "  if (!q || q.length < 3) return false;\n" // the planted drift — floor of 3, not 8
        + "  return INSTRUCT_VERBS.some((v) => q.includes(v));\n"
        + "}\n",
      );
      const drifts = driftReportsForFounderInstruct(scratch, EXPECTED_DIGEST);
      assert.equal(drifts.length, 1, JSON.stringify(drifts));
      assert.match(drifts[0], /fixture\.js/);
      assert.match(drifts[0], /entry\.js:680/);
      assert.match(drifts[0], /no instruct-ness gate at all/,
        "the report still promises a live server that will disagree — it will not");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("guards the guard: and it fires on a copy nested where the real callers live", () => {
    /* THE MUTATION THE OLD SCAN COULD NOT SEE. `src/lib/*.js`, flat, `.js`
     * only — while the three callers are `.jsx` components two and three
     * levels down. A copy landing beside them was invisible, and so was one
     * ported into the live plane's TypeScript. */
    const scratch = mkdtempSync(join(tmpdir(), "founder-instruct-nested-"));
    try {
      mkdirSync(join(scratch, "os", "views"), { recursive: true });
      writeFileSync(
        join(scratch, "os", "views", "EmployeeChatView.jsx"),
        'const INSTRUCT_VERBS = ["check", "activate"];\n'
        + "export function isFounderInstruct(query) {\n"
        + '  const q = String(query || "").trim().toLowerCase();\n'
        + "  if (!q || q.length < 3) return false;\n"
        + "  return INSTRUCT_VERBS.some((v) => q.includes(v));\n"
        + "}\n",
      );
      assert.deepEqual(
        jsFilesIn(scratch),
        [join("os", "views", "EmployeeChatView.jsx")],
        "the scan is flat again, or blind to .jsx",
      );
      const drifts = driftReportsForFounderInstruct(scratch, EXPECTED_DIGEST);
      assert.equal(drifts.length, 1, JSON.stringify(drifts));
      assert.match(drifts[0], /EmployeeChatView\.jsx/);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("guards the guard: a module-private copy is caught too, and a comment about one is not", () => {
    const scratch = mkdtempSync(join(tmpdir(), "founder-instruct-private-"));
    try {
      writeFileSync(
        join(scratch, "private-copy.ts"),
        'const INSTRUCT_VERBS = ["check"];\n'
        + "function isFounderInstruct(query) { return INSTRUCT_VERBS.includes(query); }\n",
      );
      writeFileSync(
        join(scratch, "only-a-comment.js"),
        "// We deliberately do NOT declare function isFounderInstruct here —\n"
        + "// it is imported from base44/shared/founder-orchestrator.js.\n"
        + 'export const x = 1;\n',
      );
      const drifts = driftReportsForFounderInstruct(scratch, EXPECTED_DIGEST);
      assert.equal(drifts.length, 1, JSON.stringify(drifts));
      assert.match(drifts[0], /private-copy\.ts/);
      assert.doesNotMatch(drifts.join(" "), /only-a-comment/, "a sentence about a copy was read as a copy");
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

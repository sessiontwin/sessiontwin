/**
 * live_objectives must not count a FINISHED objective as live.
 *
 * THE MEASURED DEFECT (2026-08-21 · handoff from U4): the os/brief block's
 * `live_objectives` filter blocklisted ["completed","failed","cancelled"] and
 * did NOT list "achieved". U4 wired the terminal close (migration
 * 20260821090000 admits status="achieved"; observeObjectiveClose writes it),
 * so the moment an objective was independently verified and closed as
 * "achieved", the founder's OS still counted it LIVE — a done outcome reported
 * as ongoing work. That is the "a second list that drifts" defect this repo
 * names repeatedly: the advance `OPEN` whitelist already excluded "achieved"
 * (it was never an open status), while this hand-written blocklist never
 * learned the word.
 *
 * THE SOURCE OF TRUTH: the "still open" filter in
 * src/components/os/views/ObjectivesView.jsx. It treated
 * ["achieved","failed","cancelled"] as closed; since audit F121 it reads
 * OBJECTIVE_TERMINAL_STATUSES (src/lib/objective-presentation.js), which also
 * names "completed". The server terminal set must be a superset of whatever
 * that filter reads.
 *
 * These tests pin (1) that "achieved" is terminal, so an achieved objective is
 * not live; (2) that the file's TWO objective-status enumerations — the OPEN
 * whitelist and the TERMINAL blocklist — partition one vocabulary and cannot
 * drift; (3) that the server terminal set agrees with the founder-facing UI and
 * the DB CHECK. A mutant that drops "achieved" from the terminal set fails.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = join(ROOT, "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const readSite = (rel) => readFileSync(join(SITE, rel), "utf8");

const WORKSPACE_SRC = read("functions/workspace/index.ts");

/** Every single- or double-quoted token inside a window of text. */
const quoted = (s) => (s.match(/["']([^"']+)["']/g) || []).map((t) => t.replace(/["']/g, ""));

/** Pull the string entries out of a `NAME = Object.freeze([ ... ])` literal. */
function frozenList(src, name) {
  const m = src.match(
    new RegExp(`const ${name} = Object\\.freeze\\(\\[([\\s\\S]*?)\\]\\)`),
  );
  assert.ok(m, `${name} literal not found in workspace/index.ts`);
  return quoted(m[1]);
}

/**
 * The closed set the founder-facing view's "still open" filter ACTUALLY uses.
 *
 * The filter used to carry its own literal (`!["achieved", …].includes`), and
 * audit F121 (5417288) moved it into a named constant imported from
 * src/lib/objective-presentation.js. This follows whatever the filter reads:
 * an inline literal, a constant defined in the view, or a constant the view
 * imports — and fails, rather than guesses, when it can resolve none of them.
 */
function uiClosedSet(viewRel, anchor) {
  const viewPath = join(SITE, viewRel);
  const view = readFileSync(viewPath, "utf8");
  const at = view.indexOf(anchor);
  assert.ok(at >= 0, `anchor not found in ${viewRel}: ${anchor}`);
  const stmt = view.slice(at, view.indexOf("\n", at));
  const inline = stmt.match(/!\s*\[([^\]]*)\]\s*\.includes\(/);
  if (inline) return { from: `${viewRel} (inline)`, set: quoted(inline[1]) };
  const named = stmt.match(/!\s*([A-Za-z_$][\w$]*)\.includes\(/);
  assert.ok(named, `the filter reads neither a literal nor a named set: ${stmt.trim()}`);
  const name = named[1];
  const defIn = (src) => src.match(new RegExp(
    `(?:export\\s+)?const\\s+${name}\\s*=\\s*(?:Object\\.freeze\\(\\s*)?\\[([^\\]]*)\\]`,
  ));
  const local = defIn(view);
  if (local) return { from: `${viewRel} (${name})`, set: quoted(local[1]) };
  const imp = [...view.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)]
    .find((m) => m[1].split(",").map((x) => x.trim().split(/\s+as\s+/).pop()).includes(name));
  assert.ok(imp, `${name} is neither defined in ${viewRel} nor imported by name`);
  const modPath = resolve(dirname(viewPath), imp[2]);
  const def = defIn(readFileSync(modPath, "utf8"));
  assert.ok(def, `${name} has no array literal in ${imp[2]}`);
  return { from: `${imp[2]} (${name})`, set: quoted(def[1]) };
}

/** Pull the status tokens from a SQL `status in ( 'a', 'b', ... )` clause. */
function sqlStatusVocab(migration) {
  const at = migration.indexOf("status in");
  assert.ok(at >= 0, "no `status in (...)` clause in migration");
  const open = migration.indexOf("(", at);
  const close = migration.indexOf(")", open);
  assert.ok(open >= 0 && close > open, "malformed status CHECK clause");
  return quoted(migration.slice(open, close));
}

const TERMINAL = frozenList(WORKSPACE_SRC, "TERMINAL_OBJECTIVE_STATUSES");
const VOCAB = frozenList(WORKSPACE_SRC, "OBJECTIVE_STATUSES");
const OPEN = VOCAB.filter((s) => !TERMINAL.includes(s));

/** The exact filter the handler runs, over the terminal set it actually uses. */
const isLive = (o) => !TERMINAL.includes(String(o.status));

describe("live_objectives terminal set — the U4 handoff fix", () => {
  it("'achieved' is terminal — the whole point of the fix", () => {
    assert.ok(
      TERMINAL.includes("achieved"),
      "an achieved (independently verified, closed) objective must not be live",
    );
  });

  it("an achieved objective is NOT counted live", () => {
    const objectives = [
      { id: "o-open", status: "open" },
      { id: "o-exec", status: "executing" },
      { id: "o-blocked", status: "blocked" },
      { id: "o-achieved", status: "achieved" },
      { id: "o-failed", status: "failed" },
      { id: "o-cancelled", status: "cancelled" },
      { id: "o-completed", status: "completed" },
    ];
    const live = objectives.filter(isLive).map((o) => o.id).sort();
    assert.deepEqual(
      live,
      ["o-blocked", "o-exec", "o-open"],
      "only the four open statuses are live; achieved/failed/cancelled/completed are terminal",
    );
    assert.ok(!live.includes("o-achieved"), "achieved must drop out of the live count");
  });

  it("every terminal status makes an objective not-live", () => {
    for (const status of TERMINAL) {
      assert.equal(isLive({ status }), false, `${status} must not count as live`);
    }
  });

  it("every open status still counts as live (fix did not over-close)", () => {
    for (const status of OPEN) {
      assert.equal(isLive({ status }), true, `${status} must still count as live`);
    }
  });
});

describe("no second list may drift — OPEN and TERMINAL partition one vocabulary", () => {
  it("OPEN and TERMINAL are disjoint and cover the whole vocabulary", () => {
    const overlap = OPEN.filter((s) => TERMINAL.includes(s));
    assert.deepEqual(overlap, [], "a status may not be both open and terminal");
    assert.deepEqual(
      [...OPEN, ...TERMINAL].sort(),
      [...VOCAB].sort(),
      "every vocabulary status is classified exactly once",
    );
  });

  it("the OPEN whitelist the advance query uses is DERIVED, not a parallel literal", () => {
    // If someone re-inlines OPEN as its own array, the partition guarantee is
    // gone and the two lists can drift again — which is the defect. The advance
    // handler must build OPEN from the shared partition.
    assert.match(
      WORKSPACE_SRC,
      /const OPEN = \[\.\.\.OPEN_OBJECTIVE_STATUSES\]/,
      "advance OPEN must spread the shared partition, not re-declare a literal",
    );
  });

  it("live_objectives reads the shared TERMINAL constant, not a hand-written array", () => {
    const osBrief = WORKSPACE_SRC.slice(
      WORKSPACE_SRC.indexOf('action === "os"'),
      WORKSPACE_SRC.indexOf('action === "create_policy"'),
    );
    assert.match(
      osBrief,
      /liveObjectives = !objectivesErr[\s\S]*?!TERMINAL_OBJECTIVE_STATUSES\.includes\(String\(o\.status\)\)/,
      "the os-block filter must consult the shared terminal set",
    );
    // The old, drifting literal must be gone.
    assert.doesNotMatch(
      osBrief,
      /!\["completed",\s*"failed",\s*"cancelled"\]\.includes/,
      "the hand-written blocklist (missing 'achieved') is the defect — it must not return",
    );
  });
});

describe("cross-plane agreement — server, UI, and DB name the same closed set", () => {
  it("server TERMINAL is a superset of the founder-facing UI's closed set", () => {
    // ObjectivesView.jsx's "still open" filter is the source of truth U4
    // cited. Since audit F121 it reads OBJECTIVE_TERMINAL_STATUSES from
    // src/lib/objective-presentation.js, which added the plane's own closed
    // word "completed" on purpose; the pin below records that decision.
    const { from, set: uiClosed } = uiClosedSet(
      "src/components/os/views/ObjectivesView.jsx",
      "const open = list.filter",
    );
    assert.deepEqual(
      [...uiClosed].sort(),
      ["achieved", "cancelled", "completed", "failed"],
      `guard: ObjectivesView closed set changed (${from}) — re-derive the server terminal set on purpose`,
    );
    for (const s of uiClosed) {
      assert.ok(
        TERMINAL.includes(s),
        `UI treats '${s}' as closed (${from}) but the server would count it live`,
      );
    }
  });

  it("server TERMINAL statuses are all admitted by the DB status CHECK", () => {
    const migration = read(
      "migrations/20260821090000_objective_terminal_close.sql",
    );
    const checkVocab = sqlStatusVocab(migration);
    for (const s of TERMINAL) {
      assert.ok(
        checkVocab.includes(s),
        `terminal status '${s}' is not admitted by the objectives_status_check constraint`,
      );
    }
    // And the vocabulary the code carries matches the constraint exactly.
    assert.deepEqual(
      [...VOCAB].sort(),
      [...checkVocab].sort(),
      "code OBJECTIVE_STATUSES and DB CHECK must enumerate the same vocabulary",
    );
  });
});

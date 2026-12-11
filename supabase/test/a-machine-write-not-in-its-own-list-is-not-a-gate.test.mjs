/**
 * A MACHINE WRITE NOT IN ITS OWN LIST IS NOT A GATE.
 *
 * done-when.ts says this about MACHINE_MUTATION_ACTIONS, in the list it is
 * about:
 *
 *     "A mutating action absent from this array is reachable under a user JWT;
 *      that is the shape of hole an-owner-gate-not-in-its-own-list-is-not-a-gate
 *      .test.mjs exists for."
 *
 * It was right, and it had already happened. `scan_result` in
 * `report/index.ts` handles the action by inserting into `company_maps` —
 * a direct table write — under a name `MACHINE_MUTATION_ACTIONS` had never
 * been told. The `forbidUserJwtMachineMutation` belt checks the action against
 * that array; an action absent from it is checked and found absent, so the
 * belt passes it through — a browser session holding an ordinary user JWT
 * reaches a handler that writes to a table on its behalf.
 *
 * THE NAMES ARE THE FIX; THIS TEST IS THE OTHER HALF. A list maintained by
 * hand beside call sites maintained by hand drifts silently and in the
 * dangerous direction — the next action will be added by someone who
 * reasonably assumes the call gates it. So this asserts the property rather
 * than the name: EVERY action in `report/index.ts` that writes directly to a
 * table is in MACHINE_MUTATION_ACTIONS. Add a handler with a direct
 * .insert()/.upsert()/.update() without a line in done-when.ts and this goes
 * red instead of open.
 *
 * DIRECTION MATTERS, and this one is safe: the change only ever DENIES a
 * principal that is not a machine credential. Nothing is widened, no allowlist
 * grows a capability, and no red gate is being talked out of its refusal.
 *
 * ---
 *
 * WHAT MADE THIS STOP BEING A CHECK. Repaired 2026-09-06, alongside the same
 * two holes in its two siblings — this file carried both of them, and a sweep
 * that fixes one read and leaves its sibling directly above it is this
 * repository's most common regression shape.
 *
 * 1. IT READ RAW SOURCE. Both anchors — `action === "…"` and `.insert(` — match
 *    inside a comment as happily as inside code. A comment naming an action
 *    above someone else's write attributes that write to the wrong handler and
 *    lets the real one go unlisted; a comment quoting a deleted `.insert(`
 *    invents a write that is not there. The measured version of this defect
 *    lives in the header of `test/tests-source-block.js`.
 *
 * 2. IT MATCHED LINES. The dispatch guard had to be a single line, and the
 *    write had to be a single line. `report/index.ts` has no multi-line
 *    dispatch today, but its sibling `workspace/index.ts` grew one at :6648
 *    and it was invisible to the equivalent guard for a month — 64 recognised
 *    heads against 81 action names, with the only variable between red and
 *    green being whitespace.
 *
 * So: comments blanked with the string-aware blanker, dispatch heads PARSED
 * (balanced parentheses, whitespace normalised out of the condition, so a
 * wrapped head is the same head), the write searched in the handler's own
 * parsed body rather than attributed to the nearest preceding line, and the
 * head count asserted equal to the distinct action-name count — so a handler
 * this analyzer cannot parse is a named failure, not a silence.
 */
import { it, before } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { blankComments } from "../../test/tests-source-block.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const REPORT = read("functions/report/index.ts");

/** The handler with its comments blanked, byte offsets preserved. */
const CODE = blankComments(REPORT);

/** A direct table write. */
const WRITE = /\.(?:insert|upsert|update)\(/;

/* Read from the module, not from its text, and called in before(), never in
 * the describe body (audit F136, the same shape as the owner-gate suite): a
 * reformatted list made the regex throw there, which on Node 22 exits 0 with
 * every assertion in this file gone. */
const doneWhen = await import(pathToFileURL(join(ROOT, "functions/_shared/done-when.ts")).href);

function machineMutationActions() {
  assert.ok(Array.isArray(doneWhen.MACHINE_MUTATION_ACTIONS), "HARNESS: done-when.ts no longer exports MACHINE_MUTATION_ACTIONS");
  return new Set(doneWhen.MACHINE_MUTATION_ACTIONS);
}

/**
 * The top-level dispatch heads of the report handler, parsed rather than
 * matched against a line.
 *
 * `if (` … balanced `)` … `{`, where the condition, whitespace normalised away,
 * is nothing but a disjunction of `action === "…"`. A head may name several
 * actions (`step || steps`); they share one body, and a write in that body
 * belongs to every one of them.
 *
 * The same parser appears in this file's two siblings. It is duplicated on
 * purpose: importing a `*.test.mjs` runs its suites inside whoever imports it,
 * and none of the three may create a shared module outside its own territory.
 */
const DISPATCH_ONLY = /^action === "[a-z_]+"(?: \|\| action === "[a-z_]+")*$/;

function dispatchHeads(code) {
  const heads = [];
  const opener = /^( *)if \(/gm;
  let m;
  while ((m = opener.exec(code)) !== null) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let close = -1;
    for (let j = open; j < code.length; j += 1) {
      if (code[j] === "(") depth += 1;
      else if (code[j] === ")") {
        depth -= 1;
        if (depth === 0) { close = j; break; }
      }
    }
    if (close < 0) continue;
    const condition = code.slice(open + 1, close).replace(/\s+/g, " ").trim();
    if (!DISPATCH_ONLY.test(condition)) continue;
    if (!/^\s*\{/.test(code.slice(close + 1))) continue;
    heads.push({
      at: m.index,
      indent: m[1].length,
      actions: [...condition.matchAll(/action === "([a-z_]+)"/g)].map((x) => x[1]),
    });
  }
  return heads;
}

const HANDLERS = (() => {
  const heads = dispatchHeads(CODE).filter((h) => h.indent <= 4);
  return heads.map((h, i) => ({
    ...h,
    line: CODE.slice(0, h.at).split("\n").length,
    body: CODE.slice(h.at, i + 1 < heads.length ? heads[i + 1].at : CODE.length),
  }));
})();

const HEAD_ACTIONS = new Set(HANDLERS.flatMap((h) => h.actions));

/**
 * Every action name the source mentions as a request action. The lookbehind
 * keeps `decision.action === "…"` — a field on something the handler computed —
 * out of the count.
 */
const ACTION_NAMES = new Set(
  [...CODE.matchAll(/(?<![.\w])action === "([a-z_]+)"/g)].map((m) => m[1]),
);

/** Every handler whose own body writes directly to a table. */
function reportWriteActions() {
  return HANDLERS.filter((h) => WRITE.test(h.body));
}

describe("every action in report/index.ts that writes to a table is in MACHINE_MUTATION_ACTIONS", () => {
  let machine;
  let sites;
  before(() => {
    machine = machineMutationActions();
    sites = reportWriteActions();
  });

  it("HARNESS — the scan finds the list and the write-action sites", () => {
    assert.ok(machine.size >= 8, `only ${machine.size} machine mutation actions found`);
    assert.ok(sites.length >= 6, `only ${sites.length} write-action sites found`);
    // Anchors: scan_result is the specific hole, learnings is a known write action.
    assert.ok(sites.some((s) => s.actions.includes("scan_result")), "scan_result not found among write-action sites");
    assert.ok(sites.some((s) => s.actions.includes("learnings")), "learnings not found among write-action sites");
  });

  it("comments are blanked, so prose cannot read as code", () => {
    assert.equal(CODE.length, REPORT.length, "offsets shifted — the analyzer would mis-attribute bodies");
    assert.ok(REPORT.includes("Deno.serve"), "this is not the deployed handler");
  });

  /**
   * THE ASSERTION THAT KEEPS AN UNPARSEABLE HANDLER FROM BEING A SILENCE.
   *
   * Every `action === "…"` name in the file must be claimed by a recognised
   * head. A handler written in a shape this parser cannot read would otherwise
   * simply not be enumerated — never checked for a write, never required to be
   * in the list. If this goes red, widen the parser; never shorten the names.
   */
  it("every action name in the source is claimed by a recognised dispatch head", () => {
    const unclaimed = [...ACTION_NAMES].filter((a) => !HEAD_ACTIONS.has(a)).sort();
    assert.deepEqual(
      unclaimed,
      [],
      "these action names exist in the handler but belong to no head this analyzer can parse, "
      + "so their bodies are never checked for a table write",
    );
    assert.equal(
      HEAD_ACTIONS.size,
      ACTION_NAMES.size,
      "the recognised head count and the distinct action-name count have diverged",
    );
  });

  it("THE DEFECT: no write action is absent from MACHINE_MUTATION_ACTIONS", () => {
    const open = sites.flatMap((s) => s.actions
      .filter((a) => !machine.has(a))
      .map((a) => `${a} (index.ts:${s.line})`));
    assert.deepEqual(
      [...new Set(open)],
      [],
      "these handlers write to a table under an action name MACHINE_MUTATION_ACTIONS has never been told, " +
        "so a user JWT can reach them",
    );
  });

  /**
   * HARNESS — a comment naming an action cannot re-attribute a write.
   *
   * The exact shape the line-based scan fell to: prose above a handler that
   * mentions some other action name. Under the old scanner the nearest
   * preceding "guard" became the comment, and the real handler's write went to
   * a name that was already in the list.
   */
  it("HARNESS — prose naming an action cannot steal another handler's write", () => {
    const poisoned = blankComments(
      REPORT.replace(
        '    if (action === "scan_result") {',
        '    // action === "learnings" is the one below, not this\n    if (action === "scan_result") {',
      ),
    );
    const heads = dispatchHeads(poisoned).filter((h) => h.indent <= 4);
    const i = heads.findIndex((h) => h.actions.includes("scan_result"));
    assert.ok(i >= 0, "the comment displaced the handler entirely");
    const body = poisoned.slice(heads[i].at, i + 1 < heads.length ? heads[i + 1].at : poisoned.length);
    assert.ok(
      WRITE.test(body),
      "a comment naming another action moved scan_result's write away from it — the hole is back",
    );
  });

  it("scan_result is in the list — the specific hole this test was written for", () => {
    assert.equal(
      machine.has("scan_result"),
      true,
      "scan_result is absent from MACHINE_MUTATION_ACTIONS and reachable under a user JWT",
    );
  });
});

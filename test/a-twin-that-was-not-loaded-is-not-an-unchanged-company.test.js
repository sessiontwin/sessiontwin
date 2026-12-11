/**
 * THE FOUR STATES OF THE TWIN SCREEN, WHICH ARE NOT TWO.
 *
 * The Twin view answers "what happened while I was away". The failure that
 * matters is not a wrong number — it is a CONFIDENT SILENCE: drawing "nothing
 * has changed" over a read that never happened. A founder checking on them
 * company at 3am cannot tell those apart from the screen, so the code has to.
 *
 *   unknown       we did not look, or the read failed
 *   not_on_plane  the migration has not been pushed — nothing has ever folded
 *   never_folded  the table is there and advance has not written a row
 *   loaded        here is the company
 *
 * §38's own words: Unknown means UNKNOWN. These tests hold each state apart
 * from the others, and hold the three number rules the screen obeys.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const tp = await import(new URL("../src/lib/twin-presentation.js", import.meta.url).href);
const {
  twinSurface, countLine, verifiedLine, inferenceLine, deltaRows, deltaFactLine, DELTA_LABELS,
} = tp;

describe("the four states stay four", () => {
  it("no response at all is UNKNOWN, and says it is not an empty company", () => {
    const s = twinSurface(undefined);
    assert.equal(s.state, "unknown");
    assert.match(s.headline, /Unknown/);
    assert.match(s.detail, /not an empty company/i);
    assert.equal(s.loaded, false);
  });

  it("an unpushed migration is its own state with its own remedy", () => {
    const s = twinSurface({ ok: false, reason: "twin_snapshots_relation_missing" });
    assert.equal(s.state, "not_on_plane");
    assert.match(s.detail, /supabase db push/);
  });

  it("a table with no rows yet is NOT the same as a missing table", () => {
    const s = twinSurface({ ok: true, snapshot: null });
    assert.equal(s.state, "never_folded");
    assert.equal(s.loaded, true, "we DID look, and the answer was 'nothing yet'");
    assert.notEqual(s.state, twinSurface({ ok: false, reason: "twin_snapshots_relation_missing" }).state);
  });

  it("a loaded snapshot names the change number and says what it counts", () => {
    const s = twinSurface({ ok: true, seq: 41, digest: "b".repeat(64), snapshot: { fold_version: "v1" } });
    assert.equal(s.state, "loaded");
    assert.equal(s.seq, 41);
    assert.match(s.headline, /change 41/);
    assert.match(s.detail, /fold of the ledgers/, "41 must not read as '41 cron ticks'");
  });

  it("an ok response carrying no snapshot object is UNKNOWN, not empty", () => {
    assert.equal(twinSurface({ ok: true }).state, "unknown");
  });
});

describe("numbers", () => {
  it("a truncated count reads 'at least N' — a window is never a total", () => {
    assert.equal(countLine(12, true, "missions"), "at least 12 missions");
    assert.equal(countLine(12, false, "missions"), "12 missions");
    assert.equal(countLine(1, false, "missions"), "1 mission");
  });

  it("SINGULARISES PROPERLY — '1 repositorie' shipped to the screen once", () => {
    /* Found by opening the page, not by a test: the first version stripped a
     * trailing "s" and printed "1 repositorie". Every plural this screen
     * actually renders is asserted here. */
    assert.equal(countLine(1, false, "repositories"), "1 repository");
    assert.equal(countLine(2, false, "repositories"), "2 repositories");
    assert.equal(countLine(1, false, "verdicts"), "1 verdict");
    assert.equal(countLine(1, false, "open questions"), "1 open question");
    assert.equal(countLine(1, false, "missions"), "1 mission");
  });

  it("an absent count is Unknown, never 0", () => {
    assert.equal(countLine(null, false, "missions"), "Unknown missions");
    assert.equal(countLine(undefined, false, "missions"), "Unknown missions");
    assert.ok(!countLine(null, false, "missions").includes("0"));
  });

  it("UNMEASURED INFERENCE SAYS SO — it does not report zero calls", () => {
    const line = inferenceLine({ calls: null, input_tokens: null, output_tokens: null });
    assert.match(line, /Not measured/);
    assert.ok(!/\b0 calls\b/.test(line));
  });

  it("measured inference reports tokens and NO dollars — §38.1", () => {
    const line = inferenceLine({ calls: 4, input_tokens: 900, output_tokens: 40 });
    assert.match(line, /4 calls/);
    assert.match(line, /900 in · 40 out/);
    assert.match(line, /cost Not measured/);
    assert.ok(!/\$/.test(line), "no price table exists; a dollar figure here would be invented");
  });

  it("a call count with unmeasured tokens says which half is missing", () => {
    assert.match(inferenceLine({ calls: 2, input_tokens: null, output_tokens: null }), /tokens Not measured/);
  });
});

describe("verified work names its own weaknesses", () => {
  it("says which source gave the department — the two claims are not the same", () => {
    assert.match(
      verifiedLine({ verdict: "PASS", department_id: "engineering", department_source: "agent", evidence_count: 2, head_authenticated: true }),
      /by the employee's department/,
    );
    assert.ok(
      !/by the employee's department/.test(
        verifiedLine({ verdict: "PASS", department_id: "engineering", department_source: "objective", evidence_count: 2, head_authenticated: true }),
      ),
    );
  });

  it("says out loud when the ledger head was not bound", () => {
    assert.match(
      verifiedLine({ verdict: "PASS", department_id: "engineering", evidence_count: 1, head_authenticated: false }),
      /head not authenticated/,
    );
  });

  it("an absent department is Unknown, not blank", () => {
    assert.match(verifiedLine({ verdict: "PASS", evidence_count: 1 }), /department Unknown/);
  });
});

describe("deltas", () => {
  it("not loaded is null and stays null — it never becomes []", () => {
    assert.equal(deltaRows(undefined), null);
    assert.equal(deltaRows(null), null);
    assert.deepEqual(deltaRows([]), []);
  });

  it("every fold delta has a label", async () => {
    const fold = await import(
      new URL("../supabase/functions/_shared/twin-fold.ts", import.meta.url).href
    );
    for (const kind of fold.TWIN_DELTA_KINDS) {
      assert.ok(DELTA_LABELS[kind], `${kind} would render as a raw identifier to the founder`);
    }
  });

  it("AN UNKNOWN WORD RENDERS AS ITSELF, never as a friendly guess", () => {
    const [row] = deltaRows([{ kind: "something_new", subject_id: "x", facts: {} }]);
    assert.equal(row.label, "something_new", "a fold emitting a new delta must be visible, not relabelled");
  });

  it("the fact line carries ids and counts only", () => {
    const [row] = deltaRows([{
      kind: "product_changed", subject_id: "v1",
      facts: { repo: "acme/app", department_id: "engineering", evidence_count: 2, head_authenticated: false },
    }]);
    const line = deltaFactLine(row);
    assert.match(line, /acme\/app/);
    assert.match(line, /2 evidence/);
    assert.match(line, /head not authenticated/);
  });
});

describe("the demo fixture describes the shape the fold really emits", () => {
  /* `dev-client.js` serves a Twin in demo mode so `TwinView`'s LOADED branch
   * can be executed at all — node cannot import a `.jsx`, so every other test
   * here greps the component instead of rendering it, and a runtime error in
   * that branch would be invisible to all of them.
   *
   * That fixture is a HAND COPY of `foldCompany`'s output shape, and a hand
   * copy nothing compares is drift: the day the fold gains or loses a field,
   * the demo keeps describing a company the product no longer produces, and
   * the one place the loaded branch is exercised stops exercising the real
   * thing. So it is compared, key for key, against the real function. */
  it("the fixture's snapshot has exactly the fold's top-level keys", async () => {
    const fold = await import(
      new URL("../supabase/functions/_shared/twin-fold.ts", import.meta.url).href
    );
    const real = fold.foldCompany({});
    const src = readFileSync(join(APP, "src/lib/dev-client.js"), "utf8");
    const block = src.slice(
      src.indexOf('if (action === "twin" || action === "twin_deltas")'),
      src.indexOf('if (action === "os")'),
    );
    assert.ok(block.length > 0, "the fixture block must be findable");
    for (const key of Object.keys(real)) {
      assert.ok(
        new RegExp(`(^|[\\s{])${key}:`, "m").test(block),
        `foldCompany emits '${key}' and the demo fixture does not — the loaded branch is being exercised against a shape the product no longer produces`,
      );
    }
  });

  it("and the fixture reports inference as NULL, never 0", () => {
    const src = readFileSync(join(APP, "src/lib/dev-client.js"), "utf8");
    const block = src.slice(
      src.indexOf('if (action === "twin" || action === "twin_deltas")'),
      src.indexOf('if (action === "os")'),
    );
    assert.match(block, /inference: \{ calls: null, input_tokens: null, output_tokens: null \}/);
    assert.ok(
      !/calls: 0/.test(block),
      "a fixture that shows 0 calls teaches the eye that this screen says that — it never does",
    );
  });

  it("every delta kind the fixture emits is one the fold can emit", async () => {
    const fold = await import(
      new URL("../supabase/functions/_shared/twin-fold.ts", import.meta.url).href
    );
    const src = readFileSync(join(APP, "src/lib/dev-client.js"), "utf8");
    const block = src.slice(
      src.indexOf('if (action === "twin" || action === "twin_deltas")'),
      src.indexOf('if (action === "os")'),
    );
    for (const m of block.matchAll(/kind: i === 0 \? "([a-z_]+)" : "([a-z_]+)"/g)) {
      for (const kind of [m[1], m[2]]) {
        assert.ok(fold.isTwinDeltaKind(kind), `the fixture shows '${kind}', which diffTwin never emits`);
      }
    }
  });
});

describe("the door the user creates a standing rule through", () => {
  /* THE GAP THIS CLOSES. `department_subscription_create` shipped owner-only —
   * correctly, because deciding what may interrupt them is theirs (§19) and a
   * machine credential is refused by design. And NOTHING CALLED IT. The
   * mechanism existed and the user could not reach it: a CLI token is refused, the
   * service-role key is not an accepted product bearer, and there was no
   * screen. A gate with no door is not a safe feature, it is a dead one.
   *
   * The alternative — inserting the row with the service key — was available
   * and is exactly the worker becoming the governor, in the one table whose
   * job is to protect their attention. The door is the honest fix. */
  const src = readFileSync(join(APP, "src/components/os/views/TwinView.jsx"), "utf8");

  it("calls the owner-gated action rather than writing the row some other way", () => {
    assert.match(src, /createDepartmentSubscription\(/);
    assert.match(src, /retireDepartmentSubscription\(/);
    assert.match(src, /listDepartmentSubscriptions\(/);
  });

  it("offers only departments the SERVER said are graded", () => {
    /* Not a hardcoded list. The handler returns `graded_departments` with the
     * listing precisely so the screen cannot offer a department whose work
     * nothing can grade — a second copy here would drift from the grader. */
    assert.match(src, /subs\.graded_departments \|\| \[\]/);
    assert.ok(
      !/"content", "marketing", "sales"/.test(src),
      "the view must not carry its own copy of the graded departments",
    );
  });

  it("sends the one delta that can actually fire, and does not offer a menu of one", () => {
    assert.match(src, /on_delta: "product_changed"/);
  });

  it("shows the SERVER'S refusal verbatim rather than paraphrasing it", () => {
    /* The handler's refusals already name the graded departments and the
     * fifteen verifiers. Rewriting them here would be a second copy of both,
     * drifting, in the message the user reads when something is wrong. */
    assert.match(src, /res\?\.error \|\| res\?\.reason/);
  });

  it("keeps 'not loaded' apart from 'nothing subscribed'", () => {
    assert.match(src, /subs === undefined/);
    assert.match(src, /subs === null/);
    assert.match(src, /activeSubs !== null && activeSubs\.length === 0/);
    assert.match(src, /That is not the same as having no rules/);
  });

  it("says plainly that a rule cannot start work", () => {
    assert.match(src, /It cannot start work/);
    assert.match(src, /creates nothing until you answer it/);
  });

  it("names the substitution tokens as measured ids", () => {
    assert.match(src, /measured ids, never anything a model wrote/);
  });
});

describe("the view itself", () => {
  const src = readFileSync(join(APP, "src/components/os/views/TwinView.jsx"), "utf8");

  it("keeps a failed delta read apart from an empty one", () => {
    assert.match(src, /rows === null/, "the null branch must exist");
    assert.match(src, /not the same as a company that/, "and must say what it means");
  });

  it("renders no dollar figure anywhere", () => {
    assert.ok(!/\$\{?\d/.test(src.replace(/\$\{[^}]*\}/g, "")), "no price is drawn on this screen");
  });

  it("reads its numbers through twin-presentation and computes none itself", () => {
    assert.ok(!/\.length \+/.test(src), "no arithmetic on windowed lists in the view");
    assert.match(src, /countLine\(/);
    assert.match(src, /verifiedLine\(/);
    assert.match(src, /inferenceLine\(/);
  });

  it("is reachable — the section is registered in the shell in all three places", () => {
    const shell = readFileSync(join(APP, "src/pages/OS.runtime.jsx"), "utf8");
    assert.match(shell, /\{ id: "twin", label: "Twin" \}/, "nav item");
    assert.match(shell, /"policies", "twin",/, "RENDERED_SECTIONS");
    assert.match(shell, /section === "twin" &&/, "render branch");
    // VALID_SECTIONS too, or the section is rejected before it can render.
    const valid = shell.slice(shell.indexOf("const VALID_SECTIONS"), shell.indexOf("function normalizeSection"));
    assert.ok(valid.includes('"twin"'), "VALID_SECTIONS — without this the door exists and opens onto nothing");
  });
});

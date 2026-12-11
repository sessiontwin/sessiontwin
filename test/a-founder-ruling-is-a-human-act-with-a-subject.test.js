/**
 * A FOUNDER RULING IS A HUMAN ACT WITH A SUBJECT — AND THE UI MAY NOT LOSE EITHER.
 *
 * `public.founder_rulings` shipped on 2026-08-30
 * (`supabase/migrations/20260830120000_a_model_generated_row_cannot_become_a_founder_ruling.sql`)
 * and held zero rows for four days, because no surface in this product could
 * write one. docs/ACCEPTANCE-23.md row 22 says so in a parenthesis: *(no ruling
 * has ever been made)*.
 *
 * This file guards the browser half now that it exists. The database is still
 * the guard — every CHECK below is enforced in Postgres and would be enforced
 * if this file were deleted. What this file protects is the difference between
 * a founder reading a sentence the user can act on and a founder collecting a 500
 * carrying a constraint name, plus the two properties no CHECK can see:
 *
 *   · THE SUBJECT MUST BE THE ONE THE USER LOOKED AT. A verdicts read that FAILED
 *     is not a mission with no verdict, and filing against the mission because
 *     the verdict could not be read attaches their decision to the wrong row —
 *     permanently, because `founder_rulings_guard` raises on every UPDATE.
 *   · THE REQUEST BODY MUST NOT CARRY `ruled_by`. The migration's own honest-gap
 *     paragraph names a handler that reads it from the body as "a forgery
 *     surface". A browser that offers the field invites the handler to take it.
 *
 * The constants are asserted against the migration TEXT, read at run time, so a
 * later migration that changes the vocabulary fails here instead of silently
 * leaving four buttons writing words the database refuses.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import {
  FOUNDER_RULING_ACTION,
  FOUNDER_RULINGS_LIST_ACTION,
  RULING_WORDS,
  SUBJECT_KINDS,
  REASON_MIN,
  REASON_MAX,
  founderRulingBody,
  overrideAvailable,
  reasonRequired,
  rulingProblem,
  rulingSubject,
  rulingWordsFor,
  submitFounderRuling,
} from "../src/lib/os-api.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));

const MIGRATION = readFileSync(
  join(
    ROOT,
    "supabase/migrations",
    "20260830120000_a_model_generated_row_cannot_become_a_founder_ruling.sql",
  ),
  "utf8",
);

/* ── the vocabulary is the database's, not this app's ───────────────────── */

describe("the words the buttons write are the words the schema admits", () => {
  it("the migration this test grades against is actually the ruling table", () => {
    // Guards the guard: a renamed file would make every match below vacuous.
    assert.match(MIGRATION, /create table if not exists public\.founder_rulings/);
  });

  it("the four ruling words are exactly the CHECK", () => {
    const m = MIGRATION.match(/check \(ruling in \(([^)]*)\)\)/);
    assert.ok(m, "the ruling CHECK was not found — this guard is measuring nothing");
    const fromSql = m[1].split(",").map((s) => s.trim().replace(/^'|'$/g, ""));
    assert.deepEqual([...RULING_WORDS], fromSql);
  });

  it("the five subject kinds are exactly the CHECK", () => {
    const m = MIGRATION.match(/check \(subject_kind in \(([^)]*)\)\)/);
    assert.ok(m, "the subject_kind CHECK was not found");
    const fromSql = m[1].split(",").map((s) => s.trim().replace(/^'|'$/g, ""));
    assert.deepEqual([...SUBJECT_KINDS], fromSql);
  });

  it("the reason bounds are the ones the column enforces", () => {
    const m = MIGRATION.match(/char_length\(reason\) between (\d+) and (\d+)/);
    assert.ok(m, "the reason length CHECK was not found");
    assert.equal(REASON_MIN, Number(m[1]));
    assert.equal(REASON_MAX, Number(m[2]));
  });

  it("a fifth word is refused rather than interpreted", () => {
    const subject = rulingSubject({ missionId: "m-1" });
    assert.ok(rulingProblem({ subject, ruling: "approved" }));
    assert.ok(rulingProblem({ subject, ruling: "ACCEPTED" }));
    assert.equal(rulingProblem({ subject, ruling: "accepted" }), null);
  });
});

/* ── which row their decision attaches to ─────────────────────────────────── */

describe("the subject is the row the user was actually shown", () => {
  it("a readable verdict makes the verdict the subject", () => {
    assert.deepEqual(
      rulingSubject({ missionId: "m-1", verdictId: "v-9", verdictReadable: true }),
      { subject_kind: "verdict", subject_verdict_id: "v-9" },
    );
  });

  it("no verdict row makes the mission the subject — absence is the measurement", () => {
    assert.deepEqual(
      rulingSubject({ missionId: "m-1", verdictId: null, verdictReadable: true }),
      { subject_kind: "mission", subject_mission_id: "m-1" },
    );
  });

  it("a FAILED verdicts read yields no subject at all, which is the whole point", () => {
    // Not "the mission" — that would file their permanent decision against a row
    // the user never chose, because this browser could not see the one the user did.
    assert.equal(
      rulingSubject({ missionId: "m-1", verdictId: null, verdictReadable: false }),
      null,
    );
    assert.equal(
      rulingSubject({ missionId: "m-1", verdictId: "v-9", verdictReadable: false }),
      null,
    );
  });

  it("no mission and no verdict is no subject, never an empty string id", () => {
    assert.equal(rulingSubject({ missionId: "", verdictId: "  " }), null);
    assert.equal(rulingSubject({}), null);
  });

  it("with no subject there is nothing to rule on, in words", () => {
    const why = rulingProblem({ subject: null, ruling: "accepted" });
    assert.match(String(why), /nothing here to rule on/i);
  });
});

/* ── the two constraints the four buttons could otherwise violate ───────── */

describe("override belongs to a verdict, and disagreement carries a reason", () => {
  const onVerdict = rulingSubject({ missionId: "m-1", verdictId: "v-9" });
  const onMission = rulingSubject({ missionId: "m-1" });

  it("the migration is the source of both rules", () => {
    assert.match(
      MIGRATION,
      /check \(ruling <> 'overridden' or subject_kind = 'verdict'\)/,
    );
    assert.match(
      MIGRATION,
      /check \(ruling not in \('overridden', 'rejected'\) or reason is not null\)/,
    );
  });

  it("override is offered on a verdict and withheld on a mission", () => {
    assert.equal(overrideAvailable(onVerdict), true);
    assert.equal(overrideAvailable(onMission), false);
    assert.deepEqual(rulingWordsFor(onVerdict), [
      "accepted", "edited", "overridden", "rejected",
    ]);
    assert.deepEqual(rulingWordsFor(onMission), ["accepted", "edited", "rejected"]);
    assert.deepEqual(rulingWordsFor(null), []);
  });

  it("overriding a mission is refused with the word that does apply", () => {
    const why = rulingProblem({
      subject: onMission,
      ruling: "overridden",
      reason: "The grade was wrong about the failing test.",
    });
    assert.match(String(why), /no verdict to reverse/i);
    assert.match(String(why), /reject/i);
  });

  it("overridden and rejected are the two words that need a sentence", () => {
    assert.equal(reasonRequired("overridden"), true);
    assert.equal(reasonRequired("rejected"), true);
    assert.equal(reasonRequired("accepted"), false);
    assert.equal(reasonRequired("edited"), false);
  });

  it("a reasonless reject is refused in the browser, not at the database", () => {
    assert.match(
      String(rulingProblem({ subject: onMission, ruling: "rejected" })),
      /say why/i,
    );
    assert.equal(
      rulingProblem({
        subject: onMission,
        ruling: "rejected",
        reason: "It edited a file the goal never named.",
      }),
      null,
    );
  });

  it("accept and edit file with no reason at all", () => {
    assert.equal(rulingProblem({ subject: onMission, ruling: "accepted" }), null);
    assert.equal(rulingProblem({ subject: onVerdict, ruling: "edited" }), null);
  });

  it("a reason shorter or longer than the column takes is caught here first", () => {
    assert.ok(rulingProblem({ subject: onMission, ruling: "rejected", reason: "bad" }));
    assert.ok(
      rulingProblem({
        subject: onMission,
        ruling: "accepted",
        reason: "x".repeat(REASON_MAX + 1),
      }),
    );
    assert.equal(
      rulingProblem({
        subject: onMission,
        ruling: "accepted",
        reason: "x".repeat(REASON_MAX),
      }),
      null,
    );
  });
});

/* ── the bytes on the wire ──────────────────────────────────────────────── */

describe("the request body is the migration's own column names", () => {
  const onVerdict = rulingSubject({ missionId: "m-1", verdictId: "v-9" });
  const onMission = rulingSubject({ missionId: "m-1" });

  it("a verdict ruling names only the verdict column", () => {
    const body = founderRulingBody({
      workspaceId: "ws-1",
      subject: onVerdict,
      ruling: "overridden",
      reason: "  It passed on a ledger that cites nothing.  ",
    });
    assert.deepEqual(body, {
      action: FOUNDER_RULING_ACTION,
      workspace_id: "ws-1",
      subject_kind: "verdict",
      subject_verdict_id: "v-9",
      ruling: "overridden",
      reason: "It passed on a ledger that cites nothing.",
    });
  });

  it("a mission ruling names only the mission column", () => {
    assert.deepEqual(
      founderRulingBody({ workspaceId: "ws-1", subject: onMission, ruling: "accepted" }),
      {
        action: FOUNDER_RULING_ACTION,
        workspace_id: "ws-1",
        subject_kind: "mission",
        subject_mission_id: "m-1",
        ruling: "accepted",
      },
    );
  });

  it("`founder_rulings_one_subject` is satisfied by OMISSION, never by nulls", () => {
    // The constraint requires the other kinds' columns to be NULL. An omitted
    // key lands as NULL too — and cannot be mistaken by a handler for a value
    // the founder chose.
    const body = founderRulingBody({ workspaceId: "ws-1", subject: onMission, ruling: "accepted" });
    for (const k of [
      "subject_verdict_id",
      "subject_learning_id",
      "subject_skill_id",
      "subject_skill_version",
      "subject_path",
      "subject_digest",
      "mission_id",
    ]) {
      assert.ok(!(k in body), `${k} must not be on the wire for a mission ruling`);
    }
  });

  it("`ruled_by` is never sent — the migration calls that a forgery surface", () => {
    assert.match(MIGRATION, /request body is a forgery surface/);
    for (const subject of [onVerdict, onMission]) {
      for (const ruling of RULING_WORDS) {
        const body = founderRulingBody({
          workspaceId: "ws-1",
          subject,
          ruling,
          reason: "A sentence long enough to be a reason.",
        });
        assert.ok(!("ruled_by" in body), "ruled_by must never leave the browser");
      }
    }
  });

  it("`standing` is never sent — it is an allow-list of one with a default", () => {
    assert.match(MIGRATION, /founder_rulings_standing_is_ruled check \(standing = 'ruled'\)/);
    const body = founderRulingBody({ workspaceId: "ws-1", subject: onMission, ruling: "accepted" });
    assert.ok(!("standing" in body));
  });

  it("`delta` is never sent — a difference nobody measured is UNKNOWN, not zero", () => {
    assert.match(MIGRATION, /check \(delta is null or ruling = 'edited'\)/);
    const body = founderRulingBody({ workspaceId: "ws-1", subject: onMission, ruling: "edited" });
    assert.ok(!("delta" in body), "the browser has neither side of the diff to measure");
  });

  it("an empty reason is omitted rather than sent as an empty string", () => {
    const body = founderRulingBody({
      workspaceId: "ws-1", subject: onMission, ruling: "accepted", reason: "   ",
    });
    assert.ok(!("reason" in body));
  });
});

/* ── the call ───────────────────────────────────────────────────────────── */

describe("submitFounderRuling posts to workspace with the founder_ruling action", () => {
  function fakeClient(impl) {
    const calls = [];
    return {
      calls,
      platform: "supabase",
      functions: {
        async invoke(name, data) {
          calls.push({ name, data });
          return impl ? impl(name, data) : { data: { ok: true } };
        },
      },
    };
  }

  it("the action name is founder_ruling — a workspace action, not a dedicated endpoint", () => {
    assert.equal(FOUNDER_RULING_ACTION, "founder_ruling");
    assert.equal(FOUNDER_RULINGS_LIST_ACTION, "founder_rulings");
  });

  it("one POST, to workspace, with the founder_ruling action as the discriminator", async () => {
    const client = fakeClient();
    const res = await submitFounderRuling(client, {
      workspaceId: "ws-1",
      subject: rulingSubject({ missionId: "m-1", verdictId: "v-9" }),
      ruling: "accepted",
    });
    assert.equal(client.calls.length, 1);
    assert.equal(client.calls[0].name, "workspace");
    assert.deepEqual(client.calls[0].data, {
      action: FOUNDER_RULING_ACTION,
      workspace_id: "ws-1",
      subject_kind: "verdict",
      subject_verdict_id: "v-9",
      ruling: "accepted",
    });
    assert.equal(client.calls[0].data.action, "founder_ruling");
    assert.equal(res.ok, true);
    assert.equal(res.ruling, "accepted");
  });

  it("a row the database would refuse never reaches the wire", async () => {
    const client = fakeClient();
    const res = await submitFounderRuling(client, {
      workspaceId: "ws-1",
      subject: rulingSubject({ missionId: "m-1" }),
      ruling: "overridden",
      reason: "The verdict was wrong about the failing test.",
    });
    assert.equal(client.calls.length, 0, "the browser must refuse before the round trip");
    assert.match(res.error, /no verdict to reverse/i);
  });

  it("the handler's own sentence is what comes back, never a cheerier one", async () => {
    const client = fakeClient(() => {
      const err = new Error("boom");
      err.response = { data: { error: "founder_rulings.ruled_by must be a human account" } };
      throw err;
    });
    const res = await submitFounderRuling(client, {
      workspaceId: "ws-1",
      subject: rulingSubject({ missionId: "m-1" }),
      ruling: "accepted",
    });
    assert.match(res.error, /must be a human account/);
    assert.ok(!res.ok);
  });

  it("a 200 carrying `{ error }` is a failure, not a success", async () => {
    const client = fakeClient(() => ({ data: { error: "no workspace for this session" } }));
    const res = await submitFounderRuling(client, {
      workspaceId: "ws-1",
      subject: rulingSubject({ missionId: "m-1" }),
      ruling: "accepted",
    });
    assert.equal(res.ok, undefined);
    assert.match(res.error, /no workspace/);
  });
});

/* ── what the founder actually sees ─────────────────────────────────────── */

/**
 * IT RENDERS, on the same recipe as
 * `test/the-headcount-agrees-with-its-noun.test.js`: a grep over the source
 * cannot tell a button that is drawn from a button that is behind a condition
 * that is never true. Relative specifiers are rewritten to absolute file URLs
 * so the transformed module can be imported from a data: URL.
 */
const PANEL = join(ROOT, "src/components/os/FounderRulingPanel.jsx");

async function renderPanel(props) {
  const { transformWithOxc } = await import("vite");
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  const source = readFileSync(PANEL, "utf8");
  const out = await transformWithOxc(source, "FounderRulingPanel.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(PANEL);
  const code = out.code.replace(/from\s+"([^"]+)"/g, (whole, spec) => {
    if (spec.startsWith(".")) return `from "${pathToFileURL(join(dir, spec)).href}"`;
    return `from "${pathToFileURL(require.resolve(spec)).href}"`;
  });
  const mod = await import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  );
  /* `createElement`, not `mod.default(props)`: this component holds state, and
   * a bare call runs the hook outside a renderer where the dispatcher is null. */
  return renderToStaticMarkup(createElement(mod.default, props));
}

describe("the panel a founder reads on a mission page", () => {
  it("a verdict the user can see gets all four buttons", async () => {
    const html = await renderPanel({
      client: {}, workspaceId: "ws-1", missionId: "m-1", verdictId: "v-9",
      verdictReadable: true,
    });
    for (const word of RULING_WORDS) {
      assert.match(html, new RegExp(`data-ruling="${word}"`), `${word} button missing`);
    }
    assert.match(html, /Accept</);
    assert.match(html, /Override</);
  });

  it("a mission with no verdict loses Override and is told why", async () => {
    const html = await renderPanel({
      client: {}, workspaceId: "ws-1", missionId: "m-1", verdictId: null,
      verdictReadable: true,
    });
    assert.doesNotMatch(html, /data-ruling="overridden"/);
    assert.match(html, /data-ruling="rejected"/);
    assert.match(html, /Override is not offered here/);
    assert.match(html, /no verdict on record/);
  });

  it("a verdicts read that failed offers no button at all", async () => {
    const html = await renderPanel({
      client: {}, workspaceId: "ws-1", missionId: "m-1", verdictId: null,
      verdictReadable: false,
    });
    assert.doesNotMatch(html, /data-ruling=/);
    assert.doesNotMatch(html, /data-file-ruling/);
    assert.match(html, /unknown/i);
    assert.match(html, /cannot be edited/i);
  });

  it("it never says a ruling improved anything, because nothing measured that", async () => {
    const html = await renderPanel({
      client: {}, workspaceId: "ws-1", missionId: "m-1", verdictId: "v-9",
      verdictReadable: true,
    });
    assert.doesNotMatch(html, /will improve|gets better|improves the employee/i);
    // And it does not draw an empty history it never read.
    assert.match(html, /not listed/);
  });
});

/* ── the wiring, which a unit test cannot see ───────────────────────────── */

describe("the panel is mounted where the evidence is", () => {
  const view = readFileSync(
    join(ROOT, "src/components/os/views/MissionDetailView.jsx"),
    "utf8",
  );

  it("MissionDetailView renders it", () => {
    assert.match(view, /import FounderRulingPanel from "\.\.\/FounderRulingPanel\.jsx"/);
    assert.match(view, /<FounderRulingPanel/);
  });

  it("it sits below Verdict evidence and above the Technical record", () => {
    /* The rendered anchors, not the prose: this file's own comments mention
     * both headings, and a bare indexOf would measure a comment. */
    const evidenceAt = view.indexOf('<h2 className="section-title">Verdict evidence</h2>');
    const panelAt = view.indexOf("<FounderRulingPanel");
    const technicalAt = view.indexOf("<summary>Technical record</summary>");
    assert.ok(evidenceAt > 0 && panelAt > 0 && technicalAt > 0);
    assert.ok(evidenceAt < panelAt, "the user must read the evidence before the user rules on it");
    assert.ok(panelAt < technicalAt, "the one human act on this page is not folded into a <details>");
  });

  it("the read-failed distinction is handed on, not flattened", () => {
    assert.match(view, /verdictReadable=\{answered && !vUnreadable\}/);
    assert.match(view, /verdictId=\{vRow\?\.id \|\| null\}/);
  });
});

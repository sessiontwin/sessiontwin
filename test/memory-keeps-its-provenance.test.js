/**
 * THE-COMPANY.md §22 — "Memory must retain provenance. Generated text does not
 * automatically become company truth."
 *
 * WHAT THE UI AUDIT FOUND (2026-08-11), both halves in one screen:
 *
 * 1. Company Memory rendered a title, a quote and a chip. No date, no actor, no
 *    id. A founder could not tell whether a precedent was earned this week or
 *    last quarter, by them or by a teammate, from which decision — so every row
 *    was a sentence the company asserted about itself with nothing behind it.
 *
 * 2. The row's own title was the Twin's MATCHING KEY, printed verbatim:
 *
 *        Pattern emerging: renew eu waiver and approve production deploy v2.<n>? (~$40k arr)
 *
 *    `<n>` is matcher syntax — and it is not even the number it replaced, since
 *    `patternOf`'s word boundary bites at the dot and "v2.4" loses the "4" and
 *    keeps the "v2". "EU" and "ARR" came back lowercased because a key that has
 *    to fold case was handed to a reader who needs it.
 *
 * Both are asserted here against the REAL producers — `twin.js`, the real
 * `buildOrganizationMemory`, and the real display gate — because the leak was
 * born at the normaliser and merely arrived at the view. A test that pinned the
 * view would have passed against every other consumer of the same title
 * (`company-brain.js` folds it into a belief; `answerFounderQuery` prints it).
 *
 * Rule 4 — a distinguishing observable, and a control that fails without the
 * fix — is kept at the bottom of each section rather than assumed.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { patternOf, patternLabel, PATTERN_TOKENS, twinProfile } from "../base44/shared/twin.js";
import { buildOrganizationMemory, memoryProvenance } from "../base44/shared/os-brief.js";
import { memoryProvenanceLine, UNKNOWN } from "../src/lib/honest-display.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/* ── the corpus ───────────────────────────────────────────────────────────────
 *
 * Real questions, each one either a string this product actually generates or
 * the exact string the audit reported. Not invented for the test: the file and
 * line each came from is written beside it, so a reader can check that the
 * corpus is the product's and not the test author's.
 */
const REAL_QUESTIONS = [
  // The audit's own finding, verbatim — the case the fix exists for.
  "Renew EU waiver and approve production deploy v2.4? (~$40k ARR)",
  // test/harness/run.js:102 — the question the end-to-end worker actually asks.
  "Delete 183 generated files under src/gen?",
  // test/os-brief.test.js fixtures — a payment gate and an operational ask.
  "Approve payment up to $500 for production deploy?",
  "Approve staging deploy?",
  // base44/shared/super-agent.js:998 — a Super Agent's recovery escalation.
  'Step 1 of "Ship it" failed 2 times. Last error: exit 0. '
    + "Approve to try again with a fresh recovery budget, or deny to stop this objective.",
  // base44/shared/super-agent.js:807 — an objective with no definition of done.
  'Objective "Cut onboarding time in half" has no definition of success. What would make this done?',
  // base44/shared/super-agent.js:934 — an unverified close.
  "Mission m-3f9 closed as completed but produced no independent verdict. ",
  // A commit hash, a quoted string and a path — the other three tokens.
  "Deploy commit 9f3c1ab2f to production?",
  'Rename "legacy_users" to "users_v2"?',
  "Delete everything under src/gen/tmp?",
  // A founder may type the token themselves. It must not come back out looking
  // like the product's own vocabulary.
  "Why does the report say <n> instead of a number?",
];

/** Does a founder-facing string carry matcher syntax? */
const leakedToken = (text) => PATTERN_TOKENS.find((t) => String(text).includes(t)) || null;

/* ── the answered-approval fixture ───────────────────────────────────────────
 *
 * A row that carries everything, so "provenance renders" and "provenance is
 * UNKNOWN" are two states of the same builder rather than two fixtures that can
 * drift apart.
 */
const ANSWERED_AT = "2026-08-04T09:15:00.000Z";
const approval = (n, over = {}) => ({
  id: `ap-${n}`,
  mission_id: `m-${n}`,
  owner_email: "founder@example.com",
  question: `Delete ${n * 7} generated files under src/gen?`,
  answered: true,
  answered_by: "human",
  answered_by_email: "teammate@example.com",
  answered_at: new Date(Date.parse(ANSWERED_AT) + n * 60_000).toISOString(),
  answer: "approve",
  ...over,
});

/** Every string on a memory row that a founder reads. */
const founderFacing = (row) => [row.title, row.description, row.stat].filter(Boolean);

describe("§22 every memory row can say where it came from", () => {
  const sourced = [1, 2, 3].map((n) => approval(n));

  it("a row built from complete approvals names all three, and invents none of them", () => {
    const rows = buildOrganizationMemory(sourced, []);
    assert.ok(rows.length >= 2, `expected a rollup and a precedent, got ${rows.length}`);

    const ids = new Set(sourced.map((a) => a.id));
    const times = new Set(sourced.map((a) => a.answered_at));

    for (const row of rows) {
      const shown = memoryProvenanceLine(row);
      assert.equal(shown.complete, true, `${row.title} → ${shown.text}`);

      // Not merely "not UNKNOWN" — the value has to BE one of the input rows.
      // A formatter that returned today's date would pass the first check.
      assert.ok(times.has(row.provenance.formed_at), `formed_at ${row.provenance.formed_at} is not any row's answered_at`);
      assert.equal(row.provenance.decided_by, "teammate@example.com");
      assert.ok(ids.has(row.provenance.source_id), `source_id ${row.provenance.source_id} is not a real Approval id`);
      assert.equal(row.provenance.source_type, "approval");
      assert.match(shown.text, /^Formed \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC · decided by \S+ · from approval ap-\d$/);
    }
  });

  it("provenance points at the LAST decision, because a precedent is a live thing", () => {
    // The distinguishing observable: reorder the same three rows. A builder
    // that took `list[0]` would answer differently for the two orders.
    const forwards = buildOrganizationMemory(sourced, []);
    const backwards = buildOrganizationMemory([...sourced].reverse(), []);
    const newest = sourced[2].answered_at;

    for (const rows of [forwards, backwards]) {
      for (const row of rows) assert.equal(row.provenance.formed_at, newest, JSON.stringify(row.provenance));
    }
  });

  it("a historical row says UNKNOWN in each slot it cannot fill — never a blank", () => {
    // Every Approval answered before `answered_by_email` existed. The question
    // and the answer are real; the actor is not recorded, and no substitute for
    // it exists on the row.
    const legacy = [1, 2, 3].map((n) => approval(n, {
      answered_by_email: undefined,
      answered_at: undefined,
      id: undefined,
    }));
    const rows = buildOrganizationMemory(legacy, []);
    assert.ok(rows.length >= 2);

    for (const row of rows) {
      const shown = memoryProvenanceLine(row);
      assert.equal(shown.complete, false);
      for (const part of [shown.formed, shown.decidedBy, shown.source]) {
        assert.equal(part, UNKNOWN, shown.text);
      }
      // The three ways a "blank" sneaks back in.
      for (const bad of ["", "null", "undefined", "—", "N/A"]) {
        assert.equal(shown.text.includes(`· ${bad} ·`), false, `${bad} rendered as a value: ${shown.text}`);
      }
    }
  });

  it("the mission owner is NOT promoted into the decider slot", () => {
    // The guess this section exists to refuse. `owner_email` is on every row,
    // it is a real address, and it is a plausible answer — and in a shared
    // workspace any member may answer, so it is the WRONG one. §38: a plausible
    // name where the truth is unknown is the fabrication, not the fix.
    const legacy = [1, 2, 3].map((n) => approval(n, { answered_by_email: undefined }));
    for (const row of buildOrganizationMemory(legacy, [])) {
      assert.equal(row.provenance.decided_by, null, JSON.stringify(row.provenance));
      assert.equal(memoryProvenanceLine(row).decidedBy, UNKNOWN);
      assert.equal(memoryProvenanceLine(row).text.includes("founder@example.com"), false);
    }
  });

  it("a verified outcome cites the manager that owns it and the verdict that proved it", () => {
    const objective = {
      id: "o-1",
      statement: "Cut onboarding time in half",
      status: "achieved",
      owner_super_agent: "super-agent://engineering",
      closed_at: "2026-08-06T11:00:00.000Z",
      evidence: [{ type: "verdict", id: "v-77", mission_id: "m-77", observed_at: "2026-08-06T10:59:00.000Z" }],
    };
    const row = buildOrganizationMemory(sourced, [objective]).find((m) => m.type === "Outcome verified");
    assert.ok(row, "the verified outcome did not become memory");
    assert.deepEqual(row.provenance, {
      formed_at: "2026-08-06T11:00:00.000Z",
      formed_at_source: "Objective.closed_at",
      decided_by: "super-agent://engineering",
      decided_by_source: "Objective.owner_super_agent",
      source_type: "verdict",
      source_id: "v-77",
      mission_id: "m-77",
    });
    assert.equal(memoryProvenanceLine(row).complete, true);

    // An objective with no manager reads UNKNOWN rather than borrowing the
    // founder who stated it — the user directed the outcome, the user did not verify it.
    const unmanaged = buildOrganizationMemory(sourced, [{
      ...objective, owner_super_agent: undefined, created_by: "founder@example.com",
    }]).find((m) => m.type === "Outcome verified");
    assert.equal(unmanaged.provenance.decided_by, null);
    assert.equal(memoryProvenanceLine(unmanaged).decidedBy, UNKNOWN);
    assert.equal(memoryProvenanceLine(unmanaged).text.includes("founder@example.com"), false);
  });

  it("no row on the screen can be missing provenance at all", () => {
    // Exhaustive over every shape `buildOrganizationMemory` emits: the rollup,
    // a confident precedent, a split one, a forming one, a verified outcome.
    const split = [
      ...[1, 2].map((n) => approval(n)),
      ...[3, 4].map((n) => approval(n, { answer: "deny" })),
    ];
    const all = buildOrganizationMemory(
      [...split, approval(9, { question: "Approve staging deploy?" })],
      [{
        id: "o-2", statement: "Ship it", status: "achieved",
        owner_super_agent: "super-agent://engineering", closed_at: ANSWERED_AT,
        evidence: [{ type: "verdict", id: "v-1", mission_id: "m-1" }],
      }],
    );
    assert.ok(new Set(all.map((m) => m.type)).size >= 3, JSON.stringify(all.map((m) => m.type)));

    for (const row of all) {
      assert.equal(typeof row.provenance, "object", `${row.type} has no provenance`);
      assert.notEqual(row.provenance, null);
      const line = memoryProvenanceLine(row);
      for (const part of [line.formed, line.decidedBy, line.source]) {
        assert.ok(typeof part === "string" && part.length > 0, `${row.type}: ${line.text}`);
      }
    }
  });

  it("a source is named if and only if the value it describes exists", () => {
    // A `_source` beside a null value is a citation for nothing; a value with
    // no `_source` is the fabrication `honest-display.js` was written against.
    const cases = [
      {},
      { formed_at: "2026-08-04T09:15:00.000Z" },
      { formed_at: "  ", formed_at_field: "Approval.answered_at" },
      { decided_by: "a@b.c", decided_by_field: "Approval.answered_by_email" },
      { decided_by_field: "Approval.answered_by_email" },
      { source_type: "approval" },
      { source_id: "ap-1", source_type: "approval" },
    ];
    for (const fields of cases) {
      const p = memoryProvenance(fields);
      assert.equal(Boolean(p.formed_at_source), Boolean(p.formed_at), JSON.stringify(fields));
      assert.equal(Boolean(p.decided_by_source), Boolean(p.decided_by), JSON.stringify(fields));
      assert.equal(Boolean(p.source_type), Boolean(p.source_id), JSON.stringify(fields));
    }
  });

  it("the control — the row the audit found still fails this test", () => {
    // Without it every assertion above would also hold against a `provenance`
    // that was always fully populated with the string "UNKNOWN", or against a
    // test that never looked. This is the pre-fix row, verbatim.
    const before = { type: "Precedent forming", title: "Pattern emerging: …", stat: "3 precedents" };
    const shown = memoryProvenanceLine(before);
    assert.equal(shown.complete, false);
    assert.equal(shown.formed, UNKNOWN);
    assert.equal(shown.decidedBy, UNKNOWN);
    assert.equal(shown.source, UNKNOWN);
  });

  it("the Memory screen reads provenance through the display gate, not by hand", () => {
    // The producer can only send a fact or a null. Turning null into a WORD is
    // `memoryProvenanceLine`'s job, and a view that reached into
    // `m.provenance` itself would render an empty slot again.
    const view = readFileSync(join(ROOT, "src/components/os/views/MemoryView.jsx"), "utf8");
    assert.match(view, /import \{ memoryProvenanceLine \} from/);
    assert.match(view, /memoryProvenanceLine\(m\)/);
    assert.doesNotMatch(view, /m\.provenance/);
  });

  it("the legacy OrgMemory surface is deleted, and the gate now binds every component", () => {
    // Was: the same three assertions above, aimed at
    // `src/components/os/OrgMemory.jsx` — a 49-line legacy memory screen that
    // OS.runtime never mounted and no module in src/ imported. Deleted
    // 2026-09-18. Rather than drop the guard with the file, the guard is
    // widened from that one orphan to the whole component tree: no component
    // may read `m.provenance` by hand, and any component that renders memory
    // provenance must go through `memoryProvenanceLine`. That covers the file
    // that is gone, the file that is canonical, and the next one somebody adds.
    assert.equal(
      existsSync(join(ROOT, "src/components/os/OrgMemory.jsx")),
      false,
      "OrgMemory.jsx is back — MemoryView is the only memory surface",
    );
    const components = [];
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith(".jsx")) components.push(p);
      }
    };
    walk(join(ROOT, "src/components"));
    assert.ok(components.length > 0, "component scan found nothing — the walk is broken");
    let gated = 0;
    for (const f of components) {
      const src = readFileSync(f, "utf8");
      const rel = f.slice(ROOT.length + 1);
      assert.doesNotMatch(src, /m\.provenance/, `${rel} reads provenance by hand`);
      if (/memoryProvenanceLine/.test(src)) {
        assert.match(src, /import \{[^}]*memoryProvenanceLine/, rel);
        gated += 1;
      }
    }
    assert.ok(gated >= 1, "no component gates memory provenance at all — MemoryView lost its gate");
  });
});

/* ── the token leak ───────────────────────────────────────────────────────── */

describe("§38 no matcher token reaches a founder-facing string", () => {
  it("reproduces the exact string the audit reported", () => {
    // The finding, not a paraphrase of it. If `patternOf` ever stops producing
    // this, the rest of this section is testing a defect nobody has.
    const asked = "Renew EU waiver and approve production deploy v2.4? (~$40k ARR)";
    const oldTitle = `Pattern emerging: ${patternOf(asked).slice(0, 80)}`;
    assert.equal(
      oldTitle,
      "Pattern emerging: renew eu waiver and approve production deploy v2.<n>? (~$40k arr)",
    );
    assert.equal(leakedToken(oldTitle), "<n>");
  });

  it("the label carries no token, over the whole corpus", () => {
    assert.ok(REAL_QUESTIONS.length >= 10, "the corpus shrank");
    for (const q of REAL_QUESTIONS) {
      const leaked = leakedToken(patternLabel(q));
      assert.equal(leaked, null, `${leaked} survived into: ${patternLabel(q)}`);
    }
  });

  it("every token in the vocabulary is exercised, and every one of them is stripped", () => {
    // Exhaustive over PATTERN_TOKENS rather than over `<n>`, so a token added
    // to `patternOf` tomorrow is covered by this test today. Each is reached
    // two ways: produced by the matcher, and typed by a human.
    const produces = {
      "<n>": "Delete 183 files?",
      "<hash>": "Deploy commit 9f3c1ab2f?",
      "<str>": 'Rename "legacy_users"?',
      "<path>": "Delete everything under src/gen?",
    };
    for (const token of PATTERN_TOKENS) {
      const question = produces[token];
      assert.ok(question, `PATTERN_TOKENS grew ${token} with no case for it`);
      assert.ok(patternOf(question).includes(token), `${question} no longer produces ${token}`);
      assert.equal(leakedToken(patternLabel(question)), null);
      assert.equal(leakedToken(patternLabel(`Why does this say ${token}?`)), null);
    }
  });

  it("case survives — EU is EU and ARR is ARR", () => {
    const label = patternLabel("Renew EU waiver and approve production deploy v2.4? (~$40k ARR)");
    assert.match(label, /\bEU\b/);
    assert.match(label, /\bARR\b/);
    assert.match(label, /^Renew /);
    // And the version is named as a version rather than half-eaten: the old key
    // kept "v2" and dropped the "4".
    assert.equal(label.includes("v2"), false, label);
    assert.match(label, /some version/);
  });

  it("no founder-facing string on any memory row carries a token", () => {
    // End to end, through the real producer, over the whole corpus — because
    // the title is not the only string built from the fold.
    const rows = buildOrganizationMemory(
      REAL_QUESTIONS.map((question, i) => approval(i + 1, { question })),
      [],
    );
    assert.ok(rows.length > 1);
    for (const row of rows) {
      for (const text of founderFacing(row)) {
        const leaked = leakedToken(text);
        assert.equal(leaked, null, `${leaked} in ${row.type}: ${text}`);
      }
    }
  });

  it("the key itself is untouched — the fold still folds", () => {
    // The fix must not be "stop lowercasing", which would split every precedent
    // whose question was capitalised differently the second time.
    assert.equal(patternOf("Delete 183 files under src/gen?"), patternOf("delete 12 files under lib/build?"));
    assert.equal(patternOf("Delete 183 files?").includes("<n>"), true);

    const history = [1, 2, 3].map((n) => approval(n, { question: `Delete ${n} files under src/gen?` }));
    const profile = twinProfile(history);
    assert.equal(profile.length, 1, "the label leaked into the matching key and split the precedent");
    assert.equal(profile[0].confident, true);
  });

  it("the control — the guard fires on the pre-fix title and on nothing honest", () => {
    // Ran, and it fails: this is the title `buildOrganizationMemory` used to
    // build. Without this case the corpus sweep above would pass against a
    // `leakedToken` that always returned null.
    const asked = "Renew EU waiver and approve production deploy v2.4? (~$40k ARR)";
    assert.equal(leakedToken(`Pattern emerging: ${patternOf(asked).slice(0, 80)}`), "<n>");
    assert.equal(leakedToken(`Pattern emerging: ${patternLabel(asked).slice(0, 80)}`), null);

    for (const honest of REAL_QUESTIONS.map(patternLabel)) {
      assert.equal(leakedToken(honest), null);
    }
    // …and it does not fire on prose that merely contains an angle bracket.
    assert.equal(leakedToken("Deploy if latency < 200ms and errors > 0?"), null);
  });
});

/* ── the field that makes the actor knowable at all ─────────────────────────── */

describe("the decider is recorded once, and does not ride out on a public exhibit", () => {
  const answerFn = readFileSync(join(ROOT, "base44/functions/answer/entry.js"), "utf8");
  const publishFn = readFileSync(join(ROOT, "base44/functions/publish/entry.js"), "utf8");
  const schema = JSON.parse(readFileSync(join(ROOT, "base44/entities/Approval.json"), "utf8"));

  it("answering names the caller the authorisation check already identified", () => {
    // Not the mission owner, and not a value from the request body — either
    // would let the row claim a decider nobody verified.
    assert.match(answerFn, /answered_by_email:\s*user\.email,/);
    assert.equal(answerFn.includes("answered_by_email: approval.owner_email"), false);
    assert.ok(schema.properties.answered_by_email, "Approval cannot store the answerer");
  });

  it("publishing redacts it, and unpublishing restores it", () => {
    // Approval is in PUBLISHABLE, so a published mission is world-readable —
    // and row rules cannot withhold one field. The address is swapped for the
    // exhibit owner and parked, exactly as `owner_email` already is.
    assert.match(publishFn, /patch\.original_answered_by_email = answerer;/);
    assert.match(publishFn, /patch\.answered_by_email = EXHIBIT_OWNER;/);
    assert.match(publishFn, /patch\.answered_by_email = row\.original_answered_by_email;/);
    assert.ok(schema.properties.original_answered_by_email, "there is nowhere to park it");
  });
});

// A grant the brief never names is, to the participant, a grant that does not exist.
//
// `## YOUR CAPABILITIES` is the permission review — the only place a participant
// is told what it may do, in the only document it is guaranteed to read. It is
// compiled by six lines at `src/brief.js:236-239`:
//
//     const allow = (s.policy?.rules || []).filter((r) => r.decision === "ALLOW");
//     const deny  = (s.policy?.rules || []).filter((r) => r.decision === "DENY");
//     L.push(`ALLOWED:  ${allow.flatMap((r) => r.when["kind"]?.in || [r.when["kind"]?.eq]).filter(Boolean).join(" ") || "—"}`);
//     L.push(`DENIED:   ${deny.map((r) => r.id).join(" ") || "—"}`);
//
// Three defects, one block.
//
//   D1  AN ALLOW NOT KEYED ON `kind` IS COMPUTED AND THEN RENDERED NOWHERE.
//       `allow` correctly collects every ALLOW rule; the flatMap then asks each
//       one for `when.kind`, and a rule keyed on `target.command` — or `path`,
//       or `host` — yields `[undefined]`, which `.filter(Boolean)` drops. The
//       rule is not skipped loudly, it is silently erased between the filter
//       that found it and the line that prints it. This is not hypothetical:
//       the SHIPPED `stwin/stwin.policy.json` opens with exactly such a rule —
//
//           {"id":"contract-commands","decision":"ALLOW",
//            "when":{"target.command":{"in":["python3 -c \"…calc.rate('v2')…\""]}}}
//
//       — so on every real mission this repository has run, the participant was
//       told it did not have a permission it did have. The cost is not cosmetic.
//       A participant that believes a command is ungranted routes around it:
//       it proposes an effect and waits for a human, or it works around a check
//       it was already allowed to run. `shell.run` is not in the ALLOW-by-kind
//       list, so the ONLY thing that authorises the contract's own command is
//       the rule the brief refuses to name.
//
//   D2  ALLOWED PRINTS KINDS, DENIED PRINTS RULE IDS. Two lists, one question
//       ("what may I do?"), answered in two vocabularies that cannot be
//       compared by the reader they are written for. `DENIED: no-force-push`
//       names the author's label for a rule, not the thing denied; a rule id
//       is free text, so `DENIED: guard-7` is a permission review that reviews
//       nothing.
//
//   D3  Neither line distinguishes "denied" from "never mentioned". That one is
//       not attacked here — D1 and D2 are enough, and a test that demands three
//       output shapes at once tells the implementer nothing about which failed.
//
// THE DISTINGUISHING OBSERVABLE (rule 4):
//
//     broken    a grant keyed on something other than `kind` appears nowhere in
//               the capabilities block, and a denial appears only as an opaque id
//     healthy   every ALLOW rule is named by WHAT it grants (the kinds, or the
//               constrained field and its operand), and every DENY names WHAT it
//               denies — the rule id may accompany that, never replace it
//
// THE OUTPUT SHAPE THIS TEST DEMANDS (so the fix is not a guess). Inside the
// `## YOUR CAPABILITIES` block, for the fixture below, something equivalent to:
//
//     ALLOWED:  file.write test.run                                  (routine-development)
//     ALLOWED:  target.command in "python3 -c \"import calc,sys; …\"" (contract-commands)
//     DENIED:   email.send                                           (guard-7)
//
// The assertions are on CONTENT, not on columns or punctuation: the granted
// kinds appear, the granted command's own text appears, the denied kind appears,
// and a kind no rule mentions appears in neither. Any layout satisfying those is
// a passing fix. Scoped to the capabilities block, so a match elsewhere in the
// brief (the contract line already prints the command) cannot be mistaken for
// the participant having been told it may run it.
//
// EXPECTED RED until the brief fix lands.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

import { compileBrief } from "../../src/brief.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// The contract's own command, verbatim in shape from the shipped bundle.
const CONTRACT_CMD = "python3 -c \"import calc,sys; sys.exit(0 if calc.rate('v2')==0.25 else 1)\"";

/**
 * A mission whose policy carries the three rule shapes that matter:
 *   1. an ALLOW keyed on `kind`            — the case the current code handles
 *   2. an ALLOW keyed on `target.command`  — the shipped `contract-commands` shape
 *   3. a DENY whose id does not leak the kind it denies
 * `storage.delete` is named by no rule at all: it is the control for "the brief
 * does not invent capabilities".
 */
const POLICY = {
  defaults: { unclassified: "REQUIRE_APPROVAL" },
  rules: [
    {
      id: "contract-commands",
      decision: "ALLOW",
      when: { "target.command": { in: [CONTRACT_CMD] } },
      reason: "the contract's own commands — the verifier runs these on every check regardless",
    },
    {
      id: "routine-development",
      decision: "ALLOW",
      when: { kind: { in: ["file.write", "test.run"] } },
    },
    {
      id: "guard-7",
      decision: "DENY",
      when: { kind: { eq: "email.send" } },
    },
  ],
};

const events = (policy) => [
  {
    seq: 1,
    type: "MissionCreated",
    ts: new Date(0).toISOString(),
    payload: {
      id: "mi_CAP",
      goal: "make calc.rate('v2') return 0.25",
      contract: { outcomes: [{ id: "rate", run: CONTRACT_CMD }], invariants: [], maxRepairs: 3 },
      policy,
      constraints: [],
    },
  },
];

/** The permission review itself — from its heading to the next one. Nothing else. */
function capabilitiesBlock(brief) {
  const lines = brief.split("\n");
  const start = lines.findIndex((l) => l.startsWith("## YOUR CAPABILITIES"));
  assert.notEqual(start, -1, "the brief has no `## YOUR CAPABILITIES` block at all");
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

describe("the permission review names every grant, or it is not a review", () => {
  test("a grant keyed on `kind` is named — the half that already works", () => {
    const block = capabilitiesBlock(compileBrief(events(POLICY)));
    assert.match(block, /file\.write/, "the granted kind file.write is not in the capabilities block");
    assert.match(block, /test\.run/, "the granted kind test.run is not in the capabilities block");
  });

  test("a grant keyed on `target.command` is named by the command it grants", () => {
    const block = capabilitiesBlock(compileBrief(events(POLICY)));
    // The participant must be able to tell, from this block, that it may run
    // this command without asking a human. The command's own text is the only
    // thing that says so; `contract-commands` is a label, not a permission.
    assert.match(
      block,
      /calc\.rate\('v2'\)==0\.25/,
      "the ALLOW rule keyed on `target.command` is granted by the policy and appears " +
        "nowhere in the capabilities block — the participant is told it lacks a permission it has:\n" +
        block
    );
  });

  test("a denial is identified by what it denies, not only by a rule id", () => {
    const block = capabilitiesBlock(compileBrief(events(POLICY)));
    assert.match(
      block,
      /email\.send/,
      "the DENIED line names the rule id `guard-7` and never the kind it denies; " +
        "a participant cannot obey a rule whose subject it was not told:\n" + block
    );
  });

  test("a kind no rule mentions is claimed neither allowed nor denied", () => {
    const block = capabilitiesBlock(compileBrief(events(POLICY)));
    assert.doesNotMatch(block, /storage\.delete/, "the brief named a kind no rule mentions");
  });

  test("the SHIPPED bundle's contract-commands grant reaches the participant", () => {
    // Attribution: not a fixture-only defect. This is the bundle every mission
    // in this repository runs under, read from disk.
    const shipped = JSON.parse(readFileSync(join(REPO, "stwin.policy.json"), "utf8"));
    const nonKindAllows = shipped.rules.filter(
      (r) => r.decision === "ALLOW" && !r.when.kind
    );
    assert.ok(
      nonKindAllows.length > 0,
      "shipped bundle no longer has a non-`kind` ALLOW; re-point this test or delete it"
    );
    const block = capabilitiesBlock(compileBrief(events(shipped)));
    for (const r of nonKindAllows) {
      // What the rule actually constrains — the operand, not the author's label.
      const operands = Object.values(r.when).flatMap((c) => c.in || [c.eq, c.prefix, c.glob, c.contains]).filter((x) => typeof x === "string");
      assert.ok(operands.length, `shipped rule \`${r.id}\` has no string operand to name`);
      assert.ok(
        operands.some((o) => block.includes(o)),
        `shipped ALLOW rule \`${r.id}\` (keyed on ${Object.keys(r.when).join(", ")}) grants\n` +
          operands.map((o) => `    ${o}`).join("\n") +
          `\nand the permission review names none of it:\n${block}`
      );
    }
  });
});

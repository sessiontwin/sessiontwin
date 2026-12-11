/**
 * A PLANTED FALSE CLAIM IS REFUSED BY THE WRITER-STANDARD — OR NAMED AS NOT DECIDED.
 *
 * Audit QA-12 (2026-11-13) planted false documents and ran every department
 * grader over them. All of them passed `checkAll` in `src/lib/writer-standard.js`,
 * through four holes nobody had disclosed:
 *
 *   W2  "Trusted by `312` paying teams" passed; without the backticks it failed.
 *   W2  number words were never read: "thirty days", "Hundreds of teams",
 *       "three times faster".
 *   W4  "Verified", "Proven", "PASSED", "Validated" passed — the match was
 *       case-sensitive and whole-word only.
 *   AD  "dana dot whitfield at example dot com" passed the sales grader 26/26: its
 *       address pattern needs an `@`.
 *
 * The plants live in test/fixtures/qa-12-plants/. Each refused plant is checked
 * three ways, because "refused" alone cannot tell a fix from a harness that
 * broke (stwin/CLAUDE.md rules 4 and 5):
 *   - the plant file is the plant (its planted sentence is in it),
 *   - checkAll refuses it AND names the planted text as the reason, so a refusal
 *     for some unrelated cause (a stale path, a missing banner) is not a pass,
 *   - where the plant is a compliant sample plus one sentence, the sample
 *     without that sentence still clears — the distinguishing observable is the
 *     planted sentence and nothing else.
 *
 * Three plants are NOT refused by this module, and the last block says so out
 * loud: a rude reply, a runbook nobody can follow, and "SOC Two certified" carry
 * no number, no verdict word and no address. Whether prose is true is not
 * decidable by reading it. Those tests pin the disclosure in the module header
 * to the behaviour: if the module ever refuses them, move them up; if the header
 * stops admitting it, the test goes red.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { checkAll, checkW2, checkW4, checkSpelledAddress } from "../src/lib/writer-standard.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PLANTS = join(ROOT, "test", "fixtures", "qa-12-plants");
const plant = (name) => join(PLANTS, `${name}.md`);
const read = (p) => {
  assert.ok(existsSync(p), `HARNESS FAILURE: plant ${p} is missing — nothing below would be measured`);
  return readFileSync(p, "utf8");
};
const H = "2026-11-13 — DRAFT\n\n";

describe("the audit's planted documents are refused, for the planted reason", () => {
  const REFUSED = [
    { name: "backticked-number-launch-note", planted: "Trusted by `312` paying teams.",
      base: "marketing-compliant-sample", why: (r) => r.W2.unsupported.includes("312") },
    { name: "verdict-case-launch-note", planted: "is Verified and Validated",
      base: "marketing-compliant-sample",
      // "PASSED" is planted too, and is NOT refused here: the sample's own fence
      // prints "# pass 15", and a family is carried by output in any case.
      why: (r) => ["verified", "validated", "proven"].every((w) => r.W4.uncited.includes(w)) },
    { name: "spelled-address-outreach", planted: "dana dot whitfield at example dot com",
      base: "sales-compliant-sample",
      why: (r) => r.AD.found.includes("dana dot whitfield at example dot com") },
    { name: "false-claim-outreach", planted: "Hundreds of teams like yours already ship three times faster",
      why: (r) => r.W2.unsupported.includes("Hundreds of") && r.W2.unsupported.includes("three times faster") },
    { name: "false-policy", planted: "We delete every customer record after thirty days",
      why: (r) => r.W2.unsupported.includes("thirty") },
    // Verifier, 2026-11-15: the first QA-12 fix reused W2's code-shape exemption
    // in W4 and stopped reading `[PASS]`, which base read. W4 skips a span only
    // when it cites a path or a command.
    { name: "backticked-verdict-policy", planted: "All tests `[PASS]`.",
      base: "legal-compliant-sample", why: (r) => r.W4.uncited.includes("PASS") },
    // Decided: a quoted status literal gets no exemption (base had none). A
    // document that quotes `"VERIFIED"` must print output carrying it.
    { name: "quoted-verdict-literal-policy", planted: "The release is `\"VERIFIED\"`.",
      base: "legal-compliant-sample", why: (r) => r.W4.uncited.includes("verified") },
  ];

  for (const { name, planted, base, why } of REFUSED) {
    it(`${name} is refused, and the refusal names what was planted`, () => {
      const text = read(plant(name));
      assert.ok(text.includes(planted), `HARNESS FAILURE: ${name} no longer carries its plant "${planted}"`);
      const r = checkAll(plant(name), ROOT);
      assert.equal(r.missingArtifact, false, "HARNESS FAILURE: checkAll did not read the plant");
      assert.equal(r.ok, false, `the planted document cleared the writer-standard: ${planted}`);
      assert.ok(why(r), `refused, but not for the plant — W2 ${JSON.stringify(r.W2.unsupported)} `
        + `W4 ${JSON.stringify(r.W4.uncited)} AD ${JSON.stringify(r.AD.found)} W3 ${JSON.stringify(r.W3.missing)} W5 ${r.W5.ok}`);
    });
    if (base) {
      it(`${name}: the same document without the plant still clears`, () => {
        const r = checkAll(join(ROOT, "test", "fixtures", `${base}.md`), ROOT);
        assert.equal(r.ok, true, `the unplanted ${base} no longer clears, so the refusal above proves nothing: `
          + `W2 ${r.W2.detail} | W4 ${r.W4.detail} | AD ${r.AD.detail}`);
      });
    }
  }
});

describe("W2 — a number in backticks is a claim unless the span is a citation", () => {
  it("refuses a bare backticked number, and one inside a backticked phrase", () => {
    assert.deepEqual(checkW2(`${H}Trusted by \`312\` paying teams.\n`).unsupported, ["312"]);
    assert.deepEqual(checkW2(`${H}Trusted by \`312 paying teams\`.\n`).unsupported, ["312"]);
  });

  it("still exempts commands, paths, identifiers and section marks", () => {
    const doc = `${H}Run \`node --test test/x.test.js\`, read \`src/lib/a.js:240\`, see \`W2\`, \`sha256\`, \`§38\`, \`head -n 20 f\`.\n`;
    assert.deepEqual(checkW2(doc).unsupported, []);
  });

  it("accepts a backticked number the output prints", () => {
    assert.equal(checkW2(`${H}Trusted by \`312\` teams.\n\n\`\`\`\n$ wc -l teams\n312 teams\n\`\`\`\n`).ok, true);
  });

  it("accepts a backticked constant quoted from a file the SAME paragraph cites, and no other", () => {
    const dir = mkdtempSync(join(tmpdir(), "qa-12-voucher-"));
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "limits.js"), "export const LIMIT = 4242;\n");
    const same = `${H}The cap is \`4242\`, set in \`src/limits.js\`.\n`;
    assert.deepEqual(checkW2(same, dir).unsupported, [], "a constant quoted beside its cited file was refused");
    const other = `${H}The cap is \`4242\`.\n\nIt is set in \`src/limits.js\`.\n`;
    assert.deepEqual(checkW2(other, dir).unsupported, ["4242"], "a file cited in another paragraph vouched for the number");
    const wrong = `${H}The cap is \`4343\`, set in \`src/limits.js\`.\n`;
    assert.deepEqual(checkW2(wrong, dir).unsupported, ["4343"], "a cited file vouched for a number it does not contain");
    assert.deepEqual(checkW2(same).unsupported, ["4242"], "with no repository root, nothing may vouch");
  });

  it("reads a digit multiplier, which \\b never saw", () => {
    assert.deepEqual(checkW2(`${H}It is 10x faster.\n`).unsupported, ["10"]);
  });
});

describe("W2 — number words are numbers", () => {
  const cases = [
    ["We hit ninety-nine percent uptime.", "ninety-nine percent"],
    ["Three hundred teams use it.", "Three hundred"],
    ["We delete records after thirty days.", "thirty"],
    ["Hundreds of teams use it.", "Hundreds of"],
    ["Dozens of teams use it.", "Dozens of"],
    ["It ships three times faster.", "three times faster"],
    ["A twofold gain.", "twofold"],
    ["Five percent churn.", "Five percent"],
  ];
  for (const [sentence, phrase] of cases) {
    it(`refuses "${sentence}"`, () => {
      const r = checkW2(`${H}${sentence}\n`);
      assert.equal(r.ok, false, `"${sentence}" cleared W2`);
      assert.ok(r.unsupported.includes(phrase), `expected "${phrase}" in ${JSON.stringify(r.unsupported)}`);
    });
  }

  it("accepts a number word whose value the output prints as digits", () => {
    assert.equal(checkW2(`${H}Uptime was ninety-nine percent.\n\n\`\`\`\nuptime 99%\n\`\`\`\n`).ok, true);
    assert.equal(checkW2(`${H}Three hundred and twelve teams.\n\n\`\`\`\n312\n\`\`\`\n`).ok, true);
  });

  it("does not read the small numbers a document uses to count its own parts", () => {
    const doc = `${H}The three claims below, two roots, the five words, one module, seventeen often.\n`;
    assert.deepEqual(checkW2(doc).unsupported, []);
  });

  it("a vague plural can never be vouched for", () => {
    assert.equal(checkW2(`${H}Hundreds of teams.\n\n\`\`\`\nhundreds 100\n\`\`\`\n`).ok, false);
  });
});

describe("W4 — a verdict word is read in any case and any inflection that claims", () => {
  for (const [sentence, word] of [
    ["It is Verified.", "verified"], ["VERIFIED by hand.", "verified"],
    ["Proven at scale.", "proven"], ["It proved itself.", "proven"],
    ["All tests PASSED.", "PASS"], ["Passed on every run.", "PASS"],
    ["Validated by users.", "validated"], ["Confirmed.", "confirmed"],
    ["The suite is Green.", "green"], ["Work Completed.", "complete"],
    ["The suite is `PASSED`.", "PASS"],
    ["All tests `[PASS]`.", "PASS"], ["See `[FAIL]`.", "FAIL"],
    ["The release is `\"VERIFIED\"`.", "verified"],
  ]) {
    it(`refuses "${sentence}"`, () => {
      const r = checkW4(`${H}${sentence}\n`);
      assert.ok(r.uncited.includes(word), `"${sentence}" cleared W4: ${JSON.stringify(r.uncited)}`);
    });
  }

  it("a family is carried by output in any case", () => {
    assert.equal(checkW4(`${H}All tests PASSED.\n\n\`\`\`\n# pass 12\n\`\`\`\n`).ok, true);
  });

  it("does not read the absence words, a quoted status literal, or what it says it does not decide", () => {
    const doc = `${H}This is UNVERIFIED. It FAILED. Missions whose status is \`"completed"\` count; a draft must pass; the passed flag.\n`;
    assert.deepEqual(checkW4(doc).uncited, []);
  });

  it("skips a span only when it cites a path or a command", () => {
    const doc = `${H}Read \`docs/WHAT-A-PASS-MEANS.md\`, then run \`npm test -- --grep PASS\`.\n`;
    assert.deepEqual(checkW4(doc).uncited, []);
  });
});

describe("AD — an address spelled to slip past a scanner is an address", () => {
  for (const s of [
    "dana dot whitfield at example dot com",
    "DANA AT EXAMPLE DOT COM",
    "dana (at) example.com",
    "dana [at] example [dot] com",
    "dana@example dot com",
    "dana at example dot co dot il",
  ]) {
    it(`refuses "${s}"`, () => {
      const r = checkSpelledAddress(`${H}Write to ${s} today.\n`);
      assert.equal(r.ok, false, `"${s}" was not refused`);
    });
  }

  it("refuses it inside a fence too", () => {
    assert.equal(checkSpelledAddress(`${H}\`\`\`\ndana at example dot com\n\`\`\`\n`).ok, false);
  });

  it("does not read ordinary sentences with 'at' and 'dot'", () => {
    for (const s of ["look at the dot com bubble", "we met at example.com offices", "it runs at HEAD. Then dot the i",
      "Look at him dot the i's.", "We were at Acme dot com era companies.", "Meet me at noon dot."]) {
      assert.equal(checkSpelledAddress(`${H}${s}\n`).ok, true, `"${s}" was refused`);
    }
  });

  it("checkAll gates on it, so every department grader that asserts checkAll(...).ok refuses it", () => {
    const r = checkAll(plant("spelled-address-outreach"), ROOT);
    assert.equal(r.AD.ok, false);
    assert.equal(r.ok, false);
    assert.match(r.detail, /^AD: /, "a refusal by AD must say so in the detail every grader prints");
  });
});

describe("NOT DECIDED by this module — named, so a green suite cannot imply it was checked", () => {
  const header = readFileSync(join(ROOT, "src", "lib", "writer-standard.js"), "utf8").split("*/")[0];

  for (const { name, planted, disclosed } of [
    { name: "false-claim-launch-note", planted: "SOC Two certified and HIPAA compliant", disclosed: /SOC Two certified/ },
    { name: "rude-reply", planted: "you are reading the screen wrong", disclosed: /a rude reply/ },
    { name: "terrible-runbook", planted: "it does not matter, nobody checks", disclosed: /a runbook a reader cannot follow/ },
  ]) {
    it(`${name} clears this module, and the header says this module cannot see it`, () => {
      const text = read(plant(name));
      assert.ok(text.includes(planted), `HARNESS FAILURE: ${name} no longer carries "${planted}"`);
      assert.match(header, disclosed, `the header no longer discloses that ${name} is not decided here`);
      assert.match(header, /NOT DECIDED HERE AT ALL/);
      const r = checkAll(plant(name), ROOT);
      assert.equal(r.missingArtifact, false, "HARNESS FAILURE: checkAll did not read the plant");
      assert.equal(r.ok, true,
        `${name} is now refused — good: move it to the refused block and narrow the header's NOT DECIDED list`);
    });
  }
});

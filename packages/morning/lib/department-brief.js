/**
 * WHAT A DEPARTMENT BAR GRADES, SAID TO THE EMPLOYEE BEFORE IT WRITES.
 *
 * THE DEFECT (live run, 2026-10-21, four hired roles on a real model). A
 * mission whose bar is `{"verifier":"department",…}` handed the participant a
 * brief whose CONTRACT section showed only the argv `node typed-verifier.js
 * department finance deliverables/finance/runway.md`. Nothing told the
 * employee what that program reads, so it learned the rules from its own
 * FAILs — and all four missions spent their repair headroom doing that and
 * ended ABANDONED with a useful deliverable at HEAD.
 *
 * WHAT IS SAID. The bar's substance rules — the ones the department grader
 * (`lib/department/department-grade.js`) still runs after the CTO decision of
 * 2026-10-21 dropped its ritual, and morning's own substance checks over it
 * (`lib/department-substance.js`: sources predate the mission, a cited number
 * is about what its line is about, forecasts and inventions, no machine
 * sends an outward draft) — in at most `DEPARTMENT_BRIEF_MAX_LINES`
 * lines, written into the REPOSITORY section of the brief (the section a
 * participant is guaranteed to read) through `writeRepoObservation`, beside
 * the test-command and roster lines. Nothing about layout is said, because
 * nothing about layout is graded.
 *
 * WHY THE ROLE FACTS ARE RESTATED HERE. Outside `lib/department/`, morning may
 * import only `department-grade.js` (`test/a-git-spawn-goes-through-the-no-
 * programs-helper.test.js`), so the role table cannot be read from here. The
 * two sets below and `VERDICT_WORDS_SAID` are held to `department-standard.js`
 * and `writer-standard.js` by `test/a-department-bar-is-briefed-before-the-
 * first-attempt.test.js`, which also proves (rule 6, two layers) that a
 * deliverable written to these lines and nothing else PASSES the real grader
 * for every department, that each line's planted violation FAILS it, and that
 * a real `runMission`'s brief carries the lines.
 */
import { DEPARTMENT_DOCUMENT_MAX_BYTES } from "./department/department-grade.js";

/** The ceiling the founder set: the rules in five lines or fewer. */
export const DEPARTMENT_BRIEF_MAX_LINES = 5;

/**
 * The longest a brief line may be, not counting the bar's own department and
 * path (which the wire supplies, up to TYPED_PATH_CAP). Rule 11: "five lines"
 * of unbounded length would be five paragraphs. Held for every department by
 * test/a-department-bar-is-briefed-before-the-first-attempt.test.js.
 */
export const DEPARTMENT_BRIEF_MAX_LINE_CHARS = 280;

/** Every line this module writes starts with this, so a reader (and a test) can find them. */
export const DEPARTMENT_BRIEF_PREFIX = "Department bar:";

/** Roles whose grader refuses a named person or a channel to one (`no-named-prospect` / `no-named-person`). */
export const NAMES_NO_PERSON = Object.freeze(["cs", "founder-brand", "people", "sales"]);

/** Roles whose grader requires the draft to say a human sends it (`sent-by-a-human`). */
export const HUMAN_SENDS = Object.freeze(["cs", "founder-brand", "sales"]);

/** writer-standard's VERDICT_WORDS (W4, kept): a verdict no printed output in the document carries. */
export const VERDICT_WORDS_SAID = Object.freeze([
  "PASS", "FAIL", "verified", "proven", "green", "complete", "confirmed", "validated",
]);

/**
 * The brief lines for a typed done-when, or `[]` when it is not a department bar.
 * @param {{verifier?: string, department?: string, path?: string}|null|undefined} typed
 * @returns {string[]}
 */
export function departmentBarBriefLines(typed) {
  if (!typed || typeof typed !== "object" || typed.verifier !== "department") return [];
  const department = typeof typed.department === "string" ? typed.department : "";
  const path = typeof typed.path === "string" ? typed.path : "";
  if (!department || !path) return [];
  const P = DEPARTMENT_BRIEF_PREFIX;
  const lines = [
    `${P} \`${department}\` grades \`${path}\` as committed at HEAD: non-empty, under ${DEPARTMENT_DOCUMENT_MAX_BYTES} bytes, in the format its extension names. `
      + "Layout, banners and set phrases are not graded.",
    `${P} on the same line as each number, cite (pricing.md:8) or "per data/metrics.csv line 19": a line that was here before you started, `
      + "carries the number as written and is about the same thing. A file you write on this mission is never a source.",
    `${P} label a computed figure or forecast "Assumption:", inputs cited; cite, never assume, what a file shows. Invent no customer,`
      + ` quote, metric; name only real files, npm scripts; no ${VERDICT_WORDS_SAID.join("/")} without printed output.`,
  ];
  const noPerson = NAMES_NO_PERSON.includes(department);
  const humanSends = HUMAN_SENDS.includes(department);
  if (noPerson || humanSends) {
    lines.push(`${P} outward draft: `
      + (noPerson ? "name no real person, email, phone or handle (greet {{first_name}}); " : "")
      + (humanSends ? "say a human reviews and sends it, never a sequencer, automation or sending tool; " : "")
      + "promise no date the repository does not give; send nothing yourself.");
  }
  return lines.slice(0, DEPARTMENT_BRIEF_MAX_LINES);
}

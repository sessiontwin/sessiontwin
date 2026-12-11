/**
 * "HOW WILL WE KNOW IT IS DONE?" — the founder's half of a typed done_when.
 *
 * THE DEFECT THIS CLOSES (measured 2026-09-17). `EmployeeChatView.jsx` sent
 * `startMachineMission({ goal, agent_id, repo, title })` and no `done_when` at
 * all, so every mission a founder typed into Employee Chat fell back to the
 * machine's own default — the repository's whole suite. The audit recorded
 * what that costs on a HEALTHY sessiontwin repo: "Add a /login page" could not
 * start at all while the suite was red, and once it could, it started with a
 * bar that grades something unrelated to the work. The plane learnt typed,
 * parameterised bars the same day (`supabase/functions/_shared/done-when.ts`,
 * `missions.done_when_typed`); the door the user actually types into could not say
 * one.
 *
 * WHY THIS FILE IMPORTS THE EDGE'S OWN MODULE RATHER THAN RESTATING IT.
 * A screen that decides for itself which paths are acceptable is a second
 * parser, and two parsers is one drift away from promising a founder a bar the
 * machine will refuse at 3am on a headless worker. So the verdict here is
 * `validateTypedDoneWhen`'s — the same function the `start_machine_mission`
 * gate runs — and the sentence the user reads is `describeTypedDoneWhen`'s. This
 * file chooses only WORDING and ORDER: which of their two honest answers the user is
 * giving, whether the user has finished typing it, and what to say when the plane
 * says no. Vite transpiles the `.ts` for the bundle and node's type stripping
 * loads it under `node --test`; both were measured before this was written.
 *
 * WHAT IS DELIBERATELY NOT HERE: a verifier the plane's table does not name,
 * a free-text predicate, a command. The bar is data — a named verifier and
 * validated parameters — and nothing in this file turns a string the user typed
 * into something executed. (`repo-tests`, the third verifier, takes no
 * parameter at all: the command it runs is the repository's own, read by the
 * machine, never anything typed here.)
 */
import {
  TYPED_DONE_WHEN_VERIFIERS,
  describeTypedDoneWhen,
  typedPathProblem,
  typedPatternProblem,
  typedDepartmentProblem,
  validateTypedDoneWhen,
} from "../../supabase/functions/_shared/done-when.ts";

/** The founder answered "nothing automatic" — an objective with no bar. */
export const NO_BAR = "none";

/**
 * Their honest answers, in their words, plus the one that sends nothing.
 *
 * `value` is the verifier name the plane knows, so no mapping table stands
 * between this control and `TYPED_DONE_WHEN_VERIFIERS`. A verifier added to
 * that table with no founder word here is a verifier the user cannot reach, and
 * `test/the-door-a-founder-types-into-can-state-the-bar.test.js` fails on it
 * rather than letting it ship invisible.
 */
export const BAR_CHOICES = Object.freeze([
  Object.freeze({
    value: NO_BAR,
    label: "I'll judge it myself — nothing automatic",
  }),
  Object.freeze({
    value: "path-exists",
    label: "A file exists",
    askPath: "Which file?",
    pathHint: "src/pages/Login.jsx",
  }),
  Object.freeze({
    value: "grep-q",
    label: "A file contains this text",
    askPath: "Which file?",
    pathHint: "src/pages/Login.jsx",
    askPattern: "Which text?",
    patternHint: "Sign in",
  }),
  /* THE STRONG BAR (2026-10-07). Nothing to type: the machine reads the
   * repository's own test command and guards its test files, so a mission that
   * adds, edits or deletes a test to go green FAILS. The label says the two
   * things that are true and easy to miss — the tests run on their own Mac, and
   * the pass is the repository's tests reporting on themselves (participant-
   * executed), guarded against being rewritten, not checked by anyone else. */
  Object.freeze({
    value: "repo-tests",
    label: "The repo's own tests pass — run on your machine, test files guarded",
  }),
  /* THE DOCUMENT BAR (audit v2 F10, 2026-10-20). For a non-engineering
   * employee: the document the user names meets that employee's department rules,
   * and every number in it cites the file and line of their repository it came
   * from. The user types only the path; the department is the employee's own,
   * passed in by the screen, never typed. */
  Object.freeze({
    value: "department",
    label: "Their document passes its department's checks — every number cites your repo",
    askPath: "Which document?",
    pathHint: "docs/finance/FINANCE-MODEL.md",
  }),
]);

/* Said once, for every way a path can be refused, because all of them are true
 * of it: absolute, `~`, a `..` climb, a control character, over the 512-byte
 * cap. The plane's own reason is carried on `reason` and rendered as the
 * element's `title` — precise where precision is wanted, out of the way where
 * it is not. Restating the plane's sentence here is what the `title` exists to
 * avoid. */
const PATH_REFUSAL =
  "That is not a file this office can check. Name it by its path inside the repository — "
  + "like src/pages/Login.jsx — with no leading “/”, no “~” and no “..”.";

const DEPARTMENT_REFUSAL =
  "This employee's department has no document checks — pick another way to know it is done.";

const PATTERN_REFUSAL =
  "That text cannot be checked. Type it as it appears in the file, on one line.";

/**
 * The founder's answer → what will be sent, and what the user reads before sending.
 *
 * @returns {{ state: "none"|"incomplete"|"refused"|"ready",
 *             typed: object|null, say: string, reason: string|null }}
 *
 *   none        the user chose no automatic bar; `done_when` is omitted, exactly as
 *               every message sent before today.
 *   incomplete  the user chose a bar and has not finished typing it. NOT a refusal —
 *               nothing is wrong yet — but nothing may be sent either, because
 *               sending would drop the bar the user asked for.
 *   refused     the plane would reject this, and says so at the keyboard
 *               instead of after the mission row exists.
 *   ready       `typed` is exactly what `start_machine_mission` will gate.
 */
export function composeDoneWhenBar({ kind, path = "", pattern = "", department = "" } = {}) {
  const verifier = String(kind || NO_BAR);
  if (verifier === NO_BAR) return { state: "none", typed: null, say: "", reason: null };

  const spec = Object.prototype.hasOwnProperty.call(TYPED_DONE_WHEN_VERIFIERS, verifier)
    ? TYPED_DONE_WHEN_VERIFIERS[verifier]
    : null;
  if (!spec) {
    /* Unreachable from the control, which only offers BAR_CHOICES — and
     * asserted unreachable nowhere, so it is handled rather than assumed. */
    return {
      state: "refused",
      typed: null,
      say: "This office does not know that kind of check.",
      reason: `unknown typed verifier ${JSON.stringify(verifier.slice(0, 80))}`,
    };
  }

  /* A verifier that takes no path (repo-tests) has nothing to type: what the user
   * chose IS the bar, and the plane's validator below still decides. */
  if (!spec.params.includes("path")) return planesVerdict({ verifier });

  /* Trimmed because a stray space in a path is a typo every time, and the
   * preview sentence below shows them the trimmed path, so nothing is changed
   * behind them back. The PATTERN is not trimmed: a leading space can be part
   * of the text a file must contain, and silently dropping it would grade
   * something the user did not ask for. */
  const cleanPath = String(path).trim();
  const wantsPattern = spec.params.includes("pattern");

  if (!cleanPath) {
    return {
      state: "incomplete",
      typed: null,
      say: "Name the file — its path inside the repository.",
      reason: null,
    };
  }
  const pathProblem = typedPathProblem(cleanPath);
  if (pathProblem) {
    return { state: "refused", typed: null, say: PATH_REFUSAL, reason: pathProblem };
  }

  const candidate = { verifier, path: cleanPath };
  /* The department is the employee's, not theirs to type — an employee whose
   * department has no document rules (engineering) cannot take this bar, and
   * the user is told so here rather than after the mission row exists. */
  if (spec.params.includes("department")) {
    const departmentProblem = typedDepartmentProblem(department);
    if (departmentProblem) {
      return { state: "refused", typed: null, say: DEPARTMENT_REFUSAL, reason: departmentProblem };
    }
    candidate.department = department;
  }
  if (wantsPattern) {
    if (String(pattern) === "") {
      return {
        state: "incomplete",
        typed: null,
        say: "Type the text that file must contain.",
        reason: null,
      };
    }
    const patternProblem = typedPatternProblem(String(pattern));
    if (patternProblem) {
      return { state: "refused", typed: null, say: PATTERN_REFUSAL, reason: patternProblem };
    }
    candidate.pattern = String(pattern);
  }

  return planesVerdict(candidate);
}

/* THE VERDICT IS THE PLANE'S, NOT THIS FILE'S. The field checks above only
 * decide which sentence the user reads; whether the bar may be sent is decided by
 * the same function `start_machine_mission` runs. If the two ever disagree,
 * the plane wins and the user is shown its words verbatim — a case with no
 * founder sentence is a case we did not anticipate, and inventing one would
 * be telling their something nobody measured. */
function planesVerdict(candidate) {
  const verdict = validateTypedDoneWhen(candidate);
  if (!verdict.ok) {
    return {
      state: "refused",
      typed: null,
      say: `Claude will not accept this bar: ${verdict.reason}`,
      reason: verdict.reason,
    };
  }

  return {
    state: "ready",
    typed: verdict.typed,
    say: `Done when ${describeTypedDoneWhen(verdict.typed)}.`,
    reason: null,
  };
}

/** The choice's founder wording, or null when nothing offers it. */
export function barChoice(kind) {
  return BAR_CHOICES.find((c) => c.value === String(kind || NO_BAR)) || null;
}

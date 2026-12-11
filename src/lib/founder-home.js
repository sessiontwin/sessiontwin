/**
 * Where a founder lands after auth / returning to the product.
 *
 * Company OS is the only home. Legacy /app (Runtime) and /dashboard (prototype)
 * hard-redirect here. Vision HQ HTML and orphan prototypes are fiction — they
 * redirect here too. Formation remains a hire door — not a second home, and
 * not a place we invent staff.
 *
 * Base44 cutover step 2 (2026-08-30): `DEPARTMENT_REGISTRY` now comes from
 * the first-class `./departments.js` copy (landed cutover step 1), not
 * `base44/shared/departments.js` — closing one of the two-copy drift risks
 * that copy left open.
 */

import { DEPARTMENT_REGISTRY } from "./departments.js";

export const FOUNDER_HOME = "/os";
export const FORMATION_PATH = "/formation";
export const SETUP_PATH = "/onboarding/setup";
export const FIRST_OBJECTIVE_PATH = "/os?view=objectives";

/**
 * WHERE "record my first objective" LANDS — and it must survive the boot guard.
 *
 * `/os` redirects straight back to setup when `workspace.cli_linked` is false,
 * unless the URL carries `shadow`. A founder who has not connected a Mac — the
 * only kind a stranger can be — was therefore bounced back to the page the user had
 * just submitted from, with an empty form and no sign anything had happened. The
 * objective row WAS written (`create_objective` needs no CLI link); the screen
 * that would show it was unreachable, so the user reasonably concluded the submit
 * failed and tried again.
 *
 * The escape hatch already existed two elements below the form — the "Enter
 * shadow mode" button navigates to `/os?shadow=1` and gets through. This is that
 * knowledge in one place, so the next caller cannot forget it.
 *
 * @param {{ shadow?: boolean }} [opts]
 */
export function firstObjectivePath({ shadow = false } = {}) {
  return shadow ? `${FIRST_OBJECTIVE_PATH}&shadow=1` : FIRST_OBJECTIVE_PATH;
}

/**
 * Design-archive HTML that must not ship as the company.
 * Files stay on disk (labelled fiction); HTTP and dist replace them with /os.
 *
 * WHAT IS DELIBERATELY NOT HERE: the design archives in `public/` — the
 * `*-look*` comps, the arcade and floor-game prototypes and the superseded
 * `clearline-landing*` pages. Measured at 4835e35, before either fix landed, ten
 * of them were shipping verbatim to the production domain carrying the demo cast and hand-written
 * percentages (`os-look-v4.html`: ten "Sarah", one fabricated %, one "Waiting
 * on you"). They are stubbed in dist/ and given a 302 by `bin/prepare.js`,
 * which DERIVES that list from the directory (`DESIGN_ARCHIVE_HTML`), and
 * they are kept OUT of this list on purpose: everything here is also bounced
 * by `isFictionSurface()` under `npm run dev`, and the comps must stay
 * reachable there — they are the source of the look
 * (test/design-archives-do-not-ship.test.js).
 *
 * Nor `clearline-landing-v4.html`, which `bin/prepare.js` copies to
 * `dist/index.html` — it is the live landing — nor `404.html`.
 *
 * `test/every-shipped-prototype-is-named-fiction.test.js` grades dist/ for
 * every other `public/*.html`, so the next prototype cannot ship verbatim by
 * being on neither list.
 */
export const FICTION_HTML_PATHS = Object.freeze([
  "/vision/company-os.html",
  "/vision/company-os-cursor-grade.html",
  "/vision/employee-agents-chat.html",
  "/vision/ultimate-vision.html",
  "/vision/ultimate-vision-organized.html",
  "/vision/connect-workspace-prototype.html",
  "/company-os-cursor-grade.html",
  "/formation-v4.html",
]);

/**
 * True for vision HQ / orphan prototype pages. Asset files under /vision
 * (bridge JS, etc.) are not product surfaces and are not redirected.
 *
 * @param {string|null|undefined} pathname
 */
export function isFictionSurface(pathname) {
  const bare = String(pathname || "").split(/[?#]/)[0] || "";
  const path = bare.replace(/\/+$/, "") || "/";
  if (/\.(js|css|map|riv|png|jpe?g|svg|woff2?)$/i.test(path)) return false;
  if (path === "/vision" || path.startsWith("/vision/")) return true;
  if (FICTION_HTML_PATHS.includes(path)) return true;
  // safeNextPath strips .html before founderAuthNext sees the path.
  return FICTION_HTML_PATHS.some((p) => p.replace(/\.html$/i, "") === path);
}

/**
 * Hard-redirect map for founder bookmarks. /app?mission=x keeps the mission
 * as an OS deep link so a saved URL still opens the work, not a second product.
 * Vision HQ and orphan HTML prototypes bounce to Company OS.
 *
 * @param {string|null|undefined} pathname
 * @param {string|null|undefined} search
 * @returns {string|null} destination, or null if this is not a legacy surface
 */
export function legacySurfaceRedirect(pathname, search = "") {
  const bare = String(pathname || "").split(/[?#]/)[0] || "";
  if (bare === "/app" || bare === "/dashboard") {
    const params = new URLSearchParams(String(search || "").replace(/^\?/, ""));
    if (bare === "/app") {
      const mission = String(params.get("mission") || "").trim();
      if (mission) return `/os?view=missions&id=${encodeURIComponent(mission.slice(0, 200))}`;
    }
    return FOUNDER_HOME;
  }
  if (isFictionSurface(bare)) return FOUNDER_HOME;
  return null;
}

/**
 * Post-auth destination. Legacy bookmarks to /dashboard or /app become Company OS.
 * Explicit deep links under /os, /formation, /settings, etc. are preserved.
 *
 * @param {string|null|undefined} raw
 * @param {(raw: string|null|undefined, fallback?: string) => string} [safeNextFn]
 * @returns {string}
 */
export function founderAuthNext(raw, safeNextFn) {
  const safe = typeof safeNextFn === "function"
    ? safeNextFn
    : (r, fb = FOUNDER_HOME) => {
      // Lazy import avoided — callers pass safeNext from safe-url.js.
      if (r == null || r === "") return fb;
      const s = String(r).trim();
      if (!s.startsWith("/") || s.startsWith("//") || s.includes("..")) return fb;
      return s.slice(0, 500) || fb;
    };
  const path = safe(raw, FOUNDER_HOME);
  const bare = path.split(/[?#]/)[0] || "/";
  if (bare === "/dashboard" || bare === "/app" || bare === "/" || bare === "") {
    return FOUNDER_HOME;
  }
  if (isFictionSurface(bare)) return FOUNDER_HOME;
  return path;
}

/**
 * @param {{ setupIncomplete?: boolean, staffed?: boolean }} opts
 * @returns {string}
 */
export function resolveFounderHome({ setupIncomplete = false, staffed = true } = {}) {
  if (setupIncomplete) return SETUP_PATH;
  // Connected but unstaffed → first Objective, not hire theater. Empty team
  // stays empty; OS shows it honestly.
  if (!staffed) return FIRST_OBJECTIVE_PATH;
  return FOUNDER_HOME;
}

/**
 * Hire-ready agents only — decorative / in-progress rows do not count as staffed.
 * @param {object[]|null|undefined} agents
 */
export function companyIsStaffed(agents) {
  if (!Array.isArray(agents) || agents.length === 0) return false;
  return agents.some((a) => a && (a.hire_phase === "ready" || !a.hire_phase));
}

/**
 * Explicit objective from chat — never invent from a question or free prose.
 *
 * Accepted forms (case-insensitive):
 *   Objective: ship the billing fix
 *   New objective: ship the billing fix   (E7, 2026-10-29: the walk typed this)
 *   Objective: ship the billing fix / done when tests pass
 *   Achieve: … · target: …
 *   יעד: …
 *
 * @param {string} raw
 * @returns {{ statement: string, target: string|null } | null}
 */
export function parseObjectiveFromChat(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;

  const prefixed = text.match(
    /^(?:(?:new\s+)?objective|achieve|יעד)\s*[:：]\s*(.+)$/is,
  );
  if (!prefixed) return null;

  const body = prefixed[1].trim();
  if (!body) return null;

  const withTarget = body.match(
    /^(.+?)\s*(?:\/|·|\|)\s*(?:done when|target|עד ש|כש)\s*[:：]?\s*(.+)$/is,
  ) || body.match(/^(.+?)\s+target\s*[:：]\s*(.+)$/is);

  if (withTarget) {
    const statement = withTarget[1].trim();
    const target = withTarget[2].trim();
    if (!statement) return null;
    return { statement, target: target || null };
  }

  return { statement: body, target: null };
}

/**
 * Explicit Judgment answer from chat — never invent from "ok" / "yes" / "sure".
 *
 *   Approve: ap-123
 *   Deny: ap-123
 *   Judgment: approve ap-123
 *
 * @param {string} raw
 * @returns {{ approvalId: string, answer: "approve"|"deny" } | null}
 */
export function parseJudgmentFromChat(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const m = text.match(
    /^(?:judgment\s*[:：]\s*)?(approve|deny|reject)\s*[:：]\s*([a-zA-Z0-9_-]+)$/i,
  ) || text.match(
    /^(?:judgment\s*[:：]\s*)(approve|deny|reject)\s+([a-zA-Z0-9_-]+)$/i,
  );
  if (!m) return null;
  const verb = m[1].toLowerCase();
  return {
    approvalId: m[2],
    answer: verb === "approve" ? "approve" : "deny",
  };
}

const WEEKDAY_WORDS = Object.freeze({
  monday: 0, mon: 0, "יום שני": 0, "שני": 0,
  tuesday: 1, tue: 1, "יום שלישי": 1, "שלישי": 1,
  wednesday: 2, wed: 2, "יום רביעי": 2, "רביעי": 2,
  thursday: 3, thu: 3, "יום חמישי": 3, "חמישי": 3,
  friday: 4, fri: 4, "יום שישי": 4, "שישי": 4,
  saturday: 5, sat: 5, "שבת": 5,
  sunday: 6, sun: 6, "יום ראשון": 6, "ראשון": 6,
});

/**
 * Explicit standing instruction from chat — Stage 2, founder ruling
 * 2026-08-29: a typed command IS the declared intent (the same doctrine as
 * `Objective:` and `Approve:`, and Social's "the time is the approval").
 * Nothing is ever inferred from prose — a confirm turn arrives only with the
 * model layer, where intent is inferred and must round-trip.
 *
 *   Schedule: run the suite and fix reds / daily 09:00
 *   Schedule: check the PRs / monday 08:30
 *   תזמון: לבדוק את ה-PRs / כל יום 09:00
 *
 * @param {string} raw
 * @returns {{ goal: string, weekday: number|null, hour: number, minute: number } | null}
 */
/**
 * THE ONE PLACE THAT KNOWS WHAT SCHEDULE GRAMMAR LOOKS LIKE.
 *
 * Hoisted out of `parseScheduleFromChat` on 2026-09-05 because a second reader
 * arrived: `railScheduleRefusal` below has to recognise the SAME grammar in
 * order to refuse it, and a re-typed copy three functions away is this
 * repository's most expensive defect — two lists for one question, drifting
 * with nothing going red. The `KNOWN_EXECUTORS` comment in
 * `supabase/functions/workspace/index.ts` refuses the same duplication one
 * layer up, and `--wire-check` shipped with a hardcoded second copy of its own
 * defect list that planted nothing for two whole defects.
 *
 * The consequence is the point: the day someone adds a third word here — a
 * Hebrew synonym, a `plan:` alias — the employee's room and the company rail
 * learn it in the same keystroke. Without this constant that edit widens one
 * surface and silently leaves the other answering a schedule as something else,
 * which is the exact defect the refusal was written to close.
 *
 * Anchored, not floating: `^` and the `[:：]` pair (ASCII and fullwidth colon)
 * are part of the grammar, so a caller cannot accidentally match mid-sentence.
 */
export const SCHEDULE_PREFIX = /^(?:schedule|תזמון)\s*[:：]/i;

export function parseScheduleFromChat(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  // A declaration does not end in a question mark. "Schedule: …?" falls to
  // the malformed-schedule refusal, which explains the form (review 2026-08-29).
  if (/[?؟]\s*$/.test(text)) return null;
  /* The prefix is matched ONCE, by the shared constant, and the body is what is
   * left after it. An earlier draft of this change tested the constant and then
   * re-matched with a second inline regex carrying the same alternation — the
   * duplication the constant exists to delete, reintroduced inside the fix for
   * it, three lines apart. */
  const head = SCHEDULE_PREFIX.exec(text);
  if (!head) return null;
  const body = text.slice(head[0].length).trim();
  if (!body) return null;

  const split = body.match(/^(.+?)\s*(?:\/|·|\|)\s*(.+)$/s);
  if (!split) return null;
  const goal = split[1].trim();
  const when = split[2].trim().toLowerCase();
  if (!goal) return null;

  const time = when.match(/([01]?\d|2[0-3]):([0-5]\d)/);
  if (!time) return null;
  const hour = Number(time[1]);
  const minute = Number(time[2]);

  /* The weekday is looked up FIRST: in Hebrew "כל יום שני" is "every Monday",
   * and testing for the daily words first matched its "כל יום" and made a
   * weekly instruction run seven times a week (audit F31). Daily only when no
   * weekday word is present. */
  let weekday = null;
  const beforeTime = when.slice(0, when.indexOf(time[0])).trim();
  const found = Object.keys(WEEKDAY_WORDS).find((w) =>
    beforeTime === w || beforeTime.endsWith(w) || beforeTime.startsWith(w));
  if (found !== undefined) weekday = WEEKDAY_WORDS[found];
  else if (!/daily|every ?day|כל יום/.test(when)) return null;

  return { goal, weekday, hour, minute };
}

const HIRE_DEPT_ALIASES = Object.freeze({
  eng: "engineering",
  "customer success": "cs",
  "customer ops": "cs",
});

/**
 * Map typed department text to a registry id. Unknown names stay unknown —
 * we do not invent a department or an employee.
 *
 * @param {string} body
 * @returns {string|null}
 */
function matchHireDepartmentId(body) {
  const t = String(body || "").trim().toLowerCase().replace(/\s+department$/, "").trim();
  if (!t) return null;
  const aliased = HIRE_DEPT_ALIASES[t];
  if (aliased) return aliased;
  const slug = t.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  for (const d of DEPARTMENT_REGISTRY) {
    if (d.id === slug || d.id === t) return d.id;
    const name = String(d.name || "").toLowerCase();
    if (name === t) return d.id;
    if (name.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") === slug) return d.id;
  }
  return null;
}

/**
 * Explicit hire from chat — opens the hire door. Never invents an employee.
 *
 *   Hire: engineering
 *   Hire: product
 *   Hire engineering
 *
 * @param {string} raw
 * @returns {{ department_id: string } | null}
 */
export function parseHireFromChat(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const prefixed = text.match(/^(?:hire|staff)\s*[:：]\s*(.+)$/is)
    || text.match(/^hire\s+(.+)$/is);
  if (!prefixed) return null;
  const department_id = matchHireDepartmentId(prefixed[1]);
  if (!department_id) return null;
  return { department_id };
}

/**
 * "What matters?" — grounded in OS suggestions, never a model invention.
 * @param {string} raw
 */
export function isWhatMattersQuery(raw) {
  const t = String(raw || "").trim().toLowerCase();
  if (!t) return false;
  return /^(what matters|what needs me|what deserves my attention)(?:\s*\??)?$/.test(t);
}

/**
 * Soft consent ("yes" / "ok" / "lgtm") is never Judgment.
 * Used so chat can teach the Approve:/Deny: form instead of inventing consent.
 * @param {string} raw
 */
export function isSoftConsentAttempt(raw) {
  const t = String(raw || "").trim().toLowerCase();
  if (!t) return false;
  return /^(yes|y|ok|okay|sure|lgtm|go ahead|approve(?:\s+this)?|sounds good)[.!]?$/.test(t);
}

/**
 * Asking to stop a standing instruction.
 *
 * `EmployeeChatView` told the founder "Retire it any time from Schedules"
 * after creating one. Measured 2026-09-04: there is no Schedules screen, no
 * route, and `listSchedules`/`retireSchedule` in `lib/os-api.js` had zero
 * importers — the edge action, the IAM entry and the client call all existed
 * and nothing reached them. A standing instruction the founder cannot stop is
 * not a copy defect in a governed runtime.
 *
 * The affordance goes where the promise was made. This chat already routes
 * `Approve: <id>`, so retiring reads the same way rather than inventing a
 * second grammar.
 */
export function isRetireScheduleRequest(raw) {
  const t = String(raw || "").trim().toLowerCase().replace(/[.!?]+$/, "");
  if (!t) return false;
  return /^(stop|retire|cancel|end)\s+(the\s+)?(standing\s+instruction|schedule)s?$/.test(t)
    || /^(what|which)\s+(standing\s+instruction|schedule)s?\s+(do i have|are (there|active|running))$/.test(t)
    || /^(schedules|standing instructions)$/.test(t);
}

/**
 * `Retire: <id-or-prefix>` — the command that actually stops it.
 *
 * Returns the token, or "" when this is not that command. Deliberately does
 * NOT resolve the token: matching an id prefix against a workspace's real
 * schedules is the caller's job, and a parser that guessed would be the third
 * place in this file that could be wrong about which schedule is meant.
 */
export function parseRetireScheduleCommand(raw) {
  const m = String(raw || "").trim().match(/^retire:\s*(\S+)\s*$/i);
  return m ? m[1] : "";
}

/**
 * SCHEDULE GRAMMAR IN THE COMPANY RAIL — refused by name, never executed.
 *
 * THE DEFECT (measured 2026-09-05). `Schedule: …` and `Retire: <id>` are parsed
 * and executed in `EmployeeChatView`. `ChatRail` — the company rail, rendered on
 * every /os section — imported no schedule parser, so the same syntax fell past
 * every guard in `send` and split on an accident of wording:
 *
 *   · `Schedule: check the PRs / monday 08:30` contains an instruct verb, so
 *     `isFounderInstruct` was true and it reached `founder_instruct`, which
 *     reserves a run and enqueues ONE IMMEDIATE mission whose goal is the
 *     literal typed string, prefix and all. The founder read "Instruction
 *     queued on the linked machine."
 *   · `Schedule: post the changelog / monday 09:00` carries no such verb, so it
 *     reached `founder_query` and got the generic capability menu.
 *
 * One syntax, two wrong answers, and neither said the schedule did not take. The user
 * finds out on the Monday the user needed it.
 *
 * WHY REFUSE RATHER THAN EXECUTE, which is the whole design question. A
 * `schedules` row is owned by one `agent_id`, and the tick resolves repo and
 * executor FROM that agent. This rail is nobody's room. A schedule created here
 * would have to invent an owner or carry none — and a row with no owner is
 * rendered in an employee's room as belonging to someone else. Inventing an
 * owner is the §38 fiction; refusing, and naming the room where the command
 * works, is not.
 *
 * WHY THE COPY LIVES HERE AND NOT INLINE IN THE COMPONENT. A test that greps a
 * component for a string stays green against `if (false && …)` and against a
 * comment that merely contains the words. A caller renders this; a test can RUN
 * it. That is the difference between a guard and a description of one.
 *
 * @param {string} raw
 * @returns {{ text: string, cite: string } | null} null when this is not schedule grammar
 */
export function railScheduleRefusal(raw) {
  const t = String(raw || "").trim();
  if (!t) return null;

  const retireToken = parseRetireScheduleCommand(t);
  if (retireToken) {
    return {
      text: `Nothing was retired — "${retireToken}" was not looked up here.`
        + " A standing instruction is retired in the room that set it, and this"
        + " rail is nobody's room. Open People, pick that employee, and type"
        + ` "Retire: ${retireToken}" in their chat.`,
      cite: "Retire · refused · wrong door",
    };
  }

  /* Any `Schedule:` prefix, well-formed or not. A malformed one must not fall
   * through either: the next two consumers are the instruct lane and the
   * company menu, and both answer it as something else. `EmployeeChatView`
   * follows the same doctrine — it refuses an unparseable prefix rather than
   * letting it become a work order. */
  if (SCHEDULE_PREFIX.test(t)) {
    return {
      text: "Nothing was scheduled and nothing was queued."
        + " A standing instruction belongs to one employee, and this rail is"
        + " nobody's room — one set here would carry no owner."
        + " Open People, pick the employee who should carry it, and set it in"
        + " their chat: Schedule: <what to do> / daily 09:00 — or / monday 08:30.",
      cite: "Schedule · refused · wrong door",
    };
  }
  return null;
}

/**
 * First pending approval id from an OS snapshot — for teaching Judgment format.
 * @param {object|null|undefined} snapshot
 * @returns {string|null}
 */
export function pendingApprovalIdFromSnapshot(snapshot) {
  const judgment = snapshot?.judgment || snapshot?.brief?.judgment || null;
  const items = Array.isArray(judgment?.items) ? judgment.items : [];
  for (const item of items) {
    if (item?.kind === "approval") {
      const id = String(item.approval_id || item.id || "").trim();
      if (id) return id;
    }
  }
  return null;
}

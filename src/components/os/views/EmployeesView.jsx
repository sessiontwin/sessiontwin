import {
  employeeState,
  deptLabel,
  missionHonestyLine,
} from "../../../lib/os-presentation.js";
import { hiredEmployees, UNKNOWN } from "../../../lib/honest-display.js";
import { lookPortraitSrc } from "../../../lib/look-portrait.js";
import { AGENTS, countSurface } from "./collection-wholeness.js";
import { cardReportedState } from "./DailyBriefView.jsx";

/* A card that reported no state has none to show. `employeeState` FALLS BACK
 * to "waiting" (a mission on the card) or "offline" (none) when a card carries
 * neither `run_state` nor `activity` — and the Supabase plane's
 * `teamFromAgents` writes neither, so every hire there read Offline or Waiting
 * while them first mission ran or had already passed. The Brief's guard
 * (`cardReportedState`) decides; an unreported row is Unknown (§38). */
function rowState(card) {
  return cardReportedState(card) ? employeeState(card) : "unknown";
}

export default function EmployeesView({ team, dataLimits, onOpenEmployee, onChatEmployee, onHire }) {
  const emps = team || [];
  const hired = hiredEmployees(emps);
  /* AND A ROSTER THAT LOADED IS NOT A ROSTER THAT LOADED WHOLE. The agents read
   * is capped at 80 (`OS_BRIEF_CAPS`), `hired` is a FILTER of what came back, and
   * this page prints its length beside the word "employees" — a headcount, which
   * §38 names by name. On a cut read that number is a floor and the company is
   * larger than the page says. The count itself is untouched; what changes is
   * that the page stops describing it as the company. */
  const headcount = countSurface({
    dataLimits,
    key: AGENTS,
    shown: hired.length,
    noun: "employee",
    nounPlural: "employees",
    source: "roster",
    note: "this number is the hired rows inside it",
    question: "How many people this company has hired",
    unknownWord: UNKNOWN,
  });

  /* Absent team means the agents read failed, not that nobody was hired —
   * os-brief-edge writes `snap.team` only when the read succeeded. Telling a
   * staffed founder "No employees yet" and offering a Hire button is the
   * worst version of this defect: it invites them to fix a problem the user does
   * not have, on evidence the product never gathered. */
  if (!Array.isArray(team)) {
    return (
      <>
        <p className="page-kicker">People</p>
        <h1 className="page-title">Who's on.</h1>
        <p className="page-sub">
          Employees could not be read just now, so this list is not a count of your company.
          Nothing was changed.
        </p>
      </>
    );
  }

  if (!hired.length) {
    return (
      <>
        <p className="page-kicker">People</p>
        <h1 className="page-title">Who's on.</h1>
        <p className="page-sub">No employees yet. Hire someone to give the company a person who owns work.</p>
        {/* AND "NO EMPLOYEES YET" IS A CLAIM THE PAYLOAD MAY NOT SUPPORT. The
          * roster read is capped, and `hired` is a filter of it — so a company
          * whose first 80 agent rows are all unhired executors arrives here with
          * `hired.length === 0` while real hires sit past the cap. That is the
          * worst version of this defect for the same reason the unread branch
          * above is: it invites them to fix a problem the user may not have.
          *
          * The sentence above is untouched, and deliberately so — it is the
          * right sentence for the ordinary case, and it is pinned verbatim by
          * `test/employees-view-headcount.test.js` ("empty state is unchanged"),
          * which is spa-test-mender's. The correction rides beside it and only
          * on a payload that said it cut. */}
        {headcount.cut && (
          <p
            data-headcount-truncated="true"
            style={{ margin: "10px 0 0", color: "var(--warn)", fontSize: 13.5, fontWeight: 550 }}
          >
            {`Truncated — the roster read was cut${headcount.cutByText ? ` by ${headcount.cutByText}` : ""},`
              + " so this is not proof the company has nobody."
              + ` How many people this company has hired is ${UNKNOWN}.`}
          </p>
        )}
        {/* This sentence has always said "Hire someone" on a page with no way
          * to do it — the only Hire door was in the sidebar. Telling a founder
          * to take an action and not offering it is the emptiest kind of empty
          * state, so the button below is the door.
          *
          * What it must NOT say is "Hire is one click." The button opens
          * HirePanel, a four-step offer — department, role, details, then
          * "Hire" — and the panel's own copy still reads
          * "Nothing is queued yet." One click is a promise the code does not
          * keep (§38). */}
        {onHire && (
          <button type="button" className="btn btn-primary" onClick={() => onHire(null)}>
            Hire someone
          </button>
        )}
      </>
    );
  }

  const working = hired.filter((e) => ["working", "reviewing"].includes(employeeState(e))).length;

  const sorted = [...hired].sort((a, b) => {
    const order = { working: 0, reviewing: 1, waiting: 2, blocked: 3, idle: 4, offline: 5, unknown: 8 };
    const da = order[rowState(a)] ?? 9;
    const db = order[rowState(b)] ?? 9;
    if (da !== db) return da - db;
    return String(a.name || "").localeCompare(String(b.name || ""));
  });

  return (
    <>
      <p className="page-kicker">People</p>
      <h1 className="page-title">Who's on.</h1>
      <div className="page-head-actions">
        {/* "Super Agents and Chat sit under this door" is true — they are the
          * two People items in NAV_GROUPS. The count keeps its noun: a bare
          * "{n} hired" invites the reader to supply their own unit, and the
          * number is employees.
          *
          * Giving the number a noun gave it a plural, and this branch runs only
          * when `hired.length >= 1` — so the state immediately after onboarding,
          * one employee, printed the count against the plural noun. The count is
          * right and the sentence is wrong, which is the version a founder
          * trusts least: `workspace/index.ts:4222` already writes
          * `decision${n === 1 ? "" : "s"}`.
          *
          * The count and the noun stay in SEPARATE expressions on purpose. A
          * ternary whose branch is the finished phrase — "1 employee" — puts a
          * digit next to a headcount noun in the source, which is exactly what
          * `test/no-fabricated-metrics.test.js` [invented-headcount] refuses,
          * and it is right to: that is how a written-in headcount looks. The
          * number here is only ever `hired.length`. */}
        <p className="page-sub">
          Super Agents and Chat sit under this door.{" "}
          {hired.length} {hired.length === 1 ? "employee" : "employees"} · {working} currently working.
        </p>
        {onHire && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onHire(null)}>
            Hire
          </button>
        )}
      </div>
      {/* OUTSIDE the sentence above, and outside `.page-head-actions`, for two
        * separate reasons that happen to agree.
        *
        * The honest one: this belongs before the list, where a reader meets the
        * count, and `.page-head-actions` is a row that holds a subtitle and a
        * button — a third child would re-lay it out on every roster, including
        * the whole ones.
        *
        * The mechanical one: `test/the-headcount-agrees-with-its-noun.test.js`
        * lifts that one `<p>` out of this file and renders it standalone with
        * `{ hired, working }` and nothing else. Any variable added inside it
        * would throw in that harness — so the guard someone earned stays green,
        * and the correction sits beside the sentence instead of inside it. */}
      {headcount.cut && (
        <p
          data-headcount-truncated="true"
          data-wholeness={headcount.wholeness}
          style={{ margin: "0 0 12px", color: "var(--warn)", fontSize: 13.5, fontWeight: 550 }}
        >
          {headcount.sentence}
        </p>
      )}
      <div className="people-list">
        {sorted.map((e) => {
          const st = rowState(e);
          return (
            <button
              type="button"
              className="job"
              key={e.agent_id || e.executor_id || e.name}
              aria-label={onChatEmployee ? `Open chat with ${e.name}` : `Open ${e.name}`}
              onClick={() => (onChatEmployee ? onChatEmployee(e) : onOpenEmployee(e))}
            >
              <img src={lookPortraitSrc(e)} alt="" />
              <div>
                <b>{e.name}</b>
                <p>{e.role || "Agent"} · {deptLabel(e.department_id)}</p>
              </div>
              {/* A PERSON WITH A STATE, NEVER A DECORATIVE ONE.
                *
                * This span used to read `onChatEmployee ? "Open chat" : …`, and
                * `OS.runtime.jsx` always passes `onChatEmployee` — so on the
                * shipped People page EVERY row's status slot said "Open chat"
                * and NOT ONE employee's state was rendered anywhere. The sort
                * directly above has always ordered this list by
                * `employeeState`, so the page was arranged by a fact it then
                * refused to show: a founder saw working, blocked and offline
                * people in a deliberate order with nothing to read the order
                * by. The state was measured and thrown away at the last line.
                *
                * `missionHonestyLine` is the same pair Overview, Missions and
                * Detail print — run word plus grade word — so People cannot
                * become a second opinion about one employee. The door is not
                * lost: the whole row is the button, and the arrow says so.
                * `aria-label` carries what the words used to. */}
              <span className={`st ${st}`} data-employee-state={st}>
                {st === "unknown" ? UNKNOWN : missionHonestyLine(e)}
                {onChatEmployee ? " →" : ""}
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
}

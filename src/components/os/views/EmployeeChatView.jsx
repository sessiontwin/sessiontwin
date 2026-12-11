import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createObjective,
  fetchFounderInstruct,
  fetchFounderQuery,
  approveDecision,
  fetchEmployeeChat,
  appendEmployeeChatMessage,
  appendEmployeeChatEffect,
  startMachineMission,
  fetchMissionDetail,
  createSchedule,
  listSchedules,
  retireSchedule,
  composeCommand,
  routeQuestion,
  DRAFT_PR_EXPLAIN,
  DRAFT_PR_LABEL,
  DRAFT_PR_NOT_HERE,
  DRAFT_PR_PUSHES,
  draftPrQueuedLine,
  withDraftPr,
} from "../../../lib/os-api.js";
import { answerDidNotDo, formatCitations } from "../../../lib/os-ui.js";
import { UNKNOWN, hiredEmployees } from "../../../lib/honest-display.js";
import {
  parseObjectiveFromChat,
  parseJudgmentFromChat,
  parseScheduleFromChat,
  isWhatMattersQuery,
  isSoftConsentAttempt,
  isRetireScheduleRequest,
  parseRetireScheduleCommand,
  pendingApprovalIdFromSnapshot,
} from "../../../lib/founder-home.js";
import { isFounderInstruct } from "../../../../base44/shared/founder-orchestrator.js";
import {
  employeeExecutorKind,
  formatMissionReport,
  formatWorkQueuedReply,
  resolveWorkRepo,
  shouldQueueClaudeWork,
} from "../../../lib/employee-work-order.js";
import {
  employeeState,
  deptLabel,
  reportedEmployeeState,
  reportedRunLine,
} from "../../../lib/os-presentation.js";
import { chatWatchSettled, employeeContextFacts } from "../../../lib/employee-chat-context.js";
import { BAR_CHOICES, NO_BAR, barChoice, composeDoneWhenBar } from "../../../lib/employee-chat-bar.js";
import { answerEmployeeQuestion, classifyEmployeeQuestion } from "../../../lib/employee-chat-facts.js";
import { MISSION_POLL_MS } from "../../../lib/mission-liveness.js";
import { lookPortraitSrc } from "../../../lib/look-portrait.js";
import {
  agentKey,
  sortChatRoster,
  filterChatRoster,
  getChatSeenMap,
  markChatSeen,
  threadIsUnread,
  getChatAnalytics,
  recordChatAnalytics,
  formatChatAnalytics,
  chatAnalyticsTitle,
} from "../../../lib/employee-chat-quality.js";

function openerFor(agent) {
  const name = agent?.name || "this employee";
  if (agent?.needs_founder) {
    return `${name} needs your judgment. Instruct them here, or open Needs You for the formal decision.`;
  }
  if (agent?.mission) {
    return `${name} is on “${agent.mission}”. Instructions here become work for them — or an honest refusal if the company cannot apply them yet.`;
  }
  return `${name} has no active mission in this window. Tell them what to build — Claude on this machine will pick it up if they are a Claude employee.`;
}

/* One spelling of the Schedule: prefix, read twice: by the rung that refuses a
 * malformed schedule, and by the bar guard that has to know a scheduled goal
 * has nowhere to keep a typed done_when. A second copy of this regex is a
 * second thing to forget when the Hebrew spelling changes. */
const SCHEDULE_PREFIX = /^(?:schedule|תזמון)\s*[:：]/i;

/* `line` is the fate of the chat line itself, kept apart from `status` — the
 * effect's own word. A reply can report an effect the server confirmed while
 * its line was never seen written; folding the two into one word made the
 * effect read "not confirmed" and invited them to send it again (audit F133). */
function statusCite(cite, status, line) {
  const base = cite || "";
  const said = !status || status === "recorded" ? base : (base ? `${base} · ${status}` : status);
  if (!line) return said;
  return said ? `${said} · line ${line}` : `line ${line}`;
}

/**
 * People · Chat — per-employee instruction thread.
 * Sibling to Employees (roster) and Elena (company CoS).
 * Wave 4: sort / unread / local analytics / a11y.
 */
/* A card that reported no state has none to show (§38). `employeeState`
 * falls back to "waiting"/"offline" when a card carries neither `run_state`
 * nor `activity`, which is every card the Supabase plane's `teamFromAgents`
 * builds — so the header said Offline about a hire whose mission was running.
 *
 * The rule lives in `src/lib/os-presentation.js` (`cardReportedState`, beside
 * `employeeState`), where the context rail and the ⌘K picker read it too. It
 * is re-exported here under its old name because
 * `test/a-stateless-roster-card-is-not-offline.test.js` pins Chat's guard to
 * the Brief's over every field combination. */
export { cardReportedState as chatCardReported } from "../../../lib/os-presentation.js";

const chatRowState = reportedEmployeeState;
const chatStatusLine = reportedRunLine;

export default function EmployeeChatView({
  team,
  client,
  workspaceId,
  snapshot,
  selectedAgentId,
  draft,
  draftFrom,
  onDraftConsumed,
  onSelectAgent,
  onOpenEmployee,
  onOpenMission,
  onEffectComplete,
  onFindPerson,
  onHire,
}) {
  // A conversation that failed to load is not an empty one; see the catch below.
  const [threadError, setThreadError] = useState(false);
  const [filter, setFilter] = useState("");
  const [threads, setThreads] = useState({});
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadingThread, setLoadingThread] = useState(false);
  const [seenMap, setSeenMap] = useState(() => getChatSeenMap(workspaceId));
  const [analytics, setAnalytics] = useState(() => getChatAnalytics(workspaceId));
  const threadRef = useRef(null);
  const composerRef = useRef(null);
  const searchRef = useRef(null);
  const loadedRef = useRef(new Set());
  const [watch, setWatch] = useState(null);
  /* The last progress line the watch has CLAIMED, updated synchronously before
   * any await — see the watch effect below. A ref, so an effect re-run cannot
   * read a stale copy out of its closure. */
  const watchSeenRef = useRef(null);
  /* The mission id whose watch has SETTLED — final report or settled status
   * (`chatWatchSettled`). The effect below never starts an interval for it
   * again: the final line moves `lastText`, which re-runs the effect, and
   * before this the re-run polled a finished mission every 5 s for as long as
   * the tab stayed open. */
  const watchSettledRef = useRef(null);
  /* "How will we know it is done?" — the founder's half of a typed done_when.
   * Three pieces of state and nothing else: the two honest answers this system
   * can grade both fit in a kind plus at most two fields. Default NO_BAR, so a
   * message sent without touching this control carries exactly what every
   * message carried before today: no done_when at all. */
  const [barKind, setBarKind] = useState(NO_BAR);
  const [barPath, setBarPath] = useState("");
  const [barPattern, setBarPattern] = useState("");
  /* "Open a draft pull request when it passes" — per message, like the bar,
   * and default off: untouched, the send carries no `draft_pr` key at all. */
  const [draftPr, setDraftPr] = useState(false);

  useEffect(() => {
    setSeenMap(getChatSeenMap(workspaceId));
    setAnalytics(getChatAnalytics(workspaceId));
    loadedRef.current = new Set();
  }, [workspaceId]);

  const unreadKeys = useMemo(() => {
    const set = new Set();
    for (const [id, msgs] of Object.entries(threads)) {
      if (threadIsUnread(msgs, seenMap[id])) set.add(id);
    }
    return set;
  }, [threads, seenMap]);

  /* The hired team only — the list People shows. The snapshot re-reads
   * archived agents a mission still names (`hired: false`), and offering one
   * here made a retired employee someone the user could instruct (audit F17). */
  const emps = useMemo(
    () => sortChatRoster(hiredEmployees(team), { unreadKeys }),
    [team, unreadKeys],
  );

  const selected = useMemo(() => {
    if (!emps.length) return null;
    if (selectedAgentId) {
      const hit = emps.find((e) => agentKey(e) === selectedAgentId);
      if (hit) return hit;
      // Deep link / CTA pointed at someone not on this roster — do not invent.
      return null;
    }
    // No selection yet: default to first roster row for an empty Chat entry.
    return emps[0];
  }, [emps, selectedAgentId]);

  const selectedKey = agentKey(selected);

  useEffect(() => {
    if (!workspaceId || !selectedKey) return;
    markChatSeen(workspaceId, selectedKey);
    setSeenMap(getChatSeenMap(workspaceId));
    // Focus composer after selecting a person (desktop + mobile parity).
    const t = window.setTimeout(() => composerRef.current?.focus?.(), 40);
    return () => window.clearTimeout(t);
  }, [workspaceId, selectedKey]);

  const persistFounder = useCallback(async (agentId, msg) => {
    if (!client || !workspaceId || !agentId || !msg?.text) return null;
    try {
      const res = await appendEmployeeChatMessage(client, workspaceId, {
        agentId,
        text: msg.text,
        cite: msg.cite || "Chat · founder",
      });
      if (res?.error) return null;
      return res?.message || null;
    } catch {
      return null;
    }
  }, [client, workspaceId]);

  const persistEffect = useCallback(async (agentId, msg) => {
    if (!client || !workspaceId || !agentId || !msg?.text) return null;
    try {
      const res = await appendEmployeeChatEffect(client, workspaceId, {
        agentId,
        text: msg.text,
        cite: msg.cite,
        role: msg.role === "system" ? "system" : "employee",
        effect: msg.effect || { kind: msg.status === "refused" ? "refuse" : "recorded" },
      });
      if (res?.error) return null;
      return res?.message || null;
    } catch {
      return null;
    }
  }, [client, workspaceId]);

  useEffect(() => {
    if (!selectedKey || !client || !workspaceId) return;
    if (loadedRef.current.has(selectedKey)) return;
    let cancelled = false;
    /* Has THIS run reached a known outcome — a thread written, or a failure
     * caught? A run that has not is still in flight, and an in-flight run that
     * the user walks away from is abandoned: it will never write anything. See the
     * cleanup at the bottom, which is where that is put right. */
    let settled = false;
    /* `loadedRef` means "a fetch for this thread is in flight or has
     * SUCCEEDED" — it is dropped again in the catch below. Marking a key
     * loaded before the fetch and leaving it there on failure meant a thread
     * whose load failed was never fetched again for the life of the mounted
     * view: leaving the person and coming back rendered a silent empty
     * conversation, because the only affordance that could retry was the one
     * that early-returns here, and the honest banner had already been reset
     * by the visit in between. Measured: Sarah → Blake → Sarah gave two
     * fetches and an empty, un-bannered thread on the third screen. */
    loadedRef.current.add(selectedKey);
    setThreadError(false);
    setLoadingThread(true);
    (async () => {
      try {
        const res = await fetchEmployeeChat(client, workspaceId, selectedKey);
        /* Stays BELOW the `cancelled` check on purpose: a response that lands
         * for a thread the user has already left writes nothing, so it did not load
         * anything either, and must not count as a loaded thread. */
        if (cancelled) return;
        settled = true;
        const remote = Array.isArray(res?.messages) ? res.messages : [];
        if (remote.length) {
          setThreads((prev) => ({ ...prev, [selectedKey]: remote }));
          return;
        }
        setThreads((prev) => {
          if (prev[selectedKey]?.length) return prev;
          return {
            ...prev,
            [selectedKey]: [{
              role: "employee",
              text: openerFor(selected),
              cite: "Chat · opener",
              status: "recorded",
            }],
          };
        });
      } catch {
        settled = true;
        /* Before the `cancelled` check: a load that failed must be
         * retryable whether or not the user had already navigated away. */
        loadedRef.current.delete(selectedKey);
        if (cancelled) return;
        /* This used to synthesise the same opener the success path writes, so
         * a conversation that FAILED to load was indistinguishable from one
         * that had never happened. The founder cannot tell whether their history
         * is gone, unloaded, or never existed — and the product had quietly
         * chosen the most reassuring of the three for them.
         *
         * The opener above is honest: it is written when the fetch succeeded
         * and returned nothing. Here nothing is known, so it says that. */
        setThreadError(true);
      } finally {
        if (!cancelled) setLoadingThread(false);
      }
    })();
    return () => {
      cancelled = true;
      /* The catch fixed this hole for a read that FAILED. The success path had
       * the same hole from the other side: it early-returns on `cancelled`
       * while `loadedRef` still holds the key, so a read the user navigated away
       * from mid-flight left the thread marked loaded for the life of the
       * mounted view. Coming back early-returned at
       * `loadedRef.current.has(selectedKey)` — no fetch, no error, no banner —
       * and their real conversation rendered EMPTY: indistinguishable from
       * someone the user has never messaged, with their next message landing on top of
       * history the user cannot see. Measured, Sarah → Blake → Sarah with Sarah's
       * read slower than the dwell on Blake: fetches ["ag-sarah","ag-blake"],
       * Sarah's screen {messages: 0, banner: false}. React 18 StrictMode's
       * double mount in dev is the same shape.
       *
       * The `cancelled` guards above stay exactly as they are — a late response
       * may not write state for a thread the user has left. This only says that an
       * abandoned read is not a loaded one. */
      if (!settled) loadedRef.current.delete(selectedKey);
    };
  }, [selectedKey, selected, client, workspaceId]);

  useEffect(() => {
    if (!draft) return;
    setInput(draft);
    onDraftConsumed?.();
  }, [draft, onDraftConsumed]);

  useEffect(() => {
    const el = threadRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [threads, selectedKey, busy, loadingThread]);

  const filtered = useMemo(
    () => filterChatRoster(emps, filter),
    [emps, filter],
  );

  const working = emps.filter((e) => ["working", "reviewing"].includes(employeeState(e))).length;
  const needsYouCount = emps.filter((e) => e.needs_founder).length;
  const unreadCount = unreadKeys.size;
  const messages = threads[selectedKey] || [];
  const ctx = employeeContextFacts(selected);
  const analyticsLine = formatChatAnalytics(analytics);

  /* The bar the user has stated, graded by the SAME function the
   * `start_machine_mission` gate runs (`composeDoneWhenBar` calls
   * `validateTypedDoneWhen`). Recomputed on every keystroke so the sentence
   * under the control is what would actually be sent, not a promise about it. */
  const bar = useMemo(
    () => withDraftPr(composeDoneWhenBar({
      kind: barKind, path: barPath, pattern: barPattern, department: selected?.department_id ?? "",
    }), draftPr),
    [barKind, barPath, barPattern, draftPr, selected?.department_id],
  );
  /* A bar is per-message: it is consumed by the mission it was stated for. It
   * is cleared only after a mission row actually came back, so a queue that
   * failed leaves their exactly what the user typed, to send again. */
  const clearBar = useCallback(() => {
    setBarKind(NO_BAR);
    setBarPath("");
    setBarPattern("");
    setDraftPr(false);
  }, []);
  const barSpec = barChoice(barKind);
  /* Only a Claude employee can take build work from this chat
   * (`shouldQueueClaudeWork`), and a bar only attaches to build work. Offering
   * the control beside someone who can never use it is offering something that
   * cannot happen — §38. */
  const barOffered = employeeExecutorKind(selected) === "claude";
  /* A bar is stated for ONE employee and one message. Walking to another
   * person must not carry it across, visibly or otherwise: the user would be
   * refused, or graded, on a sentence the user typed for somebody else. */
  useEffect(() => { clearBar(); }, [selectedKey, clearBar]);

  const append = useCallback((agentId, ...msgs) => {
    setThreads((prev) => ({
      ...prev,
      [agentId]: [...(prev[agentId] || []), ...msgs],
    }));
  }, []);

  /**
   * Restate a bubble that was appended optimistically once the write's fate is
   * known. §38: a row we did not see written is not a row we may show as
   * written. The bubble is matched by object identity, so a message the founder
   * sent twice does not relabel the wrong copy. `field` is "line" when only the
   * chat line's own write is being restated, not the effect it reports.
   */
  const restate = useCallback((agentId, msg, status, field = "status") => {
    setThreads((prev) => ({
      ...prev,
      [agentId]: (prev[agentId] || []).map((m) => (m === msg ? { ...m, [field]: status } : m)),
    }));
  }, []);

  useEffect(() => {
    if (!watch?.missionId || !client || !workspaceId) return undefined;
    if (watchSettledRef.current === watch.missionId) return undefined;
    let cancelled = false;
    let timer = null;
    /* ONE READ AT A TIME, AND ONE CLAIM PER LINE (audit F21). The interval
     * fires every 5 s whether or not the last read returned, and a read can
     * take up to the 60 s client timeout. The dedupe used to compare against
     * `watch.lastText` in this closure, which only moves after the write, a
     * setWatch and a re-render — so two reads landing with the same new step
     * both passed it, and both appended the bubble and persisted a row. A
     * tick now skips while a read is out, and the line is claimed in
     * `watchSeenRef` synchronously, before any await, so neither an overlapping
     * read nor a re-run of this effect can write it twice. */
    let inFlight = false;
    if (watchSeenRef.current?.missionId !== watch.missionId) {
      watchSeenRef.current = {
        missionId: watch.missionId,
        text: watch.lastText,
        seq: watch.lastSeq ?? null,
      };
    }
    const tick = async () => {
      if (inFlight) return;
      inFlight = true;
      let detail;
      try {
        detail = await fetchMissionDetail(client, workspaceId, watch.missionId).catch(() => null);
      } finally {
        inFlight = false;
      }
      if (cancelled || !detail || detail.error) return;
      const report = formatMissionReport(detail);
      /* Decided before the dedupe below and before a null report returns: a
       * cancelled mission has no line, and a final line seen twice is still
       * final. The interval is cleared here; the ref keeps a re-run of this
       * effect from starting another one for the same mission. */
      if (chatWatchSettled(detail, report)) {
        watchSettledRef.current = watch.missionId;
        clearInterval(timer);
      }
      if (!report) return;
      /* Dedupe on text ALONE swallowed steps: `formatMissionReport` returns a
       * `seq` precisely so two consecutive steps with the same title still
       * advance the thread — and this caller never read it. Same text with a
       * new seq is new work, not a repeat. */
      const seen = watchSeenRef.current;
      if (!seen || seen.missionId !== watch.missionId) return;
      const seqAdvanced = report.seq != null && report.seq !== seen.seq;
      if (report.text === seen.text && !seqAdvanced) return;
      watchSeenRef.current = { missionId: watch.missionId, text: report.text, seq: report.seq ?? seen.seq };
      const msg = {
        role: "employee",
        text: report.text,
        cite: "Claude · this machine",
        status: report.status,
        effect: { mission_id: watch.missionId },
      };
      append(watch.agentId, msg);
      // Verify writes the Verdict line. Do not persist a second copy from the tab.
      if (!(report.done && detail.verdict)) {
        await persistEffect(watch.agentId, msg);
      }
      setWatch((prev) => (prev && prev.missionId === watch.missionId
        ? { ...prev, lastText: report.text, lastSeq: report.seq ?? prev.lastSeq ?? null, done: report.done }
        : prev));
      if (report.done) onEffectComplete?.();
    };
    // One cadence for the whole product — mission-liveness.js owns the number.
    timer = setInterval(tick, MISSION_POLL_MS);
    void tick();
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [watch?.missionId, watch?.agentId, watch?.lastText, watch?.lastSeq, client, workspaceId, append, persistEffect, onEffectComplete]);

  const send = useCallback(async (raw) => {
    const q = String(raw || "").trim();
    if (!q || !selectedKey || busy) return;
    if (!client || !workspaceId) {
      append(selectedKey,
        /* There is no workspace to write to, so this turn was NOT recorded —
         * saying "recorded" here was the product telling them a thing it knew
         * to be untrue, one line above its own refusal. */
        { role: "user", text: q, status: "not recorded" },
        { role: "employee", text: "Workspace not ready — sign in and open Company OS again.", cite: "Chat", status: "refused" },
      );
      return;
    }

    /* NOT "recorded". The write has not been made yet, let alone seen, and
     * "recorded" is the one status `statusCite` prints no qualifier for — so
     * for the whole in-flight window (up to 60s against a slow plane) the user read
     * an ordinary saved turn for a row nothing had looked at. "not confirmed"
     * is exactly true here — the request is out and no confirmation has come
     * back — and it is quiet: a word in the cite line, not an error. It becomes
     * "recorded" below, when the write is actually observed. */
    const userMsg = { role: "user", text: q, status: "not confirmed" };
    append(selectedKey, userMsg);
    /* NOT `void`. The employee's reply is graded on what the server answered
     * (`reply()` below awaits `persistEffect` and reads its status) and the
     * founder's own words were not: they rendered as an ordinary saved turn
     * while nothing had looked at the write. The user could close the tab believing
     * the user had instructed someone and reopen to find the user never said it.
     * `persistFounder` resolves null for every failure it swallows, so a null
     * is the only signal there is — and it is now on the bubble. */
    const founderWrite = persistFounder(selectedKey, userMsg).then((saved) => {
      if (!saved) restate(selectedKey, userMsg, "not confirmed");
      // The only place "recorded" is earned: a row came back.
      else restate(selectedKey, userMsg, "recorded");
      return saved;
    });
    setInput("");
    setBusy(true);

    const name = selected?.name || "Employee";
    const scoped = q.includes(name) ? q : `For ${name}: ${q}`;

    const reply = async (msg, meta = {}) => {
      append(selectedKey, msg);
      const saved = await persistEffect(selectedKey, msg);
      /* The same rule as their own turn: a line we did not see written is not
       * shown as written — it is gone on the next reload. But only the LINE:
       * `msg.status` may be an effect the server already confirmed ("applied",
       * "queued", "refused", a schedule "recorded"), and calling that "not
       * confirmed" would invite a re-send that duplicates it (audit F133). */
      if (!saved) restate(selectedKey, msg, "not confirmed", "line");
      const status = saved?.status || msg.status || "recorded";
      setAnalytics(recordChatAnalytics(workspaceId, {
        status,
        instruct: Boolean(meta.instruct),
      }));
    };

    try {
      /* TWO RUNGS BEFORE EVERY OTHER, BECAUSE A DROPPED BAR IS A LIE ABOUT
       * WHAT WILL BE GRADED.
       *
       * The first: the user stated a bar and has not finished it, or the plane
       * would refuse it. Refuse at the keyboard, in their words, rather than
       * letting `start_machine_mission` 400 after the message is out — the
       * whole point of computing `bar` on every keystroke.
       *
       * The second: a bar only has somewhere to live on a machine mission.
       * `missions.done_when_typed` is the only column in this product that
       * holds one; an objective row, a schedule row, an approval and a
       * question answered from the ledger have nowhere to put it. Sending
       * anyway would silently grade nothing while the user believed the user had set a
       * bar, which is the defect class this control exists to end. */
      if (bar.state === "incomplete" || bar.state === "refused") {
        await reply({
          role: "system",
          text: bar.say,
          cite: "Bar · not sent",
          status: "refused",
          effect: { kind: "refuse" },
        });
        return;
      }
      /* WHICH RUNG WILL CONSUME THIS MESSAGE. `shouldQueueClaudeWork` alone is
       * not the answer: "Schedule: post the changelog / daily 09:00" passes it
       * and is then eaten by the schedule rung below, whose table stores
       * done_when as a verifier NAME with nowhere to put a path — the same
       * reason `schedule_create` refuses a typed bar by name on the Edge
       * (`typed_done_when_not_on_schedules`). Every consumer that sits above
       * the machine-mission rung is named here, and
       * `test/the-door-a-founder-types-into-can-state-the-bar.test.js` drives
       * the real handler over one message per rung, so a rung added above this
       * one without a line here turns that file red rather than dropping a bar
       * the user stated. */
      const barTravels = shouldQueueClaudeWork(q, selected).ok
        && !SCHEDULE_PREFIX.test(q)
        && !parseScheduleFromChat(q)
        && !parseRetireScheduleCommand(q)
        && !isRetireScheduleRequest(q)
        && !isSoftConsentAttempt(q)
        && !isWhatMattersQuery(q);
      if (bar.state !== "none" && !barTravels) {
        await reply({
          role: "system",
          text: "A bar only attaches to build work for Claude on this machine — nothing else in this "
            + "chat has anywhere to keep it. Say what to build, or clear the bar and send this as it is.",
          cite: "Bar · not sent",
          status: "refused",
          effect: { kind: "refuse" },
        });
        return;
      }
      /* The same rule for their draft-PR answer: only a machine mission has a
       * `draft_pr` column. Sending anyway would open nothing while the user
       * believed the user had asked. */
      if (bar.draftPr && !barTravels) {
        await reply({
          role: "system",
          text: DRAFT_PR_NOT_HERE,
          cite: "Draft PR · not sent",
          status: "refused",
          effect: { kind: "refuse" },
        });
        return;
      }

      const objective = parseObjectiveFromChat(q);
      if (objective) {
        const withDept = {
          ...objective,
          ...(selected?.department_id && !objective.department_id
            ? { department_id: selected.department_id }
            : {}),
        };
        const res = await createObjective(client, workspaceId, withDept);
        if (res?.error) throw new Error(res.error);
        await reply({
          role: "employee",
          text: res?.next
            || `Objective recorded for the company. ${name} will pick it up when the lead plans — nothing has run yet.`,
          cite: withDept.target ? "Objective · target set" : "Objective · recorded",
          status: "recorded",
          effect: res?.objective_id || res?.objective?.id
            ? { objective_id: res.objective_id || res.objective.id }
            : { kind: "recorded" },
          // Without an objective id, server forces system (no employee voice spoof).
        });
        onEffectComplete?.();
        return;
      }

      const judgment = parseJudgmentFromChat(q);
      if (judgment) {
        const res = await approveDecision(client, judgment.approvalId, judgment.answer);
        if (res?.error) throw new Error(res.error);
        const notDone = answerDidNotDo(res);
        await reply({
          role: "employee",
          text: notDone.length
            ? `Judgment recorded: ${judgment.answer}. ${notDone.join(" ")}`
            : `Judgment recorded: ${judgment.answer}.`,
          cite: `Needs You · ${judgment.approvalId.slice(0, 8)}…`,
          status: "applied",
          effect: { approval_id: judgment.approvalId },
        });
        onEffectComplete?.();
        return;
      }

      /* Stage 2 (2026-08-29): a standing instruction from the chat.
       * `Schedule: <goal> / daily 09:00` creates immediately — a typed
       * command IS the declared intent, the same doctrine as `Objective:`
       * and Social's "the time is the approval". This rung sits BEFORE
       * soft-consent so a bare "yes" can never create one. */
      /* A Schedule: prefix that fails to parse must NOT fall through — the
       * next consumer is the work-order gate, and a malformed schedule
       * silently becoming a Claude work order is the opposite of declared
       * intent. Refused with the format, like soft-consent is. */
      const schedulePrefixed = SCHEDULE_PREFIX.test(q);
      const schedule = parseScheduleFromChat(q);
      if (schedulePrefixed && !schedule) {
        await reply({
          role: "system",
          text: "Could not read that schedule. Use: Schedule: <what to do> / daily 09:00 — or / monday 08:30.",
          cite: "Schedule · refused",
          status: "refused",
          effect: { kind: "refuse" },
        });
        return;
      }
      if (schedule) {
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
        const res = await createSchedule(client, workspaceId, {
          goal: schedule.goal,
          weekday: schedule.weekday,
          hour: schedule.hour,
          minute: schedule.minute,
          timezone,
          agent_id: selected.agent_id || selected.id,
          repo: resolveWorkRepo(selected, snapshot),
        });
        if (res?.error) {
          await reply({
            role: "system",
            text: res.error,
            cite: "Schedule · refused",
            status: "refused",
            effect: { kind: "refuse" },
          });
          return;
        }
        const label = res?.schedule?.label || "";
        await reply({
          role: "employee",
          text: `Standing instruction set — ${label}: “${schedule.goal}”. `
            + "Each due time enqueues one run for Claude on this machine; if the machine is offline the run stays queued and says so. "
            + "Say “schedules” here to see it, and “Retire: <id>” to stop it.",
          cite: `Schedule · ${label}`,
          status: "recorded",
          effect: { kind: "recorded" },
        });
        onEffectComplete?.();
        return;
      }

      /* Retiring a standing instruction. The chat that creates one is the
       * only place that promises you can stop it, so it is where stopping
       * lives — `listSchedules`/`retireSchedule` existed with zero importers
       * and no screen ever reached them (measured 2026-09-04). */
      const retireToken = parseRetireScheduleCommand(q);
      if (retireToken) {
        const listed = await listSchedules(client, workspaceId);
        const rows = (listed?.schedules || []).filter((r) => r.active);
        const hit = rows.filter((r) => String(r.id).startsWith(retireToken));
        if (hit.length !== 1) {
          await reply({
            role: "system",
            text: hit.length === 0
              ? `No active standing instruction here starts with “${retireToken}”. Say “schedules” to list them.`
              : `“${retireToken}” matches ${hit.length} of them. Use more of the id.`,
            cite: "Schedule · not retired",
            status: "refused",
            effect: { kind: "refuse" },
          });
          return;
        }
        const res = await retireSchedule(client, workspaceId, hit[0].id);
        if (res?.error) {
          await reply({
            role: "system",
            text: res.error,
            cite: "Schedule · refused",
            status: "refused",
            effect: { kind: "refuse" },
          });
          return;
        }
        await reply({
          role: "employee",
          /* The server deactivates rather than deletes, and says so: work
           * already enqueued keeps running. Repeat that here — a founder who
           * reads "retired" and finds a run in flight was told wrong. */
          text: `Retired — ${hit[0].label}: “${hit[0].goal}”`
            + (hit[0].agent_id === (selected?.agent_id || selected?.id) ? "" : " (another employee’s)")
            + ". It will not enqueue again. "
            + (res?.kept || "Work already enqueued from this instruction keeps running."),
          cite: `Schedule · retired · ${String(hit[0].id).slice(0, 8)}`,
          status: "recorded",
          effect: { kind: "recorded" },
        });
        onEffectComplete?.();
        return;
      }

      if (isRetireScheduleRequest(q)) {
        const listed = await listSchedules(client, workspaceId);
        if (listed?.error) {
          await reply({
            role: "system",
            text: listed.error,
            cite: "Schedules · refused",
            status: "refused",
            effect: { kind: "refuse" },
          });
          return;
        }
        const rows = (listed?.schedules || []).filter((r) => r.active);
        await reply({
          role: "employee",
          text: rows.length === 0
            ? "No standing instructions are active in this workspace."
            /* Workspace-wide on purpose — a founder asking "schedules" wants
             * every rhythm running in their company, not only this employee's.
             * But an unlabelled list read inside ONE employee's chat implies
             * they are all his, so each row names its owner. Flagged by an
             * audit of this handler on the day it was written. */
            : `${rows.length} active in this company:\n`
              + rows.map((r) => {
                const owner = r.agent_id === (selected?.agent_id || selected?.id)
                  ? name
                  : ((team || []).find((a) => (a.agent_id || a.id) === r.agent_id)?.display_name || "another employee");
                return `- ${String(r.id).slice(0, 8)} — ${owner} — ${r.label}: “${r.goal}”`;
              }).join("\n")
              + "\nSay “Retire: <id>” to stop one.",
          cite: "Schedules",
          status: "recorded",
          effect: { kind: "recorded" },
        });
        return;
      }

      if (isSoftConsentAttempt(q)) {
        const pendingId = pendingApprovalIdFromSnapshot(snapshot);
        await reply({
          role: "system",
          text: pendingId
            ? "Soft consent is not enough. Use Approve: <id> with the Needs You id, or open the decision."
            : "Nothing is queued for judgment right now.",
          cite: pendingId ? `Needs You · ${pendingId.slice(0, 8)}…` : "Judgment",
          status: "refused",
          effect: { kind: "refuse" },
        });
        return;
      }

      if (isWhatMattersQuery(q)) {
        await reply({
          role: "system",
          text: selected?.needs_founder
            ? `${name} is waiting on your judgment — open Needs You or their employee card.`
            : `${name}: ${chatStatusLine(selected)}. Company-level “what matters” is still Elena’s job.`,
          cite: "Chat · scoped",
          status: "recorded",
          effect: { kind: "recorded" },
        });
        return;
      }

      const work = shouldQueueClaudeWork(q, selected);
      if (work.ok) {
        const res = await startMachineMission(client, workspaceId, {
          goal: q,
          agent_id: selected.agent_id || selected.id,
          repo: resolveWorkRepo(selected, snapshot),
          title: `${name}: ${q.slice(0, 80)}`,
          /* THE DEFECT THIS CLOSES (measured 2026-09-17): this call sent no
           * `done_when` at all, so `start_machine_mission` stored NULL and the
           * machine fell back to the repository's whole suite — a bar that
           * grades something unrelated to "add a /login page", on a repo whose
           * suite is not hermetic. The key is omitted, not sent as null, when
           * the user stated no bar: `doneWhenGate` treats absent as "no bar" and
           * every message sent before today behaves byte for byte as it did. */
          ...(bar.typed ? { done_when: bar.typed } : {}),
          /* Their opt-in to a draft PR after a PASS — the key only when the user
           * ticked it, so every other send is byte for byte what it was. */
          ...(bar.draftPr ? { draft_pr: true } : {}),
        });
        if (res?.error) {
          await reply({
            role: "system",
            text: res.error || "Could not queue that for Claude on this machine.",
            cite: "Chat · blocked",
            status: "refused",
            effect: { kind: "refuse" },
          });
          return;
        }
        /* The bar goes into the thread with the queue, so the conversation is
         * the record of what was graded. `bar.say` is `describeTypedDoneWhen`'s
         * sentence — the same words the user read under the composer before the user
         * pressed Send, not a second rendering of the same object. */
        const barText = bar.state === "ready"
          ? `${formatWorkQueuedReply(res)} ${bar.say}`
          : formatWorkQueuedReply(res);
        /* What the plane STORED, not what the box said: `res.draft_pr` is
         * read off the mission row the door wrote. */
        const queuedText = bar.draftPr ? `${barText} ${draftPrQueuedLine(res)}` : barText;
        await reply({
          role: "employee",
          text: queuedText,
          cite: "Claude · queued",
          status: "queued",
          effect: res.mission_id ? { mission_id: res.mission_id } : { kind: "recorded" },
        });
        if (res.mission_id) {
          setWatch({
            agentId: selectedKey,
            missionId: res.mission_id,
            lastText: queuedText,
            done: false,
          });
        }
        clearBar();
        onEffectComplete?.();
        return;
      }
      /* Stage 1 (2026-08-29): a short question is answered from the ledger.
       * `shouldQueueClaudeWork` has returned `reason: "question"` since the
       * work-order gate existed, and nothing consumed it — the question fell
       * through to founder_query, whose fallback names five company topics,
       * none of which is the employee the user is talking to. The facts are
       * already here: mission_detail (verdict, last_error, steps) and the
       * snapshot's mission cards. No model; a null falls through as before. */
      if (work.reason === "question") {
        const facts = await answerEmployeeQuestion({
          question: q,
          ctx,
          snapshot,
          fetchDetail: ctx.missionId
            ? () => fetchMissionDetail(client, workspaceId, ctx.missionId).catch(() => null)
            : null,
        });
        if (facts) {
          await reply({
            role: "system",
            text: facts.text,
            cite: facts.cite,
            status: "recorded",
            effect: { kind: "recorded" },
          });
          return;
        }
      }
      if (work.reason === "cursor_blocked" || work.reason === "ungoverned" || work.reason === "not_claude") {
        await reply({
          role: "system",
          text: work.detail,
          cite: "Chat · blocked",
          status: "refused",
          effect: { kind: "refuse" },
        });
        return;
      }

      if (
        employeeExecutorKind(selected) !== "claude"
        && (isFounderInstruct(scoped) || isFounderInstruct(q))
      ) {
        const res = await fetchFounderInstruct(client, workspaceId, scoped, 24, selected.agent_id || selected.id);
        if (res?.error) throw new Error(res.error);
        /* `res.chain?.length || 0` READ AS A MEASUREMENT AND WAS NOT ONE. A
         * reply with no `chain` key has said nothing about how many steps the
         * chain has; "0 steps" is this codebase's canonical fabrication, the
         * same one `DecisionsView.missionsSpawnedEvidence` was written to stop.
         * A count when there is a list to count, and the word otherwise. */
        const chainSteps = Array.isArray(res?.chain) ? res.chain.length : null;
        const cite = res.payment_approval_id
          ? `Instruct · approve → ${res.payment_approval_id.slice(0, 8)}…`
          : res.completed
            ? "Instruct · chain complete"
            : chainSteps === null
              ? `Instruct · steps ${UNKNOWN}`
              : `Instruct · ${chainSteps} step${chainSteps === 1 ? "" : "s"}`;
        // Status is decided server-side from the parent mission row.
        await reply({
          role: "employee",
          text: res.answer || "Instruction accepted by the company chain.",
          cite: `${cite} · ${name}`,
          status: res.payment_approval_id ? "queued" : (res.completed ? "applied" : "queued"),
          effect: res.parent_mission_id
            ? { parent_mission_id: res.parent_mission_id }
            : { kind: "recorded" },
        }, { instruct: true });
        onEffectComplete?.();
        return;
      }

      /* Stage 6 (2026-09-04): the last rung before the company-level menu.
       *
       * Stage 1 answers a question from the ledger, but only when the regex
       * ladder in `employee-chat-facts.js` recognises the phrasing. Anything
       * else — a Hebrew sentence the openers miss, a typo, a question asked
       * sideways — fell straight past it into `founder_query`, whose fallback
       * names five company topics and says nothing about the employee the user is
       * looking at. That fall is what "the chat is dead" is, mechanically.
       *
       * So the model ROUTES and the ledger ANSWERS: the lane returns the NAME
       * of one of the four answers this client can already compose, and the
       * same deterministic `answerEmployeeQuestion` composes it from the same
       * mission rows. The model never writes the sentence the user reads, never a
       * status word, never a Verdict, and `employee-chat-facts.js` still does
       * not import the lane.
       *
       * Only asked when the local ladder found nothing — a phrasing we already
       * understand never costs a call. Dark lane (503), no route, or a route
       * whose rows do not answer → exactly the behaviour below, nothing more. */
      if (!classifyEmployeeQuestion(q)) {
        try {
          const routed = await routeQuestion(client, workspaceId, q);
          if (routed?.ok && routed.kind) {
            const facts = await answerEmployeeQuestion({
              question: q,
              kind: routed.kind,
              ctx,
              snapshot,
              fetchDetail: ctx.missionId
                ? () => fetchMissionDetail(client, workspaceId, ctx.missionId).catch(() => null)
                : null,
            });
            if (facts) {
              await reply({
                role: "system",
                text: facts.text,
                // The cite says the route was inferred; the answer above it
                // is not. Both halves are true and they are not the same half.
                cite: `${facts.cite} · routed`,
                status: "recorded",
                effect: { kind: "recorded" },
              });
              return;
            }
          }
        } catch { /* the lane is optional by design */ }
      }

      const res = await fetchFounderQuery(client, workspaceId, scoped);
      if (res?.error) throw new Error(res.error);
      // Company-level query is Elena/CoS territory — persist as system, not employee work.
      await reply({
        role: "system",
        text: res.answer || "No answer.",
        cite: formatCitations(res.citations) || `Query · company`,
        status: "recorded",
        effect: { kind: "recorded" },
      });
      /* Stage 5, best-effort: prose that landed in the generic fallback may be
       * a command in disguise. The lane DRAFTS it into the composer — the
       * founder's send is the declared intent, nothing is created here. Dark
       * lane (503) or no proposal → exactly the behavior above, nothing more. */
      try {
        const drafted = await composeCommand(client, workspaceId, q);
        if (drafted?.ok && drafted.proposal) {
          // Never clobber typing that happened while the draft was in flight.
          setInput((prev) => (prev.trim() ? prev : drafted.proposal));
          await reply({
            role: "system",
            text: `I drafted that as a command — review it in the composer and press Send to declare it. Nothing was created.`,
            cite: "Compose · drafted, not sent",
            status: "recorded",
            effect: { kind: "recorded" },
          });
        }
      } catch { /* the lane is optional by design */ }
    } catch (e) {
      await reply({
        role: "system",
        text: e.message || "Could not apply that instruction yet.",
        cite: "Chat · refused or failed",
        status: "refused",
        effect: { kind: "refuse" },
      });
    } finally {
      setBusy(false);
      /* `send` does not return until the founder's own turn has been settled
       * one way or the other. Awaited here rather than above so a slow or
       * hung write cannot delay the employee's reply — but it is observed,
       * which is the whole point: an unobserved promise is how "recorded"
       * became a claim nobody had checked. */
      await founderWrite;
    }
  }, [
    selectedKey, selected, busy, client, workspaceId, snapshot, append, restate,
    persistFounder, persistEffect, onEffectComplete, bar, clearBar,
  ]);

  if (!emps.length) {
    return (
      <>
        <p className="page-kicker">People · Chat</p>
        <h1 className="page-title">Chat.</h1>
        {!Array.isArray(team) ? (
          <p className="page-sub">
            Employees could not be read just now, so this is not a count of your company.
            Nothing was changed.
          </p>
        ) : (
          <>
            <p className="page-sub">No employees yet. Hire someone, then instruct them here.</p>
            {/* The sentence named an action and offered no way to take it —
              * the same empty state the People screen had. */}
            {onHire && (
              <button type="button" className="btn btn-primary" onClick={() => onHire(null)}>
                Hire someone
              </button>
            )}
          </>
        )}
      </>
    );
  }

  if (!selected) {
    return (
      <div className="employee-chat">
        <aside className="employee-chat-roster" aria-label="Employees">
          <div className="employee-chat-roster-head">
            <p className="page-kicker">People · Chat</p>
            <h1 id="employee-chat-title" className="page-title">Chat.</h1>
            <p>Instruct the person. Elena is on every screen for the office.</p>
          </div>
          <ul className="employee-chat-list" role="listbox" aria-label="Employees">
            {emps.map((e) => {
              const key = agentKey(e);
              return (
                <li key={key}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={false}
                    className="employee-chat-person"
                    onClick={() => onSelectAgent?.(key)}
                  >
                    <span className="employee-chat-person-name">{e.name || "Employee"}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>
        <section className="employee-chat-thread" aria-labelledby="employee-chat-title">
          <p className="page-sub">That person is not on this company&apos;s roster. Choose someone from the list.</p>
        </section>
      </div>
    );
  }

  const st = chatRowState(selected);

  return (
    <div className="employee-chat">
      <aside className="employee-chat-roster" aria-label="Employees">
        <div className="employee-chat-roster-head">
          <p className="page-kicker">People · Chat</p>
          <h1 id="employee-chat-title" className="page-title">
            {selected?.name?.split(" ")[0] || "Chat"}.
          </h1>
          <p>
            Instruct the person. Elena is on every screen for the office.
            {working ? ` · ${working} working` : ""}
            {needsYouCount ? ` · ${needsYouCount} need you` : ""}
            {unreadCount ? ` · ${unreadCount} unread` : ""}
          </p>
          {analyticsLine ? (
            <p className="employee-chat-analytics" title={chatAnalyticsTitle(analytics)}>
              {analyticsLine}
            </p>
          ) : (
            <p className="employee-chat-analytics muted">Sorted: needs you → unread → working</p>
          )}
          <p className="employee-chat-hotkey-hint">
            <kbd>⌘</kbd><kbd>K</kbd> jump to person
          </p>
          {onFindPerson ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm employee-chat-find-btn"
              onClick={() => onFindPerson()}
            >
              Find person
            </button>
          ) : null}
        </div>
        <label className="employee-chat-search">
          <input
            ref={searchRef}
            type="search"
            placeholder="Search employees"
            aria-label="Search employees"
            aria-controls="employee-chat-roster-list"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            autoComplete="off"
          />
        </label>
        <div
          className="activity-list"
          id="employee-chat-roster-list"
          role="listbox"
          aria-labelledby="employee-chat-title"
        >
          {filtered.map((e) => {
            const key = agentKey(e);
            const rowSt = chatRowState(e);
            const unread = unreadKeys.has(key);
            const selectedRow = key === selectedKey;
            return (
              <button
                type="button"
                key={key}
                role="option"
                aria-selected={selectedRow}
                aria-label={`${e.name}${e.needs_founder ? ", needs you" : ""}${unread ? ", unread" : ""}`}
                className={`activity-row${selectedRow ? " chat-active" : ""}${unread ? " chat-unread" : ""}`}
                onClick={() => onSelectAgent?.(key, e)}
              >
                <img src={lookPortraitSrc(e)} alt="" />
                <div>
                  <div className="who">
                    {e.name}
                    {e.needs_founder ? <span className="employee-chat-badge warn">Needs you</span> : null}
                    {unread ? <span className="employee-chat-badge">Unread</span> : null}
                  </div>
                  <div className="what">{e.mission || e.role || deptLabel(e.department_id)}</div>
                </div>
                <div className="when"><span className={`st ${rowSt}`}><i /></span></div>
              </button>
            );
          })}
        </div>
      </aside>

      <section
        className="employee-chat-pane"
        aria-label={`Chat with ${selected?.name || "employee"}`}
      >
        <a className="employee-chat-skip" href="#employee-chat-composer">Skip to composer</a>
        <header className="employee-chat-head">
          <div className="who">
            <img src={lookPortraitSrc(selected)} alt="" />
            <div>
              <h2>{selected.name}</h2>
              <p>{selected.role || "Agent"} · {deptLabel(selected.department_id)}</p>
            </div>
          </div>
          <div className="employee-chat-head-actions">
            <span className={`st ${st}`}><i />{chatStatusLine(selected)}</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onOpenEmployee?.(selected)}
            >
              Open card
            </button>
          </div>
        </header>

        {(ctx.mission || ctx.needsYou || ctx.executor || draftFrom) ? (
          <div className="employee-chat-context" aria-label="Employee context">
            {draftFrom ? (
              <span className="employee-chat-context-chip">From {draftFrom}</span>
            ) : null}
            {ctx.needsYou ? (
              <span className="employee-chat-context-chip warn">Needs you</span>
            ) : null}
            {ctx.mission ? (
              <button
                type="button"
                className="employee-chat-context-chip link"
                disabled={!ctx.missionId || !onOpenMission}
                onClick={() => ctx.missionId && onOpenMission?.(ctx.missionId)}
                title={ctx.mission}
              >
                Mission · {ctx.mission.length > 48 ? `${ctx.mission.slice(0, 48)}…` : ctx.mission}
              </button>
            ) : (
              <span className="employee-chat-context-chip muted">No active mission in window</span>
            )}
            {ctx.executor ? (
              <span className="employee-chat-context-chip muted">{ctx.executor}</span>
            ) : null}
          </div>
        ) : null}

        <div className="employee-chat-thread" ref={threadRef} aria-live="polite">
          {loadingThread && !messages.length ? (
            <div className="msg elena">
              <span className="label">{selected.name}</span>
              Loading thread…
            </div>
          ) : null}
          {threadError && !messages.length ? (
            <div className="msg elena">
              <span className="label">System</span>
              This conversation could not be loaded. It has not been lost — nothing here
              is a record of what was said.
            </div>
          ) : null}
          {messages.map((m, i) => (
            <div className={`msg ${m.role === "user" ? "user" : "elena"}`} key={m.id || `${selectedKey}-${i}`}>
              <span className="label">
                {m.role === "user" ? "You" : m.role === "system" ? "System" : selected.name}
              </span>
              {m.text}
              {m.cite || m.status ? (
                <div style={{ marginTop: 8, fontSize: 11, color: "var(--faint)" }}>
                  {statusCite(m.cite, m.status, m.line)}
                </div>
              ) : null}
            </div>
          ))}
          {busy ? (
            <div className="msg elena">
              <span className="label">{selected.name}</span>
              Working…
            </div>
          ) : null}
        </div>

        {/* Every chip is a QUESTION. Send queues anything that reads as an
          * instruction as a machine mission (`shouldQueueClaudeWork`), so a
          * chip phrased as one — "Show me blockers", or "Queue only — don't
          * send", which did the opposite of its label — reserved a run whose
          * goal was the product's own words. A question is answered from the
          * ledger; a work order stays something only the user types. Graded by
          * test/product-written-chat-text-is-a-question-not-a-work-order.test.js. */}
        <div className="employee-chat-suggest" role="group" aria-label="Suggested prompts">
          {[
            "What are you working on?",
            "What is blocking your progress?",
            selected?.needs_founder ? "What do you need from me?" : "What did you do last?",
          ].map((chip) => (
            <button
              type="button"
              key={chip}
              onClick={() => setInput(chip)}
            >
              {chip}
            </button>
          ))}
        </div>

        {/* HOW WILL WE KNOW IT IS DONE? Not a JSON field — the two honest
          * answers this system can grade, in their words, with the sentence that
          * will actually be graded printed under them before the user sends.
          * Optional by construction: untouched, it is NO_BAR and the send is
          * byte for byte the send that shipped before today. */}
        {barOffered ? (
        /* Not `hidden` — `.employee-chat-bar` sets `display: flex`, which wins
         * over the UA's `[hidden] { display: none }`, so the attribute would
         * have hidden nothing. Not rendered at all. */
        <div className="employee-chat-bar" role="group" aria-labelledby="employee-chat-bar-ask">
          <label className="employee-chat-bar-ask" id="employee-chat-bar-ask" htmlFor="employee-chat-bar-kind">
            How will we know it is done?
          </label>
          <select
            id="employee-chat-bar-kind"
            value={barKind}
            disabled={busy}
            onChange={(e) => {
              setBarKind(e.target.value);
              if (e.target.value === NO_BAR) {
                setBarPath("");
                setBarPattern("");
              }
            }}
          >
            {BAR_CHOICES.map((c) => (
              <option key={c.value} value={c.value}>{c.label}</option>
            ))}
          </select>
          {barSpec?.askPath ? (
            <input
              type="text"
              className="employee-chat-bar-path"
              value={barPath}
              disabled={busy}
              placeholder={barSpec.pathHint}
              aria-label={barSpec.askPath}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setBarPath(e.target.value)}
            />
          ) : null}
          {barSpec?.askPattern ? (
            <input
              type="text"
              className="employee-chat-bar-pattern"
              value={barPattern}
              disabled={busy}
              placeholder={barSpec.patternHint}
              aria-label={barSpec.askPattern}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setBarPattern(e.target.value)}
            />
          ) : null}
          {bar.say ? (
            /* `title` carries the plane's own reason, word for word, for the
             * founder who wants to know which rule the user hit. The sentence the user
             * reads is theirs; the sentence the machine wrote is not invented
             * over, and not thrown away. */
            <p
              className={`employee-chat-bar-say${bar.state === "refused" ? " warn" : ""}`}
              title={bar.reason || undefined}
              aria-live="polite"
            >
              {bar.say}
            </p>
          ) : null}
        </div>
        ) : null}

        {/* OPEN A DRAFT PULL REQUEST WHEN IT PASSES — `missions.draft_pr`.
          * Offered where the bar is (build work for Claude on a machine) and
          * nowhere else. Its own row, and only existing classes: inside
          * `.employee-chat-bar` the `input` rule sizes every input as a text
          * field, a checkbox included. The label says what ticking it does —
          * it pushes a branch to their remote — before the user ticks it. */}
        {barOffered ? (
        <div className="employee-chat-suggest" role="group" aria-labelledby="employee-chat-draft-pr-ask">
          <label className="employee-chat-bar-ask" id="employee-chat-draft-pr-ask">
            <input
              type="checkbox"
              checked={draftPr}
              disabled={busy}
              onChange={(e) => setDraftPr(e.target.checked)}
            />
            {" "}
            {DRAFT_PR_LABEL}
            {" — "}
            {DRAFT_PR_PUSHES}
          </label>
          {draftPr ? (
            <p className="employee-chat-bar-say" aria-live="polite">{DRAFT_PR_EXPLAIN}</p>
          ) : null}
        </div>
        ) : null}

        <form
          id="employee-chat-composer"
          className="employee-chat-compose"
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          <input
            ref={composerRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={`Instruct ${selected.name?.split(" ")[0] || "this employee"}…`}
            aria-label={`Instruct ${selected.name || "employee"}`}
            autoComplete="off"
            disabled={busy}
          />
          {/* A half-typed or refused bar cannot be sent — `send` refuses it
            * too, because Enter submits this form whether or not the button is
            * disabled, and a guard only the button enforces is not a guard. */}
          <button
            className="btn btn-primary btn-sm"
            type="submit"
            disabled={busy || !input.trim() || bar.state === "incomplete" || bar.state === "refused"}
          >
            Send
          </button>
        </form>
      </section>
    </div>
  );
}

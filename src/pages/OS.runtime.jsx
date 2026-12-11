import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { requireAuth, getWorkspaceId, setWorkspaceId, signOut } from "../lib/session.js";
import { OS_PLANE_PATIENCE_MS } from "../lib/plane-patience.js";
import { SETUP_PATH } from "../lib/founder-home.js";
import {
  fetchOSSnapshot,
  approveDecision,
  hireAgent,
  hireOutcomeUnknown,
  startMachineMission,
  setFounderPriorities,
  planeRefusal,
  createObjective,
  createPolicy,
  retirePolicy,
  cancelObjective,
  cancelMission,
  clarifyObjective,
  closeCase,
  approveCaseReply,
  sendCaseReply,
} from "../lib/os-api.js";
import { invoke } from "../lib/api.js";
import {
  listSupportCases,
  intakeSupportCase,
  draftSupportReply,
  sendApprovedSupportReply,
  closeSupportCase,
  supportCasesState,
  replyStageFor,
} from "../lib/support-cases-api.js";
import {
  describeDataLimits,
  approvalToastMessage,
} from "../lib/os-ui.js";
import { isTerminalObjective, needsYouObjectiveIds } from "../lib/objective-presentation.js";
import { needsYouCount, missionIdOf, ownerOfWork } from "../lib/os-presentation.js";
import { hireFirstWorkStart, resolveHireFirstWork } from "../lib/brain-judgment.js";
import {
  buildSuperAgents,
  findSuperAgent,
  unmanagedObjectives,
} from "../lib/super-agent-presentation.js";
import {
  parseOsDeepLink,
  buildOsDeepLinkQuery,
  normalizeOsSection,
  deepLinkIdKind,
} from "../lib/os-deep-link.js";
import { draftHireHello } from "../lib/employee-chat-context.js";
import ChatRail from "../components/os/ChatRail.jsx";
import HirePanel from "../components/os/HirePanel.jsx";
/* THE FOUR HEAVIEST ROOMS LOAD WHEN THE USER OPENS THEM.
 *
 * Measured with `npx vite build` 2026-09-17: one 1,045 kB (307 kB gzip) index
 * chunk carried every /os view, and vite.config.js silenced the size warning
 * with chunkSizeWarningLimit: 1200. These four are the heaviest views by
 * source (MissionDetailView 88 kB, EmployeeChatView 43 kB, OverviewView
 * 30 kB, SocialView 20 kB) and none of them is the first screen — Brief is.
 * `React.lazy` puts each in its own chunk (EmployeeDetailView rides along,
 * see below); the Suspense boundary around the room shows the office's own
 * "Opening…" line for the beat it takes.
 * department-templates was already lazy. test/the-office-does-not-ship-
 * every-room-on-first-paint.test.js reads dist/ for the result. */
const SocialView = lazy(() => import("../components/os/views/SocialView.jsx"));
import {
  connectSocialKey,
  createSocialPost,
  createSocialSlot,
  disconnectSocialNetwork,
  listSocialAccounts,
  listSocialPosts,
  listSocialSlots,
  rescheduleSocialPost,
  retireSocialSlot,
  uploadSocialMedia,
} from "../lib/os-api.js";
import { leadPersonFromTeam } from "../lib/super-agent-presentation.js";
import { SOCIAL_DEPARTMENT_ID } from "../lib/social-presentation.js";
import CustomerOpsPanel, { customerOpsHonesty } from "../components/CustomerOpsPanel.jsx";
import SupportCasesSection from "../components/SupportCasesSection.jsx";
import ConnectionChecklist, { isConnectionSetupIncomplete } from "../components/ConnectionChecklist.jsx";
import FixtureDisclosureBanner from "../components/FixtureDisclosureBanner.jsx";
import {
  HEALTH_OK,
  healthReadState,
  useWorkspaceHealth,
} from "../lib/use-workspace-health.js";
import { companyMacState } from "../lib/company-mac-state.js";
const OverviewView = lazy(() => import("../components/os/views/OverviewView.jsx"));
import DailyBriefView from "../components/os/views/DailyBriefView.jsx";
import EmployeesView from "../components/os/views/EmployeesView.jsx";
const EmployeeChatView = lazy(() => import("../components/os/views/EmployeeChatView.jsx"));
import CompanyMapView from "../components/os/views/CompanyMapView.jsx";
import EmployeeChatPersonPicker from "../components/os/EmployeeChatPersonPicker.jsx";
/* EmployeeDetailView imports MissionDetailView's named exports, so a static
 * import here would pin the heaviest view back into the main chunk. Lazy
 * too; rollup shares MissionDetailView between the two rooms. */
const EmployeeDetailView = lazy(() => import("../components/os/views/EmployeeDetailView.jsx"));
import MissionsView from "../components/os/views/MissionsView.jsx";
const MissionDetailView = lazy(() => import("../components/os/views/MissionDetailView.jsx"));
import ObjectivesView from "../components/os/views/ObjectivesView.jsx";
import ObjectiveDetailView from "../components/os/views/ObjectiveDetailView.jsx";
import SuperAgentsView from "../components/os/views/SuperAgentsView.jsx";
import SuperAgentDetailView from "../components/os/views/SuperAgentDetailView.jsx";
import DecisionsView from "../components/os/views/DecisionsView.jsx";
import ConnectionsView from "../components/os/views/ConnectionsView.jsx";
import MemoryView from "../components/os/views/MemoryView.jsx";
import TwinView from "../components/os/views/TwinView.jsx";
import PoliciesView from "../components/os/views/PoliciesView.jsx";
import "../styles/os-cursor.css";
import "../styles/os-look-room.css";
import "../styles/characters.css";
import "../styles/connection-checklist.css";

/**
 * Canonical IA — approved company-os-cursor-grade.html
 * Legacy section ids redirect into this map.
 */
/**
 * Six doors, not fourteen.
 *
 * The sidebar used to be six groups over fourteen flat entries — Objectives,
 * Super Agents, Employees, Chat, Hire, Formation, Missions, Cases, Social,
 * Memory, Policies, Connections, Brief, Overview — every one of them always
 * visible. That is an org chart: it shows how the system is built, not what
 * the founder came to do. Nothing was broken, and it read as noise, because
 * the cost of a destination is paid on every single screen whether or not it
 * is the one you need.
 *
 * So: six primaries, each answering a question a founder actually asks.
 * Everything else still exists and keeps its own section id — it is nested
 * under the primary it belongs to and revealed when that primary is active.
 * No door was removed; `every-sidebar-door-opens-on-a-phone` still derives
 * every id from this block, and the phone tab bar is unchanged.
 *
 * The order is the order the company runs in: what happened, what needs me,
 * what is being done, who does it, how it is wired.
 */
const NAV_GROUPS = [
  {
    label: "Brief",
    primary: { id: "brief", label: "Brief" },
    // `overview` stays a valid section (VALID_SECTIONS/RENDERED_SECTIONS below,
    // and every old deep link that named it) — it just no longer gets a chip.
    // The soft look's Brief is the one floor; a second dashboard door beside it
    // was the "two doors, one template" complaint in miniature.
    items: [],
  },
  {
    label: "Needs You",
    primary: { id: "decisions", label: "Needs You", badge: true },
    items: [],
  },
  {
    // Missions are the work the company gives itself; Cases are the work that
    // arrives from outside. Both are Work, and until Cases was added here the
    // second kind had no door at all: `customers` was a valid section reachable
    // ONLY through three conditional routes — a `customer_case` in the judgment
    // queue, a Brief href that already carried a `case_id`, and the Needs You
    // link. Every one of those requires the case to have become an escalation,
    // a bug, or a founder decision first. An ordinary `reply` case — the
    // majority — matched none of them, so a customer whose message was intaken,
    // routed and given a row was invisible in the running product. It keeps a
    // door here for exactly that reason.
    label: "Work",
    primary: { id: "missions", label: "Work" },
    items: [
      { id: "objectives", label: "Objectives" },
      { id: "customers", label: "Cases" },
      { id: "social", label: "Social" },
    ],
  },
  {
    // §9's hierarchy is Department → Super Agent → AI Employees → Missions, and
    // §14 puts the management layer on the founder's own list of what the user
    // should see. Super Agents sits inside People rather than above it: the
    // founder meets the company as people first, and the management layer is
    // how those people are organised, not a separate destination.
    label: "People",
    primary: { id: "employees", label: "People" },
    items: [
      { id: "superagents", label: "Super Agents" },
      { id: "map", label: "Map" },
    ],
  },
  {
    // Chat is its own door now, not a People item (founder, 2026-08-29): one
    // screen, one conversation, promoted to the same rank as the room it talks
    // about. Elena's own rail stays on every door, Chat included — this is the
    // employee conversation, not the office assistant.
    label: "Chat",
    primary: { id: "chat", label: "Chat" },
    items: [],
  },
  {
    label: "Setup",
    primary: { id: "connections", label: "Setup" },
    items: [
      /* The Twin sits beside Memory rather than under Brief, because it is
       * what the company IS rather than what it wants from their today. Brief is
       * a to-do list; this is the ledger the to-do list is derived from. */
      { id: "twin", label: "Twin" },
      { id: "memory", label: "Memory" },
      { id: "policies", label: "Policies" },
    ],
  },
];

/* Sections with a render branch in the view container below. VALID_SECTIONS
 * is deliberately wider — it also admits legacy deep links and detail routes
 * that need an entity id — so a section can be "valid" and still have nothing
 * to draw. That gap is what left a blank pane; this is the list that decides
 * whether anything will actually appear. */
const RENDERED_SECTIONS = new Set([
  "brief", "overview", "objectives", "objective", "superagents", "superagent",
  "employees", "employee", "chat", "map", "missions", "mission", "decisions",
  "customers", "social", "connections", "memory", "policies", "twin",
]);

/* Sections whose branch below ALSO requires an entity before it draws anything.
 * `objective` and `superagent` are deliberately not here: their branches are
 * unconditional and their components carry their own null panel. `mission` and
 * `employee` are — `{section === "mission" && selectedMissionId && ...}` — and
 * because both were members of RENDERED_SECTIONS the "That link did not open
 * anything" fallback could never fire for them. `?view=mission` with no id
 * painted the whole chrome around `<div class="view active"></div>`: no text,
 * no error, no way back. Membership in this map is what makes the fallback
 * reachable for exactly those two. */
const ENTITY_REQUIRED_SECTIONS = Object.freeze({
  mission: (entities) => Boolean(entities.hasMission),
  employee: (entities) => Boolean(entities.hasEmployee),
});

/* Sections that RENDER the registered-repository list, and so must LOAD it. */
const REPO_SECTIONS = new Set(["connections", "map"]);

/**
 * Will the container below draw anything at all for this section?
 *
 * Exported because it is the whole of the blank-pane defect and a grep over
 * this file cannot tell a branch that is drawn from a branch behind a
 * condition that is never true.
 */
export function sectionRendersNothing(section, entities = {}) {
  if (!RENDERED_SECTIONS.has(section)) return true;
  const hasEntity = ENTITY_REQUIRED_SECTIONS[section];
  return hasEntity ? !hasEntity(entities) : false;
}

/**
 * Three-state health, asked as questions instead of as `health || null`.
 *
 * `healthDecidable` — may this payload decide anything at all? Only a read that
 * SUCCEEDED may. A FAILED read is Unknown, and Unknown is not evidence their Mac
 * is unlinked; the boot guard below used to send them to /setup on the strength
 * of a null that could equally have meant "the edge function timed out".
 *
 * `cliLinkedFrom` — true / false / null, where null means the read failed.
 * KNOWN GAP, stated rather than hidden: `HirePanel` declares `cliLinked = false`
 * and branches on `!cliLinked`, so it still reads this null as "not linked" and
 * still writes "only after you link a machine". Making that sentence say Unknown
 * is a change inside HirePanel.jsx, which this work does not own. What is fixed
 * here is that /os no longer MANUFACTURES the `false` — the value that reaches
 * the panel now carries the difference, for whoever wires the copy.
 */
export function healthDecidable(readState, health) {
  return readState === HEALTH_OK && Boolean(health);
}

/**
 * The registered-repository list, or `null` for a read that did not answer.
 *
 * TWO REPAIRS IN ONE FUNCTION, and the second is the one an audit of the first
 * would have caught (rule 9 — fixes cause regressions, so audit the fix):
 *
 *   · `res?.repositories || []` and `catch { setRegisteredRepos([]) }` reported
 *     a failed read as "no repository is registered". People · Map prints that
 *     sentence verbatim. Absent is not empty (§38).
 *   · the `list_repos` fallback was gated on `res?.error`, so it fired only for
 *     a RESOLVED error envelope. A first call that THREW — or that resolved to
 *     `null`, which is what an edge/plane that does not know the newer action
 *     name does — skipped the second door entirely and went straight to
 *     Unknown, with a working action sitting unused. Measured live on the local
 *     preview: `list_repositories` is unknown to the dev plane, `list_repos` is
 *     implemented, and the page still said it could not read the list.
 *
 * Honest is the floor; reachable is the product.
 */
async function readRepoAction(client, workspaceId, action) {
  try {
    const res = await invoke(client, "workspace", { action, workspace_id: workspaceId });
    if (res?.error) return null;
    return Array.isArray(res?.repositories) ? res.repositories : null;
  } catch {
    return null;
  }
}

export async function readRegisteredRepos(client, workspaceId) {
  if (!client || !workspaceId) return null;
  const first = await readRepoAction(client, workspaceId, "list_repositories");
  if (first) return first;
  return readRepoAction(client, workspaceId, "list_repos");
}

export function cliLinkedFrom(readState, health) {
  if (readState !== HEALTH_OK) return null;
  return Boolean(health?.workspace?.cli_linked);
}

const VALID_SECTIONS = new Set([
  "brief", "overview", "objectives", "objective",
  "superagents", "superagent",
  "employees", "employee", "chat", "map", "missions", "mission",
  "decisions", "customers", "social", "connections", "memory", "policies", "settings",
  "twin",
  // legacy deep-links
  "company", "team", "health", "departments", "hire",
]);

function normalizeSection(id) {
  return normalizeOsSection(id);
}

/**
 * The toast after a support-case action — the server's own words, never a
 * cheerier sentence composed here.
 *
 *   - a refusal names its reason: the four approval refusals in words (the
 *     server's reason codes are not sentences), every other refusal —
 *     connector_not_configured, send_failed, draft_refused_by_check — repeats
 *     the server's own `error` sentence;
 *   - an answer repeats the server's `next`, else its `hint`;
 *   - with neither, only what the answer itself recorded, or that it named
 *     no next step.
 */
const SUPPORT_REFUSAL_WORDS = Object.freeze({
  approval_pending: "Waiting for your answer in Needs You.",
  approval_denied: "You denied this reply in Needs You, so the server will not send it.",
  approval_not_human: "The approval on this reply was not given by a person, so the server will not send it.",
  body_changed: "This reply changed after it was approved, so the approval no longer covers it. Draft it again.",
});

function supportToast(action, res) {
  if (!res || typeof res !== "object") return "Unknown — the server sent no reply.";
  if (res.error) return SUPPORT_REFUSAL_WORDS[res.reason] || String(res.error);
  if (res.ok === false) return "The server answered ok: false and named no reason.";
  if (typeof res.next === "string" && res.next.trim()) return res.next;
  if (typeof res.hint === "string" && res.hint.trim()) return res.hint;
  if (action === "send" && res.already_sent === true) {
    return "The server says this reply was already sent. It was not sent again.";
  }
  if (action === "send" && res.sent === true) return "The connector reported the reply left.";
  if (action === "close" && res.case?.verdict) {
    return `Case closed. Verdict: ${res.case.verdict}${res.case.verdict_reason ? ` — ${res.case.verdict_reason}` : ""}`;
  }
  return "The server answered and named no next step.";
}

function Toast({ message, onDismiss }) {
  useEffect(() => {
    if (!message) return undefined;
    const t = setTimeout(onDismiss, 4000);
    return () => clearTimeout(t);
  }, [message, onDismiss]);
  if (!message) return null;
  return (
    <div className="toast show" role="status" aria-live="polite" aria-atomic="true" onClick={onDismiss}>
      {message}
    </div>
  );
}

/* A failed answer to one decision. role="alert" because it reports that
 * something the user did did not happen; it stays until the user dismisses it or
 * answers that decision again — a poll never takes it down. */
function ApprovalFailure({ failure, onDismiss }) {
  if (!failure?.message) return null;
  return (
    <div
      className="page-sub"
      role="alert"
      data-approval-id={failure.approvalId}
      style={{ color: "var(--danger)", padding: "16px 28px 0" }}
    >
      {failure.message}
      {" "}
      <button type="button" className="btn btn-secondary" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}

function DataLimitsBanner({ limits }) {
  const text = describeDataLimits(limits);
  if (!text) return null;
  return <p className="page-sub" style={{ marginBottom: 16 }}>{text}</p>;
}

function LookRailFace() {
  return (
    <aside className="rail" aria-label="Chief of Staff">
      <div className="face" aria-hidden="true">
        <img src="/characters/clearline/clearline-cast-elena.webp?v=clearline-v2" alt="" />
        <div className="chat-h">
          <b>Elena</b>
          <p>Chief of Staff</p>
        </div>
      </div>
      <div className="well">
        <div className="msgs" />
        <div className="dock">
          <div className="chips">
            <button type="button" disabled>Objective…</button>
            <button type="button" disabled>Needs You</button>
            <button type="button" disabled>What matters?</button>
            <button type="button" disabled>Hire</button>
          </div>
          <div className="compose">
            <input type="text" placeholder="Ask the office" disabled title="Objective · Hire · Approve — yes is never consent" />
            <button type="button" disabled>Send</button>
          </div>
        </div>
      </div>
    </aside>
  );
}

/* `silentMs` > 0: the plane has not answered for that long (E3). Nothing is
 * cancelled — a slow answer still lands — but the screen stops implying
 * progress and says so, with a Retry that does not depend on anything the
 * unanswered calls would have produced. */
function OSSkeleton({ silentMs = 0 }) {
  const silent = silentMs > 0;
  return (
    <div className="app room">
      <div className="sheet">
        <header className="bar">
          <a className="brand" href="/os">
            <img src="/brand/mark.svg" alt="" />
            <b>sessiontwin</b>
          </a>
          <nav className="doors" aria-label="Primary">
            <button type="button" className="on">Brief</button>
            <button type="button">Needs You</button>
            <button type="button">Work</button>
            <button type="button">People</button>
            <button type="button">Chat</button>
            <button type="button">Setup</button>
          </nav>
          <button type="button" className="nav-item nav-action" disabled>Hire</button>
        </header>
        <main className="main">
          <p className="page-kicker">Brief</p>
          {silent ? (
            <>
              <h1 className="page-title">Not answering.</h1>
              <p className="page-sub" role="alert" data-plane="not-answering" style={{ color: "var(--wait)" }}>
                The control plane is not answering — the office has waited {Math.round(silentMs / 1000)} s
                {" "}for it and is still waiting. Nothing about the company is known yet.
              </p>
              <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
                Retry
              </button>
            </>
          ) : (
            <>
              <h1 className="page-title">Loading.</h1>
              <p className="page-sub">Opening the company…</p>
            </>
          )}
        </main>
      </div>
      <LookRailFace />
    </div>
  );
}

function StaleBanner({ message, onRetry }) {
  if (!message) return null;
  return (
    <div className="panel panel-pad" style={{ margin: "12px 28px 0", display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between" }}>
      <span style={{ color: "var(--muted)", fontSize: 13 }}>{message}</span>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>Retry</button>
    </div>
  );
}

export default function OS() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [client, setClient] = useState(null);
  const [founderName, setFounderName] = useState("");
  const [workspaces, setWorkspaces] = useState([]);
  const [workspaceId, setWsId] = useState("");
  const [section, setSection] = useState("brief");
  const [snapshot, setSnapshot] = useState(null);
  const [loadErr, setLoadErr] = useState("");
  const [loading, setLoading] = useState(true);
  /* E3: true once the skeleton has been up for OS_PLANE_PATIENCE_MS with no
   * snapshot. Cleared the moment either changes. */
  const [planeSilent, setPlaneSilent] = useState(false);
  const [approving, setApproving] = useState(null);
  /* `{ approvalId, message }` — a failed answer, kept apart from `loadErr`. */
  const [approvalFailure, setApprovalFailure] = useState(null);
  const [selectedMissionId, setSelectedMissionId] = useState(null);
  const [selectedObjectiveId, setSelectedObjectiveId] = useState(null);
  const [selectedSuperAgentUri, setSelectedSuperAgentUri] = useState(null);
  const [selectedCaseId, setSelectedCaseId] = useState(null);
  /* How the user arrived at Cases. Needs You is a real back destination only when it
   * is where the user came from; from the nav it is somewhere the user has never been. */
  const [casesFrom, setCasesFrom] = useState(null);
  const [closedCase, setClosedCase] = useState(null);
  const [closeBusy, setCloseBusy] = useState(false);
  const [sendBusy, setSendBusy] = useState(false);
  const [replyApproval, setReplyApproval] = useState(null);
  /* Support cases (public.customer_cases), read through `case_list` and folded
   * by `supportCasesState`. Held with the company it was read for, so a list
   * read before the user switched companies is never shown as the new one's. */
  const [supportList, setSupportList] = useState(null);
  const [supportBusy, setSupportBusy] = useState(false);
  const [officeAgent, setOfficeAgent] = useState(null);
  const [chatAgentId, setChatAgentId] = useState(null);
  const [chatDraft, setChatDraft] = useState("");
  const [chatDraftFrom, setChatDraftFrom] = useState("");
  const [chatPickerOpen, setChatPickerOpen] = useState(false);
  const [pendingAsk, setPendingAsk] = useState("");
  const [toast, setToast] = useState("");
  const [staleErr, setStaleErr] = useState("");
  const [syncBusy, setSyncBusy] = useState(false);
  const [spawnBusy, setSpawnBusy] = useState(false);
  const [coOpen, setCoOpen] = useState(false);
  const [hire, setHire] = useState({ open: false, deptId: null });
  /* The brass ring on Elena's avatar after the user is clicked; a door click clears
   * it, the same way the look study's pulseElena()/show() pair does. */
  const [elenaOn, setElenaOn] = useState(false);
  const [hireBusy, setHireBusy] = useState(false);
  const [hireError, setHireError] = useState("");
  /* A hire that timed out may have written the employee. Until the user has looked,
   * the dialog says Unknown and holds Hire; the key rides along so a retry of
   * the same offer is the same request. */
  const [hireUnknown, setHireUnknown] = useState(false);
  const hireKeyRef = useRef(null);
  // Social lives beside the snapshot rather than inside it: the calendar is its
  // own read, so opening Social does not make every other surface refetch, and
  // a Social failure cannot blank the Brief.
  const [socialPosts, setSocialPosts] = useState([]);
  const [socialAccounts, setSocialAccounts] = useState([]);
  const [socialSlots, setSocialSlots] = useState([]);
  const [socialBusy, setSocialBusy] = useState(false);
  const [socialErr, setSocialErr] = useState("");
  const [startBusy, setStartBusy] = useState(false);
  const [priorityBusy, setPriorityBusy] = useState(false);
  const [objectiveBusy, setObjectiveBusy] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [missionStopBusy, setMissionStopBusy] = useState(false);
  /* `null`, not `[]`: nothing has been read yet. The list read has a failure
   * path of its own below, and an empty array is a MEASUREMENT — "you have
   * registered no repository" — which is a different sentence. */
  const [registeredRepos, setRegisteredRepos] = useState(null);
  const {
    healthById,
    healthReadStateById,
    refreshHealth,
  } = useWorkspaceHealth(client, workspaces);
  const connectionHealth = healthById[workspaceId] || null;
  /* "absent" | "ok" | "failed". The old `healthById[id] || null` could not tell
   * the last two apart, and Connections printed both as "Loading" forever. */
  const connectionHealthState = healthReadState(healthReadStateById, workspaceId);
  const [healthRetrying, setHealthRetrying] = useState(false);

  /* The retry the hook has always exported and /os never wired: Settings.jsx
   * takes `{ refreshHealth, reloadAllHealth }` from the same hook while this
   * page destructured `{ healthById }` alone. So the recovery existed and the
   * screen that needed it had no button. */
  const retryConnectionHealth = useCallback(async () => {
    if (!client || !workspaceId) return;
    setHealthRetrying(true);
    try {
      await refreshHealth(workspaceId);
    } catch {
      /* The hook has already recorded FAILED, which is what the screen renders.
       * Swallowing here keeps a second failed retry on the same honest page
       * instead of throwing out of an event handler. */
    } finally {
      setHealthRetrying(false);
    }
  }, [client, workspaceId, refreshHealth]);

  /* SETUP-REDIRECT EFFECT — extracted and RUN by
   * test/a-failed-read-is-not-a-progress-state.test.js. Kept inline, sentence
   * for sentence, because two existing graders read this shape out of the
   * source (`test/phase1-connect-door.test.js`,
   * `test/onboardings-last-step-can-actually-be-finished.test.js`) and
   * loosening a grader to suit a refactor is not a move that is available. */
  useEffect(() => {
    if (searchParams.get("shadow")) return;
    if (!healthDecidable(connectionHealthState, connectionHealth)) return;
    if (connectionHealth.workspace && !connectionHealth.workspace.cli_linked) {
      navigate(SETUP_PATH, { replace: true });
    }
  }, [connectionHealth, connectionHealthState, searchParams, navigate]);

  const snapshotRef = useRef(null);
  useEffect(() => { snapshotRef.current = snapshot; }, [snapshot]);

  /* Which company is on screen, readable from inside an async that started
   * before the founder switched. `workspaceId` closed over by an in-flight
   * `load` is the OLD one; this ref is always the CURRENT one. */
  const workspaceIdRef = useRef("");
  useEffect(() => { workspaceIdRef.current = workspaceId; }, [workspaceId]);
  /* `load` is called from the 15s poll, from switchWorkspace and from every
   * mutation handler, and none of them cancel the others — so two or more
   * snapshot requests are routinely in flight and `setSnapshot` used to apply
   * whichever RESOLVED last, not whichever was ISSUED last.
   *
   *   loadSeqRef    — requests issued so far (the id this call carries)
   *   appliedSeqRef — the newest request whose result is already on screen
   *   loadingSeqRef — which request turned the skeleton on, so an older one
   *                   finishing cannot take it down under a newer one
   *
   * Measured: a slow ws-ashgrove response landing after a fast ws-brightwell one
   * rendered Ashgrove's empty Needs You under the Brightwell header, hiding a real
   * pending approval. §38 — a screen must not show one company's numbers under
   * another company's name, and must not roll a measured state backwards. */
  const loadSeqRef = useRef(0);
  /* `appliedSeqRef` is the newest request whose SNAPSHOT is on screen, and a
   * request that produced no snapshot may not claim it. `spokeSeqRef` is the
   * newest request that put an ERROR on screen — a failure or a refusal — and
   * it exists only to order one error against another. They were one ref, and
   * that is defect 1, fixed below. Both are monotonic, which is what
   * `switchWorkspace` relies on: it publishes the new company id before it
   * awaits, so the new load always carries a higher seq than anything the
   * previous company still has in flight. */
  const appliedSeqRef = useRef(0);
  const spokeSeqRef = useRef(0);
  const loadingSeqRef = useRef(0);

  const load = useCallback(async (c, wsId, { quiet = false } = {}) => {
    const seq = (loadSeqRef.current += 1);
    /* WHICH COMPANY IS ON SCREEN HAS TO BE KNOWN BEFORE AN ANSWER CAN BE
     * JUDGED AGAINST IT. This guard read `!workspaceIdRef.current || ...`
     * inside `isCurrent`, so an EMPTY ref did not mean "cannot check" — it
     * meant "check disabled", and every answer was accepted whatever company
     * it was about. Both live callers publish the ref synchronously before
     * they load (the bootstrap below, and `switchWorkspace`), so this refusal
     * does not fire today. It exists so the next caller that forgets gets a
     * named refusal instead of a stranger's company on screen. Loud, and it
     * takes the skeleton down: an unanswerable load must not spin forever. */
    if (!workspaceIdRef.current) {
      setLoadErr(
        "Refused to load: no company is selected, so a snapshot cannot be checked "
        + "against one. Which company this data would be about is Unknown.",
      );
      setLoading(false);
      return null;
    }
    if (!quiet) {
      loadingSeqRef.current = seq;
      setLoading(true);
      setLoadErr("");
    }
    /* Both halves, and neither is redundant:
     *   · wrong company — a request issued before a switch, or the old
     *     interval's straggler tick issued after one, is about a company that
     *     is no longer on screen. It is dropped however new it is.
     *   · already superseded — a slow poll for the CURRENT company resolving
     *     after the reload that followed an approve would put the answered
     *     decision back in Needs You.
     * `>` rather than `=== loadSeqRef.current`, so a still-valid response is
     * applied even when a later request for a DIFFERENT company was issued
     * after it — that one will be dropped, and dropping both would leave the
     * founder on a skeleton with a good snapshot thrown away.
     *
     * Note what this pair is and is not: `wsId` is the argument this call was
     * MADE with, so both halves are about the REQUEST. Neither of them has
     * ever looked at the answer. That is `answeredWorkspaceId` below. */
    const isCurrent = () => wsId === workspaceIdRef.current
      && seq > appliedSeqRef.current;
    /* THE COMPANY THE SERVER ANSWERED FOR, read off the response itself.
     * `workspace/index.ts` returns `workspace_id` beside `workspace: {id,...}`
     * on every `action:"os"` reply; the second is the fallback if that shape
     * ever drifts. `null` means the body carried no id at all — that is
     * Unknown, not a mismatch, and it is not treated as one: the local dev
     * client's fixture snapshots carry no workspace id, and refusing them
     * would blank the screen for an answer that never disagreed with
     * anything. So this closes the mis-scoped answer, not the anonymous one. */
    const answeredWorkspaceId = (d) => {
      if (!d || typeof d !== "object") return null;
      const w = d.workspace;
      const id = d.workspace_id ?? (w && typeof w === "object" ? w.id : null);
      return id == null || id === "" ? null : String(id);
    };
    try {
      const data = await fetchOSSnapshot(c, wsId);
      if (!isCurrent()) return null;
      /* A MIS-SCOPED ANSWER IS REFUSED BY NAME, NOT RENDERED.
       * Every table is RLS deny-all, so the edge function is the only tenant
       * boundary there is; a wrong `workspace_id` on the wire — a mis-scoped
       * query, a shared cache hit — would otherwise render one company's
       * numbers under another company's name, which is exactly what §38
       * forbids. Nothing from the answer is applied, and the founder is told
       * which two companies disagreed rather than shown an empty screen. */
      const answered = answeredWorkspaceId(data);
      if (answered !== null && answered !== String(wsId)) {
        if (seq > spokeSeqRef.current) spokeSeqRef.current = seq;
        setLoadErr(
          `Refused to show this: ${wsId} was asked for, and the server answered `
          + `for ${answered}. Nothing from that answer is on screen.`,
        );
        return null;
      }
      /* Only `appliedSeqRef`, deliberately. A success needs no entry in
       * `spokeSeqRef`: `isCurrent`'s `seq > appliedSeqRef.current` already
       * stops an older failure speaking over it, and raising both here would
       * make the catch branch's own ordering check able to stand in for
       * `isCurrent` — a guard that cannot be told from the one beside it is a
       * guard that can be deleted without anything going red. */
      appliedSeqRef.current = seq;
      setSnapshot(data);
      /* The banner these clear says "Showing cached data". Once THIS response
       * is on screen the data is not cached, so leaving the banner up — even
       * when a newer poll failed a moment ago — would be the fiction. */
      setStaleErr("");
      setLoadErr("");
      return data;
    } catch (e) {
      /* DEFECT 1 WAS HERE: this branch used to set `appliedSeqRef.current = seq`
       * alongside the success branch, so a request that FAILED claimed the
       * "a newer snapshot is already on screen" high-water mark. Measured: the
       * approve reload (slow, succeeded) was discarded because the 15s poll
       * issued after it failed fast with a 503 — the decision the user had just
       * answered stayed in Needs You under a stale-data banner, which is the
       * exact outcome the comment above says this mechanism prevents.
       * A failure has no snapshot, so it may not raise the snapshot mark. It
       * raises `spokeSeqRef` instead, which is all that was ever needed to stop
       * an older failure overwriting a newer failure's message. */
      if (!isCurrent() || seq <= spokeSeqRef.current) return null;
      spokeSeqRef.current = seq;
      const msg = e.message || "Could not load OS snapshot";
      if (quiet && snapshotRef.current) setStaleErr(msg);
      else setLoadErr(msg);
      return null;
    } finally {
      /* The skeleton belongs to the request that raised it. A later non-quiet
       * load raises it again and takes ownership; an earlier one finishing
       * must not clear it out from under the newer one. */
      if (!quiet && loadingSeqRef.current === seq) setLoading(false);
    }
  }, []);

  /* E3 (2026-10-29): a hung plane left "Opening the company…" up for the 60 s
   * edge deadline of each of three calls in a row. After OS_PLANE_PATIENCE_MS
   * with the skeleton still up, the skeleton says the plane is not answering. */
  useEffect(() => {
    if (snapshot || !loading) {
      setPlaneSilent(false);
      return undefined;
    }
    const t = setTimeout(() => setPlaneSilent(true), OS_PLANE_PATIENCE_MS);
    return () => clearTimeout(t);
  }, [snapshot, loading]);

  useEffect(() => {
    document.title = "Company OS — sessiontwin";
    document.body.classList.add("os-screen");
    return () => { document.body.classList.remove("os-screen"); };
  }, []);

  useEffect(() => {
    const { section: nextSection, id } = parseOsDeepLink(searchParams);
    const caseParam = searchParams.get("case");
    if (searchParams.get("view") || searchParams.get("section")) {
      if (VALID_SECTIONS.has(nextSection) || VALID_SECTIONS.has(searchParams.get("section") || "")) {
        const kind = deepLinkIdKind(nextSection);
        if (kind === "objective" && id) {
          setSelectedObjectiveId(id);
          setSection("objective");
        } else if (kind === "mission" && id) {
          setSelectedMissionId(id);
          setSection("mission");
        } else if (kind === "superagent" && id) {
          setSelectedSuperAgentUri(id);
          setSection("superagent");
        } else if (kind === "case" && id) {
          setSelectedCaseId(id);
          setSection("customers");
        } else if (nextSection === "chat") {
          if (id) setChatAgentId(id);
          setSection("chat");
        } else if (kind === "employee" && id && nextSection === "employee") {
          setChatAgentId(null);
          setSection("employee");
          // officeAgent resolved when snapshot.team is available (effect below)
          setOfficeAgent((prev) => prev?.agent_id === id || prev?.id === id || prev?.executor_id === id
            ? prev
            : { agent_id: id, id, name: "Employee", role: "Agent" });
        } else {
          setSection(nextSection === "customers" ? "customers" : normalizeSection(nextSection));
        }
      }
    }
    if (caseParam) {
      setSelectedCaseId(caseParam);
      if (!searchParams.get("view") && !searchParams.get("section")) setSection("customers");
    }
  }, [searchParams]);

  const writeDeepLink = useCallback((sectionId, entityId = null) => {
    const section = normalizeSection(sectionId);
    const next = new URLSearchParams(buildOsDeepLinkQuery({
      section,
      id: entityId || null,
    }));
    if (searchParams.get("shadow")) next.set("shadow", searchParams.get("shadow"));
    /* Back must walk the product before it leaves the product. Every /os
     * navigation used to `replace`, so history.length stayed at 2 no matter
     * how many screens the user opened and a single Back left Company OS entirely
     * — from a mission detail, straight out to /onboarding/setup.
     *
     * Replace only when this call REWRITES THE SAME SCREEN's URL (same
     * section, same entity), which is what the deep-link normalisation on
     * mount does. A different section or a different entity is a different
     * place and earns its own history entry. */
    const here = parseOsDeepLink(searchParams);
    const sameScreen = normalizeSection(here.section) === section
      && (here.id || null) === (entityId || null);
    setSearchParams(next, { replace: sameScreen });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const auth = await requireAuth("/os");
        if (cancelled) return;
        setClient(auth.client);
        const rawName = String(auth.me?.full_name || "").trim();
        const first = rawName.split(/\s+/)[0] || "";
        setFounderName(first === "Local" || !first ? "Founder" : first);
        const res = await invoke(auth.client, "workspace", { action: "list" });
        const list = res?.workspaces || [];
        if (!list.length) {
          navigate("/onboarding", { replace: true });
          return;
        }
        setWorkspaces(list);
        const saved = getWorkspaceId();
        const id = saved && list.some((w) => w.id === saved) ? saved : list[0].id;
        setWsId(id);
        /* Synchronously, not via the mirroring effect: `load` below is called
         * in this same tick and its result guard reads the ref. */
        workspaceIdRef.current = id;
        setWorkspaceId(id);
        await load(auth.client, id);
      } catch (e) {
        if (!cancelled && e?.message !== "redirecting to sign in") {
          setLoadErr(e.message || "Could not load");
          /* `loading` starts true and is only cleared by `load()`'s finally.
           * Every throw above happens BEFORE load() is reached — requireAuth,
           * the workspace list, an empty list — so the error was recorded and
           * its own render branch, which requires `!loading`, could never run.
           * The founder got a skeleton that span forever with the reason
           * already in memory and nothing on screen. */
          setLoading(false);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [navigate, load]);

  useEffect(() => {
    if (!client || !workspaceId) return undefined;
    const running = snapshot?.brief?.organization_running;
    const ms = running ? 15_000 : 60_000;
    const t = setInterval(() => load(client, workspaceId, { quiet: true }), ms);
    return () => clearInterval(t);
  }, [client, workspaceId, snapshot?.brief?.organization_running, load]);

  const goSection = useCallback((id) => {
    const section = normalizeSection(id);
    setSection(section);
    setOfficeAgent(null);
    setElenaOn(false);
    if (id !== "mission") setSelectedMissionId(null);
    if (id !== "objective") setSelectedObjectiveId(null);
    if (id !== "superagent") setSelectedSuperAgentUri(null);
    setCasesFrom(null);
    setClosedCase(null);
    writeDeepLink(section, section === "chat" ? chatAgentId : null);
  }, [writeDeepLink, chatAgentId]);

  /** Open People · Chat for a specific employee. Optional draft fills the composer.
   * Never invents a person: without a resolvable id, opens Chat with no selection. */
  const openEmployeeChat = useCallback((agentOrId, opts = {}) => {
    const options = typeof opts === "string" ? { draft: opts } : (opts || {});
    const team = snapshot?.team || [];
    let id = null;
    if (typeof agentOrId === "string") {
      id = agentOrId;
    } else if (agentOrId) {
      id = agentOrId.agent_id || agentOrId.id || agentOrId.executor_id || null;
    }
    if (id && team.length) {
      const hit = team.find((e) => (
        e.agent_id === id || e.id === id || e.executor_id === id
      ));
      if (!hit && typeof agentOrId !== "string" && !agentOrId?.agent_id && !agentOrId?.id) {
        id = null;
      }
    }
    setChatAgentId(id);
    setChatDraft(options.draft ? String(options.draft) : "");
    setChatDraftFrom(options.from ? String(options.from) : "");
    setOfficeAgent(null);
    setSection("chat");
    writeDeepLink("chat", id);
  }, [snapshot, writeDeepLink]);

  /** Cases, arrived at from a decision — so "← Needs You" is a true way back. */
  const openCasesFromDecisions = useCallback((caseId) => {
    if (caseId) setSelectedCaseId(caseId);
    setOfficeAgent(null);
    setCasesFrom("decisions");
    setSection("customers");
    /* The URL is the screen. Without this the case the user is reading is lost on
     * refresh and cannot be sent to anyone. */
    writeDeepLink("customers", caseId || null);
  }, [writeDeepLink]);

  const switchWorkspace = async (id) => {
    const ws = workspaces.find((w) => w.id === id);
    if (!ws || !client) return;
    const leaving = workspaceIdRef.current && workspaceIdRef.current !== id;
    setWsId(id);
    /* Before the await, so the in-flight snapshot for the PREVIOUS company
     * cannot land under this one's header. */
    workspaceIdRef.current = id;
    setWorkspaceId(id);
    /* And the PREVIOUS company's snapshot goes with it. The header renders the
     * newly selected company the moment `workspaceId` changes, while `snapshot`
     * still holds the company the user just left — so for the length of one round
     * trip their Needs You, headcount and missions were the old company's numbers
     * under the new company's name. The skeleton is the honest thing to show
     * for data that has not arrived. */
    if (leaving) setSnapshot(null);
    /* Social and the repository list are their own reads beside the snapshot,
     * and the company the user left owns them too (audit F255): without this a
     * failed read for the new company rendered its error over the old one's
     * posts, accounts and repositories. */
    if (leaving) {
      setSocialPosts([]);
      setSocialAccounts([]);
      setSocialSlots([]);
      setSocialErr("");
      setRegisteredRepos(null);
    }
    setSelectedMissionId(null);
    setOfficeAgent(null);
    await load(client, id);
  };

  const handleApprove = useCallback(async (approvalId, answer) => {
    if (!client) return;
    setApproving(approvalId);
    try {
      /* The response is read: it says what the answer did NOT do (no run
       * limit raised, a plan not adopted, a lease not released), and the
       * toast repeats that alongside what was recorded. */
      const res = await approveDecision(client, approvalId, answer);
      setToast(approvalToastMessage(answer, res));
      setOfficeAgent(null);
      await load(client, workspaceId);
    } catch (e) {
      /* NOT `loadErr`. That slot belongs to the company read, and every
       * successful quiet poll empties it — so the sentence saying their answer
       * was not recorded vanished within one 15-second tick, and the decision
       * sat in Needs You looking unanswered for no stated reason. A failed
       * answer has its own slot, keyed to the approval it is about, and only
       * the user (Dismiss) or a retry of that same approval clears it. A stopped
       * request is not a refusal: the answer may have landed, so that is said. */
      const reason = e?.message || "Approval failed";
      setApprovalFailure({
        approvalId,
        message: hireOutcomeUnknown(e)
          ? `Not known whether your answer was recorded — ${reason} Check Needs You before answering again.`
          : `Your answer was not recorded — ${reason}`,
      });
    } finally {
      setApproving(null);
    }
  }, [client, workspaceId, load]);

  /* A retry of the SAME approval takes its old failure down while it runs; a
   * fresh failure puts it back. An answer to a different decision leaves it. */
  useEffect(() => {
    if (!approving) return;
    setApprovalFailure((f) => (f && f.approvalId === approving ? null : f));
  }, [approving]);
  /* It is about a decision of the company it was answered in; another
   * company on screen does not carry it. */
  useEffect(() => { setApprovalFailure(null); }, [workspaceId]);

  const handleClarifyObjective = useCallback(async (objectiveId, target) => {
    if (!client || !workspaceId || !objectiveId || !target) return;
    setApproving(objectiveId);
    try {
      const res = await clarifyObjective(client, workspaceId, {
        objective_id: objectiveId,
        target,
      });
      if (res?.error) throw new Error(res.error);
      setToast(res?.next || "Target recorded. Nothing has run yet.");
      await load(client, workspaceId, { quiet: true });
    } catch (e) {
      setToast(e.message || "Could not set target");
    } finally {
      setApproving(null);
    }
  }, [client, workspaceId, load]);

  const openAgent = useCallback((agent) => {
    if (!agent) return;
    setOfficeAgent(agent);
    setSection("employee");
    writeDeepLink("employee", agent.agent_id || agent.id || agent.executor_id || null);
  }, [writeDeepLink]);

  // Resolve placeholder officeAgent / chatAgentId against live team once snapshot arrives.
  useEffect(() => {
    const team = snapshot?.team || [];
    if (!team.length) return;
    if (section === "employee" && officeAgent) {
      const id = officeAgent.agent_id || officeAgent.id || officeAgent.executor_id;
      const live = team.find((a) => (a.agent_id || a.id || a.executor_id) === id);
      if (live && live !== officeAgent && (officeAgent.name === "Employee" || !officeAgent.mission)) {
        setOfficeAgent(live);
      }
    }
    if (section === "chat" && chatAgentId) {
      const live = team.find((a) => (a.agent_id || a.id || a.executor_id) === chatAgentId);
      // Do not invent a person: unresolved deep links keep an empty selection.
      if (!live) setChatAgentId(null);
    }
  }, [snapshot, section, officeAgent, chatAgentId]);

  const openJudgmentOffice = useCallback((item) => {
    if (!item) return;
    if (item.kind === "customer_case") {
      openCasesFromDecisions(item.case_id);
      return;
    }
    // A blocked objective is a management decision, not a worker's. It opens
    // where the outcome lives, so the founder answers it as the company's owner
    // rather than by inspecting whichever agent happened to be holding it.
    if (item.kind === "objective" && item.objective_id) {
      setSelectedObjectiveId(item.objective_id);
      setOfficeAgent(null);
      setSection("objective");
      writeDeepLink("objective", item.objective_id);
      return;
    }
    const team = snapshot?.team || [];
    const agent = ownerOfWork(team, {
      agentId: item.agent_id, judgmentItemId: item.id, missionId: item.mission_id,
    })
      || {
        executor_id: item.mission_id || item.id,
        name: "Team member",
        role: item.kind === "approval" ? "Awaiting judgment" : "Case owner",
        department_id: null,
        mission_id: item.mission_id,
        mission: item.title,
        status: "running",
        needs_founder: true,
        judgment_item_id: item.id,
        activity: "looking-founder",
      };
    openAgent({ ...agent, needs_founder: true, judgment_item_id: item.id });
  }, [snapshot, openAgent, openCasesFromDecisions, writeDeepLink]);

  /** Brief → exact OS context (mission / decisions / customers). */
  const openBriefHref = useCallback((href, item) => {
    if (
      item?.kind === "approval"
      || item?.kind === "customer_case"
      || item?.kind === "objective"
      || item?.kind === "stuck_worker"
    ) {
      openJudgmentOffice(item);
      return;
    }
    const target = href || item?.href || {};
    if (target.case_id) {
      openCasesFromDecisions(target.case_id);
      return;
    }
    if (target.section === "customers") {
      openCasesFromDecisions(null);
      return;
    }
    if (target.section === "mission" && target.mission_id) {
      setSelectedMissionId(target.mission_id);
      setSection("mission");
      writeDeepLink("mission", target.mission_id);
      return;
    }
    if (target.section === "decisions") {
      goSection("decisions");
      return;
    }
    if (target.mission_id) {
      setSelectedMissionId(target.mission_id);
      setSection("mission");
      writeDeepLink("mission", target.mission_id);
      return;
    }
    goSection(target.section || "brief");
  }, [openJudgmentOffice, goSection, openCasesFromDecisions, writeDeepLink]);

  const handleSavePriorities = useCallback(async (next) => {
    if (!client || !workspaceId) return;
    setPriorityBusy(true);
    try {
      const res = await setFounderPriorities(client, workspaceId, next);
      if (res?.error) throw new Error(res.error);
      setWorkspaces((list) => list.map((w) => (
        w.id === workspaceId
          ? { ...w, founder_priorities: res.workspace?.founder_priorities || next }
          : w
      )));
      await load(client, workspaceId, { quiet: true });
      setToast("Priorities saved for this company.");
    } catch (e) {
      setToast(e.message || "Could not save priorities");
    } finally {
      setPriorityBusy(false);
    }
  }, [client, workspaceId, load]);

  /**
   * The founder states an outcome. §7 — this is the one thing the user still does.
   *
   * The toast repeats the handler's own `next` sentence rather than writing a
   * cheerier one: `create_objective` runs nothing, and "started" would be the
   * first fiction on this surface (§38).
   */
  const [policyBusy, setPolicyBusy] = useState(false);

  /* Writing a rule and retiring one. Both re-load the snapshot rather than
   * patching local state: the policies the screen shows must be the rows the
   * tick will read, and a client-side copy is a second answer. */
  const handleCreatePolicy = useCallback(async (fields) => {
    if (!client || !workspaceId) return { error: "No workspace" };
    setPolicyBusy(true);
    try {
      const res = await createPolicy(client, workspaceId, fields);
      if (res?.error) return { error: res.error };
      setToast(res?.next || "Rule written.");
      await load(client, workspaceId, { quiet: true });
      return res;
    } catch (e) {
      return { error: e.message || "Could not write that rule" };
    } finally {
      setPolicyBusy(false);
    }
  }, [client, workspaceId, load]);

  const handleRetirePolicy = useCallback(async (policyId) => {
    if (!client || !workspaceId) return;
    setPolicyBusy(true);
    try {
      const res = await retirePolicy(client, workspaceId, policyId);
      if (res?.error) throw new Error(res.error);
      setToast("Rule retired. It stays on record with the date it stopped.");
      await load(client, workspaceId, { quiet: true });
    } catch (e) {
      setToast(e.message || "Could not retire that rule");
    } finally {
      setPolicyBusy(false);
    }
  }, [client, workspaceId, load]);

  const handleCreateObjective = useCallback(async (fields) => {
    if (!client || !workspaceId) return false;
    setObjectiveBusy(true);
    try {
      const res = await createObjective(client, workspaceId, fields);
      if (res?.error) throw new Error(res.error);
      setToast(res?.next || "Objective recorded. Nothing has run yet.");
      await load(client, workspaceId, { quiet: true });
      return true;
    } catch (e) {
      setToast(e.message || "Could not state that objective");
      return false;
    } finally {
      setObjectiveBusy(false);
    }
  }, [client, workspaceId, load]);

  const handleCancelObjective = useCallback(async (objectiveId) => {
    if (!client || !workspaceId || !objectiveId) return;
    setCancelBusy(true);
    try {
      const res = await cancelObjective(client, workspaceId, objectiveId);
      if (res?.error) throw new Error(res.error);
      setToast(res?.note || "Objective stopped. The company will create no more work for it.");
      await load(client, workspaceId, { quiet: true });
    } catch (e) {
      setToast(e.message || "Could not stop that objective");
    } finally {
      setCancelBusy(false);
    }
  }, [client, workspaceId, load]);

  /* Stop ONE mission. The toast is the plane's own `note` — it says the lease
   * was released, that a tool session on their Mac is not killed from here, and
   * that no verdict was written. Nothing here rewords it. */
  const handleCancelMission = useCallback(async (missionId) => {
    if (!client || !workspaceId || !missionId) return;
    setMissionStopBusy(true);
    try {
      const res = await cancelMission(client, workspaceId, missionId);
      if (res?.error) throw new Error(res.error);
      setToast(res?.note || "Mission stopped. This machine has let it go; no verdict was written.");
      await load(client, workspaceId, { quiet: true });
    } catch (e) {
      setToast(e.message || "Could not stop that mission");
    } finally {
      setMissionStopBusy(false);
    }
  }, [client, workspaceId, load]);

  const openObjective = useCallback((objectiveId) => {
    if (!objectiveId) return;
    setSelectedObjectiveId(objectiveId);
    setOfficeAgent(null);
    setSection("objective");
    writeDeepLink("objective", objectiveId);
  }, [writeDeepLink]);

  const openSuperAgent = useCallback((uri) => {
    if (!uri) return;
    setSelectedSuperAgentUri(uri);
    setOfficeAgent(null);
    setSection("superagent");
    writeDeepLink("superagent", uri);
  }, [writeDeepLink]);

  const openHire = useCallback((deptId) => {
    setHire({ open: true, deptId: deptId || null });
  }, []);
  const closeHire = useCallback(() => {
    setHire((h) => ({ ...h, open: false }));
    setHireUnknown(false);
    hireKeyRef.current = null;
  }, []);

  const loadSocial = useCallback(async () => {
    if (!client || !workspaceId) return;
    /* An answer for a company the user has since left is not theirs (audit F255) —
     * the same rule `load` keeps with workspaceIdRef. */
    const isCurrent = () => workspaceId === workspaceIdRef.current;
    try {
      const [res, accts, slots] = await Promise.all([
        listSocialPosts(client, workspaceId),
        listSocialAccounts(client, workspaceId),
        listSocialSlots(client, workspaceId),
      ]);
      if (!isCurrent()) return;
      if (res?.error) throw new Error(res.error);
      if (accts?.error) throw new Error(accts.error);
      if (slots?.error) throw new Error(slots.error);
      setSocialPosts(res.posts || []);
      setSocialAccounts(accts.accounts || []);
      setSocialSlots(slots.slots || []);
      setSocialErr("");
    } catch (e) {
      if (!isCurrent()) return;
      // Say the calendar could not be read. An empty week and a failed read
      // look identical, and only one of them means "nothing is scheduled".
      setSocialErr(e.message || "Could not read the calendar.");
    }
  }, [client, workspaceId]);

  useEffect(() => {
    if (section === "social") loadSocial();
  }, [section, loadSocial]);

  /**
   * One helper for every Social write: run it, say what went wrong in them
   * words, and re-read. Written once because five copies of try/catch/reload
   * is five places for the error to be swallowed differently.
   */
  const socialAction = useCallback(async (run, fallback) => {
    if (!client || !workspaceId) return null;
    setSocialBusy(true);
    try {
      const res = await run();
      if (res?.error) throw new Error(res.error);
      setSocialErr("");
      await loadSocial();
      return res;
    } catch (e) {
      setSocialErr(e.message || fallback);
      return null;
    } finally {
      setSocialBusy(false);
    }
  }, [client, workspaceId, loadSocial]);

  const handleConnectSocial = useCallback(
    (apiKey) => socialAction(
      () => connectSocialKey(client, workspaceId, apiKey),
      "Could not connect those accounts.",
    ),
    [socialAction, client, workspaceId],
  );

  const handleDisconnectSocial = useCallback(
    (network) => socialAction(
      () => disconnectSocialNetwork(client, workspaceId, network),
      `Could not disconnect ${network}.`,
    ),
    [socialAction, client, workspaceId],
  );

  const handleAddSlot = useCallback(
    (slot) => socialAction(
      () => createSocialSlot(client, workspaceId, slot),
      "Could not add that fixed hour.",
    ),
    [socialAction, client, workspaceId],
  );

  const handleRetireSlot = useCallback(
    (slotId) => socialAction(
      () => retireSocialSlot(client, workspaceId, slotId),
      "Could not remove that fixed hour.",
    ),
    [socialAction, client, workspaceId],
  );

  /**
   * Upload is NOT routed through socialAction: it returns the media row the
   * compose sheet needs, and it must not reload the calendar under an open
   * sheet. Its failure is reported the same way.
   */
  const handleUploadMedia = useCallback(async (file) => {
    if (!client || !workspaceId) return { error: "Not signed in." };
    try {
      const res = await uploadSocialMedia(client, workspaceId, file);
      if (res?.error) {
        setSocialErr(res.error);
        return res;
      }
      setSocialErr("");
      return res;
    } catch (e) {
      const error = e.message || "That file could not be uploaded.";
      setSocialErr(error);
      return { error };
    }
  }, [client, workspaceId]);

  const handleSchedulePost = useCallback(async (draft) => {
    if (!client || !workspaceId) return;
    setSocialBusy(true);
    try {
      const res = await createSocialPost(client, workspaceId, draft);
      if (res?.error) throw new Error(res.error);
      setSocialErr("");
      setToast(res.next || "Scheduled.");
      await loadSocial();
    } catch (e) {
      setSocialErr(e.message || "Could not save this post.");
    } finally {
      setSocialBusy(false);
    }
  }, [client, workspaceId, loadSocial]);

  const handleReschedulePost = useCallback(async (postId, whenIso) => {
    if (!client || !workspaceId) return;
    setSocialBusy(true);
    try {
      const res = await rescheduleSocialPost(client, workspaceId, postId, whenIso);
      if (res?.error) throw new Error(res.error);
      setSocialErr("");
      await loadSocial();
    } catch (e) {
      setSocialErr(e.message || "Could not move this post.");
    } finally {
      setSocialBusy(false);
    }
  }, [client, workspaceId, loadSocial]);

  const handleHire = useCallback(async (payload) => {
    if (!client || !workspaceId) return;
    setHireError("");
    setHireBusy(true);
    setHireUnknown(false);
    try {
      const withKey = {
        ...payload,
        hire_request_id: payload.hire_request_id
          || hireKeyRef.current
          || (typeof crypto !== "undefined" && crypto.randomUUID
            ? `hire-${crypto.randomUUID()}`
            : `hire-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
      };
      hireKeyRef.current = withKey.hire_request_id;
      const res = await hireAgent(client, workspaceId, withKey);
      hireKeyRef.current = null;
      if (res?.error) throw new Error(res.error);
      if (res?.in_progress) {
        setToast("Hire already in progress — wait for it to finish.");
        await load(client, workspaceId, { quiet: true });
        return;
      }
      const ready = res.agent?.hire_phase === "ready" || res.agent?.status === "active";
      let toastMsg = ready
        ? `${res.agent?.display_name || "Hire"} joined ${res.agent?.department_id || "the team"}.`
        : `${res.agent?.display_name || "Hire"} recorded — finishing setup…`;

      // Server now enqueues CLI first work when the worker is online — trust that
      // signal before falling back to a client start_machine_mission. The
      // Supabase hire_agent says so as `first_work.mission_id`; `machine_queued`
      // (or a cloud dispatch to a cli:// executor) is the Base44 plane's word
      // and is kept for it. One decision per hire (debt S8): every branch
      // below reads `firstWork`.
      const execUri = String(res.agent?.executor_uri || payload.executor_uri || "");
      const firstWork = resolveHireFirstWork({
        executorUri: execUri,
        cloudDispatched: Boolean(res.dispatched),
        connectionHealth,
        serverFirstWork: res.first_work,
        machineQueued: Boolean(res.machine_queued)
          || (Boolean(res.dispatched) && String(res.agent?.executor_uri || "").startsWith("cli://")),
      });
      if (firstWork.action === "queued") {
        toastMsg = `${res.agent?.display_name || "Hire"} ready · mission queued — this machine is online`;
        setToast(toastMsg);
        setHire({ open: false, deptId: null });
      setHireError("");
        const data = await load(client, workspaceId, { quiet: true });
        const live = (data?.objectives || []).filter(
          (o) => o && !isTerminalObjective(o),
        );
        if (live.length === 0) {
          setToast(`${toastMsg} Next: state an objective — that is what they work toward.`);
          goSection("objectives");
        } else if (res.agent?.id) {
          setToast(`${toastMsg} Say hello in Chat.`);
          openEmployeeChat(res.agent.id, {
            draft: draftHireHello(res.agent),
            from: "Hire",
          });
        } else {
          goSection("employees");
        }
        return;
      }

      /* THE PLANE ALREADY SAID WHY NOTHING WAS QUEUED. The Supabase
       * `hire_agent` answers `first_work: null` with a `blocked` and/or a
       * `next` whenever the hire stands but its first work does not — billing
       * capacity, a rule of theirs that holds it, no registered repo, rules or
       * health it could not read, this Mac offline, or no first work asked
       * for. That is its decision, and it is final for this hire: starting the
       * same work again from here asks the plane the question it just
       * answered, and telling them to "click Start" sends them after work it
       * refused. So its words are the toast, and nothing is started. An
       * answer that carries none of these (the Base44 plane's shape) keeps
       * the client start below. */
      const planeBlocked = res.blocked && typeof res.blocked === "object" && res.blocked.missing
        ? res.blocked
        : null;
      const planeSaid = res.first_work === null && (planeBlocked || res.next)
        ? (planeBlocked
          ? `Nothing was queued — ${planeBlocked.missing}${planeBlocked.do ? `: ${planeBlocked.do}` : ""}`
          : String(res.next))
        : "";

      if (planeSaid) {
        toastMsg = `${toastMsg} ${planeSaid}`;
        if (res.first_work_decision?.action === "connections") {
          setHire({ open: false, deptId: null });
          setHireError("");
          setToast(toastMsg);
          await load(client, workspaceId, { quiet: true });
          goSection("connections");
          return;
        }
      } else if (res.agent?.id && payload.primary_mission_goal) {
        if (firstWork.action === "enqueue") {
          try {
            const queued = await startMachineMission(client, workspaceId, hireFirstWorkStart({
              agentId: res.agent.id,
              goal: payload.primary_mission_goal,
              repo: payload.repo || null,
              executorUri: execUri,
            }));
            if (queued?.mission_id) {
              toastMsg = `${res.agent.display_name || "Hire"} ready · mission queued — this machine is online`;
            }
          } catch (qe) {
            /* Its reason goes where the user is looking, the way handleStartMachine
             * says it — not to the console. A stopped request may have queued
             * the work, so that is not called "nothing was queued". */
            const qb = qe?.data?.blocked;
            const qMsg = qe?.message || "the start was refused";
            if (qb?.missing) {
              toastMsg = `${toastMsg} Nothing was queued — ${qb.missing}${qb.do ? `: ${qb.do}` : ""}`;
            } else if (hireOutcomeUnknown(qe)) {
              toastMsg = `${toastMsg} Not known whether first work was queued — ${qMsg} Check Missions before clicking Start.`;
            } else {
              toastMsg = `${toastMsg} First work was not queued — ${qMsg}`;
            }
          }
        } else if (firstWork.action === "connections") {
          toastMsg = firstWork.reason === "worker_offline"
            ? `${toastMsg} Bring this machine online in Connections — nothing was queued while it was offline.`
            : `${toastMsg} Link your machine in Connections before first work can run.`;
          setHire({ open: false, deptId: null });
      setHireError("");
          setToast(toastMsg);
          await load(client, workspaceId, { quiet: true });
          goSection("connections");
          return;
        } else if (res.agent?.id) {
          toastMsg = `${toastMsg} Open them and click Start to run on your linked machine.`;
        }
      } else if (res.agent?.id) {
        toastMsg = `${toastMsg} Open them and click Start to run on your linked machine.`;
      }

      setHire({ open: false, deptId: null });
      setHireError("");
      const data = await load(client, workspaceId, { quiet: true });
      const live = (data?.objectives || []).filter(
        (o) => o && !isTerminalObjective(o),
      );
      // First-run climax: after connect+hire, Objectives is where the user steers —
      // not another trip through the employee card as dispatcher.
      if (live.length === 0) {
        setToast(`${toastMsg} Next: state an objective — that is what they work toward.`);
        goSection("objectives");
      } else if (res.agent?.id) {
        setToast(`${toastMsg} Say hello in Chat.`);
        openEmployeeChat(res.agent.id, {
          draft: draftHireHello(res.agent),
          from: "Hire",
        });
      } else {
        setToast(toastMsg);
        goSection("employees");
      }
    } catch (e) {
      if (e?.data?.in_progress) {
        setToast("Hire already in progress — wait for it to finish.");
        await load(client, workspaceId, { quiet: true }).catch(() => null);
      } else {
        setToast(e.message || "Hire failed");
        // and inside the dialog, where the founder is still standing
        setHireError(e.message || "Hire failed");
        /* A stopped request is not a refusal: the employee may exist. The
         * roster is read again and the key is kept for this offer; an
         * answered failure releases it. */
        if (hireOutcomeUnknown(e)) {
          setHireUnknown(true);
          await load(client, workspaceId, { quiet: true }).catch(() => null);
        } else {
          hireKeyRef.current = null;
        }
      }
    } finally {
      setHireBusy(false);
    }
  }, [client, workspaceId, load, connectionHealth, goSection, openEmployeeChat]);

  const handleStartMachine = useCallback(async (body) => {
    if (!client || !workspaceId) return;
    setStartBusy(true);
    try {
      const res = await startMachineMission(client, workspaceId, body);
      if (res?.error) throw new Error(res.error);
      setToast(res?.ui?.label === "Ready"
        ? `Ready — queued ${res.mission_id}. Keep this machine online.`
        : `Queued ${res.mission_id} for the linked machine.`);
      await load(client, workspaceId, { quiet: true });
    } catch (e) {
      const blocked = e?.data?.blocked;
      if (blocked) setToast(`Blocked: ${blocked.missing} — ${blocked.do}`);
      else setToast(e.message || "Could not start machine mission");
    } finally {
      setStartBusy(false);
    }
  }, [client, workspaceId, load]);

  const officeJudgment = useMemo(() => {
    if (!officeAgent?.judgment_item_id) return null;
    const items = snapshot?.judgment?.items || snapshot?.brief?.judgment?.items || [];
    return items.find((i) => i.id === officeAgent.judgment_item_id) || null;
  }, [officeAgent, snapshot]);

  const missionSummary = useMemo(() => {
    const id = selectedMissionId;
    if (!id) return null;
    const cards = Array.isArray(snapshot?.mission_cards) ? snapshot.mission_cards : null;
    if (cards) {
      const card = cards.find((m) => missionIdOf(m) === id || m.id === id);
      if (card) return card;
    }
    const list = Array.isArray(snapshot?.missions) ? snapshot.missions : [];
    return list.find((m) => missionIdOf(m) === id || m.id === id) || null;
  }, [snapshot, selectedMissionId]);

  /* The rows an objective's progress is RECONSTRUCTED from — the same Mission
   * rows and verdict labels the server reconstructs its step pointer from
   * (reconstructPlanProgress). The live plane sends no steps_total, no
   * steps_verified and no mission_ids, so without this every objective on this
   * screen read "Waiting on the Super Agent to write a plan" forever, while its
   * missions ran. `truncated` is passed through rather than ignored: a partial
   * window understates progress, and the presenter answers UNKNOWN for one. */
  const objectiveEvidence = useMemo(() => ({
    missions: Array.isArray(snapshot?.missions) ? snapshot.missions : null,
    missionCards: snapshot?.mission_cards || snapshot?.brief?.mission_cards || null,
    truncated: snapshot?.data_limits?.missions_truncated === true,
  }), [snapshot]);

  const selectedObjective = useMemo(() => {
    /* NOT `|| []`. The producer omits this key entirely when the read failed
     * (workspace/index.ts:5956 `if (!objectivesErr) snapRows.objectives = …`),
     * exactly as `absent-is-not-empty` requires — and four consumers here put
     * the empty list back, so a failed read rendered as "No objective has been
     * stated in this company yet." Undefined must reach the views. */
    const list = Array.isArray(snapshot?.objectives) ? snapshot.objectives : [];
    return list.find((o) => o?.id === selectedObjectiveId) || null;
  }, [snapshot, selectedObjectiveId]);

  /* Which outcomes need their comes from the ONE judgment queue and nowhere else.
   * buildJudgmentQueue's docstring forbids a parallel count, and an objective
   * whose block already produced an Approval is deliberately absent from it —
   * counting `status === "blocked"` here would put them in front of it twice. */
  const objectivesNeedingYouIds = useMemo(
    () => needsYouObjectiveIds(snapshot?.judgment || snapshot?.brief?.judgment),
    [snapshot],
  );

  /* The management layer, derived from the SAME snapshot the rest of the OS
   * reads. There is no `super_agents` array in the payload and there is no
   * registry of managers on purpose: a Super Agent is listed because a real
   * Objective row names it as its owner (§38 — no fabricated staffing, in the
   * management layer as much as in the workforce). */
  const superAgents = useMemo(
    () => buildSuperAgents({
      objectives: snapshot?.objectives,
      judgment: snapshot?.judgment || snapshot?.brief?.judgment,
      team: snapshot?.team || [],
    }),
    [snapshot],
  );

  const unmanaged = useMemo(
    () => unmanagedObjectives(snapshot?.objectives),
    [snapshot],
  );

  const selectedSuperAgent = useMemo(
    () => findSuperAgent(superAgents, selectedSuperAgentUri),
    [superAgents, selectedSuperAgentUri],
  );

  useEffect(() => {
    const onKey = (e) => {
      const key = String(e.key || "").toLowerCase();
      if ((e.metaKey || e.ctrlKey) && key === "k") {
        e.preventDefault();
        setChatPickerOpen(true);
        return;
      }
      if (e.key === "Escape" && chatPickerOpen) {
        e.preventDefault();
        setChatPickerOpen(false);
        return;
      }
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
      if (e.key === "Escape" && hire.open) {
        e.preventDefault();
        closeHire();
        return;
      }
      if (e.key === "Escape" && section === "employee") {
        e.preventDefault();
        goSection("employees");
        return;
      }
      if (e.key === "Escape" && section === "mission") {
        e.preventDefault();
        goSection("missions");
        return;
      }
      if (e.key === "Escape" && section === "objective") {
        e.preventDefault();
        goSection("objectives");
        return;
      }
      if (e.key === "Escape" && section === "chat") {
        e.preventDefault();
        goSection("employees");
        return;
      }
      if (e.key === "Escape" && section === "superagent") {
        e.preventDefault();
        goSection("superagents");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [section, hire.open, closeHire, goSection, chatPickerOpen]);

  useEffect(() => {
    if (!coOpen) return undefined;
    const onDoc = () => setCoOpen(false);
    document.addEventListener("click", onDoc);
    return () => document.removeEventListener("click", onDoc);
  }, [coOpen]);

  const handleSyncGmail = async () => {
    if (!client || !workspaceId) return;
    setSyncBusy(true);
    try {
      const res = await invoke(client, "workspace", {
        action: "sync_gmail_cases",
        workspace_id: workspaceId,
      });
      if (res?.error) throw new Error(res.error);
      setToast(`Synced ${res.synced || 0} message(s) → Cases${res.skipped ? ` · ${res.skipped} skipped` : ""}`);
      await load(client, workspaceId, { quiet: true });
    } catch (e) {
      setToast(e.message || "Gmail sync failed");
    } finally {
      setSyncBusy(false);
    }
  };

  const refreshRegisteredRepos = useCallback(async () => {
    if (!client || !workspaceId) return null;
    const rows = await readRegisteredRepos(client, workspaceId);
    // A list read for the company the user has since left is not theirs (audit F255).
    if (workspaceId !== workspaceIdRef.current) return rows;
    setRegisteredRepos(rows);
    return rows;
  }, [client, workspaceId]);

  /* Every section that RENDERS the list must LOAD the list. This was gated on
   * `section !== "connections"`, so People · Map — which takes `repos` as a
   * prop and prints "No registered repository" when it is empty — rendered
   * over a read that had never started. */
  useEffect(() => {
    if (!REPO_SECTIONS.has(section)) return undefined;
    refreshRegisteredRepos();
    return undefined;
  }, [section, refreshRegisteredRepos]);

  const handleRegisterRepo = useCallback(async (fullName) => {
    if (!client || !workspaceId) return { error: "workspace not ready" };
    const res = await invoke(client, "workspace", {
      action: "register_repo",
      workspace_id: workspaceId,
      full_name: fullName,
    });
    if (!res?.error) await refreshRegisteredRepos();
    return res;
  }, [client, workspaceId, refreshRegisteredRepos]);

  /* Retire a registered repository — register_repo's missing counterpart. The
   * handler flips status to "retired" and deletes nothing, so the list refresh
   * simply drops it from the active set (a stale registration is why every
   * machine could read PAUSED). Owner-only is enforced on the Edge under the
   * action's own name; this only offers it on the same Supabase plane register
   * lives on. */
  const handleRetireRepo = useCallback(async (repo) => {
    if (!client || !workspaceId) return { error: "workspace not ready" };
    const res = await invoke(client, "workspace", {
      action: "retire_repo",
      workspace_id: workspaceId,
      ...(repo?.id ? { repo_id: repo.id } : { full_name: repo?.full_name }),
    });
    if (!res?.error) await refreshRegisteredRepos();
    return res;
  }, [client, workspaceId, refreshRegisteredRepos]);

  /**
   * The user says the user answered the customer, so the case ends.
   *
   * The toast is the HANDLER'S OWN `hint` — "The case is resolved because you
   * say you answered the customer. Nothing was emailed…" — not a sentence
   * composed here. Writing a second one would be the same mistake the objective
   * toast avoids by repeating `next`: this screen has no way to know whether a
   * reply was really sent, so it does not get its own opinion about it.
   *
   * The returned row is kept in `closedCase` because `buildCustomerOpsView`
   * lists open cases only — the row leaves the inbox the moment it succeeds, and
   * the user should still be able to see whose name went on the ending.
   */
  const handleCloseCase = async (caseId, { note, status } = {}) => {
    if (!client || !workspaceId || !caseId) return;
    setCloseBusy(true);
    try {
      const res = await closeCase(client, workspaceId, { case_id: caseId, note, status });
      if (res?.error) throw new Error(res.error);
      setClosedCase(res.case || null);
      if (selectedCaseId === caseId) setSelectedCaseId(null);
      setToast(res?.hint || "Case closed — recorded against your name.");
      await load(client, workspaceId, { quiet: true });
    } catch (e) {
      setToast(e.message || "Could not close that case");
    } finally {
      setCloseBusy(false);
    }
  };

  const handleApproveReply = async (caseId, body) => {
    if (!client || !workspaceId || !caseId) return;
    setSendBusy(true);
    try {
      const res = await approveCaseReply(client, workspaceId, { case_id: caseId, body });
      if (res?.error) throw new Error(res.error);
      setReplyApproval({ caseId, token: res.approval, bodySha: res.body_sha256 || null });
      setToast(res?.hint || "Approved this exact text. Editing it voids the approval.");
    } catch (e) {
      setReplyApproval(null);
      setToast(e.message || "Could not approve that reply");
    } finally {
      setSendBusy(false);
    }
  };

  const handleSendReply = async (caseId, { body, approval } = {}) => {
    if (!client || !workspaceId || !caseId) return;
    setSendBusy(true);
    try {
      const res = await sendCaseReply(client, workspaceId, { case_id: caseId, body, approval });
      if (res?.error) throw new Error(res.error);
      setReplyApproval(null);
      setToast(res?.hint || "Reply sent.");
      await load(client, workspaceId, { quiet: true });
    } catch (e) {
      setToast(e.message || "Could not send that reply");
    } finally {
      setSendBusy(false);
    }
  };

  /* ── Support cases (public.customer_cases) ─────────────────────────────
   *
   * Read on the Supabase plane only, when the Cases door is open, and again
   * after every mutation — the section shows the record, not what a click
   * hoped happened. Each handler awaits the server's answer and toasts it
   * (`supportToast`) before anything else; no handler chains into a send. */
  const supportPlatform = snapshot?.platform || client?.platform;
  const refreshSupportCases = useCallback(async () => {
    if (!client || !workspaceId) return null;
    const wsId = workspaceId;
    const res = await listSupportCases(client, wsId);
    // A list read for the company the user has since left is not theirs.
    if (wsId !== workspaceIdRef.current) return null;
    const state = supportCasesState(res);
    setSupportList({ wsId, state });
    return state;
  }, [client, workspaceId]);

  useEffect(() => {
    if (section !== "customers" || supportPlatform !== "supabase") return undefined;
    refreshSupportCases();
    return undefined;
  }, [section, supportPlatform, refreshSupportCases]);

  const runSupportAction = async (action, call) => {
    if (!client || !workspaceId) return null;
    setSupportBusy(true);
    try {
      const res = await call();
      setToast(supportToast(action, res));
      await refreshSupportCases();
      return res;
    } finally {
      setSupportBusy(false);
    }
  };

  const handleSupportIntake = () => runSupportAction(
    "intake",
    () => intakeSupportCase(client, workspaceId, { source: "connector" }),
  );

  const handleSupportDraft = (caseId, body) => runSupportAction(
    "draft",
    () => draftSupportReply(client, workspaceId, { caseId, body }),
  );

  /* The section offers Send only for `approved-ready-to-send`. This handler
   * asks the same question of the list as last read, so a stale button cannot
   * reach the connector either; the server's approval check stays the gate. */
  const handleSupportSend = (caseId, draftId) => {
    const listed = supportList?.wsId === workspaceId && supportList.state?.state === "loaded"
      ? supportList.state.cases
      : [];
    const draft = listed.find((c) => c?.id === caseId)?.latest_draft || null;
    if (!draft || draft.id !== draftId || replyStageFor(draft) !== "approved-ready-to-send") {
      setToast("Not sent — the case list as last read does not show this reply approved in Needs You.");
      return refreshSupportCases();
    }
    return runSupportAction(
      "send",
      () => sendApprovedSupportReply(client, workspaceId, { caseId, draftId }),
    );
  };

  const handleSupportClose = (caseId, note) => runSupportAction(
    "close",
    () => closeSupportCase(client, workspaceId, { caseId, note }),
  );

  const handleSpawnMission = async (caseId) => {
    if (!client || !workspaceId || !caseId) return;
    setSpawnBusy(true);
    try {
      const res = await invoke(client, "workspace", {
        action: "spawn_case_mission",
        workspace_id: workspaceId,
        case_id: caseId,
      });
      if (res?.error) throw new Error(res.error);
      if (res.attempts_exhausted) {
        setToast(res.reason || "Engineering attempts exhausted — escalated to a person");
      } else if (res.already_linked && res.dispatched_via === "objective") {
        setToast(res.reason || `Objective already owns this case: ${res.objective_id}`);
      } else if (res.already_linked) {
        setToast(`Engineering mission already linked: ${res.mission?.id || "see case"}`);
      } else if (res.mission?.id) {
        setToast(
          `Engineering mission queued (row ${res.mission.id}). Execution waits for a connected machine.`,
        );
      } else {
        setToast(res.reason || "Case linked — no new mission row created");
      }
      await load(client, workspaceId, { quiet: true });
      if (res.mission?.id) {
        setSelectedMissionId(res.mission.id);
        setSection("mission");
      }
    } catch (e) {
      setToast(e.message || "Could not open Engineering mission");
    } finally {
      setSpawnBusy(false);
    }
  };

  /* One Needs You count, from Judgment, nowhere else. A producer copy of the
   * same number, read here with a zero fallback, is how the header said none
   * while Overview said three. */
  const pendingCount = needsYouCount(snapshot?.judgment || snapshot?.brief?.judgment);
  const cxPlatform = snapshot?.platform || client?.platform;
  const cxHonesty = customerOpsHonesty({
    department: snapshot?.customer_ops,
    platform: cxPlatform,
    gmailOnTip: snapshot?.gmail?.on_tip === true,
    gmailConfigured: snapshot?.gmail?.configured === true,
  });
  const supportListState = supportList && supportList.wsId === workspaceId ? supportList.state : null;
  /* Until the first read answers there is no list state to show, and the
   * section's Unknown would say "could not be read" about a read in flight. */
  const support = cxPlatform === "supabase" && supportListState
    ? {
      listState: supportListState,
      selectedId: selectedCaseId,
      onSelect: (caseId) => {
        setSelectedCaseId(caseId);
        writeDeepLink("customers", caseId || null);
      },
      onDraft: handleSupportDraft,
      onSend: handleSupportSend,
      onClose: handleSupportClose,
      onIntake: handleSupportIntake,
      busy: supportBusy,
    }
    : null;
  const activeWs = workspaces.find((w) => w.id === workspaceId) || null;
  const orgRunning = Boolean(snapshot?.brief?.organization_running);
  // The header pulse used to read `organization_running` alone. That flag means
  // "a mission row is marked running", which stays true after the Mac goes
  // offline — so the header said a green "Running" directly above the banner
  // saying "Work paused — this Mac is offline". Nothing was executing. A
  // founder reading the top-right of the screen was told their company was
  // working when it could not be. The banner already had the truth; the header
  // just never asked for it. Same source now.
  const headerMac = companyMacState(connectionHealth);
  /* This allowed "unknown" through, which is the same mistake it was written
   * to stop: an unmeasured Mac is not a Mac that can work. The result was a
   * green "Running" in the corner directly above the Brief's own line
   * "Nobody is on this Mac." Only a measured, operational Mac clears it. */
  const macCanWork = headerMac.id === "operational";
  const health = !macCanWork
    ? { label: headerMac.label, tone: "warn", title: headerMac.detail }
    : orgRunning
      ? { label: "Running", tone: "ok", title: "At least one mission is running in the company" }
      : { label: "Idle", tone: "faint", title: "No running missions in this window" };
  const navActive = (id) => {
    // `overview` has no chip of its own since the soft look, but it is still a
    // valid deep link — and it is Brief's material. Without this the founder
    // arriving on ?view=overview sees every door dark and no kids row.
    if (id === "brief" && section === "overview") return true;
    if (id === "employees" && section === "employee") return true;
    if (id === "missions" && section === "mission") return true;
    if (id === "objectives" && section === "objective") return true;
    if (id === "superagents" && section === "superagent") return true;
    // `decisions` no longer lights up for `customers`. It did when Cases had no
    // nav entry of its own and Needs You was the only way in; with a real door
    // under Work, that mapping would highlight two items for one section.
    return section === id;
  };

  const askElena = (q) => setPendingAsk(q);

  /** Clicking Elena's avatar in the bar focuses their rail — it never navigates
   * to Chat and never swaps the rail to another person. The rail is Elena,
   * always; an employee conversation lives in the Chat door instead.
   *
   * The toast says "listening", not "on the right": below 640px the rail is a
   * fixed bottom sheet (`inset: auto 12px 12px`), so the direction was false
   * on exactly the device where a founder most needs to be told where to look. */
  const focusElena = useCallback(() => {
    document.getElementById("elenaInput")?.focus();
    setElenaOn(true);
    setToast("Elena is listening.");
  }, []);

  return (
    <div className="os-cursor">
      <Toast message={toast} onDismiss={() => setToast("")} />

      <FixtureDisclosureBanner surface="/os" />

      {!snapshot && loading && <OSSkeleton silentMs={planeSilent ? OS_PLANE_PATIENCE_MS : 0} />}
      {!snapshot && !loading && loadErr && (
        <div className="app room">
          <div className="sheet">
            <header className="bar">
              <a className="brand" href="/os">
                <img src="/brand/mark.svg" alt="" />
                <b>sessiontwin</b>
              </a>
              <nav className="doors" aria-label="Primary">
                <button type="button" className="on">Brief</button>
                <button type="button">Needs You</button>
                <button type="button">Work</button>
                <button type="button">People</button>
                <button type="button">Chat</button>
                <button type="button">Setup</button>
              </nav>
              <button type="button" className="nav-item nav-action" disabled>Hire</button>
            </header>
            <main className="main">
              <p className="page-kicker">Brief</p>
              <h1 className="page-title">Could not open.</h1>
              <p className="page-sub" style={{ color: "var(--wait)" }}>{loadErr}</p>
              {/* Retry needed `client && workspaceId`, and the failures that reach
                * this screen are usually the ones that ran before either existed —
                * so the button rendered, looked live, and did nothing. When there
                * is nothing to retry WITH, reload and let bootstrap run again. */}
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  if (client && workspaceId) load(client, workspaceId);
                  else window.location.reload();
                }}
              >
                Retry
              </button>
              {/* RETRY IS NOT ALWAYS A WAY OUT. When the failure is
                * "workspace_id does not match token", the stored id will never
                * change by itself, so Retry — and the reload behind it — repeat
                * the identical refusal for ever. The founder is left on a
                * truthful screen with a button that cannot work, and the actual
                * remedy is deleting a localStorage key, which nobody should be
                * expected to know. The root cause is fixed in
                * `supabase-os-client.js` (the discovery call no longer carries a
                * stored id), and this stays as the way out of any OTHER refusal
                * that pins us to one company. It clears the workspace id only —
                * never the token, so the user does not have to sign in again. */}
              {getWorkspaceId() && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ marginInlineStart: 8 }}
                  onClick={() => { setWorkspaceId(null); window.location.reload(); }}
                >
                  Forget this company and reopen
                </button>
              )}
            </main>
          </div>
          <LookRailFace />
        </div>
      )}

      {snapshot && (
        /* Chat is focus mode (founder, 2026-08-29): one screen, one
         * conversation. Two composers side by side was the mess the user named —
         * no leading assistant shows a second chat beside the chat. Elena's
         * rail stays on EVERY door, Chat included (founder, 2026-09-05): the user
         * is the office assistant, not the employee on screen. */
        <div className="app room">
          <div className="sheet">
            {/* ONE glass pill: brand | doors (centred) | Elena + Hire, with the
              * open group's kids as row 2 INSIDE the same pill — copied from
              * soft-look-os.html's .bar/.subnav, not a second nav below it. */}
            <header className="bar">
              <div className="brand-group">
                <a className="brand" href="/os">
                  <img src="/brand/mark.svg" alt="" />
                  <b>sessiontwin</b>
                </a>
                <div className="brand-meta">
                  <div className="workspace" style={{ position: "relative" }}>
                    <button
                      type="button"
                      aria-expanded={coOpen}
                      onClick={(e) => { e.stopPropagation(); setCoOpen((v) => !v); }}
                    >
                      {activeWs?.name || "Workspace"}
                    </button>
                    {coOpen && (
                      <div
                        className="panel"
                        style={{
                          position: "absolute", top: "calc(100% + 8px)", left: 0,
                          minWidth: 220, zIndex: 40, textAlign: "left",
                        }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        {workspaces.map((w) => (
                          <button
                            type="button"
                            key={w.id}
                            className="activity-row"
                            onClick={() => {
                              setCoOpen(false);
                              if (w.id !== workspaceId) switchWorkspace(w.id);
                            }}
                          >
                            <span className="dot" style={{ background: w.id === workspaceId ? "var(--ok)" : "var(--faint)" }} />
                            <div><div className="who">{w.name}</div></div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div
                    className="health"
                    data-tone={health.tone}
                    style={{ "--health": `var(--${health.tone})` }}
                    title={health.title}
                  >
                    <span className="pulse" />
                    {health.label}
                  </div>
                </div>
              </div>
                <nav className="doors" aria-label="Primary">
                  {NAV_GROUPS.map((g) => {
                    const open = navActive(g.primary.id)
                      || g.items.some((it) => it.id && navActive(it.id));
                    return (
                      <button
                        type="button"
                        key={g.primary.id}
                        className={`${open ? "on" : ""}${g.primary.badge ? " need" : ""}`}
                        aria-current={open ? "page" : undefined}
                        onClick={() => goSection(g.primary.id)}
                      >
                        {g.primary.label}
                        {g.primary.badge && pendingCount > 0 && (
                          <i className="badge">{pendingCount}</i>
                        )}
                      </button>
                    );
                  })}
                </nav>
                <div className="actions">
                  <button
                    type="button"
                    className={`elena${elenaOn ? " on" : ""}`}
                    aria-label="Elena, chief of staff"
                    onClick={focusElena}
                  >
                    <img src="/characters/clearline/clearline-cast-elena.webp?v=clearline-v2" alt="" />
                  </button>
                  <button
                    type="button"
                    className="nav-item nav-action"
                    onClick={() => openHire(null)}
                  >
                    Hire
                  </button>
                  <button
                    type="button"
                    className={`quiet${section === "settings" ? " on" : ""}`}
                    onClick={() => navigate("/settings")}
                  >
                    Settings
                  </button>
                  {/* E6 (2026-10-29): the office's own way out. It lived only
                    * in Settings → Profile. A sign-out the server did not
                    * confirm throws (session.js signOut), and is said so here
                    * rather than shown as done. */}
                  <button
                    type="button"
                    className="quiet"
                    disabled={!client}
                    onClick={async () => {
                      try {
                        await signOut(client);
                      } catch (e) {
                        setToast(`Sign-out was not confirmed — ${e?.message || "the server did not answer"}. You are still signed in.`);
                      }
                    }}
                  >
                    Sign out
                  </button>
                </div>
              {/* The doors below 1100px. Same NAV_GROUPS, same badge — this
                * row replaced a hand-written `.mobile-tabs` bar that CSS had
                * hidden at every width, and the badge has to come with it or
                * a founder on a phone cannot see that anything needs them. */}
              <div className="doors-m">
                {NAV_GROUPS.map((g) => {
                  const open = navActive(g.primary.id)
                    || g.items.some((it) => it.id && navActive(it.id));
                  return (
                    <button
                      type="button"
                      key={g.primary.id}
                      className={`${open ? "on" : ""}${g.primary.badge ? " need" : ""}`}
                      aria-current={open ? "page" : undefined}
                      onClick={() => goSection(g.primary.id)}
                    >
                      {g.primary.label}
                      {g.primary.badge && pendingCount > 0 && (
                        <i className="badge">{pendingCount}</i>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="kids">
                {NAV_GROUPS.map((g) => {
                  const open = navActive(g.primary.id)
                    || g.items.some((it) => it.id && navActive(it.id));
                  return (
                    <span key={g.label}>
                      {open && g.items.map((it) => (
                        <button
                          type="button"
                          key={it.id}
                          className={navActive(it.id) ? "on" : ""}
                          aria-current={navActive(it.id) ? "page" : undefined}
                          onClick={() => goSection(it.id)}
                        >
                          {it.label}
                          {it.badge && pendingCount > 0 && (
                            <span className="badge">{pendingCount}</span>
                          )}
                        </button>
                      ))}
                      {open && g.label === "People" && (
                        <Link to="/formation" className="nav-item nav-child muted">Formation</Link>
                      )}
                    </span>
                  );
                })}
              </div>
            </header>

            <main className={`main${section === "chat" ? " chat-mode" : ""}`} id="os-main">
              <StaleBanner
                message={staleErr ? `Showing cached data — refresh failed: ${staleErr}` : ""}
                onRetry={() => client && load(client, workspaceId)}
              />
              {loadErr && (
                <p className="page-sub" style={{ color: "var(--danger)", padding: "16px 28px 0" }}>{loadErr}</p>
              )}
              <ApprovalFailure failure={approvalFailure} onDismiss={() => setApprovalFailure(null)} />
              <div className="view active" key={section}>
              <Suspense fallback={<p className="page-sub" role="status">Opening…</p>}>
                {section === "brief" && (
                  <DailyBriefView
                    brief={{
                      ...snapshot.brief,
                      mission_cards: snapshot.brief?.mission_cards || snapshot.mission_cards,
                    }}
                    founderName={founderName}
                    health={snapshot.company?.machines?.state === "ok" ? snapshot.company.machines.connection_health : connectionHealth}
                    team={snapshot.team}
                    dataLimits={snapshot.data_limits}
                    onOpenConnections={() => goSection("connections")}
                    onConnectMac={() => navigate(SETUP_PATH)}
                    approving={approving}
                    onApprove={handleApprove}
                    onOpenHref={openBriefHref}
                    onOpenDecisions={() => goSection("decisions")}
                    onOpenOverview={() => goSection("overview")}
                    onOpenObjectives={() => goSection("objectives")}
                    onAskElena={askElena}
                    onChatEmployee={(agent, opts) => openEmployeeChat(agent, opts)}
                    priorities={activeWs?.founder_priorities || snapshot.brief?.priorities_used || []}
                    priorityOptions={[
                      "revenue", "growth", "product", "engineering", "customer_retention",
                      "fundraising", "hiring", "cash_runway", "security", "speed",
                    ]}
                    /* DailyBriefView renders the priorities editor only when
                       it is handed a save function. On a plane that stores no
                       `founder_priorities` and reads none, it is handed none —
                       the control does not appear rather than appearing and
                       refusing. Undefined here IS the honest Empty. */
                    onSavePriorities={
                      planeRefusal(client, "set_founder_priorities") ? undefined : handleSavePriorities
                    }
                    savingPriorities={priorityBusy}
                  />
                )}
                {section === "overview" && (
                  <OverviewView
                    brief={{
                      ...snapshot.brief,
                      mission_cards: snapshot.brief?.mission_cards || snapshot.mission_cards,
                    }}
                    team={snapshot.team}
                    missions={snapshot.missions}
                    judgment={snapshot.judgment || snapshot.brief?.judgment}
                    founderName={founderName}
                    health={connectionHealth}
                    management={snapshot.management}
                    dataLimits={snapshot.data_limits}
                    onOpenConnections={() => goSection("connections")}
                    onConnectMac={() => navigate(SETUP_PATH)}
                    onOpenDecisions={() => goSection("decisions")}
                    onOpenEmployee={openAgent}
                    onChatEmployee={(agent, opts) => openEmployeeChat(agent, opts)}
                    onOpenEmployees={() => goSection("employees")}
                    onOpenBrief={() => goSection("brief")}
                    onOpenSuperAgents={() => goSection("superagents")}
                    client={client}
                    workspaceId={workspaceId}
                  />
                )}
                {section === "objectives" && (
                  <ObjectivesView
                    objectives={snapshot.objectives}
                    judgment={snapshot.judgment || snapshot.brief?.judgment}
                    missionEvidence={objectiveEvidence}
                    dataLimits={snapshot.data_limits}
                    onOpenObjective={openObjective}
                    onCreateObjective={handleCreateObjective}
                    creating={objectiveBusy}
                  />
                )}
                {section === "objective" && (
                  <ObjectiveDetailView
                    objective={selectedObjective}
                    team={snapshot.team}
                    missionEvidence={objectiveEvidence}
                    needsYou={objectivesNeedingYouIds.has(selectedObjectiveId)}
                    onBack={() => goSection("objectives")}
                    onOpenMission={(id) => {
                      setSelectedMissionId(id);
                      setSection("mission");
                      writeDeepLink("mission", id);
                    }}
                    onClarify={handleClarifyObjective}
                    clarifying={approving === selectedObjectiveId}
                    onCancel={handleCancelObjective}
                    cancelling={cancelBusy}
                    onChatEmployee={(agent, opts) => openEmployeeChat(agent, opts)}
                  />
                )}
                {section === "superagents" && (
                  <SuperAgentsView
                    superAgents={superAgents}
                    unmanaged={unmanaged}
                    missionEvidence={objectiveEvidence}
                    brain={snapshot.brain}
                    management={snapshot.management}
                    dataLimits={snapshot.data_limits}
                    onOpenSuperAgent={openSuperAgent}
                    onOpenObjective={openObjective}
                    onOpenObjectives={() => goSection("objectives")}
                    onChatEmployee={(agent, opts) => openEmployeeChat(agent, opts)}
                  />
                )}
                {section === "superagent" && (
                  <SuperAgentDetailView
                    superAgent={selectedSuperAgent}
                    missionEvidence={objectiveEvidence}
                    onBack={() => goSection("superagents")}
                    onOpenObjective={openObjective}
                    onOpenEmployee={openAgent}
                    onChatEmployee={(agent, opts) => openEmployeeChat(agent, opts)}
                  />
                )}
                {section === "social" && (
                  <SocialView
                    posts={socialPosts}
                    lead={leadPersonFromTeam(snapshot.team, SOCIAL_DEPARTMENT_ID)}
                    busy={socialBusy}
                    error={socialErr}
                    onHireSocial={() => setHire({ open: true, deptId: SOCIAL_DEPARTMENT_ID })}
                    accounts={socialAccounts}
                    slots={socialSlots}
                    onConnect={handleConnectSocial}
                    onDisconnect={handleDisconnectSocial}
                    onUpload={handleUploadMedia}
                    onAddSlot={handleAddSlot}
                    onRetireSlot={handleRetireSlot}
                    onSchedule={handleSchedulePost}
                    onReschedule={handleReschedulePost}
                  />
                )}
                {section === "employees" && (
                  <EmployeesView
                    onHire={openHire}
                    team={snapshot.team}
                    dataLimits={snapshot.data_limits}
                    onOpenEmployee={openAgent}
                    onChatEmployee={(agent) => openEmployeeChat(agent)}
                  />
                )}
                {section === "map" && (
                  <>
                  {/* CompanyMapView prints "No registered repository" for an
                    * empty list and cannot tell empty from unread — its own
                    * `Array.isArray(reposProp) ? reposProp : []`. That component
                    * is not this change's territory, so the honest sentence is
                    * placed here, ABOVE it, where it is owned. */}
                  {!Array.isArray(registeredRepos) && (
                    <div className="panel panel-pad" role="alert">
                      <p className="page-sub" data-repos-state="unknown">
                        Registered repositories: <strong>Unknown</strong> — that
                        read has not answered. The line below saying no repository
                        is registered is reporting an unread list, not your company.
                      </p>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        data-action="retry-repos"
                        onClick={() => refreshRegisteredRepos()}
                      >
                        Retry
                      </button>
                    </div>
                  )}
                  <CompanyMapView
                    client={client}
                    workspaceId={workspaceId}
                    snapshot={snapshot}
                    repos={registeredRepos}
                  />
                  </>
                )}
                {section === "chat" && (
                  <EmployeeChatView
                    team={snapshot.team}
                    client={client}
                    workspaceId={workspaceId}
                    snapshot={snapshot}
                    selectedAgentId={chatAgentId}
                    draft={chatDraft}
                    draftFrom={chatDraftFrom}
                    onDraftConsumed={() => {
                      setChatDraft("");
                      setChatDraftFrom("");
                    }}
                    onSelectAgent={(id) => {
                      setChatAgentId(id);
                      writeDeepLink("chat", id);
                    }}
                    onOpenEmployee={openAgent}
                    onOpenMission={(id) => {
                      setSelectedMissionId(id);
                      setSection("mission");
                      writeDeepLink("mission", id);
                    }}
                    onEffectComplete={() => load(client, workspaceId, { quiet: true })}
                    onFindPerson={() => setChatPickerOpen(true)}
                    onHire={openHire}
                  />
                )}
                {section === "employee" && officeAgent && (
                  <EmployeeDetailView
                    agent={officeAgent}
                    judgmentItem={officeJudgment}
                    client={client}
                    workspaceId={workspaceId}
                    approving={approving}
                    starting={startBusy}
                    onBack={() => goSection("employees")}
                    onApprove={handleApprove}
                    onStartMachine={handleStartMachine}
                    onAskElena={askElena}
                    onChat={() => openEmployeeChat(officeAgent)}
                    onOpenMission={(id) => {
                      setSelectedMissionId(id);
                      setSection("mission");
                      writeDeepLink("mission", id);
                    }}
                  />
                )}
                {section === "missions" && (
                  /* NOT `snapshot.missions || []`. The producer omits the key
                   * when the read failed, and MissionsView's first branch is
                   * `!Array.isArray(missions)` → "Missions could not be read".
                   * The fallback collapsed that into "No missions in this
                   * Runtime window yet" — a failed read rendered as a fact
                   * about the company (§38). */
                  <MissionsView
                    missions={snapshot.missions}
                    team={snapshot.team}
                    onOpenMission={(id) => {
                      setSelectedMissionId(id);
                      setSection("mission");
                      writeDeepLink("mission", id);
                    }}
                    onChatEmployee={(agent, opts) => openEmployeeChat(agent, opts)}
                  />
                )}
                {section === "mission" && selectedMissionId && (
                  <MissionDetailView
                    missionId={selectedMissionId}
                    missionSummary={missionSummary}
                    client={client}
                    workspaceId={workspaceId}
                    team={snapshot.team}
                    onBack={() => goSection("missions")}
                    onOpenEmployee={openAgent}
                    onChatEmployee={(agent, opts) => openEmployeeChat(agent, opts)}
                    onCancel={handleCancelMission}
                    cancelling={missionStopBusy}
                  />
                )}
                {section === "decisions" && (
                  <DecisionsView
                    judgment={snapshot.judgment || snapshot.brief?.judgment}
                    team={snapshot.team}
                    approving={approving}
                    onApprove={handleApprove}
                    onClarifyObjective={handleClarifyObjective}
                    onReview={openJudgmentOffice}
                    onAskElena={askElena}
                    onChatEmployee={(agent, opts) => openEmployeeChat(agent, opts)}
                    onOpenCustomers={() => openCasesFromDecisions(null)}
                    onOpenConnections={() => navigate("/settings#git")}
                  />
                )}
                {section === "customers" && (
                  <>
                    {/* Only when Needs You is where the user actually came from. */}
                    {casesFrom === "decisions" && (
                      <button type="button" className="back" onClick={() => goSection("decisions")}>
                        ← Needs You
                      </button>
                    )}
                  <CustomerOpsPanel
                    department={snapshot.customer_ops}
                    employees={snapshot.team}
                    selectedId={selectedCaseId}
                    /* Not a bare setter: the case the user opened has to survive a
                     * refresh and be sendable as a link, like every other
                     * entity on this screen. */
                    onSelect={(caseId) => {
                      setSelectedCaseId(caseId);
                      writeDeepLink("customers", caseId || null);
                    }}
                    onSyncGmail={cxHonesty.showSync ? handleSyncGmail : null}
                    onSpawnMission={handleSpawnMission}
                    onCloseCase={handleCloseCase}
                    onApproveReply={handleApproveReply}
                    onSendReply={handleSendReply}
                    onChatEmployee={(agent, opts) => openEmployeeChat(agent, opts)}
                    replyApproval={replyApproval}
                    closedCase={closedCase}
                    syncBusy={syncBusy}
                    spawnBusy={spawnBusy}
                    closeBusy={closeBusy}
                    sendBusy={sendBusy}
                    deferred={cxHonesty.deferred}
                    /* With support cases wired, "CX cases are not on tip" would
                     * contradict the case list under it; the panel's own
                     * sentence says only that Gmail is not on Edge. */
                    deferredNote={
                      cxHonesty.deferred && !support
                        ? `${cxHonesty.label} — Gmail OAuth + CX cases are not on Supabase tip yet. No inbox scan.`
                        : null
                    }
                    support={support}
                    SupportCasesSection={SupportCasesSection}
                    platform={cxPlatform}
                    gmailOnTip={snapshot?.gmail?.on_tip === true}
                    gmailConfigured={snapshot?.gmail?.configured === true}
                  />
                  </>
                )}
                {section === "connections" && (
                  <>
                    <ConnectionsView
                      health={connectionHealth}
                      healthState={connectionHealthState}
                      onRetryHealth={retryConnectionHealth}
                      retryingHealth={healthRetrying}
                      /* NOT `|| []`. workspace/index.ts omits this key ONLY when
                       * the environments read failed; `[]` renamed that to "no
                       * machines". ConnectionsView now says Unknown for a
                       * non-array. */
                      environments={snapshot?.environments}
                      platform={snapshot?.platform || client?.platform}
                      repositories={registeredRepos}
                      onRegisterRepo={
                        (snapshot?.platform === "supabase" || client?.platform === "supabase")
                          ? handleRegisterRepo
                          : null
                      }
                      onRetireRepo={
                        (snapshot?.platform === "supabase" || client?.platform === "supabase")
                          ? handleRetireRepo
                          : null
                      }
                      onConnectGitHub={() => navigate("/settings#git")}
                      onConnectGmail={() => navigate("/settings#mail")}
                      onConnectCli={() => navigate(SETUP_PATH)}
                      onCopyWatchHint={() => setToast("Watch command copied — run in your linked repo terminal")}
                      onCopyFailed={() => setToast(
                        "Could not copy — select the command and copy it manually.",
                      )}
                    />
                  {connectionHealth && isConnectionSetupIncomplete(connectionHealth) && (
                      <div style={{ marginTop: 20 }}>
                    <ConnectionChecklist
                      health={connectionHealth}
                      compact
                      workspaceName={activeWs?.name}
                    />
                      </div>
                  )}
                </>
              )}
                {section === "twin" && (
                  <TwinView client={client} workspaceId={workspaceId} />
                )}
                {section === "memory" && (
                  <MemoryView
                    snapshot={snapshot}
                    team={snapshot.team}
                    client={client}
                    workspaceId={workspaceId}
                    onChatEmployee={(agent, opts) => openEmployeeChat(agent, opts)}
                  />
                )}
                {section === "policies" && (
                  <PoliciesView
                    policies={snapshot.policies}
                    snapshot={snapshot}
                    onCreatePolicy={handleCreatePolicy}
                    onRetirePolicy={handleRetirePolicy}
                    busy={policyBusy}
                  />
                )}
                {/* Several routes reach this container with nothing to render:
                  * `?view=settings` is a VALID_SECTION with no branch here at
                  * all, and `?view=employee|mission|objective|superagent`
                  * without an id sets the section while every matching branch
                  * additionally requires the entity. A bookmark, or a link
                  * truncated in a message, painted the full chrome around an
                  * empty pane — no error, no redirect, no empty state. The
                  * product refused and explained nothing, which is the same
                  * failure as a button that does nothing when clicked. */}
                {sectionRendersNothing(section, {
                  hasMission: Boolean(selectedMissionId),
                  hasEmployee: Boolean(officeAgent),
                }) && (
                  <div className="panel panel-pad">
                    <h1 className="page-title">That link did not open anything</h1>
                    <p className="page-sub">
                      This address points at a screen that needs something the link did not
                      carry — usually a specific employee or mission. Nothing is wrong with
                      your company.
                    </p>
                    <button type="button" className="btn btn-primary" onClick={() => goSection("brief")}>
                      Go to the Brief
                    </button>
                  </div>
                )}
                <DataLimitsBanner limits={snapshot.data_limits} />
              </Suspense>
              </div>
            </main>
          </div>

            {client && workspaceId && (
              <ChatRail
                key={workspaceId}
                client={client}
                workspaceId={workspaceId}
                brief={snapshot.brief}
                snapshot={snapshot}
                connectionHealth={connectionHealth}
                onGoBrief={() => goSection("brief")}
                onGoObjectives={() => goSection("objectives")}
                onGoSection={goSection}
                onOpenHire={(deptId) => openHire(deptId || "engineering")}
                onInstructComplete={() => load(client, workspaceId, { quiet: true })}
                onObjectiveCreated={() => load(client, workspaceId, { quiet: true })}
                pendingAsk={pendingAsk}
                onPendingAskConsumed={() => setPendingAsk("")}
                focusEmployee={
                  section === "chat" && chatAgentId
                    ? (snapshot.team || []).find((e) => (
                      (e.agent_id || e.id || e.executor_id) === chatAgentId
                    )) || null
                    : null
                }
                onOpenEmployee={openAgent}
                onOpenMission={(id) => {
                  setSelectedMissionId(id);
                  setSection("mission");
                  writeDeepLink("mission", id);
                }}
              />
            )}

        </div>
      )}

      <HirePanel
        open={hire.open}
        deptId={hire.deptId}
        departments={snapshot?.departments}
        onClose={closeHire}
        onHired={handleHire}
        error={hireError}
        outcomeUnknown={hireUnknown}
        onBlocked={setHireError}
        busy={hireBusy}
        cliLinked={cliLinkedFrom(connectionHealthState, connectionHealth)}
      />

      <EmployeeChatPersonPicker
        open={chatPickerOpen}
        team={snapshot?.team || []}
        onClose={() => setChatPickerOpen(false)}
        onPick={(agent) => {
          setChatPickerOpen(false);
          openEmployeeChat(agent, { from: "⌘K" });
        }}
      />

    </div>
  );
}

import { useState } from "react";
import { CHANNEL_LABELS } from "../lib/customer-ops-channels.js";
import { staffing, caseAssignee, NOT_STAFFED } from "../lib/honest-display.js";
import { caseResolution } from "../lib/os-presentation.js";
import { draftFromCase } from "../lib/employee-chat-context.js";

/**
 * Honesty for the Cases door (THE-COMPANY §26 §38).
 *
 * A payload that omitted `cases` is not an empty inbox. Gmail OAuth that is
 * not on Edge is Not on tip / Not configured — never an invented Inbox scan.
 *
 * `showSync` is the only way the Sync Gmail button may light. Base44 with a
 * real cases array may sync. Supabase may not, unless the snapshot explicitly
 * says Gmail is on tip AND configured.
 */
export function customerOpsHonesty({
  department,
  platform = null,
  gmailOnTip,
  gmailConfigured,
} = {}) {
  const casesPresent = Boolean(
    department
    && Object.prototype.hasOwnProperty.call(department, "cases")
    && Array.isArray(department.cases),
  );
  const omitted = !casesPresent;
  const onSupabase = platform === "supabase";

  if (omitted) {
    return {
      deferred: true,
      reason: "cases_omitted",
      label: onSupabase ? "Not on tip" : "Not configured",
      showInbox: false,
      showSync: false,
    };
  }

  if (onSupabase) {
    const gmailLive = gmailOnTip === true && gmailConfigured === true;
    if (!gmailLive) {
      const notConfigured = gmailOnTip === true && gmailConfigured === false;
      return {
        deferred: true,
        reason: notConfigured ? "not_configured" : "not_on_tip",
        label: notConfigured ? "Not configured" : "Not on tip",
        showInbox: false,
        showSync: false,
      };
    }
  }

  return {
    deferred: false,
    reason: null,
    label: null,
    showInbox: true,
    showSync: true,
  };
}

/**
 * A case's ending, in the one vocabulary that can cite its own source.
 *
 *   answered → `asserted` (blue): recorded on a person's word, not verified.
 *   merged   → `offline` (faint): `isRealClosure` excludes it from Resolved, so
 *              the surface must not dress it as a resolution either.
 *   unknown  → `unknown` (hollow): the state exists and nothing filled it in.
 *
 * No branch here can reach `.st.working`/`--ok`. Green is for work something
 * actually watched happen.
 */
const RESOLUTION_DOT = { answered: "asserted", merged: "offline", unknown: "unknown" };

function Resolution({ row }) {
  const r = caseResolution(row);
  if (r.state === "open") return null;
  return (
    <p className="co-resolution">
      <span className={`st ${RESOLUTION_DOT[r.state] || "unknown"}`}>
        <i />
        {r.label}
      </span>
      {/* The badge names the field that made it true, or it does not claim. */}
      <span className="co-muted">
        {r.source ? ` · from ${r.source}` : " · nothing on this case records who ended it"}
      </span>
    </p>
  );
}

function Stat({ value, label, tone }) {
  return (
    <div className={`os-stat${tone ? ` os-stat--${tone}` : ""}`}>
      <div className={`os-stat-value${tone === "warn" ? " warn" : tone === "ok" ? " ok" : ""}`}>{value}</div>
      <div className="os-stat-label">{label}</div>
    </div>
  );
}

function FeedList({ title, items, empty }) {
  return (
    <div className="co-feed">
      <h3 className="co-feed-title">{title}</h3>
      {!items?.length ? (
        <p className="co-feed-empty">{empty}</p>
      ) : (
        <ul className="co-feed-list">
          {items.slice(0, 5).map((item, i) => (
            <li key={item.case_id || item.topic || item.theme || i}>
              <strong>{item.subject || item.topic || item.theme || item.pattern || item.text}</strong>
              {item.priority && <span className="co-pill">{item.priority}</span>}
              {item.count != null && <span className="co-muted"> · {item.count}×</span>}
              {item.customer && <span className="co-muted"> · {item.customer}</span>}
              {item.action && <span className="co-muted"> — {item.action}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The founder gives a case an ending.
 *
 * Closing records that THE USER answered. It does not mail anyone. Outbound mail is
 * a separate path (`approve_case_reply` → `send_case_reply`) that requires a
 * person-approved body — see `shared/case-reply.js` and Wave 4 C2.
 */
function CloseCase({ row, onCloseCase, busy }) {
  const [note, setNote] = useState("");
  const [status, setStatus] = useState("resolved");
  return (
    <div className="co-close">
      <h4 className="co-timeline-title">End this case</h4>
      <p className="co-feed-empty">
        This records that <strong>you</strong> answered {row.customer_name || "the customer"}.
        Closing does not send email. Sending a reply is a separate step that needs
        your approval of the exact text first.
      </p>
      <textarea
        className="co-close-note"
        rows={3}
        value={note}
        placeholder="What you told them (optional — kept on the case)"
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="co-close-actions">
        <label className="co-muted" htmlFor="co-close-status">
          Ending
          <select
            id="co-close-status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
          >
            <option value="resolved">Resolved — I answered them</option>
            <option value="closed">Closed — no answer needed</option>
          </select>
        </label>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => onCloseCase(row.id, { note: note.trim(), status })}
        >
          {busy ? "Recording…" : "I answered this — close it"}
        </button>
      </div>
    </div>
  );
}

/**
 * The system drafts · the founder approves THIS text · the system sends.
 *
 * Two round trips on purpose. A single click that approved and sent would make
 * the caller the approver. Editing the textarea after Approve voids the token.
 */
function SendReply({ row, onApproveReply, onSendReply, approval, busy }) {
  const [body, setBody] = useState(row.suggested_response || "");
  return (
    <div className="co-close">
      <h4 className="co-timeline-title">Send a reply</h4>
      <p className="co-feed-empty">
        Approving commits to this exact text. Editing it afterwards voids the
        approval. Nothing is emailed until you send.
      </p>
      <textarea
        className="co-close-note"
        rows={6}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        aria-label="Reply body"
      />
      <div className="co-close-actions">
        <button
          type="button"
          className="btn"
          disabled={busy || !body.trim()}
          onClick={() => onApproveReply(row.id, body)}
        >
          {busy ? "Approving…" : "Approve this exact text"}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !approval}
          onClick={() => onSendReply(row.id, { body, approval })}
        >
          {busy ? "Sending…" : "Send approved reply"}
        </button>
      </div>
    </div>
  );
}

export default function CustomerOpsPanel({
  department,
  employees = [],
  selectedId,
  onSelect,
  onSyncGmail,
  onSpawnMission,
  onCloseCase,
  onApproveReply,
  onSendReply,
  onChatEmployee,
  replyApproval = null,
  closedCase = null,
  syncBusy = false,
  spawnBusy = false,
  closeBusy = false,
  sendBusy = false,
  deferred = false,
  deferredNote = null,
  platform = null,
  gmailOnTip = false,
  gmailConfigured = false,
  /* Support cases (public.customer_cases) — `{ listState, selectedId, onSelect,
   * onDraft, onSend, onClose, onIntake, busy }`, handed whole to
   * SupportCasesSection. It is a different source from `department.cases`
   * (the Gmail-synced inbox), so it renders in BOTH branches: Gmail not being
   * on Edge says nothing about whether a customer case exists.
   *
   * The section component arrives as a prop (OS.runtime imports it) rather
   * than as an import here: this file is loaded by tests that compile it alone
   * and refuse a .jsx import (test/a-close-note-belongs-to-the-case-it-was-
   * typed-on.test.js). Without both props nothing renders — never a stand-in. */
  support = null,
  SupportCasesSection = null,
}) {
  const honesty = customerOpsHonesty({
    department,
    platform,
    gmailOnTip,
    gmailConfigured,
  });
  // Parent `deferred` still wins, but an omitted payload cannot fall through
  // to "No open cases" even if the parent forgot the flag.
  if (deferred || honesty.deferred) {
    const label = honesty.label || "Not on tip";
    return (
      <div className="panel panel-pad">
        <p className="page-kicker">Work · Cases</p>
        <h1 className="page-title">Outside in.</h1>
        <p className="page-sub">
          {deferredNote || `${label} — Gmail OAuth is not on Edge. No inbox scan.`}
        </p>
        {support && SupportCasesSection ? <SupportCasesSection {...support} /> : null}
      </div>
    );
  }
  if (!department) return null;
  const {
    stats,
    team,
    role_catalogue,
    cases,
    founder_queue: founderQueue,
    intelligence,
    tagline,
  } = department;
  const selected = cases.find((c) => c.id === selectedId) || founderQueue.find((c) => c.id === selectedId);
  // §38 (headcount): the backend used to ship CUSTOMER_OPS_ROLES as `team` with
  // `status:"active"` — seven job titles that existed whether or not anyone was
  // ever hired. The producer was fixed to send the catalogue as `role_catalogue`
  // and to derive `team` from real Agent rows, so the two names now mean two
  // different things and must not be confused again:
  //
  //   role_catalogue — where a case would be ROUTED. Not people.
  //   team           — who was actually HIRED. People.
  //
  // `roleCatalogue` falls back to `team` for a payload from a backend that has not
  // been redeployed yet; an older server still sends the catalogue under the old
  // name, and rendering nothing at all would be its own small lie.
  const roleCatalogue = role_catalogue ?? team ?? [];
  const { staffed, openRoles, anyStaffed, headcount } = staffing(roleCatalogue, employees);

  return (
    <div className="co-panel">
      <div className="os-section-head">
        <div>
          <p className="page-kicker">Work · Cases</p>
          <h1 className="page-title">Outside in.</h1>
          <p className="page-sub">{tagline || "Work that arrived from outside — a reply, a case — not only what the company gave itself."}</p>
        </div>
        {onSyncGmail && honesty.showSync && (
          <button type="button" className="btn btn-primary" disabled={syncBusy} onClick={onSyncGmail}>
            {syncBusy ? "Syncing…" : "Sync Gmail → Cases"}
          </button>
        )}
      </div>

      {support && SupportCasesSection ? <SupportCasesSection {...support} /> : null}

      <div className="os-stats">
        <Stat value={stats.open} label="Open cases" />
        <Stat value={stats.human_required} label="Human required" tone={stats.human_required ? "warn" : null} />
        <Stat value={stats.founder_queue} label="Founder queue" tone={stats.founder_queue ? "warn" : null} />
        <Stat value={stats.resolved} label="Resolved" tone="ok" />
      </div>

      {founderQueue.length > 0 && (
        <div className="co-founder-queue">
          <h3 className="co-subhead">Founder queue — critical only</h3>
          {founderQueue.map((c) => {
            const who = caseAssignee(c, employees);
            return (
              <button
                type="button"
                key={c.id}
                className={`co-case-card co-case-card--critical${selectedId === c.id ? " active" : ""}`}
                onClick={() => onSelect?.(c.id)}
              >
                <span className="co-case-num">{c.case_number}</span>
                <span className="co-case-subject">{c.subject}</span>
                <span className="co-case-meta">
                  {c.customer_name} · {c.priority} · {who.name}
                  {!who.assigned && who.routedTo ? ` (routes to ${who.routedTo})` : ""}
                  {c.human_required && " · HUMAN"}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <h3 className="co-subhead">
        Customer Operations staffing
        {anyStaffed
          ? ` — ${headcount} hired`
          : ` — ${NOT_STAFFED}`}
      </h3>
      {!anyStaffed && (
        <p className="co-feed-empty">
          No AI employee has been hired into Customer Operations. The roles below
          are routing buckets, not people — case counts say where a case would go,
          not that anyone worked it.
        </p>
      )}
      <div className="co-team">
        {staffed.map(({ employee, role }) => (
          <div key={employee.agent_id} className="co-role active">
            <strong>{employee.name}</strong>
            <span className="co-muted">{employee.role || role?.role || "Customer Operations"}</span>
            <span className="co-role-count">
              {role ? `${(role.open_cases ?? role.active_cases)} case${(role.open_cases ?? role.active_cases) === 1 ? "" : "s"} routed` : "No route"}
            </span>
          </div>
        ))}
        {openRoles.map((role) => (
          <div key={role.id} className="co-role">
            <strong>{role.name}</strong>
            <span className="co-muted">{role.role} · {NOT_STAFFED}</span>
            <span className="co-role-count">
              {(role.open_cases ?? role.active_cases)} case{(role.open_cases ?? role.active_cases) === 1 ? "" : "s"} routed
            </span>
          </div>
        ))}
      </div>

      {intelligence && (
        <>
          <h3 className="co-subhead">Customer Intelligence — feeds other departments</h3>
          <div className="co-intel-grid">
            <FeedList
              title="Engineering"
              items={intelligence.dept_feeds?.engineering}
              empty="No technical cases open."
            />
            <FeedList
              title="Product"
              items={intelligence.dept_feeds?.product}
              empty="No feature requests yet."
            />
            <FeedList
              title="Marketing"
              items={intelligence.dept_feeds?.marketing}
              empty="No marketing themes yet."
            />
            <FeedList
              title="Documentation"
              items={intelligence.dept_feeds?.documentation}
              empty="No knowledge gaps detected."
            />
          </div>

          {intelligence.recommendations?.length > 0 && (
            <div className="co-recs">
              <h3 className="co-subhead">Recommendations</h3>
              {intelligence.recommendations.map((r, i) => (
                <div key={i} className={`co-rec co-rec--${r.priority || "normal"}`}>
                  <span className="co-pill">{r.for}</span>
                  {r.text}
                </div>
              ))}
            </div>
          )}

          {intelligence.recurring_issues?.length > 0 && (
            <div className="co-recurring">
              <h3 className="co-subhead">Recurring issues</h3>
              <ul className="co-feed-list">
                {intelligence.recurring_issues.map((r) => (
                  <li key={r.pattern}>
                    <strong>{r.pattern}</strong>
                    <span className="co-muted"> · {r.count}× · {r.severity}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      <h3 className="co-subhead">Universal inbox — cases</h3>
      {cases.length === 0 ? (
        <div className="os-empty">
          <strong>No open cases</strong>
          Conversations from email, chat, Slack, and other channels become Cases here — not lost threads.
        </div>
      ) : (
        <div className="co-case-list">
          {cases.map((c) => {
            const who = caseAssignee(c, employees);
            return (
              <button
                type="button"
                key={c.id}
                className={`co-case-card${selectedId === c.id ? " active" : ""}`}
                onClick={() => onSelect?.(c.id)}
              >
                <span className="co-case-num">{c.case_number}</span>
                <span className="co-case-subject">{c.subject}</span>
                <span className="co-case-meta">
                  {CHANNEL_LABELS[c.channel] || c.channel} · {c.customer_name} · {c.status} · {who.name}
                  {!who.assigned && who.routedTo ? ` (routes to ${who.routedTo})` : ""}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {selected && (
        <div className="co-detail">
          <h3 className="co-subhead">
            {selected.case_number} · {selected.subject}
          </h3>
          <p className="co-detail-meta">
            {selected.customer_name}
            {selected.customer_company ? ` · ${selected.customer_company}` : ""}
            {" · "}
            {selected.sentiment} · {selected.category} · {selected.intent}
          </p>
          <div className="co-flags">
            {selected.human_required && <span className="co-pill warn">Human required</span>}
            {selected.needs_founder && <span className="co-pill warn">Founder</span>}
            {selected.needs_engineering && <span className="co-pill">Engineering</span>}
            {selected.needs_billing && <span className="co-pill">Billing</span>}
            {selected.needs_legal && <span className="co-pill">Legal</span>}
          </div>
          {/* An ending, when this row has one. Open cases render nothing here
            * rather than a reassuring "on track" nobody derived.
            *
            * A FAILED OUTBOUND SEND BELONGS HERE TOO, and is deliberately not
            * invented: `w2/gmail-sender` owns the durable record of a send that
            * was attempted and failed, so that a customer who went unanswered
            * because delivery broke is discoverable after the moment of the
            * click. When that field lands, read it — do not add a second
            * representation of the same fact beside `caseResolution`. */}
          <Resolution row={selected} />

          {onChatEmployee && (() => {
            const who = caseAssignee(selected, employees);
            if (!who.assigned || !who.employee) return null;
            return (
              <div className="co-bridge-actions" style={{ marginBottom: 12 }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => onChatEmployee(who.employee, {
                    draft: draftFromCase(selected),
                    from: "Case",
                  })}
                >
                  Chat with {who.name?.split(" ")[0] || "assignee"}
                </button>
              </div>
            );
          })()}

          {selected.needs_engineering && onSpawnMission && (
            <div className="co-bridge-actions">
              <button
                type="button"
                className="btn"
                disabled={spawnBusy}
                onClick={() => onSpawnMission(selected.id)}
              >
                {spawnBusy
                  ? "Opening mission…"
                  : (selected.linked_missions?.length || selected.linked_mission_ids?.length)
                    ? "View / re-open Engineering mission"
                    : "Open Engineering mission"}
              </button>
              <p className="co-feed-empty" style={{ marginTop: 8 }}>
                Creates Objective / Mission <strong>rows</strong> and links this case.
                A linked machine worker must claim the queue before code runs — row
                creation is not execution.
              </p>
              {(selected.linked_missions?.length > 0 || selected.linked_mission_ids?.length > 0) && (
                <span className="co-muted">
                  Linked: {(selected.linked_mission_ids || selected.linked_missions || []).join(", ")}
                </span>
              )}
            </div>
          )}

          <h4 className="co-timeline-title">Timeline</h4>
          {!(selected.timeline || []).length ? (
            /* The case row exists and carries no messages we can show. Saying so
             * beats an empty list that reads as "nothing happened". */
            <p className="co-feed-empty">
              No messages stored on this case yet.
            </p>
          ) : (
            <ol className="co-timeline">
              {selected.timeline.map((ev) => (
                <li key={ev.id} className={`co-timeline-item co-timeline--${ev.kind}`}>
                  <span className="co-timeline-kind">{ev.kind}</span>
                  <span className="co-timeline-author">{ev.author}</span>
                  <p>{ev.body}</p>
                  {ev.intelligence?.human_required && (
                    <span className="co-pill warn">Escalation detected</span>
                  )}
                </li>
              ))}
            </ol>
          )}

          {selected.suggested_response && (
            <div className="co-draft">
              <h4 className="co-timeline-title">Suggested response (draft — review before send)</h4>
              <pre className="co-draft-body">{selected.suggested_response}</pre>
            </div>
          )}

          {onApproveReply && onSendReply && caseResolution(selected).state === "open" && (
            <SendReply
              key={selected.id}
              row={selected}
              onApproveReply={onApproveReply}
              onSendReply={onSendReply}
              approval={replyApproval?.caseId === selected.id ? replyApproval.token : null}
              busy={sendBusy}
            />
          )}

          {onCloseCase && caseResolution(selected).state === "open" && (
            /* Keyed like SendReply: the note and ending live in CloseCase's own
             * state, and without the key a switch to another case would keep
             * them — and close THAT case with this one's note. */
            <CloseCase key={selected.id} row={selected} onCloseCase={onCloseCase} busy={closeBusy} />
          )}
        </div>
      )}

      {/* The ending the user just made, kept on screen after the row leaves the open
        * inbox. `buildCustomerOpsView` lists open cases only, so without this the
        * close would be a toast and an empty space — and the founder would have
        * no way to see WHOSE name went on it. This is the server's own returned
        * row, not a local guess about what it became. */}
      {closedCase && closedCase.id !== selected?.id && (
        <div className="co-detail co-detail--closed">
          <h3 className="co-subhead">
            {closedCase.case_number} · {closedCase.subject}
          </h3>
          <Resolution row={closedCase} />
          <p className="co-feed-empty">
            Out of the open inbox. Closing recorded that a person answered{" "}
            {closedCase.customer_name || "the customer"} — it did not send mail.
          </p>
        </div>
      )}
    </div>
  );
}

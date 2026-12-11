/**
 * Support cases — what the founder sees of their customers' cases.
 *
 * Presentational. The page reads `case_list` through
 * `src/lib/support-cases-api.js`, folds the reply with `supportCasesState`,
 * and passes the result here as `listState`. Every action goes back up
 * through a callback; the only local state is the close note and an
 * optional edited reply body.
 *
 * §38, said in this file's own terms:
 *   - a list that could not be read says Unknown and why — never "No cases";
 *   - nothing is styled ok/green except a case verdict of PASS;
 *   - nothing says the reply left unless the server recorded it (`sent`);
 *   - the Send button exists only for `approved-ready-to-send`;
 *   - the verdict on a closed case is the server's, shown as given — the
 *     Close button says so, because the user does not choose it.
 * Held by test/support-cases-section-says-what-it-knows.test.js.
 */
import { useState } from "react";
import { replyStageFor } from "../lib/support-cases-api.js";
import { CHANNEL_LABELS } from "../lib/customer-ops-channels.js";

const STAGE_WORDS = {
  none: "No reply has been drafted for this case yet.",
  "refused-by-check": "The check refused this draft. It did not go to Needs You; nothing went out.",
  "approved-ready-to-send": "You approved this reply in Needs You. It has not gone out yet.",
  denied: "You denied this reply in Needs You. Nothing went out.",
  "sending-outcome-unknown": "Unknown — a send was started and no outcome was recorded. Do not assume the customer has it.",
  sent: "Sent — the connector reported the reply left.",
  "send-failed": "The connector reported the send failed. The customer does not have this reply.",
};

/** The waiting stage covers three approval states; say which one. */
function waitingWords(draft) {
  const approval = draft?.approval_state;
  if (approval === "pending") return "Waiting for you in Needs You — approve or deny this reply there.";
  if (approval === "unknown") return "Unknown — the approval for this draft could not be read. Look in Needs You.";
  if (approval === "approved") return "You approved this reply, but its check verdict is not PASS, so it cannot go out.";
  return "No approval has been asked for this draft yet.";
}

function stageWords(stage, draft) {
  if (stage === "waiting-for-you-in-needs-you") return waitingWords(draft);
  return STAGE_WORDS[stage] || STAGE_WORDS.none;
}

/** The stages from which a new draft may be asked for. */
const CAN_REDRAFT = new Set(["none", "refused-by-check", "denied", "send-failed"]);

function directionLabel(direction) {
  if (direction === "inbound") return "From the customer";
  if (direction === "outbound") return "To the customer";
  if (direction === "internal") return "Internal note";
  return direction || "Unknown direction";
}

function Timeline({ entries }) {
  if (!Array.isArray(entries)) {
    return <p className="co-muted">Unknown — the case timeline was not in the reply.</p>;
  }
  if (entries.length === 0) {
    return <p className="co-muted">The timeline has no entries.</p>;
  }
  return (
    <ol className="co-timeline">
      {entries.map((t, i) => (
        <li key={t?.id || i} className="co-timeline-entry">
          <span className="co-muted">
            {directionLabel(t?.direction)} · {t?.author || "Unknown author"}
            {t?.created_at ? ` · ${t.created_at}` : ""}
          </span>
          <p className="co-timeline-body">{t?.body ?? ""}</p>
        </li>
      ))}
    </ol>
  );
}

function DraftBlock({ draft, stage }) {
  if (!draft) return null;
  const findings = Array.isArray(draft.check_findings) ? draft.check_findings : [];
  const who = draft.drafted_by?.name || draft.drafted_by?.agent_id || null;
  return (
    <div className="co-draft">
      <p className="co-muted">
        Drafted by {who || "Unknown"}
        {draft.draft_source ? ` · source: ${draft.draft_source}` : ""}
      </p>
      <p className="co-draft-check">
        Check verdict: <strong>{draft.check_verdict || "Unknown"}</strong>
      </p>
      {stage === "refused-by-check" && (
        findings.length > 0 ? (
          <ul className="co-findings">
            {findings.map((f, i) => (
              <li key={i} className="co-finding">
                <strong>{f?.rule || "Unnamed rule"}</strong>
                {f?.excerpt ? <q className="co-finding-excerpt">{f.excerpt}</q> : null}
                <span className="co-finding-why"> — {f?.why || "the check gave no reason"}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="co-muted">The check refused this draft and named no finding.</p>
        )
      )}
      <pre className="co-draft-body">{draft.body ?? ""}</pre>
    </div>
  );
}

function CaseDetail({ c, onDraft, onSend, onClose, busy }) {
  const [note, setNote] = useState("");
  const [body, setBody] = useState("");
  const draft = c.latest_draft || null;
  const stage = replyStageFor(draft);
  const closed = c.status === "closed";
  const verdictIsPass = c.verdict === "PASS";

  return (
    <div className="co-detail" data-case-id={c.id}>
      <h3 className="co-subhead">
        {c.case_number ? `${c.case_number} · ` : ""}{c.subject || "No subject"}
      </h3>
      <p className="co-detail-meta">
        {c.customer_name || "Unnamed customer"}
        {c.customer_email ? ` · ${c.customer_email}` : ""}
        {" · "}{CHANNEL_LABELS[c.channel] || c.channel || "Unknown channel"}
        {" · "}{closed ? "Closed" : c.status === "open" ? "Open" : `Status: ${c.status || "Unknown"}`}
      </p>

      <h4 className="co-subhead">Timeline</h4>
      <Timeline entries={c.timeline} />

      <h4 className="co-subhead">Reply</h4>
      <DraftBlock draft={draft} stage={stage} />
      <p className="co-reply-stage" data-stage={stage}>{stageWords(stage, draft)}</p>

      {!closed && stage === "approved-ready-to-send" && onSend && (
        <button
          type="button"
          className="btn btn-primary"
          disabled={Boolean(busy)}
          onClick={() => onSend(c.id, draft.id)}
        >
          Send the approved reply
        </button>
      )}

      {!closed && CAN_REDRAFT.has(stage) && onDraft && (
        <div className="co-redraft">
          <label className="co-muted" htmlFor={`support-reply-${c.id}`}>
            Your own reply (optional — leave empty and the support employee drafts it)
          </label>
          <textarea
            id={`support-reply-${c.id}`}
            className="co-textarea"
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <button
            type="button"
            className="btn"
            disabled={Boolean(busy)}
            onClick={() => onDraft(c.id, body.trim() ? body : undefined)}
          >
            {stage === "none" ? "Draft a reply" : "Draft a new reply"}
          </button>
          <p className="co-muted">A draft is checked first, then waits for your approval in Needs You.</p>
        </div>
      )}

      {closed ? (
        <div className="co-closed">
          <p className={verdictIsPass ? "co-verdict ok" : "co-verdict"}>
            Verdict: <strong>{c.verdict || "Unknown — the server recorded none"}</strong>
          </p>
          <p className="co-verdict-reason">{c.verdict_reason || "The server gave no reason for this verdict."}</p>
          {c.closed_at ? <p className="co-muted">Closed {c.closed_at}</p> : null}
        </div>
      ) : onClose ? (
        <div className="co-close">
          <label className="co-muted" htmlFor={`support-note-${c.id}`}>Note for the record (optional)</label>
          <input
            id={`support-note-${c.id}`}
            className="co-input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            type="button"
            className="btn"
            disabled={Boolean(busy)}
            onClick={() => onClose(c.id, note.trim() ? note : undefined)}
          >
            Close the case
          </button>
          <p className="co-muted">
            You do not choose the verdict. The server decides it from the record — what the
            customer wrote, what was drafted, and whether a reply left.
          </p>
        </div>
      ) : null}
    </div>
  );
}

export default function SupportCasesSection({
  listState,
  selectedId = null,
  onSelect,
  onDraft,
  onSend,
  onClose,
  onIntake,
  busy = false,
}) {
  const intake = onIntake ? (
    <button
      type="button"
      className="btn"
      disabled={Boolean(busy)}
      onClick={() => onIntake({ source: "connector" })}
    >
      Read new mail from the connector
    </button>
  ) : null;

  const head = (
    <div className="os-section-head">
      <div>
        <p className="page-kicker">Support · Cases</p>
        <h2 className="page-title">Customer cases</h2>
      </div>
      {intake}
    </div>
  );

  if (!listState || listState.state === "unknown" || !["empty", "loaded"].includes(listState.state)) {
    return (
      <div className="co-panel support-cases">
        {head}
        <div className="os-empty">
          <strong>Unknown — the case list could not be read</strong>
          <span className="co-muted"> {listState?.why || "No list state was given."}</span>
        </div>
      </div>
    );
  }

  if (listState.state === "empty") {
    return (
      <div className="co-panel support-cases">
        {head}
        <div className="os-empty">
          <strong>No customer has written yet</strong>
          <span className="co-muted"> When one does, the case opens here.</span>
        </div>
      </div>
    );
  }

  const cases = Array.isArray(listState.cases) ? listState.cases : [];
  const selected = cases.find((c) => c?.id === selectedId) || null;

  return (
    <div className="co-panel support-cases">
      {head}
      {listState.truncated && (
        <p className="co-muted">
          The server cut this list off — {cases.length} case{cases.length === 1 ? "" : "s"} shown, more exist.
        </p>
      )}
      <div className="co-case-list">
        {cases.map((c) => (
          <button
            type="button"
            key={c.id}
            className={`co-case-card${selectedId === c.id ? " active" : ""}`}
            onClick={() => onSelect?.(c.id)}
          >
            <span className="co-case-num">{c.case_number}</span>
            <span className="co-case-subject">{c.subject || "No subject"}</span>
            <span className="co-case-meta">
              {c.customer_name || c.customer_email || "Unnamed customer"} · {c.status === "closed" ? "Closed" : c.status === "open" ? "Open" : c.status || "Unknown"}
            </span>
          </button>
        ))}
      </div>
      {selected && (
        <CaseDetail
          key={selected.id}
          c={selected}
          onDraft={onDraft}
          onSend={onSend}
          onClose={onClose}
          busy={busy}
        />
      )}
    </div>
  );
}

import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { fetchFounderQuery, fetchFounderInstruct, createObjective } from "../lib/os-api.js";
import { briefChatIntro, formatCitations } from "../lib/os-ui.js";
import { isFounderInstruct } from "../../base44/shared/founder-orchestrator.js";
import { parseObjectiveFromChat } from "../lib/founder-home.js";

export const CHAT_CHIPS = [
  "What happened while I slept?",
  "Why did Engineering stop?",
  "What deserves my attention today?",
  "Objective: Ship the highest-risk fix / done when tests pass",
];

// §38: a suggestion chip must not carry a number the founder never set.
// "max $200" was a spend cap invented by the UI, attached to no row and no
// policy — one click and the secretary would have carried it into a chain.
export const INSTRUCT_CHIPS = [
  "Check insurance emails and activate travel coverage — ask me before any payment",
  "Handle inbox from billing@ and summarize action items",
  "Arrange renewal payment for workspace Pro — ask before charging",
];

export default function FounderChatCore({
  client,
  workspaceId,
  initialBrief,
  className = "fc-panel",
  showHeader = true,
  headerTitle = "Founder Chat",
  headerSubtitle = "Ask · instruct · or Objective: …",
  onClose,
  expandHref,
  onInstructComplete,
  onObjectiveCreated,
}) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (initialBrief && messages.length === 0) {
      setMessages([{
        role: "os",
        text: briefChatIntro(initialBrief),
        cite: formatCitations(initialBrief.citations),
      }]);
    }
  }, [initialBrief, messages.length]);

  const send = useCallback(async (text) => {
    const q = String(text || "").trim();
    if (!q || !client || !workspaceId) return;
    setMessages((m) => [...m, { role: "user", text: q }]);
    setInput("");
    setBusy(true);
    try {
      const objective = parseObjectiveFromChat(q);
      if (objective) {
        const res = await createObjective(client, workspaceId, objective);
        // A REFUSED CREATE IS NOT A RECORDED OBJECTIVE.
        //
        // The result was rendered unconditionally, so "Objective recorded ·
        // <their own words>" was printed over a 400, a 402 and a 403 alike — the
        // company plainly agreeing to something it had just declined. The same
        // swallowed refusal that was closed on the OS rail (`ChatRail.jsx`,
        // 2026-09-18); this surface reaches a founder through
        // `FounderChatBubble` from both Dashboard and Runtime, so it is not a
        // copy of a dead path.
        if (res?.error) {
          const remedy = typeof res.blocked?.do === "string" ? res.blocked.do.trim() : "";
          throw new Error(remedy ? `${res.error} — ${remedy}` : String(res.error));
        }
        const next = res?.next
          || (objective.target
            ? "Nothing has run yet — the next tick picks this up if an employee, a repo, and this machine are online."
            : "No target was given — say what success means before the company starts.");
        setMessages((m) => [...m, {
          role: "os",
          text: `Objective recorded · ${objective.statement}\n${next}`,
          cite: res?.objective?.id ? `Objective · ${res.objective.id.slice(0, 8)}…` : "Objective",
          instruct: true,
        }]);
        onObjectiveCreated?.(res);
      } else if (isFounderInstruct(q)) {
        const res = await fetchFounderInstruct(client, workspaceId, q);
        if (res?.error) {
          const remedy = typeof res.blocked?.do === "string" ? res.blocked.do.trim() : "";
          throw new Error(remedy ? `${res.error} — ${remedy}` : String(res.error));
        }
        // `|| 0` printed "Chain · 0 steps" for a chain that was never reported,
        // which is a measurement where there was none. An unreported chain says
        // so; a chain of genuinely zero steps is a different fact and still
        // says zero.
        const steps = Array.isArray(res?.chain) ? res.chain.length : null;
        const cite = res.payment_approval_id
          ? `Chain · approve in OS → ${res.payment_approval_id.slice(0, 8)}…`
          : res.completed ? "Chain complete"
          : steps === null ? "Chain · steps not reported"
          : `Chain · ${steps} step${steps === 1 ? "" : "s"}`;
        setMessages((m) => [...m, {
          role: "os",
          text: res.answer,
          cite,
          instruct: true,
          paymentApprovalId: res.payment_approval_id,
        }]);
        onInstructComplete?.(res);
      } else {
        const res = await fetchFounderQuery(client, workspaceId, q);
        setMessages((m) => [...m, {
          role: "os",
          text: res.answer,
          cite: formatCitations(res.citations),
        }]);
      }
    } catch (e) {
      setMessages((m) => [...m, { role: "os", text: e.message || "Could not reach workspace.", cite: "" }]);
    } finally {
      setBusy(false);
    }
  }, [client, workspaceId, onInstructComplete, onObjectiveCreated]);

  return (
    <div className={className}>
      {showHeader && (
        <div className="fc-header">
          <div className="fc-header-brand">
            <span className="fc-avatar" aria-hidden="true" />
            <div>
              <h2 className="fc-header-title">{headerTitle}</h2>
              <p className="fc-header-sub">{headerSubtitle}</p>
            </div>
          </div>
          <div className="fc-header-actions">
            {expandHref && (
              <Link className="fc-header-link" to={expandHref} onClick={onClose}>
                Full chat
              </Link>
            )}
            {onClose && (
              <button type="button" className="fc-header-close" onClick={onClose} aria-label="Close chat">
                ×
              </button>
            )}
          </div>
        </div>
      )}
      <div className="fc-messages">
        {messages.map((msg, i) => (
          <div className={`fc-msg fc-msg--${msg.role}${msg.instruct ? " fc-msg--instruct" : ""}`} key={i}>
            <span className="fc-msg-label">{msg.role === "user" ? "You" : "Secretary"}</span>
            <div className="fc-bubble">
              <p className="fc-bubble-text">{msg.text}</p>
              {msg.cite && <span className="fc-cite">{msg.cite}</span>}
              {msg.paymentApprovalId && (
                <Link className="fc-instruct-cta" to="/os">Approve payment in OS →</Link>
              )}
            </div>
          </div>
        ))}
        {busy && (
          <div className="fc-msg fc-msg--os">
            <span className="fc-msg-label">Secretary</span>
            <div className="fc-bubble fc-bubble--typing">Planning chain…</div>
          </div>
        )}
      </div>
      <div className="fc-footer">
        <div className="fc-chips">
          {CHAT_CHIPS.map((c) => (
            <button type="button" key={c} className="fc-chip" onClick={() => send(c)} disabled={busy}>
              {c}
            </button>
          ))}
        </div>
        <div className="fc-chips fc-chips--instruct">
          {INSTRUCT_CHIPS.map((c) => (
            <button type="button" key={c} className="fc-chip fc-chip--instruct" onClick={() => send(c)} disabled={busy}>
              ▶ {c.length > 48 ? `${c.slice(0, 48)}…` : c}
            </button>
          ))}
        </div>
        <div className="fc-input-wrap">
          <div className="fc-input-box">
            <input
              className="fc-input"
              placeholder="Ask a question — or instruct: Check emails, activate insurance…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && send(input)}
              disabled={busy}
            />
            <button type="button" className="btn btn-primary fc-send" onClick={() => send(input)} disabled={busy}>
              →
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createObjective,
  fetchFounderQuery,
  fetchFounderInstruct,
  approveDecision,
} from "../../lib/os-api.js";
import { answerDidNotDo, formatCitations } from "../../lib/os-ui.js";
import { UNKNOWN } from "../../lib/honest-display.js";
import {
  parseObjectiveFromChat,
  parseHireFromChat,
  parseJudgmentFromChat,
  isWhatMattersQuery,
  isSoftConsentAttempt,
  pendingApprovalIdFromSnapshot,
  railScheduleRefusal,
} from "../../lib/founder-home.js";
import {
  buildFounderNextSuggestions,
  founderChatOpener,
  railChipText,
} from "../../lib/founder-next.js";
import { isFounderInstruct } from "../../../base44/shared/founder-orchestrator.js";
import EmployeeContextPanel from "./EmployeeContextPanel.jsx";

/* The fixed row (Objective… · Needs You · What matters? · Hire …) is always
 * rendered, so a chip below it that says or does one of those four things is
 * the same step offered twice. The fallback carries only what the fixed row
 * does not already offer; "State an objective…", "Open Needs You" and a second
 * "What matters?" were each a repeat. Pinned by
 * elena-rail-keeps-focus-and-announces.test.js. */
const FALLBACK_CHIPS = [
  { id: "fallback:brief", label: "What happened while I was away?", action: { type: "send", text: "What happened while I was away?" } },
];

/* `buildFounderNextSuggestions` also feeds the opener and "What matters?",
 * where these two read as the next step and stay. On the rail they are the
 * fixed Objective… and Hire … chips under another name, doing the same thing. */
const COVERED_BY_FIXED_ROW = new Set(["direction:none", "staffing:none"]);

export default function ChatRail({
  client,
  workspaceId,
  brief,
  snapshot,
  connectionHealth,
  onGoBrief,
  onGoObjectives,
  onGoSection,
  onOpenHire,
  onInstructComplete,
  onObjectiveCreated,
  onJudgmentAnswered,
  pendingAsk,
  onPendingAskConsumed,
  focusEmployee = null,
  onOpenEmployee,
  onOpenMission,
}) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [introReady, setIntroReady] = useState(false);
  /* Below 640px the rail is a docked composer strip (os-look-room.css); this
   * is whether it is expanded to the conversation. Class-only on a desktop —
   * no rule reads `.phone-open` above 640px, so the desktop rail is untouched. */
  const [phoneOpen, setPhoneOpen] = useState(false);
  const msgsRef = useRef(null);

  const suggestions = useMemo(
    () => buildFounderNextSuggestions(snapshot, connectionHealth),
    [snapshot, connectionHealth],
  );

  useEffect(() => {
    if (introReady) return;
    if (!brief && !snapshot) return;
    setMessages([{
      role: "os",
      text: founderChatOpener(brief, suggestions),
      cite: suggestions[0]?.cite || formatCitations(brief?.citations),
    }]);
    setIntroReady(true);
  }, [brief, snapshot, suggestions, introReady]);

  useEffect(() => {
    const el = msgsRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const send = useCallback(async (text) => {
    const q = String(text || "").trim();
    if (!q || !client || !workspaceId) return;
    setMessages((m) => [...m, { role: "user", text: q }]);
    setInput("");
    setBusy(true);
    // A question asked from the docked strip opens the conversation so the
    // answer is not delivered into a hidden box.
    setPhoneOpen(true);
    try {
      const objective = parseObjectiveFromChat(q);
      if (objective) {
        const res = await createObjective(client, workspaceId, objective);
        if (res?.error) throw new Error(res.error);
        setMessages((m) => [...m, {
          role: "os",
          text: res?.next
            || "Objective recorded. Nothing has run yet — the next tick picks this up if an employee, a repo, and this machine are online.",
          cite: objective.target
            ? "Objective · target set"
            : "Objective · no target yet (Brain may ask what done looks like)",
          goObjectives: true,
        }]);
        onObjectiveCreated?.(res);
        return;
      }

      const hire = parseHireFromChat(q);
      if (hire) {
        onOpenHire?.(hire.department_id);
        setMessages((m) => [...m, {
          role: "os",
          text: `Opening hire for ${hire.department_id}. Nothing has been hired — finish the offer in the hire door.`,
          cite: `Hire · ${hire.department_id} · door`,
        }]);
        return;
      }

      const judgment = parseJudgmentFromChat(q);
      if (judgment) {
        const res = await approveDecision(client, judgment.approvalId, judgment.answer);
        if (res?.error) throw new Error(res.error);
        /* "The company continues" is not said when the plane answered that
         * the answer did not set it going (runs-exhausted card, plan not
         * adopted, lease not released). The plane's own sentence is said instead. */
        const notDone = answerDidNotDo(res);
        setMessages((m) => [...m, {
          role: "os",
          text: notDone.length
            ? `Judgment recorded: ${judgment.answer}. ${notDone.join(" ")}`
            : judgment.answer === "approve"
              ? "Judgment recorded: approve. The company continues from this decision."
              : "Judgment recorded: deny. The company will not treat this as consent.",
          cite: `Needs You · ${judgment.approvalId.slice(0, 8)}… · ${judgment.answer}`,
          goNeedsYou: true,
        }]);
        onJudgmentAnswered?.(res);
        return;
      }

      if (isSoftConsentAttempt(q)) {
        const pendingId = pendingApprovalIdFromSnapshot(snapshot);
        setMessages((m) => [...m, {
          role: "os",
          text: pendingId
            ? `"${q}" is not Judgment. Needs You is waiting — reply exactly:\nApprove: ${pendingId}\nor\nDeny: ${pendingId}`
            : `"${q}" is not Judgment and not an Objective. State an outcome with Objective: …, or open Needs You when something is waiting.`,
          cite: pendingId ? `Needs You · ${pendingId.slice(0, 8)}… · format` : "Judgment · format",
          goNeedsYou: Boolean(pendingId),
        }]);
        if (pendingId) setInput(`Approve: ${pendingId}`);
        return;
      }

      if (isWhatMattersQuery(q)) {
        const lines = suggestions.length
          ? suggestions.map((s, i) => `${i + 1}. ${s.label} — ${s.why}`).join("\n")
          : "Nothing is queued for your judgment. State an objective if the company has no live outcome.";
        setMessages((m) => [...m, {
          role: "os",
          text: suggestions.length
            ? `What matters, from Company OS:\n${lines}`
            : lines,
          cite: suggestions[0]?.cite || "OS · what matters",
        }]);
        return;
      }

      /* Schedule grammar reaches this rail because the founder learned it in an
       * employee's room. It is refused here, not executed: a schedules row is
       * owned by one agent_id and this rail is nobody's room.
       *
       * THE POSITION IS LOAD-BEARING. It sits after every guard that must still
       * win — Objective, Hire, Judgment, soft consent, what-matters — and
       * immediately before `isFounderInstruct`, because that is the line where a
       * run stops being reserved. One rung later and "Schedule: check the PRs /
       * monday 08:30" is still billed as an immediate mission whose goal is the
       * literal typed string. */
      const scheduleRefusal = railScheduleRefusal(q);
      if (scheduleRefusal) {
        setMessages((m) => [...m, {
          role: "os",
          text: scheduleRefusal.text,
          cite: scheduleRefusal.cite,
        }]);
        return;
      }

      if (isFounderInstruct(q)) {
        /* THE REMEDY RODE ONLY THE BRANCH THAT NEVER RUNS. On the Supabase
         * plane every refusal of `founder_instruct` is non-2xx, so the client
         * THROWS (`supabase-os-client.js` sets `err.response = { data, status }`
         * and `web/api.js invokeError` rethrows with the body at `e.data`); it
         * never resolves with `{ error }`. The catch below rendered `e.message`
         * alone, so every `blocked.do` that `workspace/index.ts` sends from this
         * action was dropped: the 400 "repository required" ("Register
         * owner/name, then instruct again"), the 403 "repository not registered
         * for this workspace" ("Register the repo before instruct"), and the
         * two 409 rule refusals from `policyStartRefusal` (held by a rule,
         * more active rules than a start reads). The founder read what stopped
         * them and not what to do. The thrown body's `blocked.do` is appended
         * here exactly as the resolved branch appends it, read field by field
         * from `e.data` and then `e.response.data`.
         *
         * NOT FIXED HERE: the run-cap 402 from this action sends
         * `{ error, upgrade: true }` and no `blocked`, so a free founder at them
         * cap still reads only "Started-run limit reached on the free plan".
         * Its remedy lives in `runCapRemedy` on the server and reaches this
         * rail only when that branch sends `blocked.do`; this rail does not
         * invent it. Pinned by a-refusal-in-the-chat-rail-keeps-its-remedy.test.js. */
        let res;
        try {
          res = await fetchFounderInstruct(client, workspaceId, q);
        } catch (e) {
          const sent = e?.data?.blocked?.do ?? e?.response?.data?.blocked?.do;
          const remedy = typeof sent === "string" ? sent.trim() : "";
          const said = String(e?.message || e?.data?.error || e?.response?.data?.error || "").trim();
          if (remedy && !said.includes(remedy)) {
            throw new Error(said ? `${said} — ${remedy}` : remedy);
          }
          throw e;
        }
        /* THE ONLY BRANCH ON THIS RAIL THAT DID NOT READ `res.error`.
         *
         * Its two neighbours above both do — `createObjective` and
         * `approveDecision` each `throw new Error(res.error)` — and so does the
         * same call in `os/views/EmployeeChatView.jsx`. This one did not, and
         * `founder_instruct` refuses often and by design: an unregistered repo,
         * a blocked executor, a run cap (`workspace/index.ts` returns 400, 402,
         * 403 and 404 from that action, each with a sentence that names the way
         * out). On every one of those the rail rendered an OS bubble whose text
         * was `undefined` and whose citation read "Chain · 0 steps" — an empty
         * message under a claim that a chain ran — and then called
         * `onInstructComplete`, so the shell refreshed as though work had been
         * queued. The founder was told, in their company's own voice, that
         * something started. Nothing had, and the reason the user needed was
         * discarded in the same line. §38.
         *
         * The refusal is thrown into the existing catch, which renders the
         * server's own sentence. `blocked.do` is appended when the handler sent
         * one, because a refusal that names the remedy is the whole point of
         * that field and it was being dropped too. */
        if (res?.error) {
          const remedy = typeof res.blocked?.do === "string" ? res.blocked.do.trim() : "";
          throw new Error(remedy ? `${res.error} — ${remedy}` : String(res.error));
        }
        /* `res.chain?.length || 0` PRINTED A STEP COUNT NOBODY SENT. A reply
         * that carries no `chain` has not told this rail that the chain was
         * empty; it has told it nothing, and "0 steps" is the confident zero
         * §38 names. The count renders when there is one to render, and the
         * citation says "Chain" and stops when there is not. */
        const chainSteps = Array.isArray(res?.chain) ? res.chain.length : null;
        const cite = res.payment_approval_id
          ? `Chain · approve in Needs You → ${res.payment_approval_id.slice(0, 8)}…`
          : res.completed
            ? "Instruct · finished"
            : chainSteps === null
              ? `Chain · steps ${UNKNOWN}`
              : `Chain · ${chainSteps} step${chainSteps === 1 ? "" : "s"}`;
        setMessages((m) => [...m, {
          /* `res.answer` is the company speaking. A reply that carries none has
           * not spoken, and an empty bubble under a citation reads as a silent
           * yes — the shape a founder trusts most and can check least. */
          role: "os",
          text: res.answer || `The instruction was accepted and the company sent no answer to show. What it did is ${UNKNOWN} — open Work to see whether a mission was queued.`,
          cite,
          paymentApprovalId: res.payment_approval_id,
        }]);
        onInstructComplete?.(res);
      } else {
        try {
          const res = await fetchFounderQuery(client, workspaceId, q);
          if (res?.error) throw Object.assign(new Error(String(res.error)), { data: res });
          setMessages((m) => [...m, {
            role: "os",
            text: res.answer,
            cite: formatCitations(res.citations),
          }]);
        } catch (e) {
          /* A FAILED QUESTION IS NOT A MISSING DOOR (audit F18). This catch was
           * bare and always said "The query door is not on this control
           * plane." — over a 503 read refusal, a timeout or an expired session
           * on a plane that serves `founder_query`, with the server's own
           * sentence discarded. (A `status === 404` check sat above it and
           * could never fire: `res` is the parsed body.) Only a plane that
           * answers `unknown action` lacks the door; every other failure is
           * told in the words that came back, and says nothing changed. */
          const said = String(e?.message || "").trim();
          const noDoor = /^unknown action\b/i.test(String(e?.data?.error || said));
          setMessages((m) => [...m, noDoor
            ? {
              role: "os",
              text: "The query door is not on this control plane.",
              cite: "founder_query · unavailable",
            }
            : {
              role: "os",
              text: said
                ? `${said}${/[.!?]$/.test(said) ? "" : "."} Nothing was changed.`
                : "The company could not answer just now — nothing was changed.",
              cite: "founder_query · failed",
            }]);
        }
      }
    } catch (e) {
      setMessages((m) => [...m, { role: "os", text: e.message || "Could not reach workspace.", cite: "" }]);
    } finally {
      setBusy(false);
    }
  }, [client, workspaceId, snapshot, onInstructComplete, onObjectiveCreated, onJudgmentAnswered, onOpenHire, suggestions]);

  const onSuggestion = useCallback((s) => {
    if (!s?.action) return;
    if (s.action.type === "section") {
      const section = s.action.section;
      if (section === "objectives") onGoObjectives?.();
      else if (section === "brief") onGoBrief?.();
      else onGoSection?.(section);
      return;
    }
    if (s.action.type === "open_hire") {
      onOpenHire?.(s.action.department_id || "engineering");
      return;
    }
    if (s.action.type === "prompt") {
      setInput(s.action.text || "");
      return;
    }
    if (s.action.type === "send" && s.action.text) send(s.action.text);
  }, [onGoBrief, onGoObjectives, onGoSection, onOpenHire, send]);

  useEffect(() => {
    if (!pendingAsk) return;
    onPendingAskConsumed?.();
    send(pendingAsk);
  }, [pendingAsk, onPendingAskConsumed, send]);

  const chips = suggestions.length
    ? suggestions.filter((s) => !COVERED_BY_FIXED_ROW.has(s.id))
    : FALLBACK_CHIPS;

  // Escape collapses the expanded phone conversation. Nothing listens above
  // 640px in effect: the class it removes has no desktop rule.
  useEffect(() => {
    if (!phoneOpen) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setPhoneOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [phoneOpen]);

  return (
    <aside className={`rail${phoneOpen ? " phone-open" : ""}`} aria-label="Chief of Staff">
      <div className="face" aria-hidden="true">
        <img src="/characters/clearline/clearline-cast-elena.webp?v=clearline-v2" alt="" />
        <div className="chat-h">
          <b>Elena</b>
          <p>Chief of Staff</p>
        </div>
      </div>
      <div className="well">
        {focusEmployee ? (
          <EmployeeContextPanel
            agent={focusEmployee}
            onOpenEmployee={onOpenEmployee}
            onOpenMission={onOpenMission}
          />
        ) : null}
        {/* A log, politely live: a screen reader hears each new line Elena or
          * the user adds without being moved off the composer. */}
        <div className="msgs rail-body" id="elena-conversation" ref={msgsRef} role="log" aria-live="polite">
          {messages.map((m, i) => (
            <div className={`msg ${m.role === "user" ? "user you" : "elena"}`} key={i}>
              <span className="label lab">{m.role === "user" ? "You" : "Elena"}</span>
              <div className="bub">
                {m.text}
                {m.cite ? (
                  <div style={{ marginTop: 8, fontSize: 11, color: "var(--mute)" }}>{m.cite}</div>
                ) : null}
                {m.paymentApprovalId && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ marginTop: 10 }}
                    onClick={() => onGoSection?.("decisions")}
                  >
                    Approve in Needs You →
                  </button>
                )}
                {m.goObjectives && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ marginTop: 10 }}
                    onClick={() => onGoObjectives?.()}
                  >
                    Open Objectives →
                  </button>
                )}
                {m.goNeedsYou && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ marginTop: 10 }}
                    onClick={() => onGoSection?.("decisions")}
                  >
                    Open Needs You →
                  </button>
                )}
              </div>
            </div>
          ))}
          {busy && (
            <div className="msg elena">
              <span className="label lab">Elena</span>
              <div className="bub">Thinking…</div>
            </div>
          )}
        </div>
        <div className="dock rail-composer">
          <div className="chips suggest" aria-label="Suggested next steps">
            {/* Always-reachable operate-company actions — F4. */}
            <button
              type="button"
              disabled={busy}
              onClick={() => setInput("Objective: ")}
            >
              Objective…
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onGoSection?.("decisions")}
            >
              Needs You
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => send("What matters?")}
            >
              What matters?
            </button>
            {/* The ellipsis is the affordance, not decoration: this chip opens
              * the hire door, it does not hire. HirePanel is a four-step offer
              * and nothing is hired until the user finishes it — which is what the
              * typed-hire reply already says in words ("finish the offer in
              * the hire door"). A bare "Hire" in a transcript reads as the act
              * rather than the door, and the sibling chip says "Objective…"
              * for exactly this reason. */}
            <button
              type="button"
              disabled={busy}
              onClick={() => onOpenHire?.("engineering")}
            >
              Hire …
            </button>
            {chips.map((c) => (
              <button
                type="button"
                key={c.id}
                disabled={busy}
                title={c.title || c.why || c.cite || ""}
                onClick={() => {
                  if (c.action) onSuggestion(c);
                  else send(c.label);
                }}
              >
                {railChipText(c)}
              </button>
            ))}
          </div>
          <div className="compose rail-input-row">
            <button
              type="button"
              className="rail-toggle"
              aria-expanded={phoneOpen}
              aria-controls="elena-conversation"
              aria-label={phoneOpen ? "Close the conversation with Elena" : "Open the conversation with Elena"}
              onClick={() => setPhoneOpen((v) => !v)}
            >
              <img src="/characters/clearline/clearline-cast-elena.webp?v=clearline-v2" alt="" />
            </button>
            <input
              id="elenaInput"
              type="text"
              placeholder="Ask the office"
              title="Objective · Hire · Approve — yes is never consent"
              autoComplete="off"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && !busy && send(input)}
              /* readOnly, not disabled. A browser moves focus off a control the
               * moment it becomes disabled and will not give it back, so every
               * Enter left their caret nowhere and the user clicked back in to ask
               * again. readOnly holds the question still while Elena thinks
               * and keeps their place; Enter is refused above while busy. */
              readOnly={busy}
              aria-busy={busy}
            />
            <button type="button" className="btn btn-primary btn-sm" onClick={() => send(input)} disabled={busy}>
              Send
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}

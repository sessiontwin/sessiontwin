import { useEffect, useState } from "react";
import FounderChatCore from "./FounderChatCore.jsx";
import "../styles/founder-chat.css";

export default function FounderChatBubble({
  client,
  workspaceId,
  initialBrief,
  badge = 0,
}) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!client || !workspaceId) return null;

  return (
    <div className={`fc-widget${open ? " fc-widget--open" : ""}`}>
      {open && (
        <>
          <button type="button" className="fc-widget-backdrop" aria-label="Close chat" onClick={() => setOpen(false)} />
          <div className="fc-widget-panel" role="dialog" aria-label="Founder Chat">
            <FounderChatCore
              client={client}
              workspaceId={workspaceId}
              initialBrief={initialBrief}
              className="fc-panel fc-panel--bubble"
              onClose={() => setOpen(false)}
              expandHref="/os"
            />
          </div>
        </>
      )}
      <button
        type="button"
        className="fc-launcher"
        aria-expanded={open}
        aria-label={open ? "Close Founder Chat" : "Open Founder Chat"}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? (
          <span className="fc-launcher-icon" aria-hidden="true">×</span>
        ) : (
          <>
            <span className="fc-launcher-icon" aria-hidden="true">◌</span>
            <span className="fc-launcher-label">Ask</span>
          </>
        )}
        {!open && badge > 0 && <span className="fc-launcher-badge">{badge}</span>}
      </button>
    </div>
  );
}

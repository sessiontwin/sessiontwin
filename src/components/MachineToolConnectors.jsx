import { useState } from "react";
import {
  MACHINE_TOOLS,
  machineToolConnectSteps,
  machineToolIsUngoverned,
  machineToolIsUnproven,
} from "../lib/machine-tools.js";
import { machineToolStatusPill } from "../lib/github-connector-status.js";
import { COMPANY_ONE_SENTENCE, COMPANY_WHO_PAYS } from "../lib/customer-company.js";
import "../styles/machine-tools.css";

/**
 * Connect with Claude Code. Cursor is listed as Blocked until LIVE-PROVEN.
 * Codex and Gemini are listed as ungoverned — never "Connect with" / Connected / available.
 * Status comes from connection_health.machine_tools (worker PATH + login),
 * not cloud OAuth — BYOK stays on the machine.
 *
 * Cursor: Blocked until founder LIVE-PROVEN (D2.6) — PATH is not available.
 * Codex / Gemini: Ungoverned until a hook path exists (PATH is not enough).
 */
/**
 * The library's blurbs are the engineering register — "BYOK", "worker PATH",
 * "no hook path" — and they are mirrored server-side with a drift test that
 * requires both copies to be identical. So the translation happens HERE, at
 * the surface, exactly as the pill word below does: the founder reads them
 * words, the constant keeps the register, and nothing can drift because
 * nothing was copied.
 */
function founderBlurb(tool) {
  if (tool.id === "claude-code") {
    return "The default tool. Runs on your machine, on your own Claude key or subscription.";
  }
  return tool.blurb;
}

export default function MachineToolConnectors({
  health,
  onRefresh,
  compact = false,
}) {
  const w = health?.workspace || {};
  /* §38: a failed, pending or shapeless health read is Unknown. It used to
   * become `connected: false` for every tool, which drew "Not connected" and a
   * primary "Connect with Claude Code" beside the page's own Unknown card and
   * sent a linked founder back through setup. `connected` is only read from a
   * real machine_tools list; without one, nothing about a tool is measured. */
  const unread = !Array.isArray(health?.machine_tools) || health.machine_tools.length === 0;
  const statuses = unread ? MACHINE_TOOLS : health.machine_tools;
  const [openId, setOpenId] = useState(null);
  const [copied, setCopied] = useState("");

  async function copy(cmd) {
    if (!cmd) return;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(cmd);
      setTimeout(() => setCopied(""), 2000);
    } catch {
      setCopied("");
    }
  }

  return (
    <div className={`machine-tools${compact ? " machine-tools--compact" : ""}`}>
      {!compact && (
        <p className="machine-tools-lead">
          {COMPANY_ONE_SENTENCE} {COMPANY_WHO_PAYS}
          {" "}Connect means the tool is installed and you are logged in on this machine —
          SessionTwin never stores Claude/Cursor keys.
          Cursor stays Blocked until it is proven live. Codex and Gemini are not governed by the company yet, so they are not available.
        </p>
      )}
      {statuses.map((tool) => {
        const open = openId === tool.id;
        const pill = machineToolStatusPill(tool);
        const ungoverned = machineToolIsUngoverned(tool) || pill.label === "Ungoverned";
        const unproven = machineToolIsUnproven(tool) || (pill.label === "Blocked" && tool.id === "cursor");
        const unavailable = ungoverned || unproven;
        /* Blocked / Not governed are product policy and stay true without a
         * read. Connected / Not connected is a measurement, and there is none. */
        const unknown = unread && !unavailable;
        const steps = machineToolConnectSteps(tool, {
          cli_linked: Boolean(w.cli_linked),
          worker_online: Boolean(w.worker_online),
        });
        return (
          <div key={tool.id} id={`conn-tool-${tool.id}`} className="machine-tool-row">
            <div className="settings-row" style={{ paddingLeft: 0, paddingRight: 0, border: 0 }}>
              <div>
                <h3>{tool.label}</h3>
                <p>
                  {/* The lib's blurb for an unavailable tool is engineering
                    * ("worker PATH and stwin observation", "no hook path").
                    * Same truth, founder words: the company cannot supervise
                    * this tool yet, so it is not offered. */}
                  {unavailable
                    ? (ungoverned
                      ? `${tool.label} is not governed by the company yet — a program on this machine is not an employee. Not available until it is.`
                      : `${tool.label} is Blocked until it is proven live — being installed on this machine is not enough. Not available yet.`)
                    : unknown
                    ? (onRefresh
                      ? "Whether this tool is connected could not be read — Refresh status."
                      : "Whether this tool is connected could not be read.")
                    : tool.connected
                    ? `Ready on ${tool.environment_label || "the machine you connected"}`
                    : founderBlurb(tool)}
                </p>
              </div>
              {/* The lib's pill word for Codex/Gemini is "Ungoverned"; the founder
                * reads "Not governed". The logic above keeps reading the lib's word. */}
              {unknown
                ? <span className="pill">Unknown</span>
                : <span className={pill.className}>{pill.label === "Ungoverned" ? "Not governed" : pill.label}</span>}
            </div>
            <div className="settings-actions" style={{ marginTop: 10 }}>
              {!unknown && (
                <button
                  type="button"
                  className={tool.connected && !unavailable ? "btn btn-secondary" : "btn btn-primary"}
                  onClick={() => setOpenId(open ? null : tool.id)}
                >
                  {ungoverned
                    ? `Why ${tool.label} is unavailable`
                    : unproven
                    ? `Why ${tool.label} is Blocked`
                    : tool.connected
                    ? `How ${tool.label} connects`
                    : `Connect with ${tool.label}`}
                </button>
              )}
              {onRefresh && (
                <button type="button" className="btn btn-secondary" onClick={onRefresh}>
                  Refresh status
                </button>
              )}
            </div>
            {open && !unknown && (
              <ol className="machine-tool-steps">
                {steps.map((s) => (
                  <li key={s.id}>
                    <strong>{s.title}</strong>
                    <span>{s.detail}</span>
                    {s.href && (
                      <a href={s.href} target="_blank" rel="noreferrer">
                        Install docs
                      </a>
                    )}
                    {s.cmd && (
                      <button type="button" className="cmd-chip" onClick={() => copy(s.cmd)}>
                        {copied === s.cmd ? "Copied" : s.cmd}
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </div>
        );
      })}
    </div>
  );
}

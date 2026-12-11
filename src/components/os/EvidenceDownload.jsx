import { useState } from "react";
import { EVIDENCE_CLAIMS, EVIDENCE_FORMAT } from "../../../base44/shared/evidence-export.js";
import { fetchEvidenceExport, planeRefusal } from "../../lib/os-api.js";

function triggerDownload(bundle, { missionId } = {}) {
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const day = String(bundle.exported_at || new Date().toISOString()).slice(0, 10);
  const mid = missionId || bundle.mission_id || "workspace";
  a.download = `${EVIDENCE_FORMAT}.${mid}.${day}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Founder download of a third-party-checkable evidence bundle.
 * Caption is the frozen EVIDENCE_CLAIMS.does_not_prove list.
 * Revoke is labelled eventual; isolation is not LIVE; D4.6 stays blocked.
 */
export default function EvidenceDownload({ client, workspaceId, missionId = null, variant = "os" }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");

  const onDownload = async () => {
    if (!client || !workspaceId) return;
    setBusy(true);
    setErr("");
    setOk("");
    try {
      const res = await fetchEvidenceExport(client, workspaceId, {
        ...(missionId ? { mission_id: missionId } : {}),
      });
      if (res?.error) throw new Error(res.error);
      const bundle = res?.bundle;
      if (!bundle || bundle.format !== EVIDENCE_FORMAT) {
        throw new Error("No evidence bundle returned");
      }
      const claims = bundle.claims || {};
      if (claims.isolation_live || claims.enterprise_security || claims.tamper_proof) {
        throw new Error("Refused: bundle overclaims");
      }
      if (claims.d4_6 && claims.d4_6 !== "BLOCKED-ON-PLATFORM") {
        throw new Error("Refused: D4.6 must stay BLOCKED-ON-PLATFORM");
      }
      triggerDownload(bundle, { missionId: res.mission_id || missionId });
      setOk(
        "Downloaded. A third party can recompute; they should not take our word. "
          + "Revoke is eventual. Isolation is not LIVE.",
      );
    } catch (ex) {
      setErr(ex.message || "Could not download evidence");
    } finally {
      setBusy(false);
    }
  };

  /* The frozen claim labels, behind a door. They are load-bearing for a
   * third party checking the bundle and noise for a founder reading them
   * settings — the same facts, said once in their words above the door and
   * once in engineering's inside it. */
  const honesty = (
    <details className="what-this-proves" data-what-this-proves="evidence">
      <summary>What this proves</summary>
      <p className={variant === "settings" ? undefined : "brief-hint"} style={{ marginTop: 8 }}>
        Labels: revoke=<code>{EVIDENCE_CLAIMS.revoke}</code>
        {" · "}isolation_live=<code>{String(EVIDENCE_CLAIMS.isolation_live)}</code>
        {" · "}d4_6=<code>{EVIDENCE_CLAIMS.d4_6}</code>
        {" · "}soft_cas=<code>{EVIDENCE_CLAIMS.soft_cas}</code>
      </p>
    </details>
  );

  /* THE PROMISE IS MADE BEFORE THE CLICK; THE REFUSAL ARRIVED AFTER IT.
   *
   * `fetchEvidenceExport` already asks `planeRefusal(client, "export_evidence")`
   * and answers honestly — `supabase/functions/workspace/index.ts` has no
   * `export_evidence` action at all. But this component asked nothing: it
   * printed "JSON a stranger can recompute (signatures, Merkle root,
   * inclusion)" and enabled the button on `!client || !workspaceId` alone.
   *
   * Evidence a stranger can recompute is this product's proof-of-honesty
   * surface. A founder showing it to a customer or an investor read a specific
   * claim about a downloadable signed bundle, clicked, and got a red sentence
   * saying the ledger it describes does not exist here — after the user had already
   * promised it out loud. The truth arrived; it arrived too late to be useful.
   *
   * The post-click refusal was already correct and is untouched. What changes is
   * that the same answer is asked BEFORE the promise. */
  const refusal = planeRefusal(client, "export_evidence");

  const caption = refusal ? (
    <>
      <p className={variant === "settings" ? undefined : "brief-hint"}>
        Not on this plane yet. {refusal.error}
      </p>
      {honesty}
    </>
  ) : (
    <>
      {/* "It proves what ran and what was graded" stood here and was cut on
        * 2026-09-17: nothing measures it. EVIDENCE_CLAIMS.does_not_prove says
        * in its own words that the bundle does NOT prove the reporting machine
        * was honest (binding, not remote attestation) — which is precisely
        * "what ran". The recomputable half above is the measured claim and is
        * enough on its own. */}
      <p className={variant === "settings" ? undefined : "brief-hint"}>
        JSON a stranger can recompute (signatures, Merkle root, inclusion). It does
        not prove who could read what, that access is revoked the instant it is
        removed, or that the file cannot be forged by someone who holds the keys.
      </p>
      {/* The summary said "What this proves" over a list of what it does not.
        * A label that misstates its own contents is the same defect as a claim
        * that overstates a measurement, one level up. */}
      <details className="what-this-proves" data-what-this-proves="evidence-does-not-prove">
        <summary>What this does not prove</summary>
        <p className={variant === "settings" ? undefined : "brief-hint"}>It does not prove:</p>
        <ul className="evidence-does-not-prove">
          {EVIDENCE_CLAIMS.does_not_prove.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </details>
      {honesty}
    </>
  );

  if (variant === "settings") {
    return (
      <div id="evidence" className="settings-row">
        <div>
          <h3>Download evidence</h3>
          {caption}
        </div>
        <div>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy || !client || !workspaceId || Boolean(refusal)}
            onClick={onDownload}
          >
            {busy ? "Preparing…" : "Download evidence"}
          </button>
          {err && <p className="err">{err}</p>}
          {ok && <p className="ok-msg">{ok}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="section" id="evidence">
      <div className="section-head">
        <h2 className="section-title">Evidence</h2>
      </div>
      <div className="panel panel-pad">
        <p className="brief-empty" style={{ margin: 0 }}>Download evidence</p>
        {caption}
        <button
          type="button"
          className="btn btn-secondary"
          style={{ marginTop: 12 }}
          disabled={busy || !client || !workspaceId || Boolean(refusal)}
          onClick={onDownload}
        >
          {busy ? "Preparing…" : "Download evidence"}
        </button>
        {err && <p className="err" style={{ marginTop: 8 }}>{err}</p>}
        {ok && <p className="ok-msg" style={{ marginTop: 8 }}>{ok}</p>}
      </div>
    </div>
  );
}

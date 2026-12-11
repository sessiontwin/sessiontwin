import { buildBrainPanel } from "../../lib/company-brain-presentation.js";

/**
 * WHAT THE COMPANY IS THINKING — above the managers, because it is above them.
 *
 * It sits on the Super Agents page rather than getting a page of its own for the
 * same reason it has no scheduler of its own: a second surface would be a second
 * place to look, and the founder already has one place where management lives.
 *
 * It asks for NOTHING. There is no button here, no count that feeds the judgment
 * queue, no badge. Everything a founder must act on reaches them through
 * `buildJudgmentQueue`, and this panel is analysis — the difference matters,
 * because a panel that grew a "needs you" number would be growing the exact
 * metric this layer exists to shrink (§11).
 *
 * Renders nothing at all when the snapshot carries no Brain section. An empty
 * pane would be a claim that the company knows nothing, and "this deployment
 * does not have the entities yet" is a different fact.
 */
export default function CompanyBrainPanel({ brain }) {
  const view = buildBrainPanel(brain);
  if (!view) return null;

  return (
    <div className="section">
      <div className="section-head">
        <h2 className="section-title">What the company is thinking</h2>
        <span className="section-count">
          {`${view.acting_count} of ${view.deciding_count} being worked on`}
        </span>
      </div>

      <div className="panel panel-pad">
        <div className="brief-row">
          <span className="brief-label">Limiting factor</span>
          <strong className={view.bottleneck.known ? "" : "unmeasured"}>
            {view.bottleneck.label}
          </strong>
        </div>
        {view.bottleneck.why && <p className="blurb">{view.bottleneck.why}</p>}
        {view.bottleneck.also.length > 0 && (
          <p className="brief-hint">
            {`Also on the record: ${view.bottleneck.also.join(" · ")}`}
          </p>
        )}

        <div className="brief-row" style={{ marginTop: 14 }}>
          <span className="brief-label">Your attention per verified outcome</span>
          <strong className={view.attention.known ? "" : "unmeasured"}>
            {view.attention.value}
          </strong>
        </div>
        {view.attention.detail && <p className="brief-hint">{view.attention.detail}</p>}

        {view.knowledge.length > 0 && (
          <p className="brief-hint" style={{ marginTop: 14 }}>
            {`What it knows: ${view.knowledge.map((k) => `${k.count} ${k.kind}`).join(" · ")}`}
          </p>
        )}
      </div>

      {view.decisions.length > 0 && (
        <div className="panel mission-list" style={{ marginTop: 12 }}>
          {view.decisions.map((d, i) => (
            <div className="mission-row" key={d.objective_id || `decision-${i}`}>
              <div className="mission-main">
                <div className="mission-top">
                  <h3>{d.label}</h3>
                  {!d.acting && <span className="pill">Not acting</span>}
                </div>
                {d.why && <p className="blurb">{d.why}</p>}
                {d.unknowns.length > 0 && (
                  <p className="brief-hint">{`Not known: ${d.unknowns.join(" · ")}`}</p>
                )}
                {/* The self-critique, filtered to what it caught. Shown because
                    "here is what is most likely wrong about this" is the half a
                    founder can act on; "seven checks passed" is not. */}
                {d.weakest_points.map((w) => (
                  <p className="brief-hint" key={w.question}>
                    {`Weakest point — ${w.question.replace(/_/g, " ")}: ${w.detail}`}
                  </p>
                ))}
              </div>
              <div className="mission-side">
                <div>
                  <span>Cited rows</span>
                  <strong className={d.citation_count ? "" : "unmeasured"}>
                    {d.citation_count || "None"}
                  </strong>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

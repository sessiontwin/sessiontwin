import { missionHonestyLine, missionHonestyWords, missionIdOf, deptLabel, executorLabel } from "../../../lib/os-presentation.js";
import { realText } from "../../../lib/honest-display.js";
import { lookPortraitSrc } from "../../../lib/look-portrait.js";

export default function MissionsView({ missions, team, onOpenMission, onChatEmployee: _onChatEmployee }) {
  const list = missions || [];
  // Absent means the read failed; an empty array means there is genuinely no
  // work. The producer omits the key on error precisely so these stay
  // distinguishable, and `|| []` was collapsing them into "no missions".
  const measured = Array.isArray(missions);

  if (!measured) {
    return (
      <>
        <p className="page-kicker">Work</p>
        <h1 className="page-title">What's on.</h1>
        <p className="page-sub">
          Missions could not be read just now, so this is not a list of your work.
          Nothing was changed.
        </p>
      </>
    );
  }

  return (
    <>
      <p className="page-kicker">Work</p>
      <h1 className="page-title">What's on.</h1>
      <p className="page-sub">
        {list.length
          ? "Missions. Cases. Social. Children of this door."
          : "No missions in this window yet."}
      </p>
      <div className="mission-list">
        {list.length === 0 ? (
          <p className="brief-empty">Hire an employee or give the company an objective.</p>
        ) : list.map((m) => {
          const words = missionHonestyWords(m);
          const st = words.state;
          // §38: a blurb is a real one or none — never the producer's
          // "Mission" / "No action needed" filler.
          const blurb = realText(m.impact, m.recommendation);
          const missionId = missionIdOf(m);
          // Both sides through the one helper: a team card names the mission it owns
          // as `mission_id`, a raw row names itself `id`, and this comparison used to
          // read `t.mission_id === m.mission_id` — undefined on both sides for every
          // raw row, so the Chat button never appeared for any mission.
          const owner = (team || []).find((t) => missionIdOf(t) === missionId) || null;
          return (
            <button
              type="button"
              className="job"
              key={missionId}
              onClick={() => onOpenMission?.(missionId)}
            >
              <img src={lookPortraitSrc(owner)} alt="" />
              <div>
                <b>{m.title}</b>
                <p>
                  {m.owner || executorLabel(m)}
                  {m.department_id ? ` · ${deptLabel(m.department_id)}` : ""}
                  {blurb ? ` · ${blurb}` : ""}
                </p>
              </div>
              <span className={`st ${st}`}>
                <i className={`dot${st === "waiting" || st === "blocked" ? " wait" : st === "working" || st === "reviewing" ? " mac" : ""}`} />
                {missionHonestyLine(m)}
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
}

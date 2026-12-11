import { UNKNOWN } from "../../../lib/honest-display.js";

/*
 * One row of a mission's Progress rail, on its own so it can be RENDERED.
 *
 * It lived inline in MissionDetailView, where the only thing a test could reach
 * was the text of the call site: a `false &&` in front of the per-row read left
 * every regex green while the rail went back to a column of effect labels. This
 * module imports nothing but `honest-display.js`, so `renderToStaticMarkup` can
 * draw it from `node --test` the same way ConnectionsView is drawn, and a test
 * can assert on what the founder would read rather than on what the file says.
 *
 * It decides nothing about progress. The row labels and `stepIdx` (which row
 * is done / current) are computed by MissionDetailView from `settledStepCount`
 * and the truncation state, exactly as before, and MissionDetailView still owns
 * the `steps.map` — the honesty ordering of the Progress arms is pinned there.
 * `step` is `null` whenever the rows did not come from a successful ledger read:
 * the fenced summary timeline carries no detail and is drawn as bare labels, as
 * it always was.
 */

/**
 * The label over a step the model wrote in its own words. Not a status, not a
 * verdict, and it says so — the model's "all tests pass" is its account of the
 * work, and a founder reading it on the Progress rail must not take it for the
 * verifier's PASS, which lives in the Verdict row and nowhere else.
 */
export const MODEL_WORDS_LABEL = "The model's own words — its account, not a verdict";

/**
 * The toggle over the model's paragraph. It says "as stored", never "whole":
 * nothing on this page can know whether the passage was cut. The machine caps
 * what it posts and the report Edge slices every `detail` at 20,000 characters
 * (supabase/functions/report/index.ts, `String(item.detail).slice(0, 20000)`),
 * and neither leaves a marker a browser could read. So completeness is Unknown,
 * and the sentence under the toggle says that rather than implying otherwise.
 */
export const MODEL_PASSAGE_TOGGLE = "The passage as stored";
export const MODEL_PASSAGE_WHOLENESS = `Whether this is everything the model wrote here is ${UNKNOWN}: a long passage can be cut before it reaches the plane, and nothing marks the cut.`;

/* The quote rule: existing `--line` token, no new colour, no pill, no tone —
 * a verdict on this page is a `pill`, and the model's words never wear one. */
const MODEL_QUOTE_STYLE = Object.freeze({
  margin: "4px 0 0",
  paddingLeft: 10,
  borderLeft: "2px solid var(--line)",
  fontSize: 13.5,
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
});

const WRAP_HINT_STYLE = Object.freeze({ whiteSpace: "pre-wrap", overflowWrap: "anywhere" });

function namedText(value) {
  if (typeof value !== "string") return null;
  const s = value.trim();
  return s || null;
}

/**
 * The thing a step acted on, as the plane stored it: a path for a file effect,
 * the command for a run. `null` when the payload names neither — the row then
 * says nothing about a target rather than inventing one.
 *
 * Same four shapes `effectTargetLabel` in morning/lib/ledger.js reads off an
 * EffectProposed (`{path}`, `{command}`, `{url}`, or a bare string), whitespace
 * collapsed so a heredoc is one line. NOT redacted here. Redaction belongs to
 * the writer — `redactSecrets` in ledger.js, which today masks titles and
 * resolved evidence; morning at d757891 puts no `target` in a payload at all —
 * and a second copy of that rule in the browser would be the one that drifts.
 * A writer that adds `payload.target` owes it the same mask its title gets.
 *
 * @param {*} target `payload.target` off a ledger row
 * @returns {string|null}
 */
export function stepTargetText(target) {
  const one = (v) => {
    const s = namedText(v);
    return s ? s.replace(/\s+/g, " ") : null;
  };
  if (typeof target === "string") return one(target);
  if (!target || typeof target !== "object") return null;
  return one(target.path) || one(target.command) || one(target.url);
}

/**
 * One ledger row, read as something that HAPPENED rather than as a title.
 *
 * THE DEFECT THIS REPLACES. The rail drew `s.title || s.kind` and nothing else,
 * while the Edge's `mission_detail` selects `detail` and `payload` for every
 * row (supabase/functions/workspace/index.ts, measured 2026-09-24). So what
 * reached the founder was a column of effect labels —
 * "file.write x → COMMITTED", "test.run npm test", and, for any row whose words
 * were all in `detail`, the bare word "note". The words that said what the work
 * was were on the wire and never on the screen.
 *
 * WHAT COUNTS AS A TITLE. The report Edge stores `title: item.title || kind`,
 * so a row that carried no title arrives titled with its own kind. That label
 * was made by the PLANE, not by the work, and a detail sitting under it is the
 * only content the row has — which is why `detailOnly` exists: that detail is
 * shown outright, never folded behind a toggle under the word "note".
 *
 * THE MODEL'S OWN WORDS. `kind: "assistant"` is prose the machine lifted from
 * the model's transcript (`{ title: first line, detail: paragraph, payload:
 * { source: "transcript", index } }`). It is recognised by `kind` and by
 * nothing else: guessing model prose from a `note` that happens to carry an
 * `index` would put words in the model's mouth. A row with the kind and no text
 * is not model words at all, and renders as the ordinary row it is.
 *
 * Nothing here counts, grades or summarises. Every field is text the plane sent
 * or `null`; the absences are silent because a row with no detail is not a row
 * with a missing detail — nothing promised one.
 *
 * @param {object} step one row of `detail.steps`
 * @returns {{ modelWords: boolean, title: string|null, detail: string|null,
 *             detailOnly: boolean, target: string|null }}
 */
export function stepNarrative(step) {
  const kind = namedText(step?.kind);
  const rawTitle = namedText(step?.title);
  const title = rawTitle && rawTitle !== kind ? rawTitle : null;
  const rawDetail = namedText(step?.detail);
  const detail = rawDetail && rawDetail !== title ? rawDetail : null;
  const target = stepTargetText(step?.payload?.target);
  return {
    modelWords: kind === "assistant" && Boolean(title || detail),
    title,
    detail,
    detailOnly: !title && Boolean(detail),
    // Already in the title ("file.write bin/x.js") — once is enough.
    target: target && !(title || "").includes(target) ? target : null,
  };
}

/**
 * One row of the Progress rail.
 *
 * EACH ROW READS AS WHAT HAPPENED, NOT AS AN EFFECT LABEL.
 * Title, then the target it acted on, then its detail folded — unless the
 * detail is all the row has, when it is shown.
 *
 * THE MODEL'S OWN WORDS ARE QUOTED, NOT RANKED. An `assistant` row is labelled
 * as the model's account and set as a quote, and it takes no `done` /
 * `current` class: those paint the dot in the verdict and progress tokens, and
 * prose is not a step that settles. `stepIdx` itself is untouched. A mission
 * with no such rows says nothing about the model's words — the absence is not
 * "no output", it is nothing posted.
 *
 * @param {{ label: string, step: object|null, index: number, stepIdx: number }} props
 *   `step` is the ledger row, or `null` when the rows did not come from a
 *   successful ledger read (the summary timeline) — then the row is the bare
 *   label it always was.
 */
export default function MissionProgressRow({ label, step, index, stepIdx }) {
  const n = step && typeof step === "object" ? stepNarrative(step) : null;
  const rail = n?.modelWords
    ? ""
    : `${index < stepIdx ? " done" : ""}${index === stepIdx ? " current" : ""}`;
  return (
    <div
      className={`prog-step${rail}`}
      data-model-words={n?.modelWords ? "true" : undefined}
    >
      <div className="prog-dot" />
      {n?.modelWords ? (
        <div>
          <div className="hint" style={{ marginTop: 0 }}>{MODEL_WORDS_LABEL}</div>
          <blockquote style={MODEL_QUOTE_STYLE}>
            “{n.title || n.detail}”
          </blockquote>
          {n.title && n.detail && (
            <details>
              <summary className="hint" style={{ cursor: "pointer" }}>
                {MODEL_PASSAGE_TOGGLE}
              </summary>
              <blockquote style={MODEL_QUOTE_STYLE}>
                “{n.detail}”
              </blockquote>
            </details>
          )}
          {/* Every model quote carries the caveat, outside any toggle: the
            * writer cuts the title to a first line and the plane caps the
            * detail, so a title-only quote is no more known-whole than a
            * passage is. Shown once, whichever of the three shapes arrived. */}
          <div className="hint">{MODEL_PASSAGE_WHOLENESS}</div>
        </div>
      ) : (
        <div>
          <div className="label">{label}</div>
          {n?.target && (
            <div className="hint" style={{ overflowWrap: "anywhere" }}>
              <code>{n.target}</code>
            </div>
          )}
          {n?.detail && (n.detailOnly ? (
            <div className="hint" style={WRAP_HINT_STYLE}>{n.detail}</div>
          ) : (
            <details>
              <summary className="hint" style={{ cursor: "pointer" }}>Detail</summary>
              <div className="hint" style={WRAP_HINT_STYLE}>{n.detail}</div>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

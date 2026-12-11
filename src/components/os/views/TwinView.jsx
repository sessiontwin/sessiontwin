/**
 * THE TWIN — what the company is, and what changed.
 *
 * The one screen that answers "what happened while I was away" from a stored,
 * digested fold rather than from a fresh guess. Everything drawn here comes
 * from `twin-presentation.js`, which is pure and never invents a number; this
 * file draws and does nothing else.
 *
 * THE FOUR STATES ARE FOUR DIFFERENT SENTENCES, and collapsing any pair of
 * them is the §38 failure this screen exists to avoid:
 *
 *   unknown       we did not look, or the read failed
 *   not_on_plane  the migration has not been pushed — nothing has ever folded
 *   never_folded  the table is there and advance has not written a row
 *   loaded        here is the company
 *
 * An empty deltas array under `loaded` means the company has not changed. The
 * same empty array under `unknown` would mean we have no idea. Drawing "no
 * changes" over the second is the quiet, confident lie a founder checking on
 * their company at 3am must never be shown.
 */
import { useEffect, useState } from "react";
import {
  createDepartmentSubscription,
  fetchTwin,
  fetchTwinDeltas,
  listDepartmentSubscriptions,
  retireDepartmentSubscription,
} from "../../../lib/os-api.js";
import {
  countLine,
  deltaFactLine,
  deltaRows,
  inferenceLine,
  twinSurface,
  verifiedLine,
} from "../../../lib/twin-presentation.js";
import { UNKNOWN } from "../../../lib/honest-display.js";

const DELTA_LIMIT = 20;

/**
 * HOW LONG "READING…" IS ALLOWED TO BE TRUE — §38.
 *
 * "Reading…" is a claim: a request is out and an answer is still coming. It was
 * the one claim on this screen with no expiry, because NOTHING IN THE REQUEST
 * PATH HAS A DEADLINE. Measured on this worktree, 2026-09-18:
 *
 *     grep -n "AbortSignal\|timeout\|AbortController" src/lib/os-api.js
 *     (no output)
 *
 * A fetch whose socket is never answered never settles, so `loading` never goes
 * false, so the word never changes. On a desktop that is a rare stall; on a
 * phone moving between cells it is ordinary. The founder then reads a progress
 * claim about a read that stopped progressing — the confident-zero defect
 * wearing an ellipsis.
 *
 * After this many milliseconds with no answer the screen stops asserting
 * progress and says what it has: nothing, plus a way to ask again. The request
 * is NOT cancelled — a late answer is a real answer and still draws. What
 * expires is the sentence, not the read. Cancelling needs an `AbortSignal`
 * threaded through `src/lib/os-api.js`, which is another territory and is where
 * the request-level deadline belongs; this is the half a component owns.
 *
 * 15s is a judgement, not a measurement, and nothing on screen reports it as
 * one. `CompanyMapView.jsx` carries the same constant for the same reason and
 * the two are deliberately independent: they are separate screens, and a shared
 * module would be a new file, which this worktree cannot track.
 */
export const READ_STALL_MS = 15000;
const READ_STALL_SECONDS = Math.round(READ_STALL_MS / 1000);

export default function TwinView({ client, workspaceId }) {
  const [twin, setTwin] = useState(undefined);   // undefined = not loaded yet
  const [deltas, setDeltas] = useState(undefined);
  const [loading, setLoading] = useState(true);
  const [stalled, setStalled] = useState(false);
  /* THE STANDING RULES. `undefined` = not loaded, `null` = the read failed or
   * the relation is absent, `[]` = loaded and the user has subscribed nothing. The
   * three are kept apart for the reason the whole screen exists. */
  const [subs, setSubs] = useState(undefined);
  const [subsRefusal, setSubsRefusal] = useState(null);
  const [form, setForm] = useState({ department_id: "", title_template: "", goal_template: "", done_when: "" });
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let live = true;
    if (!client || !workspaceId) { setLoading(false); setStalled(false); return undefined; }
    setLoading(true);
    setStalled(false);
    const stallTimer = setTimeout(() => { if (live) setStalled(true); }, READ_STALL_MS);
    Promise.all([
      fetchTwin(client, workspaceId).catch(() => null),
      fetchTwinDeltas(client, workspaceId, DELTA_LIMIT).catch(() => null),
      listDepartmentSubscriptions(client, workspaceId).catch(() => null),
    ]).then(([t, d, sres]) => {
      if (!live) return;
      setTwin(t);
      /* `null` and `[]` are kept apart all the way to the render: a failed
       * read stays undefined-shaped, and only a successful one with no rows
       * becomes an empty list. */
      setDeltas(d && d.ok && Array.isArray(d.deltas) ? d : null);
      if (sres && sres.ok && Array.isArray(sres.subscriptions)) {
        setSubs(sres);
        setSubsRefusal(null);
      } else {
        setSubs(null);
        setSubsRefusal(sres?.error || sres?.reason || "the standing rules were not loaded");
      }
      setLoading(false);
      setStalled(false);
    });
    return () => { live = false; clearTimeout(stallTimer); };
  }, [client, workspaceId, reload]);

  async function onCreate(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFormError("");
    try {
      /* `on_delta` is not a field the user picks: `product_changed` is the only
       * delta that can cause a question today, and offering a menu of one is
       * a menu that will be wrong the day a second one is added. The server
       * refuses anything else by name, and this sends the one that works. */
      const res = await createDepartmentSubscription(client, workspaceId, {
        on_delta: "product_changed",
        department_id: form.department_id,
        title_template: form.title_template,
        goal_template: form.goal_template,
        ...(form.done_when ? { done_when: form.done_when } : {}),
      });
      if (res && res.ok) {
        setForm({ department_id: "", title_template: "", goal_template: "", done_when: "" });
        setReload((n) => n + 1);
      } else {
        /* THE SERVER'S OWN SENTENCE, verbatim. Its refusals already name the
         * graded departments and the fifteen verifiers; paraphrasing them here
         * would be a second copy of both lists, drifting. */
        setFormError(res?.error || res?.reason || "the subscription was refused");
      }
    } catch (e) {
      setFormError(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  }

  async function onRetire(id) {
    if (busy) return;
    setBusy(true);
    try {
      await retireDepartmentSubscription(client, workspaceId, id);
      setReload((n) => n + 1);
    } catch (e) {
      setFormError(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  }

  const surface = twinSurface(twin);
  const snapshot = surface.state === "loaded" ? twin.snapshot : null;
  const rows = deltas ? deltaRows(deltas.deltas) : null;
  /* `null` when not loaded, so the render can tell that from "none". */
  const activeSubs = subs && Array.isArray(subs.subscriptions)
    ? subs.subscriptions.filter((r) => r.status === "active")
    : null;

  return (
    <section className="twin-view" aria-label="The Twin">
      <header className="twin-view__head">
        <h2>The Twin</h2>
        {/* THE THIRD STATE OF A READ, WHICH IS NOT LOADING AND NOT LOADED.
          * `loading ? "Reading…" : …` had only two, so a request that never
          * came back rendered the word "Reading…" forever — a progress claim
          * about a read that has stopped progressing. §38 does not except
          * spinners: "still arriving" is a statement about the wire, and after
          * READ_STALL_MS nothing measured supports it. */}
        <p className="twin-view__headline" data-read-state={loading ? (stalled ? "stalled" : "reading") : "answered"}>
          {loading
            ? (stalled
              ? `${UNKNOWN} — the Twin has not answered in ${READ_STALL_SECONDS} seconds.`
              : "Reading…")
            : surface.headline}
        </p>
        {loading && stalled && (
          <>
            <p className="twin-view__detail">
              Nothing has been measured, so this is not a company that has not changed.
              The read is still open and will draw if it lands.
            </p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setReload((n) => n + 1)}>Ask again</button>
          </>
        )}
        {!loading && <p className="twin-view__detail">{surface.detail}</p>}
        {surface.digest && (
          <p className="twin-view__digest">
            <code>{surface.digest.slice(0, 12)}</code>
            {" — the fold's own digest. The same rows always produce it."}
          </p>
        )}
      </header>

      {snapshot && (
        <div className="twin-view__state">
          <section>
            <h3>Product</h3>
            <p>{countLine(snapshot.product?.repositories?.length, snapshot.product?.truncated, "repositories")}</p>
            <ul>
              {(snapshot.product?.repositories || []).map((r) => (
                <li key={r.id}>
                  {r.full_name || UNKNOWN}
                  {r.language ? ` · ${r.language}` : ` · language ${UNKNOWN}`}
                  {r.has_tests === true ? " · has tests" : r.has_tests === false ? " · no tests" : ` · tests ${UNKNOWN}`}
                </li>
              ))}
            </ul>
          </section>

          <section>
            {/* Every verdict the fold read, of every word — "Verified work" sat
              * over FAILs and over PASSes only the worker vouched for (audit v2
              * F4); each line now says which, so the heading names the set. */}
            <h3>Graded work</h3>
            <p>{countLine(snapshot.work?.verified?.length, snapshot.work?.verified_truncated, "verdicts")}</p>
            <ul>
              {(snapshot.work?.verified || []).slice(-8).reverse().map((v) => (
                <li key={v.verdict_id}>{verifiedLine(v)}</li>
              ))}
            </ul>
            {(snapshot.work?.verified || []).length === 0 && (
              <p>No verdict landed in this window.</p>
            )}
          </section>

          <section>
            <h3>Inference</h3>
            {/* No dollars anywhere on this screen. §38.1. */}
            <p>{inferenceLine(snapshot.inference)}</p>
          </section>

          <section>
            <h3>Judgment</h3>
            <p>{countLine(snapshot.judgment?.open_in_window, snapshot.judgment?.truncated, "open questions")}</p>
          </section>
        </div>
      )}

      <section className="twin-view__deltas">
        <h3>What changed</h3>
        {rows === null && !loading && (
          <p>
            {UNKNOWN} — the change list was not loaded. That is not the same as a company that
            has not changed.
          </p>
        )}
        {/* `deltas?.snapshots_read ?? 0` STOOD HERE, AND THE SCREEN'S OWN TEST
          * FILE ALREADY FORBIDS IT ONE LEVEL UP: "an absent count is Unknown,
          * never 0" (`a-twin-that-was-not-loaded-is-not-an-unchanged-company`),
          * which `countLine` obeys. The component reached past `countLine` for
          * this one number and coerced it, so a reply that carried deltas but
          * no `snapshots_read` printed "Nothing has changed across the last 0
          * folds" — a sentence that is both invented and self-refuting, since
          * across zero folds nothing COULD have changed.
          *
          * Measured 0 is kept separate from absent, because they are different
          * facts: zero folds compared means the answer is not known either, but
          * for a reason the screen can name. */}
        {rows !== null && rows.length === 0 && (
          Number.isFinite(deltas?.snapshots_read)
            ? (deltas.snapshots_read === 0
              ? (
                <p>
                  No folds were compared, so whether anything has changed is {UNKNOWN}.
                  The Twin has to fold at least twice before it can say.
                </p>
              )
              : (
                <p>
                  Nothing has changed across the last {deltas.snapshots_read}
                  {deltas.snapshots_read === 1 ? " fold." : " folds."}
                </p>
              ))
            : (
              <p>
                Nothing changed in the folds that were compared. How many folds that
                was is {UNKNOWN} — the reply did not report it.
              </p>
            )
        )}
        {rows !== null && rows.length > 0 && (
          <>
            <ol>
              {rows.map((row) => (
                <li key={`${row.seq}:${row.kind}:${row.subject_id}`}>
                  <strong>{row.label}</strong>
                  {row.seq !== null && <span> · change {row.seq}</span>}
                  {deltaFactLine(row) && <span> · {deltaFactLine(row)}</span>}
                </li>
              ))}
            </ol>
            {deltas?.truncated === true && (
              <p>
                This is the newest {deltas.limit} folds. There may be more — the window was full,
                so the true number is {UNKNOWN} and larger.
              </p>
            )}
          </>
        )}
      </section>

      <section className="twin-view__rules">
        <h3>Standing rules</h3>
        <p>
          A rule says: when the Twin records a change of this kind, <strong>ask me</strong> whether
          this department should follow up. It cannot start work. A match raises one question and
          creates nothing until you answer it.
        </p>

        {subs === undefined && !loading && <p>{UNKNOWN} — the standing rules were not loaded.</p>}
        {subs === null && (
          <p>
            {UNKNOWN} — {subsRefusal}. That is not the same as having no rules.
          </p>
        )}
        {activeSubs !== null && activeSubs.length === 0 && (
          <p>
            Nothing is subscribed, so no change asks you anything. The Twin still records what
            changed — see above.
          </p>
        )}
        {activeSubs !== null && activeSubs.length > 0 && (
          <ul>
            {activeSubs.map((row) => (
              <li key={row.id}>
                <strong>{row.department_id}</strong> on {row.on_delta}
                {row.done_when ? ` · graded by ${row.done_when}` : ` · done_when ${UNKNOWN}`}
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => onRetire(row.id)} disabled={busy}>
                  Retire
                </button>
              </li>
            ))}
          </ul>
        )}

        {subs && (
          <form onSubmit={onCreate}>
            <label>
              Department
              <select
                value={form.department_id}
                onChange={(e) => setForm({ ...form, department_id: e.target.value })}
                required
              >
                <option value="">Choose…</option>
                {/* The server sends this list with the response, so the screen
                    cannot offer a department whose work nothing can grade. */}
                {(subs.graded_departments || []).map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </label>
            <label>
              What to ask
              <input
                type="text"
                value={form.title_template}
                onChange={(e) => setForm({ ...form, title_template: e.target.value })}
                placeholder="Write up what shipped in {{repo}}"
                required
              />
            </label>
            <label>
              What the follow-up would do
              <textarea
                value={form.goal_template}
                onChange={(e) => setForm({ ...form, goal_template: e.target.value })}
                placeholder="Verdict {{subject_id}} passed on mission {{mission_id}} in {{repo}}. Write the note."
                required
              />
            </label>
            <label>
              How it is graded
              <input
                type="text"
                value={form.done_when}
                onChange={(e) => setForm({ ...form, done_when: e.target.value })}
                placeholder="proof-note"
              />
            </label>
            <p>
              {"{{repo}}, {{mission_id}}, {{subject_id}} and {{department_id}} are filled in from the "}
              change itself — measured ids, never anything a model wrote.
            </p>
            <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Add rule"}</button>
            {formError && <p role="alert">{formError}</p>}
          </form>
        )}
      </section>
    </section>
  );
}

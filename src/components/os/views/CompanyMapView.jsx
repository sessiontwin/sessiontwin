import { useEffect, useRef, useState } from "react";
import { fetchCompanyMap, startRepoScan } from "../../../lib/os-api.js";
import { NOT_STAFFED, UNKNOWN } from "../../../lib/honest-display.js";

/**
 * HOW LONG "LOADING THE STORED MAP…" IS ALLOWED TO BE TRUE — §38.
 *
 * No request in this app carries a deadline: `grep -n "AbortSignal\|timeout"
 * src/lib/os-api.js` returns nothing, measured 2026-09-18. A socket that is
 * never answered never settles, so a "Loading…" guarded only on "not loaded
 * yet" is a progress claim that can never become false. After this long with no
 * answer the screen stops making it. The read is left open — a late answer is a
 * real answer — so what expires is the sentence, not the request.
 *
 * `TwinView.jsx` carries the same constant and the same reasoning; the two are
 * independent on purpose (separate screens, and a shared module would be a new
 * file this worktree cannot track). The request-level deadline belongs in
 * `src/lib/os-api.js`, which is another territory.
 */
export const READ_STALL_MS = 15000;
const READ_STALL_SECONDS = Math.round(READ_STALL_MS / 1000);

/**
 * People · Map — the company as the evidence shows it.
 *
 * Stage 4 (2026-08-29). Two layers, each honest about its source:
 *   · departments from the OS snapshot (`departmentsFromRows` — the same
 *     payload HirePanel reads): staffed says who, unstaffed says NOT STAFFED,
 *     and health renders UNKNOWN because health_source is null — never a
 *     score nobody measured;
 *   · the stored scan map (company_map action): areas with files / language /
 *     tests / activity, each row being evidence a Formation proposal can cite.
 *
 * A repo with no stored map says so and offers the scan — it does not render
 * an empty map as if one had been drawn.
 */
export default function CompanyMapView({ client, workspaceId, snapshot, repos: reposProp }) {
  const deptPayload = snapshot?.departments || null;
  const departments = deptPayload?.departments || [];
  const totals = deptPayload?.totals || null;
  /* THE FALLBACK BELOW COULD NEVER FIRE, AND THAT WAS THE DEFECT.
   *
   * "Departments Unknown — the snapshot did not load them" is guarded on
   * `totals` being absent, and `totals` was ALWAYS present: the producer built
   * all eighteen departments from an empty fallback roster whenever the agents
   * read failed, so a failed read arrived here as a complete-looking payload
   * whose every `staffed` was `false`. The founder read "0 of 18 departments
   * staffed" — a settled negative claim about their company — off a SELECT that
   * errored. §38.
   *
   * The producer now says which it is (`roster_read`, and `totals.staffed:
   * null` when the roster was not read). Both are checked, because they are the
   * same fact stated twice and a payload carrying only one of them is still
   * answering the question. A payload from a plane that predates the field
   * carries a NUMBER in `totals.staffed` and no `roster_read`, and reads as
   * measured — which is what it is. */
  const rosterUnknown = Boolean(deptPayload)
    && (deptPayload.roster_read === false || !Number.isFinite(totals?.staffed));
  /* Review finding (2026-08-29): this read `snapshot.repositories`, a key the
   * os payload does not carry — so every founder with registered repos saw
   * "No registered repository" forever, a false claim over a dead wire. The
   * registered list the OS shell already loads is now a prop. */
  const repos = Array.isArray(reposProp) ? reposProp : [];
  const repoNames = repos
    .map((r) => String(r?.full_name || r?.repo || r || "").trim())
    .filter(Boolean);
  const [chosenRepo, setChosenRepo] = useState("");
  // One repo: it is the repo. Several: the founder picks — never invented.
  // A choice that left the registered list is no longer a choice.
  const defaultRepo = repoNames.length === 1
    ? repoNames[0]
    : (repoNames.includes(chosenRepo) ? chosenRepo : "");

  /* FOUR STATES, NOT TWO. `{ loaded: false }` meant both "the request is in
   * flight" and "no request was ever made", and the render drew the first
   * sentence for both — so a founder whose `client` had not arrived read
   * "Loading the stored map…" forever, about a read nobody had started.
   *
   *   requested:false            nothing was asked. Whether a map exists is Unknown.
   *   requested:true, !loaded    in flight.
   *   …and stalled:true          in flight past READ_STALL_MS with no answer.
   *   loaded:true                the plane answered — map, no map, or error.
   */
  const [mapState, setMapState] = useState({
    loaded: false, requested: false, stalled: false, map: null, scannedAt: null, error: null,
  });
  const [scanNote, setScanNote] = useState("");
  /* The repo on screen now, for a scan reply to compare against. A ref, not
   * state: the reply's closure holds the render it started in. */
  const shownRepoRef = useRef(defaultRepo);

  useEffect(() => {
    let cancelled = false;
    /* A scan note names the repo it was about. Switching repos clears it here,
     * and `onScan` drops a reply that lands after the switch — together they
     * keep "Scan queued" from showing under a repository nobody scanned. */
    shownRepoRef.current = defaultRepo;
    setScanNote("");
    if (!client || !workspaceId || !defaultRepo) {
      setMapState({
        loaded: false, requested: false, stalled: false, map: null, scannedAt: null, error: null,
      });
      return undefined;
    }
    setMapState({
      loaded: false, requested: true, stalled: false, map: null, scannedAt: null, error: null,
    });
    /* No request in this app carries a deadline — `src/lib/os-api.js` passes no
     * AbortSignal, measured 2026-09-18 — so "Loading…" is a sentence with no
     * expiry. This one expires. The read is left open; only the claim stops. */
    const stallTimer = setTimeout(() => {
      if (!cancelled) setMapState((s) => (s.loaded ? s : { ...s, stalled: true }));
    }, READ_STALL_MS);
    (async () => {
      /* AN EXCEPTION WITH NO MESSAGE USED TO RENDER AS "No scan has run".
       * `(e) => ({ error: e?.message })` produces `{ error: undefined }` for a
       * thrown string, an aborted fetch, or `new Error()` — falsy, so the
       * branch below fell through to the empty state and told the founder them
       * repo had never been scanned, on evidence that was a crash. */
      const res = await fetchCompanyMap(client, workspaceId, defaultRepo)
        .catch((e) => ({ error: String(e?.message || e || "").trim() || "the map read failed and gave no reason" }));
      if (cancelled) return;
      clearTimeout(stallTimer);
      const answered = res && typeof res === "object";
      if (!answered) {
        /* A reply that is not an object answered nothing. "No scan has run" is
         * a claim about their repository and this is not evidence for it. */
        setMapState({
          loaded: true,
          requested: true,
          stalled: false,
          map: null,
          scannedAt: null,
          error: "the map read returned nothing this screen can read",
        });
      } else if (res.error) {
        setMapState({
          loaded: true, requested: true, stalled: false, map: null, scannedAt: null, error: String(res.error),
        });
      } else if (res.map_loaded) {
        setMapState({
          loaded: true, requested: true, stalled: false, map: res.map, scannedAt: res.scanned_at, error: null,
        });
      } else {
        setMapState({
          loaded: true, requested: true, stalled: false, map: null, scannedAt: null, error: null,
        });
      }
    })();
    return () => { cancelled = true; clearTimeout(stallTimer); };
  }, [client, workspaceId, defaultRepo]);

  const onScan = async () => {
    const repo = defaultRepo;
    setScanNote("Queueing the scan…");
    const res = await startRepoScan(client, workspaceId, repo)
      .catch((e) => ({ error: String(e?.message || e || "").trim() || "the request failed and gave no reason" }));
    /* THE PICKER STAYS, SO THE REPO CAN CHANGE MID-FLIGHT. A reply about
     * `repo` that lands after the user switched is not about the repo on screen;
     * writing it would put "Scan queued" under one nobody scanned. */
    if (shownRepoRef.current !== repo) return;
    if (res?.error) setScanNote(`Scan not queued: ${res.error}`);
    else if (res?.idempotent) setScanNote("A scan for this repo is already queued today.");
    else if (res && typeof res === "object") setScanNote("Scan queued — it runs on your machine when this machine is online. Nothing has run yet.");
    /* "Scan queued" is a claim that a row was written. A reply this screen
      * cannot read is not that claim's evidence. */
    else setScanNote(`Scan not queued: the reply could not be read, so whether a scan was queued is ${UNKNOWN}.`);
  };

  const areas = mapState.map?.areas || [];
  const mapTotals = mapState.map?.totals || null;

  return (
    <section className="map-page view-pad" aria-label="Company map">
      <header className="view-head">
        <div>
          <p className="page-kicker">People · Map</p>
          <h1 className="page-title">The company map.</h1>
          <p className="page-sub" data-roster={rosterUnknown ? "unknown" : totals ? "read" : "absent"}>
            {!totals
              ? `Departments ${UNKNOWN} — the snapshot did not load them.`
              : rosterUnknown
                ? `${totals.departments ?? 0} departments. How many are staffed is ${UNKNOWN}`
                  + " — the roster did not load, so nothing here counted anybody."
                : `${totals.staffed} of ${totals.departments ?? 0} departments staffed.`}
          </p>
        </div>
      </header>

      <div className="map-grid">
        <div className="map-col">
          <div className="section-head"><h2 className="section-title">Departments</h2></div>
          {!departments.length && <p className="brief-hint">Departments {UNKNOWN}.</p>}
          <ul className="map-departments">
            {departments.map((d) => {
              /* Per ROW, not per page: `staffed: null` is the producer saying
               * this department's headcount was never counted. NOT_STAFFED here
               * would be a measurement nobody took, on eighteen rows at once. */
              const staffUnknown = rosterUnknown || d.staffed == null;
              return (
              <li
                key={String(d.id)}
                className={staffUnknown ? "unknown" : d.staffed ? "staffed" : "unstaffed"}
                data-staffed={staffUnknown ? "unknown" : d.staffed ? "yes" : "no"}
              >
                <div className="dept-line">
                  <strong>{d.name}</strong>
                  <span className="brief-hint">
                    {staffUnknown ? UNKNOWN : (d.staffed ? d.headline : NOT_STAFFED)}
                  </span>
                </div>
                {/* health_source is null on this payload — UNKNOWN, never a score. */}
                <span className="brief-hint small">health {d.health_source ? String(d.health) : UNKNOWN}</span>
              </li>
              );
            })}
          </ul>
        </div>

        <div className="map-col">
          <div className="section-head"><h2 className="section-title">The repo, as scanned</h2></div>
          {!repoNames.length && <p className="brief-hint">No registered repository — register one, then scan.</p>}
          {/* THE PICKER STAYS. It used to render only while nothing was
            * chosen, so after one choice the other repositories had no door
            * until a reload. `aria-pressed` says which one this map is. */}
          {repoNames.length > 1 && (
            <div role="group" aria-label="Repository to map">
              <p className="brief-hint">
                {defaultRepo
                  ? `${repoNames.length} repositories are registered — showing one; pick another to map it:`
                  : `${repoNames.length} repositories are registered — pick the one to map:`}
              </p>
              {repoNames.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="btn ghost"
                  aria-pressed={name === defaultRepo}
                  onClick={() => setChosenRepo(name)}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          {/* "LOADING THE STORED MAP…" USED TO COVER A READ NOBODY STARTED.
            * The effect above returns early when `client` or `workspaceId` is
            * absent, and this line was guarded on `defaultRepo` alone — so a
            * founder whose session had not attached read a progress sentence
            * about a request that was never sent, with no end and no way out. */}
          {defaultRepo && !mapState.loaded && !mapState.requested && (
            <p className="brief-hint" data-map-read="not-requested">
              The stored map was not requested — {!client
                ? "this browser has no connection to the company"
                : "no workspace is selected"}
              . Whether a map exists for <code>{defaultRepo}</code> is {UNKNOWN}.
            </p>
          )}
          {defaultRepo && !mapState.loaded && mapState.requested && !mapState.stalled && (
            <p className="brief-hint" data-map-read="reading">Loading the stored map…</p>
          )}
          {defaultRepo && !mapState.loaded && mapState.requested && mapState.stalled && (
            <p className="brief-hint" data-map-read="stalled">
              The stored map has not answered in {READ_STALL_SECONDS} seconds. Whether one
              exists for <code>{defaultRepo}</code> is {UNKNOWN} — nothing was changed, and
              the read is still open.
            </p>
          )}
          {defaultRepo && mapState.loaded && mapState.error && (
            <p className="brief-hint">Map could not be read: {mapState.error}</p>
          )}
          {defaultRepo && mapState.loaded && !mapState.error && !mapState.map && (
            <div>
              <p className="brief-hint">
                No scan has run for <code>{defaultRepo}</code>. The map is drawn on your machine
                — code never leaves it; only paths and counts come up.
              </p>
              <button type="button" className="btn" onClick={onScan}>Scan this repo</button>
              {scanNote && <p className="brief-hint small">{scanNote}</p>}
            </div>
          )}
          {mapState.map && (
            <div>
              <p className="brief-hint small">
                {/* EACH TOTAL ANSWERS FOR ITSELF. `mapTotals ? …files…areas… : ""`
                  * printed "undefined files · undefined areas" for a totals
                  * object that carried neither — and the `contributors` slot
                  * one line down already knew better. A missing count is
                  * Unknown, the same as everywhere else on this screen. */}
                Scanned {mapState.scannedAt ? String(mapState.scannedAt).slice(0, 16).replace("T", " ") : UNKNOWN}
                {mapTotals ? ` · ${Number.isFinite(mapTotals.files) ? mapTotals.files : UNKNOWN} files` : ""}
                {mapTotals ? ` · ${Number.isFinite(mapTotals.areas) ? mapTotals.areas : UNKNOWN} areas` : ""}
                {mapTotals && mapTotals.contributors != null ? ` · ${mapTotals.contributors} contributors` : ""}
              </p>
              <div className="scroll-x">
                <table className="map-areas">
                  <thead>
                    <tr>
                      <th>Area</th><th>Files</th><th>Language</th><th>Tests</th><th>CI</th><th>Activity</th>
                    </tr>
                  </thead>
                  <tbody>
                    {areas.map((a) => (
                      <tr key={String(a.path)}>
                        <td><code>{a.path}</code></td>
                        {/* A DASH IS NOT A WORD. "—" in a Files or Language
                          * cell reads as "none" to every founder who has used a
                          * spreadsheet; the scanner not detecting a language is
                          * not the same as an area having none. This screen has
                          * one word for that and it is two cells to the right. */}
                        <td>{Number.isFinite(a.files) ? a.files : UNKNOWN}</td>
                        <td>{a.language || UNKNOWN}</td>
                        <td>{a.tests ? "yes" : "none found"}</td>
                        <td>{a.ci ? "yes" : "none found"}</td>
                        <td>
                          {a.commits_window == null
                            ? UNKNOWN
                            : `${a.commits_window} commit${a.commits_window === 1 ? "" : "s"}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button type="button" className="btn ghost" onClick={onScan}>Rescan</button>
              {scanNote && <p className="brief-hint small">{scanNote}</p>}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

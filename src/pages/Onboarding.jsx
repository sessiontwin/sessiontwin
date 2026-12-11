import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { FOUNDER_DOOR, bindSessionUser, founderLanding, requireAuth, setWorkspaceId } from "../lib/session.js";
import { devBypassEnabled } from "../lib/dev-bypass.js";
import { invoke } from "../lib/api.js";
import FormationChrome from "../components/FormationChrome.jsx";
import "../styles/onboarding.css";
import "../styles/formation-v4.css";

const COVER_KEY = "st_f4_cover_seen";
/* ONE COVER, THE ONE THAT RENDERED BY DEFAULT.
 *
 * The cover used to carry four design variants (A · Mark, B · Cast, C · Floor,
 * D · Land) and a picker for them under "Cover looks" — a design review left in
 * the shipped flow, shown to a stranger on them first screen. Worse, all four
 * were in the DOM at once and hidden by CSS, and a browser downloads an <img>
 * whose parent is `display: none`: three ~2.7 MB PNG masters plus five cast
 * portraits, about 8.3 MB, to show one picture.
 *
 * What stays is the variant that rendered by default (`useState("twin")` since
 * the cover landed, 2026-08-27; no record names another), served as the WebP
 * export of its own master — same 1024x1536 pixels, ~114 KB instead of ~2.6 MB.
 * The PNG masters stay on disk: the formation look files in public/ name them. */
const COVER_ART = "/brand/formation/formation-cover-mark.webp";

export default function Onboarding() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [client, setClient] = useState(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [cover, setCover] = useState(false);
  /* A LOADING SPINNER THAT NEVER RESOLVES IS A DEFECT, NOT A WAIT.
   *
   * `requireAuth` throws "redirecting to sign in" (or "…local live inject")
   * on purpose — that throw IS the navigation, and the catch below must stay
   * silent for it. But `invoke(..., "list")` and `invoke(..., "connection_
   * health")` a few lines down throw for perfectly ordinary reasons (a
   * network blip, a 500, a mis-scoped workspace) and used to land in the same
   * silent catch. `ready` never became true, nothing was ever shown, and the
   * founder — on the very first screen after signing up — was left staring at
   * `aria-busy="true"` forever with no message and no way out but a guess to
   * reload. `bootErr` names the failure; `bootTick` is the retry a founder can
   * actually press, by re-running the same effect on demand. */
  const [bootErr, setBootErr] = useState("");
  const [bootTick, setBootTick] = useState(0);

  /* A SECOND COMPANY IS ONLY OFFERED WHERE ONE CAN BE MADE.
   *
   * `workspace` on the Supabase plane serves no `create` (see the note above
   * `isSupabase` below), and every live client this build can produce is a
   * Supabase client. The only `create` that works is the local preview's demo
   * store (`dev-state.js`), reached behind `import.meta.env.DEV &&
   * devBypassEnabled()`. So `?force=1` is honoured there and nowhere else: on
   * the live plane it opens /onboarding like any other visit, which sends a
   * founder who has a company to it, instead of to a form that always refuses.
   * `import.meta.env.DEV` is written first so a production build folds the
   * whole branch to `false`. */
  const isAddAnother = import.meta.env.DEV && devBypassEnabled() && params.get("force") === "1";

  useEffect(() => {
    document.title = isAddAnother ? "Add company — sessiontwin" : "Create workspace — sessiontwin";
    let cancelled = false;
    setBootErr("");
    (async () => {
      try {
        const auth = await requireAuth("/onboarding");
        if (cancelled) return;
        bindSessionUser(auth.me?.email);
        setClient(auth.client);
        /* The same question a signed-in /login asks before it navigates
         * (founderLanding, src/lib/session.js), so a visit here and a sign-in
         * agree on where the user lands. A founder with a company is sent on; the
         * form is shown only to one without. */
        if (!isAddAnother) {
          const landing = await founderLanding(auth.client, invoke);
          if (cancelled) return;
          if (landing !== FOUNDER_DOOR) {
            navigate(landing, { replace: true });
            return;
          }
        }
        if (cancelled) return;
        try {
          setCover(sessionStorage.getItem(COVER_KEY) !== "1");
        } catch { setCover(true); }
        setReady(true);
      } catch (e) {
        if (cancelled) return;
        const redirecting = e?.message === "redirecting to sign in"
          || e?.message === "redirecting to local live inject";
        if (!redirecting) {
          setBootErr(e?.message || "Could not load your workspace.");
        }
      }
    })();
    return () => { cancelled = true; };
  }, [navigate, params, isAddAnother, bootTick]);

  /**
   * ONE COMPANY PER FOUNDER ON THIS CONTROL PLANE.
   *
   * `workspace` on Supabase serves no `create`, and that is not an oversight
   * waiting for a handler. The plane resolves a browser session to a workspace
   * by email (`_shared/auth.ts` `workspaceForEmail`, oldest owned row) and then
   * refuses any request whose `workspace_id` differs from that one. A second
   * company would therefore be created and immediately unreachable — every
   * screen would answer `workspace_id does not match token`. Serving `create`
   * without changing how a session picks its workspace would ship a button that
   * appears to work and produces a company nobody can open, which is worse than
   * the 400 it replaces.
   *
   * So the form refuses here, names why, and points at the door that exists.
   * The first company still arrives on its own: any `workspace` call from a
   * signed-in founder with no workspace creates one (the `ensure` path).
   */
  const isSupabase = client?.platform === "supabase";

  function dismissCover() {
    try { sessionStorage.setItem(COVER_KEY, "1"); } catch { /* private mode */ }
    setCover(false);
  }

  async function onSubmit(e) {
    e.preventDefault();
    if (!client || busy) return;
    if (isSupabase) {
      setErr(
        "This control plane gives each founder one company — a session resolves to it by email,"
        + " so a second one would be created and then unreachable. Your company already exists:"
        + " open Company OS, or Settings → Team to add people to it.",
      );
      return;
    }
    setBusy(true); setErr("");
    try {
      const res = await invoke(client, "workspace", {
        action: "create",
        name: name.trim(),
        slug: slug.trim() || undefined,
      });
      if (res?.error) throw new Error(res.error);
      setWorkspaceId(res.workspace.id);
      navigate("/onboarding/setup");
    } catch (ex) {
      setErr(ex.message);
      setBusy(false);
    }
  }

  if (!ready) {
    if (bootErr) {
      return (
        <div className="f4 connect-on">
          <main className="f4-rail">
            <h2>Could not open.</h2>
            <p className="f4-err">{bootErr}</p>
            <div className="f4-actions">
              <button
                type="button"
                className="f4-btn f4-btn-ink"
                onClick={() => setBootTick((t) => t + 1)}
              >
                Retry
              </button>
            </div>
          </main>
        </div>
      );
    }
    return <div className="f4 connect-on" aria-busy="true" />;
  }

  return (
    <div className={`f4${cover ? " cover-on" : " connect-on"}`}>
      <FormationChrome
        step="Company"
        extra={isAddAnother ? <Link className="f4-quiet" to="/os">Cancel</Link> : null}
      />

      {cover ? (
        <div className="f4-cover">
          <div className="f4-cover-copy">
            <p className="f4-kicker">Formation</p>
            <h1>Connect your company.</h1>
            <p className="f4-lead">Name the company. Connect this machine.</p>
            <div className="f4-actions">
              <button type="button" className="f4-btn f4-btn-ink" onClick={dismissCover}>
                Begin
              </button>
            </div>
          </div>
          <div className="f4-stage-art" aria-hidden="true">
            <img src={COVER_ART} alt="" width="1024" height="1536" decoding="async" />
          </div>
        </div>
      ) : (
        <main className="f4-rail">
          <h2>{isAddAnother ? "Create a new company." : "The company."}</h2>
          <form onSubmit={onSubmit}>
            <div className="f4-field">
              <label htmlFor="name">Name</label>
              <input
                id="name"
                required
                autoFocus
                value={name}
                placeholder="Your company"
                autoComplete="organization"
                onChange={(ev) => {
                  const v = ev.target.value;
                  setName(v);
                  if (!slugTouched) {
                    setSlug(
                      v.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48),
                    );
                  }
                }}
              />
            </div>
            <details className="classic">
              <summary>Workspace id</summary>
              <div className="f4-field">
                <label htmlFor="slug">ws/</label>
                <div className="f4-slug">
                  <span className="prefix">ws/</span>
                  <input
                    id="slug"
                    value={slug}
                    pattern="[a-z0-9-]*"
                    placeholder="your-company"
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    onChange={(ev) => {
                      setSlugTouched(true);
                      setSlug(ev.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""));
                    }}
                  />
                </div>
              </div>
            </details>
            <div className="f4-actions">
              <button className="f4-btn f4-btn-ink" type="submit" disabled={busy || !name.trim()}>
                {busy ? "Creating…" : "Continue"}
              </button>
            </div>
          </form>
          {err && <p className="f4-err">{err}</p>}
        </main>
      )}
    </div>
  );
}

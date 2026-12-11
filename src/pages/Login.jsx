import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useEffect, useState } from "react";
import { connect, returnUrl, devTokenDoorShown, REFUSAL } from "../lib/connect.js";
import { invoke } from "../lib/api.js";
import { safeNext } from "../lib/safe-url.js";
import { bindSessionUser, goAfterAuth } from "../lib/session.js";
import { founderAuthNext } from "../lib/founder-home.js";
import "../styles/shell.css";
import "../styles/app.css";
import "../styles/login-door.css";

/*
 * SIGN-UP DEFERS TO THE PLANE (2026-10-07).
 *
 * The Supabase arm used to end every sign-up with "Public signup is closed…"
 * and never call register(), so when the founder opened sign-up on the plane
 * (INVITE_ONLY=0, or an admitted email, with Auth's enable_signup on) nobody
 * could create an account. The door now asks the plane — `signup_status`,
 * answered by supabase/functions/workspace/index.ts from canAdmitSignup() in
 * _shared/signup-gate.ts — and does what it says:
 *
 *   invite_only false               → register
 *   invite_only true, admitted true → register (an invite, an admin, a member)
 *   invite_only true, admitted false→ refuse, the invite-only sentence
 *   anything else                   → refuse: nobody said it is open
 *
 * Auth has the last word: with enable_signup off, register() is refused by
 * Auth itself and the door says sign-up is closed — the sentence it used to
 * say unconditionally, now only when it is true.
 *
 * THE DOOR DOES NOT SAY WHO BELONGS TO A COMPANY (2026-10-07, wave 3). Before
 * anyone has signed in, the plane no longer judges a typed address: its
 * anonymous answer is the same for a member, an invited address and a
 * stranger — `invite_only`, and `admission: "after_verification"` when the
 * plane is invite-only. The door therefore:
 *
 *   invite_only true, admission "after_verification" → register; Auth decides
 *                                     (enable_signup off refuses EVERY address
 *                                     with the same sentence), and once the user has
 *                                     verified their email the plane decides
 *   magic link                     → always the same "check your inbox" step,
 *                                     whether or not Auth knew the address
 *   after the user verified (a session) → the plane is asked about THEM, by them
 *                                     session; not admitted → the honest
 *                                     invite sentence, signed out, never /os
 *
 * An explicit `admitted: false` is still honoured wherever the plane says it —
 * a plane deployed before this change still answers it, and the two deploy
 * separately.
 *
 * Plain JavaScript, no JSX: test/signup-opens-when-the-plane-says-open.test.js
 * and test/login-lets-the-verified-session-decide.test.js execute these
 * functions against fake clients.
 */
const INVITE_ONLY_REFUSAL = "Registration is invite-only. Ask an admin to add your email first.";
const AUTH_SIGNUP_CLOSED = "Public signup is closed. Ask an owner to invite your email, then sign in with magic link or password.";
const PLANE_DID_NOT_SAY = "Could not tell whether sign-up is open — the backend did not say. No account was created.";
const AUTH_REFUSED_SIGNUP = /signups? (are )?not allowed|signups are disabled|signup_disabled|email_provider_disabled/i;

async function signUpThroughThePlane({ client, email, password, inviteOnly, invoke }) {
  if (client.platform === "supabase") {
    if (!client.auth.signupStatus) return { refused: PLANE_DID_NOT_SAY };
    const st = await client.auth.signupStatus(email);
    if (st?.invite_only === true && st?.admitted === false) return { refused: INVITE_ONLY_REFUSAL };
    const open = st?.invite_only === false
      || (st?.invite_only === true && st?.admitted === true)
      || (st?.invite_only === true && st?.admission === "after_verification");
    if (!open) return { refused: PLANE_DID_NOT_SAY };
    try {
      await client.auth.register({ email, password });
    } catch (ex) {
      const said = String(ex?.response?.data?.message || ex?.message || "");
      if (AUTH_REFUSED_SIGNUP.test(said)) return { refused: AUTH_SIGNUP_CLOSED };
      throw ex;
    }
    return { registered: true };
  }
  if (inviteOnly) {
    const st = await invoke(client, "auth-link", { action: "signup_status", email });
    if (st?.invite_only && st?.admitted === false) return { refused: INVITE_ONLY_REFUSAL };
  }
  await client.auth.register({ email, password });
  return { registered: true };
}

/* What Auth answers a magic-link request for an address it has no user for
 * (shouldCreateUser is false). Shown, it would tell anyone typing an address
 * whether that address has an account here — so the door answers it with the
 * same step every address gets. Any OTHER failure (rate limit, network) is
 * still theirs to see. */
const AUTH_HAS_NO_SUCH_USER = /signups? not allowed for otp|otp_disabled/i;

const MAGIC_LINK_REQUESTED = "Sign-in link requested. If no email arrives within a few minutes (spam too), "
  + "this address may have no account here yet — ask an owner of your company to invite it.";

async function sendMagicLink(request) {
  try {
    const res = await request();
    return { from: res?.from || "Supabase Auth" };
  } catch (ex) {
    if (AUTH_HAS_NO_SUCH_USER.test(String(ex?.message || ""))) return { from: "Supabase Auth" };
    throw ex;
  }
}

const NOT_INVITED_AFTER_VERIFYING = (email) =>
  `Your email${email ? ` ${email}` : ""} is verified, but it has no invite on this plane yet. `
  + "Ask an owner of your company to invite this address, then sign in again.";

/* The refusal ends by saying whether the user is signed out — and only says the user is
 * when Auth's sign-out returned. If it threw, their session may still be in this
 * browser, and the sentence says that instead. A reload retries: the door
 * asks the plane again on load and signs a refused session out again. */
const SIGNED_OUT = "You have been signed out.";
const SIGN_OUT_DID_NOT_FINISH = "Signing you out did not finish, so this browser may still hold your session — reload this page to try again.";
async function signOutAfterRefusal(logout, refused) {
  try {
    await logout();
    return `${refused} ${SIGNED_OUT}`;
  } catch {
    return `${refused} ${SIGN_OUT_DID_NOT_FINISH}`;
  }
}

/* AFTER THE USER VERIFIED THEIR EMAIL: the plane is asked about THEM, with their own
 * session (`workspace` signup_status reads the address Auth verified, never a
 * typed one). Only an explicit "not admitted" stops them. A question that could
 * not be asked lets them through, because this is the sentence and not the
 * gate: `ensure` refuses an unadmitted address a company either way. */
async function admissionAfterVerification({ client, invoke, email }) {
  if (client?.platform !== "supabase") return { go: true };
  let st = null;
  try {
    st = await invoke(client, "workspace", { action: "signup_status" });
  } catch {
    return { go: true };
  }
  if (st?.admission === "decided" && st?.admitted === false) {
    return { refused: NOT_INVITED_AFTER_VERIFYING(email) };
  }
  return { go: true };
}

/* Said by the boot effect when the sign-in client is not ready after 12 s.
 * If connect() resolves after that, the effect takes this sentence back — and
 * only this one — so a slow first load does not leave the door saying it is
 * broken above a form that works
 * (test/a-late-client-clears-its-own-timeout.test.js). */
const TIMER_MSG = "Sign-in client did not become ready. Hard-refresh, or open the latest Cloudflare deploy.";

/* THE USER AGREES TO THE TERMS BEFORE AN ACCOUNT EXISTS, AND THE PLANE WRITES IT
 * DOWN (legal audit 2026-11-13, L-03). Wording is DRAFT — for counsel review.
 *
 * Until this, nothing anywhere asked for agreement: the Terms were browsewrap
 * at best. Now an UNTICKED box sits above every button that can create an
 * account — the magic link, Continue with Google, Create account — and each of
 * them is disabled, and refuses in its handler, until the user ticks it. Password
 * "Sign in" is not gated: it can only open an account that already exists.
 *
 * WHAT THE TICK DOES. Ticking writes a pending marker in this browser
 * (TERMS_PENDING_KEY); the sign-in leaves the page (a magic link, Google) or
 * not (password, code), and when the user comes back WITH a session, `termsGate`
 * asks the plane (`workspace` `terms_acceptance`, op "status") whether the user has
 * agreed to the CURRENT documents. Not yet, and the marker is here → op
 * "record" (the plane stamps the version and hash from its own constant,
 * supabase/functions/_shared/terms-acceptance.ts). Not yet, and no marker —
 * an invite link, a magic link opened in another browser — → the "terms"
 * panel asks their here, once, before /os. A record the plane refused keeps them
 * on that panel with the reason: the user is not sent on as if it had been written.
 *
 * THE ONE FAIL-OPEN, NAMED. When the plane cannot answer the status question at
 * all (a plane deployed before this action, or the terms_acceptances migration
 * not yet pushed — it is written, not applied), the user is let through UNRECORDED,
 * the marker is kept so the next sign-in records it, and the console says so.
 * Refusing there would lock every customer out over a table that does not
 * exist yet; it is a deploy-order gap, and it closes when the migration is
 * pushed. test/a-signup-asks-for-the-terms-and-the-plane-records-them.test.js
 * executes every branch of `termsGate`. */
const TERMS_URL = "/legal/terms.html";
const PRIVACY_URL = "/legal/privacy-policy.html";
const TERMS_REQUIRED = "Tick the box first: you need to agree to the Terms of Service and confirm you have read the Privacy Policy.";
const TERMS_PENDING_KEY = "stwin.terms.agreed_at";
const TERMS_NOT_RECORDED = "Your agreement to the Terms could not be recorded, so you have not been taken in yet";

function termsStore() {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}
function rememberTermsAgreed(on, store) {
  try {
    if (!store) return;
    if (on) store.setItem(TERMS_PENDING_KEY, new Date().toISOString());
    else store.removeItem(TERMS_PENDING_KEY);
  } catch { /* a browser that keeps nothing: the plane asks them on the way in */ }
}
function termsAgreedPending(store) {
  try { return Boolean(store && store.getItem(TERMS_PENDING_KEY)); } catch { return false; }
}

async function termsGate({ client, invoke, pending }) {
  if (client?.platform !== "supabase") {
    return { go: true, recorded: false, why: "this sign-in plane has no terms_acceptance action" };
  }
  let st = null;
  try {
    st = await invoke(client, "workspace", { action: "terms_acceptance", op: "status" });
  } catch (ex) {
    return { go: true, recorded: false, why: `the plane could not say whether the Terms were agreed (${ex?.message || ex})` };
  }
  if (st?.ok === true && st.accepted === true) return { go: true, recorded: true, clear: true };
  if (!(st?.ok === true && st.accepted === false)) {
    return { go: true, recorded: false, why: "the plane answered the Terms question without an answer" };
  }
  if (!pending) return { ask: true };
  try {
    const rec = await invoke(client, "workspace", { action: "terms_acceptance", op: "record", accepted: true });
    if (rec?.ok === true) return { go: true, recorded: true, clear: true };
    return { refused: `${TERMS_NOT_RECORDED} — ${rec?.error || "the plane did not confirm it"}.` };
  } catch (ex) {
    return { refused: `${TERMS_NOT_RECORDED} — ${ex?.message || ex}.` };
  }
}

/* WHAT THE VISITOR READS WHEN SOMETHING FAILED (QA-30, 2026-11-13).
 *
 * The door used to print the raw reason: a browser's "Failed to fetch" run
 * into the next sentence with no full stop, and — on a build with no Supabase
 * project — connect()'s REFUSAL, an engineer's sentence carrying a repo path
 * (a markdown file under docs/), twice.
 *
 * Every class below is decided by WHAT HAPPENED, never by the words of a
 * message (a server may say "timed out" or "not configured" about itself):
 *
 *   connect() returned its REFUSAL (the build has no Supabase project:
 *     the only path that returns that constant)       → NOT_CONNECTED
 *   no client could be built for another reason      → CLIENT_DID_NOT_START,
 *                                                       naming the reason
 *   a request with NO HTTP status: fetch rejected, aborted, or stopped by
 *     our own timeout (`outcome_unknown`)              → DID_NOT_ANSWER
 *   any HTTP answer, or a reason we cannot classify   → the reason itself,
 *     with repo-relative paths (docs/…) removed — never part of a URL — and
 *     a full stop, so it cannot run into the next sentence
 *
 * The state keeps the raw reason (the boot effect and its tests read it). */
const NOT_CONNECTED = "This site is not connected to its sign-in backend, so nobody can sign in here yet.";
const DID_NOT_ANSWER = "The sign-in backend did not answer.";
const CLIENT_DID_NOT_START = "The sign-in client could not start";
const REPO_PATH = /\s*\((?:docs|src|test|bin|supabase|packages|scripts)\/[^\s()]*\)|(?<![\w/.:@-])(?:docs|src|test|bin|supabase|packages|scripts)\/[^\s)]+/g;

function asSentence(raw) {
  const clean = String(raw || "").replace(REPO_PATH, "").trim();
  if (!clean) return "";
  return /[.!?…]$/.test(clean) ? clean : `${clean}.`;
}

/* A request that got no HTTP answer at all. */
function noAnswer(ex) {
  const status = Number(ex?.response?.status ?? ex?.status);
  if (Number.isFinite(status) && status > 0) return false;
  if (ex?.outcome_unknown === true) return true;
  const name = String(ex?.name || "");
  return name === "AbortError" || name === "TimeoutError" || name === "TypeError"
    || name === "AuthRetryableFetchError";
}

/* What an action's catch block says: decided from the exception, then. */
function failureSentence(ex, fallback) {
  if (noAnswer(ex)) return `${DID_NOT_ANSWER} Nothing here is known to have happened; try again in a moment.`;
  return ex?.response?.data?.message || ex?.message || fallback;
}

/* The unreachable notice. `client` is null only when connect() built none. */
function unreachableSentence(why, client) {
  if (!client && why === REFUSAL) return NOT_CONNECTED;
  if (!client) return `${CLIENT_DID_NOT_START}: ${asSentence(why) || "no reason was given."}`;
  return `${DID_NOT_ANSWER} Whether sign-up is open is not known; try again in a moment.`;
}

function doorSentence(raw) {
  if (raw === REFUSAL) return NOT_CONNECTED;
  return asSentence(raw);
}

export default function Login() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = founderAuthNext(params.get("next") || "/onboarding", safeNext);
  /* A link or provider sign-in comes back THROUGH this door, not straight to
   * `next`: the door is where their session is first asked whether the user is
   * admitted (admissionAfterVerification), and where the answer is said. The
   * same origin as before, so Auth's redirect allow-list is unchanged. */
  const nextAbs = returnUrl(`/login?next=${encodeURIComponent(next)}`);

  const [client, setClient] = useState(null);
  const [panel, setPanel] = useState("main");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [pendingEmail, setPendingEmail] = useState("");
  const [pendingPassword, setPendingPassword] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [sentFrom, setSentFrom] = useState("Also check spam");
  const [devLink, setDevLink] = useState("");
  const [devToken, setDevToken] = useState("");
  const [inviteOnly, setInviteOnly] = useState(false);
  /* What the door knows about sign-up, said BEFORE the user types (AUDIT
   * 2026-09-17 §2.1): "checking" while the backend is asked, "closed" the
   * moment it says invite-only, "open" when it says so, "unreachable" when it
   * did not answer (within SIGNUP_STATUS_TIMEOUT_MS), "unknown" when it
   * answered with something that is not an answer. Never an empty form. */
  const [signup, setSignup] = useState("checking");
  const [signupWhy, setSignupWhy] = useState("");
  /* E4 (2026-10-29): "Continue with Google" only when the plane's own Auth
   * says Google is on (`providerEnabled`, GoTrue /auth/v1/settings). Until it
   * has said so — asking, refused, timed out — the button is not offered: the
   * old door offered it everywhere and a plane without the provider answered
   * the click with GoTrue's raw JSON 400. */
  const [googleOn, setGoogleOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [boot, setBoot] = useState("Connecting…");
  /* A link that was refused because a session is already here (F216): them
   * sentence, and who the user would continue as. */
  const [linkRefused, setLinkRefused] = useState(null);
  /* A sign-in link in an EMPTY browser is held until the user says it is theirs
   * (SEC-14, sign-in CSRF): what the confirmation shows. */
  const [pendingLink, setPendingLink] = useState(null);
  /* Unticked on every load (L-03): consent is given here, never assumed. */
  const [agreed, setAgreed] = useState(false);

  // `import.meta.env.DEV &&` first, in this file: a production build folds it
  // to false here and drops the door's markup from the bundle altogether.
  const devTokenDoor = import.meta.env.DEV && devTokenDoorShown({
    dev: import.meta.env.DEV,
    door: import.meta.env.VITE_STWIN_DEV_TOKEN_DOOR,
    host: typeof window === "undefined" ? "" : window.location.hostname,
  });

  useEffect(() => {
    document.title = "Sign in — sessiontwin";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", "#f3eee3");
    let cancelled = false;
    let timedOut = false;
    /* Removes the listeners that wait for them first action (the Google ask). */
    let stopWaitingForHer = () => {};
    const failTimer = setTimeout(() => {
      if (!cancelled) {
        timedOut = true;
        setBoot("");
        setErr((prev) => prev || TIMER_MSG);
      }
    }, 12000);
    (async () => {
      try {
        const link = await connect();
        if (cancelled) return;
        let notAdmitted = false;
        clearTimeout(failTimer);
        setBoot("");
        /* The client arrived after the timer spoke: take its sentence back. */
        if (timedOut) setErr((prev) => (prev === TIMER_MSG ? "" : prev));
        /* What happened to a sign-in link in the URL. Read BEFORE a signed-in
         * browser is sent on: an invite refused because another account is
         * here used to land them in that account's company, silently (F216). */
        const said = link.client?.auth?.linkOutcome
          ? await link.client.auth.linkOutcome().catch(() => null)
          : null;
        if (cancelled) return;
        if (link.mode === "live") {
          let me = null;
          try {
            me = await link.client.auth.me();
            bindSessionUser(me?.email);
          } catch { /* ignore */ }
          /* Only a REFUSED link stops them. Their own link opened in their own
           * browser ("already_signed_in") passes straight through — telling
           * their another account is here would be false. */
          if (said?.outcome === "refused_session_present" || said?.outcome === "refused_session_unknown") {
            setPanel("link");
            setLinkRefused({ message: said.message, email: me?.email || "", client: link.client });
            return;
          }
          /* The user has verified their email. Now — and only now — the plane says
           * whether this address is admitted, about them and nobody else. */
          const admission = await admissionAfterVerification({ client: link.client, invoke, email: me?.email });
          if (cancelled) return;
          if (!admission.refused) {
            if (await termsSettled(link.client)) goAfterAuth(next);
            return;
          }
          notAdmitted = true;
          const refusal = await signOutAfterRefusal(() => link.client.auth.logout(), admission.refused);
          bindSessionUser(null);
          setErr(refusal);
        }
        /* No session came back with this load, so a marker from an earlier
         * tick is not about this sign-in: the user ticks again for this one. */
        if (link.mode !== "live") rememberTermsAgreed(false, termsStore());
        if (!link.client) {
          setErr(link.why || "Could not reach the backend");
          setSignup("unreachable");
          setSignupWhy(link.why || "the sign-in client could not be created");
        } else {
          setClient(link.client);
          /* Asked when the user first acts on the page — a press, a key, a field
           * focused — never on load. legal/cookies.html says the signed-out
           * page asks our server ONE question before the user does anything
           * (`signup_status`); this GET of /auth/v1/settings was a second,
           * undisclosed one (test/nothing-tracks-a-visitor-before-the-user-
           * chooses.test.js, on a build with a plane). Nothing is lost by
           * waiting: the Google button is disabled until the Terms box is
           * ticked, and ticking it is an action. Until the plane answers,
           * Google is not offered — unknown is not enabled (E4). */
          if (link.client?.auth?.providerEnabled) {
            const askGoogle = () => {
              stopWaitingForHer();
              if (cancelled) return;
              link.client.auth.providerEnabled("google")
                .then((on) => { if (!cancelled) setGoogleOn(on === true); })
                .catch(() => { if (!cancelled) setGoogleOn(false); });
            };
            const acts = ["pointerdown", "keydown", "focusin"];
            for (const a of acts) window.addEventListener(a, askGoogle, true);
            stopWaitingForHer = () => {
              for (const a of acts) window.removeEventListener(a, askGoogle, true);
            };
          }
          if (said?.message && said.outcome !== "adopted" && !notAdmitted) setErr(said.message);
          /* Someone could have sent them this link with THEIR tokens in it.
           * Nothing is adopted until the user clicks "Continue as …". */
          if (said?.outcome === "needs_confirmation" && link.client.auth.confirmLink) {
            setPendingLink({ type: said.type, email: said.email || "", continueLabel: said.continueLabel, warning: said.warning || "" });
            setPanel("confirmLink");
          }
          try {
            let st = null;
            if (link.client?.platform === "supabase" && link.client.auth.signupStatus) {
              st = await link.client.auth.signupStatus();
            } else if (link.client?.platform !== "supabase") {
              st = await invoke(link.client, "auth-link", { action: "signup_status" });
            }
            if (cancelled) return;
            if (st?.invite_only) {
              setInviteOnly(true);
              setSignup("closed");
            } else if (st && st.invite_only === false) {
              setSignup("open");
            } else {
              // An answer that does not say — an older backend, or a shape
              // this door does not read. Not "open": nobody said so.
              setSignup("unknown");
              setSignupWhy("the backend did not say whether sign-up is open");
            }
          } catch (ex) {
            if (cancelled) return;
            // A refusal with a status is an answer we cannot read; no status
            // means the request never came back — stopped by our own timeout,
            // or refused at the socket.
            const answered = Number.isFinite(ex?.response?.status);
            setSignup(answered ? "unknown" : "unreachable");
            setSignupWhy(ex?.message || String(ex));
          }
        }
      } catch (e) {
        if (!cancelled) {
          clearTimeout(failTimer);
          setBoot("");
          setErr(e.message);
        }
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(failTimer);
      stopWaitingForHer();
    };
  }, [navigate, next]);

  /* Every way in asks this once the user has a session, right before
   * `goAfterAuth(next)`: true → the user goes on; false → the user stays on the "terms"
   * panel, which says why. */
  async function termsSettled(c) {
    const store = termsStore();
    const gate = await termsGate({ client: c, invoke, pending: termsAgreedPending(store) });
    if (gate.clear) rememberTermsAgreed(false, store);
    if (gate.go) {
      if (!gate.recorded) console.warn(`Terms acceptance NOT recorded: ${gate.why}`);
      return true;
    }
    if (c) setClient(c);
    setAgreed(false);
    setOk("");
    setPanel("terms");
    setErr(gate.refused || "");
    setBusy(false);
    return false;
  }

  async function onAgreeAndContinue() {
    if (!client) return;
    if (!agreed) return setErr(TERMS_REQUIRED);
    setBusy(true); setErr("");
    rememberTermsAgreed(true, termsStore());
    if (await termsSettled(client)) goAfterAuth(next);
  }

  function onAgreeChange(on) {
    setAgreed(on);
    rememberTermsAgreed(on, termsStore());
    if (on) setErr((prev) => (prev === TERMS_REQUIRED ? "" : prev));
  }

  /* True when the plane, asked with their fresh session, says this verified
   * address is not admitted: the user is told why, signed out, and stays here. */
  async function refusedAfterVerifying(verifiedEmail) {
    const admission = await admissionAfterVerification({ client, invoke, email: verifiedEmail });
    if (!admission.refused) return false;
    const refusal = await signOutAfterRefusal(() => client.auth.logout(), admission.refused);
    bindSessionUser(null);
    setPanel("main");
    setOk("");
    setErr(refusal);
    setBusy(false);
    return true;
  }

  async function onMagic() {
    if (!client) return;
    if (!agreed) return setErr(TERMS_REQUIRED);
    const e = email.trim().toLowerCase();
    if (!e.includes("@")) return setErr("Enter a valid email");
    setBusy(true); setErr(""); setOk("");
    try {
      if (client.platform === "supabase" && client.auth.requestMagicLink) {
        /* A plane deployed before 2026-10-07 still judges a typed address
         * and may answer `admitted: false`; this plane never does before the user
         * has verified their email, so for it this asks and refuses nothing. */
        if (inviteOnly && client.auth.signupStatus) {
          const st = await client.auth.signupStatus(e);
          if (st?.invite_only && st?.admitted === false) {
            setErr("Registration is invite-only. Ask an admin to add your email first.");
            return;
          }
        }
        /* The same step for every address: Auth's "no such user" is not
         * shown, or this button would say who has an account here. */
        const res = await sendMagicLink(() => client.auth.requestMagicLink(e, nextAbs));
        setPendingEmail(e);
        setSentFrom(`From ${res.from} · also check spam`);
        setPanel("sent");
        setOk(MAGIC_LINK_REQUESTED);
        return;
      }
      const res = await invoke(client, "auth-link", {
        action: "request",
        email: e,
        next,
        origin: window.location.origin,
      });
      setPendingEmail(e);
      setDevLink(res?.dev_link || "");
      if (res?.needs_otp && !res?.sent) {
        setPanel("otp");
        setOk(res.message || "Enter the verification code from your email.");
        return;
      }
      setSentFrom(`From ${res?.from || "SessionTwin"} · also check spam`);
      setPanel("sent");
      setOk("Magic link sent.");
    } catch (ex) {
      setErr(failureSentence(ex, String(ex)));
    } finally {
      setBusy(false);
    }
  }

  async function onPasswordLogin() {
    if (!client) return;
    const e = email.trim().toLowerCase();
    if (!e || !password) return setErr("Email and password required");
    setBusy(true); setErr("");
    try {
      await client.auth.loginViaEmailPassword(e, password);
      const me = await client.auth.me();
      bindSessionUser(me?.email || e);
      if (await refusedAfterVerifying(me?.email || e)) return;
      if (!(await termsSettled(client))) return;
      goAfterAuth(next);
    } catch (ex) {
      setErr(failureSentence(ex, "Sign in failed"));
      setBusy(false);
    }
  }

  async function onSignup() {
    if (!client) return;
    if (!agreed) return setErr(TERMS_REQUIRED);
    const e = email.trim().toLowerCase();
    if (!e || password.length < 8) return setErr("Email and a password (8+ chars) required");
    setBusy(true); setErr("");
    try {
      setPendingEmail(e);
      setPendingPassword(password);
      const said = await signUpThroughThePlane({ client, email: e, password, inviteOnly, invoke });
      if (said.refused) {
        setErr(said.refused);
        return;
      }
      /* Auth with confirmations off answers sign-up with a session: the user is
       * in, and a code panel would wait for an email nobody sends. */
      if (client.platform === "supabase" && client.auth.isAuthenticated
        && await client.auth.isAuthenticated()) {
        const me = await client.auth.me();
        bindSessionUser(me?.email || e);
        if (await refusedAfterVerifying(me?.email || e)) return;
        if (!(await termsSettled(client))) return;
        goAfterAuth(next);
        return;
      }
      setPanel("otp");
      setOk("Check your email for a verification code.");
    } catch (ex) {
      setErr(failureSentence(ex, "Could not create account"));
    } finally {
      setBusy(false);
    }
  }

  async function onVerifyOtp() {
    if (!client) return;
    if (!otp.trim()) return setErr("Enter the code from your email");
    setBusy(true); setErr("");
    try {
      const verified = await client.auth.verifyOtp({ email: pendingEmail, otpCode: otp.trim() });
      const token = verified?.access_token || verified?.data?.access_token;
      if (token) client.auth.setToken(token, true);
      else if (pendingPassword) {
        await client.auth.loginViaEmailPassword(pendingEmail, pendingPassword);
      }
      const me = await client.auth.me();
      bindSessionUser(me?.email || pendingEmail);
      if (await refusedAfterVerifying(me?.email || pendingEmail)) return;
      if (!(await termsSettled(client))) return;
      goAfterAuth(next);
    } catch (ex) {
      setErr(failureSentence(ex, "Invalid or expired code"));
      setBusy(false);
    }
  }

  /* The main panel is a <form> (QA-30): Enter in a field submits it. The
   * magic-link button is the form's default button, so Enter from the email
   * field asks for a link; Enter from the password or dev-token field does
   * what that field's own button does. A disabled default button (no client
   * yet, or busy) blocks implicit submission in the browser, and the guard
   * below says the same thing again. */
  function onMainSubmit(ev) {
    ev.preventDefault();
    if (!client || busy) return;
    const from = typeof document === "undefined" ? "" : document.activeElement?.id;
    if (from === "password") return onPasswordLogin();
    if (from === "dev-token") return onDevToken();
    return onMagic();
  }

  async function onDevToken() {
    if (!client) return;
    const token = devToken.trim();
    if (!token) return setErr("Paste a Base44 access token");
    setBusy(true); setErr("");
    try {
      client.auth.setToken(token, true);
      const me = await client.auth.me();
      if (!me?.email) throw new Error("Token did not work — get a fresh one from sessiontwin.ai");
      bindSessionUser(me.email);
      goAfterAuth(next);
    } catch (ex) {
      setErr(failureSentence(ex, "Token rejected"));
      setBusy(false);
    }
  }

  return (
    <div className="login-door">
      <aside className="login-door-still" aria-hidden="true">
        <img src="/characters/clearline/clearline-cast-elena.webp?v=clearline-v2" alt="" />
      </aside>
      <div className="login-door-sheet">
      <header className="login-door-bar">
        <Link className="login-door-brand" to="/">
          <img src="/brand/mark.svg" alt="" />
          <b>sessiontwin</b>
        </Link>
      </header>
      {/* `main` and a level-1 heading for a screen reader (QA-30). The heading
          stays an <h2> ELEMENT because login-door.css and app.css style the
          founder-locked "Come in." through `.login-hero h2`; role + aria-level
          make it the page's level-1 heading without changing one pixel. */}
      <main className="login-split">
        <div className="login-hero">
          <h2 role="heading" aria-level={1}>Come in.</h2>
          <p>Connect this machine.</p>
        </div>
        <div className="login-panel">
          <div className="card">
            {boot && (
              <p className="mono" style={{ fontSize: 12, color: "var(--muted-foreground)", marginBottom: 12 }}>
                {boot}
              </p>
            )}
            {panel === "main" && signup === "checking" && (
              <p className="mono login-signup" data-signup="checking" role="status"
                style={{ fontSize: 12, color: "var(--muted-foreground)", marginBottom: 12 }}>
                Checking whether sign-up is open…
              </p>
            )}
            {panel === "main" && signup === "closed" && (
              <p className="mono login-signup" data-signup="closed" role="status"
                style={{ fontSize: 12, color: "var(--muted-foreground)", marginBottom: 12 }}>
                Invite-only. Ask an owner to invite your email, then come in with a magic link.
              </p>
            )}
            {panel === "main" && signup === "unreachable" && (
              <p className="err login-signup" data-signup="unreachable" role="alert" style={{ marginBottom: 12 }}>
                {unreachableSentence(signupWhy, client)}{client ? "" : " Whether sign-up is open is not known."}
              </p>
            )}
            {panel === "main" && signup === "unknown" && (
              <p className="mono login-signup" data-signup="unknown" role="status"
                style={{ fontSize: 12, color: "var(--muted-foreground)", marginBottom: 12 }}>
                Could not tell whether sign-up is open — {signupWhy}.
              </p>
            )}

            {panel === "main" && (
              <form onSubmit={onMainSubmit} noValidate>
                <label htmlFor="email">Email</label>
                <input id="email" type="email" autoComplete="email" placeholder="you@company.com"
                  value={email} onChange={(ev) => setEmail(ev.target.value)} />
                <label htmlFor="agree-terms" className="login-terms"
                  style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13, lineHeight: 1.4, marginBottom: 12 }}>
                  <input id="agree-terms" type="checkbox" checked={agreed}
                    style={{ width: "auto", marginTop: 3, flex: "none" }}
                    onChange={(ev) => onAgreeChange(ev.target.checked)} />
                  <span>
                    I agree to the <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">Terms of Service</a>{" "}
                    and have read the <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">Privacy Policy</a>.
                  </span>
                </label>
                <button type="submit" className="btn btn-primary" style={{ width: "100%", marginBottom: 12 }}
                  disabled={!client || busy || !agreed}>
                  {busy ? "Sending…" : "Email me a magic link"}
                </button>
                {googleOn && (
                  <button type="button" className="btn" style={{ width: "100%", marginBottom: 16 }}
                    disabled={!client || !agreed}
                    onClick={() => (agreed ? client?.auth.loginWithProvider("google", nextAbs) : setErr(TERMS_REQUIRED))}>
                    Continue with Google
                  </button>
                )}
                <details>
                  <summary className="mono" style={{ cursor: "pointer", color: "var(--muted-foreground)", marginBottom: 12 }}>
                    Use password instead
                  </summary>
                  <label htmlFor="password">Password</label>
                  <input id="password" type="password" autoComplete="current-password"
                    value={password} onChange={(ev) => setPassword(ev.target.value)} />
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                    <button type="button" className="btn btn-primary" style={{ flex: 1 }} disabled={busy} onClick={onPasswordLogin}>Sign in</button>
                    <button type="button" className="btn" style={{ flex: 1 }} disabled={busy || !agreed} onClick={onSignup}>
                      {inviteOnly ? "Create account (invite)" : "Create account"}
                    </button>
                  </div>
                </details>
                {devTokenDoor && (
                  <details style={{ marginTop: 12 }}>
                    <summary className="mono" style={{ cursor: "pointer", color: "var(--muted-foreground)", marginBottom: 12 }}>
                      Dev: paste access token
                    </summary>
                    <label htmlFor="dev-token">Access token</label>
                    <input id="dev-token" type="password" autoComplete="off" placeholder="eyJ…"
                      value={devToken} onChange={(ev) => setDevToken(ev.target.value)} />
                    <button type="button" className="btn btn-primary" style={{ width: "100%", marginTop: 8 }}
                      disabled={busy || !devToken.trim()} onClick={onDevToken}>
                      Use token on localhost
                    </button>
                  </details>
                )}
              </form>
            )}

            {panel === "otp" && (
              <form onSubmit={(ev) => { ev.preventDefault(); if (!busy) onVerifyOtp(); }} noValidate>
                <p className="lead" style={{ marginBottom: 12 }}>
                  Code for <strong>{pendingEmail}</strong>
                </p>
                <label htmlFor="otp">Code from email</label>
                <input id="otp" value={otp} onChange={(ev) => setOtp(ev.target.value)} inputMode="numeric" autoComplete="one-time-code" placeholder="123456" />
                <button type="submit" className="btn btn-primary" style={{ width: "100%", marginBottom: 8 }} disabled={busy}>
                  Verify &amp; continue
                </button>
                <button type="button" className="btn" style={{ width: "100%" }}
                  onClick={async () => {
                    try {
                      await client.auth.resendOtp(pendingEmail);
                      setOk("Code resent.");
                    } catch (ex) {
                      setErr(failureSentence(ex, "Could not resend"));
                    }
                  }}>
                  Resend code
                </button>
              </form>
            )}

            {panel === "confirmLink" && pendingLink && (
              <>
                <p className="lead">
                  {pendingLink.type === "invite" ? "You opened an invite link." : "You opened a sign-in link."}
                </p>
                <p className="mono" style={{ color: "var(--muted-foreground)" }}>
                  {pendingLink.email
                    ? `It signs this browser in as ${pendingLink.email}.`
                    : "It signs this browser in to the account it was sent for."}
                  {" "}Continue only if you asked for this link yourself.
                </p>
                {pendingLink.warning ? <p className="err" role="alert">{pendingLink.warning}</p> : null}
                <button type="button" className="btn btn-primary" style={{ width: "100%", marginTop: 8 }} disabled={busy}
                  onClick={async () => {
                    setBusy(true); setErr("");
                    const done = await client.auth.confirmLink().catch((ex) => ({
                      outcome: "refused_invalid",
                      message: `That sign-in link could not be used — ${ex?.message || "no answer"}. Send yourself a new one.`,
                    }));
                    if (done?.outcome !== "adopted" && done?.outcome !== "already_signed_in") {
                      setPendingLink(null);
                      setPanel("main");
                      setErr(done?.message || "That sign-in link could not be used. Send yourself a new one.");
                      setBusy(false);
                      return;
                    }
                    let me = null;
                    try {
                      me = await client.auth.me();
                      bindSessionUser(me?.email);
                    } catch { /* admission below asks with the session itself */ }
                    if (await refusedAfterVerifying(me?.email)) return;
                    if (!(await termsSettled(client))) return;
                    goAfterAuth(next);
                  }}>
                  {pendingLink.continueLabel}
                </button>
                <button type="button" className="btn" style={{ width: "100%", marginTop: 8 }} disabled={busy}
                  onClick={async () => {
                    try { await client.auth.discardLink(); } catch { /* nothing was adopted either way */ }
                    setPendingLink(null);
                    setPanel("main");
                  }}>
                  Not me
                </button>
              </>
            )}

            {panel === "link" && linkRefused && (
              <>
                <p className="err" role="alert">{linkRefused.message}</p>
                <button type="button" className="btn btn-primary" style={{ width: "100%", marginTop: 8 }}
                  onClick={async () => { if (await termsSettled(linkRefused.client)) goAfterAuth(next); }}>
                  {linkRefused.email ? `Continue as ${linkRefused.email}` : "Continue as the account signed in here"}
                </button>
                <button type="button" className="btn" style={{ width: "100%", marginTop: 8 }}
                  onClick={async () => {
                    try { await linkRefused.client.auth.logout(); } catch { /* the reload re-reads the session */ }
                    bindSessionUser(null);
                    window.location.reload();
                  }}>
                  Sign out
                </button>
              </>
            )}

            {panel === "terms" && (
              <>
                <p className="lead" style={{ marginBottom: 12 }}>One step before you come in.</p>
                <label htmlFor="agree-terms-after" className="login-terms"
                  style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13, lineHeight: 1.4, marginBottom: 12 }}>
                  <input id="agree-terms-after" type="checkbox" checked={agreed}
                    style={{ width: "auto", marginTop: 3, flex: "none" }}
                    onChange={(ev) => onAgreeChange(ev.target.checked)} />
                  <span>
                    I agree to the <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">Terms of Service</a>{" "}
                    and have read the <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">Privacy Policy</a>.
                  </span>
                </label>
                <button type="button" className="btn btn-primary" style={{ width: "100%", marginBottom: 8 }}
                  disabled={busy || !agreed} onClick={onAgreeAndContinue}>
                  {busy ? "Recording…" : "Agree and continue"}
                </button>
                <button type="button" className="btn" style={{ width: "100%" }}
                  onClick={async () => {
                    try { await client?.auth.logout(); } catch { /* the reload re-reads the session */ }
                    bindSessionUser(null);
                    window.location.reload();
                  }}>
                  Sign out
                </button>
              </>
            )}

            {panel === "sent" && (
              <>
                <p className="lead">Check your inbox.</p>
                {devLink ? (
                  <a className="btn btn-primary" href={devLink} style={{ width: "100%", display: "block", textAlign: "center", marginTop: 8 }}>
                    Open magic link (localhost)
                  </a>
                ) : null}
                <button type="button" className="btn" style={{ width: "100%", marginTop: 16 }}
                  onClick={() => { setPanel("main"); setErr(""); setOk(""); }}>
                  Back
                </button>
              </>
            )}

            <p className="mono" style={{ marginTop: 20, color: "var(--muted-foreground)" }}>
              Tokens stay on your bill — not our model bill.
            </p>
            {/* Rendered through doorSentence(): never a raw browser string or a
                repo path. Not rendered when it is the same reason the
                unreachable notice above already said (the boot effect puts a
                client-less link's `why` in both). */}
            {err && !(err === signupWhy && !client && signup === "unreachable" && panel === "main") && (
              <p className="err" role="alert">{doorSentence(err)}</p>
            )}
            {ok && <p className="mono" style={{ color: "var(--ok)", marginTop: 12 }}>{ok}</p>}
          </div>
        </div>
      </main>
      </div>
    </div>
  );
}

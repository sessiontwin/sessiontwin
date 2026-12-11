import { createClient } from "@base44/sdk";
import { APP_ID, API_HOST, AUTH_HOST, planeOf, supabaseAuthConfig } from "./config.js";

/**
 * THE FUNCTIONS THE SUPABASE PLANE SERVES, and what each former Base44
 * "session" function became. Measured 2026-09-17: `ls supabase/functions/`
 * → answer billing health notify report stripe-webhook verify workspace.
 *
 *   workspace, answer — exist, and accept the CLI token as the workspace's
 *                       machine principal (`_shared/auth.ts` cli_token mode).
 *   chat, audit       — DO NOT EXIST on that plane. `chat` (cloud worker
 *                       missions) has no Supabase handler; `audit` needs the
 *                       signed ledger (identities, checkpoints, Merkle root)
 *                       that `src/lib/os-api.js`'s NOT_ON_SUPABASE_PLANE
 *                       already explains is not there. Refused BY NAME,
 *                       before any request, instead of a 404 from a URL that
 *                       looks like it should work.
 */
const SUPABASE_FUNCTIONS = new Set(["workspace", "answer", "report", "verify"]);
const NOT_ON_SUPABASE_PLANE = Object.freeze({
  chat: "cloud worker missions are not served by the Supabase control plane; run the work locally with `morning run` and read it back with sessiontwin_get_mission",
  audit: "the signed-ledger audit is not on the Supabase control plane; read the mission and its verdict with sessiontwin_get_mission instead",
});

/* How long a plane call may take before it is abandoned and named. The plane's
 * slowest documented action (the `os` snapshot) answers in seconds; a minute
 * of silence is an outage, not a slow answer. */
const DEFAULT_TIMEOUT_MS = 60_000;

/** A plane's `error`/`message` field as words: a string as-is, anything else as JSON, empty as "". */
function wordsOf(value) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function fnBody(result) {
  if (result && typeof result === "object" && "data" in result) return result.data;
  return result;
}

/**
 * WHAT A USER SIGNED IN THROUGH THE OAUTH DOOR MAY ASK, and nothing else.
 *
 * Each is a member-wide read on the plane (none is in `_shared/iam.ts`
 * OWNER_ONLY_WORKSPACE_ACTIONS; `report status` passes `requireScope` for a
 * user session). An allowlist, so an action added to a tool later is refused
 * for them until it is added here on purpose. Owner-only actions
 * (founder_instruct, register_repo, invite, billing/checkout) and approval
 * answers are not here: the founder decision routes membership reads, not them
 * authority as owner, and no payment path is reachable from this server.
 */
export const SIGNED_IN_WORKSPACE_ACTIONS = Object.freeze([
  "list", "os", "mission_detail", "brief", "founder_query", "list_connections", "list_repos",
]);
export const SIGNED_IN_REPORT_ACTIONS = Object.freeze(["status"]);
/** `report` actions the plane gives a machine credential only (`_shared/done-when.ts` forbidUserJwtMachineMutation). */
const SIGNED_IN_MACHINE_REPORT_ACTIONS = Object.freeze(["start", "steps", "close"]);

/**
 * A plane refusal to a signed-in user, in their words. The plane's own sentence
 * names a token and a body field; the user named neither.
 */
function signedInRefusal(status, body, said) {
  const reason = String(body?.reason || "");
  if (status === 403 && (reason === "cross_workspace" || reason === "not_a_workspace_member" || /does not match token/i.test(said))) {
    return { reason: "not_a_workspace_member", message: "Not a member of that workspace." };
  }
  if (status === 403 && (reason === "owner_only" || /owner/i.test(reason))) {
    return { reason: "owner_only", message: "Only the workspace owner can do that — do it in the SessionTwin office." };
  }
  if (status === 403 && (reason === "invite_required" || reason === "signup_not_admitted")) {
    return { reason, message: "This account is not admitted to SessionTwin yet — SessionTwin is invite-only." };
  }
  if (status === 401) {
    return { reason: "signed_in_session_refused", message: "SessionTwin did not accept your sign-in — sign in again." };
  }
  return null;
}

export class SessionTwinClient {
  /** @param {{ cliToken?: string | null, accessToken?: string | null, workspaceId?: string | null, apiBase: string }} cfg */
  constructor(cfg) {
    this.cfg = cfg;
    this.plane = planeOf(cfg.apiBase);
    /* The Base44 SDK is constructed ONLY for an explicit base44 base. It
     * hardcodes `serverUrl: API_HOST` and ignores `apiBase`, so on any other
     * plane it would talk to base44 no matter what was configured — which is
     * exactly what happened until 2026-09-17. */
    /* A DOOR-ISSUED TOKEN IS A SUPABASE JWT, NEVER A BASE44 SESSION. On an
     * explicit base44 base the SDK would have been handed it as `token` and
     * posted it to base44.app — the founder's Supabase access token, sent to
     * the plane the product left. Only the operator's own STWIN_ACCESS_TOKEN
     * (principal !== "oauth") may configure the SDK. */
    this.oauthPrincipal = cfg.principal === "oauth";
    this.sessionConfigured = Boolean(cfg.accessToken) && this.plane === "base44" && !this.oauthPrincipal;
    /* A USER SIGNED IN THROUGH THE OAUTH DOOR ACTS AS THEMSELVES (founder decision
     * 2026-11-08). On the Supabase plane their own Supabase access token — the
     * one held in their grant, never the operator's CLI token and never another
     * grant's — is the bearer, and the plane's `user_jwt` mode decides what it
     * reaches: only the workspace their membership resolves to. See
     * SIGNED_IN_WORKSPACE_ACTIONS for what this client lets them ask. */
    this.signedIn = this.oauthPrincipal && this.plane === "supabase";
    /* LAZY. `createClient` starts a timer that keeps the Node event loop
     * alive (measured 2026-09-17: a process that only constructs one never
     * exits), so it is built on first use and never merely by being
     * configured. */
    this._session = null;
  }

  session() {
    if (!this._session && this.sessionConfigured) {
      this._session = createClient({
        appId: APP_ID,
        serverUrl: API_HOST,
        appBaseUrl: AUTH_HOST,
        token: this.cfg.accessToken,
      });
    }
    return this._session;
  }

  requireCli() {
    if (this.signedIn) {
      if (!this.cfg.accessToken) {
        const err = new Error("Your SessionTwin sign-in is not held by this server any more — sign in again");
        err.reason = "signed_in_session_missing";
        err.plane = this.plane;
        throw err;
      }
      this.refuseIfNotTheIssuingProject();
      return;
    }
    if (!this.cfg.cliToken) {
      /* An operator's own STWIN_ACCESS_TOKEN on the Supabase plane, or an
       * OAuth session on a plane that is not Supabase: neither is routed. */
      if (this.cfg.accessToken && (this.plane !== "base44" || this.oauthPrincipal)) {
        const err = new Error(
          "CLI token required — this server does not act on SessionTwin with this session on this plane; "
          + "only a linked CLI token (morning link) can make this call"
        );
        err.reason = "founder_session_not_routed";
        err.plane = this.plane;
        throw err;
      }
      const err = new Error(
        "CLI token required — this server holds no SessionTwin credential; link one with `morning link` on the machine that runs it"
      );
      err.reason = "cli_token_required";
      err.plane = this.plane;
      throw err;
    }
  }

  /**
   * A SIGNED-IN USER'S TOKEN GOES ONLY TO THE PROJECT THAT ISSUED IT. The door
   * signs them in against `supabaseAuthConfig().url`; the tools call
   * `cfg.apiBase`. Both default to the same project ref, but each can be set
   * on its own — and then their Supabase JWT would be posted to another
   * project's functions. Refused by name, before any request.
   */
  refuseIfNotTheIssuingProject() {
    let issuer = "";
    let plane = "";
    try { issuer = new URL(supabaseAuthConfig().url).host.toLowerCase(); } catch { issuer = ""; }
    try { plane = new URL(String(this.cfg.apiBase || "")).host.toLowerCase(); } catch { plane = ""; }
    if (issuer && plane && issuer === plane) return;
    const err = new Error(
      "This server signs you in to one SessionTwin project and is configured to call another, so your sign-in is not sent. "
      + "Ask the server's operator to point both at the same project."
    );
    err.reason = "signed_in_plane_mismatch";
    err.plane = this.plane;
    throw err;
  }

  /**
   * The workspace a signed-in call may name: their token's workspace claim, and
   * nothing else. The plane checks it again (`workspace/index.ts` refuses a
   * body workspace_id that is not the one their membership resolves to, and
   * `report/index.ts` does the same for a user session); this refuses it
   * before their token leaves the process.
   */
  signedInWorkspace(asked) {
    const claim = String(this.cfg.workspaceId || "").trim();
    if (!claim) {
      const err = new Error("This sign-in carries no workspace — sign in again");
      err.reason = "signed_in_without_workspace";
      err.plane = this.plane;
      throw err;
    }
    if (asked !== undefined && asked !== null && String(asked).trim() !== "" && String(asked).trim() !== claim) {
      const err = new Error(
        `Not a member of that workspace — this sign-in reaches only workspace ${claim}. `
        + "sessiontwin_list_workspaces lists the workspaces you belong to."
      );
      err.reason = "not_a_workspace_member";
      err.plane = this.plane;
      throw err;
    }
    return claim;
  }

  /** A refusal for an action a signed-in user is not given here, named in their words. */
  refuseIfNotForSignedIn(functionName, action) {
    if (!this.signedIn) return;
    const allowed = functionName === "report" ? SIGNED_IN_REPORT_ACTIONS : SIGNED_IN_WORKSPACE_ACTIONS;
    if (allowed.includes(action)) return;
    const machine = functionName === "report" && SIGNED_IN_MACHINE_REPORT_ACTIONS.includes(action);
    const err = new Error(
      machine
        ? "Starting, logging and closing a mission is done by the machine that runs it (`morning run`), not by a signed-in connector."
        : "That is not available to a connector signed in to SessionTwin — do it in the SessionTwin office."
    );
    err.reason = machine ? "machine_only_action" : "not_available_when_signed_in";
    err.plane = this.plane;
    err.function = functionName;
    err.action = action;
    throw err;
  }

  requireSession() {
    if (this.oauthPrincipal) {
      const err = new Error(
        "This server is configured for a retired plane, and a session from the SessionTwin sign-in is not sent there. "
        + "Ask the server's operator to point it at the current SessionTwin plane."
      );
      err.reason = "supabase_session_not_sent_to_base44";
      err.plane = this.plane;
      throw err;
    }
    if (!this.session()) {
      const err = new Error(
        "Session token required — this server holds no SessionTwin session for this call; ask the server's operator to configure one"
      );
      err.reason = "session_token_required";
      err.plane = this.plane;
      throw err;
    }
  }

  /**
   * No plane configured is refused by name, before a request is built. Since
   * 2026-10-24 there is no built-in project: the base comes from
   * STWIN_API_BASE, the base `morning link` wrote, or STWIN_SUPABASE_REF.
   * Without one, `${apiBase}/<function>` would be a relative path fetch()
   * rejects with a message nobody can act on.
   */
  refuseIfNoPlane(functionName) {
    if (String(this.cfg.apiBase || "").trim()) return;
    const err = new Error(
      "No SessionTwin plane is configured on this server — its operator must configure one, "
      + "or link this machine with `morning link`"
    );
    err.reason = "plane_not_configured";
    err.plane = this.plane;
    err.function = functionName;
    throw err;
  }

  /**
   * A function this plane does not serve is refused here, by name, before a
   * request is built. `reason` is machine-readable; the message says what to
   * do instead. Only the Supabase plane has a known-absent list; an unknown
   * base is not refused (it may be a dev plane serving anything).
   */
  refuseIfNotOnPlane(functionName) {
    if (this.plane !== "supabase") return;
    if (SUPABASE_FUNCTIONS.has(functionName)) return;
    const why = NOT_ON_SUPABASE_PLANE[functionName]
      || `there is no \`${functionName}\` edge function on the Supabase control plane`;
    const err = new Error(why);
    err.reason = "function_not_on_plane";
    err.plane = this.plane;
    err.function = functionName;
    throw err;
  }

  workspaceId(override) {
    const id = override || this.cfg.workspaceId;
    if (!id) {
      const err = new Error("workspace_id required — pass workspace_id (sessiontwin_list_workspaces lists them), or link a default workspace with `morning link`");
      err.reason = "workspace_id_required";
      err.plane = this.plane;
      throw err;
    }
    return id;
  }

  /**
   * One POST to the plane, and every way it can fail named in words an agent
   * can act on. A rejected fetch used to surface as undici's bare "fetch
   * failed"; a plane that accepted the socket and never answered held the tool
   * open for as long as the socket lived; a 5xx with no body became its
   * statusText or nothing. Each failure now carries `reason`, `function` and
   * `plane` (and `status` when the plane answered), which the tools layer
   * returns to the agent as JSON — see `withApi` in tools.js. The CLI token
   * never appears in a message.
   */
  async invokeCli(functionName, body) {
    this.refuseIfNoPlane(functionName);
    this.refuseIfNotOnPlane(functionName);
    this.requireCli();
    if (this.signedIn) this.refuseIfNotForSignedIn(functionName, String(body?.action ?? ""));
    const workspaceForBody = this.signedIn ? this.signedInWorkspace(body?.workspace_id) : this.cfg.workspaceId;
    const url = `${this.cfg.apiBase}/${functionName}`;
    const timeoutMs = this.cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const signal = AbortSignal.timeout(timeoutMs);
    const named = (message, reason, cause) => {
      const err = new Error(message);
      err.reason = reason;
      err.plane = this.plane;
      err.function = functionName;
      if (cause) err.cause = cause;
      return err;
    };
    const timedOut = () => named(
      `${functionName}: the SessionTwin plane did not answer within ${timeoutMs} ms — the request was abandoned; retry, and if it persists ask the server's operator to check its plane and network`,
      "plane_timeout",
    );

    let res;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: this.planeHeaders(),
        body: JSON.stringify(
          this.signedIn
            ? { ...body, workspace_id: workspaceForBody }
            : { workspace_id: workspaceForBody, ...body },
        ),
        signal,
      });
    } catch (cause) {
      if (signal.aborted) throw timedOut();
      const code = cause?.cause?.code || cause?.code || cause?.cause?.name || cause?.name || "unknown cause";
      throw named(
        `${functionName}: could not reach the SessionTwin plane (${code}) — retry, and if it persists ask the server's operator to check its plane and network`,
        "plane_unreachable",
        cause,
      );
    }

    /* An empty or non-JSON body is `{}`, as before; a body the plane stopped
     * sending mid-way is the timeout, named. */
    let data;
    try {
      data = await res.json();
    } catch {
      if (signal.aborted) throw timedOut();
      data = {};
    }
    if (!res.ok) {
      const errBody = data && typeof data === "object" ? data : {};
      const said = (wordsOf(errBody.error) || wordsOf(errBody.message) || res.statusText || "no error body").slice(0, 500);
      const plain = this.signedIn ? signedInRefusal(res.status, errBody, said) : null;
      const err = plain
        ? named(plain.message, plain.reason)
        : named(`${functionName} answered ${res.status}: ${said}`, errBody.reason);
      err.status = res.status;
      err.data = errBody;
      throw err;
    }
    return data;
  }

  /**
   * The bearer this call carries: a signed-in user's own Supabase access token
   * (from their grant, via the request context), or the CLI token. Never both,
   * and never the CLI token for a signed-in user. `apikey` is the project's
   * public anon key, which the Supabase gateway accepts alongside a user JWT
   * (whether the hosted gateway REQUIRES it for these functions is UNVERIFIED).
   */
  planeHeaders() {
    if (this.signedIn) {
      const anon = supabaseAuthConfig().anonKey;
      return {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.cfg.accessToken}`,
        ...(anon ? { apikey: anon } : {}),
      };
    }
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${this.cfg.cliToken}`,
    };
  }

  /**
   * The former "dashboard" call. On the Supabase plane (and on any base that
   * is not explicitly base44) this is the SAME wire shape as `invokeCli` —
   * `POST ${base}/<function>`, Bearer CLI token, JSON body — because those
   * edge functions resolve the CLI token as the workspace's machine principal.
   * The Base44 SDK path survives ONLY for an explicit base44 base.
   *
   * WHAT THE CLI TOKEN MAY DO CHANGED ON 2026-09-17, and this sentence used to
   * say the opposite: "`workspace` actions gated `requireOwner` admit
   * `cli_token` mode". They did, and that was the defect — `requireOwner`
   * opened with `if (auth.mode === "cli_token") return { ok: true }`, so a
   * credential that lives on a laptop could invite a human member and reach a
   * checkout session. `_shared/iam.ts` now grants the CLI token exactly two
   * owner actions. This server is the SECOND holder of that token (the
   * inventory that derived the list read `morning/` only), and three of its
   * tools call actions that are no longer in it. They are refused HERE, by
   * name, before a request is built — the shape `refuseIfNotOnPlane` uses —
   * because a tool that advertises a capability and then collects a 403 is a
   * worse answer than one that says what it cannot do and why.
   */
  async invokeSession(functionName, body) {
    if (this.plane !== "base44") {
      return this.invokeCli(functionName, body);
    }
    this.requireSession();
    try {
      return fnBody(await this.session().functions.invoke(functionName, body ?? {}));
    } catch (err) {
      const data = err?.response?.data;
      const msg = data?.error || data?.message || err?.message || String(err);
      const e = new Error(msg);
      e.cause = err;
      e.data = data;
      throw e;
    }
  }

  async report(action, body = {}) {
    this.refuseIfNotForSignedIn("report", action);
    return await this.invokeCli("report", { action, ...body });
  }

  /**
   * Owner-only `workspace` actions the CLI token is NOT granted, with the
   * founder's way to do each one. Mirrored from `_shared/iam.ts`
   * (OWNER_ONLY_WORKSPACE_ACTIONS minus CLI_TOKEN_OWNER_ACTIONS, restricted to
   * the actions this server sends); `a-machine-token-is-not-the-founder.test.mjs`
   * holds the two copies together so this one cannot quietly go stale in
   * either direction.
   */
  static CLI_TOKEN_REFUSED = Object.freeze({
    founder_instruct:
      "founder_instruct is the workspace owner speaking to the company, and a machine credential is not the owner. "
      + "Instruct from Employee Chat in the office.",
    register_repo:
      "register_repo changes what the company is allowed to work on, so it is the owner's. Register owner/name in Settings → Git, "
      + "then this server can start missions against it.",
  });

  /**
   * Refused here, before the request, when the credential cannot do it. On a
   * base44 base the session token is the founder's own, so nothing is refused.
   */
  refuseIfNotForThisCredential(action) {
    if (this.plane !== "supabase") return;
    if (this.cfg.accessToken && !this.cfg.cliToken) return;   // a browser token, not a machine one
    const why = SessionTwinClient.CLI_TOKEN_REFUSED[action];
    if (!why) return;
    const err = new Error(why);
    err.reason = "cli_token_not_owner";
    err.plane = this.plane;
    err.function = "workspace";
    err.action = action;
    throw err;
  }

  /* `async` so a refusal arrives as a REJECTED PROMISE, the same way
   * `refuseIfNotOnPlane`'s does from inside `invokeCli`. A synchronous throw
   * here would escape every `await api.workspace(...)` caller's try/catch
   * shape and, in the tools layer, surface as a crash rather than as a tool
   * error with a reason. */
  async workspace(action, body = {}) {
    this.refuseIfNotForSignedIn("workspace", action);
    this.refuseIfNotForThisCredential(action);
    return await this.invokeSession("workspace", { action, ...body });
  }

  chat(body) {
    return this.invokeSession("chat", body);
  }

  /**
   * `answer` is owner-and-browser only since 2026-09-17: a worker that could
   * answer its own approval would be the governor as well as the governed
   * (§19). The plane refuses a cli_token with `cli_token_cannot_answer`; this
   * says the same thing before the round trip, with the way to do it.
   */
  async answer(body) {
    /* On the Supabase plane this client has exactly one credential: the CLI
     * token (`invokeSession` routes every non-base44 base through
     * `invokeCli`, which requires it). So there is no founder principal to
     * fall back to here, and the refusal is unconditional for that plane
     * rather than conditional on which tokens happen to be configured. */
    if (this.plane === "supabase") {
      const err = new Error(
        "An approval is answered by the founder, not by the machine waiting on it. Answer it in the office (Needs You), "
        + "in the Brief email, or from the phone — the mission resumes on the next advance.",
      );
      err.reason = "cli_token_cannot_answer";
      err.plane = this.plane;
      err.function = "answer";
      throw err;
    }
    return await this.invokeSession("answer", body);
  }

  audit(body) {
    return this.invokeSession("audit", body);
  }
}

/**
 * A RESULT IS BOUNDED. Claude's connector guidance asks for reasonably sized
 * responses (about 150,000 characters on claude.ai, 25k tokens in Claude
 * Code; 60,000 characters stays under both at 2.4+ characters per token, a
 * ratio NOT_MEASURED for these payloads); get_os_snapshot and
 * get_mission return whole plane payloads, which were pretty-printed and
 * unbounded. Compact JSON, and past MAX_RESULT_CHARS the text is cut and ends
 * with a marker that says so and how much was dropped — never silently.
 * Pinned by test/tools-list-only-what-this-plane-can-call.test.js.
 */
export const MAX_RESULT_CHARS = 60_000;

/** @param {unknown} value */
export function jsonText(value, max = MAX_RESULT_CHARS) {
  const text = JSON.stringify(value) ?? "null";
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n[TRUNCATED: showing ${max} of ${text.length} characters; the result is incomplete — narrow the request (a shorter window_hours, one mission) to see the rest]`;
}

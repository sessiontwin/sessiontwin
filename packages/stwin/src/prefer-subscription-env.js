/**
 * WHICH CREDENTIAL A CLAUDE CHILD USES WHEN THE OPERATOR PROVIDED MORE THAN ONE.
 *
 * DEFAULT (since the 2026-11-13 legal audit, finding L-17): an API key the
 * operator explicitly put in their environment WINS. It is kept and passed to the
 * child. The runtime used to delete it so a consumer Pro/Max subscription would
 * bill instead; that steered unattended, always-on work onto plans whose limits
 * "assume ordinary, individual usage" (Anthropic, Claude Code legal page), and
 * it overrode a credential the operator chose on purpose.
 *
 * OPT-IN: STWIN_PREFER_SUBSCRIPTION=1, set by the operator in their own shell,
 * strips the API keys so the subscription credential the user supplied themselves
 * (CLAUDE_CODE_OAUTH_TOKEN from `claude setup-token`, or the agent user's own
 * `claude auth login`) is used instead. Read from the OPERATOR's environment,
 * never from the merged spawn env — see `preferClaudeSubscriptionEnv`.
 *
 * Nothing in this file reads, mints or forwards a Claude.ai login. See
 * src/inject-claude-oauth.js for the three ways a child may authenticate.
 */

/**
 * API-billed credentials. Kept by default; stripped only on the operator's
 * explicit STWIN_PREFER_SUBSCRIPTION=1.
 *
 * ANTHROPIC_AUTH_TOKEN belongs here and stays here. Measured against
 * claude 2.1.169 on 2026-08-30, from the CLI's own bundled SDK: the value is put
 * verbatim into `Authorization: Bearer ${…}` and sent to whatever ANTHROPIC_BASE_URL
 * resolves to. It is the gateway/proxy bearer slot, not a subscription slot.
 */
export const ANTHROPIC_API_ENV_KEYS = Object.freeze([
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_API_KEY",
]);

/**
 * The subscription credential, and the reason the list above can stay as it is.
 *
 * The long-lived token `claude setup-token` mints — the documented way to hold a
 * session that will not expire mid-night — does NOT live in any key above. It has
 * a slot of its own. Measured against claude 2.1.169 on 2026-08-30, in the CLI's
 * own strings:
 *
 *   the setup-token screen  "Store this token securely. You won't be able to see
 *                            it again."
 *                           "Use this token by setting:
 *                            export CLAUDE_CODE_OAUTH_TOKEN=<token>"
 *   elsewhere               "Long-lived tokens (from `claude setup-token` or
 *                            CLAUDE_CODE_OAUTH_TOKEN) are limited to
 *                            inference-only for security reasons."
 *
 * So the two things a reader could not tell apart are told apart BY VARIABLE, and
 * this list is disjoint from ANTHROPIC_API_ENV_KEYS by construction. Nothing here
 * sniffs a token's shape, and nothing here should: `sk-ant-oat01-…` is also the
 * prefix the Console issues for ANTHROPIC_ENVIRONMENT_KEY, which is API-billed —
 * documented in that same binary. One prefix, two opposite billing rails. A guard
 * that read the string would have to be wrong about one of them, and would break
 * outright the day the format changes.
 *
 * The runtime never strips this one, and never fills it in either: it reaches
 * a child only because the operator exported it themselves.
 */
export const CLAUDE_SUBSCRIPTION_ENV_KEYS = Object.freeze([
  "CLAUDE_CODE_OAUTH_TOKEN",
]);

/**
 * What to tell an operator whose credential was stripped. A refusal names its
 * remedy, or it reads as the runtime blocking the very thing it exists to protect
 * — which is exactly how this was read on 2026-08-30, after an OAuth token
 * expired mid-mission and the fix for it looked like something the guard forbade.
 */
export const SUBSCRIPTION_REMEDY =
  "for an unattended run, prefer an API key: export ANTHROPIC_API_KEY (an explicitly "
  + "provided key is kept and wins). To use your own subscription instead, run "
  + "`claude setup-token` yourself and export CLAUDE_CODE_OAUTH_TOKEN, or sign the agent "
  + "user in once with `sudo -u <agent-user> claude auth login`. This runtime never reads your "
  + "Claude login from the keychain.";

export const ANTHROPIC_BASE_URL_ENV_KEY = "ANTHROPIC_BASE_URL";

/**
 * The one host the vendor SDK defaults to. Read out of claude 2.1.169:
 * `baseURL: H || "https://api.anthropic.com"`.
 */
export const OFFICIAL_ANTHROPIC_API_HOSTS = Object.freeze(["api.anthropic.com"]);

/** @param {unknown} v */
function optedIn(v) {
  const s = String(v ?? "");
  return s === "1" || s === "true";
}

/** @param {unknown} v */
function present(v) {
  return v != null && String(v).length > 0;
}

/**
 * Where is this participant about to send its credential?
 *
 * ANTHROPIC_BASE_URL was in no list in this runtime until 2026-08-30 — grep across
 * `src/` returned nothing. On this machine it happens to hold the official host, so
 * it was harmless. Pointed anywhere else it is not a billing question but a
 * credential-exposure one: whatever credential the child holds — the operator's
 * API key or the subscription token the user exported — the CLI sends as
 * `Authorization: Bearer` to whatever host this names. (Until 2026-11-13 that
 * was a Max/Pro token this runtime lifted from their keychain; it no longer does.)
 *
 * Parsed with `URL`, not matched as a substring, because the two disagree exactly
 * where it matters: `https://api.anthropic.com@gateway.example/` contains the
 * official host as text and has hostname `gateway.example`. Exact hostname
 * equality, not a suffix test — `endsWith("anthropic.com")` also accepts
 * `notanthropic.com`.
 *
 * Anything not provably official is `foreign`, including a value that will not
 * parse. "I could not tell" is not "it is fine".
 *
 * @param {unknown} value
 * @returns {{ status: "unset"|"official"|"foreign"|"unparseable", host: string|null, url: string|null }}
 */
export function classifyAnthropicBaseUrl(value) {
  const raw = value == null ? "" : String(value).trim();
  if (!raw) return { status: "unset", host: null, url: null };

  let u;
  try {
    u = new URL(raw);
  } catch {
    return { status: "unparseable", host: null, url: raw };
  }

  const host = String(u.hostname || "").toLowerCase();
  const official =
    u.protocol === "https:"
    && !u.username && !u.password
    && (u.port === "" || u.port === "443")
    && OFFICIAL_ANTHROPIC_API_HOSTS.includes(host);

  return { status: official ? "official" : "foreign", host: host || null, url: raw };
}

/**
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [baseEnv]
 *   the env the child will actually receive — process env merged with whatever
 *   the adapter and the caller contributed.
 * @param {{ operatorEnv?: Record<string, string | undefined> }} [opts]
 *   where the OPT-INS are read from. Both escape hatches below are the operator's
 *   decision about their own money and their own credential, so a production caller
 *   passes their environment here and `baseEnv` decides nothing.
 *
 *   This is not hypothetical tidiness. `ParticipantRegistry.load` merges
 *   `participants.json` — a file in the tree the participant edits — over the
 *   defaults, and an entry with an id no built-in uses is pushed through verbatim
 *   (`participant.js`, `else merged.push(a)`). `launch()` then spreads
 *   `...(adapter.env || {})` OVER `process.env`. So
 *   `{"id":"claude-fast","command":"claude","env":{"STWIN_ALLOW_ANTHROPIC_API_KEY":"1"}}`
 *   used to reach this function as a genuine opt-in, and the guard switched itself
 *   off at the request of the process it was guarding. Measured 2026-08-30: the
 *   key survived. Reading the opt-in from `operatorEnv` is what stops that. The
 *   same holds for today's opt-in, STWIN_PREFER_SUBSCRIPTION: a participant must
 *   not be able to switch the operator's own API key off either.
 *
 * @returns {{
 *   env: Record<string, string | undefined>,
 *   stripped: string[],
 *   preferredSubscription: boolean,
 *   subscriptionCredential: string | null,
 *   baseUrl: { status: string, host: string|null, url: string|null, allowed: boolean, stripped: boolean },
 *   strippedBaseUrl: boolean,
 *   remedy: string | null,
 * }}
 */
export function preferClaudeSubscriptionEnv(baseEnv = process.env, opts = {}) {
  const operatorEnv = opts.operatorEnv ?? baseEnv;

  // Inverted 2026-11-13 (L-17): keeping the key is the default; stripping it is
  // the opt-in. STWIN_ALLOW_ANTHROPIC_API_KEY is no longer read — the thing it
  // allowed is now what happens without it.
  const preferSubscription = optedIn(operatorEnv.STWIN_PREFER_SUBSCRIPTION);
  const allowBaseUrl = optedIn(operatorEnv.STWIN_ALLOW_ANTHROPIC_BASE_URL);

  /** @type {Record<string, string | undefined>} */
  const env = { ...baseEnv };
  const stripped = [];

  if (preferSubscription) {
    for (const key of ANTHROPIC_API_ENV_KEYS) {
      if (present(env[key])) {
        stripped.push(key);
        delete env[key];
      }
    }
  }

  // Where the credential goes, decided separately from which credential it is —
  // the redirect is dangerous whoever set it and whichever credential survives.
  const baseUrl = classifyAnthropicBaseUrl(env[ANTHROPIC_BASE_URL_ENV_KEY]);
  const foreign = baseUrl.status === "foreign" || baseUrl.status === "unparseable";
  let strippedBaseUrl = false;
  if (foreign && !allowBaseUrl) {
    // Stripped rather than refused. Refusing on PRESENCE would refuse almost every
    // run started from inside an agent shell — this variable is set, to the official
    // host, in the environment of the session that wrote this file. Refusing on a
    // FOREIGN value would end the night over a setting the operator may never have
    // chosen. Removing it restores the SDK's own default, `https://api.anthropic.com`,
    // so the subscription still works — and the caller says so out loud, because a
    // credential decision nobody can see is how this went unnoticed for months.
    delete env[ANTHROPIC_BASE_URL_ENV_KEY];
    strippedBaseUrl = true;
  }

  // Deliberately NOT returned: "is a subscription credential present" and "should
  // we print the remedy". Both were written here and both were removed, because
  // this function runs BEFORE `resolveClaudeChildAuth`, so any answer it
  // gave about whether the launch has a credential would be a confident answer to
  // a question that is not settled yet. The caller asks the env the child actually
  // receives. A field that is structurally early is worse than no field.
  return {
    env,
    stripped,
    preferredSubscription: preferSubscription && stripped.length > 0,
    baseUrl: { ...baseUrl, allowed: allowBaseUrl, stripped: strippedBaseUrl },
    strippedBaseUrl,
  };
}

/**
 * The operator opted into STWIN_PREFER_SUBSCRIPTION, the key was stripped, and
 * no subscription way turned out to be available (no CLAUDE_CODE_OAUTH_TOKEN,
 * the agent user's `claude` is not logged in). Launching logged-out — or
 * refusing — would throw away the credential the user DID provide. Restore only keys
 * we ourselves removed, from the pre-strip env.
 *
 * That sentence used to be the whole guard. The loop restored whatever key it was
 * handed out of whatever env it was handed, so a caller — or a later refactor —
 * could hand it a key this function never took. Measured 2026-08-30:
 * `restoreStrippedApiEnv(env, original, ["AWS_SECRET_ACCESS_KEY",
 * "STWIN_LEDGER_HMAC_KEY"])` restored both, putting back two secrets
 * `scrubParticipantEnv` had deliberately removed one line earlier. A promise a
 * reader has to keep is not a check. The allowlist below is the same promise, as
 * code, and an out-of-scope key comes back in `refused` rather than in the env.
 *
 * ANTHROPIC_BASE_URL is deliberately NOT restorable. This path exists to put the
 * operator's own API credential back; re-pointing it at a host the runtime just
 * declined to trust would undo the other half of the decision.
 */
export function restoreStrippedApiEnv(currentEnv, originalEnv, strippedKeys) {
  const env = { ...currentEnv };
  const restored = [];
  const refused = [];
  for (const key of strippedKeys || []) {
    if (!ANTHROPIC_API_ENV_KEYS.includes(key)) {
      refused.push(key);
      continue;
    }
    const v = originalEnv?.[key];
    if (present(v)) {
      env[key] = v;
      restored.push(key);
    }
  }
  return { env, restored, refused };
}

/** @param {{ id?: string, command?: string } | null | undefined} adapter */
export function isClaudeCliParticipant(adapter) {
  const id = String(adapter?.id || "").toLowerCase();
  const cmd = String(adapter?.command || "").toLowerCase();
  const base = cmd.split(/[/\\]/).pop() || "";
  return id.includes("claude") || base === "claude";
}

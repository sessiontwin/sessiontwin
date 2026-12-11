/**
 * Gmail API helpers — refresh-token auth, inbox reads, and one guarded send.
 *
 * READING is autonomous. SENDING is not, and the asymmetry is deliberate:
 * `gmailSendMessage` at the foot of this file is reachable only through
 * `shared/case-reply.js`, which refuses without a founder's approval of that
 * exact message body. Nothing in this file decides that a message should go.
 *
 * Three things in this file decide whether a customer's email survives the trip
 * into the company, and all three used to be wrong:
 *
 *   · PAGINATION. `messages.list` returns one page and a `nextPageToken`. The
 *     old code took `.slice(0, maxResults)` of the first page, capped at 20, and
 *     dropped the token — and the next sync re-ran the SAME `newer_than:14d`
 *     query, so message 21 was never fetched by that sync or any later one. The
 *     drain below follows the token to the end of the window, and says out loud
 *     (`truncated`, `next_page_token`) when a hard bound stopped it early. A
 *     bound that is reported is a bound; a bound that is silent is data loss.
 *
 *   · THE MESSAGE ITSELF. `format=metadata` returns headers and Gmail's ~200
 *     character `snippet` and nothing else, so the engineer who is sent to fix
 *     the bug reads a preview of the report rather than the report. It is now
 *     `format=full` and the text/plain part is decoded and carried as
 *     `body_text`; `snippet` is kept beside it, never in place of it.
 *
 *   · THE DEV FIXTURE. `dev_gmail_refresh` short-circuited the token exchange
 *     with no environment gate at all, and the six sample messages below are
 *     indistinguishable, downstream, from a real inbox scan. A production deploy
 *     whose stored refresh token happened to be that literal string — which is
 *     exactly what the Settings page sends when the field is left empty — would
 *     have recorded six invented customers as real ones. The fixture is now
 *     refused unless something explicitly says this is a dev or test process.
 */

function envGet(k) {
  try { if (typeof Deno !== "undefined" && Deno.env?.get) return Deno.env.get(k); } catch {}
  if (typeof process !== "undefined" && process.env) return process.env[k];
  return undefined;
}

const DEV_REFRESH = "dev_gmail_refresh";
const DEV_ACCESS = "dev-gmail-access-token";

/**
 * May this process serve invented Gmail messages?
 *
 * FAIL CLOSED: the answer is no unless something positively says otherwise. A
 * deployed Base44 function has none of these signals, which is the whole point —
 * the previous gate was the absence of a gate, so "is this production?" was
 * answered by the caller's choice of token string.
 *
 *   STWIN_ALLOW_DEV_GMAIL=1  an operator opting in, deliberately
 *   NODE_TEST_CONTEXT        set by `node --test` in every test child process
 *   NODE_ENV / DENO_ENV      test or development
 *   import.meta.env.DEV      the Vite dev server; a production `vite build`
 *                            replaces this with `false` at build time
 */
export function devGmailFixturesEnabled() {
  const explicit = String(envGet("STWIN_ALLOW_DEV_GMAIL") ?? "").trim().toLowerCase();
  if (explicit) return explicit === "1" || explicit === "true" || explicit === "yes";
  if (envGet("NODE_TEST_CONTEXT")) return true;
  const env = String(envGet("NODE_ENV") || envGet("DENO_ENV") || "").trim().toLowerCase();
  if (env === "test" || env === "development") return true;
  try {
    // Vite substitutes `import.meta.env` in the bundle; Deno and Node leave it
    // undefined, so this is a no-op everywhere else.
    if (typeof import.meta !== "undefined" && import.meta.env && import.meta.env.DEV === true) return true;
  } catch { /* not a bundler environment */ }
  return false;
}

const DEV_FIXTURE_REFUSED = "Gmail dev fixtures are disabled in this environment. "
  + "The stored refresh token is the literal dev placeholder, so there is no real inbox to read. "
  + "Reconnect Gmail with a real OAuth refresh token, or set STWIN_ALLOW_DEV_GMAIL=1 for a dev run.";

export function isDevGmailToken(refreshToken) {
  return String(refreshToken || "").trim() === DEV_REFRESH;
}

/** @param {string} refreshToken */
export async function gmailAccessTokenFromRefresh(refreshToken) {
  const token = String(refreshToken || "").trim();
  if (!token) throw new Error("Gmail refresh token is required");
  if (isDevGmailToken(token)) {
    // The one place the fabrication could enter production. Refusing here means
    // no code path downstream can ever hold the dev access token by accident.
    if (!devGmailFixturesEnabled()) throw new Error(DEV_FIXTURE_REFUSED);
    return DEV_ACCESS;
  }

  const clientId = envGet("GOOGLE_CLIENT_ID");
  const clientSecret = envGet("GOOGLE_CLIENT_SECRET");
  if (!clientId || !clientSecret) {
    throw new Error("Operator must set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET for Gmail");
  }

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: token,
      grant_type: "refresh_token",
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const err = new Error(data.error_description || data.error || "Gmail token exchange failed");
    // MACHINE-READABLE, SO A CALLER CAN TELL REVOKED FROM UNREACHABLE.
    //
    // `invalid_grant` is the one answer OAuth defines as unambiguous: this
    // refresh token was revoked or has expired, and no retry changes that. Every
    // other failure — a 500, a timeout, a rate limit — is a transport fact, not
    // a permission verdict. The GitHub side of this codebase already refuses to
    // conflate the two: `refreshGrantedScopes` returns UNREACHABLE rather than
    // writing a verdict on a 401, because this platform answers rate limits with
    // a 401 that blames the credential. This carries the same distinction on the
    // mail side, as a field, instead of flattening it into a message string that
    // a regex downstream has to guess at.
    err.code = String(data.error || "").toLowerCase() === "invalid_grant" ? "invalid_grant" : "unreachable";
    err.revoked = err.code === "invalid_grant";
    throw err;
  }
  return data.access_token;
}

/** @param {string} accessToken */
export async function gmailProfile(accessToken) {
  if (accessToken === DEV_ACCESS) {
    if (!devGmailFixturesEnabled()) throw new Error(DEV_FIXTURE_REFUSED);
    return { emailAddress: "dev-inbox@localhost", messagesTotal: 12, threadsTotal: 8 };
  }
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message || "Gmail profile failed");
  return data;
}

/* ── the message body ──────────────────────────────────────────────────────── */

/** base64url → text, tolerant of anything that is not decodable. */
function decodeBase64Url(data) {
  const raw = String(data || "").replace(/-/g, "+").replace(/_/g, "/");
  if (!raw) return "";
  try {
    const padded = raw + "=".repeat((4 - (raw.length % 4)) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return "";
  }
}

function stripHtml(html) {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * What the customer actually wrote, out of a `format=full` payload.
 *
 * text/plain wins; text/html is used only when there is no plain part, and is
 * stripped rather than handed on as markup. Returns "" when the payload carries
 * no text at all — the caller then falls back to the snippet and the case says
 * which it got, rather than pretending a preview is the report.
 *
 * @param {object} payload `message.payload` from Gmail
 * @returns {string}
 */
export function extractMessageText(payload) {
  const plain = [];
  const html = [];
  const visit = (part, depth = 0) => {
    if (!part || depth > 12) return;
    const mime = String(part.mimeType || "").toLowerCase();
    const data = part.body?.data;
    if (data && mime.startsWith("text/plain")) plain.push(decodeBase64Url(data));
    else if (data && mime.startsWith("text/html")) html.push(decodeBase64Url(data));
    for (const child of part.parts || []) visit(child, depth + 1);
  };
  visit(payload);
  const text = plain.join("\n").trim();
  if (text) return text;
  return stripHtml(html.join("\n"));
}

/* ── listing ───────────────────────────────────────────────────────────────── */

/** Gmail's own per-page ceiling for users.messages.list. */
export const GMAIL_MAX_PAGE = 100;

const DEV_SAMPLES = [
  { id: "dev-m1", threadId: "dev-t1", subject: "Travel insurance quote — Example Insurance", from: "quotes@insurer.example", snippet: "Your weekly travel policy is ready to activate." },
  { id: "dev-m2", threadId: "dev-t2", subject: "Invoice #4821 — renewal", from: "billing@vendor.com", snippet: "Amount due: $187.00 — pay by Friday." },
  { id: "dev-m3", threadId: "dev-t3", subject: "Re: staging deploy approval", from: "eng@company.com", snippet: "CI green on main." },
  { id: "dev-m4", threadId: "dev-t4", subject: "API returns 500 — urgent", from: "Sam Rivera <sam@startup.io>", snippet: "Our staging deploy is blocked by a bug on /missions. Please fix ASAP." },
  { id: "dev-m5", threadId: "dev-t5", subject: "Refund request — I want to speak with a human", from: "Alex Chen <alex@acme.com>", snippet: "This isn't helping. Transfer me to a real person about my invoice charge." },
  { id: "dev-m6", threadId: "dev-t6", subject: "Feature request: Slack approval notifications", from: "Jordan Lee <jordan@growth.co>", snippet: "How do we get Slack notified when an approval is waiting?" },
];

function devInbox(q, maxResults) {
  if (!devGmailFixturesEnabled()) throw new Error(DEV_FIXTURE_REFUSED);
  const filtered = q
    ? DEV_SAMPLES.filter((m) =>
      `${m.subject} ${m.from} ${m.snippet}`.toLowerCase().includes(q.toLowerCase().split(" ").find(Boolean) || ""))
    : DEV_SAMPLES;
  return {
    messages: filtered.slice(0, maxResults).map((m) => ({ ...m, body_text: m.snippet, body_source: "snippet" })),
    query: q || "(all recent)",
    next_page_token: null,
  };
}

/**
 * ONE page of the inbox, with the token that says whether there are more.
 *
 * @param {string} accessToken
 * @param {{ q?: string, maxResults?: number, pageToken?: string|null }} opts
 * @returns {Promise<{messages: object[], query: string, next_page_token: string|null}>}
 */
export async function gmailListMessages(accessToken, opts = {}) {
  const maxResults = Math.min(GMAIL_MAX_PAGE, Math.max(1, Number(opts.maxResults) || 10));
  const q = String(opts.q || "").trim();
  const pageToken = String(opts.pageToken || "").trim();

  if (accessToken === DEV_ACCESS) return devInbox(q, maxResults);

  const params = new URLSearchParams({ maxResults: String(maxResults) });
  if (q) params.set("q", q);
  if (pageToken) params.set("pageToken", pageToken);
  const listRes = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?${params}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const listData = await listRes.json().catch(() => ({}));
  if (!listRes.ok) throw new Error(listData.error?.message || "Gmail list failed");

  const ids = listData.messages || [];
  const messages = await Promise.all(ids.map(async (row) => {
    // `format=full`, not `metadata`. The metadata form returns headers and a
    // ~200-character snippet, which is a preview of the customer's report and
    // not the report.
    const msgRes = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${row.id}?format=full`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    const msg = await msgRes.json().catch(() => ({}));
    const headers = msg.payload?.headers || [];
    const header = (name) => headers.find((h) => String(h.name).toLowerCase() === name)?.value || "";
    const subject = header("subject") || "(no subject)";
    const from = header("from");
    const bodyText = extractMessageText(msg.payload);
    return {
      id: row.id,
      // Gmail's own conversation identity. Two unrelated threads from one
      // address are two threads, and this is the only field that says so.
      threadId: msg.threadId || row.threadId || null,
      subject,
      from,
      snippet: msg.snippet || "",
      body_text: bodyText || msg.snippet || "",
      // Named, so a case built from a preview is distinguishable from a case
      // built from the message. UNKNOWN is not claimed as known.
      body_source: bodyText ? "full" : (msg.snippet ? "snippet" : "empty"),
      internal_date: msg.internalDate || null,
      message_id_header: header("message-id") || null,
    };
  }));

  return { messages, query: q || "(recent inbox)", next_page_token: listData.nextPageToken || null };
}

/**
 * EVERY message the query matches, by following `nextPageToken` to the end.
 *
 * The bound is real and is reported: `truncated` is true and `next_page_token`
 * is non-null exactly when Gmail still had more and this drain stopped. Nothing
 * silently disappears past a cap the caller cannot see.
 *
 * @param {string} accessToken
 * @param {{q?:string, perPage?:number, maxPages?:number, maxMessages?:number, pageToken?:string|null}} opts
 */
export async function gmailListAllMessages(accessToken, opts = {}) {
  const perPage = Math.min(GMAIL_MAX_PAGE, Math.max(1, Number(opts.perPage) || GMAIL_MAX_PAGE));
  const maxPages = Math.max(1, Number(opts.maxPages) || 20);
  const maxMessages = Math.max(1, Number(opts.maxMessages) || 1000);
  const q = String(opts.q || "").trim();

  const messages = [];
  const seen = new Set();
  let pageToken = opts.pageToken || null;
  let pages = 0;
  let query = q || "(recent inbox)";

  while (pages < maxPages && messages.length < maxMessages) {
    const page = await gmailListMessages(accessToken, {
      q,
      maxResults: Math.min(perPage, maxMessages - messages.length),
      pageToken,
    });
    pages += 1;
    query = page.query;
    for (const m of page.messages || []) {
      // Gmail can repeat an id across pages when the mailbox changes mid-scan.
      if (m?.id && seen.has(m.id)) continue;
      if (m?.id) seen.add(m.id);
      messages.push(m);
    }
    pageToken = page.next_page_token || null;
    if (!pageToken) break;
  }

  return {
    messages,
    query,
    pages,
    next_page_token: pageToken,
    truncated: Boolean(pageToken),
  };
}

/* ── sending ───────────────────────────────────────────────────────────────── */

/** base64url of a UTF-8 string — what `messages/send` wants in `raw`. */
function b64urlEncode(text) {
  const bytes = new TextEncoder().encode(String(text ?? ""));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = typeof btoa === "function"
    ? btoa(bin)
    : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * A header value cannot carry a newline.
 *
 * Without this a subject of `Hi\r\nBcc: someone@else` is a second recipient the
 * founder never approved and never saw — the approval gate covers the BODY, so
 * the headers have to be closed here or the gate has a door beside it.
 */
function headerSafe(value) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}

/**
 * RFC 5322 for one plain-text reply, threaded.
 *
 * `In-Reply-To` and `References` are what make a mail client show this under
 * the customer's original message instead of as a new conversation. Gmail's own
 * `threadId` is necessary but not sufficient: it threads OUR copy, not theirs.
 */
export function buildReplyMime({ to, from, subject, body, inReplyTo, references }) {
  const recipient = headerSafe(to);
  if (!recipient) throw new Error("reply recipient is required");
  const text = String(body ?? "");
  if (!text.trim()) throw new Error("reply body is required");

  const subj = headerSafe(subject) || "(no subject)";
  const lines = [];
  if (headerSafe(from)) lines.push(`From: ${headerSafe(from)}`);
  lines.push(`To: ${recipient}`);
  lines.push(`Subject: ${subj.startsWith("Re:") ? subj : `Re: ${subj}`}`);
  if (headerSafe(inReplyTo)) {
    lines.push(`In-Reply-To: ${headerSafe(inReplyTo)}`);
    lines.push(`References: ${headerSafe(references) || headerSafe(inReplyTo)}`);
  }
  lines.push("MIME-Version: 1.0");
  lines.push('Content-Type: text/plain; charset="UTF-8"');
  lines.push("Content-Transfer-Encoding: 8bit");
  lines.push("");
  lines.push(text.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n"));
  return lines.join("\r\n");
}

/**
 * `users.messages.send` — the one call in this repository that reaches a
 * customer.
 *
 * It is deliberately dumb: it takes an already-built MIME string and posts it.
 * Every question about whether this SHOULD happen — was this exact body
 * approved by a person, was it approved recently, has it already been sent — is
 * answered in `shared/case-reply.js` before this function is reached. Keeping
 * the decision out of the transport is what stops a future caller from
 * acquiring the power to send by importing the convenient-looking helper.
 *
 * The dev fixture REFUSES rather than returning a plausible id. A fabricated
 * send is worse than a failed one: it tells a founder their customer was answered
 * when nobody was. Tests inject a fake transport instead.
 */
export async function gmailSendMessage(accessToken, { raw, threadId } = {}) {
  const mime = String(raw || "");
  if (!mime.trim()) throw new Error("raw MIME message is required");

  if (accessToken === DEV_ACCESS) {
    throw new Error(
      "Gmail dev fixtures cannot send. There is no real mailbox behind the dev "
      + "refresh token, so a 'sent' result here would be an invented one.",
    );
  }

  const payload = { raw: b64urlEncode(mime) };
  if (String(threadId || "").trim()) payload.threadId = String(threadId).trim();

  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error?.message || `Gmail send failed (HTTP ${res.status})`);
  }
  return { id: data.id || null, threadId: data.threadId || null, labelIds: data.labelIds || [] };
}

/** Build Gmail search query from founder instruction text. */
export function buildEmailQueryFromInstruction(instruction) {
  const text = String(instruction || "").toLowerCase();
  const terms = [];
  if (text.includes("insurance") || text.includes("ביטוח")) terms.push("insurance");
  if (text.includes("billing") || text.includes("invoice") || text.includes("חשבונית")) terms.push("billing OR invoice");
  if (text.includes("bank") || text.includes("בנק")) terms.push("bank");
  if (terms.length) return terms.join(" OR ");
  return "is:unread newer_than:7d";
}

/** @param {string} refreshToken */
export async function validateGmailRefreshToken(refreshToken) {
  const access = await gmailAccessTokenFromRefresh(refreshToken);
  const profile = await gmailProfile(access);
  return {
    gmail_address: profile.emailAddress,
    access_token: access,
  };
}

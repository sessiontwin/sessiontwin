/**
 * Branded magic-link auth — the browser only asks; this function sends and consumes.
 *
 * request  → ensure the user exists, mint a one-time token, email a SessionTwin link
 * consume  → one-time token; mint session via SSO (no stored passwords).
 *            /magic requires a confirm click so email scanners do not burn the link.
 *
 * Sending prefers Resend (RESEND_API_KEY + RESEND_FROM) so the From address is yours.
 * Falls back to Core.SendEmail with from_name "SessionTwin" (registered users only).
 */
import { createClient, createClientFromRequest } from "npm:@base44/sdk";
import { safeNextPath as safeNext } from "./shared/safe-next.js";
import {
  canAdmitSignup,
  inviteRequiredResponse,
  isInviteOnly,
  isSignupAdmin,
  grantSignupInvite,
  revokeSignupInvite,
  normSignupEmail,
} from "./shared/signup-gate.js";

const APP_ID = "6a67eb677d268c9b2fc9b23e";
const API_HOST = "https://base44.app";
const TTL_MS = 30 * 60 * 1000;
const MAX_PER_EMAIL_HOUR = 5;

function siteOrigin() {
  return Deno.env.get("SITE_URL") || "https://sessiontwin.ai";
}

function isLocalDevOrigin(origin) {
  try {
    const u = new URL(String(origin || "").trim());
    return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

/**
 * Is THIS DEPLOYMENT a local dev one? Decided from server configuration only.
 *
 * SECURITY (fixed 2026-08-09): the dev branch used to be selected by
 * `isLocalDevOrigin(body.origin)` — a plain JSON field on a *public* function, which
 * an attacker sets freely. Sending `{"origin":"http://localhost"}` to production made
 * it (a) echo `dev_link` containing the raw magic-link token in the HTTP response, and
 * (b) build the emailed link on the attacker's origin. (a) is an unauthenticated
 * account takeover of any known email address: request a link for victim@…, read the
 * token straight out of your own 200 response, then `consume` it. The mailbox — the
 * only thing a magic link is supposed to prove control of — never enters the picture.
 *
 * The deployment's own SITE_URL cannot be influenced by a request, so it is the
 * authority. Localhost dev sets SITE_URL=http://localhost:5173 and keeps working;
 * production sets a real https origin and can never take either branch.
 */
function isLocalDevDeployment() {
  return isLocalDevOrigin(siteOrigin());
}

/**
 * Magic links must land on the origin that requested them (localhost dev).
 * The caller's `origin` is honoured ONLY on a dev deployment — see above.
 */
function resolveSiteOrigin(body) {
  if (!isLocalDevDeployment()) return siteOrigin();
  const raw = String(body?.origin || "").trim();
  if (raw && isLocalDevOrigin(raw)) return raw.replace(/\/$/, "");
  return siteOrigin();
}

function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function authClient() {
  return createClient({ appId: APP_ID, serverUrl: API_HOST });
}

function errMsg(e) {
  return e?.response?.data?.message || e?.message || String(e);
}

async function findUserByEmail(sr, email) {
  const rows = await sr.entities.User.filter({ email }, "-created_date", 5).catch(() => []);
  return Array.isArray(rows) ? rows.find((u) => u.email === email) || null : null;
}

async function ensureUser(sr, email) {
  let user = await findUserByEmail(sr, email);

  if (user) {
    return {
      user,
      created: false,
      // Unverified rows cannot receive Core.SendEmail ("outside the app").
      needsOtp: user.is_verified === false,
    };
  }

  const admit = await canAdmitSignup(sr, email);
  if (!admit.ok) {
    return { user: null, created: false, needsOtp: false, inviteRequired: true };
  }

  // Must go through auth.register — User.create makes a DB row that is not a
  // real app member, and SendEmail then 502s with "outside the app".
  // Password is ephemeral: never persisted on MagicLink (plaintext = lasting takeover).
  const password = randomHex(24);
  const client = authClient();
  try {
    await client.auth.register({ email, password });
  } catch (e) {
    const msg = errMsg(e);
    if (!/already|exist|registered/i.test(msg)) {
      user = await findUserByEmail(sr, email);
      if (!user) throw new Error(msg);
      return {
        user,
        created: false,
        needsOtp: user.is_verified === false,
      };
    }
  }

  user = await findUserByEmail(sr, email);
  if (!user) {
    return { user: null, created: true, needsOtp: true };
  }
  return {
    user,
    created: true,
    // Fresh register always needs OTP before SendEmail / magic-link will work.
    needsOtp: true,
  };
}

async function recentRequestCount(sr, email) {
  const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const rows = await sr.entities.MagicLink.filter({ email }, "-created_date", 20).catch(() => []);
  if (!Array.isArray(rows)) return 0;
  return rows.filter((r) => r.created_date && r.created_date >= since).length;
}

function emailHtml(link) {
  return `<!doctype html>
<html><body style="font-family:Georgia,serif;background:#f6f3ee;padding:32px;color:#1a1a1a">
  <div style="max-width:480px;margin:0 auto;background:#fff;padding:28px 24px;border:1px solid #e5e0d6">
    <p style="font-size:13px;letter-spacing:0.12em;text-transform:uppercase;color:#6b6560;margin:0 0 12px">SessionTwin</p>
    <h1 style="font-size:22px;font-weight:normal;margin:0 0 12px">Sign in</h1>
    <p style="margin:0 0 20px;line-height:1.5">Open this link on the device where you asked to sign in. It expires in 30 minutes and works once.</p>
    <p style="margin:0 0 24px"><a href="${link}" style="display:inline-block;background:#1a1a1a;color:#fff;text-decoration:none;padding:12px 18px">Continue to SessionTwin</a></p>
    <p style="font-size:13px;color:#6b6560;word-break:break-all;margin:0">${link}</p>
  </div>
</body></html>`;
}

async function sendBranded(sr, { to, link }) {
  const subject = "Your SessionTwin sign-in link";
  const body = emailHtml(link);
  const resendKey = Deno.env.get("RESEND_API_KEY");
  const resendFrom = Deno.env.get("RESEND_FROM") || "SessionTwin <onboarding@resend.dev>";

  if (resendKey) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: resendFrom,
        to: [to],
        subject,
        html: body,
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`email send failed (${res.status}): ${detail.slice(0, 200)}`);
    }
    return { via: "resend", from: resendFrom };
  }

  await sr.integrations.Core.SendEmail({
    to,
    subject,
    body,
    from_name: "SessionTwin",
  });
  return { via: "sendemail", from: "SessionTwin" };
}

async function mintAccessToken(user, password) {
  if (password) {
    const client = authClient();
    const login = await client.auth.loginViaEmailPassword(user.email, password);
    const token = login?.access_token;
    if (token) return token;
  }
  return null;
}

async function mintViaSso(sr, user) {
  const tok = await sr.sso.getAccessToken(user.id);
  const access_token = tok?.access_token || tok?.token || tok;
  if (!access_token || typeof access_token !== "string") return null;

  // Reject tokens that are not valid Base44 app sessions.
  const client = authClient();
  client.auth.setToken(access_token);
  const me = await client.auth.me().catch(() => null);
  if (!me?.email || me.email !== user.email) return null;
  return access_token;
}

async function handleRequest(sr, body) {
  const email = normalizeEmail(body.email);
  if (!validEmail(email)) {
    return Response.json({ error: "Enter a valid email" }, { status: 400 });
  }
  const next = safeNext(body.next);

  if ((await recentRequestCount(sr, email)) >= MAX_PER_EMAIL_HOUR) {
    return Response.json({ ok: true, sent: true });
  }

  const ensured = await ensureUser(sr, email);
  if (ensured.inviteRequired) {
    return inviteRequiredResponse();
  }
  if (!ensured.user && !ensured.needsOtp) {
    return Response.json({ error: "Could not create account for that email" }, { status: 500 });
  }

  // New / unverified accounts: Base44 emails an OTP. Core.SendEmail cannot reach
  // them yet ("outside the app"). Client shows the OTP panel; after verify,
  // magic links go out as SessionTwin.
  if (ensured.needsOtp) {
    return Response.json({
      ok: true,
      needs_otp: true,
      sent: false,
      email,
      message: "Enter the verification code from your email to finish creating the account. Next time you’ll get a SessionTwin magic link.",
    });
  }

  const raw = randomHex(32);
  const token_hash = await sha256Hex(raw);
  const expires_at = new Date(Date.now() + TTL_MS).toISOString();
  await sr.entities.MagicLink.create({
    email,
    token_hash,
    expires_at,
    next_path: next,
  });

  const origin = resolveSiteOrigin(body);
  const link = `${origin}/magic?token=${encodeURIComponent(raw)}&next=${encodeURIComponent(next)}`;
  // Echo the raw token back to the caller ONLY on a dev deployment. Never keyed off
  // anything in the request body — that was the account-takeover hole.
  const localDev = isLocalDevDeployment();

  try {
    const sent = await sendBranded(sr, { to: email, link });
    return Response.json({
      ok: true,
      sent: true,
      via: sent.via,
      from: sent.from,
      email,
      ...(localDev ? { dev_link: link } : {}),
    });
  } catch (e) {
    const msg = errMsg(e);
    return Response.json({
      error: msg,
      hint: /outside the app/i.test(msg)
        ? "That address is not a verified member yet — create the account (OTP) once, then magic link works."
        : (Deno.env.get("RESEND_API_KEY")
          ? "Resend rejected the send — check RESEND_FROM domain."
          : "Set RESEND_API_KEY + RESEND_FROM for mail from your domain."),
    }, { status: 502 });
  }
}

async function handleConsume(sr, body) {
  const raw = String(body.token || "").trim();
  if (!/^[0-9a-f]{64}$/i.test(raw)) {
    return Response.json({ error: "Invalid or expired link" }, { status: 400 });
  }
  const token_hash = await sha256Hex(raw.toLowerCase());
  const rows = await sr.entities.MagicLink.filter({ token_hash }, "-created_date", 5).catch(() => []);
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) return Response.json({ error: "Invalid or expired link" }, { status: 400 });
  if (row.expires_at && Date.parse(row.expires_at) < Date.now()) {
    return Response.json({ error: "This link has expired" }, { status: 400 });
  }
  // Hard one-time. Scanners are handled by confirm-click on /magic, not by reuse.
  if (row.used_at) {
    return Response.json({ error: "This link was already used" }, { status: 400 });
  }
  // Claim before mint: re-read verifies we won any parallel consume (last-write-wins).
  const claimTs = new Date().toISOString();
  await sr.entities.MagicLink.update(row.id, { used_at: claimTs });
  const claimed = await sr.entities.MagicLink.get(row.id).catch(() => null);
  if (!claimed?.used_at || claimed.used_at !== claimTs) {
    return Response.json({ error: "This link was already used" }, { status: 400 });
  }

  const user = await findUserByEmail(sr, row.email);
  if (!user?.id) return Response.json({ error: "Account not found" }, { status: 404 });

  let access_token = null;
  let lastErr = "";
  try {
    access_token = await mintViaSso(sr, user);
  } catch (e) {
    lastErr = errMsg(e);
    if (/verif|otp|403/i.test(lastErr)) {
      return Response.json({
        error: "Email not verified yet — enter the code from sign-up, then request a new magic link.",
        needs_otp: true,
        email: row.email,
      }, { status: 403 });
    }
  }

  // Legacy MagicLink rows may still have a stored password from before we stopped writing it.
  const legacyPassword = row["auth_password"];
  if (!access_token && legacyPassword) {
    try {
      access_token = await mintAccessToken(user, legacyPassword);
    } catch (e) {
      lastErr = errMsg(e) || lastErr;
    }
  }

  if (!access_token) {
    return Response.json({
      error: lastErr || "Could not start session — use Google or password once, then magic link will work.",
      email: row.email,
    }, { status: 403 });
  }

  return Response.json({
    ok: true,
    access_token,
    next: safeNext(row.next_path || body.next),
    email: row.email,
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return Response.json({ error: "method not allowed" }, { status: 405 });
  }
  try {
    const base44 = createClientFromRequest(req);
    const sr = base44.asServiceRole;
    const body = await req.json().catch(() => ({}));
    const action = body.action || "request";

    if (action === "request") return await handleRequest(sr, body);
    if (action === "consume") return await handleConsume(sr, body);
    if (action === "signup_status") {
      const email = normalizeEmail(body.email);
      if (email && !validEmail(email)) {
        return Response.json({ error: "Enter a valid email" }, { status: 400 });
      }
      const inviteOnly = isInviteOnly();
      if (!email) {
        return Response.json({ ok: true, invite_only: inviteOnly });
      }
      const admit = await canAdmitSignup(sr, email);
      return Response.json({
        ok: true,
        invite_only: inviteOnly,
        admitted: admit.ok,
        reason: admit.reason,
      });
    }
    if (action === "allow_signup" || action === "revoke_signup" || action === "list_signup_invites") {
      const me = await base44.auth.me().catch(() => null);
      const actor = normalizeEmail(me?.email);
      if (!actor) return Response.json({ error: "sign in required" }, { status: 401 });

      if (action === "list_signup_invites") {
        if (!isSignupAdmin(actor)) {
          return Response.json({ error: "signup admin required" }, { status: 403 });
        }
        const rows = await sr.entities.SignupInvite.filter({}, "-created_date", 100).catch(() => []);
        const invites = (Array.isArray(rows) ? rows : [])
          .filter((r) => !r.revoked_at)
          .map((r) => ({
            id: r.id,
            email: r.email,
            created_by: r.created_by,
            note: r.note || "",
            expires_at: r.expires_at || null,
            consumed_at: r.consumed_at || null,
            created_date: r.created_date || null,
          }));
        return Response.json({ ok: true, invite_only: isInviteOnly(), invites });
      }

      if (action === "allow_signup") {
        if (!isSignupAdmin(actor)) {
          return Response.json({ error: "signup admin required" }, { status: 403 });
        }
        const target = normalizeEmail(body.email);
        if (!validEmail(target)) {
          return Response.json({ error: "a valid email address is required" }, { status: 400 });
        }
        const result = await grantSignupInvite(sr, target, actor, {
          note: body.note || "",
          expiresAt: body.expires_at || null,
        });
        return Response.json({
          ok: true,
          created: result.created,
          email: normSignupEmail(target),
        });
      }

      if (action === "revoke_signup") {
        if (!isSignupAdmin(actor)) {
          return Response.json({ error: "signup admin required" }, { status: 403 });
        }
        const target = normalizeEmail(body.email);
        if (!validEmail(target)) {
          return Response.json({ error: "a valid email address is required" }, { status: 400 });
        }
        const result = await revokeSignupInvite(sr, target);
        return Response.json({ ok: true, ...result, email: target });
      }
    }
    return Response.json({ error: "unknown action" }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error.message || String(error) }, { status: 500 });
  }
});

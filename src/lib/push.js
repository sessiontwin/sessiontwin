/**
 * Browser side of the buzz. Functions only — this file renders nothing.
 *
 * The founder's test is that their company pings their phone when it needs them
 * judgement. Everything below exists to make that one thing possible, and to
 * refuse loudly when it is not:
 *
 *   · Permission is requested ONLY inside `subscribeToPush`, which is only ever
 *     called from a gesture. Nothing here runs on page load. A product that
 *     asks for notifications before it has earned one is the product the user is
 *     replacing.
 *   · The public VAPID key comes from the server (`notify` → `config`), never
 *     from a build-time constant. The private half is not here, is not in the
 *     bundle, and cannot be — the server signs.
 *   · Every refusal names its reason. There is no branch that returns ok for a
 *     subscription that does not exist (THE-COMPANY.md §38).
 *
 * A notification is not a Verdict and not a second Approve button: the payload
 * carries no buttons, and a tap opens Needs You. Answering stays in the app.
 *
 * The service worker itself belongs to the app shell (`public/sw.js`); this
 * file only asks the browser for the registration that is already there.
 */
import { invoke } from "./api.js";

/** Why the browser cannot do this, in its own terms. Empty reason = it can. */
export function pushSupport() {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return { supported: false, reason: "no_browser" };
  }
  if (!("serviceWorker" in navigator)) return { supported: false, reason: "no_service_worker_api" };
  if (!("PushManager" in window)) return { supported: false, reason: "no_push_api" };
  if (!("Notification" in window)) return { supported: false, reason: "no_notification_api" };
  return { supported: true, reason: null };
}

/** What the browser has already been told. Never asks. */
export function pushPermission() {
  if (typeof window === "undefined" || !("Notification" in window)) return "unavailable";
  return window.Notification.permission;
}

/** base64url application server key → the Uint8Array `subscribe` expects. */
export function vapidKeyToBytes(base64url) {
  const norm = String(base64url || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = norm + "=".repeat((4 - (norm.length % 4)) % 4);
  const raw = window.atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * Whether the server can sign a push at all, and the public key if it can.
 * `configured: false` is the honest answer when no VAPID secret is set.
 */
export async function fetchPushConfig(client) {
  return invoke(client, "notify", { action: "config" });
}

/** The registration the app shell already made, or null. Never registers one. */
export async function activeServiceWorker(registration) {
  if (registration) return registration;
  const support = pushSupport();
  if (!support.supported) return null;
  const existing = await navigator.serviceWorker.getRegistration();
  return existing || null;
}

/** The subscription this browser already holds for this origin, or null. */
export async function currentPushSubscription(registration) {
  const reg = await activeServiceWorker(registration);
  if (!reg || !reg.pushManager) return null;
  return await reg.pushManager.getSubscription();
}

function subscriptionKeys(subscription) {
  const json = typeof subscription?.toJSON === "function" ? subscription.toJSON() : subscription;
  return {
    endpoint: String(json?.endpoint || ""),
    p256dh: String(json?.keys?.p256dh || ""),
    auth: String(json?.keys?.auth || ""),
  };
}

/**
 * Ask this browser to be reachable, then tell the workspace where it is.
 *
 * Call this from a click and nowhere else. Returns `{ ok, reason }` and never
 * throws for a refusal — a denied permission is a fact about their phone, not an
 * error in the company.
 */
export async function subscribeToPush(client, workspaceId, { registration } = {}) {
  const support = pushSupport();
  if (!support.supported) return { ok: false, reason: support.reason };

  const config = await fetchPushConfig(client);
  if (!config?.configured || !config?.public_key) {
    return {
      ok: false,
      reason: config?.reason || "not_configured",
      note: config?.note || null,
    };
  }

  const reg = await activeServiceWorker(registration);
  if (!reg || !reg.pushManager) return { ok: false, reason: "no_service_worker" };

  /* The only place permission is ever requested. */
  let permission = pushPermission();
  if (permission === "default") {
    permission = await window.Notification.requestPermission();
  }
  if (permission !== "granted") return { ok: false, reason: "permission_denied", permission };

  let subscription = await reg.pushManager.getSubscription();
  if (!subscription) {
    try {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: vapidKeyToBytes(config.public_key),
      });
    } catch (e) {
      return { ok: false, reason: "subscribe_failed", error: String(e?.message || e) };
    }
  }

  const keys = subscriptionKeys(subscription);
  if (!keys.endpoint || !keys.p256dh || !keys.auth) {
    return { ok: false, reason: "subscription_incomplete" };
  }

  const saved = await invoke(client, "workspace", {
    action: "register_push",
    workspace_id: workspaceId,
    endpoint: keys.endpoint,
    p256dh: keys.p256dh,
    auth: keys.auth,
    user_agent: navigator.userAgent,
  });
  if (!saved?.ok) return { ok: false, reason: "register_failed", error: saved?.error || null };
  return {
    ok: true,
    reason: null,
    subscription_id: saved.subscription_id || null,
    endpoint: keys.endpoint,
  };
}

/**
 * Stop being reachable. Drops the browser's own subscription AND the row, so a
 * "off" that only cleared one side cannot leave the other buzzing.
 */
export async function unsubscribeFromPush(client, workspaceId, { registration } = {}) {
  const subscription = await currentPushSubscription(registration);
  if (!subscription) return { ok: true, reason: "not_subscribed", removed: 0 };
  const { endpoint } = subscriptionKeys(subscription);
  let dropped = null;
  try {
    dropped = await invoke(client, "workspace", {
      action: "unregister_push",
      workspace_id: workspaceId,
      endpoint,
    });
  } catch (e) {
    return { ok: false, reason: "unregister_failed", error: String(e?.message || e) };
  }
  await subscription.unsubscribe().catch(() => null);
  return { ok: true, reason: null, removed: Number(dropped?.removed) || 0 };
}

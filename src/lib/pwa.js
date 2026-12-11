/**
 * PWA wiring — registration, standalone detection, install-prompt capture.
 *
 * Scope note: this module adds no UI and makes no claim. Installing SessionTwin
 * to a home screen gives the founder a launcher and a full-height window on the
 * phone. It does NOT give offline work, background sync or notifications —
 * none of those exist (see public/sw.js). Nothing here should ever be worded to
 * suggest otherwise.
 *
 * Every function is safe to call in Node with no DOM: the browser is reached
 * only behind guards, so `test/*.test.js` can import this file.
 */

/** Path of the worker. Root-scoped so it can serve /os and every SPA shell. */
export const SERVICE_WORKER_URL = "/sw.js";

/** True when the build is a production build (Vite define; undefined in Node). */
function isProductionBuild() {
  return Boolean(import.meta.env?.PROD);
}

function hasWindow() {
  return typeof window !== "undefined" && typeof navigator !== "undefined";
}

function hasServiceWorker() {
  return hasWindow() && "serviceWorker" in navigator;
}

/**
 * Is the app running as an installed app rather than a browser tab?
 *
 * `display-mode: standalone` covers Android/Chromium and iOS 16.4+;
 * `navigator.standalone` covers older iOS home-screen launches.
 * @returns {boolean}
 */
export function isStandalone() {
  if (!hasWindow()) return false;
  try {
    if (typeof window.matchMedia === "function") {
      for (const mode of ["standalone", "fullscreen", "minimal-ui"]) {
        if (window.matchMedia(`(display-mode: ${mode})`).matches) return true;
      }
    }
  } catch {
    /* matchMedia can throw on exotic embedders — fall through to the iOS flag */
  }
  return navigator.standalone === true;
}

/**
 * Remove any worker this origin has registered, and drop its caches.
 *
 * This is the dev-safety valve. A worker registered against a production build
 * and then met by `vite dev` on the same origin would happily hand back
 * yesterday's hashed bundle; unregistering is how dev stays truthful.
 * @returns {Promise<number>} how many registrations were removed
 */
export async function unregisterServiceWorkers() {
  if (!hasServiceWorker()) return 0;
  let removed = 0;
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    for (const registration of registrations) {
      if (await registration.unregister()) removed++;
    }
    if (removed && typeof caches !== "undefined") {
      for (const key of await caches.keys()) {
        if (key.startsWith("stwin-")) await caches.delete(key);
      }
    }
  } catch {
    /* nothing to undo */
  }
  return removed;
}

/**
 * Register the worker — production builds only, on a secure origin only.
 *
 * @returns {Promise<ServiceWorkerRegistration|null>} null when it was declined
 */
export async function registerServiceWorker() {
  if (!hasServiceWorker()) return null;
  if (!isProductionBuild()) return null;
  // `isSecureContext` is true for https and for localhost. A worker on an
  // insecure origin is refused by the browser anyway; refusing first keeps the
  // console clean.
  if (window.isSecureContext !== true) return null;
  try {
    return await navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: "/" });
  } catch {
    // A missing or 404 worker must never take the app down with it.
    return null;
  }
}

/* ---------------------------------------------------------------- install */

/** @type {any} the deferred `beforeinstallprompt` event, when the OS offered one */
let deferredPrompt = null;
/** @type {Set<(available: boolean) => void>} */
const installListeners = new Set();

function announceInstallState() {
  const available = deferredPrompt !== null;
  for (const listener of installListeners) {
    try {
      listener(available);
    } catch {
      /* one bad subscriber must not silence the rest */
    }
  }
}

/**
 * Has the OS offered an "add to home screen" prompt we are holding?
 *
 * False is not "cannot install" — iOS Safari never fires the event and installs
 * through its own Share menu. Callers must not render this as "not installable".
 * @returns {boolean}
 */
export function canPromptInstall() {
  return deferredPrompt !== null;
}

/**
 * Subscribe to install-availability changes.
 * @param {(available: boolean) => void} listener
 * @returns {() => void} unsubscribe
 */
export function onInstallAvailabilityChange(listener) {
  if (typeof listener !== "function") return () => {};
  installListeners.add(listener);
  return () => installListeners.delete(listener);
}

/**
 * Start holding on to `beforeinstallprompt` so the OS prompt can be raised
 * later, from a real user gesture, instead of being spent on page load.
 * @returns {() => void} stop capturing
 */
export function captureInstallPrompt() {
  if (!hasWindow()) return () => {};
  const onBeforeInstallPrompt = (event) => {
    event.preventDefault();
    deferredPrompt = event;
    announceInstallState();
  };
  const onInstalled = () => {
    deferredPrompt = null;
    announceInstallState();
  };
  window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
  window.addEventListener("appinstalled", onInstalled);
  return () => {
    window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.removeEventListener("appinstalled", onInstalled);
  };
}

/**
 * Raise the held prompt. Must be called from a user gesture.
 * @returns {Promise<"accepted"|"dismissed"|null>} null when nothing was held
 */
export async function promptInstall() {
  const event = deferredPrompt;
  if (!event) return null;
  // The event is single-use whatever the answer.
  deferredPrompt = null;
  announceInstallState();
  try {
    await event.prompt();
    const choice = await event.userChoice;
    return choice?.outcome === "accepted" ? "accepted" : "dismissed";
  } catch {
    return null;
  }
}

/** Test seam — drop any held prompt. */
export function resetInstallPrompt() {
  deferredPrompt = null;
  installListeners.clear();
}

/**
 * One call for the entry point: capture the prompt, then either register the
 * worker (production) or clear any worker left behind (dev).
 * @returns {Promise<{registered: boolean, unregistered: number}>}
 */
export async function initPwa() {
  if (!hasWindow()) return { registered: false, unregistered: 0 };
  captureInstallPrompt();
  if (!isProductionBuild()) {
    return { registered: false, unregistered: await unregisterServiceWorkers() };
  }
  const registration = await registerServiceWorker();
  return { registered: registration !== null, unregistered: 0 };
}

import { Link, useNavigate } from "react-router-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import { isConnectionSetupIncomplete, connectionProgress } from "../lib/connection-checklist-logic.js";
import { requireAuth, getWorkspaceId, setWorkspaceId, signOut } from "../lib/session.js";
import { invoke } from "../lib/api.js";
import { deleteCompany, fetchWorkerPulse, removeMember } from "../lib/os-api.js";
import { RELINK_IS_NOT_RENEWAL, removeConfirmQuestion, teamRows, viewerRole, workerPulseLines } from "../lib/team-and-workers.js";
import {
  useWorkspaceHealth,
  readHealthOutcome,
  HEALTH_ABSENT,
  HEALTH_OK,
  HEALTH_FAILED,
} from "../lib/use-workspace-health.js";
import { devBypassEnabled } from "../lib/dev-bypass.js";
import { UNKNOWN } from "../lib/honest-display.js";
import { canMintCliToken, companyMacState } from "../lib/company-mac-state.js";
import MachineToolConnectors from "../components/MachineToolConnectors.jsx";
import EvidenceDownload from "../components/os/EvidenceDownload.jsx";
import { githubConnectorStatus } from "../lib/github-connector-status.js";
import { deleteAccountStep } from "../lib/account-deletion.js";
import "../styles/settings.css";

const TABS = [
  { id: "general", label: "General" },
  { id: "profile", label: "Profile" },
  { id: "connections", label: "Connections" },
  { id: "plan", label: "Plan" },
  { id: "team", label: "Team" },
];

const HASH_ALIAS = {
  git: "connections",
  mail: "connections",
  cli: "connections",
  tools: "connections",
  health: "connections",
  billing: "plan",
  evidence: "general",
};

function tabFromHash() {
  const raw = (location.hash || "").replace(/^#/, "");
  if (!raw) return "general";
  const mapped = HASH_ALIAS[raw] || raw;
  return TABS.some((t) => t.id === mapped) ? mapped : "general";
}

/**
 * Settings Plan honesty — THE-COMPANY.md §32 §38 §40.
 * Fail closed: stripe_configured must be the boolean true. Missing/false
 * must never render a Checkout CTA or "Stripe connected".
 */
export function stripeConfigured(billing) {
  return billing != null && billing.stripe_configured === true;
}

export function planHeading(billing) {
  const plan = billing?.plan;
  if (plan === "founder") return "Founder unlimited";
  if (plan === "pro") return "Pro";
  if (plan === "free") return "Free";
  return UNKNOWN;
}

/**
 * THE ANCHOR CARRIES NO NUMBER — NOW.md §2 rule 1, founder 2026-08-29.
 *
 * Every string this function returns, and every word on any price surface, may
 * name OUR price and nothing else. Never a salary, never a headcount cost,
 * never "cheaper than X". Three reasons, and the first is the one that bites:
 *
 *   · a salary comparison invites "so it replaces part of a person?", and the
 *     honest answer today is no — which makes it a capability claim, and §38
 *     No Fiction forbids it;
 *   · it prices the company as discount labour, which caps what this can ever
 *     charge, when the thing being sold is the office;
 *   · a number about someone else's cost dates badly and invites haggling.
 *
 * The anchor is what the customer has already accepted: the user pays for the
 * workers already; this is the company they work in. That sentence needs no
 * figure and it is why these summaries lead with "The company, not the tokens."
 *
 * Per-employee pricing ($10/mo beyond the plan) is DECIDED but NOT BUILT —
 * one STRIPE_PRICE_ID, no quantity, no meter. Do not put it in this copy until
 * it charges; see supabase/functions/workspace/index.ts.
 */
export function planSummary(billing) {
  if (!billing) return "Plan and limit not loaded — billing has not answered yet.";
  if (billing.plan === "founder") {
    return stripeConfigured(billing)
      ? "Founder unlimited. Claude and Cursor tokens bill your subscription."
      : "Founder unlimited — Stripe is not configured.";
  }
  if (billing.plan === "pro") {
    return "The company, not the tokens. Unlimited started runs this month (counted when a run starts — not when it is verified, and never verified hours). Claude and Cursor tokens bill your subscription.";
  }
  if (billing.plan === "free" && billing.free_runs != null) {
    return `${billing.free_runs} started runs per month (counted when a run starts — not verified hours). One employee. Claude and Cursor tokens bill your subscription.`;
  }
  return "Plan and limit not loaded — billing has not answered yet.";
}

export function stripeStatusLabel(billing) {
  if (!billing) return UNKNOWN;
  return stripeConfigured(billing) ? "Stripe connected" : "Stripe not configured";
}

/**
 * NO SUBSCRIPTION WITHOUT A WAY OUT (legal audit 2026-11-13, L-05).
 *
 * Subscribe starts a recurring charge. Before 2026-11-13 it rendered whether
 * or not any online cancellation existed — `STRIPE_PORTAL_URL` was optional,
 * and without it a customer could start paying monthly with no way to stop
 * except writing to us. It now also requires `portal_configured === true`
 * (billing `status`, `portalConfigured` in _shared/stripe-checkout.ts). The
 * boolean, exactly: a plane deployed before the field existed answers nothing,
 * and nothing is not a cancellation path. `planCheckoutNote` says why the
 * button is absent.
 */
export function mayRenderCheckoutCta(billing, isOwner) {
  return Boolean(
    isOwner
    && stripeConfigured(billing)
    && billing.plan === "free"
    && typeof billing.price_label === "string"
    && billing.price_label.trim()
    && billing.portal_configured === true,
  );
}

/**
 * The line under Subscribe (L-05): what renews, at what price, and where to
 * stop it. The price is `billing.price_label`, the same string the button
 * prints — never a number typed here. "Monthly" is said only when that label
 * itself says per month (`/mo`, as `formatPriceLabel` writes it); any other
 * label renews "each billing period", because this page does not know the
 * interval of an operator-typed STRIPE_PRICE_LABEL. "" whenever the button is
 * not rendered, so the line never sits under nothing.
 */
export function renewalNote(billing, isOwner) {
  if (!mayRenderCheckoutCta(billing, isOwner)) return "";
  const price = billing.price_label.trim();
  const renews = /\/\s*mo(nth)?\.?$/i.test(price)
    ? `Renews monthly at ${price} until you cancel.`
    : `Renews at ${price} each billing period until you cancel.`;
  return `${renews} Cancel any time in Settings → Plan.`;
}

export function mayRenderStripePortal(billing, isOwner) {
  return Boolean(isOwner && stripeConfigured(billing) && billing.portal_url);
}

/**
 * The offline route to Pro — an HMAC license key, no card.
 *
 * It takes `billing` and `isOwner` like its two neighbours and deliberately
 * ignores Stripe. `_shared/stripe-checkout.ts:753-757` states the rule:
 * activate_pro "is deliberately NOT gated on Stripe readiness ... conflating
 * the two is how a missing Stripe key would silently disable a working
 * license." Measured 2026-09-04, this render was gated on
 * `stripeConfigured(billing)` — the exact conflation — and with no payment
 * processor configured that made Pro unreachable by any route at all.
 *
 * It is a named predicate rather than a condition inside JSX because the JSX
 * form was invisible to every suite in this repository: the defect sat in a
 * shipped page for as long as it did because nothing could see it.
 */
export function mayRenderLicenseActivation(billing, isOwner) {
  return Boolean(isOwner && billing && billing.plan === "free");
}

/** Checkout error stays an error. A URL while stripe_configured is false is not success. */
export function interpretCheckoutResponse(res) {
  if (res == null) return { ok: false, error: "No checkout response" };
  if (res.stripe_configured === false) {
    return { ok: false, error: res.error || "Stripe is not configured" };
  }
  if (res.error || res.blocked) {
    return { ok: false, error: res.error || "Checkout failed" };
  }
  const url = typeof res.checkout_url === "string" ? res.checkout_url.trim() : "";
  if (!url) return { ok: false, error: "No checkout URL returned" };
  if (!stripeConfigured(res)) {
    return { ok: false, error: "Stripe is not configured" };
  }
  return { ok: true, checkout_url: url };
}

/**
 * A FAILED READ ON THIS PAGE IS SAID, NOT SWALLOWED (§38).
 *
 * Both load effects ended in a bare catch. A 503 on `workspace get` left
 * `isOwner` at its default `false`, so the owner read "Member" and "Only the
 * owner can …" about themselves, with no error and no Retry. The one throw that
 * may stay silent is `requireAuth`'s redirect — that throw IS the navigation.
 * The test is the one Formation.jsx's `isRedirectSignal` applies. It is not
 * imported from there: importing a page pulls its five stylesheets into this
 * page's import order, which moved the CSS cascade in the built bundle and
 * took the brass focus ring off /formation's inputs (measured 2026-10-08,
 * test/secondary-text-is-readable-on-the-paper.test.js).
 *
 * @returns {string} the sentence to show, or "" when the throw was a redirect
 */
export function readFailureSentence(what, ex) {
  if (/^redirecting to /.test(String(ex?.message || ex || ""))) return "";
  const said = String(ex?.message || ex || "").trim().replace(/[.\s]+$/, "") || "no reason was given";
  return `${what} could not be read: ${said}.`;
}

/**
 * A HEALTH RE-READ IS GRADED, AND IT NEVER THROWS (§38).
 *
 * `refreshHealth` (use-workspace-health.js) rethrows a transport error and
 * resolves null when the plane answers `{ data: null, error }`. This page used
 * to keep its old `health` on both — `if (h) setHealth(h)` — so the reading
 * from BEFORE a failed "Refresh status" stayed on screen, graded OK, as the
 * answer to the click, and the 503 escaped the click as an unhandled
 * rejection. Now a re-read that did not answer clears the payload and is
 * FAILED (the Connections tab's FAILED card, with its Retry); one that did is
 * shown and is OK.
 *
 * @returns {Promise<object|null>} the fresh health, or null when it was not read
 */
export async function regradeWorkspaceHealth(refreshHealth, workspaceId, setHealth, setHealthState) {
  let h = null;
  try {
    h = await refreshHealth(workspaceId);
  } catch {
    h = null;
  }
  if (h) {
    setHealth(h);
    setHealthState(HEALTH_OK);
    return h;
  }
  setHealth(null);
  setHealthState(HEALTH_FAILED);
  return null;
}

/**
 * "Refresh status": this company's health, then every company's label in the
 * switcher. `refreshWorkspaceHealth` grades its own failure and does not throw;
 * the switcher's read keeps a per-company FAILED state of its own
 * (`fetchAllHealth`), so a throw from it is not news this click can add to —
 * but it may not escape the click either.
 */
export async function refreshConnectionStatus(refreshWorkspaceHealth, reloadAllHealth, workspaceId) {
  await refreshWorkspaceHealth(workspaceId);
  try {
    await reloadAllHealth();
  } catch {
    /* graded per company inside use-workspace-health.js — see above */
  }
}

/**
 * A WRITE THAT LANDED IS NOT REPORTED THROUGH A READ AFTER IT (§38).
 *
 * Revoke, the classic-link mint and register-by-name each ran the write AND
 * the re-reads after it inside one try, so a re-read refused after a write
 * that landed was printed as the write's error — a founder who had just cut a
 * Mac's credential read that the cut failed. The write's answer is now
 * reported as soon as it arrives, and the re-reads run here, each in its own
 * try. A read that throws, or answers with nothing (`false`/`null`), is named.
 *
 * @param {Array<[string, () => Promise<unknown>]>} reads  label, then the read
 * @returns {Promise<string>} "" when every read answered, else the sentence
 */
export async function rereadAfterWrite(reads) {
  const unread = [];
  for (const [label, read] of reads) {
    try {
      const got = await read();
      if (got === false || got == null) unread.push(`${label}: no answer`);
    } catch (ex) {
      const said = String(ex?.message || ex || "").trim().replace(/[.\s]+$/, "") || "no reason was given";
      unread.push(`${label}: ${said}`);
    }
  }
  if (!unread.length) return "";
  return `The status on this page was not re-read afterwards (${unread.join("; ")}), so it is ${UNKNOWN} until Refresh status answers.`;
}

/** The company row again, after a write — false when the answer carried none. */
async function rereadCompany(client, workspaceId, setWs) {
  const got = await invoke(client, "workspace", { action: "get", workspace_id: workspaceId });
  if (!got?.workspace) return false;
  setWs(got.workspace);
  return true;
}

/**
 * "Revoke this Mac". The revoke's own answer is the revoke's result: on ok the
 * link command is cleared and the handler's own sentence (or "Revoked.") is
 * shown at once; only a refused revoke reaches `setCliErr` as a failure.
 *
 * Each of these three takes the write itself as `send`, written at the button:
 * the call stays inside the gate that renders it, where
 * supabase/test/a-teammate-can-be-added-and-a-mac-can-be-cut.test.mjs reads
 * that Revoke renders on `cliLinked`, not on the minting gate.
 */
export async function revokeThisMac({
  client, workspaceId, send, setCliErr, setCliOk, setCliCmd, setWs, refreshWorkspaceHealth, reloadAllHealth,
}) {
  setCliErr(""); setCliOk("");
  let res;
  try {
    res = await send();
    if (res?.error) throw new Error(res.error);
  } catch (ex) {
    setCliErr(ex?.message || "The revoke was not confirmed — the plane gave no reason.");
    return false;
  }
  setCliCmd("");
  /* The handler's own sentence, not a cheerier one. */
  setCliOk(res?.note || "Revoked.");
  setCliErr(await rereadAfterWrite([
    ["the company", () => rereadCompany(client, workspaceId, setWs)],
    ["this machine's health", () => refreshWorkspaceHealth(workspaceId)],
    ["the company list", async () => { await reloadAllHealth(); return true; }],
  ]));
  return true;
}

/** "Classic link (Terminal)": the token is shown once, whatever the re-reads after it do. */
export async function mintClassicLink({
  client, workspaceId, send, setCliErr, setCliOk, setCliCmd, setWs, refreshWorkspaceHealth, reloadAllHealth,
}) {
  setCliErr(""); setCliOk("");
  let res;
  try {
    res = await send();
    if (res?.error) throw new Error(res.error);
  } catch (ex) {
    setCliErr(ex?.message || "No link was issued — the plane gave no reason.");
    return false;
  }
  setCliCmd(
    `morning link --token ${res.token} --workspace ${workspaceId}\n`
    + `morning watch`,
  );
  setCliOk("Classic recovery — token shown once. Prefer Connect this machine on setup.");
  setCliErr(await rereadAfterWrite([
    ["the company", () => rereadCompany(client, workspaceId, setWs)],
    ["this machine's health", () => refreshWorkspaceHealth(workspaceId)],
    ["the company list", async () => { await reloadAllHealth(); return true; }],
  ]));
  return true;
}

/** "Register repo by name": Registered is said when register_repo answers. */
export async function registerRepoByName({
  client, workspaceId, send, setGitErr, setGitOk, setRepoName, setRepositories,
  refreshWorkspaceHealth, reloadAllHealth,
}) {
  setGitErr(""); setGitOk("");
  let res;
  try {
    res = await send();
    if (res?.error) throw new Error(res.error);
  } catch (ex) {
    setGitErr(ex?.message || "The repository was not registered — the plane gave no reason.");
    return false;
  }
  setRepoName("");
  setGitOk(`Registered ${res.repository?.full_name} (by name — no GitHub connection is kept).`);
  setGitErr(await rereadAfterWrite([
    ["the repository list", async () => {
      const repoRes = await invoke(client, "workspace", {
        action: "list_repositories",
        workspace_id: workspaceId,
      }).catch(() => invoke(client, "workspace", {
        action: "list_repos",
        workspace_id: workspaceId,
      }));
      if (!Array.isArray(repoRes?.repositories)) return false;
      setRepositories(repoRes.repositories);
      return true;
    }],
    ["this company's health", () => refreshWorkspaceHealth(workspaceId)],
    ["the company list", async () => { await reloadAllHealth(); return true; }],
  ]));
  return true;
}

/**
 * The customer's note under the plan — the price billing reported, and when a
 * run counts. Nothing about the founder's backlog: the internal rule that
 * governs this checkout is kept as a comment beside the Subscribe CTA, where
 * the people who maintain it read it, and is never printed to a customer.
 *
 * "" until billing answers, on a paid plan where there is nothing to buy, and
 * when Stripe is not configured — the Plan tab says that one itself.
 */
export function planCheckoutNote(billing) {
  if (!billing || billing.plan !== "free" || !stripeConfigured(billing)) return "";
  const price = typeof billing.price_label === "string" ? billing.price_label.trim() : "";
  if (!price) {
    return "Card checkout is set up, but billing reported no price, so this page offers no Subscribe button.";
  }
  if (billing.portal_configured !== true) {
    return "Card checkout is set up, but no online way to cancel a subscription is configured yet (the Stripe customer portal), so this page offers no Subscribe button. Nothing renews until one is.";
  }
  return `Pro is ${price} — the price billing reports for this workspace, charged through Stripe. A run counts against your plan when it starts.`;
}

export default function Settings() {
  const navigate = useNavigate();
  const [tab, setTab] = useState(tabFromHash);
  const [client, setClient] = useState(null);
  const [ws, setWs] = useState(null);
  const [billing, setBilling] = useState(null);
  const [isOwner, setIsOwner] = useState(false);
  /* What failed to load, in a sentence — "" when every read answered. Cleared
   * at the start of each run, set by either load effect's catch (never for
   * requireAuth's redirect), and drawn above every tab with a Retry. */
  const [loadErr, setLoadErr] = useState("");
  const [loadTick, setLoadTick] = useState(0);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deleteErr, setDeleteErr] = useState("");
  const [deletedNote, setDeletedNote] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [accountConfirm, setAccountConfirm] = useState("");
  const [accountNext, setAccountNext] = useState(null);
  const [accountCompany, setAccountCompany] = useState("");
  const [accountErr, setAccountErr] = useState("");
  const [accountBusy, setAccountBusy] = useState(false);
  const [licenseKey, setLicenseKey] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [billingErr, setBillingErr] = useState("");
  const [cliErr, setCliErr] = useState("");
  const [cliOk, setCliOk] = useState("");
  const [cliCmd, setCliCmd] = useState("");
  const [gitToken, setGitToken] = useState("");
  const [gitErr, setGitErr] = useState("");
  const [gitOk, setGitOk] = useState("");
  const [gitBusy, setGitBusy] = useState(false);
  const [ghRepos, setGhRepos] = useState([]);
  const [pickedRepo, setPickedRepo] = useState("");
  const [gmailToken, setGmailToken] = useState("");
  const [mailErr, setMailErr] = useState("");
  const [mailOk, setMailOk] = useState("");
  const [mailBusy, setMailBusy] = useState(false);
  const [connections, setConnections] = useState([]);
  const [mailConnections, setMailConnections] = useState([]);
  const [repositories, setRepositories] = useState([]);
  const [repoName, setRepoName] = useState("");
  const [inviteErr, setInviteErr] = useState("");
  const [inviteOk, setInviteOk] = useState("");
  /* The worker pulse: null until read; `{ ok: false, error }` is a refusal and
   * renders as Unknown with the plane's sentence, never as a zero. */
  const [pulse, setPulse] = useState(null);
  const [pulseBusy, setPulseBusy] = useState(false);
  const [signupAdmin, setSignupAdmin] = useState(false);
  const [signupInvites, setSignupInvites] = useState([]);
  const [signupEmail, setSignupEmail] = useState("");
  const [signupErr, setSignupErr] = useState("");
  const [signupOk, setSignupOk] = useState("");
  const [checkoutBusy, setCheckoutBusy] = useState(false);
  const [health, setHealth] = useState(null);
  /* THREE STATES, NOT TWO — same rule `src/lib/use-workspace-health.js` already
   * enforces for its own callers, reused here (its constants and its
   * `readHealthOutcome`) rather than re-derived under a fourth name. This
   * page's `health` used to be `null` for "has not answered yet" AND for
   * "answered, and it failed" — both fetch sites swallowed the failure with a
   * bare `catch { }`. The only render guard on the whole Connections tab was
   * `{health && isConnectionSetupIncomplete(health) && (...)}`, so a FAILED
   * read and a workspace with nothing left to set up looked identical: the
   * checklist card vanished either way. The user never learned the read broke —
   * the user learned there was nothing to do. `healthState` names which of the
   * three it actually is. */
  const [healthState, setHealthState] = useState(HEALTH_ABSENT);
  const [healthRetryTick, setHealthRetryTick] = useState(0);
  const [workspaces, setWorkspaces] = useState([]);
  const [activeWsId, setActiveWsId] = useState("");
  const [email, setEmail] = useState("");

  const { refreshHealth, reloadAllHealth } = useWorkspaceHealth(client, workspaces);

  /* Never throws; a re-read that did not answer is FAILED, not the old
   * reading — see regradeWorkspaceHealth. */
  const refreshWorkspaceHealth = useCallback(async (workspaceId) => {
    if (!client || !workspaceId) return null;
    return regradeWorkspaceHealth(refreshHealth, workspaceId, setHealth, setHealthState);
  }, [client, refreshHealth]);

  const selectTab = (id) => {
    setTab(id);
    history.replaceState(null, "", `#${id}`);
  };

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Deep links like #git / #mail / #cli open Connections and scroll to the block
  useEffect(() => {
    const raw = (location.hash || "").replace(/^#/, "");
    if (!["git", "mail", "cli", "tools", "health", "evidence"].includes(raw)) return undefined;
    const id = raw === "health" ? "connections-health" : raw === "evidence" ? "evidence" : `conn-${raw}`;
    const t = requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return () => cancelAnimationFrame(t);
  }, [tab]);

  useEffect(() => {
    document.title = "Settings — sessiontwin";
    let cancelled = false;
    setLoadErr("");
    (async () => {
      try {
        const auth = await requireAuth("/settings");
        if (cancelled) return;
        setClient(auth.client);
        try {
          const me = await auth.client.auth.me();
          if (!cancelled) setEmail(me?.email || "");
        } catch { /* ignore */ }
        try {
          const onSb = auth.client?.platform === "supabase";
          const inv = onSb
            ? await invoke(auth.client, "workspace", { action: "list_signup_invites" })
            : await invoke(auth.client, "auth-link", { action: "list_signup_invites" });
          if (!cancelled && inv?.ok) {
            setSignupAdmin(true);
            setSignupInvites(inv.invites || []);
          }
        } catch {
          if (!cancelled) setSignupAdmin(false);
        }
        const listRes = await invoke(auth.client, "workspace", { action: "list" });
        const list = listRes?.workspaces || [];
        if (cancelled) return;
        setWorkspaces(list);
        if (!list.length) {
          navigate("/onboarding", { replace: true });
          return;
        }
        let workspaceId = getWorkspaceId();
        if (!workspaceId || !list.some((w) => w.id === workspaceId)) {
          workspaceId = list[0]?.id;
        }
        setActiveWsId(workspaceId);
      } catch (ex) {
        // Only requireAuth's redirect throw may be swallowed; a failed
        // workspace list is a blank page unless it is said.
        const said = readFailureSentence("Your companies", ex);
        if (cancelled || !said) return;
        setLoadErr(said);
      }
    })();
    return () => { cancelled = true; };
  }, [navigate, loadTick]);

  const isSupabase = client?.platform === "supabase"
    || String(ws?.platform || "").toLowerCase() === "supabase";

  useEffect(() => {
    if (!client || !activeWsId) return undefined;
    let cancelled = false;
    (async () => {
      try {
        setWorkspaceId(activeWsId);
        // A stale OK or FAILED badge from the PREVIOUS workspace must not sit
        // on screen while this one is still being read — same principle as
        // OS.runtime.jsx's "which company is on screen has to be known before
        // an answer can be judged against it", scaled down to one field.
        setHealthState(HEALTH_ABSENT);
        setLoadErr("");
        /* PRIMARY READS: the company and who is asking. Without both, nobody's
         * role is known — so a failure here is said, and the page reads
         * Unknown, never "Member". */
        const wsRes = await invoke(client, "workspace", { action: "get", workspace_id: activeWsId });
        if (!wsRes?.workspace) throw new Error(wsRes?.error || "the answer carried no company");
        const me = await client.auth.me();
        if (!String(me?.email || "").trim()) throw new Error("your sign-in answered without an address");
        let b = null;
        try {
          b = await invoke(client, "billing", { action: "status", workspace_id: activeWsId });
        } catch (ex) {
          if (!cancelled) setBillingErr(ex?.message || "billing status failed");
        }
        const onSupabase = client?.platform === "supabase"
          || String(wsRes?.workspace?.platform || "").toLowerCase() === "supabase";
        /* SECONDARY READS, settled together: one failing must not discard the
         * company, ownership and billing above, nor the reads beside it.
         * Supabase plane, honest: OAuth still deferred — list_connections
         * returns not_configured stubs and this page draws none of them — so
         * its failure there is not news; registered repos still work for
         * machine missions. */
        const [connRes, mailRes, repoRes] = await Promise.allSettled([
          invoke(client, "workspace", {
            action: "list_connections",
            workspace_id: activeWsId,
          }),
          onSupabase
            ? Promise.resolve({ connections: [] })
            : invoke(client, "workspace", {
              action: "list_mail_connections",
              workspace_id: activeWsId,
            }),
          invoke(client, "workspace", {
            action: "list_repositories",
            workspace_id: activeWsId,
          }).catch(() => invoke(client, "workspace", {
            action: "list_repos",
            workspace_id: activeWsId,
          })),
        ]);
        /* Fetched once, for both platforms, and always graded — never a bare
         * catch that leaves `health` looking like a fresh mount. A read that
         * happened and failed is recorded as HEALTH_FAILED, not folded back
         * into the same `null` a read that has not happened yet produces. */
        let healthOutcome = { health: null, ok: false };
        try {
          healthOutcome = readHealthOutcome(await invoke(client, "workspace", {
            action: "connection_health",
            workspace_id: activeWsId,
          }));
        } catch {
          healthOutcome = { health: null, ok: false };
        }
        if (cancelled) return;
        setWs(wsRes.workspace);
        setBilling(b);
        setIsOwner(
          String(wsRes.workspace.owner_email || "").trim().toLowerCase()
            === String(me.email).trim().toLowerCase(),
        );
        const unread = [];
        const settled = (res, what, field, quiet = false) => {
          if (res.status === "fulfilled") return res.value?.[field] || [];
          if (!quiet) unread.push(readFailureSentence(what, res.reason));
          return [];
        };
        setConnections(settled(connRes, "The GitHub connections", "connections", onSupabase));
        setMailConnections(settled(mailRes, "The mail connections", "connections"));
        setRepositories(settled(repoRes, "The repository list", "repositories"));
        setLoadErr(unread.filter(Boolean).join(" "));
        setHealth(healthOutcome.health);
        setHealthState(healthOutcome.ok ? HEALTH_OK : HEALTH_FAILED);
        setCliCmd("");
        setCliOk("");
        setGitOk("");
        setMailOk("");
      } catch (ex) {
        /* A failed primary read: say so, and keep the health card FAILED —
         * its Retry re-runs this effect, which resets the state to ABSENT
         * first, and dropping the error here made the card vanish. */
        const said = readFailureSentence("This company", ex);
        if (cancelled || !said) return;
        setLoadErr(said);
        setHealthState(HEALTH_FAILED);
      }
    })();
    return () => { cancelled = true; };
  }, [client, activeWsId, healthRetryTick]);

  const workspaceId = ws?.id || activeWsId;

  /* THE WORKER PULSE is the owner's read, and only the Supabase plane serves
   * it. A member's view and the Base44 plane never call it: the first would
   * collect a 403, the second an unknown action. */
  const mayReadPulse = Boolean(client && workspaceId && isOwner && isSupabase);
  const [pulseTick, setPulseTick] = useState(0);
  useEffect(() => {
    setPulse(null);
    if (tab !== "team" || !mayReadPulse) return undefined;
    /* An answer about the company that was on screen when it was asked must
     * not land on the one that is on screen now. */
    let cancelled = false;
    setPulseBusy(true);
    fetchWorkerPulse(client, workspaceId)
      .then((res) => { if (!cancelled) setPulse(res); })
      .finally(() => { if (!cancelled) setPulseBusy(false); });
    return () => { cancelled = true; };
  }, [tab, mayReadPulse, client, workspaceId, pulseTick]);

  const pulseLines = workerPulseLines(pulse);

  const role = viewerRole(ws, isOwner);
  /* Said wherever an owner-only line would otherwise call them a member. */
  const ownerUnread = `${UNKNOWN} — who owns this company has not been read yet.`;

  /* One Retry for both load effects: before a company is chosen, the boot
   * read is the one that failed; after, the company read is. */
  const retryLoad = () => {
    if (activeWsId) setHealthRetryTick((t) => t + 1);
    else setLoadTick((t) => t + 1);
  };

  /* Is there a machine credential to revoke?
   *
   * Read from whichever door answered. `cli_token_prefix` is the Base44
   * workspace field; `cli_linked` is what the Supabase `get`/`list` and
   * `connection_health` report. Unknown reads as "no credential" — the Revoke
   * button then does not render, which is the safe direction: it offers nothing
   * rather than offering to cut something that may not exist. */
  const cliLinked = Boolean(
    ws?.cli_token_prefix || ws?.cli_linked || health?.workspace?.cli_linked,
  );

  return (
    <div className="settings-app">
      {devBypassEnabled() && (
        <div className="preview-banner">Local preview — sample data</div>
      )}

      <header className="settings-top">
        <Link className="brand" to="/os">
          <span className="brand-mark" aria-hidden="true"><span /></span>
          sessiontwin<em>Settings</em>
        </Link>
        <div className="spacer" />
        <Link className="back" to="/os">← Company OS</Link>
      </header>

      <div className="settings-body">
        <nav className="settings-side" aria-label="Settings">
          <div className="side-label">Settings</div>
          {TABS.map((t) => (
            <button
              type="button"
              key={t.id}
              className={`side-item${tab === t.id ? " active" : ""}`}
              aria-current={tab === t.id ? "page" : undefined}
              onClick={() => selectTab(t.id)}
            >
              {t.label}
            </button>
          ))}
          {/* Legal audit 2026-11-13, L-03: the signed-in app linked neither
            * the Terms nor the Privacy Policy. Plain links to the static
            * pages bin/prepare.js copies into dist/legal/, at the foot of
            * this nav. /os is founder-locked, so Settings — one click from
            * every /os screen — is where the app shell carries them. */}
          <footer className="settings-legal" data-legal-links>
            <a href="/legal/terms.html">Terms</a>
            <a href="/legal/privacy-policy.html">Privacy</a>
          </footer>
        </nav>

        <main className="settings-pane">
          {loadErr && (
            <div className="settings-card" role="alert" data-load-error style={{ marginBottom: 18 }}>
              <div className="settings-row">
                <div>
                  <h3>Part of this page could not be read</h3>
                  <p>{loadErr}</p>
                  <p style={{ marginTop: 6, color: "var(--muted)", fontSize: 13 }}>
                    Anything below that depends on it reads Unknown until a read succeeds.
                  </p>
                </div>
                <button type="button" className="btn btn-secondary" onClick={retryLoad}>
                  Retry
                </button>
              </div>
            </div>
          )}
          {tab === "general" && (
            <>
              <h1>General</h1>
              <p className="pane-sub">Workspace defaults for this company.</p>
              <div className="settings-card">
                <div className="settings-row">
                  <div>
                    <h3>Company</h3>
                    <p>{ws?.name || "—"}</p>
                  </div>
                </div>
                <div className="settings-row">
                  <div>
                    <h3>Company OS</h3>
                    <p>Daily Brief, people, missions, and decisions</p>
                  </div>
                  <Link className="btn btn-secondary" to="/os">Open</Link>
                </div>
                <EvidenceDownload
                  client={client}
                  workspaceId={workspaceId}
                  variant="settings"
                />
                {/* The identifiers engineering needs, behind a door that says
                  * what they are for. The General pane itself speaks founder. */}
                <details className="what-this-proves settings-row" data-what-this-proves="general">
                  <summary>What this proves</summary>
                  <p style={{ marginTop: 8 }}>
                    Workspace id — quote it when you write to support:
                    {" "}<code style={{ fontFamily: "var(--mono)" }}>{workspaceId || "—"}</code>
                  </p>
                </details>
              </div>

              {/* DELETE THE COMPANY.
                *
                * The handler landed on 2026-09-17 and had no door: an
                * independent review found `delete_workspace` reachable only by
                * a hand-crafted POST, while its own refusal said "delete from
                * Settings". A capability described as a door has to be one.
                *
                * Nothing is decided here. The owner types the company name
                * back, the plane checks it character for character, refuses
                * while a mission is running, and refuses if any pre-count
                * failed. This screen shows what the plane answers and never
                * guesses: the collapsed list is what leaves, and the two lines
                * under it are what does NOT, because a receipt with no company
                * on it and one row saying the deletion happened both outlive
                * the company by design. */}
              {isOwner && (
                <div className="settings-card" style={{ marginTop: 18, borderColor: "var(--danger, #b4453a)" }}>
                  <div className="settings-row">
                    <div>
                      <h3>Delete this company</h3>
                      <p>
                        Everything this company holds goes with it: its employees, missions,
                        decisions, memory, repositories and connections. It cannot be undone,
                        and nobody here can restore it for you.
                      </p>
                    </div>
                  </div>
                  <details className="what-this-proves settings-row" data-what-this-proves="delete-workspace">
                    <summary>What is kept</summary>
                    <p style={{ marginTop: 8 }}>
                      One row recording that this company was deleted, when, and by whom —
                      so the deletion itself is not deniable. And, if you ever paid, the
                      receipt for that payment with the company name removed, so the same
                      payment cannot be used again.
                    </p>
                  </details>
                  <div className="settings-row">
                    <div style={{ width: "100%" }}>
                      <label htmlFor="delete-confirm" style={{ display: "block", marginBottom: 6 }}>
                        Type <strong>{ws?.name || "the company name"}</strong> to confirm
                      </label>
                      <input
                        id="delete-confirm"
                        type="text"
                        value={deleteConfirm}
                        onChange={(e) => { setDeleteConfirm(e.target.value); setDeleteErr(""); }}
                        placeholder={ws?.name || ""}
                        autoComplete="off"
                        style={{ width: "100%", maxWidth: 360 }}
                      />
                    </div>
                  </div>
                  <div className="settings-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={deleting || !deleteConfirm || Boolean(deletedNote)}
                      onClick={async () => {
                        setDeleteErr("");
                        setDeleting(true);
                        try {
                          /* The plane's own sentence, including the one that
                            * says what it could NOT remove. Never a cheerier
                            * one, and never a success this screen invented.
                            * deleteCompany reads the body off a refusal too,
                            * so a company that IS gone is never reported as
                            * a failure (audit F120). */
                          const out = await deleteCompany(client, workspaceId, deleteConfirm);
                          if (!out.deleted) {
                            setDeleteErr(out.error);
                            return;
                          }
                          if (out.note) {
                            setDeletedNote(out.note);
                            return;
                          }
                          signOut(client);
                        } catch (ex) {
                          setDeleteErr(ex.message);
                        } finally {
                          setDeleting(false);
                        }
                      }}
                    >
                      {deleting ? "Deleting…" : "Delete this company"}
                    </button>
                  </div>
                  {deleteErr && <p className="err">{deleteErr}</p>}
                  {deletedNote && (
                    <div className="settings-row">
                      <p>{deletedNote}</p>
                      <button type="button" className="btn btn-secondary" onClick={() => signOut(client)}>
                        Sign out
                      </button>
                    </div>
                  )}
                </div>
              )}
              {role === "member" && (
                <p style={{ marginTop: 18, color: "var(--muted)", fontSize: 13 }}>
                  Only the owner can delete this company.
                </p>
              )}
              {role === "unknown" && (
                <p style={{ marginTop: 18, color: "var(--muted)", fontSize: 13 }}>
                  {ownerUnread}
                </p>
              )}
            </>
          )}

          {tab === "profile" && (
            <>
              <h1>Profile</h1>
              <p className="pane-sub">Your account on SessionTwin.</p>
              <div className="settings-card">
                <div className="settings-row">
                  <div>
                    <h3>Email</h3>
                    <p>{email || "—"}</p>
                  </div>
                </div>
                <div className="settings-row">
                  <div>
                    <h3>Role</h3>
                    <p>{role === "owner" ? "Workspace owner" : role === "member" ? "Member" : UNKNOWN}</p>
                  </div>
                </div>
                <div className="settings-row">
                  <div>
                    <h3>Sign out</h3>
                    <p>End this session on this device</p>
                  </div>
                  {client && (
                    <button type="button" className="btn btn-secondary" onClick={() => signOut(client)}>
                      Sign out
                    </button>
                  )}
                </div>
              </div>

              {/* DELETE MY ACCOUNT (audit F123).
                *
                * `delete_account` landed with no caller, while the data map
                * called it the door — and deleting the company left the
                * sign-in account standing. The plane decides everything
                * (src/lib/account-deletion.js): the user types their address back;
                * while the user owns a company the plane names it under `next`
                * and the user types that name back, one company per call. The
                * screen signs out only when the plane says `account_deleted`. */}
              <div className="settings-card" style={{ marginTop: 18, borderColor: "var(--danger, #b4453a)" }}>
                <div className="settings-row">
                  <div>
                    <h3>Delete my account</h3>
                    <p>
                      Your sign-in account is deleted, and every company you own is deleted
                      with it, one at a time. It cannot be undone.
                    </p>
                  </div>
                </div>
                <div className="settings-row">
                  <div style={{ width: "100%" }}>
                    <label htmlFor="delete-account-confirm" style={{ display: "block", marginBottom: 6 }}>
                      Type your sign-in address to confirm
                    </label>
                    <input
                      id="delete-account-confirm"
                      type="email"
                      value={accountConfirm}
                      onChange={(e) => { setAccountConfirm(e.target.value); setAccountErr(""); }}
                      placeholder={email || ""}
                      autoComplete="off"
                      style={{ width: "100%", maxWidth: 360 }}
                    />
                    {accountNext && (
                      <>
                        <label htmlFor="delete-account-company" style={{ display: "block", margin: "12px 0 6px" }}>
                          Type <strong>{accountNext.name}</strong> to delete that company with your account
                        </label>
                        <input
                          id="delete-account-company"
                          type="text"
                          value={accountCompany}
                          onChange={(e) => { setAccountCompany(e.target.value); setAccountErr(""); }}
                          placeholder={accountNext.name}
                          autoComplete="off"
                          style={{ width: "100%", maxWidth: 360 }}
                        />
                      </>
                    )}
                  </div>
                </div>
                <div className="settings-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={!client || accountBusy || !accountConfirm || (accountNext && !accountCompany)}
                    onClick={async () => {
                      setAccountErr("");
                      setAccountBusy(true);
                      try {
                        const r = await deleteAccountStep(invoke, client, {
                          confirmAccount: accountConfirm,
                          next: accountNext,
                          confirmCompany: accountCompany,
                        });
                        if (r.deleted) {
                          signOut(client);
                          return;
                        }
                        if (r.next?.workspace_id !== accountNext?.workspace_id) setAccountCompany("");
                        setAccountNext(r.next);
                        setAccountErr(r.message);
                      } finally {
                        setAccountBusy(false);
                      }
                    }}
                  >
                    {accountBusy ? "Deleting…" : "Delete my account"}
                  </button>
                </div>
                {accountErr && <p className="err">{accountErr}</p>}
              </div>
            </>
          )}

          {tab === "connections" && (
            <>
              <h1>Connections</h1>
              <p className="pane-sub">Tools and environments this company can reach.</p>

              {/* FAILED, not empty. This card used to be silent — the guard
                * below is `health &&`, which is exactly as true for "the read
                * has not happened yet" as it is false for "it happened and
                * broke". A founder whose connection_health call failed saw no
                * card at all and no reason to think anything was wrong. */}
              {healthState === HEALTH_FAILED && (
                <div id="connections-health-failed" className="settings-card">
                  <div className="settings-row">
                    <div>
                      <h3>Could not check your connections</h3>
                      <p>
                        The last read of connection health failed. What is actually
                        connected is Unknown right now — not "nothing left to do".
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setHealthRetryTick((t) => t + 1)}
                    >
                      Retry
                    </button>
                  </div>
                </div>
              )}

              {health && isConnectionSetupIncomplete(health) && (
                <div id="connections-health" className="settings-card">
                  <div className="settings-row">
                    <div>
                      <h3>Setup incomplete</h3>
                      <p>
                        {connectionProgress(health).done}/{connectionProgress(health).total} connected
                        — finish the tools and environments below
                      </p>
                    </div>
                  </div>
                </div>
              )}

              <div className="settings-card">
                <div id="conn-git" className="settings-block">
                  <div className="block-title">Tools</div>
                  {(() => {
                    const gh = isSupabase
                      ? {
                        connected: false,
                        label: "Repository list only",
                        neutral: true,
                        detail: "No GitHub connection is kept. Sign-in with GitHub (onboarding) lists your repositories once, then the token is revoked — registered repos still work for machine missions.",
                      }
                      : githubConnectorStatus({
                        github_connected: Boolean(connections.length) || Boolean(health?.workspace?.github_connected),
                        github_login: connections[0]?.github_login || health?.workspace?.github_login,
                        repos_registered: repositories.length || health?.workspace?.repos_registered,
                        operator: health?.operator,
                      });
                    return (
                  <div className="settings-row" style={{ paddingLeft: 0, paddingRight: 0, border: 0 }}>
                    <div>
                      <h3>GitHub</h3>
                      <p>{gh.detail}</p>
                    </div>
                    <span className={`pill ${gh.connected ? "ok" : gh.neutral ? "" : "warn"}`}>
                      {gh.label}
                    </span>
                  </div>
                    );
                  })()}
                  {repositories.length > 0 && (
                    <ul className="list-clean">
                      {repositories.map((r) => (
                        <li key={r.id}>{r.full_name}{r.default_branch ? ` · ${r.default_branch}` : ""}</li>
                      ))}
                    </ul>
                  )}
                  {isOwner && isSupabase && (
                    <form
                      className="settings-form"
                      style={{ marginTop: 12 }}
                      onSubmit={async (e) => {
                        e.preventDefault();
                        await registerRepoByName({
                          client,
                          workspaceId,
                          send: () => invoke(client, "workspace", {
                            action: "register_repo",
                            workspace_id: workspaceId,
                            full_name: repoName.trim(),
                          }),
                          setGitErr, setGitOk, setRepoName, setRepositories,
                          refreshWorkspaceHealth, reloadAllHealth,
                        });
                      }}
                    >
                      <label htmlFor="repo-name-supabase">Register repo by name</label>
                      <input
                        id="repo-name-supabase"
                        placeholder="owner/name"
                        value={repoName}
                        onChange={(ev) => setRepoName(ev.target.value)}
                      />
                      <button className="btn btn-secondary" type="submit" disabled={!repoName.trim()}>
                        Register
                      </button>
                      <p className="page-sub" style={{ marginTop: 8, fontSize: 12 }}>
                        No GitHub connection is kept. This only stores owner/name for mission routing.
                      </p>
                    </form>
                  )}
                  {isOwner && !isSupabase && (
                    <>
                      <div className="settings-actions" style={{ marginTop: 12 }}>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={gitBusy}
                          onClick={async () => {
                            setGitErr(""); setGitOk(""); setGitBusy(true);
                            try {
                              sessionStorage.setItem("st_oauth_return", "/settings#git");
                              const res = await invoke(client, "github-oauth", {
                                action: "start",
                                workspace_id: workspaceId,
                                origin: window.location.origin,
                              });
                              if (res?.error) throw new Error(res.error);
                              if (!res?.auth_url) {
                                throw new Error("GitHub connect is not ready yet — try again in a moment");
                              }
                              window.location.href = res.auth_url;
                            } catch (ex) {
                              setGitErr(ex.message || "Could not open GitHub");
                              setGitBusy(false);
                            }
                          }}
                        >
                          {connections.length ? "Reconnect with GitHub" : "Connect with GitHub"}
                        </button>
                        {connections.length > 0 && (
                          <button
                            type="button"
                            className="btn btn-secondary"
                            disabled={gitBusy}
                            onClick={async () => {
                              setGitErr(""); setGitOk(""); setGitBusy(true);
                              try {
                                const res = await invoke(client, "workspace", {
                                  action: "list_github_repos",
                                  workspace_id: workspaceId,
                                });
                                if (res?.error) throw new Error(res.error);
                                const repos = res?.repos || [];
                                setGhRepos(repos);
                                const first = repos.find((r) => !r.registered) || repos[0];
                                if (first) {
                                  setPickedRepo(first.full_name);
                                  setRepoName(first.full_name);
                                }
                                setGitOk(repos.length
                                  ? `Loaded ${repos.length} repo(s)`
                                  : "No repos returned from GitHub");
                              } catch (ex) {
                                setGitErr(ex.message);
                              } finally {
                                setGitBusy(false);
                              }
                            }}
                          >
                            {gitBusy ? "Loading…" : "Load my repos"}
                          </button>
                        )}
                      </div>
                      {ghRepos.length > 0 && (
                        <div className="cwp-repos" style={{ marginTop: 12 }}>
                          {ghRepos.slice(0, 40).map((r) => (
                            <button
                              key={r.full_name}
                              type="button"
                              className={`cwp-repo${pickedRepo === r.full_name ? " selected" : ""}`}
                              onClick={() => {
                                setPickedRepo(r.full_name);
                                setRepoName(r.full_name);
                              }}
                            >
                              {r.full_name}
                              <small>
                                {r.registered ? "Registered" : r.private ? "Private" : "Public"}
                              </small>
                            </button>
                          ))}
                          <button
                            type="button"
                            className="btn btn-primary"
                            style={{ marginTop: 8 }}
                            disabled={gitBusy || !pickedRepo}
                            onClick={async () => {
                              if (!pickedRepo) return;
                              setGitBusy(true);
                              setGitErr(""); setGitOk("");
                              try {
                                const res = await invoke(client, "workspace", {
                                  action: "register_repo",
                                  workspace_id: workspaceId,
                                  full_name: pickedRepo,
                                });
                                if (res?.error) throw new Error(res.error);
                                setGitOk(`Registered ${res.repository?.full_name}.`);
                                setGhRepos((prev) => prev.map((r) => (
                                  r.full_name === pickedRepo ? { ...r, registered: true } : r
                                )));
                                const repoRes = await invoke(client, "workspace", {
                                  action: "list_repos",
                                  workspace_id: workspaceId,
                                });
                                setRepositories(repoRes?.repositories || []);
                                await refreshWorkspaceHealth(workspaceId);
                                await reloadAllHealth();
                              } catch (ex) {
                                setGitErr(ex.message);
                              } finally {
                                setGitBusy(false);
                              }
                            }}
                          >
                            Register selected repo
                          </button>
                        </div>
                      )}
                      <details style={{ marginTop: 16 }}>
                        <summary>Advanced</summary>
                        <form
                          className="settings-form"
                          style={{ marginTop: 12 }}
                          onSubmit={async (e) => {
                            e.preventDefault();
                            setGitErr(""); setGitOk("");
                            try {
                              const res = await invoke(client, "workspace", {
                                action: "register_repo",
                                workspace_id: workspaceId,
                                full_name: repoName.trim(),
                              });
                              if (res?.error) throw new Error(res.error);
                              setRepoName("");
                              setGitOk(`Registered ${res.repository?.full_name}.`);
                              const repoRes = await invoke(client, "workspace", {
                                action: "list_repos",
                                workspace_id: workspaceId,
                              });
                              setRepositories(repoRes?.repositories || []);
                              await refreshWorkspaceHealth(workspaceId);
                              await reloadAllHealth();
                            } catch (ex) {
                              setGitErr(ex.message);
                            }
                          }}
                        >
                          <label htmlFor="repo-name">Register by name</label>
                          <input
                            id="repo-name"
                            placeholder="acme/my-app"
                            value={repoName}
                            onChange={(ev) => setRepoName(ev.target.value)}
                          />
                          <button className="btn btn-secondary" type="submit" disabled={!repoName.trim()}>
                            Register
                          </button>
                        </form>
                        {devBypassEnabled() && (
                          <form
                            className="settings-form"
                            style={{ marginTop: 12 }}
                            onSubmit={async (e) => {
                              e.preventDefault();
                              setGitErr(""); setGitOk("");
                              try {
                                const res = await invoke(client, "workspace", {
                                  action: "connect_github",
                                  workspace_id: workspaceId,
                                  token: gitToken.trim(),
                                });
                                if (res?.error) throw new Error(res.error);
                                setGitToken("");
                                setGitOk(`Connected as ${res.connection?.github_login || "GitHub user"} (dev PAT).`);
                                const connRes = await invoke(client, "workspace", {
                                  action: "list_connections",
                                  workspace_id: workspaceId,
                                });
                                setConnections(connRes?.connections || []);
                                await refreshWorkspaceHealth(workspaceId);
                                await reloadAllHealth();
                              } catch (ex) {
                                setGitErr(ex.message);
                              }
                            }}
                          >
                            <label htmlFor="gh-token">Dev harness PAT</label>
                            <input
                              id="gh-token"
                              type="password"
                              placeholder="ghp_…"
                              value={gitToken}
                              onChange={(ev) => setGitToken(ev.target.value)}
                              autoComplete="off"
                            />
                            <div className="settings-actions">
                              <button className="btn btn-secondary" type="submit" disabled={!gitToken.trim()}>
                                Connect with PAT
                              </button>
                            </div>
                          </form>
                        )}
                      </details>
                    </>
                  )}
                  {gitErr && <p className="err">{gitErr}</p>}
                  {gitOk && <p className="ok-msg">{gitOk}</p>}
                </div>

                <div id="conn-mail" className="settings-block">
                  <div className="settings-row" style={{ paddingLeft: 0, paddingRight: 0, border: 0 }}>
                    <div>
                      <h3>Gmail</h3>
                      <p>
                        {isSupabase
                          ? "Connecting a mailbox is not available yet — Customer Ops stays Not staffed."
                          : (mailConnections[0]?.gmail_address || "Customer Ops mail sync")}
                      </p>
                    </div>
                    <span className={`pill ${isSupabase ? "warn" : mailConnections.length ? "ok" : "warn"}`}>
                      {isSupabase ? "Not available yet" : mailConnections.length ? "Connected" : "Not connected"}
                    </span>
                  </div>
                  {isOwner && !isSupabase && (
                    <div className="settings-actions" style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={mailBusy}
                        onClick={async () => {
                          setMailErr(""); setMailOk(""); setMailBusy(true);
                          try {
                            const res = await invoke(client, "gmail-oauth", {
                              action: "start",
                              workspace_id: workspaceId,
                              origin: window.location.origin,
                            });
                            if (res?.error) throw new Error(res.error);
                            if (!res?.auth_url) throw new Error("No authorization URL returned");
                            window.location.href = res.auth_url;
                          } catch (ex) {
                            setMailErr(ex.message);
                            setMailBusy(false);
                          }
                        }}
                      >
                        {mailConnections.length ? "Reconnect with Google" : "Connect with Google"}
                      </button>
                      {mailConnections.length > 0 && (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={async () => {
                            if (!confirm("Revoke Gmail access?")) return;
                            setMailErr(""); setMailOk("");
                            try {
                              const res = await invoke(client, "workspace", {
                                action: "revoke_mail_connection",
                                workspace_id: workspaceId,
                                connection_id: mailConnections[0].id,
                              });
                              if (res?.error) throw new Error(res.error);
                              setMailConnections([]);
                              setMailOk("Disconnected.");
                              await refreshWorkspaceHealth(workspaceId);
                              await reloadAllHealth();
                            } catch (ex) {
                              setMailErr(ex.message);
                            }
                          }}
                        >
                          Revoke
                        </button>
                      )}
                    </div>
                  )}
                  {/* Dev harness only, and only on the plane that serves
                      `connect_gmail`. Without the platform half this form 400s
                      against Supabase with `unknown action` — a dev-only door
                      is still a door that should not lie. */}
                  {import.meta.env.DEV && isOwner && !isSupabase && (
                    <form
                      className="settings-form"
                      style={{ marginTop: 12 }}
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setMailErr(""); setMailOk("");
                        try {
                          const res = await invoke(client, "workspace", {
                            action: "connect_gmail",
                            workspace_id: workspaceId,
                            refresh_token: gmailToken.trim() || "dev_gmail_refresh",
                          });
                          if (res?.error) throw new Error(res.error);
                          setGmailToken("");
                          setMailOk(res.hint || "Connected.");
                          const mailRes = await invoke(client, "workspace", {
                            action: "list_mail_connections",
                            workspace_id: workspaceId,
                          });
                          setMailConnections(mailRes?.connections || []);
                          await refreshWorkspaceHealth(workspaceId);
                          await reloadAllHealth();
                        } catch (ex) {
                          setMailErr(ex.message);
                        }
                      }}
                    >
                      <label htmlFor="gmail-token">Dev token</label>
                      <input
                        id="gmail-token"
                        type="password"
                        placeholder="dev_gmail_refresh"
                        value={gmailToken}
                        onChange={(ev) => setGmailToken(ev.target.value)}
                        autoComplete="off"
                      />
                      <button className="btn btn-secondary" type="submit">Connect (dev)</button>
                    </form>
                  )}
                  {mailErr && <p className="err">{mailErr}</p>}
                  {mailOk && <p className="ok-msg">{mailOk}</p>}
                </div>

                <div id="conn-tools" className="settings-block">
                  <div className="block-title">Local tools (BYOK)</div>
                  <MachineToolConnectors
                    health={health}
                    onRefresh={() => refreshConnectionStatus(refreshWorkspaceHealth, reloadAllHealth, workspaceId)}
                  />
                </div>
              </div>

              <div className="settings-card">
                <div id="conn-cli" className="settings-block">
                  <div className="block-title">Environments</div>
                  <div className="settings-row" style={{ paddingLeft: 0, paddingRight: 0, border: 0 }}>
                    <div>
                      <h3>This machine</h3>
                      <p>
                        {companyMacState(health).detail}
                      </p>
                    </div>
                    <span className={`pill ${companyMacState(health).pill}`}>
                      {companyMacState(health).label}
                    </span>
                  </div>
                  <div className="settings-actions" style={{ marginTop: 10 }}>
                    <Link className="btn btn-secondary" to="/onboarding/setup">
                      Connect this machine
                    </Link>
                  </div>
                  {cliCmd && <pre className="cmd-box">{cliCmd}</pre>}
                  {/* MINTING AND REVOKING ARE NOT THE SAME PERMISSION.
                      They used to share one `canMintCliToken` branch, so on the
                      Supabase plane — where minting is deliberately absent and
                      the gate is false — Revoke was hidden too. The founder
                      could pair a Mac and had no door to un-pair it. Minting
                      stays platform-gated; cutting a live credential is offered
                      wherever one exists. */}
                  {isOwner && canMintCliToken(client?.platform || ws?.platform) && (
                    <div className="settings-actions" style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => mintClassicLink({
                          client,
                          workspaceId,
                          send: () => invoke(client, "workspace", {
                            action: "create_cli_token",
                            workspace_id: workspaceId,
                          }),
                          setCliErr, setCliOk, setCliCmd, setWs,
                          refreshWorkspaceHealth, reloadAllHealth,
                        })}
                      >
                        {cliLinked ? "Rotate classic link" : "Classic link (Terminal)"}
                      </button>
                    </div>
                  )}
                  {(!isOwner || !canMintCliToken(client?.platform || ws?.platform)) && (
                    <p style={{ marginTop: 10, color: "var(--muted)", fontSize: 13 }}>
                      {role === "unknown"
                        ? ownerUnread
                        : !isOwner
                        ? "Only the owner can approve a classic connection."
                        : "Connect this machine from setup."}
                    </p>
                  )}
                  {isOwner && cliLinked && (
                    <div className="settings-actions" style={{ marginTop: 10 }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={async () => {
                          if (!confirm("Revoke this machine's credential? Work already leased keeps running until it ends.")) return;
                          await revokeThisMac({
                            client,
                            workspaceId,
                            send: () => invoke(client, "workspace", {
                              action: "revoke_cli_token",
                              workspace_id: workspaceId,
                            }),
                            setCliErr, setCliOk, setCliCmd, setWs,
                            refreshWorkspaceHealth, reloadAllHealth,
                          });
                        }}
                      >
                        Revoke this machine
                      </button>
                    </div>
                  )}
                  {cliErr && <p className="err">{cliErr}</p>}
                  {cliOk && <p className="ok-msg">{cliOk}</p>}
                </div>
              </div>
            </>
          )}

          {tab === "plan" && (
            <>
              <h1>Plan</h1>
              <p className="pane-sub">
                Billing for this workspace. The plan meter counts{" "}
                <strong>runs when they start</strong> — not verified hours,
                and never from wall-clock or mission status alone.
              </p>
              <div className="settings-card">
                <div className="settings-row">
                  <div>
                    {/* §38: until billing answers there is no plan and no
                        limit. "Free · 3 runs" before the API replies is a
                        claim about the founder's account that nobody checked. */}
                    <h3>{planHeading(billing)}</h3>
                    <p>{planSummary(billing)}</p>
                    <p style={{ marginTop: 8, color: "var(--muted)", fontSize: 13 }}>
                      Honest pricing unit: a started run is a gate, not a grade.
                      Verified hours appear only when the verifier's recorded
                      verdict and a snapshot of the run both say so — never from
                      timestamps or status columns. The verifier runs the
                      project's own tests on the computer that ran the work, so
                      it is only as honest as those tests.
                      We do not bill verified hours today.
                      {billing?.plan === "pro"
                        ? " Flat Pro is a seat, not an hours invoice."
                        : ""}
                    </p>
                    {stripeConfigured(billing) ? (
                      planCheckoutNote(billing) && (
                        <p style={{ marginTop: 8, color: "var(--muted)", fontSize: 13 }}>
                          {planCheckoutNote(billing)}
                        </p>
                      )
                    ) : billing && (
                      <p style={{ marginTop: 8, color: "var(--muted)", fontSize: 13 }}>
                        Stripe Checkout is not configured. This screen does not
                        invent a connected billing provider.
                      </p>
                    )}
                  </div>
                  {billing && (
                    <span className={`pill ${stripeConfigured(billing) ? "ok" : "warn"}`}>
                      {stripeStatusLabel(billing)}
                    </span>
                  )}
                </div>
                {/* THE CHECKOUT RULE — for whoever maintains this page, never
                  * printed to the customer. Subscribe charges the live
                  * `price_label` billing reports, never a competing
                  * design-partner experiment number typed into this page:
                  * suggested experiment pricing is founder-led and is not the
                  * Stripe amount. Paying users (D5.3) stay BLOCKED-ON-FOUNDER,
                  * and this screen invents no customer count. */}
                {mayRenderCheckoutCta(billing, isOwner) && (
                  <div className="settings-block">
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={checkoutBusy}
                      onClick={async () => {
                        setCheckoutBusy(true); setBillingErr("");
                        try {
                          const res = await invoke(client, "billing", {
                            action: "create_checkout",
                            workspace_id: workspaceId,
                          });
                          const outcome = interpretCheckoutResponse(res);
                          if (!outcome.ok) throw new Error(outcome.error);
                          location.href = outcome.checkout_url;
                        } catch (ex) {
                          setBillingErr(ex.message);
                          setCheckoutBusy(false);
                        }
                      }}
                    >
                      {checkoutBusy ? "Opening…" : `Subscribe · ${billing.price_label}`}
                    </button>
                    <p className="settings-renewal" style={{ marginTop: 8, color: "var(--muted)", fontSize: 13 }}>
                      {renewalNote(billing, isOwner)}
                    </p>
                  </div>
                )}
                {mayRenderStripePortal(billing, isOwner) && (
                  <div className="settings-block">
                    <a className="btn btn-secondary" href={billing.portal_url}>Manage subscription</a>
                  </div>
                )}
                {/* NOT gated on Stripe, deliberately. `_shared/stripe-checkout.ts:753-757`
                  * states the rule in words: activate_pro "is deliberately NOT gated on
                  * Stripe readiness ... conflating the two is how a missing Stripe key
                  * would silently disable a working license." This line was that exact
                  * conflation, measured 2026-09-04, and it mattered: with no payment
                  * processor configured, the HMAC license key is the ONLY route to Pro,
                  * and hiding it made Pro unreachable for the very first user.
                  *
                  * If LICENSE_SIGNING_SECRET is absent the server answers 501 "license
                  * activation is not configured" and the form shows it. A visible form
                  * that reports why it cannot run beats a form that is not there. */}
                {mayRenderLicenseActivation(billing, isOwner) && (
                  <div className="settings-block">
                    <form
                      className="settings-form"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setBillingErr("");
                        try {
                          const res = await invoke(client, "billing", {
                            action: "activate_pro",
                            workspace_id: workspaceId,
                            license_key: licenseKey.trim(),
                          });
                          if (res?.error) throw new Error(res.error);
                          if (res?.ok === false) throw new Error(res.error || "Activate failed");
                          location.reload();
                        } catch (ex) {
                          setBillingErr(ex.message);
                        }
                      }}
                    >
                      <label htmlFor="key">License key</label>
                      <input
                        id="key"
                        placeholder="morn2_…"
                        value={licenseKey}
                        onChange={(ev) => setLicenseKey(ev.target.value)}
                      />
                      <button className="btn btn-primary" type="submit">Activate Pro</button>
                    </form>
                  </div>
                )}
                {billingErr && <div className="settings-block"><p className="err">{billingErr}</p></div>}
              </div>
            </>
          )}

          {tab === "team" && (
            <>
              <h1>Team</h1>
              <p className="pane-sub">People who can access this workspace.</p>
              <div className="settings-card">
                <div className="settings-block">
                  <form
                    className="settings-form"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!isOwner) return;
                      setInviteErr(""); setInviteOk("");
                      try {
                        const res = await invoke(client, "workspace", {
                          action: "invite",
                          workspace_id: workspaceId,
                          email: inviteEmail.trim(),
                        });
                        if (res?.error) throw new Error(res.error);
                        /* The server's own sentence. Whether an invite email
                           actually left is Auth's answer, not this page's — so
                           the note is repeated rather than replaced with
                           "Added." over an email that never sent. */
                        setInviteOk(res?.note || "Added.");
                        setInviteEmail("");
                        const got = await invoke(client, "workspace", { action: "get", workspace_id: workspaceId });
                        setWs(got?.workspace);
                      } catch (ex) {
                        setInviteErr(ex.message);
                      }
                    }}
                  >
                    <label htmlFor="email">Add by email</label>
                    <input
                      id="email"
                      type="email"
                      required
                      placeholder="colleague@company.com"
                      value={inviteEmail}
                      onChange={(ev) => setInviteEmail(ev.target.value)}
                      disabled={!isOwner}
                    />
                    <button className="btn btn-primary" type="submit" disabled={!isOwner}>
                      Add teammate
                    </button>
                  </form>
                  <p style={{ marginTop: 8, color: "var(--muted)", fontSize: 13 }}>
                    Invite a teammate to see the company's work. Only the owner hires, starts work and answers Needs You.
                    A person belongs to one company here: an address that already belongs to another company
                    is not added to this one. Any other address is added to this team and admitted to
                    invite-only registration — they sign in with that email and land in this workspace.
                    Public signup is closed, so Supabase Auth emails an invite when they have no account yet.
                    Whether an address already had an account, or already belongs to another company, is not
                    said in the reply — that would tell you about people in another company — so the line
                    below says only whether the invite went through.
                  </p>
                  {role === "member" && (
                    <p style={{ marginTop: 8, color: "var(--muted)", fontSize: 13 }}>
                      Only the owner can invite.
                    </p>
                  )}
                  {role === "unknown" && (
                    <p style={{ marginTop: 8, color: "var(--muted)", fontSize: 13 }}>
                      {ownerUnread}
                    </p>
                  )}
                  {inviteErr && <p className="err">{inviteErr}</p>}
                  {inviteOk && <p className="ok-msg">{inviteOk}</p>}
                </div>
                {signupAdmin && (
                  <div className="settings-block">
                    <div className="block-title">Signup allowlist</div>
                    <p style={{ color: "var(--muted)", fontSize: 13, marginBottom: 12 }}>
                      Grant app registration without adding someone to this team (they can create their own company).
                    </p>
                    <form
                      className="settings-form"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setSignupErr(""); setSignupOk("");
                        try {
                          const onSb = client?.platform === "supabase";
                          const res = onSb
                            ? await invoke(client, "workspace", {
                              action: "invite_signup",
                              email: signupEmail.trim(),
                            })
                            : await invoke(client, "auth-link", {
                              action: "allow_signup",
                              email: signupEmail.trim(),
                            });
                          if (res?.error) throw new Error(res.error);
                          setSignupOk(`Allowed ${signupEmail.trim().toLowerCase()}`);
                          setSignupEmail("");
                          const inv = onSb
                            ? await invoke(client, "workspace", { action: "list_signup_invites" })
                            : await invoke(client, "auth-link", { action: "list_signup_invites" });
                          setSignupInvites(inv?.invites || []);
                        } catch (ex) {
                          setSignupErr(ex.message);
                        }
                      }}
                    >
                      <label htmlFor="signup-email">Allow email</label>
                      <input
                        id="signup-email"
                        type="email"
                        required
                        placeholder="founder@other.co"
                        value={signupEmail}
                        onChange={(ev) => setSignupEmail(ev.target.value)}
                      />
                      <button className="btn btn-primary" type="submit">Allow signup</button>
                    </form>
                    {signupErr && <p className="err">{signupErr}</p>}
                    {signupOk && <p className="ok-msg">{signupOk}</p>}
                    <ul className="list-clean" style={{ marginTop: 12 }}>
                      {signupInvites.map((row) => (
                        <li key={row.id || row.email} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          <span>{row.email}{row.consumed_at ? " · used" : ""}</span>
                          <button
                            type="button"
                            className="btn"
                            style={{ fontSize: 12, padding: "2px 8px" }}
                            onClick={async () => {
                              setSignupErr("");
                              try {
                                const onSb = client?.platform === "supabase";
                                if (onSb) {
                                  await invoke(client, "workspace", {
                                    action: "revoke_signup_invite",
                                    email: row.email,
                                  });
                                  const inv = await invoke(client, "workspace", {
                                    action: "list_signup_invites",
                                  });
                                  setSignupInvites(inv?.invites || []);
                                } else {
                                  await invoke(client, "auth-link", {
                                    action: "revoke_signup",
                                    email: row.email,
                                  });
                                  const inv = await invoke(client, "auth-link", {
                                    action: "list_signup_invites",
                                  });
                                  setSignupInvites(inv?.invites || []);
                                }
                              } catch (ex) {
                                setSignupErr(ex.message);
                              }
                            }}
                          >
                            Revoke
                          </button>
                        </li>
                      ))}
                      {!signupInvites.length && (
                        <li style={{ color: "var(--muted)", fontSize: 13 }}>No open signup invites.</li>
                      )}
                    </ul>
                  </div>
                )}
                <div className="settings-block">
                  <div className="block-title">Members</div>
                  <p style={{ color: "var(--muted)", fontSize: 13, margin: "0 0 8px" }}>
                    Removing a member takes effect at once for live company checks.
                    The copies of that membership kept on individual rows (missions,
                    agents, approvals, …) catch up afterwards, not instantly — there
                    is no promise of instant removal on those rows.
                  </p>
                  <details className="what-this-proves" data-what-this-proves="members">
                    <summary>What this proves</summary>
                    <p style={{ color: "var(--muted)", fontSize: 13, margin: "8px 0" }}>
                      Row-level access copies heal eventually — the store is
                      last-write-wins (Base44), not an immediate-revoke store.
                      Label: revoke=<code>eventual</code> (D4.3).
                    </p>
                  </details>
                  {/* Keyed by company: a removal pending or reported for
                    * one company is not news about the next. */}
                  <TeamMembers
                    key={workspaceId || ""}
                    ws={ws}
                    isOwner={isOwner}
                    client={client}
                    workspaceId={workspaceId}
                    onTeamChanged={setWs}
                  />
                </div>
              </div>

              {/* WORKERS — the owner's private pulse (`worker_pulse`). Every
                * line comes from `workerPulseLines`: a field the plane did not
                * measure reads Unknown, never 0 and never "healthy". */}
              {isSupabase && (
                <>
                  <div className="settings-card" style={{ marginTop: 18 }} data-worker-pulse>
                    <div className="settings-block">
                      <div className="block-title">Workers</div>
                      <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>
                        The machines working for this company, as the plane last heard from them.
                      </p>
                    </div>
                    {role === "unknown" ? (
                      <div className="settings-block">
                        <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>
                          Unknown — this company has not been read yet.
                        </p>
                      </div>
                    ) : role === "member" ? (
                      <div className="settings-block">
                        <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>
                          Only the owner can see the workers and their credentials.
                        </p>
                      </div>
                    ) : (
                      <>
                        {pulseLines.warning && (
                          <div className="settings-row">
                            <div>
                              <span className="pill warn">Credential</span>
                              <p style={{ marginTop: 6 }} data-worker-warning>{pulseLines.warning}</p>
                            </div>
                          </div>
                        )}
                        <div className="settings-row">
                          <div>
                            <h3>Last heartbeat</h3>
                            <p>{pulseLines.heartbeat}</p>
                          </div>
                        </div>
                        <div className="settings-row">
                          <div>
                            <h3>Live workers</h3>
                            <p>{pulseLines.liveWorkers}</p>
                          </div>
                        </div>
                        <div className="settings-row">
                          <div>
                            <h3>Credential expiry</h3>
                            <p>{pulseLines.expiry}</p>
                          </div>
                        </div>
                        <div className="settings-row">
                          <div>
                            <h3>Linked machine</h3>
                            <p>{pulseLines.macCredential}</p>
                          </div>
                        </div>
                        <div className="settings-block">
                          {pulse && pulse.ok !== true && (
                            <p className="err" data-worker-refusal>{pulse.error}</p>
                          )}
                          <p style={{ color: "var(--muted)", fontSize: 13, margin: "0 0 8px" }} data-relink-is-not-renewal>
                            {RELINK_IS_NOT_RENEWAL}
                          </p>
                          <button
                            type="button"
                            className="btn"
                            disabled={pulseBusy}
                            onClick={() => setPulseTick((n) => n + 1)}
                          >
                            {pulseBusy ? "Reading…" : "Read again"}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

/**
 * SETTINGS → TEAM → MEMBERS: the list, and the owner's Remove.
 *
 * Its own component so a test can drive the click path on the REAL source
 * (test/settings-shows-the-team-and-its-workers.test.js mounts it): pressing
 * Remove only asks; the plane is called from "Yes, remove" and nowhere else;
 * a refusal is drawn as the plane's own sentence. Rows and who may remove
 * whom come from `teamRows` — the owner's own row and a member's view offer
 * no Remove, because the plane would refuse both.
 *
 * It sits BELOW the page on purpose: two suites (settings-stripe-honesty,
 * a-missing-card-processor-…) slice the pure billing predicates out of the
 * region that ends at `export default function Settings` and evaluate it as
 * plain JS, so no JSX may live above that line.
 */
export function TeamMembers({ ws, isOwner, client, workspaceId, onTeamChanged }) {
  const [removeTarget, setRemoveTarget] = useState("");
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeErr, setRemoveErr] = useState("");
  const [removeDo, setRemoveDo] = useState("");
  const [removeOk, setRemoveOk] = useState("");
  /* One request at a time. `disabled={removeBusy}` only takes effect once
   * React has drawn it; a second click on "Yes, remove" that lands before that
   * draw (a double-click) would otherwise send a second remove_member. The ref
   * is read and set synchronously inside the handler, so the second click sees
   * the first one in flight whatever the screen shows. */
  const removeInFlight = useRef(false);
  const role = viewerRole(ws, isOwner);

  const clearOutcome = () => { setRemoveErr(""); setRemoveDo(""); setRemoveOk(""); };

  async function confirmRemoval(email) {
    if (removeInFlight.current) return;
    removeInFlight.current = true;
    setRemoveBusy(true);
    clearOutcome();
    try {
      const res = await removeMember(client, workspaceId, email);
      if (!res.removed) {
        setRemoveErr(res.error);
        setRemoveDo(res.do || "");
        return;
      }
      setRemoveOk(res.note || "");
      setRemoveTarget("");
      /* The plane answers with the team as it now is; that list, on this
       * company, is what is drawn. Only when it did not send one is the
       * company re-read — and an answer about a different company is not
       * taken for this one. */
      if (Array.isArray(res.members)) {
        onTeamChanged?.({ ...ws, member_emails: res.members });
      } else {
        const got = await invoke(client, "workspace", { action: "get", workspace_id: workspaceId });
        if (got?.workspace && (!got.workspace.id || got.workspace.id === workspaceId)) onTeamChanged?.(got.workspace);
      }
    } catch (ex) {
      setRemoveErr(ex?.message || "nobody was removed, and the plane did not say why");
    } finally {
      removeInFlight.current = false;
      setRemoveBusy(false);
    }
  }

  return (
    <>
      <ul className="list-clean" data-team-members>
        {teamRows(ws, isOwner).map((row) => (
          <li key={row.email} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span>{row.email}{row.isOwner ? " · owner" : ""}</span>
            {/* Pressing Remove only ASKS. Nothing is sent from here. */}
            {row.canRemove && removeTarget !== row.email && (
              <button
                type="button"
                className="btn"
                style={{ fontSize: 12, padding: "2px 8px" }}
                disabled={removeBusy}
                data-remove-ask={row.email}
                onClick={() => {
                  setRemoveTarget(row.email);
                  clearOutcome();
                }}
              >
                Remove
              </button>
            )}
            {row.canRemove && removeTarget === row.email && (
              <span style={{ display: "inline-flex", gap: 8, alignItems: "center", flexWrap: "wrap" }} data-remove-confirm>
                <span>{removeConfirmQuestion(row.email)}</span>
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 12, padding: "2px 8px", color: "var(--danger)" }}
                  disabled={removeBusy}
                  data-remove-yes={row.email}
                  onClick={() => confirmRemoval(row.email)}
                >
                  Yes, remove
                </button>
                <button
                  type="button"
                  className="btn"
                  style={{ fontSize: 12, padding: "2px 8px" }}
                  disabled={removeBusy}
                  data-remove-cancel={row.email}
                  onClick={() => { setRemoveTarget(""); clearOutcome(); }}
                >
                  Cancel
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {removeErr && <p className="err" data-remove-refusal>{removeErr}</p>}
      {removeDo && <p className="err" data-remove-do>{removeDo}</p>}
      {removeOk && <p className="ok-msg">{removeOk}</p>}
      {role === "member" && (
        <p style={{ marginTop: 8, color: "var(--muted)", fontSize: 13 }}>
          Only the owner can remove a teammate.
        </p>
      )}
    </>
  );
}

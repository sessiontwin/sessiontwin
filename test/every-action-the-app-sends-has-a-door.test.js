/**
 * EVERY ACTION THE APP SENDS HAS A DOOR.
 *
 * The React app talks to the control plane through exactly one shape:
 *
 *     invoke(client, "<edge function>", { action: "<name>", … })
 *
 * and every edge function ends with `unknown action: <name>` → 400. So a
 * one-word mismatch between the string a button sends and the string a handler
 * compares is invisible to the type checker, invisible to every unit test that
 * mocks `invoke`, invisible to a green build — and completely fatal to the
 * founder pressing the button. It is not hypothetical: `invite` (Settings →
 * Team, "Add teammate") had sent an action this plane never served since the
 * page was written, and `revoke_cli_token` gave the Revoke button nothing to
 * talk to, so a paired Mac could never be un-paired.
 *
 * This test does the diff mechanically, in both directions:
 *
 *   1. every `action:` string sent from `src/` reaches a `action === "…"` in
 *      `supabase/functions/<name>/index.ts`;
 *   2. every named edge function actually exists as a deployment.
 *
 * ALLOWLIST. Some call sites are deliberately not served by this plane. Each
 * one is listed below WITH A KIND, and the kind is itself checked — an entry
 * cannot be a shrug. The three kinds are:
 *
 *   · `other_plane`   — the Base44 edge function serves it, and the calling
 *                       file carries a platform discriminator so the call is
 *                       never made here. BOTH halves are verified: the Base44
 *                       handler must exist, and the file must contain a gate.
 *   · `unrouted`      — the calling file is a labelled archive surface that
 *                       `src/App.jsx` does not mount. Verified against App.jsx,
 *                       so remounting the page fails this test.
 *   · `link_landing`  — a page entered only by following a link the OTHER plane
 *                       mints, and inert without the query parameter that link
 *                       carries. The required parameter is named and verified.
 *
 * An allowlist entry that this plane HAS started serving fails too: a stale
 * exemption is how the class comes back.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/* ── the allowlist ──────────────────────────────────────────────────────── */

const ALLOWED = {
  /* Base44 magic-link sign-in. `src/pages/Login.jsx` branches on
   * `platform === "supabase"` and uses Supabase Auth (`requestMagicLink`,
   * `signupStatus`) instead; these lines are the other half of that branch. */
  "auth-link:request": { kind: "other_plane" },
  "auth-link:signup_status": { kind: "other_plane" },
  /* Base44 signup allowlist. Settings → Team picks `invite_signup` /
   * `revoke_signup_invite` / `list_signup_invites` on `workspace` when
   * `client.platform === "supabase"`; these are the Base44 arm of the same
   * `onSb ? … : …` expressions. */
  "auth-link:allow_signup": { kind: "other_plane" },
  "auth-link:revoke_signup": { kind: "other_plane" },
  "auth-link:list_signup_invites": { kind: "other_plane" },
  /* `auth-link:consume` was allowlisted here as /magic's link landing. /magic
   * no longer sends it (SEC-39, 2026-11-15): no live plane serves it, so the
   * page says so and calls nothing. The exemption is gone with the call. */

  /* OAuth is not deployed on this plane at all (`supabase/functions` has no
   * github-oauth / gmail-oauth). `start` is offered only where it can finish —
   * Settings and OnboardingSetup both gate on `isSupabase` and show the
   * register-by-name door instead. `callback` is the provider's redirect
   * target and is inert without the `code` GitHub/Google puts in the URL,
   * which cannot exist unless a `start` on the same plane succeeded. */
  "github-oauth:start": { kind: "other_plane" },
  "gmail-oauth:start": { kind: "other_plane" },
  "github-oauth:callback": { kind: "link_landing", requires: "code" },
  "gmail-oauth:callback": { kind: "link_landing", requires: "code" },

  /* Base44 GitHub/Gmail credential writes behind the same platform gates as
   * the OAuth flows above (`connect_github` also has a dev-harness PAT form,
   * `connect_gmail` a DEV-only one — both now carry `!isSupabase` too). */
  "workspace:connect_github": { kind: "other_plane" },
  "workspace:connect_gmail": { kind: "other_plane" },
  "workspace:list_mail_connections": { kind: "other_plane" },
  "workspace:revoke_mail_connection": { kind: "other_plane" },

  /* Minting a raw CLI token in a browser. Deliberately absent from this plane
   * — `complete_device_pair` is the single minting door and hands the token to
   * the local companion, never to a page. `canMintCliToken()` is the gate, and
   * `supabase/functions/workspace/index.ts` carries the full reasoning. */
  "workspace:create_cli_token": { kind: "other_plane" },

  /* Both exist on Base44 and cannot be ported without inventing what they
   * report on: there is no signed ledger (identities, checkpoints, Merkle
   * root) and no `founder_priorities` column on this plane. `planeRefusal()`
   * in src/lib/os-api.js refuses at the door with the reason and the way out,
   * so neither string is ever put on the wire here. */
  "workspace:export_evidence": { kind: "other_plane" },
  "workspace:set_founder_priorities": { kind: "other_plane" },

  /* A second company. The plane resolves a browser session to a workspace by
   * email and refuses any other `workspace_id`, so a created second company
   * would be unreachable. `src/pages/Onboarding.jsx` refuses before sending
   * and names the way out rather than serving a company nobody can open. */
  "workspace:create": { kind: "other_plane" },

  /* `src/pages/Dashboard.jsx` is a labelled FICTION archive: App.jsx routes
   * /dashboard to LegacyToOs and never imports the page. Same for
   * `src/pages/Runtime.jsx` and its create_cli_token call. */
  "workspace:missions": { kind: "unrouted" },
};

/** Tokens that count as "this file knows which plane it is talking to". */
const PLATFORM_GATE =
  /platform\s*[!=]==\s*"supabase"|isSupabase|canMintCliToken|planeRefusal|NOT_ON_SUPABASE_PLANE/;

/* ── what the app sends ─────────────────────────────────────────────────── */

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(js|jsx)$/.test(entry)) out.push(p);
  }
  return out;
}

/** The `{ … }` literal starting at `openIdx`, brace-balanced. */
function objectLiteralAt(src, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(openIdx, i + 1);
    }
  }
  return src.slice(openIdx);
}

const INVOKE = /invoke\(\s*[^,()]*(?:\([^()]*\))?[^,()]*,\s*"([A-Za-z0-9_-]+)"\s*,\s*\{/g;

export function clientActionCalls(rootDir = ROOT) {
  const calls = [];
  for (const file of walk(join(rootDir, "src"))) {
    const src = readFileSync(file, "utf8");
    const rel = relative(rootDir, file).split("\\").join("/");
    INVOKE.lastIndex = 0;
    let m;
    while ((m = INVOKE.exec(src))) {
      const literal = objectLiteralAt(src, INVOKE.lastIndex - 1);
      const action = literal.match(/(?:^|[{,\s])action:\s*"([A-Za-z0-9_]+)"/);
      calls.push({
        fn: m[1],
        action: action ? action[1] : null,
        file: rel,
        line: src.slice(0, m.index).split("\n").length,
      });
    }
  }
  return calls;
}

/* ── what the plane serves ──────────────────────────────────────────────── */

function servedActions(baseRel) {
  const base = join(ROOT, baseRel);
  const out = new Map();
  for (const dir of readdirSync(base)) {
    if (dir.startsWith("_") || dir.startsWith(".")) continue;
    const entry = ["index.ts", "entry.js"]
      .map((f) => join(base, dir, f))
      .find((f) => existsSync(f));
    if (!entry) continue;
    const src = readFileSync(entry, "utf8");
    const actions = new Set();
    for (const m of src.matchAll(/action\s*===\s*"([A-Za-z0-9_]+)"/g)) actions.add(m[1]);
    out.set(dir, actions);
  }
  return out;
}

const SUPABASE = servedActions("supabase/functions");
const BASE44 = servedActions("base44/functions");
const CALLS = clientActionCalls();
const APP = read("src/App.jsx");

/** Every call site that is not served by the Supabase plane. */
function danglingCalls(calls = CALLS, served = SUPABASE) {
  return calls.filter((c) => {
    if (!c.action) return false; // functions with no action vocabulary (answer)
    const fn = served.get(c.fn);
    return !fn || !fn.has(c.action);
  });
}

/**
 * A page App.jsx never mounts cannot be pressed, whatever it sends. Checked
 * against the router rather than a comment, so remounting the page brings the
 * call site back under the full rule.
 */
function isUnroutedArchive(file) {
  const page = file.split("/").pop().replace(/\.jsx?$/, "");
  if (new RegExp(`import\\s+${page}\\s`).test(APP)) return false;
  return /FICTION/.test(read(file));
}

/**
 * @returns {string|null} why this dangling call site is a defect, or null if
 *   the allowlist explains it AND the explanation checks out.
 */
function explainSite(site) {
  const key = `${site.fn}:${site.action}`;
  const entry = ALLOWED[key];
  if (!entry) return "no handler on this plane and no allowlist entry";
  // An unmounted archive surface is exempt under every kind: nothing can press
  // it. `workspace:create_cli_token` is sent from two gated live pages AND from
  // src/pages/Runtime.jsx, which is exactly this case.
  if (isUnroutedArchive(site.file)) return null;
  if (entry.kind === "unrouted") {
    return "allowlisted as `unrouted`, but App.jsx mounts this page (or it no longer declares FICTION)";
  }
  if (entry.kind === "other_plane") {
    return PLATFORM_GATE.test(read(site.file))
      ? null
      : "allowlisted as `other_plane`, but this file has no platform gate — it is a live dead button";
  }
  if (entry.kind === "link_landing") {
    return new RegExp(`params\\.get\\("${entry.requires}"\\)`).test(read(site.file))
      ? null
      : `allowlisted as \`link_landing\` on ?${entry.requires}, which this file never reads`;
  }
  return `unknown allowlist kind "${entry.kind}"`;
}

/* ── the guard ──────────────────────────────────────────────────────────── */

describe("every action the app sends has a door", () => {
  it("the extractor actually reads this codebase (it is the whole test)", () => {
    assert.ok(CALLS.length >= 100, `only ${CALLS.length} invoke() calls found — extractor broke`);
    assert.ok(SUPABASE.get("workspace")?.size > 30, "workspace actions not parsed");
    assert.ok(
      CALLS.some((c) => c.fn === "workspace" && c.action === "invite"),
      "Settings → Team invite call not seen",
    );
  });

  it("no action reaches the plane that the plane does not answer", () => {
    const unexplained = danglingCalls()
      .map((c) => {
        const why = explainSite(c);
        return why ? `${c.file}:${c.line} sends ${c.fn}.${c.action} — ${why}` : null;
      })
      .filter(Boolean);
    assert.deepEqual(
      unexplained,
      [],
      `dangling actions (each 400s with "unknown action"):\n${unexplained.join("\n")}`,
    );
  });

  it("every allowlisted action is served by the Base44 plane or is unreachable here", () => {
    for (const [key, entry] of Object.entries(ALLOWED)) {
      const [fn, action] = key.split(":");
      if (entry.kind === "unrouted") continue;
      assert.ok(
        BASE44.get(fn)?.has(action),
        `${key} is allowlisted but no plane serves it — that is an invented action, not an exemption`,
      );
    }
  });

  it("every exemption kind is one this test knows how to check", () => {
    for (const [key, entry] of Object.entries(ALLOWED)) {
      assert.ok(
        ["other_plane", "unrouted", "link_landing"].includes(entry.kind),
        `${key} carries an unknown kind "${entry.kind}" — a kind nobody checks is a shrug`,
      );
      if (entry.kind === "link_landing") {
        assert.ok(entry.requires, `${key} must name the query parameter its link carries`);
      }
    }
  });

  it("no allowlist entry survives the plane learning to serve it", () => {
    const stale = Object.keys(ALLOWED).filter((key) => {
      const [fn, action] = key.split(":");
      return SUPABASE.get(fn)?.has(action);
    });
    assert.deepEqual(stale, [], `allowlisted but now served here — delete the entry: ${stale}`);
  });

  it("every allowlist entry is still sent by something in src/", () => {
    const orphan = Object.keys(ALLOWED).filter((key) => {
      const [fn, action] = key.split(":");
      return !CALLS.some((c) => c.fn === fn && c.action === action);
    });
    assert.deepEqual(orphan, [], `allowlisted and unused — delete the entry: ${orphan}`);
  });

  it("the two doors this wave opened are actually on the plane", () => {
    const workspace = SUPABASE.get("workspace");
    assert.ok(workspace.has("invite"), "invite must be served — it is the phase gate");
    assert.ok(workspace.has("revoke_cli_token"), "a credential that cannot be revoked is a hole");
  });
});

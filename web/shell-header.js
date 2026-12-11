/**
 * Shared app chrome — user menu, sign out, workspace context.
 */
import { connect } from "./connect.js";
import { signOut } from "./session.js";

/** @param {{ showSettings?: boolean, showDashboard?: boolean, workspaceName?: string }} opts */
export function mountShellHeader(opts = {}) {
  const el = document.getElementById("shell-actions");
  if (!el) return;

  // connect() is refused since 2026-09-17 (see web/connect.js) — it resolves
  // to mode "demo" with a named reason and never loads the SDK, so this menu
  // never mounts. Left in place so the shape of the refusal is handled, not hidden.
  connect().then((link) => {
    if (link.mode !== "live") return;
    link.client.auth.me().then((me) => {
      if (!me?.email) return;
      const initial = (me.full_name || me.email)[0]?.toUpperCase() ?? "?";
      el.innerHTML = `
        ${opts.workspaceName ? `<span class="mono ws-tag">${esc(opts.workspaceName)}</span>` : ""}
        <div class="user-menu">
          <button type="button" class="avatar" id="user-btn" aria-haspopup="true" aria-expanded="false">${initial}</button>
          <div class="user-drop" id="user-drop" hidden>
            <div class="user-email">${esc(me.email)}</div>
            ${opts.showDashboard !== false ? `<a href="/dashboard">Dashboard</a>` : ""}
            ${opts.showSettings !== false ? `<a href="/settings">Settings</a>` : ""}
            <button type="button" id="signout">Sign out</button>
          </div>
        </div>`;
      const btn = document.getElementById("user-btn");
      const drop = document.getElementById("user-drop");
      btn.onclick = (e) => {
        e.stopPropagation();
        const open = drop.hidden;
        drop.hidden = !open;
        btn.setAttribute("aria-expanded", String(open));
      };
      document.addEventListener("click", () => { drop.hidden = true; btn.setAttribute("aria-expanded", "false"); });
      document.getElementById("signout").onclick = () => signOut(link.client);
    });
  });
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;" }[c]));
}

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isInviteOnly,
  signupAdminEmails,
  isSignupAdmin,
  canAdmitSignup,
  grantSignupInvite,
  revokeSignupInvite,
  normSignupEmail,
  inviteIsOpen,
} from "../base44/shared/signup-gate.js";

function memEnv(map) {
  return { get: (k) => map[k] };
}

function memSr({ workspaces = [], invites = [] } = {}) {
  const inviteStore = invites.map((r, i) => ({ id: `inv_${i}`, ...r }));
  return {
    entities: {
      Workspace: {
        async filter() {
          return workspaces;
        },
      },
      SignupInvite: {
        async filter(q) {
          if (q?.email) {
            return inviteStore.filter((r) => r.email === q.email);
          }
          return [...inviteStore];
        },
        async create(row) {
          const created = { id: `inv_${inviteStore.length}`, ...row };
          inviteStore.push(created);
          return created;
        },
        async update(id, patch) {
          const row = inviteStore.find((r) => r.id === id);
          if (!row) throw new Error("missing");
          Object.assign(row, patch);
          return row;
        },
      },
    },
  };
}

describe("signup-gate", () => {
  it("defaults to invite-only", () => {
    assert.equal(isInviteOnly(memEnv({})), true);
    assert.equal(isInviteOnly(memEnv({ INVITE_ONLY: "0" })), false);
    assert.equal(isInviteOnly(memEnv({ INVITE_ONLY: "false" })), false);
  });

  it("parses signup admins", () => {
    const set = signupAdminEmails(memEnv({ SIGNUP_ADMIN_EMAILS: "A@x.com, b@y.com" }));
    assert.ok(set.has("a@x.com"));
    assert.ok(set.has("b@y.com"));
    assert.equal(isSignupAdmin("A@x.com", memEnv({ SIGNUP_ADMIN_EMAILS: "a@x.com" })), true);
    assert.equal(isSignupAdmin("stranger@x.com", memEnv({ SIGNUP_ADMIN_EMAILS: "a@x.com" })), false);
  });

  it("refuses a stranger when workspaces already exist", async () => {
    const sr = memSr({
      workspaces: [{ owner_email: "owner@co.com", member_emails: ["owner@co.com"] }],
    });
    const out = await canAdmitSignup(sr, "stranger@evil.com", memEnv({}));
    assert.equal(out.ok, false);
    assert.equal(out.reason, "invite_required");
  });

  it("admits a workspace teammate", async () => {
    const sr = memSr({
      workspaces: [{ owner_email: "owner@co.com", member_emails: ["owner@co.com", "teammate@co.com"] }],
    });
    const out = await canAdmitSignup(sr, "Teammate@co.com", memEnv({}));
    assert.equal(out.ok, true);
    assert.equal(out.reason, "workspace_member");
  });

  it("consumed invites are not open", () => {
    assert.equal(inviteIsOpen({ email: "a@x.com" }), true);
    assert.equal(inviteIsOpen({ email: "a@x.com", consumed_at: "2026-08-16T00:00:00.000Z" }), false);
    assert.equal(inviteIsOpen({ email: "a@x.com", revoked_at: "2026-08-16T00:00:00.000Z" }), false);
  });

  it("admits an open SignupInvite", async () => {
    const sr = memSr({
      workspaces: [{ owner_email: "owner@co.com", member_emails: ["owner@co.com"] }],
      invites: [{ email: "new@co.com", created_by: "owner@co.com" }],
    });
    const out = await canAdmitSignup(sr, "new@co.com", memEnv({}));
    assert.equal(out.ok, true);
    assert.equal(out.reason, "signup_invite");
  });

  it("admits signup admins even without invite rows", async () => {
    const sr = memSr({
      workspaces: [{ owner_email: "owner@co.com", member_emails: ["owner@co.com"] }],
    });
    const out = await canAdmitSignup(
      sr,
      "admin@co.com",
      memEnv({ SIGNUP_ADMIN_EMAILS: "admin@co.com" }),
    );
    assert.equal(out.ok, true);
    assert.equal(out.reason, "admin");
  });

  it("bootstraps the first workspace when no admins are configured", async () => {
    const sr = memSr({ workspaces: [] });
    const out = await canAdmitSignup(sr, "first@co.com", memEnv({}));
    assert.equal(out.ok, true);
    assert.equal(out.reason, "first_workspace_bootstrap");
  });

  it("does not bootstrap when admins are configured and product is empty", async () => {
    const sr = memSr({ workspaces: [] });
    const out = await canAdmitSignup(
      sr,
      "random@co.com",
      memEnv({ SIGNUP_ADMIN_EMAILS: "admin@co.com" }),
    );
    assert.equal(out.ok, false);
  });

  it("grants and revokes signup invites", async () => {
    const sr = memSr({ workspaces: [{ owner_email: "o@co.com", member_emails: ["o@co.com"] }] });
    const g = await grantSignupInvite(sr, "New@Co.com", "o@co.com", { note: "beta" });
    assert.equal(g.created, true);
    assert.equal(normSignupEmail(g.invite.email), "new@co.com");
    const again = await grantSignupInvite(sr, "new@co.com", "o@co.com");
    assert.equal(again.created, false);
    const rev = await revokeSignupInvite(sr, "new@co.com");
    assert.equal(rev.revoked, 1);
    const out = await canAdmitSignup(sr, "new@co.com", memEnv({}));
    assert.equal(out.ok, false);
  });

  it("open mode admits everyone", async () => {
    const sr = memSr({
      workspaces: [{ owner_email: "owner@co.com", member_emails: ["owner@co.com"] }],
    });
    const out = await canAdmitSignup(sr, "anyone@x.com", memEnv({ INVITE_ONLY: "0" }));
    assert.equal(out.ok, true);
    assert.equal(out.reason, "open");
  });
});

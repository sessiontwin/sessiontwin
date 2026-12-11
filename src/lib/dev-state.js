/**
 * In-memory dev workspace store — testable in Node, persisted in sessionStorage in browser.
 *
 * BASE44 CUTOVER DECISION (2026-08-30): this module's only importer anywhere
 * in src/ is `dev-client.js` (verified by grep), which is itself dev-only and
 * proven unreachable in a production build — see the decision note at the top
 * of dev-client.js. `gmailListMessages` / `buildEmailQueryFromInstruction`
 * therefore stay on `base44/shared/gmail.js` for the same reason dev-client.js's
 * imports do: this is a local simulation of the real inbox-reading logic, not
 * a shape safe to fork into a second copy.
 */
import { gmailListMessages, buildEmailQueryFromInstruction } from "../../base44/shared/gmail.js";

// Defined in dev-identity.js so production modules can import them without
// pulling this file (and the demo cast) into the bundle.
export { DEV_EMAIL, DEV_WS_ID } from "./dev-identity.js";
import { DEV_EMAIL, DEV_WS_ID } from "./dev-identity.js";
const STORAGE_KEY = "stwin_dev_state_v1";

function defaultConnectorState() {
  return {
    "ws-sessiontwin": {
      cli_linked: true,
      cli_token_prefix: "morn_dev1",
      cli_token_hash: "hash_dev1",
      github_connected: true,
      github_login: "sessiontwin",
      repos_registered: 2,
      gmail_connected: true,
      gmail_address: "dev-inbox@localhost",
    },
    "ws-brightwell": {
      cli_linked: false,
      cli_token_prefix: null,
      cli_token_hash: null,
      github_connected: false,
      github_login: null,
      repos_registered: 0,
    },
    "ws-ashgrove": {
      cli_linked: true,
      cli_token_prefix: "morn_ash1",
      cli_token_hash: "hash_ash1",
      github_connected: true,
      github_login: "ashgrove-dev",
      repos_registered: 0,
    },
  };
}

function seedWorkspaces() {
  return [
    {
      id: "ws-sessiontwin",
      name: "Northstar Labs",
      slug: "sessiontwin",
      owner_email: DEV_EMAIL,
      member_emails: [DEV_EMAIL],
      cli_token_prefix: "morn_dev1",
      cli_token_hash: "hash_dev1",
    },
    {
      id: "ws-brightwell",
      name: "Brightwell",
      slug: "brightwell",
      owner_email: DEV_EMAIL,
      member_emails: [DEV_EMAIL],
      cli_token_prefix: null,
      cli_token_hash: null,
    },
    {
      id: "ws-ashgrove",
      name: "Ashgrove",
      slug: "ashgrove",
      owner_email: DEV_EMAIL,
      member_emails: [DEV_EMAIL],
      cli_token_prefix: "morn_ash1",
      cli_token_hash: "hash_ash1",
    },
  ];
}

function seedConnections() {
  return {
    "ws-sessiontwin": [{
      id: "gc1",
      github_login: "sessiontwin",
      token_prefix: "ghp_dev…",
      status: "active",
    }],
    "ws-ashgrove": [{
      id: "gc2",
      github_login: "ashgrove-dev",
      token_prefix: "ghp_ash…",
      status: "active",
    }],
  };
}

function seedMailConnections() {
  return {
    "ws-sessiontwin": [{
      id: "mc1",
      provider: "gmail",
      gmail_address: "dev-inbox@localhost",
      token_prefix: "dev_gm…",
      status: "active",
    }],
  };
}

function seedRepos() {
  return {
    "ws-sessiontwin": [
      { id: "r1", full_name: "sessiontwin/core", default_branch: "main", status: "active" },
      { id: "r2", full_name: "sessiontwin/web", default_branch: "main", status: "active" },
    ],
    "ws-ashgrove": [],
    "ws-brightwell": [],
  };
}

function slugify(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

function randomToken(prefix = "morn") {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${rand}`;
}

/** @param {{ storage?: Storage | null }} [options] */
/**
 * `?demo=empty`: one company, nobody hired, no Mac linked, no repo, no mail.
 * Same id as the sample workspace so every per-workspace map in dev-client
 * resolves; a different name so the screen cannot be mistaken for Northstar.
 */
function seedEmptyWorkspaces() {
  return [{
    id: DEV_WS_ID,
    name: "Your company",
    slug: "your-company",
    owner_email: DEV_EMAIL,
    member_emails: [DEV_EMAIL],
    cli_token_prefix: null,
    cli_token_hash: null,
  }];
}

export function createDevStore(options = {}) {
  const empty = options.empty === true;
  // The empty fixture never touches sessionStorage: it must not read the
  // sample company's persisted state, nor overwrite it.
  const storage = empty ? null : (options.storage ?? (typeof sessionStorage !== "undefined" ? sessionStorage : null));

  function loadPersisted() {
    if (!storage) return null;
    try {
      const raw = storage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function persist() {
    if (!storage) return;
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify({
        workspaces,
        connectors,
        connections,
        mailConnections,
        repositories,
        nextWsNum,
      }));
    } catch { /* quota */ }
  }

  const persisted = loadPersisted();
  let workspaces = persisted?.workspaces || (empty ? seedEmptyWorkspaces() : seedWorkspaces());
  // Heal old local-preview label so HQ matches the vision company switcher.
  for (const w of workspaces) {
    if (w.id === "ws-sessiontwin" && w.name === "SessionTwin Inc") {
      w.name = "Northstar Labs";
    }
  }
  let connectors = persisted?.connectors || (empty ? {} : defaultConnectorState());
  let connections = persisted?.connections || (empty ? {} : seedConnections());
  let mailConnections = persisted?.mailConnections || (empty ? {} : seedMailConnections());
  let repositories = persisted?.repositories || (empty ? {} : seedRepos());
  let nextWsNum = persisted?.nextWsNum || 1;

  function syncWorkspaceFromConnector(wsId) {
    const ws = workspaces.find((w) => w.id === wsId);
    const c = connectors[wsId];
    if (!ws || !c) return;
    ws.cli_token_prefix = c.cli_token_prefix;
    ws.cli_token_hash = c.cli_token_hash;
  }

  function workspaceById(id) {
    return workspaces.find((w) => w.id === id) || workspaces[0];
  }

  function buildConnectionHealth(wsId) {
    const c = connectors[wsId] || {
      cli_linked: false,
      cli_token_prefix: null,
      github_connected: false,
      github_login: null,
      repos_registered: 0,
    };
    const repos = (repositories[wsId] || []).length;
    const mail = (mailConnections[wsId] || []).find((m) => m.status === "active") || null;
    const workspace = {
      cli_linked: Boolean(c.cli_linked || c.cli_token_hash),
      cli_token_prefix: c.cli_token_prefix || null,
      github_connected: Boolean(c.github_connected),
      github_login: c.github_login || null,
      gmail_connected: Boolean(c.gmail_connected || mail),
      gmail_address: c.gmail_address || mail?.gmail_address || null,
      repos_registered: repos,
      ready_for_cli: Boolean(c.cli_linked || c.cli_token_hash),
      ready_for_git_routing: Boolean(c.github_connected && repos > 0),
      ready_for_email_agent: Boolean(c.gmail_connected || mail),
    };
    const checks = [];
    if (!workspace.cli_linked) {
      checks.push({
        id: "cli",
        level: "warn",
        message: "Mint a CLI token and run morning link on your machine.",
      });
    }
    if (!workspace.gmail_connected) {
      checks.push({
        id: "gmail",
        level: "info",
        message: "Connect Gmail in Settings → Mail for the Email Agent on secretary instruct.",
      });
    }
    if (!workspace.github_connected) {
      checks.push({
        id: "github",
        level: "info",
        message: "Connect GitHub to register repos for mission routing.",
      });
    } else if (repos === 0) {
      checks.push({
        id: "repos",
        level: "info",
        message: "Register at least one repo (owner/name) in the Git hub.",
      });
    }
    return {
      ok: workspace.cli_linked,
      workspace,
      checks,
      operator: {
        github_oauth: true,
        google_oauth: true,
      },
      mcp_url: "https://mcp.sessiontwin.ai/health",
    };
  }

  return {
    listWorkspaces() {
      return workspaces.map(({ cli_token_hash, ...w }) => ({ ...w }));
    },

    getWorkspace(id) {
      const ws = workspaceById(id);
      if (!ws) return null;
      const { cli_token_hash, ...safe } = ws;
      return { ...safe };
    },

    createWorkspace({ name, slug }) {
      const id = `ws-dev-${nextWsNum++}`;
      const ws = {
        id,
        name: String(name || "Workspace").trim(),
        slug: slugify(slug || name) || `ws-${nextWsNum}`,
        owner_email: DEV_EMAIL,
        member_emails: [DEV_EMAIL],
        cli_token_prefix: null,
        cli_token_hash: null,
      };
      workspaces.push(ws);
      connectors[id] = {
        cli_linked: false,
        cli_token_prefix: null,
        cli_token_hash: null,
        github_connected: false,
        github_login: null,
        repos_registered: 0,
        gmail_connected: false,
        gmail_address: null,
      };
      connections[id] = [];
      mailConnections[id] = [];
      repositories[id] = [];
      persist();
      return { ...ws };
    },

    createCliToken(wsId) {
      const token = randomToken("morn");
      const prefix = `${token.slice(0, 9)}…`;
      connectors[wsId] = {
        ...(connectors[wsId] || {}),
        cli_linked: true,
        cli_token_prefix: prefix,
        cli_token_hash: `hash_${token}`,
      };
      syncWorkspaceFromConnector(wsId);
      persist();
      return { token, prefix };
    },

    revokeCliToken(wsId) {
      connectors[wsId] = {
        ...(connectors[wsId] || {}),
        cli_linked: false,
        cli_token_prefix: null,
        cli_token_hash: null,
      };
      syncWorkspaceFromConnector(wsId);
      persist();
      return { ok: true };
    },

    connectGithub(wsId, token) {
      const login = token.includes("ashgrove") ? "ashgrove-dev" : "dev-github-user";
      connections[wsId] = [{
        id: `gc_${wsId}`,
        github_login: login,
        token_prefix: `${String(token).slice(0, 7)}…`,
        status: "active",
      }];
      connectors[wsId] = {
        ...(connectors[wsId] || {}),
        github_connected: true,
        github_login: login,
      };
      persist();
      return { connection: connections[wsId][0] };
    },

    registerRepo(wsId, fullName) {
      const repo = {
        id: `repo_${Date.now()}`,
        full_name: fullName,
        default_branch: "main",
        status: "active",
      };
      repositories[wsId] = [...(repositories[wsId] || []), repo];
      connectors[wsId] = {
        ...(connectors[wsId] || {}),
        repos_registered: repositories[wsId].length,
      };
      persist();
      return { repository: repo };
    },

    listConnections(wsId) {
      return connections[wsId] || [];
    },

    listRepos(wsId) {
      return repositories[wsId] || [];
    },

    listMailConnections(wsId) {
      return (mailConnections[wsId] || []).map(({ token_ciphertext, ...safe }) => safe);
    },

    connectGmail(wsId, refreshToken) {
      const token = String(refreshToken || "dev_gmail_refresh").trim();
      const address = token === "dev_gmail_refresh" ? "dev-inbox@localhost" : "gmail-user@connected.dev";
      const conn = {
        id: `mc_${wsId}`,
        provider: "gmail",
        gmail_address: address,
        token_prefix: `${token.slice(0, 7)}…`,
        status: "active",
      };
      mailConnections[wsId] = [conn];
      connectors[wsId] = {
        ...(connectors[wsId] || {}),
        gmail_connected: true,
        gmail_address: address,
      };
      persist();
      return { connection: conn };
    },

    revokeMailConnection(wsId, connectionId) {
      mailConnections[wsId] = (mailConnections[wsId] || []).filter((m) => m.id !== connectionId);
      const active = mailConnections[wsId]?.find((m) => m.status === "active");
      connectors[wsId] = {
        ...(connectors[wsId] || {}),
        gmail_connected: Boolean(active),
        gmail_address: active?.gmail_address || null,
      };
      persist();
      return { ok: true };
    },

    async listInbox(wsId, opts = {}) {
      const mail = (mailConnections[wsId] || []).find((m) => m.status === "active");
      if (!mail) throw new Error("Gmail not connected for this workspace");
      const q = String(opts.query || "").trim() || buildEmailQueryFromInstruction(opts.instruction || "");
      const inbox = await gmailListMessages("dev-gmail-access-token", {
        q,
        maxResults: opts.max_results || 10,
      });
      return {
        gmail_address: mail.gmail_address,
        query: inbox.query,
        messages: inbox.messages,
      };
    },

    connectionHealth(wsId) {
      return buildConnectionHealth(wsId);
    },

    missions(wsId) {
      const MISSION_SETS = {
        "ws-sessiontwin": [
          { id: "m1", goal: "Auth migration", status: "completed", source: "cli", title: "Auth migration" },
          { id: "m3", goal: "Campaign launch", status: "running", source: "cli", title: "Campaign launch" },
        ],
        "ws-brightwell": [
          { id: "p1", goal: "Launch checkout flow", status: "running", source: "cli", title: "Launch checkout flow" },
        ],
      };
      return (MISSION_SETS[wsId] || []).map((m) => ({ ...m, workspace_id: wsId }));
    },

    invite(wsId, email) {
      const ws = workspaceById(wsId);
      if (!ws) throw new Error("workspace not found");
      const next = String(email || "").trim().toLowerCase();
      if (!next) throw new Error("email required");
      if (!ws.member_emails.includes(next)) ws.member_emails.push(next);
      persist();
      return { ok: true };
    },

    billingStatus(wsId) {
      return {
        plan: wsId === "ws-sessiontwin" ? "pro" : "free",
        free_runs: 3,
        stripe_configured: false,
        usage: { plan: wsId === "ws-sessiontwin" ? "pro" : "free", used: 0, limit: 3, remaining: 3 },
      };
    },

    async handleAction(body) {
      const wsId = body.workspace_id || DEV_WS_ID;
      const action = body.action;

      if (action === "list") return { ok: true, workspaces: this.listWorkspaces() };
      if (action === "get" || action === "ensure") {
        const ws = this.getWorkspace(wsId);
        return { ok: true, workspace: ws };
      }
      if (action === "create") {
        const workspace = this.createWorkspace({ name: body.name, slug: body.slug });
        return { ok: true, workspace };
      }
      if (action === "create_cli_token") {
        const { token } = this.createCliToken(wsId);
        return { ok: true, token };
      }
      if (action === "revoke_cli_token") {
        this.revokeCliToken(wsId);
        return { ok: true };
      }
      if (action === "connect_github") {
        const res = this.connectGithub(wsId, body.token || "ghp_dev");
        return { ok: true, ...res };
      }
      if (action === "register_repo") {
        const res = this.registerRepo(wsId, body.full_name);
        return { ok: true, ...res };
      }
      if (action === "list_connections") {
        return { ok: true, connections: this.listConnections(wsId) };
      }
      if (action === "list_repos") {
        return { ok: true, repositories: this.listRepos(wsId) };
      }
      if (action === "connect_gmail") {
        const res = this.connectGmail(wsId, body.refresh_token || body.token);
        return { ok: true, ...res, hint: "Gmail connected. Email Agent will read this inbox on founder instruct." };
      }
      if (action === "list_mail_connections") {
        return { ok: true, connections: this.listMailConnections(wsId) };
      }
      if (action === "revoke_mail_connection") {
        this.revokeMailConnection(wsId, body.connection_id);
        return { ok: true };
      }
      if (action === "list_inbox") {
        return { ok: true, ...(await this.listInbox(wsId, body)) };
      }
      if (action === "connection_health") {
        return { ok: true, ...this.connectionHealth(wsId) };
      }
      if (action === "missions") {
        return { ok: true, missions: this.missions(wsId) };
      }
      if (action === "invite") {
        return { ok: true, ...this.invite(wsId, body.email) };
      }
      return null;
    },

    /** Reset to seed state — for tests */
    reset() {
      workspaces = seedWorkspaces();
      connectors = defaultConnectorState();
      connections = seedConnections();
      mailConnections = seedMailConnections();
      repositories = seedRepos();
      nextWsNum = 1;
      if (storage) storage.removeItem(STORAGE_KEY);
    },
  };
}


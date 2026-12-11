import express from "express";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createSessionTwinMcpServer } from "./server.js";
import {
  authorizationServerMetadata,
  oauthClientMetadataDocument,
  protectedResourceMetadata,
} from "./oauth/metadata.js";
import {
  handleAuthorizeGet,
  handleAuthorizeLogin,
  handleConsentPost,
  handleRegister,
  handleSupabaseCallback,
  handleToken,
  CONSENT_PATH,
  SUPABASE_CALLBACK_PATH,
} from "./oauth/handlers.js";
import { mcpAuthMiddleware } from "./oauth/middleware.js";
import { allowedMcpHosts, officeOrigin } from "./config.js";

/**
 * @param {{ oauth?: boolean, requireMcpAuth?: boolean }} opts
 */
export function createApp(opts = {}) {
  const oauth = opts.oauth !== false;
  const requireMcpAuth = opts.requireMcpAuth ?? oauth;

  /* The SDK installs DNS-rebinding protection from `host` when `allowedHosts`
   * is absent, and its default host is '127.0.0.1' — so this called with no
   * options refused every request carrying `Host: mcp.sessiontwin.ai` with 403
   * "Invalid Host", including the /health that Fly health-checks. We bind all
   * interfaces (Fly routes to the container's public address) and name the
   * hosts ourselves; see `allowedMcpHosts` in config.js. */
  const app = createMcpExpressApp({ host: "0.0.0.0", allowedHosts: allowedMcpHosts() });
  app.use(express.urlencoded({ extended: false }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true, service: "sessiontwin-mcp", oauth });
  });

  /* OpenAI's domain verification for app submission: the token it issues,
   * served as text/plain from OPENAI_APPS_CHALLENGE. Unset is 404 — there is
   * no token to show, and no default one. */
  app.get("/.well-known/openai-apps-challenge", (_req, res) => {
    const token = String(process.env.OPENAI_APPS_CHALLENGE || "").trim();
    if (!token) {
      res.status(404).type("text/plain").send("OPENAI_APPS_CHALLENGE is not set on this server");
      return;
    }
    res.type("text/plain").send(token);
  });

  /* The office is configuration (STWIN_OFFICE_URL, `officeOrigin`); there is
   * no built-in address to send a self-hoster's visitors to. */
  app.get("/docs", (_req, res) => {
    const office = officeOrigin();
    if (!office) {
      res.status(404).json({
        error: "this MCP server has no STWIN_OFFICE_URL, so /docs has no office to send you to",
        reason: "office_url_not_configured",
      });
      return;
    }
    res.redirect(302, office);
  });

  if (oauth) {
    app.get("/.well-known/oauth-protected-resource", (_req, res) => {
      res.json(protectedResourceMetadata());
    });
    app.get("/.well-known/oauth-authorization-server", (_req, res) => {
      res.json(authorizationServerMetadata());
    });
    app.get("/oauth-client-metadata.json", (_req, res) => {
      res.json(oauthClientMetadataDocument());
    });

    app.post("/oauth/register", express.json(), handleRegister);
    app.get("/oauth/authorize", handleAuthorizeGet);
    app.get(SUPABASE_CALLBACK_PATH, handleSupabaseCallback);
    // SEC-13: the code is minted only when the user approves, here.
    app.post(CONSENT_PATH, express.urlencoded({ extended: false }), handleConsentPost);
    // The retired Base44 password post: answered with a named 410, body never read.
    app.post("/oauth/login", handleAuthorizeLogin);
    app.post("/oauth/token", express.urlencoded({ extended: false }), handleToken);
  }

  const mcpHandlers = async (req, res) => {
    const server = createSessionTwinMcpServer();
    try {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      res.on("close", () => {
        transport.close();
        server.close();
      });
    } catch (error) {
      console.error("sessiontwin-mcp HTTP error:", error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  };

  if (requireMcpAuth) {
    app.post("/mcp", mcpAuthMiddleware({ requireAuth: true }), mcpHandlers);
  } else {
    app.post("/mcp", mcpAuthMiddleware({ requireAuth: false }), mcpHandlers);
  }

  return app;
}

/**
 * WITHOUT AUTH, LOOPBACK ONLY (audit F176). An anonymous `/mcp` request runs
 * as the operator — their STWIN_TOKEN, workspace and cloud.json — so the
 * `--no-oauth` listener binds 127.0.0.1. `app.listen(port)` with no host bound
 * `::`, every interface, and anyone on the same Wi-Fi was them. With auth
 * required it still binds every interface: Fly routes to the public address.
 *
 * @param {number} port @param {{ oauth?: boolean, requireMcpAuth?: boolean }} opts
 */
export function startHttpServer(port = 8787, opts = {}) {
  const app = createApp(opts);
  const requireMcpAuth = opts.requireMcpAuth ?? opts.oauth !== false;
  const host = requireMcpAuth ? undefined : "127.0.0.1";
  return new Promise((resolve, reject) => {
    const listener = app.listen(port, host, (err) => {
      if (err) reject(err);
      else resolve(listener);
    });
  });
}

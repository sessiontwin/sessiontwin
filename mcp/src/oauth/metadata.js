import { oauthConfig, publicUrl } from "../config.js";

export function protectedResourceMetadata() {
  const base = publicUrl();
  const cfg = oauthConfig();
  return {
    resource: cfg.resource,
    authorization_servers: [base],
    scopes_supported: ["sessiontwin.read", "sessiontwin.write", "offline_access"],
    bearer_methods_supported: ["header"],
  };
}

export function authorizationServerMetadata() {
  const base = publicUrl();
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
    /* FALSE, AND IT SAID TRUE. Claude picks CIMD when this is true, and
     * `resolveClient` never fetches a client_id URL — so Claude's authorize was
     * refused 400 (connector check 2026-11-08). False sends every client to DCR
     * at `registration_endpoint`, which works. Real CIMD fetching is not built. */
    client_id_metadata_document_supported: false,
    /* RFC 9207: the code redirect carries `iss` (handleSupabaseCallback). */
    authorization_response_iss_parameter_supported: true,
    scopes_supported: ["sessiontwin.read", "sessiontwin.write", "offline_access"],
  };
}

export function oauthClientMetadataDocument() {
  const base = publicUrl();
  return {
    client_id: `${base}/oauth-client-metadata.json`,
    client_name: "SessionTwin MCP client",
    redirect_uris: [
      "https://claude.ai/api/mcp/auth_callback",
      "http://localhost/callback",
      "http://127.0.0.1/callback",
    ],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

/** @param {string} [description] why the bearer was refused, when that is known */
export function wwwAuthenticateHeader(description) {
  const meta = `${publicUrl()}/.well-known/oauth-protected-resource`;
  // RFC 6750 §3: a quoted-string of printable ASCII — no quote, no backslash,
  // and no em dash (Node refuses a header value above 0xFF).
  const why = String(description || "OAuth required").replace(/["\\]/g, "'").replace(/[^\x20-\x7e]/g, "-");
  return `Bearer resource_metadata="${meta}", error="invalid_token", error_description="${why}"`;
}

/**
 * WHAT THE AUTHORIZATION SERVER METADATA PROMISES, THE DOOR DOES.
 *
 * Connector check 2026-11-08 (judge blocker 1): the metadata advertised
 * `client_id_metadata_document_supported: true`, Claude chooses CIMD when it
 * sees that, and `resolveClient` never fetches a client_id URL — so Claude's
 * own CIMD client_id was refused 400 at /oauth/authorize. CIMD fetching is
 * not built, so it is not advertised, and clients fall back to DCR.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { authorizationServerMetadata, oauthClientMetadataDocument } from "../src/oauth/metadata.js";

test("CIMD is not advertised, so clients use DCR", () => {
  const meta = authorizationServerMetadata();
  assert.notEqual(meta.client_id_metadata_document_supported, true,
    "CIMD advertised while resolveClient fetches nothing — Claude's authorize is refused 400");
  assert.ok(meta.registration_endpoint, "DCR must stay advertised");
});

test("the server's own client document does not carry another product's name", () => {
  assert.doesNotMatch(oauthClientMetadataDocument().client_name, /claude/i);
});

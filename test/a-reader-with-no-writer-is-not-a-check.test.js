// Every field the connector-honesty layer reads must exist on the entity.
//
// Found 2026-08-22 by audit. `oauthCredentialExpired()` decides whether the
// founder is told their GitHub or Gmail connection has died, and it reads
// `expired`, `last_auth_error` and `token_expires_at`. None of the three existed
// on `GitConnection` or `MailConnection`, and nothing anywhere wrote them. So a
// founder who revoked the grant on github.com saw "Connected" indefinitely; the
// work then failed at use time with a raw provider string, and the one screen
// built to carry that diagnosis never learned it.
//
// 115 green tests could not see this. They hand-inject `{ expired: true }` into
// an in-memory object, which proves the renderer and never that the flag can be
// set by anything real. A reader with no writer is not a check — it is a check
// that has already stopped checking, and it stays green forever.
//
// This test binds the two halves: the fields the reader consumes are read out of
// the source, not hardcoded here, so adding a new field to the reader without
// adding it to the schema fails immediately.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const READER = join(ROOT, "base44/shared/github-connector-status.js");

/** The `conn.<field>` names `oauthCredentialExpired` actually consumes. */
function fieldsTheReaderConsumes() {
  const src = readFileSync(READER, "utf8");
  const start = src.indexOf("export function oauthCredentialExpired");
  assert.ok(start > 0, "oauthCredentialExpired has been renamed — this test must follow it");
  let depth = 0, i = src.indexOf("{", start), end = i;
  for (; end < src.length; end++) {
    if (src[end] === "{") depth++;
    else if (src[end] === "}") { depth--; if (!depth) break; }
  }
  const body = src.slice(start, end + 1);
  return [...new Set([...body.matchAll(/\bconn\.([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]))];
}

const schemaOf = (name) =>
  new Set(Object.keys(JSON.parse(readFileSync(join(ROOT, "base44/entities", name), "utf8")).properties || {}));

describe("a reader with no writer is not a check", () => {
  test("every field the honesty layer reads exists on both connection entities", () => {
    const consumed = fieldsTheReaderConsumes();
    assert.ok(consumed.length >= 3, `expected the reader to consume several fields, saw ${consumed.join(", ")}`);

    // Aliases the reader accepts for the same fact. Each group needs ONE field
    // on the entity, not all of them — the reader falls through the alternatives.
    const groups = [
      ["last_auth_error", "auth_error", "token_error"],
      ["token_expires_at", "expires_at", "expires_in_at"],
    ];
    const grouped = new Set(groups.flat());

    for (const entity of ["GitConnection.json", "MailConnection.json"]) {
      const props = schemaOf(entity);
      for (const field of consumed) {
        if (grouped.has(field)) continue;
        assert.ok(props.has(field),
          `${entity} has no "${field}", but oauthCredentialExpired() decides on it. `
          + `A field nothing can write is a founder who is never told their credential died.`);
      }
      for (const group of groups) {
        assert.ok(group.some((f) => props.has(f)),
          `${entity} carries none of ${group.join(" / ")}, and the reader needs one of them.`);
      }
    }
  });

  test("an unambiguous revocation is machine-readable, an ambiguous failure is not", async () => {
    const src = readFileSync(join(ROOT, "base44/shared/gmail.js"), "utf8");
    assert.match(src, /err\.code\s*=\s*String\(data\.error/,
      "the Gmail refresh failure no longer carries a machine-readable code");
    assert.match(src, /invalid_grant/,
      "invalid_grant is the only unambiguous revocation signal and it must be named");
    assert.match(src, /unreachable/,
      "a non-invalid_grant failure must be classified as unreachable, never as revoked");
  });

  test("a bare 401 is still refused as evidence of revocation", () => {
    const src = readFileSync(join(ROOT, "base44/shared/github-oauth.js"), "utf8");
    assert.match(src, /UNREACHABLE/,
      "refreshGrantedScopes must keep answering UNREACHABLE on an ambiguous 401 — "
      + "this platform returns rate limits as a 401 that blames the credential, and "
      + "turning that into a permission verdict is a lie about the founder's account");
  });
});

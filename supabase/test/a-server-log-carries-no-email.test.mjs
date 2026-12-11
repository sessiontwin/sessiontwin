/**
 * A SERVER LOG CARRIES NO EMAIL ADDRESS. 2026-10-08.
 *
 * The privacy policy's "Server logs" row and the DPA's Annex II ("Measures
 * verified in the code") both promised that the logs carry no error messages and
 * no email addresses. The per-request line (`_shared/log.ts`) keeps that promise.
 * The error line does not: `_shared/client-error.ts` writes the database's
 * message, details and hint to stderr from ~210 call sites, and a unique-key
 * violation's details quote the offending value back —
 *
 *     Key (signup_email)=(alice@example.com) already exists.
 *
 * — and `_shared/auth.ts` logged the database's message for a failed credential
 * lookup with no cap and no filtering at all.
 *
 * The code is made true where it can be: email-shaped substrings are redacted
 * from message, details and hint before the line is written, and the code and
 * name are kept, because those are what an operator needs to triage. The
 * documents are made true about what remains: the error line carries the
 * database's text, capped, with email addresses redacted.
 */
import { it, before, after } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = join(ROOT, "..");
const read = (rel) => readFileSync(join(REPO, rel), "utf8");

let ce;
before(async () => {
  ce = await import(pathToFileURL(join(ROOT, "functions/_shared/client-error.ts")).href);
});

const UNIQUE_VIOLATION = {
  code: "23505",
  message: 'duplicate key value violates unique constraint "waitlist_signup_email_key"',
  details: "Key (signup_email)=(alice@example.com) already exists.",
  hint: null,
};

describe("the error line, executed", () => {
  const logged = [];
  const realError = console.error;
  before(() => { console.error = (...a) => { logged.push(a.map(String).join(" ")); }; });
  after(() => { console.error = realError; });

  it("internalError on the 23505 shape: no '@' in the line, and the code survives", () => {
    logged.length = 0;
    const body = ce.internalError("join_waitlist", UNIQUE_VIOLATION);
    assert.equal(body.code, "internal_error");
    assert.equal(logged.length, 1, "no log line was written — the detail went nowhere");
    assert.doesNotMatch(logged[0], /@/, `the log line carries an email address: ${logged[0]}`);
    assert.doesNotMatch(logged[0], /alice|example\.com/, "the address was half-redacted");
    const line = JSON.parse(logged[0]);
    assert.equal(line.code, "23505", "the error code an operator triages on was lost");
    assert.match(line.details, /Key \(signup_email\)=/, "redaction ate the part of the detail that names the key");
    assert.match(line.message, /waitlist_signup_email_key/, "the database's sentence no longer reaches the log");
  });

  it("logInternalError: message, details and hint are all redacted; code and name are kept", () => {
    logged.length = 0;
    ce.logInternalError("invite", {
      name: "PostgrestError",
      code: "P0001",
      message: "member bob.smith+ops@corp.example.co.il is already invited",
      details: "Failing row contains (7f1c, carol@x.io, owner).",
      hint: "ask dave@example.org",
    });
    assert.equal(logged.length, 1);
    assert.doesNotMatch(logged[0], /@/, `an address survived: ${logged[0]}`);
    const line = JSON.parse(logged[0]);
    assert.equal(line.code, "P0001");
    assert.equal(line.name, "PostgrestError");
    assert.match(line.message, /is already invited/);
    assert.match(line.details, /Failing row contains \(7f1c, .+, owner\)\./);
    assert.ok(line.hint, "the hint was dropped instead of redacted");
  });

  it("a thrown Error and a bare string are redacted the same way", () => {
    logged.length = 0;
    ce.internalError("catch", new Error("lookup failed for erin@example.com"));
    ce.internalError("catch", "no workspace for frank@example.com");
    assert.equal(logged.length, 2);
    for (const l of logged) assert.doesNotMatch(l, /@/, `an address survived: ${l}`);
  });

  it("an address straddling the cap cannot leave half of itself behind, and the cap still holds", () => {
    logged.length = 0;
    ce.logInternalError("big", { message: `${"x".repeat(490)} grace@example.com ${"y".repeat(50)}` });
    const line = JSON.parse(logged[0]);
    assert.doesNotMatch(logged[0], /@/);
    assert.ok(line.message.length <= 501, `the cap no longer holds: ${line.message.length}`);
  });

  it("text without an address is logged unchanged", () => {
    logged.length = 0;
    const err = { code: "42703", message: "column workspaces.cli_token_hash does not exist", details: "d", hint: "h" };
    ce.logInternalError("skills", err);
    const line = JSON.parse(logged[0]);
    assert.equal(line.message, err.message);
    assert.equal(line.details, "d");
    assert.equal(line.hint, "h");
  });
});

describe("auth.ts writes its lookup failure through the same redacting line", () => {
  const src = read("supabase/functions/_shared/auth.ts");
  const at = src.indexOf("function authLookupFailed(");
  const end = src.indexOf("\n}\n", at);
  const body = at >= 0 && end > at ? src.slice(at, end) : "";

  it("authLookupFailed exists, so the checks below read something", () => {
    assert.ok(body.length > 50, "authLookupFailed was not found in _shared/auth.ts");
  });

  it("it logs through logInternalError from client-error.ts, and never console.* directly", () => {
    assert.match(src, /import\s*\{[^}]*\blogInternalError\b[^}]*\}\s*from\s*"\.\/client-error\.ts"/,
      "auth.ts does not import logInternalError from ./client-error.ts");
    assert.match(body, /logInternalError\(/, "authLookupFailed does not write through logInternalError");
    assert.doesNotMatch(body, /console\.\w+\(/,
      "authLookupFailed writes the database's message to the console itself — unredacted, uncapped");
  });
});

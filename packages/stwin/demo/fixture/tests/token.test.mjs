import { test } from "node:test";
import assert from "node:assert/strict";

import * as token from "../src/auth/token.mjs";
import * as records from "../src/store/records.mjs";

test("a fresh token's secret is its text", () => {
  const t = token.issue("u1");
  assert.equal(token.secretBytes(t).toString("utf8"), t.secret);
});

test("a token survives encode and decode", () => {
  assert.deepEqual(token.decode(token.encode(token.issue("u1"))), { sub: "u1" });
});

test("a stored token gets space for its secret", () => {
  // A token loaded from the database, whose secret is only a length. This is
  // the path that breaks the moment `new Buffer(x)` becomes `Buffer.from(x)`
  // everywhere: Buffer.from() accepts text, never a size.
  const stored = records.loadToken();
  assert.equal(token.secretBytes(stored).length, 16);
});

test("a stored token's space starts zeroed", () => {
  const stored = records.loadToken();
  assert.ok(token.secretBytes(stored).every((b) => b === 0));
});

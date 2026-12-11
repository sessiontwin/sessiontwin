/**
 * `createSupabaseAuthOsClient` warms its email cache with a fire-and-forget
 * read: `currentEmail()` (itself `sb.auth.getUser()`) may legitimately reject
 * — `GoTrueClient._getUser` rethrows any error that is not itself an
 * AuthError, which is exactly what a plain transport failure looks like while
 * checking a session's access_token against `/user`. Before this fix, that
 * rejection was attached to nothing: not awaited by any caller, not caught
 * locally. It became an unhandled promise rejection the instant the
 * microtask queue ran — a crash-class defect for what is only supposed to be
 * a best-effort cache warm.
 *
 * `warmEmailCache` is the extracted, directly-testable seam: a rejecting
 * `getEmail` must never surface as an unhandled rejection, and a resolving
 * one must still call `onEmail` with the value.
 *
 * MUTATION PROOF (run by hand, not by this file):
 *   1. In src/lib/supabase-os-client.js, remove the trailing `.catch(() => {
 *        ...
 *      })` block from `warmEmailCache` (or replace the whole body with
 *      `return getEmail().then((email) => { if (email) onEmail(email); });`).
 *   2. `node --test test/warm-email-cache-does-not-become-an-unhandled-rejection.test.js`
 *      → "a rejecting getEmail must not raise an unhandled rejection" fails,
 *      because the process now emits `unhandledRejection` for "boom".
 *   3. Restore the file. The same command is green again.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { warmEmailCache } from "../src/lib/supabase-os-client.js";

function onceUnhandledRejection(timeoutMs = 200) {
  return new Promise((resolve) => {
    const onRejection = (reason) => {
      clearTimeout(timer);
      resolve(reason);
    };
    process.once("unhandledRejection", onRejection);
    const timer = setTimeout(() => {
      process.removeListener("unhandledRejection", onRejection);
      resolve(null);
    }, timeoutMs);
  });
}

describe("warmEmailCache — a fire-and-forget read must not crash the tab it is trying to help", () => {
  it("a rejecting getEmail must not raise an unhandled rejection", async () => {
    const watcher = onceUnhandledRejection();
    let onEmailCalls = 0;
    // Not awaited on purpose — this is exactly how the real call site uses it
    // ("void warmEmailCache(...)"), which is the shape that let a rejection
    // through unhandled in the first place.
    void warmEmailCache(
      () => Promise.reject(new Error("boom — transport failure fetching /user")),
      () => { onEmailCalls += 1; },
    );
    const rejection = await watcher;
    assert.equal(
      rejection,
      null,
      `warmEmailCache let a rejection escape unhandled: ${rejection?.message || rejection}`,
    );
    assert.equal(onEmailCalls, 0, "onEmail must not run when getEmail rejected");
  });

  it("a resolving getEmail with a real email still writes the cache", async () => {
    const seen = [];
    await warmEmailCache(
      () => Promise.resolve("founder@example.com"),
      (email) => seen.push(email),
    );
    assert.deepEqual(seen, ["founder@example.com"]);
  });

  it("a resolving getEmail with null writes nothing", async () => {
    const seen = [];
    await warmEmailCache(
      () => Promise.resolve(null),
      (email) => seen.push(email),
    );
    assert.deepEqual(seen, []);
  });

  it("a getEmail that throws synchronously (not just rejects) is caught the same way", async () => {
    const watcher = onceUnhandledRejection();
    void warmEmailCache(
      () => { throw new Error("synchronous boom"); },
      () => { throw new Error("onEmail must not be reached"); },
    );
    const rejection = await watcher;
    assert.equal(rejection, null, `synchronous throw inside getEmail escaped unhandled: ${rejection?.message}`);
  });
});

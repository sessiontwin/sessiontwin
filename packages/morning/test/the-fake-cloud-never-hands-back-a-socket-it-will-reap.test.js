/**
 * THE SHARED FAKE CLOUD NEVER HANDS BACK A SOCKET IT WILL REAP.
 *
 * Measured 2026-09-28. `a-self-started-mission-has-no-lease-to-renew.test.js`
 * ("a claim refusal on a genuinely claimed mission still aborts with
 * lease-lost") failed once in a full run under load. Run alone it passed 0 of
 * 8 times. Run 16-wide it failed 12 of 16 and 22 of 32, every failure with
 * actual 'FAILED', expected 'lease-lost'. Instrumented with diagnostics_channel,
 * every failing run showed the same thing:
 *
 *     client socket 49682 connected at +7535ms      (test 1's `start`)
 *     sendHeaders on 49682 at +14142ms              (test 2's first renew)
 *     client socket 49682 error ECONNRESET at +14151ms
 *     fetch claim THREW: fetch failed cause=ECONNRESET
 *
 * undici pooled the socket from the previous test. Test 2's synchronous
 * prelude (git, `stwin init`, `stwin start`) ran for more than the server's
 * idle window (keepAliveTimeout 5s + 1s buffer). The first renew went out on
 * that socket, and the server's overdue idle timer reaped it. The fake cloud's
 * handler never ran. `runMission`'s syncDelta reads a thrown claim as
 * transient, so it did not abort: the real `stwin run` launched a real
 * participant, which failed, and the run came back FAILED. The later renew
 * that did reach the fake got its 409 after the phase was already decided.
 *
 * The test was failing for a transport reason that has nothing to do with what
 * it guards (rule 3). Two private harnesses in this suite already found the same
 * race and closed it the same way (`a-fleet-close-nobody-accepted-is-not-a-close`,
 * `a-silent-cloud-cannot-wedge-the-night`): every answer closes its socket. The
 * shared fake did not. This pins that it does, by behaviour rather than by
 * header: two sequential requests must not travel on the same client socket.
 * A pooled socket is the only thing the reaper can take, so a harness with no
 * pooled sockets cannot lose a request to it.
 *
 * RED before the fix: both requests reuse one local port.
 */
import { it, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import dc from "node:diagnostics_channel";

import { startFakeCloud } from "./helpers/fake-cloud.mjs";

let cloud;
after(async () => { if (cloud) await cloud.close(); });

describe("the shared fake cloud keeps no idle connection it could reap under a request", () => {
  it("two sequential requests never share a client socket", async () => {
    cloud = await startFakeCloud();
    const ports = [];
    const onSend = ({ socket }) => ports.push(socket.localPort);
    dc.subscribe("undici:client:sendHeaders", onSend);
    try {
      for (let i = 0; i < 2; i++) {
        const r = await fetch(`${cloud.apiBase}/report`, {
          method: "POST",
          headers: { Authorization: `Bearer ${cloud.token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "status" }),
        });
        assert.equal(r.status, 200, "harness: the fake must answer a plain status call");
        await r.text();
        // Let the connection go IDLE, the state every real caller leaves it
        // in between calls. Straight after the body resolves, undici has
        // not yet returned the socket to its pool, so a back-to-back request
        // opens a new one either way and this test would pass vacuously.
        // Measured: back-to-back gave two ports on the unfixed helper, and
        // after an idle gap it gave one. This is a precondition, not a
        // tolerance: the verdict does not depend on how long the gap is.
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      dc.unsubscribe("undici:client:sendHeaders", onSend);
    }
    // Harness check: without two observed sends, "different ports" would pass
    // vacuously on an empty list.
    assert.equal(ports.length, 2, `harness: both requests must be observed on the wire, saw ${ports.length}`);
    assert.notEqual(ports[0], ports[1],
      `the second request rode the first one's pooled socket (local port ${ports[0]}). A socket the server `
      + "can reap on its idle timer is a socket a request can be lost on, as ECONNRESET, before any handler runs");
  });
});

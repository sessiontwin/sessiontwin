/**
 * A 127.0.0.1 port the kernel reports free, for a companion under test.
 *
 * `startCompanionServer` reads port 0 as "the default port", so it cannot be
 * asked for an ephemeral port itself. The suites used to pick one at random
 * (40000-49999, 40000-59999) or from the pid, inside Linux's ephemeral range
 * (32768-60999): in a parallel suite any outgoing connection can already hold
 * it. Measured off the author's Mac, as uid 65534 on Linux:
 * `listen EADDRINUSE: address already in use 127.0.0.1:42950` (2026-10-20) and
 * `... 127.0.0.1:49544` (2026-10-21, a-foreign-host-gets-no-nonce).
 */
import net from "node:net";

export async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => probe.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

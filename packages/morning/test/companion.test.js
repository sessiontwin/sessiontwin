import assert from "node:assert/strict";
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import { startCompanionServer, COMPANION_PORT } from "../lib/companion.js";

// These cases are about the companion's own HTTP surface, on a companion that
// HAS a plane. Until 2026-10-24 the production default supplied one; there is
// none now (a companion with no plane refuses /pair by name — tested in
// a-plane-nobody-configured-is-refused-by-name), so it is configured here.
process.env.MORNING_SUPABASE_REF = "test-plane-ref";

async function withCompanion(port, fn) {
  const server = await startCompanionServer({
    port,
    repo: process.cwd(),
    onLog: () => {},
  });
  try {
    return await fn(server);
  } finally {
    await new Promise((resolve) => server.close(() => resolve()));
  }
}

describe("morning companion", () => {
  it("serves /health with repo identity and tools", async () => {
    const port = COMPANION_PORT + 77;
    await withCompanion(port, async () => {
      const res = await fetch(`http://127.0.0.1:${port}/health`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.service, "morning-companion");
      assert.ok(body.companion_nonce);
      assert.ok(body.repo);
      assert.ok(typeof body.repo_identity === "string");
      assert.ok(Array.isArray(body.tools));
    });
  });

  it("rejects /pair without fields (410 pair_removed since SEC-05: rejected with them too)", async () => {
    const port = COMPANION_PORT + 78;
    await withCompanion(port, async () => {
      const health = await (await fetch(`http://127.0.0.1:${port}/health`)).json();
      const res = await fetch(`http://127.0.0.1:${port}/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspace_id: "ws",
          companion_nonce: health.companion_nonce,
        }),
      });
      assert.equal(res.status, 410);
      const body = await res.json();
      assert.equal(body.reason, "pair_removed");
    });
  });
});

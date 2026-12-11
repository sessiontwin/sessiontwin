/**
 * A POST GOES OUT UNDER THE KEY THE USER CONNECTED — NEVER UNDER THE DEPLOYMENT'S.
 *
 * docs/SOCIAL-SUPER-AGENT.md §6 (BYOK: "SessionTwin does not post as
 * SessionTwin") and the connect copy in src/lib/social-presentation.js ("not as
 * SessionTwin").
 *
 * The scar (audit F41, 2026-09-29): `social_connect_key` checks the founder's own
 * publisher key and seals it into `social_account.token_ciphertext`, and then
 * nothing ever opened it again. `resolveAdapter()` built its Bearer from the
 * deployment-wide AYRSHARE_API_KEY, so once an operator set that variable every
 * workspace's post was authenticated as the operator. When the publisher lists
 * linked accounts as plain strings, `external_id` is null and the request went
 * out with no profile at all — straight onto the operator key's own pages.
 *
 * Executed, not read: the REAL `publishPost` drives the REAL `resolveAdapter`
 * through a recording fetch, and every assertion is on the request that would
 * have left the building.
 */
import { it, before, after } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pub = await import(pathToFileURL(join(ROOT, "functions/_shared/social-publish-edge.ts")).href);
const adapterMod = await import(pathToFileURL(join(ROOT, "functions/_shared/social-adapter-edge.ts")).href);
const acct = await import(pathToFileURL(join(ROOT, "functions/_shared/social-account-edge.ts")).href);

const OPERATOR_KEY = "OPERATOR-DEPLOYMENT-KEY";
const POST = { id: "p1", body: "tenant text", networks: ["linkedin"], media_urls: [] };

/** A publisher that records what it was sent and always answers Live. */
function recordingFetch() {
  const seen = [];
  const impl = async (url, init) => {
    seen.push({
      url: String(url),
      auth: init?.headers?.Authorization ?? null,
      body: JSON.parse(String(init?.body || "{}")),
    });
    return new Response(
      JSON.stringify({ postIds: [{ id: `post-${seen.length}`, postUrl: `https://example.test/${seen.length}` }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  return { seen, impl };
}

/** The row social_connect_key writes, built from the publisher's own answer. */
async function connectedRows(tenantKey, userPayload) {
  const linked = adapterMod.readLinkedAccounts(200, userPayload);
  assert.equal(linked.ok, true);
  const sealed = await acct.encryptToken(tenantKey);
  return linked.accounts.map((a) => ({
    network: a.network,
    external_id: a.external_id,
    display_name: a.display_name,
    status: "connected",
    token_ciphertext: sealed,
    adapter: "ayrshare",
  }));
}

const saved = {};
before(() => {
  for (const k of ["AYRSHARE_API_KEY", "SOCIAL_ACCOUNT_SECRET"]) saved[k] = process.env[k];
  process.env.AYRSHARE_API_KEY = OPERATOR_KEY;
  process.env.SOCIAL_ACCOUNT_SECRET = "test-only-secret";
});
after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("the publish request carries the key the user connected", () => {
  it("A · plain-string accounts: the Bearer is theirs, not the deployment's", async () => {
    const accounts = await connectedRows("TENANT-A-OWN-KEY", { activeSocialAccounts: ["linkedin"] });
    const { seen, impl } = recordingFetch();
    const outcome = await pub.publishPost({
      post: POST, accounts, networks: ["linkedin"], adapter: adapterMod.resolveAdapter(impl),
    });
    assert.equal(seen.length, 1, "exactly one request reaches the publisher");
    assert.equal(seen[0].auth, "Bearer TENANT-A-OWN-KEY");
    assert.notEqual(seen[0].auth, `Bearer ${OPERATOR_KEY}`, "posted as the operator");
    assert.equal(outcome.status, "live");
  });

  it("B · two companies on one deployment each post under their own key", async () => {
    const a = await connectedRows("TENANT-A-OWN-KEY", { activeSocialAccounts: ["linkedin"] });
    const b = await connectedRows("TENANT-B-OWN-KEY", { activeSocialAccounts: ["linkedin"] });
    const { seen, impl } = recordingFetch();
    const adapter = adapterMod.resolveAdapter(impl);
    await pub.publishPost({ post: POST, accounts: a, networks: ["linkedin"], adapter });
    await pub.publishPost({ post: { ...POST, body: "other company" }, accounts: b, networks: ["linkedin"], adapter });
    assert.deepEqual(seen.map((s) => s.auth), ["Bearer TENANT-A-OWN-KEY", "Bearer TENANT-B-OWN-KEY"]);
  });

  it("C · the network's userId is not sent as a publisher profile key", async () => {
    const accounts = await connectedRows("TENANT-A-OWN-KEY", {
      activeSocialAccounts: [{ platform: "linkedin", userId: "li-123", displayName: "Acme" }],
    });
    const { seen, impl } = recordingFetch();
    await pub.publishPost({
      post: POST, accounts, networks: ["linkedin"], adapter: adapterMod.resolveAdapter(impl),
    });
    assert.equal(seen[0].auth, "Bearer TENANT-A-OWN-KEY");
    assert.equal(seen[0].body.profileKey, undefined, "li-123 is a LinkedIn user id, not a profile key");
  });

  it("D · no readable credential: nothing is sent, and it never falls back to the deployment key", async () => {
    for (const token_ciphertext of [null, "", "not-a-sealed-value"]) {
      const { seen, impl } = recordingFetch();
      const outcome = await pub.publishPost({
        post: POST,
        accounts: [{ network: "linkedin", status: "connected", external_id: null, token_ciphertext }],
        networks: ["linkedin"],
        adapter: adapterMod.resolveAdapter(impl),
      });
      assert.equal(seen.length, 0, `a request left with ${JSON.stringify(token_ciphertext)}: ${JSON.stringify(seen)}`);
      assert.equal(outcome.status, "failed", "nothing was sent, so it is failed, not unknown");
      assert.deepEqual(outcome.reconnect, ["linkedin"], "the user is asked to reconnect the account");
    }
  });

  it("E · with no publisher on the deployment, there is still no adapter", () => {
    const k = process.env.AYRSHARE_API_KEY;
    delete process.env.AYRSHARE_API_KEY;
    try {
      assert.equal(adapterMod.resolveAdapter(recordingFetch().impl), null);
    } finally {
      process.env.AYRSHARE_API_KEY = k;
    }
  });
});

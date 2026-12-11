/**
 * A KEY THAT CONNECTED HALF ITS NETWORKS SAYS WHICH HALF.
 *
 * `social_connect_key` verifies their publisher key, then writes one
 * `social_account` row per network the publisher reports — sealed credential,
 * `status: "connected"`. The writes are a loop, and the refusal for a failed
 * write said "<network> could not be saved, so this key was not connected" —
 * while every network written before it in the same loop was already
 * connected, carrying their credential, able to post under the company's name.
 * Measured on the real handler: the publisher reports linkedin and x, the x
 * write fails, and the answer says the key was not connected while the
 * linkedin row reads connected.
 *
 * The answer now matches the rows: it lists what IS connected with this key
 * and what was NOT saved, and says nothing about the key as a whole. Every
 * network the reply calls connected has a connected row carrying a
 * credential; every network it lists as failed has none from this key.
 *
 * Measured on the REAL handler under Deno with `Deno.serve` intercepted,
 * against `test/harness/supabase-plane/supabase-fake.js` wrapped by
 * `workspace-probe-kit.mjs`'s fault switch. `denoAvailable: false` means
 * nothing ran: NOT_MEASURED.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..");
const BASE = pathToFileURL(REPO_ROOT + "/").href;
const CONFIG = join(REPO_ROOT, "test", "harness", "supabase-plane", "deno.json");

const PROBE = `
const BASE = ${JSON.stringify(BASE)};
const fake = await import(BASE + "test/harness/supabase-plane/supabase-fake.js");
const kit = await import(BASE + "test/harness/supabase-plane/workspace-probe-kit.mjs");
const { resetSupabaseFake, seedWorkspace, dump } = fake;

const handler = await kit.loadWorkspaceHandler("half-connected-key");
const call = kit.workspaceCaller(handler);
const { setFaults, fired } = kit.faultableClient();
Deno.env.set("AYRSHARE_API_KEY", "fake-publisher-key");
Deno.env.set("SOCIAL_ACCOUNT_SECRET", "probe-only-secret");

/* The publisher's answer for their key: two linked accounts, linkedin first. */
globalThis.fetch = async (url) => {
  if (String(url) !== "https://api.ayrshare.com/api/user") throw new Error("probe: unexpected fetch " + url);
  return new Response(JSON.stringify({
    activeSocialAccounts: [
      { platform: "linkedin", userId: "li-1", displayName: "Acme" },
      { platform: "x", userId: "x-1", displayName: "acme" },
    ],
  }), { status: 200, headers: { "content-type": "application/json" } });
};

const OWNER = "founder@example.com";

async function scenario(failNetwork) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  setFaults(failNetwork
    ? [{ table: "social_account", op: "upsert", when: ({ payload }) => payload?.network === failNetwork }]
    : []);
  const res = await call({ action: "social_connect_key", workspace_id: ws.id, api_key: "their-key" }, OWNER);
  const faultFired = fired()[0]?.fired || 0;
  setFaults([]);
  return {
    status: res.status,
    ok: res.body.ok ?? null,
    error: res.body.error ?? null,
    reason: res.body.reason ?? null,
    accounts: (res.body.accounts || []).map((a) => ({ network: a.network, status: a.status })),
    failed: res.body.failed || null,
    faultFired,
    rows: dump("social_account").map((r) => ({
      network: r.network, status: r.status, has_credential: Boolean(r.token_ciphertext),
    })),
  };
}

const R = { second: await scenario("x"), first: await scenario("linkedin"), control: await scenario(null) };
console.log(JSON.stringify(R));
`;

const dir = mkdtempSync(join(tmpdir(), "half-connected-key-"));
writeFileSync(join(dir, "probe.mjs"), PROBE);
let denoAvailable = true;
let R = null;
try {
  const out = execFileSync(
    "deno",
    ["run", "-A", "--quiet", "--no-lock", "--config", CONFIG, join(dir, "probe.mjs")],
    { cwd: REPO_ROOT, encoding: "utf8", timeout: 170_000, stdio: ["ignore", "pipe", "pipe"] },
  );
  R = JSON.parse(out.trim().split("\n").pop());
} catch (err) {
  if (/ENOENT|not found/i.test(String(err?.message)) && !err?.stderr) denoAvailable = false;
  else throw new Error(`${err?.message}\n--- probe stderr ---\n${err?.stderr || ""}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const connectedRows = (s) => s.rows.filter((r) => r.status === "connected" && r.has_credential).map((r) => r.network).sort();

/** The claim the reply makes, read against the rows the handler left. */
function assertReplyMatchesRows(s, label) {
  const claimedConnected = s.accounts.filter((a) => a.status === "connected").map((a) => a.network).sort();
  assert.deepEqual(
    claimedConnected, connectedRows(s),
    `${label}: the reply's connected list does not match the connected rows: ${JSON.stringify(s)}`,
  );
  for (const f of s.failed || []) {
    assert.ok(
      !connectedRows(s).includes(f.network),
      `${label}: ${f.network} is reported not saved but its row is connected: ${JSON.stringify(s)}`,
    );
  }
  if (connectedRows(s).length) {
    assert.doesNotMatch(
      String(s.error || ""), /this key was not connected/i,
      `${label}: told the key was not connected while ${connectedRows(s).join(", ")} is: ${s.error}`,
    );
  }
}

describe("the probe ran at all", () => {
  it("deno is installed, or every assertion below is NOT_MEASURED", () => {
    assert.ok(denoAvailable, "deno is not installed — this file proved nothing");
  });
  it("the faults fired where they were aimed", () => {
    assert.ok(R.second.faultFired >= 1, JSON.stringify(R.second));
    assert.ok(R.first.faultFired >= 1, JSON.stringify(R.first));
  });
});

describe("the second network's write fails after the first was connected", () => {
  it("the fixture really is half-connected: linkedin connected, x not", () => {
    assert.deepEqual(connectedRows(R.second), ["linkedin"], JSON.stringify(R.second));
  });

  it("the reply is not ok, and names the failed write", () => {
    assert.notEqual(R.second.ok, true, JSON.stringify(R.second));
    assert.equal(R.second.status, 500);
    assert.equal(R.second.reason, "social_account_write_failed");
  });

  it("what the reply claims is what the rows say", () => {
    assertReplyMatchesRows(R.second, "x failed");
  });

  it("it lists x as not saved and linkedin as connected", () => {
    assert.deepEqual((R.second.failed || []).map((f) => f.network), ["x"], JSON.stringify(R.second));
    assert.deepEqual(R.second.accounts.map((a) => a.network), ["linkedin"]);
  });
});

describe("the FIRST network's write fails", () => {
  it("what the reply claims is what the rows say", () => {
    assertReplyMatchesRows(R.first, "linkedin failed");
    assert.deepEqual((R.first.failed || []).map((f) => f.network), ["linkedin"], JSON.stringify(R.first));
  });
});

describe("CONTROL — nothing fails", () => {
  it("both networks connected, ok, and the reply lists both", () => {
    assert.equal(R.control.status, 200, JSON.stringify(R.control));
    assert.equal(R.control.ok, true);
    assert.deepEqual(connectedRows(R.control), ["linkedin", "x"]);
    assertReplyMatchesRows(R.control, "control");
  });
});

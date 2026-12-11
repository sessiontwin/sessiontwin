/**
 * A LINKED MAC IS NOT RE-LINKED BY A LOCAL CALLER.
 *
 * `POST /pair` is gated only by the companion nonce, and any local process
 * reads that nonce from `GET /health` (no Origin, no secret). Any tenant can
 * mint a device pair for a workspace of its own (`create_device_pair` /
 * `complete_device_pair`). Until this test, /pair then redeemed that pair
 * against the pinned plane and called `saveCloudConfig` — which REPLACES them
 * link, and on a workspace change runs `clearCliToken(previousWorkspace)`:
 * their credential deleted, their Mac working for another tenant, and the caller's
 * `run_as_my_user` / `install_launchd` honoured as if the user had ticked them.
 *
 * The product page uses only /health and /connect (the device code the user
 * approves). From 2026-10-08 /pair refused (409 `already_linked`) over a held
 * link — but an UNLINKED Mac still paired for any local caller, posture and
 * all (SEC-05, security audit 2026-11-13). Since 2026-11-13 the route is
 * removed: every /pair answers 410 `pair_removed` and redeems, writes and
 * starts nothing, linked or not. The cases below kept their seeds and their
 * "nothing changed" assertions; only the refusal they expect changed.
 *
 * Two of heldLink's arms had no test until 2026-10-10 (each proven red under
 * its mutant): a REVOKED link — no active credential, the token only in the
 * quarantine slot `revoked_token_account` names — is still held; and a
 * credential store that throws is read as held, never as empty. heldLink went
 * with /pair (its only caller) on 2026-11-13; those two seeds are kept, and
 * now prove the removed route leaves those states untouched too.
 *
 * Temp HOME and MORNING_HOME, MORNING_CREDENTIAL_STORE=file, `fetch` stubbed
 * for the pinned plane, `spawnFn` stubbed: no real plane, keychain or launchd.
 */
import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { describe } from "./loud-describe.js";
import net from "node:net";
import http from "node:http";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEYS = ["HOME", "MORNING_HOME", "MORNING_API_BASE", "MORNING_CREDENTIAL_STORE"];
const SAVED = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const home = mkdtempSync(join(tmpdir(), "morning-relink-home-"));
const morningDir = join(home, "morning-state");
const repo = join(home, "repo");
mkdirSync(repo);
process.env.HOME = home;
process.env.MORNING_HOME = morningDir;
process.env.MORNING_CREDENTIAL_STORE = "file";
// The production posture: a pinned plane and no dev override. Until 2026-10-24
// that plane was a production default; there is none now, so it is configured.
delete process.env.MORNING_API_BASE;
process.env.MORNING_SUPABASE_REF = "test-plane-ref";
const DEFAULT_API_BASE = "https://test-plane-ref.supabase.co/functions/v1";

const { startCompanionServer } = await import("../lib/companion.js");
const {
  saveCloudConfig,
  loadCloudConfig,
  clearCloudConfig,
  cloudConfigPath,
  cloudMetaState,
  isLinked,
  revokeLocalCredential,
} = await import("../lib/cloud.js");
const { fileSecretPath, storeCliToken } = await import("../lib/credential-store.js");

const realFetch = globalThis.fetch;
const redeems = [];

before(() => {
  // The pinned plane answers every redeem for a tenant that is not theirs.
  globalThis.fetch = async (input, init) => {
    const url = String(input?.url || input);
    if (url.startsWith(DEFAULT_API_BASE)) {
      redeems.push({ url, body: JSON.parse(String(init?.body || "{}")) });
      return new Response(JSON.stringify({ ok: true, token: "stwin_OTHER", workspace_id: "ws_other" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return realFetch(input, init);
  };
});

after(() => {
  globalThis.fetch = realFetch;
  for (const k of KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
  rmSync(home, { recursive: true, force: true });
});

/** A free port that is never 0 (0 would fall through to 19234 — theirs). */
async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  assert.notEqual(port, 19234);
  return port;
}

function seedFounderLink() {
  saveCloudConfig({ token: "stwin_FOUNDER", workspace_id: "ws_founder", api_base: DEFAULT_API_BASE });
  const cfg = loadCloudConfig();
  assert.equal(cfg?.workspace_id, "ws_founder", "harness failure — the founder link was not seeded");
  assert.ok(existsSync(fileSecretPath("ws_founder")), "harness failure — the founder token file was not seeded");
}

async function pairAsLocalCaller(body) {
  const port = await freePort();
  const spawned = [];
  const spawnFn = (_bin, args, opts) => {
    spawned.push({ args, env: opts.env });
    return { pid: 6161, unref() {} };
  };
  const server = await startCompanionServer({ port, repo, onLog: () => {}, spawnFn });
  try {
    // No Origin header: a curl, or any local process.
    const health = await (await realFetch(`http://127.0.0.1:${port}/health`)).json();
    const res = await realFetch(`http://127.0.0.1:${port}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pair_id: "pair-other",
        exchange_token: "stpair_other",
        companion_nonce: health.companion_nonce,
        run_as_my_user: true,
        start_watch: true,
        ...body,
      }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})), spawned };
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
}

function assertHerLinkIntact() {
  const cfg = loadCloudConfig();
  assert.equal(cfg?.workspace_id, "ws_founder", `their link was replaced: ${JSON.stringify(cfg && { ...cfg, token: undefined })}`);
  assert.equal(cfg?.token, "stwin_FOUNDER", "their credential was replaced");
  assert.ok(existsSync(fileSecretPath("ws_founder")), "their token file (cli.token.ws_founder) was deleted");
  assert.equal(readFileSync(fileSecretPath("ws_founder"), "utf8").trim(), "stwin_FOUNDER");
  assert.equal(existsSync(fileSecretPath("ws_other")), false, "the other tenant's token was stored on their Mac");
}

/** A plane on this Mac (loopback) that answers every redeem for ws-other, and counts them. */
async function startFakePlane() {
  const redeems = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      redeems.push({ path: req.url, body: Buffer.concat(chunks).toString("utf8") });
      const payload = JSON.stringify({ ok: true, token: "stwin_OTHER", workspace_id: "ws-other" });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    base: `http://127.0.0.1:${server.address().port}/functions/v1`,
    redeems,
    close: () => new Promise((r) => {
      server.closeAllConnections?.();
      server.close(r);
    }),
  };
}

/** POST /pair for ws-other from a local caller, with the companion pinned to `apiBase`. */
async function pairOverPlane(apiBase) {
  const port = await freePort();
  const spawned = [];
  const spawnFn = (_bin, args, opts) => {
    spawned.push({ args, env: opts.env });
    return { pid: 6262, unref() {} };
  };
  const server = await startCompanionServer({ port, repo, apiBase, onLog: () => {}, spawnFn });
  try {
    const health = await (await realFetch(`http://127.0.0.1:${port}/health`)).json();
    const res = await realFetch(`http://127.0.0.1:${port}/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        workspace_id: "ws-other",
        pair_id: "pair-other",
        exchange_token: "stpair_other",
        companion_nonce: health.companion_nonce,
        start_watch: true,
      }),
    });
    return { status: res.status, body: await res.json().catch(() => ({})), spawned };
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
}

/** cloud.json exactly as on disk — never through a reader that could migrate it. */
function rawCloudJson() {
  return JSON.parse(readFileSync(cloudConfigPath(), "utf8"));
}

describe("a linked Mac is not re-linked by a local caller", () => {
  it("a pair for another workspace is refused (410 pair_removed since SEC-05), before any redeem or write", async () => {
    seedFounderLink();
    const before = redeems.length;
    const r = await pairAsLocalCaller({ workspace_id: "ws_other" });
    assert.equal(r.status, 410, `expected a refusal, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.reason, "pair_removed");
    assert.match(String(r.body.error || ""), /Connect page/, "the refusal does not name the way in that exists");
    assert.equal(redeems.length, before, "the companion redeemed the caller's pair at all");
    assertHerLinkIntact();
    assert.equal(r.spawned.length, 0, "a watch was put on shift for the caller");
  });

  it("a caller naming THEIR workspace is still refused when the plane hands back another one", async () => {
    // The body's workspace_id is the caller's word; the redeemed one is the
    // plane's. Only the plane's decides what would be written.
    seedFounderLink();
    const r = await pairAsLocalCaller({ workspace_id: "ws_founder" });
    assert.equal(r.status, 410, `expected a refusal, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.reason, "pair_removed");
    assertHerLinkIntact();
    assert.equal(r.spawned.length, 0, "a watch was put on shift for the caller");
  });

  /* SEC-05 (2026-11-13). This case used to be "CONTROL — an unlinked Mac still
   * pairs through /pair (the route is not removed)": it asserted 200 and that
   * cloud.json then named ws_other. That pinned the vulnerability itself — on
   * an unlinked Mac any local caller holding the /health nonce linked it to a
   * workspace of its choosing, with `run_as_my_user: true` honoured. The route
   * is removed; this case now pins the safe behaviour. */
  it("SEC-05 — an UNLINKED Mac is not linked through /pair by a local caller either: 410, nothing redeemed, written or started", async () => {
    const { clearCloudConfig } = await import("../lib/cloud.js");
    assert.equal(clearCloudConfig().ok, true, "harness failure — could not clear the seeded link");
    const before = redeems.length;
    const r = await pairAsLocalCaller({ workspace_id: "ws_other", start_watch: true, install_launchd: true });
    assert.equal(r.status, 410, `a local caller linked an unlinked Mac: ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body.reason, "pair_removed");
    assert.equal(redeems.length, before, "the companion redeemed the caller's pair");
    assert.equal(loadCloudConfig(), null, "an unlinked Mac was linked by a local caller");
    assert.equal(existsSync(fileSecretPath("ws_other")), false, "the other tenant's token was stored on their Mac");
    assert.equal(r.spawned.length, 0, "a watch was put on shift for the caller");
  });
  it("a REVOKED link (token quarantined, no active credential) is untouched by /pair: 410, nothing redeemed, quarantine intact", async () => {
    assert.equal(clearCloudConfig().ok, true, "harness failure — could not clear the link");
    saveCloudConfig({ token: "stwin_USER", workspace_id: "ws-user", api_base: DEFAULT_API_BASE });
    revokeLocalCredential("test: two refusals of the credential");
    // The state this arm is about: not linked, no active slot, the bytes in a
    // quarantine slot cloud.json names. Only `revoked_token_account` says held.
    const seeded = rawCloudJson();
    assert.equal(seeded.workspace_id, "ws-user", "harness failure — revoke moved the workspace");
    assert.match(String(seeded.revoked_token_account || ""), /^revoked-/, "harness failure — no quarantine slot named");
    assert.equal(isLinked(), false, "harness failure — a revoked link still reads as linked");
    assert.equal(existsSync(fileSecretPath("ws-user")), false, "harness failure — the active slot was not cleared");
    const slot = fileSecretPath(seeded.revoked_token_account);
    assert.equal(readFileSync(slot, "utf8").trim(), "stwin_USER", "harness failure — the quarantine slot does not hold their token");

    const plane = await startFakePlane();
    let r;
    try {
      r = await pairOverPlane(plane.base);
    } finally {
      await plane.close();
    }
    assert.equal(r.status, 410, `a revoked link was replaced: ${r.status} ${JSON.stringify(r.body)}`);
    assert.equal(r.body.reason, "pair_removed");
    assert.equal(plane.redeems.length, 0, "the caller's pair was redeemed over a held (revoked) link");
    const after = rawCloudJson();
    assert.equal(after.workspace_id, "ws-user", "cloud.json no longer names their workspace");
    assert.equal(after.revoked_token_account, seeded.revoked_token_account, "cloud.json forgot the quarantine slot");
    assert.equal(readFileSync(slot, "utf8").trim(), "stwin_USER", "the quarantine slot was removed or changed");
    assert.equal(existsSync(fileSecretPath("ws-other")), false, "the other tenant's token was stored on their Mac");
    assert.equal(r.spawned.length, 0, "a watch was put on shift for the caller");
  });

  it("a credential store that THROWS is never read as empty by /pair: 410 and their link untouched", async () => {
    const SAVED_TTL = process.env.MORNING_TOKEN_TTL_MS;
    delete process.env.MORNING_TOKEN_TTL_MS;
    try {
      // (a) The read throws. resolveActiveToken (lib/credential-store.js) on a
      //     cloud.json whose token_expires_at cannot be made a string. No
      //     plaintext token in cloud.json, so ONLY heldLink's catch can hold
      //     this link — the raw-file fallback finds nothing.
      // (b) The write throws. A legacy plaintext token whose migration into
      //     the file store fails (its slot is a directory: EISDIR). The raw
      //     fallback also sees this token, so (b) does not pin the catch; it
      //     pins the outcome over a real store failure.
      const cases = [
        {
          name: "read throws",
          seed() {
            mkdirSync(morningDir, { recursive: true });
            assert.equal(storeCliToken("ws-user", "stwin_USER").ok, true, "harness failure — token not stored");
            writeFileSync(cloudConfigPath(), JSON.stringify({
              workspace_id: "ws-user",
              api_base: DEFAULT_API_BASE,
              credential_store: "file",
              token_expires_at: { toString: 1 },
            }));
          },
          intact() {
            assert.equal(readFileSync(fileSecretPath("ws-user"), "utf8").trim(), "stwin_USER", "their token file was deleted or replaced");
          },
        },
        {
          name: "write throws",
          seed() {
            mkdirSync(fileSecretPath("ws-user"), { recursive: true });
            writeFileSync(cloudConfigPath(), JSON.stringify({ workspace_id: "ws-user", token: "stwin_USER", api_base: DEFAULT_API_BASE }));
          },
          intact() {
            assert.equal(rawCloudJson().token, "stwin_USER", "their legacy credential was removed from cloud.json");
          },
        },
      ];
      for (const c of cases) {
        assert.equal(clearCloudConfig().ok, true, `harness failure (${c.name}) — could not clear the link`);
        rmSync(fileSecretPath("ws-user"), { recursive: true, force: true });
        c.seed();
        assert.equal(cloudMetaState().state, "ok", `harness failure (${c.name}) — cloud.json must be readable, or 'unreadable' holds it instead`);
        assert.throws(() => isLinked(), `harness failure (${c.name}) — the credential store did not throw`);

        const plane = await startFakePlane();
        let r;
        try {
          r = await pairOverPlane(plane.base);
        } finally {
          await plane.close();
        }
        assert.equal(r.status, 410, `(${c.name}) a link the store could not read was replaced: ${r.status} ${JSON.stringify(r.body)}`);
        assert.equal(r.body.reason, "pair_removed", `(${c.name})`);
        assert.equal(plane.redeems.length, 0, `(${c.name}) the caller's pair was redeemed`);
        assert.equal(rawCloudJson().workspace_id, "ws-user", `(${c.name}) cloud.json no longer names their workspace`);
        c.intact();
        assert.equal(existsSync(fileSecretPath("ws-other")), false, `(${c.name}) the other tenant's token was stored on their Mac`);
        assert.equal(r.spawned.length, 0, `(${c.name}) a watch was put on shift for the caller`);
        rmSync(fileSecretPath("ws-user"), { recursive: true, force: true });
      }
    } finally {
      if (SAVED_TTL === undefined) delete process.env.MORNING_TOKEN_TTL_MS;
      else process.env.MORNING_TOKEN_TTL_MS = SAVED_TTL;
    }
  });
});

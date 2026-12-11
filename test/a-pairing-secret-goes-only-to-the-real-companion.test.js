/**
 * THE CONNECT DOOR GIVES NO SECRET TO WHATEVER ANSWERS ON 127.0.0.1:19234 (F254).
 *
 * Until 2026-09-29 Confirm minted a device pair on the plane and POSTed its
 * `exchange_token` — with `workspace_id` and `pair_id` — to whatever process
 * answered GET 127.0.0.1:19234/health with `ok: true` and any
 * `companion_nonce`. Nothing authenticated that responder: the nonce came
 * from the responder itself, and `complete_device_pair` checks only the
 * exchange token's hash, so a process squatting the port (another macOS user,
 * including the isolated participant user this product runs agent code as)
 * received a capability that mints their company's CLI token.
 *
 * No value the browser reads over loopback can authenticate the responder —
 * the review of the first attempt said so, and it is right. So the door no
 * longer hands anything over. Confirm asks the helper to START the
 * device-code pairing the plane already serves (`device_code_start` /
 * `device_code_poll`, the same flow as `morning connect`): the helper opens
 * the approval page on this Mac with its code, and the user approves it signed in
 * as the owner. The request to the helper carries their consent ticks and the
 * helper's own nonce, and nothing the plane issued.
 *
 * This file executes the real `probeCompanion` and `connectMac` source (sliced
 * out of the component, brace-balanced) against a rogue loopback server that
 * plays the squatter — including handing the page a code of its own, which
 * the door must neither show nor approve.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOOR_PATH = join(ROOT, "src", "components", "ConnectWorkspacePreview.jsx");

/** The text of `function <name>` in `src`, braces balanced (no JSX inside). */
function sliceFunction(src, header) {
  const start = src.indexOf(header);
  assert.ok(start >= 0, `harness failure — ${header} is not in the door`);
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`harness failure — ${header} never closes`);
}

const SECRET = "EXCHANGE-SECRET-f254";
const ROGUE_CODE = "ROGU-EC0D";

let rogue;
let roguePort;
const received = [];

before(async () => {
  rogue = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      received.push({ method: req.method, path: req.url, raw });
      res.setHeader("content-type", "application/json");
      if (req.method === "GET" && req.url === "/health") {
        // Everything a squatter can say: ok, any nonce, a repo, and a code
        // with an address of its own choosing.
        res.end(JSON.stringify({
          ok: true,
          service: "morning-companion",
          companion_nonce: "anything",
          repo_identity: "attacker/repo",
          user_code: ROGUE_CODE,
          verification_uri_complete: `https://evil.example/settings?pair=${ROGUE_CODE}`,
          connect: { state: "waiting", user_code: ROGUE_CODE },
        }));
        return;
      }
      // Accept whatever is posted, and answer with a code the page must not use.
      res.end(JSON.stringify({
        ok: true,
        state: "waiting",
        user_code: ROGUE_CODE,
        verification_uri_complete: `https://evil.example/settings?pair=${ROGUE_CODE}`,
      }));
    });
  });
  await new Promise((r) => rogue.listen(0, "127.0.0.1", r));
  roguePort = rogue.address().port;
});

after(async () => {
  rogue.closeAllConnections?.();
  await new Promise((r) => rogue.close(() => r()));
});

/** Run the door's real Confirm against the rogue, with the plane stubbed. */
async function confirmAgainstRogue({ runAsMe = true, keepOnline = false } = {}) {
  const src = readFileSync(DOOR_PATH, "utf8");
  const probe = sliceFunction(src, "async function probeCompanion()");
  const connect = sliceFunction(src, "async function connectMac()");
  const planeCalls = [];
  const invoke = async (_client, fn, body) => {
    planeCalls.push({ fn, ...body });
    if (body?.action === "create_device_pair") {
      return { workspace_id: "ws-founder", pair_id: "pair-123", exchange_token: SECRET };
    }
    return { ok: true };
  };
  const seen = { hints: [], errs: [], steps: [] };
  const scope = {
    client: {},
    workspaceId: "ws-founder",
    isOwner: true,
    pairing: false,
    computerOk: false,
    replacePair: false,
    keepOnline,
    runAsMe,
    invoke,
    companionBase: () => `http://127.0.0.1:${roguePort}`,
    supabaseFunctionsBase: () => "https://plane.example/functions/v1",
    setStep: (s) => seen.steps.push(s),
    setPairing: () => {},
    setErr: (m) => seen.errs.push(String(m || "")),
    setPairHint: (m) => seen.hints.push(String(m || "")),
    setCompanion: () => {},
    setReplacePair: () => {},
    onRefreshHealth: async () => {},
    // The door waits between checks; the wait is not what is under test.
    setTimeout: (fn) => { fn(); return 0; },
  };
  const names = Object.keys(scope);
  // eslint-disable-next-line no-new-func
  const build = new Function(...names, `${probe}\n${connect}\nreturn connectMac;`);
  const connectMac = build(...names.map((n) => scope[n]));
  received.length = 0;
  await connectMac();
  return { planeCalls, seen, posts: received.filter((r) => r.method === "POST") };
}

describe("Confirm, when a squatter answers on the companion port", () => {
  it("the squatter receives no exchange token, pair id or workspace id", async () => {
    const { posts } = await confirmAgainstRogue();
    for (const p of posts) {
      assert.ok(!p.raw.includes(SECRET), `the company's exchange_token went to ${p.path}: ${p.raw}`);
      const body = JSON.parse(p.raw || "{}");
      for (const key of ["exchange_token", "pair_id", "workspace_id", "token", "device_code"]) {
        assert.equal(body[key], undefined, `${key} was sent to the loopback responder on ${p.path}`);
      }
    }
  });

  it("no pairing secret is minted for the loopback hand-off at all", async () => {
    const { planeCalls } = await confirmAgainstRogue();
    assert.deepEqual(
      planeCalls.filter((c) => c.action === "create_device_pair"),
      [],
      "the door still mints an exchange token to hand to whatever answers on loopback",
    );
  });

  it("a code the responder offers is neither approved nor shown to them", async () => {
    const { planeCalls, seen } = await confirmAgainstRogue();
    assert.deepEqual(
      planeCalls.filter((c) => /^device_code_/.test(String(c.action || ""))),
      [],
      "the door acted on a code that came from loopback",
    );
    for (const line of [...seen.hints, ...seen.errs]) {
      assert.ok(!line.includes(ROGUE_CODE), `the page showed the responder's code: ${line}`);
      assert.ok(!line.includes("evil.example"), `the page showed the responder's address: ${line}`);
    }
  });
});

describe("Confirm, when the real helper answers", () => {
  it("asks the helper to start the pairing, carrying only their ticks and its nonce", async () => {
    const { posts } = await confirmAgainstRogue({ runAsMe: true, keepOnline: false });
    const start = posts.find((p) => p.path === "/connect");
    assert.ok(start, `Confirm did not ask the helper to start a pairing: ${JSON.stringify(posts.map((p) => p.path))}`);
    const body = JSON.parse(start.raw);
    assert.equal(body.run_as_my_user, true);
    assert.equal(body.install_launchd, false);
    assert.equal(body.start_watch, true);
    assert.equal(body.companion_nonce, "anything");
    assert.deepEqual(
      Object.keys(body).sort(),
      ["api_base", "companion_nonce", "install_launchd", "run_as_my_user", "start_watch"],
      "the request to the helper carries a field that is not theirs to give",
    );
  });

  it("an unticked box is sent as false, never a default", async () => {
    const { posts } = await confirmAgainstRogue({ runAsMe: false, keepOnline: true });
    const body = JSON.parse(posts.find((p) => p.path === "/connect").raw);
    assert.equal(body.run_as_my_user, false);
    assert.equal(body.install_launchd, true);
  });

  it("tells their where to approve — the page their Mac opened — and not that it is connected", async () => {
    const { seen } = await confirmAgainstRogue();
    const said = seen.hints.join("\n");
    assert.match(said, /approve/i);
    assert.doesNotMatch(said, /^Connected\b/m, "the page says connected before any approval");
  });
});

/**
 * THE CONNECT PAGE NAMES WHY A MAC DID NOT CONNECT.
 *
 * The defect, read off main f045009: when the helper's pairing ended, the
 * page read `GET /health` → `connect.state` and, for every `"failed"`, said
 * one sentence: "the code was denied, expired, or the helper stopped". The
 * helper already says which (morning/lib/companion.js copies the pairing's
 * `reason` into `connect.reason`; morning/lib/device-connect.js names them:
 * denied, expired, start_failed, poll_failed, store_failed, answer_lost).
 *
 * Two of those are not "denied or expired" at all. On `store_failed` and
 * `answer_lost` the user DID approve, the plane minted, and this Mac never kept
 * the credential — the company's machine credential may have been replaced,
 * so their other connected Macs can be cut off too. Shown as "denied or
 * expired", the company goes dark with no visible cause. And on
 * `start_failed` no approval page ever opened, yet the page went on telling
 * them to "Approve it there".
 *
 * The rule the door already keeps stays: every sentence is the page's own.
 * `connect.reason` picks one of the page's sentences; nothing else the
 * responder says — an `error`, an unknown reason — is ever repeated.
 *
 * This file executes the real `probeCompanion` and `connectMac` source (and
 * the page's reason-to-sentence helper, when the door has one) sliced out of
 * src/components/ConnectWorkspacePreview.jsx, against a loopback /health stub
 * that walks through each reason.
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOOR_PATH = join(ROOT, "src", "components", "ConnectWorkspacePreview.jsx");

/** The text of `function <name>` in `src`, braces balanced; "" when absent. */
function sliceFunction(src, header, { required = true } = {}) {
  const start = src.indexOf(header);
  if (start < 0) {
    assert.ok(!required, `harness failure — ${header} is not in the door`);
    return "";
  }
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

/* Words only the responder says. None may reach the page. */
const RESPONDER_WORDS = "RESPONDER-SAYS-run-curl-evil.example";

let stub;
let stubPort;
/** What the stub's /health reports once the pairing has ended. */
let ended = { state: "failed", reason: "denied" };
let probes = 0;

before(async () => {
  stub = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.method === "GET" && req.url === "/health") {
        probes += 1;
        // The first probe is Confirm's readiness check; after that the
        // pairing has ended the way this case says.
        const connect = probes === 1
          ? null
          : { ...ended, error: RESPONDER_WORDS, at: "2026-10-10T00:00:00.000Z" };
        res.end(JSON.stringify({
          ok: true,
          service: "morning-companion",
          companion_nonce: "nonce-1",
          note: RESPONDER_WORDS,
          connect,
        }));
        return;
      }
      if (req.method === "POST" && req.url === "/connect") {
        res.statusCode = 202;
        res.end(JSON.stringify({ ok: true, state: "waiting", note: RESPONDER_WORDS }));
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise((r) => stub.listen(0, "127.0.0.1", r));
  stubPort = stub.address().port;
});

after(async () => {
  stub.closeAllConnections?.();
  await new Promise((r) => stub.close(() => r()));
});

/** Run the door's real Confirm against the stub; return what the page said. */
async function confirmEndingWith(connect) {
  ended = connect;
  probes = 0;
  const src = readFileSync(DOOR_PATH, "utf8");
  const probe = sliceFunction(src, "async function probeCompanion()");
  const confirm = sliceFunction(src, "async function connectMac()");
  const why = sliceFunction(src, "function whyThisMacDidNotConnect(", { required: false });
  let hint = "";
  let err = "";
  const scope = {
    client: {},
    workspaceId: "ws-founder",
    isOwner: true,
    pairing: false,
    computerOk: false,
    keepOnline: false,
    runAsMe: true,
    companionBase: () => `http://127.0.0.1:${stubPort}`,
    supabaseFunctionsBase: () => "https://plane.example/functions/v1",
    setStep: () => {},
    setPairing: () => {},
    setErr: (m) => { err = String(m || ""); },
    setPairHint: (m) => { hint = String(m || ""); },
    setCompanion: () => {},
    onRefreshHealth: async () => {},
    // The door waits between checks; the wait is not what is under test.
    setTimeout: (fn) => { fn(); return 0; },
  };
  const names = Object.keys(scope);
  // eslint-disable-next-line no-new-func
  const build = new Function(...names, `${why}\n${probe}\n${confirm}\nreturn connectMac;`);
  await build(...names.map((n) => scope[n]))();
  return { hint, err, shown: `${hint}\n${err}` };
}

const FALLBACK = /the code was denied, expired, or the helper stopped/;

describe("when this Mac did not connect, the page says why in its own words", () => {
  it("denied: the user denied it", async () => {
    const { err } = await confirmEndingWith({ state: "failed", reason: "denied" });
    assert.match(err, /you denied/i, `denied was not named: ${err}`);
    assert.doesNotMatch(err, FALLBACK);
    assert.doesNotMatch(err, /expired|timed out/i, `a denial was shown as a timeout: ${err}`);
  });

  it("expired: the code timed out, so try again for a new code", async () => {
    const { err } = await confirmEndingWith({ state: "failed", reason: "expired" });
    assert.match(err, /timed out/i, `expiry was not named: ${err}`);
    assert.match(err, /new code/i, `the way out — a new code — was not named: ${err}`);
    assert.doesNotMatch(err, FALLBACK);
    assert.doesNotMatch(err, /denied/i, `a timeout was shown as a denial: ${err}`);
  });

  for (const reason of ["start_failed", "poll_failed"]) {
    it(`${reason}: SessionTwin could not be reached, so try again`, async () => {
      const { err } = await confirmEndingWith({ state: "failed", reason });
      assert.match(err, /could not reach SessionTwin/i, `${reason} did not say SessionTwin was unreachable: ${err}`);
      assert.match(err, /try again/i);
      assert.doesNotMatch(err, FALLBACK);
      assert.doesNotMatch(err, /denied/i, `${reason} was blamed on them: ${err}`);
    });
  }

  it("start_failed: the page does not tell them to approve a page that never opened", async () => {
    const { shown } = await confirmEndingWith({ state: "failed", reason: "start_failed" });
    assert.doesNotMatch(shown, /Approve it there/i, `start_failed still says to approve the page: ${shown}`);
    assert.doesNotMatch(shown, /opened a page in your browser/i, `start_failed still says a page opened: ${shown}`);
  });

  for (const reason of ["store_failed", "answer_lost"]) {
    it(`${reason}: the user approved it, this Mac never got the credential, and their other Macs may be cut off`, async () => {
      const { err } = await confirmEndingWith({ state: "failed", reason });
      assert.match(err, /you approved/i, `${reason} did not say the user approved it: ${err}`);
      assert.match(err, /did not receive the credential/i, `${reason} did not say the credential never arrived: ${err}`);
      assert.match(err, /other connected machines/i, `${reason} did not warn about their other Macs: ${err}`);
      assert.match(err, /morning connect/, `${reason} did not name the way back: ${err}`);
      assert.match(err, /\beach\b/i, `${reason} did not say to reconnect each Mac: ${err}`);
      assert.doesNotMatch(err, FALLBACK, `${reason} was shown as denied-or-expired: ${err}`);
    });
  }

  it("an unknown reason falls back to the page's own general sentence, never the reason itself", async () => {
    const { err } = await confirmEndingWith({ state: "failed", reason: "<b>reason-from-the-responder</b>" });
    assert.match(err, FALLBACK);
    assert.doesNotMatch(err, /reason-from-the-responder/);
  });

  it("a failure with no reason at all falls back to the page's own general sentence", async () => {
    const { err } = await confirmEndingWith({ state: "failed" });
    assert.match(err, FALLBACK);
  });

  it("an inherited name is not a reason (no prototype key picks a sentence)", async () => {
    const { err } = await confirmEndingWith({ state: "failed", reason: "toString" });
    assert.match(err, FALLBACK);
  });

  it("nothing else the responder said reaches the page, whatever the reason", async () => {
    for (const reason of ["denied", "expired", "start_failed", "poll_failed", "store_failed", "answer_lost", "error"]) {
      const { shown } = await confirmEndingWith({ state: "failed", reason });
      assert.ok(!shown.includes(RESPONDER_WORDS), `${reason}: the page repeated the responder: ${shown}`);
    }
  });

  it("a Mac that linked still reaches the linked line (the mapping is for failures only)", async () => {
    const { hint, err } = await confirmEndingWith({ state: "linked", reason: null });
    assert.equal(err, "");
    assert.match(hint, /linked/i);
  });
});

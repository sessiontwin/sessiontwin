/**
 * A GATE THAT COULD NOT REACH THE SITE SAID THE SITE WAS WRONG.
 *
 * MEASURED 2026-09-18. `npm run check:prod` printed, in a founder-facing
 * summary:
 *
 *     VERDICT: FAIL — the live site contradicts the build in dist/.
 *
 * The live site had contradicted nothing. This container's egress proxy
 * refuses `sessiontwin.ai` outright — `curl` reports `CONNECT tunnel failed,
 * response 403` — so the proxy's own error page came back instead of the
 * origin's. It matches neither the gate's sentence nor the landing's markup,
 * `doorState` returned "unknown", and the caller called that a finding about
 * production.
 *
 * The cost of that sentence is not the wasted hour. It is that the next time
 * the live site really does contradict the build, this gate will have said so
 * before, about nothing, and the reader will have learned to discount it.
 *
 * EVERY TEST BELOW FEEDS AN INPUT THAT WOULD MAKE THIS STOP BEING A CHECK
 * rather than merely fail it. The gate sits in `check:prod`, which is the
 * script whose whole job is to be believed about production:
 *
 *   1. it reports a defect it did not observe   — the shipped defect. An
 *      origin that never answered is read as an origin that answered wrongly.
 *   2. it stops reporting a real one            — the mirror, and the more
 *      expensive one. If "neither page" became NOT_MEASURED across the board,
 *      a live site serving a stranger's HTML with a 200 — the case this check
 *      was written for — would go quiet. The CONTROL below is the whole
 *      reason the split is on the status and not on the body.
 *   3. it turns a red gate green                — NOT_MEASURED must keep a
 *      non-zero exit. This file already argues it: "A gate that cannot fail
 *      licenses the action it guards, so this exits 3 rather than pretending
 *      the door's silence was an answer." A fix that reached exit 0 would be
 *      a weakening wearing the vocabulary of honesty.
 *   4. the door's own status changes            — the gate page is matched by
 *      its SENTENCE, not by its status code, so a door served under any status
 *      must still read as "shut". The body patterns are tried first for
 *      exactly this reason.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GATE = join(ROOT, "bin/live-assets-check.js");

/** What the fake origin answers with, rewritten per test. */
let reply = { status: 200, body: "<html>neither</html>" };
let server;
let base;

before(async () => {
  server = createServer((req, res) => {
    res.writeHead(reply.status, { "content-type": "text/html" });
    res.end(reply.body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());

/** Run the gate against the fake origin. Never throws on a non-zero exit. */
function run() {
  return new Promise((resolve) => {
    execFile(
      process.execPath, [GATE],
      { cwd: ROOT, env: { ...process.env, LIVE_BASE: base }, timeout: 120000 },
      (err, stdout, stderr) => resolve({
        code: err?.code ?? 0,
        out: `${stdout}\n${stderr}`,
      }),
    );
  });
}

/* ── 1. THE MEASURED CASE ─────────────────────────────────────────────── */
test("an origin that answers 403 is NOT_MEASURED, and the status is named", async () => {
  reply = { status: 403, body: "<html>proxy says no</html>" };
  const r = await run();
  assert.match(r.out, /NOT_MEASURED/, r.out);
  assert.match(r.out, /answered HTTP 403/, "the reader is not told what actually answered");
  assert.doesNotMatch(r.out, /the live site contradicts the build/,
    "a gate that could not reach the site must not claim the site is wrong");
  assert.equal(r.code, 3, "NOT_MEASURED exits 3");
});

test("so is a 503 — an origin that is down is still not evidence about the build", async () => {
  reply = { status: 503, body: "<html>upstream</html>" };
  const r = await run();
  assert.match(r.out, /answered HTTP 503/);
  assert.equal(r.code, 3);
});

/* ── 2. THE CONTROL, AND IT IS THE POINT ──────────────────────────────────
 * Without this, the whole fix passes with `doorState` returning "unreachable"
 * unconditionally — which would mute the check this gate exists to be. */
test("CONTROL: a 200 that is NEITHER page is still a FAIL about the site", async () => {
  reply = { status: 200, body: "<html>somebody else's landing page</html>" };
  const r = await run();
  assert.match(r.out, /unrecognised response/, r.out);
  assert.match(r.out, /VERDICT: FAIL/, "the case this check was written for went quiet");
  assert.equal(r.code, 1, "a real finding exits 1, not 3");
});

/* ── 3. NOT_MEASURED MAY NEVER REACH EXIT 0 ───────────────────────────── */
test("no unreadable origin reaches exit 0 — an unmeasured gate licenses nothing", async () => {
  for (const status of [301, 401, 403, 404, 500, 502, 503]) {
    reply = { status, body: "<html>not a page this gate knows</html>" };
    const r = await run();
    assert.notEqual(r.code, 0, `HTTP ${status} reached exit 0: ${r.out}`);
  }
});

/* ── 4. THE DOOR IS MATCHED BY ITS SENTENCE, NOT BY ITS STATUS ────────── */
test("the password page is read as the door under a non-200 status too", async () => {
  reply = { status: 403, body: "<html>This office is closed to the street</html>" };
  const r = await run();
  assert.match(r.out, /password page/, "the door stopped being recognised when its status changed");
  assert.doesNotMatch(r.out, /answered HTTP 403/,
    "a door that named itself must not be reported as an unreadable origin");
});

test("the landing is read as open under a non-200 status too", async () => {
  reply = { status: 203, body: '<html><div class="world"></div></html>' };
  const r = await run();
  assert.match(r.out, /the door is open to the street/, r.out);
});

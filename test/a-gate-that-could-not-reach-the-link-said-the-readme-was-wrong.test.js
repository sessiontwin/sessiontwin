/**
 * A GATE THAT COULD NOT REACH THE LINK SAID THE README WAS WRONG.
 *
 * MEASURED 2026-09-18. `bash check-folder-docs.sh` printed, and `accept.sh`
 * stopped at [folder-docs] on:
 *
 *     ✗ sessiontwin README:  ✗ link is reachable: https://sessiontwin.ai — 403
 *     ✗ sessiontwin README:  ✗ link is reachable: https://base44.com/backend — 403
 *     ✗ sessiontwin README:  ✗ link is reachable: https://claude.com/claude-code — 403
 *     ✗ sessiontwin/README.md disagrees with its own repository
 *
 * The README disagreed with nothing. This container's egress proxy answers 403
 * for every host off its allowlist — including `https://example.com`, which
 * exists precisely so that it can be reached. Every ✗ above is the proxy's
 * answer about the proxy, reported as a claim about the README.
 *
 * The cost is not the wasted hour. It is that the next time a link in the README
 * really is dead, this gate will have said so before, about nothing, and the
 * reader will have learned to discount it. The README section this guards was
 * written because the site moved hosts and the README 404'd for hours.
 *
 * WHY A CONTROL AND NOT A CLEVERER READING OF THE 403. A proxy's 403 and an
 * origin's 403 are the same eight bits. The proxy's body is recognisable today,
 * on this proxy, which is the kind of tell that rots. So `bin/verify.js` fetches
 * strangers whose reachability is not a claim about this product, the same way,
 * in the same run — the `controls: 15/15 patterns fired in their own fixture`
 * idea this repository already owns, because a scanner that finds nothing and a
 * scanner that looked at nothing print the same zero.
 *
 * EVERY TEST BELOW FEEDS AN INPUT THAT WOULD MAKE THIS STOP BEING A CHECK
 * rather than merely fail it, and the sharp edge runs in BOTH directions:
 *
 *   1. it reports a defect it did not observe   — the shipped defect. A link
 *      that was never reached is read as a link that is dead.
 *   2. it stops reporting a real one            — the mirror, and the more
 *      expensive one. A control is a mute button with a good reason attached:
 *      if a down control silenced link failures, every genuinely dead link in
 *      the README would go quiet the day that control had an outage. CONTROL
 *      and STILL-DEAD below exist for this and nothing else.
 *   3. it turns a red gate green                — NOT_MEASURED keeps exit 2.
 *      verify.js's own words: `N claim(s) COULD NOT BE MEASURED — this is not
 *      "the README is wrong"`. A fix that reached exit 0 would be a weakening
 *      wearing the vocabulary of honesty.
 *   4. the network reaches the local checks      — the relative-link half of
 *      this gate touches no network and must be untouched by any of it.
 *
 * THIS FILE IS THE MUTATION PROOF FOR A CHANGE TO `bin/verify.js` MADE IN THE
 * SAME SESSION, and it is stated here rather than left for a reviewer to infer.
 * Read it as a claim that needs checking, not as an endorsement: the two
 * mutations it is meant to catch are named in the commit message, and each was
 * applied in isolation and watched failing before this sentence was written.
 *
 * The fixture is a whole miniature repository in a temp directory, because
 * `bin/verify.js` derives ROOT from its own location and reads a README, an
 * entity directory, a function directory and three JSON claims. It is built so
 * that everything EXCEPT the links passes, so an exit code in this file is
 * always a statement about the links. It deliberately states no test count:
 * with one, verify.js runs `package.json` scripts.test, and a gate test that
 * runs the suite inside the suite is not a test.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const GATE_SRC = join(REPO, "bin/verify.js");

let root;
let server;
let base;
/** A port nothing listens on: bound, its number taken, then closed. Ports 1 and
 *  9 are NOT this — undici refuses them client-side as "bad port" and never
 *  reaches the network, which is a different failure wearing the same shape. */
let deadPort;
/** What the fake origin answers per path, rewritten by each test. */
let routes = {};

before(async () => {
  root = mkdtempSync(join(tmpdir(), "verify-link-control-"));
  const w = (p, s) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), s);
  };
  mkdirSync(join(root, "bin"), { recursive: true });
  copyFileSync(GATE_SRC, join(root, "bin/verify.js"));
  /* No `dependencies`, and no `# N tests` in the README below, so the suite is
   * never run from in here. */
  w("package.json", JSON.stringify({ name: "fixture", type: "module", scripts: { test: "true" } }));
  w("base44/entities/Contract.json", JSON.stringify({ rls: { update: false } }));
  w("base44/entities/Step.json", JSON.stringify({ rls: { create: false, update: false, delete: false } }));
  mkdirSync(join(root, "base44/functions/tick"), { recursive: true });
  w("base44/shared/util.js", "export const x = 1;\n");
  w("base44/agents/worker.jsonc", JSON.stringify({ tool_configs: [] }));

  server = createServer((req, res) => {
    const r = routes[req.url.split("?")[0]] ?? { status: 200, body: "ok" };
    res.writeHead(r.status, { "content-type": "text/plain" });
    res.end(r.body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;

  const doomed = createServer(() => {});
  await new Promise((r) => doomed.listen(0, "127.0.0.1", r));
  deadPort = doomed.address().port;
  await new Promise((r) => doomed.close(r));
});
after(() => server?.close());

/**
 * Rewrite the fixture README. `127.0.0.1` and not `localhost` on purpose:
 * verify.js drops any URL containing "localhost", so a fixture written that way
 * would hand the gate ZERO links and every assertion below would pass against a
 * check that ran on nothing. The healthy case asserts the link COUNT for the
 * same reason.
 */
function readme({ links = ["/site", "/docs"], local = "package.json" } = {}) {
  writeFileSync(
    join(root, "README.md"),
    [
      "# Fixture",
      "",
      "| `base44/entities/` | `Contract` `Step` — and nothing else |",
      "| `base44/functions/` | `tick` |",
      "",
      ...links.map((l) => (l.startsWith("http") ? `A link: ${l}` : `A link: ${base}${l}`)),
      "",
      `See [the manifest](${local}).`,
      "",
    ].join("\n"),
  );
}

/** Run the gate against the fixture. Never throws on a non-zero exit. */
function run(controls) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [join(root, "bin/verify.js")],
      {
        cwd: root,
        env: { ...process.env, VERIFY_LINK_CONTROLS: controls.map((c) => `${base}${c}`).join(",") },
        timeout: 120000,
      },
      (err, stdout, stderr) => resolve({ code: err?.code ?? 0, out: `${stdout}${stderr}` }),
    );
  });
}

const ok = { status: 200, body: "ok" };
const blocked = { status: 403, body: "Host not in allowlist: example.com." };

/* ── 1. THE MEASURED CASE ─────────────────────────────────────────────────── */
test("links that were never reached are NOT_MEASURED, not a wrong README", async () => {
  readme();
  routes = { "/site": blocked, "/docs": blocked, "/c1": blocked, "/c2": blocked };
  const r = await run(["/c1", "/c2"]);
  assert.match(r.out, /NOT_MEASURED/, r.out);
  assert.match(r.out, /egress controls: 0\/2/, "the reader is not told the instrument was blocked");
  assert.doesNotMatch(
    r.out,
    /✗ link is reachable/,
    "a gate that could not reach the link must not report the link as unreachable",
  );
  assert.doesNotMatch(r.out, /claim\(s\) have drifted/, "a blocked network was reported as README drift");
  assert.equal(r.code, 2, "NOT_MEASURED exits 2, the code this file already uses for it");
});

test("and every link's answer is still printed, so NOT_MEASURED is not silence", async () => {
  readme();
  routes = { "/site": blocked, "/docs": blocked, "/c1": blocked, "/c2": blocked };
  const r = await run(["/c1", "/c2"]);
  assert.match(r.out, new RegExp(`\\? ${base.replace(/[.]/g, "\\.")}/site — 403`), r.out);
  assert.match(r.out, new RegExp(`\\? ${base.replace(/[.]/g, "\\.")}/docs — 403`), r.out);
});

/* ── 2. THE CONTROL, AND IT IS THE POINT ───────────────────────────────────
 * Without these two, the whole fix passes with the link check disabled — which
 * is the mute button, and the more expensive direction to be wrong in. */
test("CONTROL: with the strangers reachable, a dead link is still a FAIL about the README", async () => {
  readme();
  routes = { "/site": ok, "/docs": { status: 404, body: "gone" }, "/c1": ok, "/c2": ok };
  const r = await run(["/c1", "/c2"]);
  assert.match(r.out, /✗ link is reachable/, r.out);
  assert.match(r.out, /— 404/, "the status the link actually returned is not named");
  assert.match(r.out, /claim\(s\) have drifted/, "the case this check was written for went quiet");
  assert.equal(r.code, 1, "a real finding exits 1, not 2");
});

test("CONTROL: a link whose host refuses the connection is a FAIL, not a transport excuse", async () => {
  /* The other shape of unreachable: no response at all. `fetch` throws here and
   * returns no status, and that path needs the same split as a returned one. */
  readme({ links: ["/site", `http://127.0.0.1:${deadPort}/nothing-listens-here`] });
  routes = { "/site": ok, "/c1": ok, "/c2": ok };
  const r = await run(["/c1", "/c2"]);
  assert.match(r.out, new RegExp(`✗ link is reachable: http://127\\.0\\.0\\.1:${deadPort}`), r.out);
  assert.match(r.out, /ECONNREFUSED/, "the reader is told 'TypeError' instead of what happened");
  assert.equal(r.code, 1);
});

/* ── 3. A DOWN CONTROL MAY MUTE NOTHING INTO EXIT 0 ───────────────────────
 * The sharp edge the other way: a control host having an unrelated outage must
 * not license the README. It may downgrade a finding to "I could not tell" —
 * that is the whole design — but "I could not tell" is exit 2 forever. */
test("STILL-DEAD: a dead link plus a down control does NOT reach exit 0", async () => {
  readme();
  routes = { "/site": ok, "/docs": { status: 404, body: "gone" }, "/c1": ok, "/c2": { status: 503, body: "down" } };
  const r = await run(["/c1", "/c2"]);
  assert.notEqual(r.code, 0, `a failed control silenced a dead link into a pass:\n${r.out}`);
  assert.equal(r.code, 2);
  assert.match(r.out, new RegExp(`\\? ${base.replace(/[.]/g, "\\.")}/docs — 404`),
    "the dead link vanished from the output entirely, which is worse than mislabelling it");
});

test("no blocked status reaches exit 0 — an unmeasured gate licenses nothing", async () => {
  for (const status of [401, 403, 404, 407, 500, 502, 503]) {
    readme();
    routes = { "/site": { status, body: "x" }, "/docs": { status, body: "x" },
               "/c1": { status, body: "x" }, "/c2": { status, body: "x" } };
    const r = await run(["/c1", "/c2"]);
    assert.notEqual(r.code, 0, `HTTP ${status} on every host reached exit 0: ${r.out}`);
  }
});

/* ── 4. CONTROLS THAT DISAGREE ────────────────────────────────────────────── */
test("controls that disagree are NOT_MEASURED, and the disagreement is named", async () => {
  readme();
  routes = { "/site": blocked, "/docs": blocked, "/c1": ok, "/c2": blocked };
  const r = await run(["/c1", "/c2"]);
  assert.match(r.out, /THE CONTROLS DISAGREE/, r.out);
  assert.match(r.out, /egress controls: 1\/2/);
  assert.equal(r.code, 2, "a network filtering by host is not evidence about a link");
});

/* ── 5. THE HEALTHY CASE STILL PASSES, AND ON THE RIGHT NUMBER ────────────── */
test("with the strangers reachable and every link alive, the gate passes", async () => {
  readme();
  routes = { "/site": ok, "/docs": ok, "/c1": ok, "/c2": ok };
  const r = await run(["/c1", "/c2"]);
  assert.match(r.out, /✓ egress controls: 2\/2/, r.out);
  assert.match(r.out, /all 2 links in the README resolve/,
    "the fixture handed the gate the wrong number of links — every other test here would pass on nothing");
  assert.equal(r.code, 0);
});

test("a down control cannot manufacture a finding when nothing failed", async () => {
  /* A success is self-validating: a blocked proxy answers 403, not 200. So the
   * control gates the reading of FAILURES only, and a control outage on a run
   * with no failures is not allowed to invent one. */
  readme();
  routes = { "/site": ok, "/docs": ok, "/c1": ok, "/c2": { status: 503, body: "down" } };
  const r = await run(["/c1", "/c2"]);
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /NOT_MEASURED/);
});

/* ── 6. THE LOCAL HALF OF THIS GATE TOUCHES NO NETWORK ────────────────────── */
test("a broken relative link is still found and still named when egress is blocked", async () => {
  readme({ local: "docs/NO-SUCH-FILE.md" });
  routes = { "/site": blocked, "/docs": blocked, "/c1": blocked, "/c2": blocked };
  const r = await run(["/c1", "/c2"]);
  assert.match(r.out, /✗ README link exists: docs\/NO-SUCH-FILE\.md/, r.out);
  assert.match(r.out, /HAVE drifted/,
    "measured drift was swallowed by the unmeasured-links summary, so the reader never sees it");
  assert.notEqual(r.code, 0);
});

test("a relative link that escapes the repository is still found when egress is blocked", async () => {
  readme({ local: "../outside.md" });
  routes = { "/site": blocked, "/docs": blocked, "/c1": blocked, "/c2": blocked };
  const r = await run(["/c1", "/c2"]);
  assert.match(r.out, /✗ README link stays inside the repository: \.\.\/outside\.md/, r.out);
  assert.notEqual(r.code, 0);
});

/* ── 5. A README WITH NO LINKS MUST NOT PRINT A TICK ──────────────────────────
 * `broken.length === 0` is true of an empty array, so a README carrying no
 * outbound link printed "all 0 links in the README resolve" with a ✓ — a check
 * whose passing input includes "the claim is absent". This file's own
 * test-count check was fixed for the identical shape on 2026-09-06 and says so
 * in those words at bin/verify.js:88-101; the link path kept it.
 *
 * Reported by the lane that wrote the control above, as adjacent and
 * pre-existing. Closed here rather than carried. */
test("a README with no http link prints no tick and claims nothing", async () => {
  routes = { "/c1": ok, "/c2": ok };
  readme({ links: [] });
  const r = await run(["/c1", "/c2"]);
  assert.doesNotMatch(r.out, /links in the README resolve/,
    "a ✓ was printed for a set of links that does not exist");
  assert.match(r.out, /no http\(s\) link in the README/,
    "the reader is not told why the link check said nothing");
  assert.equal(r.code, 0, "an absent claim is not a failure — it is an absent claim");
});

test("CONTROL: one link is still graded, so the line above is not a way to skip the check", async () => {
  routes = { "/only": { status: 404, body: "gone" }, "/c1": ok, "/c2": ok };
  readme({ links: ["/only"] });
  const r = await run(["/c1", "/c2"]);
  assert.match(r.out, /link is reachable/, r.out);
  assert.match(r.out, /all 1 links in the README resolve/);
  assert.equal(r.code, 1);
});

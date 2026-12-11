/**
 * The landing lost its hero video for days and nothing was red.
 *
 * `public/_routes.json` was `include:["/*"], exclude:[]`, so
 * functions/_middleware.js answered every path — including
 * /brand/outpost-hero-loop-v4.mp4 — with its HTML password page at status 200.
 * A <video>, <img> or @font-face given an HTML document at 200 renders nothing
 * and reports nothing. Measured live 2026-08-27:
 *   curl -sI https://sessiontwin.ai/brand/outpost-hero-loop-v4.mp4
 *   HTTP/2 200 · content-type: text/html; charset=utf-8
 *
 * test/site-gate.test.js pinned `"exclude": []` and stayed green throughout,
 * because it read the file as text and never asked the door a question.
 *
 * So this file RUNS the door. It imports onRequest, replays Cloudflare's
 * _routes.json matching, and asks for every asset the built site actually
 * references. It reads dist/, not public/ — the artifact, not the source.
 */
import { it, before } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { onRequest } from "../functions/_middleware.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const ROUTES = JSON.parse(readFileSync(join(ROOT, "public/_routes.json"), "utf8"));

/** Cloudflare _routes.json rules: exact path, or a trailing splat prefix. */
function routeMatches(rule, path) {
  if (rule.endsWith("/*")) return path.startsWith(rule.slice(0, -1));
  return rule === path;
}

/** True when Cloudflare would hand this path to the Function at all. */
function reachesTheDoor(path) {
  const included = ROUTES.include.some((r) => routeMatches(r, path));
  const excluded = (ROUTES.exclude || []).some((r) => routeMatches(r, path));
  return included && !excluded;
}

/**
 * What a visitor with no cookie actually receives: either Cloudflare's static
 * asset (the Function never ran) or whatever the door returns.
 */
async function answerFor(path) {
  if (!reachesTheDoor(path)) return { responder: "cloudflare-asset" };
  const res = await onRequest({
    request: new Request(`https://sessiontwin.ai${path}`),
    env: { SITE_GATE_PASSWORD: "probe-not-the-real-one", SITE_GATE_SALT: "test-salt-not-a-secret" },
    next: async () => new Response("asset bytes", { status: 200 }),
  });
  return {
    responder: "door",
    status: res.status,
    type: res.headers.get("content-type") || "",
    body: await res.text(),
  };
}

/** Every absolute path the built HTML tells a browser to fetch. */
function referencedPaths() {
  const found = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry !== "assets") walk(full);
        continue;
      }
      if (!entry.endsWith(".html")) continue;
      const html = readFileSync(full, "utf8");
      const from = relative(DIST, full);
      for (const m of html.matchAll(/(?:src|href)="(\/[^"#]+)"|url\("(\/[^"#)]+)"/g)) {
        const path = (m[1] || m[2]).split("?")[0];
        if (!found.has(path)) found.set(path, from);
      }
    }
  };
  walk(DIST);
  return found;
}

const ASSET_EXT = /\.(mp4|webm|mov|m4v|mp3|wav|ogg|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|js|mjs|css|map|json|webmanifest|wasm|txt|xml|pdf)$/i;

describe("a door that answers a video with a password page", () => {
  before(() => {
    assert.equal(existsSync(DIST), true, "run `node bin/prepare.js` first — this reads dist/");
  });

  it("never hands an HTML body to an asset the built site asks for", async () => {
    const refs = [...referencedPaths()].filter(([path]) => ASSET_EXT.test(path));
    // Scan sanity. This used to be `refs.length > 20`, a count calibrated when
    // sixteen design prototypes shipped in dist/ and contributed most of the
    // refs; since 2026-09-17 they are stubs (test/design-archives-do-not-ship)
    // and the honest population is smaller. A count never told us the scan
    // worked anyway — 21 refs from the wrong pages would pass. Naming the
    // landing's own media does: if the regex rots, these go missing first.
    const found = new Set(refs.map(([path]) => path));
    for (const must of [
      "/brand/outpost-hero-loop-v4.mp4",
      "/characters/clearline/clearline-cast-elena.webp",
      "/brand/fonts/IBMPlexSans-var.woff2",
      "/brand/mark.svg",
      "/manifest.webmanifest",
    ]) assert.ok(found.has(must), `${must} is on the landing and the scan did not find it — the scan broke`);

    /* THE SCAN IS PROVEN BY WHAT IT FOUND, NOT ONLY BY HOW MUCH.
     *
     * The same premise, held by shape as well as by name: the landing that
     * `bin/prepare.js` copies to `dist/index.html` carries a hero video and a
     * brand mark under /brand/. If the scan is not reading the real front door
     * it cannot see them, whatever its count says. The floor exists to catch a
     * scan that returns nothing; a floor that tracks the exact population turns
     * every legitimate deletion into a red run. */
    const paths = refs.map(([path]) => path);
    assert.ok(
      paths.some((p) => /^\/brand\/.*\.mp4$/.test(p)),
      `the landing's hero video is not among the refs — the scan is not reading dist/index.html:\n${paths.join("\n")}`,
    );
    assert.ok(
      paths.some((p) => /^\/brand\/.*\.svg$/.test(p)),
      `the brand mark is not among the refs — the scan is not reading dist/index.html:\n${paths.join("\n")}`,
    );
    assert.ok(refs.length > 12, `only ${refs.length} asset refs found — the scan broke`);

    for (const [path, fromFile] of refs) {
      const answer = await answerFor(path);
      if (answer.responder === "cloudflare-asset") continue;
      assert.doesNotMatch(
        answer.type,
        /text\/html/,
        `${path} (referenced by ${fromFile}) is answered with HTML — it will fail silently`,
      );
      assert.notEqual(
        answer.status,
        200,
        `${path} (referenced by ${fromFile}) is gated but answers 200 — a silent failure`,
      );
    }
  });

  /**
   * CORRECTED 2026-08-28, after the exclusion this assertion demanded was
   * measured leaking on production.
   *
   * The old reasoning was: "the landing is the page a stranger gets the day the
   * gate opens, so its own media has to be reachable without the door — which
   * means present in the _routes.json exclude list, by name." Both halves are
   * wrong.
   *
   * A visitor with no cookie never sees the landing; the door answers with its
   * own page, and that page loads nothing (gatePage() references no asset). So
   * no uncookied request ever needs this media. And on the day the gate opens,
   * `exclude: []` serves it perfectly well — the Function simply stops refusing.
   * The exclusion buys nothing for that future and costs everything now.
   *
   * What it cost, measured live on 2026-08-28 while the exclusion was deployed:
   * `/brand/*`, `/characters/*` and `/icons/*` skipped the Function, and with no
   * dist/404.html Cloudflare's asset server fell back to index.html — so
   * `curl https://sessiontwin.ai/brand/anything` returned the entire landing,
   * price and pre-launch disclosure included, to anyone. The internal Higgsfield
   * production brief and the unreleased hero film were served the same way.
   *
   * So the property is inverted: the landing's media must be answered by the
   * DOOR, and the door must answer it as an asset (bodyless 404) rather than as
   * a page. The silent-failure guarantee above is unchanged and still enforced.
   */
  it("routes the landing's own media through the door, never around it", async () => {
    const html = readFileSync(join(DIST, "index.html"), "utf8");
    const media = new Set();
    for (const m of html.matchAll(/(?:src|href)="(\/[^"#]+)"|url\("(\/[^"#)]+)"/g)) {
      const path = (m[1] || m[2]).split("?")[0];
      if (/\.(mp4|webm|mov|png|jpe?g|webp|avif|svg|ico|woff2?|ttf|otf)$/i.test(path)) media.add(path);
    }
    assert.ok(media.size >= 10, `only ${media.size} media refs on the landing — the scan broke`);

    for (const path of media) {
      assert.equal(
        reachesTheDoor(path),
        true,
        `${path} is on the landing but bypasses the gate — an excluded prefix served the whole landing to anyone on 2026-08-28`,
      );
    }
  });

  /**
   * The defect the exclusion actually caused, guarded directly rather than
   * inferred. An excluded PREFIX plus Cloudflare's index.html fallback means a
   * path nobody wrote still answers with the landing. Naming a directory in
   * `exclude` is therefore never safe, whatever is in it.
   */
  it("excludes no directory prefix, because a prefix serves the landing at every path under it", () => {
    for (const rule of ROUTES.exclude || []) {
      assert.ok(
        !rule.endsWith("/*"),
        `exclude carries the prefix ${rule} — every unmatched path under it falls back to index.html and hands the landing to an anonymous visitor, which is what happened on 2026-08-28`,
      );
    }
  });

  /**
   * The private material that was reachable while the prefixes were excluded.
   * It is not enough that the door now covers it: it must not ship at all.
   */
  it("ships no internal document in the public tree", () => {
    const forbidden = [
      "brand/higgsfield-office-action/PROMPT.txt",
      "brand/specimens/index.txt",
      "brand/type.html",
      "brand/variants.html",
    ];
    for (const rel of forbidden) {
      assert.equal(
        existsSync(join(DIST, rel)),
        false,
        `${rel} is in dist/ — it was served to anonymous visitors on 2026-08-28 and belongs in brand-internal/`,
      );
    }
  });

  it("fails loudly, not silently, for a gated asset nobody remembered to exclude", async () => {
    // A future asset directory that is in nobody's exclude list. This is the
    // case the exclude list cannot cover and the 404 branch exists for.
    const answer = await answerFor("/some-new-dir/hero-loop.mp4");
    assert.equal(answer.responder, "door");
    assert.equal(answer.status, 404);
    assert.doesNotMatch(answer.type, /text\/html/);
    assert.doesNotMatch(answer.body, /Come in\./);
  });

  it("still shuts the door on every document surface", async () => {
    const surfaces = [
      "/",
      "/index.html",
      "/login",
      "/os",
      "/settings",
      "/dashboard",
      "/onboarding",
      "/onboarding/setup",
      "/formation",
      "/billing-success",
      "/reset-password",
      "/magic",
      "/app",
      "/web/ledger",
      // /legal/* is public on purpose: test/the-legal-pages-open-without-the-site-password.test.js
      "/clearline-landing-v4.html",
    ];
    for (const path of surfaces) {
      const answer = await answerFor(path);
      assert.equal(answer.responder, "door", `${path} skips the gate entirely`);
      assert.equal(answer.status, 200, path);
      assert.match(answer.type, /text\/html/, path);
      assert.match(answer.body, /This office is closed to the street/, path);
    }
  });

  it("the live check does not demand the file from a stranger", () => {
    const live = readFileSync(join(ROOT, "bin/live-assets-check.js"), "utf8");
    assert.match(live, /if \(door === "shut"\)/);
    assert.match(live, /door 404 — not a silent HTML 200/);
    assert.match(
      live,
      /never with the file and never with a page/,
      "a shut-door 404 must be the pass, not a missing file — that inversion licensed the exclude leak",
    );
  });

  it("opens everything once the cookie is right", async () => {
    const secret = "probe-not-the-real-one";
    const { gateToken } = await import("../functions/_middleware.js");
    const token = await gateToken(secret, "test-salt-not-a-secret");
    const res = await onRequest({
      request: new Request("https://sessiontwin.ai/brand/anything.mp4", {
        headers: { cookie: `st_site_ok=${token}` },
      }),
      env: { SITE_GATE_PASSWORD: secret, SITE_GATE_SALT: "test-salt-not-a-secret" },
      next: async () => new Response("asset bytes", { status: 200, headers: { "content-type": "video/mp4" } }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "video/mp4");
  });
});

describe("an asset nobody put on a list is still an asset", () => {
  /**
   * The paragraph at the head of `_middleware.js` says an exclude list "only
   * covers the paths someone remembered to add", and the code under it was a
   * list of twenty-six extensions somebody had to remember. So every other one
   * was classified a DOCUMENT and answered with the password page at 200 — the
   * exact silent failure that paragraph was written about, repeated one layer
   * along. Measured 2026-08-27 and still open when re-measured 2026-09-18.
   *
   * These two are not hypothetical: `.riv` is fetched from JavaScript by
   * `src/components/AgentCharacter.jsx`, so no scan of `src|href|url()` in the
   * HTML could ever have found it, and `.command` is a file the helper page
   * hands the founder to download.
   */
  for (const path of [
    "/brand/avatar-creator.riv",
    "/helper/Connect%20This%20Mac.command",
    "/downloads/pack.zip",
    "/downloads/SessionTwin.dmg",
    "/assets/index.js/",
    "/brand/hero.mp4.",
  ]) {
    it(`answers ${path} as an asset, not as a document`, async () => {
      const answer = await answerFor(path);
      if (answer.responder === "cloudflare-asset") return;
      assert.doesNotMatch(
        answer.type,
        /text\/html/,
        `the gate handed an HTML body to ${path} — a fetch() sees 200 and renders nothing`,
      );
      assert.equal(answer.status, 404, `an ungated asset must fail LOUDLY: ${path}`);
    });
  }

  it("and a document still meets the door — the rule did not become 'everything is an asset'", async () => {
    /* The control. Inverting the rule without this row would let `/os` and the
     * legal pages 404 instead of asking for the password, which is the same
     * silent failure pointed the other way. */
    for (const path of ["/", "/os", "/login", "/onboarding/setup"]) {
      const answer = await answerFor(path);
      assert.equal(answer.responder, "door", `${path} never reached the gate`);
      assert.match(answer.type, /text\/html/, `${path} must still be asked for the password`);
    }
  });
});

describe("the dev server and the door answer the same question the same way", () => {
  /**
   * `vite.config.js`'s gate carries the comment "Same rule as
   * functions/_middleware.js", and it was not the same rule: it anchored its
   * regex on the whole pathname, so `/assets/index.js/` and `/brand/hero.mp4.`
   * — two of the paths production answers 404 — were handed the password page
   * at 200 in `npm run dev`. A dev server that disagrees with the door is where
   * "it worked locally" comes from, and a comment claiming a parity that does
   * not exist is worse than no comment.
   *
   * Both predicates are lifted from their own shipped files and run over the
   * same inputs, so this fails when EITHER side drifts — which is the point,
   * since nothing else compares them.
   */
  const VITE = readFileSync(join(ROOT, "vite.config.js"), "utf8");
  const MW = readFileSync(join(ROOT, "functions", "_middleware.js"), "utf8");

  function prodPredicate() {
    const block = MW.match(/const DOCUMENT_EXTENSIONS[\s\S]*?\n}\n/);
    assert.ok(block, "assetRequest was not found in functions/_middleware.js");
    // eslint-disable-next-line no-new-func
    return new Function(`${block[0]}; return assetRequest;`)();
  }

  function devPredicate() {
    const m = VITE.match(/(const seg = url\.pathname[\s\S]*?)\n\s*if \((.*)\) \{/);
    assert.ok(m, "the dev-server asset rule was not found in vite.config.js");
    // eslint-disable-next-line no-new-func
    return new Function("pathname", `const url = { pathname };\n${m[1]}\nreturn (${m[2]});`);
  }

  it("both predicates are extractable — otherwise this compares nothing", () => {
    assert.equal(typeof prodPredicate(), "function");
    assert.equal(typeof devPredicate(), "function");
  });

  it("they agree on every path this repository actually serves", () => {
    const dev = devPredicate();
    const prod = prodPredicate();
    const drift = [];
    for (const path of [
      "/", "/os", "/os/", "/login", "/onboarding/setup", "/formation",
      "/legal/privacy-policy.html", "/index.htm",
      "/brand/hero.mp4", "/brand/avatar-creator.riv", "/assets/index.js",
      "/helper/Connect%20This%20Mac.command", "/downloads/pack.zip",
      "/assets/index.js/", "/brand/hero.mp4.", "/.well-known/acme/token",
      "/manifest.webmanifest", "/icons/icon-192.png",
    ]) {
      const d = Boolean(dev(path));
      const p = Boolean(prod(path));
      if (d !== p) drift.push(`  ${path} — dev says asset=${d}, the door says asset=${p}`);
    }
    assert.deepEqual(drift, [], `the dev server and the door disagree:\n${drift.join("\n")}`);
  });
});

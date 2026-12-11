/**
 * The front door may not say the installer does not exist while it ships.
 *
 * Until 2026-10-08 the landing's FAQ (public/clearline-landing-v4.html, served
 * at /) answered "What happens after Sign in?" with "there is no installer
 * yet … Today that step is done in person, by us, on your machine." That was
 * true until 30361e0 (2026-09-23). Since then "Connect this Mac" downloads one
 * folder — the helper and the worker tarball beside it (bin/bundle-worker.js)
 * — and the helper installs that tarball into ~/.sessiontwin/worker itself
 * (public/helper/Connect This Mac.command, install_bundled_worker). A stranger
 * who read the old answer stopped at the door of a self-serve install that
 * works.
 *
 * The premise is asserted, not assumed: if the bundle or the download link is
 * ever withdrawn, this test goes red and the landing must say so again. A
 * premise that silently skipped would be a check that ceased to exist.
 *
 * Pinned in the source and in dist/ — the shipped page — because a guard on
 * the source alone is how a banned claim reached production before.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT, readBuilt, LANDING_SETTLED } from "./built-dist.js";
import { BUNDLE_ZIP, WORKER_TGZ } from "../bin/bundle-worker.js";
import { HELPER_DOWNLOAD_HREF } from "../src/lib/macos-helper.js";

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const SOURCE = read("public/clearline-landing-v4.html");
const HELPER = read("public/helper/Connect This Mac.command");

const faqOf = (html) => {
  const from = html.indexOf('id="defeats"');
  const to = html.indexOf('class="cta-band', from);
  assert.ok(from > 0 && to > from, "the FAQ section (id=\"defeats\" .. class=\"cta-band\") must exist");
  return html.slice(from, to);
};

const NO_INSTALLER = /no installer/i;
const IN_PERSON = /done in person|in person, by us|by us, on your machine/i;
const CONNECTS_NOTHING = /connects nothing/i;

describe("the landing knows the installer ships", () => {
  it("the premise: Connect downloads the bundle, and the helper installs the worker beside it", () => {
    assert.equal(BUNDLE_ZIP, "SessionTwin-Connect.zip");
    assert.equal(HELPER_DOWNLOAD_HREF, `/helper/${BUNDLE_ZIP}`, "the Connect download must be the bundle bin/bundle-worker.js builds");
    assert.match(HELPER, /install_bundled_worker "\$BUNDLE"/, "the helper must install the bundled worker");
    assert.match(HELPER, /\$HOME\/\.sessiontwin\/worker/, "the helper installs into ~/.sessiontwin/worker");
    // SEC-08 (2026-11-13): the exact name, not a glob — the helper installs only the file the bundler writes.
    assert.ok(HELPER.includes(`"$HERE/${WORKER_TGZ}"`), "the helper looks for the tarball the bundler writes");
    assert.match(HELPER, /Node\.js is not on this Mac/, "the helper does not install Node — the landing must say Node is needed");
    assert.match(HELPER, /unsigned helper/, "the helper is unsigned — the landing must say macOS warns");
  });

  it("the source no longer says there is no installer, or that we connect their Mac in person", () => {
    assert.doesNotMatch(SOURCE, NO_INSTALLER);
    assert.doesNotMatch(SOURCE, IN_PERSON);
    assert.doesNotMatch(faqOf(SOURCE), CONNECTS_NOTHING);
  });

  it("the FAQ says what the download is, and what it still needs from them", () => {
    const faq = faqOf(SOURCE);
    assert.match(faq, /downloads one folder/);
    assert.match(faq, /~\/\.sessiontwin/);
    assert.match(faq, /needs Node already on this Mac/);
    assert.match(faq, /helper is unsigned, so macOS warns/);
  });

  it("the shipped page carries the same answer", () => {
    const built = readBuilt("index.html", { settled: LANDING_SETTLED });
    assert.doesNotMatch(built, NO_INSTALLER);
    assert.doesNotMatch(built, IN_PERSON);
    assert.match(faqOf(built), /needs Node already on this Mac/);
  });
});

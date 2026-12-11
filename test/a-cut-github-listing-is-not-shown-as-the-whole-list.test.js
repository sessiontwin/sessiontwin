/**
 * A CUT GITHUB LISTING IS NOT SHOWN AS THE WHOLE LIST (audit F227).
 *
 * The plane lists at most 500 repositories for a GitHub sign-in and says so
 * (`truncated: true`), and it counts the rows it could not read
 * (`unreadable`). Both facts reach sessionStorage (`saveListedRepos`). They
 * used to stop there on the default door: `ConnectWorkspacePreview` got the
 * bare `repos` array and drew every row with no count and no cut, and the
 * callback said "500 repositories listed." — so an org member whose repo was
 * the 501st was shown a list that looked whole.
 *
 * Pinned here, rendered where it can be:
 *   - `listedReposSentence` says the count, the cut, and the unreadable rows;
 *   - the default door's repo step renders the sentence it is handed;
 *   - the setup page hands it the whole listing, and the callback says the
 *     same sentence instead of a bare count.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

/* Imported inside each test: a missing export fails that test, not the file. */
const sentence = async (listed) => (await import("../src/lib/github-oauth-picker.js")).listedReposSentence(listed);

const repos = (n) => Array.from({ length: n }, (_, i) => ({ full_name: `org/r${i}` }));

/** Render one JSX fragment cut from a component, with the named locals bound. */
async function renderFragment(source, startMarker, endMarker, locals) {
  const at = source.indexOf(startMarker);
  assert.ok(at > 0, `HARNESS: ${startMarker} not found`);
  const end = source.indexOf(endMarker, at);
  assert.ok(end > at, `HARNESS: ${endMarker} not found after the start`);
  const { transformWithOxc } = await import("vite");
  const { renderToStaticMarkup } = require("react-dom/server");
  const names = Object.keys(locals);
  const jsx = `export default function F({ ${names.join(", ")} }) { return (<>${source.slice(at, end)}</>); }`;
  const out = await transformWithOxc(jsx, "fragment.jsx", { jsx: { runtime: "automatic" } });
  const code = out.code.replace(
    /from "react\/jsx-runtime"/g,
    `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`,
  );
  const mod = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  return renderToStaticMarkup(mod.default(locals));
}

describe("listedReposSentence — the count, and the cut when there was one", () => {
  it("a truncated listing says it is the most recently pushed and that there may be more", async () => {
    const s = await sentence({ repos: repos(500), truncated: true, unreadable: 0 });
    assert.match(s, /500 repositories listed/);
    assert.match(s, /the 500 most recently pushed; there may be more/);
  });

  it("unreadable rows are counted, not dropped", async () => {
    const s = await sentence({ repos: repos(4), truncated: false, unreadable: 3 });
    assert.match(s, /4 repositories listed\./);
    assert.match(s, /3 more rows had no readable owner\/name and are not shown/);
    assert.doesNotMatch(s, /there may be more/, "an uncut listing claimed a cut");
  });

  it("a whole, readable listing is just its count", async () => {
    assert.equal(await sentence({ repos: repos(1), truncated: false, unreadable: 0 }), "1 repository listed.");
  });
});

describe("the default door, rendered: the repo step says the listing was cut", () => {
  it("the sentence it is handed is on screen beside the rows", async () => {
    const PREVIEW = read("src/components/ConnectWorkspacePreview.jsx");
    const listedNote = "2 repositories listed — the 2 most recently pushed; there may be more."
      + " 1 more row had no readable owner/name and is not shown.";
    const html = await renderFragment(PREVIEW, "{ghRepos.length > 0 && (", "{repoBusy && !ghRepos.length", {
      ghRepos: repos(2), selectedRepo: "", setSelectedRepo: () => {}, listedNote,
    });
    assert.ok(html.includes("org/r0"), `HARNESS: the rows did not render: ${html}`);
    assert.ok(html.includes("the 2 most recently pushed; there may be more"),
      `the default door drew a cut listing as the whole list: ${html}`);
    assert.ok(html.includes("1 more row had no readable owner/name"), html);
  });

  it("the setup page hands the default door the whole listing, not the bare array", () => {
    const SETUP = read("src/pages/OnboardingSetup.jsx");
    const at = SETUP.indexOf("<ConnectWorkspacePreview");
    assert.ok(at > 0, "HARNESS: <ConnectWorkspacePreview not found");
    const props = SETUP.slice(at, SETUP.indexOf("/>", SETUP.indexOf("onFinish=", at)));
    assert.match(props, /listedNote=\{oauthListed \? listedReposSentence\(oauthListed\) : ""\}/,
      "the truncated/unreadable facts never reach the default door");
  });

  it("the callback says the same sentence, not a bare count", () => {
    const CALLBACK = read("src/pages/GithubCallback.jsx");
    assert.match(CALLBACK, /setMsg\(listedReposSentence\(res\)/,
      "the callback prints '<n> repositories listed.' with no cut");
  });
});

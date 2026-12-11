/**
 * THE UNSIGNED WARNING NAMES THE FILE, NOT A FEE WE DID PAY.
 *
 * Truth check 2026-10-12, finding #4. The connect page warned, before the
 * Install link: "the helper is unsigned. We have not paid Apple's developer
 * fee, so macOS does not recognise this file." The second sentence was false
 * (§38): helpers/macos/SessionTwinConnect.app is signed with a Developer ID
 * (team 4FVXWCZYTC — `codesign -dv` names it; `spctl` answers "Unnotarized
 * Developer ID"), and a Developer ID is the paid programme.
 *
 * The first sentence is still true, and stays (test/gatekeeper-first-run-
 * honesty.test.js pins it): Install downloads bin/bundle-worker.js's zip,
 * which holds the script `Connect This Mac.command` and the worker tarball —
 * no .app — and that script carries no signature (`codesign -dv` on it:
 * "code object is not signed at all"). So the page now names the file that is
 * unsigned and gives the true reason, and never says the download is signed
 * or Apple-reviewed, because it is neither.
 *
 * If the download ever ships the signed .app, the premise test below goes red
 * and this warning must be rewritten, not deleted.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HELPER_NAME, WORKER_TGZ } from "../bin/bundle-worker.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PARENT = join(ROOT, "..");
const DOOR = readFileSync(join(ROOT, "src/components/ConnectWorkspacePreview.jsx"), "utf8");
const BUNDLER = readFileSync(join(ROOT, "bin/bundle-worker.js"), "utf8");
const require = createRequire(join(ROOT, "package.json"));

/** The words a visitor reads between the warning and the Install link — JSX comments removed. */
function warningText() {
  const from = DOOR.search(/the helper is unsigned/i);
  const to = DOOR.indexOf("helperDownloadHref()");
  assert.ok(from > 0 && to > from, "HARNESS: the unsigned warning or the Install link is gone");
  return DOOR.slice(from, to).replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\s+/g, " ");
}

describe("the unsigned warning gives the true reason", () => {
  it("does not say we have not paid Apple's developer fee", () => {
    assert.doesNotMatch(DOOR, /developer fee/i, "the page still blames an unpaid fee we paid");
    assert.doesNotMatch(DOOR, /ha(ve|s)n['’]?t paid|have not paid|has not paid/i);
  });

  it("names the unsigned file as the one the download carries", () => {
    const text = warningText();
    assert.ok(text.includes(HELPER_NAME), `the warning does not name ${HELPER_NAME}: ${text.slice(0, 400)}`);
    assert.match(text, /carries no signature/);
  });

  it("says the true part about Apple: we hold a Developer ID, Apple has not reviewed the file", () => {
    const text = warningText();
    assert.match(text, /We do hold an Apple Developer ID/);
    assert.match(text, /Apple has not reviewed the file/);
    assert.match(text, /the helper in this download does not carry it yet/);
  });

  it("premise: the download is the script and the worker, and no .app", () => {
    // Since SEC-08 (2026-11-13) the helper is written with its worker's sha256
    // filled in, not copied verbatim; still the one .command, still no .app.
    assert.match(BUNDLER, /writeFileSync\(join\(folder, HELPER_NAME\), helperText\)/);
    assert.match(BUNDLER, /copyFileSync\(tgz, join\(folder, WORKER_TGZ\)\)/);
    assert.ok(HELPER_NAME.endsWith(".command") && WORKER_TGZ.endsWith(".tgz"));
    assert.doesNotMatch(BUNDLER.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""), /\.app\b/,
      "the download now carries an .app — the unsigned warning must be rewritten for what ships");
  });
});

/**
 * The warning as a visitor reads it: the door's computer step compiled with
 * vite's transformWithOxc and rendered with react-dom/server, for a Mac whose
 * helper is not running (the construction of
 * test/a-connect-step-names-the-pairing-door.test.js). A JSX comment dropped
 * between two sentences eats the space JSX would have kept; only a render
 * shows that.
 */
async function renderedWarning() {
  const DOOR_SRC = DOOR;
  const start = DOOR_SRC.indexOf('{step === "computer" && (');
  const end = DOOR_SRC.indexOf('{step === "repo" && (');
  assert.ok(start > 0 && end > start, "HARNESS: the computer step is gone");
  const { companionDiscovery } = await import("../src/lib/companion-discovery.js");
  const { transformWithOxc } = await import("vite");
  const { renderToStaticMarkup } = require("react-dom/server");
  const React = require("react");
  const Pill = ({ children }) => React.createElement("span", null, children);
  const noop = () => {};
  const locals = {
    step: "computer", brand: "Your company",
    doorRows: {
      helper: { title: "Helper app", detail: "Not running", label: "Not running", ok: false },
      worker: { title: "Worker on this Mac", detail: "Not on shift", label: "Not on shift", ok: false },
    },
    discovery: companionDiscovery(null), companion: null, computerOk: false, claudeFound: false,
    pairHint: "", pairing: false, isOwner: true, runAsMe: true, setRunAsMe: noop,
    keepOnline: false, setKeepOnline: noop, openHint: "", setOpenHint: noop,
    helperDownloadHref: () => "#install-link", helperOpenHref: () => "#open-link", platformNotice: null,
    connectMac: noop, onOpenClassic: noop, setStep: noop, Pill,
  };
  const jsx = `export default function F({ ${Object.keys(locals).join(", ")} }) { return (<>${DOOR_SRC.slice(start, end)}</>); }`;
  const out = await transformWithOxc(jsx, "fragment.jsx", { jsx: { runtime: "automatic" } });
  const code = out.code.replace(
    /from "react\/jsx-runtime"/g,
    `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`,
  );
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
  const html = renderToStaticMarkup(mod.default(locals));
  const from = html.indexOf("the helper is unsigned");
  const to = html.indexOf('href="#install-link"');
  assert.ok(from > 0 && to > from, "HARNESS: the rendered warning or Install link is missing");
  return html.slice(from, to).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'");
}

describe("the warning reads as sentences when rendered", () => {
  it("every sentence of the first-launch gesture is separated from the next", async () => {
    const text = await renderedWarning();
    assert.doesNotMatch(text, /[a-z][.)][A-Z]/, `two sentences run together: ${text}`);
    assert.match(text, /then press Open in the dialog\.\s+If macOS only offers Done/);
  });

  it("the rendered warning names the script, says it carries no signature, and claims no review", async () => {
    const text = await renderedWarning().then((t) => t.replace(/\s+/g, " "));
    assert.ok(text.includes(`The file you open is a script, ${HELPER_NAME}, and it carries no signature.`), text);
    assert.match(text, /Apple has not reviewed the file/);
    assert.doesNotMatch(text, /developer fee|notari[sz]ed|\bis signed\b/i);
  });
});

const SIGNATURE = join(PARENT, "helpers/macos/SessionTwinConnect.app/Contents/_CodeSignature/CodeSignature");

describe("premise: the .app we did sign carries our Developer ID", {
  skip: existsSync(SIGNATURE) ? false : "parent workspace helpers/macos/ absent (a checkout of sessiontwin alone)",
}, () => {
  it("its signature names a Developer ID Application certificate for team 4FVXWCZYTC", () => {
    const blob = readFileSync(SIGNATURE).toString("latin1");
    assert.ok(blob.includes("Developer ID Application"), "the committed .app is not Developer-ID signed — the page's claim is now false");
    assert.ok(blob.includes("4FVXWCZYTC"), "the committed .app is signed by another team");
  });
});

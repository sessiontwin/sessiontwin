/**
 * A MAC WITHOUT NODE IS TOLD WHICH NODE, AND WHERE TO GET IT — BEFORE INSTALL.
 *
 * Truth check 2026-10-12, finding #5. The connect page said, mid-paragraph and
 * after the download was described, "It needs Node already on this Mac (it
 * does not install Node)" — no version, no address — and the classic setup's
 * detail said the same. A stranger without Node was stuck with no next step
 * the user could take.
 *
 * Now the page says, FIRST, before the Install link and before it describes
 * the download: Node.js 22 or newer (the worker's own `engines.node`, in
 * morning/package.json) and the official address
 * https://nodejs.org/en/download. The classic setup's detail says the same.
 *
 * Which floor is the worker's. The download is morning with stwin bundled
 * inside it, so the worker runs only where BOTH run: its floor is the higher
 * of the two. morning/package.json is the package the user installs and the one
 * whose `engines` npm reads, so the page's number must equal morning's floor
 * exactly, and stwin's floor must not be above it (a bundled runtime that
 * needs a newer Node than the package that carries it would make morning's
 * claim, and this page, a wish). Until 2026-10-28 this file pinned 18 and
 * required BOTH to equal it; morning moved to `>=22` and the page kept saying
 * 18 — a stranger on Node 18 or 20 followed the page and got a worker that
 * does not run. stwin still declares `>=18`, which is below the page and
 * therefore allowed.
 *
 * Asserted on the RENDERED door (the real computer-step JSX compiled with
 * vite's transformWithOxc and rendered with react-dom/server — the
 * construction of test/a-connect-step-names-the-pairing-door.test.js), so a
 * JSX whitespace or comment slip shows up as the words a visitor reads.
 *
 * What this does NOT cover, said plainly: the helper itself
 * (helpers/macos/connect.sh) still says only "Install Node" with no version,
 * and accepts a Node of any age. Its bytes are pinned to the signed
 * SessionTwinConnect.app by test/gatekeeper-first-run-honesty.test.js, so its
 * message can only change with a founder re-sign of the .app.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageDir } from "../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PARENT = join(ROOT, "..");
const require = createRequire(join(ROOT, "package.json"));
const DOOR = readFileSync(join(ROOT, "src/components/ConnectWorkspacePreview.jsx"), "utf8");
const SETUP = readFileSync(join(ROOT, "src/pages/OnboardingSetup.jsx"), "utf8");

/** The one number and the one address the page must give. */
const MIN = 22;
const URL_ = "https://nodejs.org/en/download";

/** Text a visitor reads: tags dropped, entities for the two quotes decoded, whitespace folded. */
const visible = (html) => html
  .replace(/<[^>]+>/g, " ")
  .replace(/&#x27;/g, "'")
  .replace(/&quot;/g, '"')
  .replace(/&amp;/g, "&")
  .replace(/\s+/g, " ");

/** The computer step of the door, rendered for a Mac whose helper is not running yet. */
async function renderInstallDoor() {
  const start = DOOR.indexOf('{step === "computer" && (');
  const end = DOOR.indexOf('{step === "repo" && (');
  assert.ok(start > 0 && end > start, "HARNESS: the computer step is gone");
  const { companionDiscovery } = await import("../src/lib/companion-discovery.js");
  const { transformWithOxc } = await import("vite");
  const { renderToStaticMarkup } = require("react-dom/server");
  const React = require("react");
  const Pill = ({ ok, wait, children }) => React.createElement(
    "span", { className: ok ? "pill ok" : wait ? "pill wait" : "pill" }, children,
  );
  const companion = null;
  const discovery = companionDiscovery(companion);
  const noop = () => {};
  const locals = {
    step: "computer",
    brand: "Your company",
    doorRows: {
      helper: { title: "Helper app", detail: "Not running", label: "Not running", ok: false },
      worker: { title: "Worker on this machine", detail: "Not on shift", label: "Not on shift", ok: false },
    },
    discovery,
    companion,
    computerOk: false,
    claudeFound: false,
    pairHint: "",
    pairing: false,
    isOwner: true,
    runAsMe: true,
    setRunAsMe: noop,
    keepOnline: false,
    setKeepOnline: noop,
    openHint: "",
    setOpenHint: noop,
    helperDownloadHref: () => "#install-link",
    helperOpenHref: () => "#open-link",
    platformNotice: null,
    connectMac: noop,
    onOpenClassic: noop,
    setStep: noop,
    Pill,
  };
  const names = Object.keys(locals);
  const jsx = `export default function F({ ${names.join(", ")} }) { return (<>${DOOR.slice(start, end)}</>); }`;
  const out = await transformWithOxc(jsx, "fragment.jsx", { jsx: { runtime: "automatic" } });
  const code = out.code.replace(
    /from "react\/jsx-runtime"/g,
    `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`,
  );
  const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
  return renderToStaticMarkup(mod.default(locals));
}

/** The floor a package of this repository declares (packages/<pkg>, bin/packages.mjs), or null when it is absent. */
function siblingFloor(pkg) {
  const path = join(packageDir(pkg, ROOT), "package.json");
  if (!existsSync(path)) return null;
  const range = String(JSON.parse(readFileSync(path, "utf8")).engines?.node || "");
  const floor = Number(/^>=\s*(\d+)/.exec(range)?.[1]);
  assert.ok(Number.isInteger(floor), `HARNESS: ${pkg} engines.node is not a >=<major> range: ${range}`);
  return { floor, range };
}

describe("the number is the worker's own floor", () => {
  it(`morning/package.json engines.node is exactly >=${MIN} (the package the user installs)`, (t) => {
    const m = siblingFloor("morning");
    if (!m) return t.skip("NOT_MEASURED: no packages/morning in this checkout");
    assert.equal(m.floor, MIN, `the page asks for Node ${MIN}, morning declares ${m.range}`);
  });

  it(`stwin/package.json engines.node is not above ${MIN} (it runs bundled inside morning)`, (t) => {
    const s = siblingFloor("stwin");
    if (!s) return t.skip("NOT_MEASURED: no packages/stwin in this checkout");
    assert.ok(s.floor <= MIN,
      `the page asks for Node ${MIN}, but the stwin bundled in the worker declares ${s.range}: `
        + "on the Node the page names, the worker's runtime would not run");
  });
});

/** Every Node major a passage of visitor text names as the floor. */
const namedFloors = (text) => [...text.matchAll(/Node\.js\s+(\d+)\s+or\s+newer|a\s+version\s+below\s+(\d+)/g)]
  .map((m) => Number(m[1] ?? m[2]));

describe("the connect door says which Node and where, before Install", () => {
  it("the rendered door names Node.js 22 or newer and links the official download", async () => {
    const html = await renderInstallDoor();
    const text = visible(html);
    assert.ok(text.includes(`the helper needs Node.js ${MIN} or newer on this machine`),
      `the door does not say "Node.js ${MIN} or newer": ${text.slice(0, 600)}`);
    assert.match(text, /it does not install Node/);
    assert.ok(html.includes(`href="${URL_}"`), "the door does not link the official Node download");
    assert.ok(text.includes(`node --version`), "the door does not say how to check");
    const floors = namedFloors(text);
    assert.ok(floors.length >= 2, `HARNESS: expected the door to name the floor twice, found ${floors.length}`);
    assert.deepEqual(floors.filter((n) => n !== MIN), [],
      `the door names Node ${floors.join(", ")} while the worker's floor is ${MIN}`);
  });

  it("it is said before the download is described and before the Install link", async () => {
    const html = await renderInstallDoor();
    const node = html.search(/needs Node\.js \d+ or newer/);
    const link = html.indexOf(`href="${URL_}"`);
    const download = html.indexOf("Install downloads one folder");
    const install = html.indexOf('href="#install-link"');
    assert.ok(node > 0 && download > 0 && install > 0, "HARNESS: a landmark did not render");
    assert.ok(node < download, "the Node requirement is not the first thing said about the download");
    assert.ok(link < install, "the Node download link comes after the Install link");
  });

  it("the unversioned sentence is gone from the door", () => {
    assert.doesNotMatch(DOOR, /It needs Node already on this Mac/);
  });
});

describe("the classic setup's detail says the same", () => {
  it("names the version and the address, not an unversioned 'Node'", () => {
    const at = SETUP.indexOf("Machine commands (optional detail)");
    assert.ok(at > 0, "HARNESS: the classic Machine commands detail is gone");
    const block = SETUP.slice(at, SETUP.indexOf("</details>", at)).replace(/\s+/g, " ");
    assert.doesNotMatch(block, /needs Node already on this Mac/);
    assert.ok(block.includes(`Node.js ${MIN} or newer`), `classic detail gives no version: ${block}`);
    const floors = namedFloors(block);
    assert.ok(floors.length >= 2, `HARNESS: expected the classic detail to name the floor twice, found ${floors.length}`);
    assert.deepEqual(floors.filter((n) => n !== MIN), [],
      `the classic detail names Node ${floors.join(", ")} while the worker's floor is ${MIN}`);
    assert.ok(block.includes(`href="${URL_}"`), "classic detail gives no address");
  });
});

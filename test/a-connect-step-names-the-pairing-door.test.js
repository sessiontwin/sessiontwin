/**
 * THE CONNECT STEP NAMES THE PAIRING DOOR, AND AN OFF CONFIRM SAYS WHY.
 *
 * Two first-hour defects, read off main 96ae435.
 *
 * 1. The tools page's link step (src/lib/machine-tools.js
 *    `machineToolConnectSteps` → `link_machine`) said "Settings → Environments
 *    → Create token, then run the morning link command". On the Supabase plane
 *    that button is never rendered — `canMintCliToken("supabase") === false`
 *    (src/lib/company-mac-state.js), and Settings shows the Classic link button
 *    only behind it — so `morning link` waits on a token the user cannot get. The
 *    door that does work is pairing: Settings → Connections → Connect this Mac,
 *    or the re-link command, and a code the user approves as the owner.
 *
 * 2. The connect step's Confirm (src/components/ConnectWorkspacePreview.jsx) is
 *    disabled when `isOwner !== true` and said nothing. The setup page holds
 *    `isOwner` three-valued (src/lib/onboarding-setup-read.js): false is a read
 *    that named someone else, null is a read that has not landed or failed. An
 *    off button now says which, beside itself. The gate is unchanged.
 *
 * The render is the real computer-step JSX cut from the door, with the named
 * locals bound — the same construction as
 * test/the-connect-page-says-why-the-worker-refuses.test.js.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const DOOR = readFileSync(join(ROOT, "src/components/ConnectWorkspacePreview.jsx"), "utf8");

const BARE_LINK = /(^|[^/\w])morning link\b/;
const BARE_CONNECT = /(^|[^/\w])morning connect\b/;

async function linkStep(mod = "../src/lib/machine-tools.js") {
  const { machineToolConnectSteps } = await import(mod);
  return machineToolConnectSteps("cli://claude-code", { cli_linked: false }).find((s) => s.id === "link_machine");
}

describe("the link step sends them through the pairing door", () => {
  it("it names Settings → Connections → Connect this Mac and a code the user approves", async () => {
    const step = await linkStep();
    assert.ok(step, "harness: no link_machine step for an unlinked machine");
    assert.match(step.detail, /Settings → Connections → Connect this machine/,
      `the link step does not name the pairing door: ${step.detail}`);
    assert.match(step.detail, /approve the code/i, `the link step does not say the user approves a code: ${step.detail}`);
  });

  it("it names neither Create token nor a bare morning link", async () => {
    const step = await linkStep();
    const said = `${step.title}\n${step.detail}\n${step.cmd ?? ""}`;
    assert.doesNotMatch(said, /Create token/i,
      "the link step sends them to a Create token button the Supabase plane never renders");
    assert.doesNotMatch(said, BARE_LINK, "the link step hands their `morning link`, which needs a token the user cannot get");
    assert.doesNotMatch(said, BARE_CONNECT, "the link step hands them a bare morning connect, exit 127 on their Mac");
  });

  it("the button it sends them to exists: Settings' Connections carries Connect this Mac", () => {
    const settings = readFileSync(join(ROOT, "src/pages/Settings.jsx"), "utf8");
    assert.match(settings, /\{ id: "connections", label: "Connections" \}/, "Settings has no Connections section");
    assert.match(settings, />\s*Connect this machine\s*</, "Settings no longer renders a Connect this machine control");
  });

  it("a linked machine is not told to link again", async () => {
    const { machineToolConnectSteps } = await import("../src/lib/machine-tools.js");
    const steps = machineToolConnectSteps("cli://claude-code", { cli_linked: true });
    assert.ok(!steps.some((s) => s.id === "link_machine"));
  });

  it("the base44 twin says the same step (the two copies are pinned body-for-body)", async () => {
    assert.deepEqual(await linkStep("../base44/shared/machine-tools.js"), await linkStep());
  });

  it("guards the guard: the bare-command patterns catch the old sentence", () => {
    assert.match("then run the morning link command.", BARE_LINK);
    assert.doesNotMatch("~/.sessiontwin/worker/node_modules/.bin/morning link", BARE_LINK);
  });
});

/** The computer step of the door, rendered with the named locals bound. */
async function renderComputerStep({ isOwner, computerOk = false }) {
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
  const companion = {
    ok: true,
    service: "morning-companion",
    companion_nonce: "nonce-1",
    repo: "~/code/app",
    repo_identity: "acme/app",
    tools: ["cli://claude-code"],
    connect: null,
  };
  const discovery = companionDiscovery(companion);
  const noop = () => {};
  const locals = {
    step: "computer",
    brand: "Your company",
    doorRows: {
      helper: { title: "Helper app", detail: "Running on this machine", label: "Running", ok: true },
      worker: { title: "Worker on this machine", detail: "Not on shift", label: "Not on shift", ok: false },
    },
    discovery,
    companion,
    computerOk,
    claudeFound: Boolean(discovery.claudeReady),
    pairHint: "",
    pairing: false,
    isOwner,
    runAsMe: true,
    setRunAsMe: noop,
    keepOnline: false,
    setKeepOnline: noop,
    openHint: "",
    setOpenHint: noop,
    helperDownloadHref: () => "#",
    helperOpenHref: () => "#",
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

/** The Confirm button's opening tag. */
function confirmTag(html) {
  const m = html.match(/<button[^>]*>Confirm<\/button>/);
  assert.ok(m, `HARNESS: no Confirm button rendered:\n${html.slice(0, 600)}`);
  return m[0];
}

const NOT_OWNER = /only the company(&#x27;|')s owner can connect a machine/;
const OWNER_UNREAD = /has not been able to read who owns this company/;

describe("an off Confirm says why, beside the button", () => {
  it("isOwner false: Confirm is off and the page says only the owner can connect a Mac", async () => {
    const html = await renderComputerStep({ isOwner: false });
    assert.match(confirmTag(html), /disabled=""/, "the gate changed: Confirm is on for someone who is not the owner");
    assert.match(html, NOT_OWNER, "Confirm is off for a non-owner and the page does not say why");
    assert.match(html, /Ask the owner to open this page/);
    assert.doesNotMatch(html, OWNER_UNREAD, "a read that named someone else was shown as an unread one");
  });

  it("isOwner null: Confirm is off and the page says ownership has not been read, and to reload", async () => {
    const html = await renderComputerStep({ isOwner: null });
    assert.match(confirmTag(html), /disabled=""/, "the gate changed: Confirm is on before ownership is read");
    assert.match(html, OWNER_UNREAD, "Confirm is off while ownership is unread and the page does not say why");
    assert.match(html, /Reload the page/);
    assert.doesNotMatch(html, NOT_OWNER, "an unread owner was told the user is not the owner");
  });

  it("isOwner true: no reason is shown, and Confirm is on", async () => {
    const html = await renderComputerStep({ isOwner: true });
    assert.doesNotMatch(confirmTag(html), /disabled/, "harness: Confirm should be on for the owner with the helper ready");
    assert.doesNotMatch(html, /Confirm is off/);
  });

  it("a connected Mac shows Continue, not a Confirm reason", async () => {
    const html = await renderComputerStep({ isOwner: false, computerOk: true });
    assert.doesNotMatch(html, /Confirm is off/);
  });
});

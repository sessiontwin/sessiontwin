/**
 * AN UNREAD TOOL IS UNKNOWN, NOT DISCONNECTED.
 *
 * THE-COMPANY.md §38 (No Fiction). MachineToolConnectors used to read
 *
 *     const statuses = health?.machine_tools?.length
 *       ? health.machine_tools
 *       : MACHINE_TOOLS.map((t) => ({ ...t, connected: false, online: false }));
 *
 * so a health read that failed (health: null), was still pending, or came back
 * without a `machine_tools` array was turned into a confident measurement:
 * "Claude Code · Not connected" and a primary "Connect with Claude Code"
 * button — drawn beside the page's own "Connection health is Unknown" card.
 * A founder whose Mac IS linked is sent back to redo setup in them first hour.
 *
 * HOW THIS FILE MEASURES. It compiles the real component and renders it through
 * react-dom/server, on the recipe `a-failed-read-is-not-a-progress-state.test.js`
 * uses. A source-text assertion cannot tell a pill that is drawn from one behind
 * a branch that never runs.
 *
 * MUTATION — restore the fallback above (connected:false for every tool when
 * machine_tools is not an array) and tests 1 and 2 go red on
 * "a failed read rendered as a measured disconnect".
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const COMPONENT = join(ROOT, "src/components/MachineToolConnectors.jsx");

async function render(props) {
  const { transformWithOxc } = await import("vite");
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  // A stylesheet import is a bundler concern; node cannot import .css.
  const source = readFileSync(COMPONENT, "utf8").replace(/^import\s+"[^"]+\.css";\s*$/gm, "");
  const out = await transformWithOxc(source, "MachineToolConnectors.jsx", {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(COMPONENT);
  const code = out.code.replace(/from\s+"([^"]+)"/g, (whole, spec) => {
    if (spec.startsWith(".")) return `from "${pathToFileURL(join(dir, spec)).href}"`;
    return `from "${pathToFileURL(require.resolve(spec)).href}"`;
  });
  const mod = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  return renderToStaticMarkup(createElement(mod.default, props));
}

const refresh = () => {};

function assertUnknownNotDisconnected(html) {
  assert.doesNotMatch(html, /Not connected/, `a failed read rendered as a measured disconnect: ${html}`);
  assert.doesNotMatch(html, /Connect with Claude Code/, `a failed read offered setup again: ${html}`);
  assert.match(html, /Unknown/, `the unread state was not named: ${html}`);
  assert.match(html, /Whether this tool is connected could not be read/);
  assert.match(html, /Refresh status/);
}

describe("an unread machine-tools status renders Unknown", () => {
  it("1 · health: null (the read failed or is pending)", async () => {
    assertUnknownNotDisconnected(await render({ health: null, onRefresh: refresh }));
  });

  it("2 · health: {} (the report carries no machine_tools array)", async () => {
    assertUnknownNotDisconnected(await render({ health: {}, onRefresh: refresh }));
  });

  it("3 · machine_tools that is not an array is not a list of tools", async () => {
    assertUnknownNotDisconnected(
      await render({ health: { workspace: {}, machine_tools: { "claude-code": true } }, onRefresh: refresh }),
    );
  });

  it("4 · compact (onboarding) says the same thing", async () => {
    assertUnknownNotDisconnected(await render({ health: null, compact: true, onRefresh: refresh }));
  });

  it("5 · with no refresh handler the sentence does not point at a missing button", async () => {
    const html = await render({ health: null });
    assert.doesNotMatch(html, /Not connected/);
    assert.doesNotMatch(html, /Connect with Claude Code/);
    assert.match(html, /Unknown/);
    assert.match(html, /Whether this tool is connected could not be read/);
    assert.doesNotMatch(html, /Refresh status/);
  });
});

describe("a measured status is still shown as measured", () => {
  it("6 · connected:true reads Connected, not Unknown", async () => {
    const html = await render({
      health: {
        workspace: { cli_linked: true, worker_online: true },
        machine_tools: [
          { id: "claude-code", label: "Claude Code", connected: true, environment_label: "Studio Mac" },
        ],
      },
      onRefresh: refresh,
    });
    assert.match(html, /Connected/);
    assert.match(html, /Ready on Studio Mac/);
    assert.match(html, /How Claude Code connects/);
    assert.doesNotMatch(html, /Unknown/);
    assert.doesNotMatch(html, /could not be read/);
  });

  it("7 · a measured connected:false still reads Not connected and offers Connect", async () => {
    const html = await render({
      health: {
        workspace: {},
        machine_tools: [{ id: "claude-code", label: "Claude Code", connected: false }],
      },
      onRefresh: refresh,
    });
    assert.match(html, /Not connected/);
    assert.match(html, /Connect with Claude Code/);
    assert.doesNotMatch(html, /Unknown/);
  });
});

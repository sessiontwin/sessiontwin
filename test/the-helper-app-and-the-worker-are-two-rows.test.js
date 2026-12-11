/**
 * 2026-09-28 · the connect door read
 *   "Companion — Running · folder ready — ONLINE"
 * directly above
 *   "This Mac — Work paused — this Mac is offline — PAUSED"
 * — one Mac, called online and offline at once. Both rows were true: the first
 * is the local helper app answering on 127.0.0.1, the second is whether a
 * worker on this Mac is on shift for the company. The rows must say which
 * thing each one measures, and no state may be invented to get there.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));

/**
 * Render the connect step's first rows exactly as the door writes them, with
 * the door's own Pill, and the rows the library returns bound as doorRows.
 * Forbidding three old strings alone let "Companion on this Mac — ONLINE"
 * back in above "Worker on this Mac — Not on shift" (audit F135).
 */
async function renderComputerRows(door, doorRows) {
  const step = door.indexOf('{step === "computer" && (');
  assert.ok(step > 0, "HARNESS: the connect step is not in the door");
  const at = door.indexOf('<div className="cwp-row">', step);
  const end = door.indexOf("{discovery.ready && discovery.repoIdentity && (", at);
  assert.ok(at > step && end > at, "HARNESS: the connect step's rows are not where they were");
  const pill = door.match(/function Pill\([\s\S]*?\n\}\n/);
  assert.ok(pill, "HARNESS: the door's Pill is not in the door");
  const { transformWithOxc } = await import("vite");
  const { renderToStaticMarkup } = require("react-dom/server");
  const jsx = `${pill[0]}\nexport default function F({ doorRows }) { return (<>${door.slice(at, end)}</>); }`;
  const out = await transformWithOxc(jsx, "door-rows.jsx", { jsx: { runtime: "automatic" } });
  const code = out.code.replace(
    /from "react\/jsx-runtime"/g,
    `from "${pathToFileURL(require.resolve("react/jsx-runtime")).href}"`,
  );
  const mod = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
  return renderToStaticMarkup(mod.default({ doorRows }));
}

describe("the connect door names the helper app and the worker apart", () => {
  let lib;
  let door;
  before(async () => {
    lib = await import("../src/lib/company-mac-state.js");
    door = readFileSync(join(root, "src/components/ConnectWorkspacePreview.jsx"), "utf8");
  });

  it("the door does not print the two ambiguous headings", () => {
    assert.doesNotMatch(door, /<h3>Companion<\/h3>/, "'Companion' does not tell a reader it is the local helper app");
    assert.doesNotMatch(door, /<h3>This machine<\/h3>/, "'This machine' beside a running helper reads as a contradiction");
    assert.doesNotMatch(door, /\? "Online" : "Waiting"/, "the helper's pill said Online above a Mac called offline");
  });

  it("a running helper beside a paused worker reads as two different facts", () => {
    assert.equal(typeof lib.connectDoorRows, "function", "connectDoorRows must exist");
    const mac = lib.companyMacState({ workspace: { cli_linked: true, worker_online: false } });
    assert.equal(mac.id, "paused");
    const rows = lib.connectDoorRows({ ok: true }, mac);
    assert.equal(rows.helper.title, "Helper app");
    assert.equal(rows.worker.title, "Worker on this machine");
    assert.notEqual(rows.helper.title, rows.worker.title);
    assert.equal(rows.helper.label, "Running");
    assert.equal(rows.worker.label, "Not on shift");
    assert.doesNotMatch(rows.worker.detail, /offline/i, "the helper is answering on this machine — the machine is not offline");
    assert.match(rows.worker.detail, /helper app is running/);
    assert.equal(rows.worker.ok, false);
  });

  it("the door renders those two rows as the library words them, and nothing else", async () => {
    assert.match(door, /const doorRows = connectDoorRows\(companion, mac\);/, "the rows are the probed helper and the measured Mac");
    const mac = lib.companyMacState({ workspace: { cli_linked: true, worker_online: false } });
    const html = await renderComputerRows(door, lib.connectDoorRows({ ok: true, repo: "acme/app" }, mac));
    const headings = [...html.matchAll(/<h3>(.*?)<\/h3>/g)].map((m) => m[1]);
    const pills = [...html.matchAll(/<span class="pill( ok| wait)?">(.*?)<\/span>/g)].map((m) => `${m[2]}|${(m[1] || "").trim()}`);
    assert.deepEqual(headings, ["Helper app", "Worker on this machine"], html);
    assert.deepEqual(pills, ["Running|ok", "Not on shift|wait"], html);
    assert.match(html, /Running on this machine · acme\/app/);
    assert.match(html, /helper app is running/);
    assert.doesNotMatch(html, /online|offline/i, "one Mac is not called online and offline at once");
  });

  it("the door's rows follow doorRows, not one fixture: a helper never detected is not called Running", async () => {
    // One render in one state let a hardcoded <Pill ok>Running</Pill> pass:
    // the door would tell them the helper app runs when it was never detected.
    const mac = lib.companyMacState({ workspace: { cli_linked: true, worker_online: true } });
    const rows = lib.connectDoorRows(null, mac);
    assert.equal(rows.worker.label, "Degraded", "HARNESS: the flipped state is not the one this case needs");
    const html = await renderComputerRows(door, rows);
    const headings = [...html.matchAll(/<h3>(.*?)<\/h3>/g)].map((m) => m[1]);
    const details = [...html.matchAll(/<h3>.*?<\/h3><p>(.*?)<\/p>/g)].map((m) => m[1]);
    const pills = [...html.matchAll(/<span class="pill( ok| wait)?">(.*?)<\/span>/g)].map((m) => `${m[2]}|${(m[1] || "").trim()}`);
    assert.deepEqual(headings, ["Helper app", "Worker on this machine"], html);
    assert.deepEqual(details, ["Not detected on this machine yet", mac.detail], html);
    assert.deepEqual(pills, ["Waiting|wait", "Degraded|wait"], html);
    assert.doesNotMatch(html, /Running/, "a helper that never answered is not Running");

    // And every field of both rows is bound, including a worker that is ok while the helper is not.
    const probe = {
      helper: { title: "H-title", detail: "H-detail", label: "H-label", ok: false },
      worker: { title: "W-title", detail: "W-detail", label: "W-label", ok: true },
    };
    const bound = await renderComputerRows(door, probe);
    assert.deepEqual([...bound.matchAll(/<h3>(.*?)<\/h3>/g)].map((m) => m[1]), ["H-title", "W-title"], bound);
    assert.deepEqual([...bound.matchAll(/<h3>.*?<\/h3><p>(.*?)<\/p>/g)].map((m) => m[1]), ["H-detail", "W-detail"], bound);
    assert.deepEqual(
      [...bound.matchAll(/<span class="pill( ok| wait)?">(.*?)<\/span>/g)].map((m) => `${m[2]}|${(m[1] || "").trim()}`),
      ["H-label|wait", "W-label|ok"],
      bound,
    );
  });

  it("every other state passes through companyMacState's own words", () => {
    const mac = lib.companyMacState({ workspace: { cli_linked: false } });
    const rows = lib.connectDoorRows(null, mac);
    assert.equal(rows.worker.label, mac.label);
    assert.equal(rows.worker.detail, mac.detail);
    assert.equal(rows.helper.label, "Waiting");
    assert.equal(rows.helper.detail, "Not detected on this machine yet");
  });
});

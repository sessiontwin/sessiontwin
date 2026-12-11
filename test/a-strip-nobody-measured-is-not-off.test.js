/**
 * SECTION D2 — AN UNMEASURED CONNECTION IS NOT A DISCONNECTED ONE.
 * THE-COMPANY.md §38 (No Fiction): unknown means UNKNOWN.
 *
 * Formation's five chips read raw Booleans off `health?.workspace || {}`:
 *
 *     { id: "cli", label: "CLI", ok: Boolean(w.cli_linked) }
 *
 * With `health` null — the page's initial state, and its state after a failed
 * or absent `connection_health` — every chip rendered grey and "off", telling
 * the founder that their CLI, GitHub and Gmail are NOT CONNECTED. That is a
 * measurement, and nobody had taken it. A founder who has connected everything
 * was being shown a screen that says the user has connected nothing.
 *
 * `company-mac-state.js` already owns the distinction (`id: "unknown"`,
 * "This Mac has not been measured."), so the strip routes through it rather
 * than growing a second vocabulary beside it.
 *
 * Mutation: default the strip to Booleans again, drop the unknown state, or
 * collapse unknown into off → this file goes red.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { UNKNOWN } from "../src/lib/honest-display.js";
import { companyMacState } from "../src/lib/company-mac-state.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = join(ROOT, "src/pages/Formation.jsx");
const src = readFileSync(PAGE, "utf8");

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ""))
    .replace(/^[ \t]*\/\/.*$/gm, "")
    .replace(/([^:'"`\\])\/\/[^\n"'`]*$/gm, "$1");
}

function loadFn(source, name, deps = {}) {
  const start = source.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, `${name} is not exported from Formation.jsx`);
  const end = source.indexOf("\n}\n", start);
  assert.ok(end > start, `${name} has no top-level close brace`);
  const body = source.slice(start, end + 2).replace(/^export /, "");
  const keys = Object.keys(deps);
  return new Function(...keys, `${body}\nreturn ${name};`)(...keys.map((k) => deps[k]));
}

const healthStrip = loadFn(src, "healthStrip", { UNKNOWN, companyMacState });
const IDS = ["cli", "watch", "github", "repos", "gmail"];

describe("a strip nobody measured says Unknown, not off", () => {
  for (const health of [null, undefined, {}, { workspace: null }, { workspace: undefined }]) {
    it(`health = ${JSON.stringify(health)} renders five Unknown chips, zero claims`, () => {
      const strip = healthStrip(health);
      assert.deepEqual(strip.map((s) => s.id), IDS);
      for (const chip of strip) {
        assert.equal(chip.state, "unknown", chip.id);
        assert.equal(chip.ok, null, `${chip.id} still asserts a boolean`);
        assert.match(chip.text, new RegExp(`${UNKNOWN}$`), chip.id);
        assert.equal(chip.title, "This machine has not been measured.", chip.id);
      }
      assert.equal(strip.filter((s) => s.state === "off").length, 0);
      assert.equal(strip.filter((s) => s.state === "on").length, 0);
    });
  }

  it("a measured workspace still says off — Unknown did not swallow the negative", () => {
    const strip = healthStrip({ workspace: { cli_linked: false, worker_online: false } });
    for (const chip of strip) {
      assert.equal(chip.state, "off", chip.id);
      assert.equal(chip.ok, false, chip.id);
      assert.equal(chip.text, chip.label, chip.id);
      assert.doesNotMatch(chip.text, /Unknown/);
    }
  });

  it("a measured workspace still says on where it is connected", () => {
    const strip = healthStrip({
      workspace: {
        cli_linked: true,
        worker_online: true,
        github_connected: true,
        repos_registered: 2,
        gmail_connected: false,
      },
    });
    const by = Object.fromEntries(strip.map((s) => [s.id, s]));
    assert.equal(by.cli.state, "on");
    assert.equal(by.watch.state, "on");
    assert.equal(by.github.state, "on");
    assert.equal(by.repos.state, "on");
    assert.equal(by.gmail.state, "off");
  });

  it("repos_registered 0 is measured-off, not unknown", () => {
    const strip = healthStrip({ workspace: { cli_linked: true, repos_registered: 0 } });
    const repos = strip.find((s) => s.id === "repos");
    assert.equal(repos.state, "off");
    assert.equal(repos.ok, false);
  });

  it("a flat health payload (no .workspace wrapper) is still a measurement", () => {
    // companyMacState accepts either shape; the strip must not disagree with it.
    const strip = healthStrip({ cli_linked: true, github_connected: true });
    assert.equal(companyMacState({ cli_linked: true }).id !== "unknown", true);
    assert.equal(strip.find((s) => s.id === "cli").state, "on");
    assert.equal(strip.find((s) => s.id === "github").state, "on");
    assert.equal(strip.find((s) => s.id === "gmail").state, "off");
  });
});

describe("the page renders three states, and the third is visible", () => {
  it("Formation routes the strip through companyMacState, not raw Booleans", () => {
    const code = stripComments(src);
    assert.match(code, /import \{ companyMacState \} from "\.\.\/lib\/company-mac-state\.js"/);
    assert.match(code, /companyMacState\(health\)/);
    assert.doesNotMatch(
      code,
      /ok: Boolean\(w\.cli_linked\)/,
      "Formation is back to asserting a Boolean for an unmeasured connection",
    );
  });

  it("the chip carries its state as a class and the legend names Unknown", () => {
    const code = stripComments(src);
    assert.match(code, /className=\{`formation-chip \$\{s\.state\}`\}/);
    assert.doesNotMatch(
      code,
      /formation-chip\$\{s\.ok \? " on" : ""\}/,
      "the chip is back to a two-state on/off render",
    );
    assert.match(code, /s\.state === "unknown"/);
  });

  it("the UNKNOWN chip is visually distinct in the stylesheet, not just semantically", () => {
    const css = readFileSync(join(ROOT, "src/styles/formation.css"), "utf8");
    assert.match(
      css,
      /\.formation-chip\.unknown\s*\{/,
      "an unmeasured chip would render identically to a measured-off one",
    );
    assert.match(css, /\.formation-legend \.unknown i/);
  });
});

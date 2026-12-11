/**
 * SECTION D3 — A FAILED CALL IS FAILED. THE-COMPANY.md §38 (No Fiction).
 *
 * Formation's `refresh` fetched three things in one `Promise.all`. Two of them
 * carried `.catch(() => null)`; `connection_health` did not. So one health
 * failure rejected the whole `Promise.all`, the outer bare redirect-comment
 * catch swallowed the rejection, `health` stayed null, the proposal effect
 * early-returned on `if (!health) return;`, and the founder was left on a
 * Formation page with NO PROPOSALS AND NO ERROR.
 *
 * That screen is a lie of omission: it looks like a company with nothing to
 * recommend, and it is a company whose measurement never came back.
 *
 * The fix is a WORD, not a default. `health = { workspace: {} }` would clear
 * the blank screen and buy it with five confident "not connected" chips — the
 * failure mode D2 exists to kill. UNKNOWN in, UNKNOWN out.
 *
 * Mutation: go back to Promise.all, drop the health catch, silence the outer
 * catch, or default a failure to an empty workspace → this file goes red.
 */
import { describe, it } from "node:test";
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

const code = stripComments(src);
const healthFromSettled = loadFn(src, "healthFromSettled");
const settledValue = loadFn(src, "settledValue");
const isRedirectSignal = loadFn(src, "isRedirectSignal");
const healthStrip = loadFn(src, "healthStrip", { UNKNOWN, companyMacState });

describe("a rejected connection_health becomes a word, not a blank page", () => {
  it("a rejection names itself", async () => {
    const [settled] = await Promise.allSettled([
      Promise.reject(new Error("edge function 503")),
    ]);
    const got = healthFromSettled(settled);
    assert.equal(got.health, null);
    assert.equal(got.error, "edge function 503");
    assert.notEqual(got.error, "");
  });

  it("a rejection with no message still produces a readable failure", async () => {
    for (const reason of ["boom", 0, null, undefined]) {
      // eslint-disable-next-line no-await-in-loop
      const [settled] = await Promise.allSettled([Promise.reject(reason)]);
      const got = healthFromSettled(settled);
      assert.equal(got.health, null);
      assert.ok(got.error.length > 0, `empty error for reason ${String(reason)}`);
    }
  });

  it("a resolved { error } envelope is a failure too, not a health payload", () => {
    const got = healthFromSettled({ status: "fulfilled", value: { error: "workspace not found" } });
    assert.equal(got.health, null);
    assert.equal(got.error, "workspace not found");
  });

  it("a resolved nothing is a failure, not an empty measurement", () => {
    for (const value of [null, undefined]) {
      const got = healthFromSettled({ status: "fulfilled", value });
      assert.equal(got.health, null);
      assert.ok(got.error.length > 0);
    }
  });

  it("a real payload passes through untouched, error empty", () => {
    const payload = { workspace: { cli_linked: true, repos_registered: 1 } };
    const got = healthFromSettled({ status: "fulfilled", value: payload });
    assert.equal(got.health, payload);
    assert.equal(got.error, "");
  });

  it("the failure is NOT papered over as 'not connected' — D2's failure mode", () => {
    const got = healthFromSettled({ status: "rejected", reason: new Error("timeout") });
    // health null → every chip is Unknown, not five confident greys.
    const strip = healthStrip(got.health);
    assert.equal(strip.every((s) => s.state === "unknown"), true);
    assert.equal(strip.some((s) => s.ok === false), false);
    assert.notDeepEqual(got.health, { workspace: {} });
  });
});

describe("one failing call does not delete the other two", () => {
  it("repos and the OS snapshot survive a health rejection", async () => {
    const settled = await Promise.allSettled([
      Promise.reject(new Error("health down")),
      Promise.resolve({ repositories: [{ full_name: "a/b" }] }),
      Promise.resolve({ agents: [{ id: "x" }] }),
    ]);
    const { health, error } = healthFromSettled(settled[0]);
    assert.equal(health, null);
    assert.ok(error);
    assert.deepEqual(settledValue(settled[1]).repositories, [{ full_name: "a/b" }]);
    assert.deepEqual(settledValue(settled[2]).agents, [{ id: "x" }]);
  });

  it("a rejected repos call is still tolerated as null", async () => {
    const [settled] = await Promise.allSettled([Promise.reject(new Error("nope"))]);
    assert.equal(settledValue(settled), null);
  });
});

describe("only the auth redirect throw may be swallowed", () => {
  it("requireAuth's redirect signals are recognised", () => {
    assert.equal(isRedirectSignal(new Error("redirecting to sign in")), true);
    assert.equal(isRedirectSignal(new Error("redirecting to local live inject")), true);
  });

  it("every other failure is not a redirect, so it must surface", () => {
    for (const ex of [
      new Error("workspace get failed"),
      new TypeError("client.auth is undefined"),
      "boom",
      null,
    ]) {
      assert.equal(isRedirectSignal(ex), false, String(ex));
    }
  });
});

describe("the page wires the failure to something the founder can read", () => {
  it("refresh uses allSettled and no longer leaves connection_health uncaught", () => {
    assert.match(code, /Promise\.allSettled/);
    assert.doesNotMatch(
      code,
      /await Promise\.all\(\[/,
      "refresh is back to Promise.all — one health failure deletes the page again",
    );
    assert.match(code, /healthFromSettled\(hRes\)/);
    assert.match(code, /setHealthError\(healthErr\)/);
  });

  it("the outer catch is no longer bare", () => {
    assert.doesNotMatch(
      code,
      /\}\s*catch\s*\{\s*\}/,
      "Formation still has a catch that swallows a real failure",
    );
    assert.match(code, /catch \(ex\)/);
    assert.match(code, /isRedirectSignal\(ex\)/);
    assert.match(code, /setHealthError\(ex\?\.message/);
  });

  it("a health failure renders an alert that says FAILED, plus a retry", () => {
    assert.match(code, /formation-load-error/);
    assert.match(code, /role="alert"/);
    assert.match(code, /Connections could not be measured — FAILED/);
    assert.match(code, /onClick=\{retryHealth\}/);
    assert.match(code, /function retryHealth\(\)/);
  });

  it("the failure banner is outside the step branches, so it cannot be hidden", () => {
    const main = code.indexOf('<main className="formation-main">');
    const banner = code.indexOf("formation-load-error");
    const firstStep = code.indexOf('{step === "recommend" && (');
    assert.ok(main >= 0 && banner > main, "banner is not inside <main>");
    assert.ok(banner < firstStep, "banner only renders on one wizard step");
  });

  it("the alert is styled, so it is not an invisible div", () => {
    const css = readFileSync(join(ROOT, "src/styles/formation.css"), "utf8");
    assert.match(css, /\.formation-load-error\s*\{/);
  });
});

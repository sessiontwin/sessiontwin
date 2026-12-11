/**
 * THE COMPANION ANSWERS THE OFFICE IT IS CONFIGURED FOR — AND NOTHING WIDER
 * (ruling R6, 2026-10-25), and the tarball `npm pack` writes is never committed.
 *
 * THE DEFECT. The companion's browser allowlist (lib/companion.js
 * `isAllowedCompanionOrigin`) admitted localhost and *.sessiontwin.ai — the
 * hosted product — and nothing else. A self-hoster whose office is
 * https://office.example.com, with morning configured for it
 * (MORNING_OFFICE_URL, a distribution's plane.json `office_url`, or the office
 * recorded with their link), opened their own Connect page and every call to the
 * companion was refused "origin not allowed". The office morning PRINTS
 * (lib/office-link.js `officeFor`) and the office the companion ANSWERS were
 * two different answers to one question.
 *
 * THE RULE. The companion also admits exactly the configured office's origin:
 * scheme, host and port equal, https (or loopback for a loopback plane, which
 * localhost already covers). Never a wildcard: a configured value of `*`, a
 * plain-http office on another host, or a lookalike that starts or ends like
 * the configured one admits nothing, and no response ever carries
 * `Access-Control-Allow-Origin: *`.
 *
 * THE OBSERVABLES, healthy vs broken, on a running companion:
 *   - GET /health with `Origin: https://office.example.com` and that office
 *     configured: 200 and the origin reflected. Broken: 403 "origin not allowed".
 *   - the same request with NOTHING configured: 403 (the control — the 200
 *     above comes from the configuration, not from an allowlist that admits
 *     everyone).
 *   - lookalikes and `*`: 403, never `*` in the header.
 *
 * THE TARBALL. `npm pack` of @sessiontwin/morning writes
 * `sessiontwin-morning-<version>.tgz`; .gitignore listed `/morning-*.tgz`, a
 * name npm never writes, so the build output showed up as an untracked file
 * one `git add -A` from being committed. Measured with `git check-ignore`, the
 * thing that decides, not by reading .gitignore's text.
 */
import { it } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const OFFICE = "https://office.example.com";
const TEST_REF = "test-plane-ref";
const PLANE_KEYS = ["MORNING_SUPABASE_REF", "MORNING_API_BASE", "SESSIONTWIN_API_BASE", "MORNING_OFFICE_URL",
  "MORNING_HOSTED", "SESSIONTWIN_WORKER_TOKEN", "MORNING_HOME", "MORNING_COMPANION_PORT"];

/**
 * Start a real companion in a child process with exactly `extra` configured,
 * send GET /health with each origin, and return what came back. A child, so
 * nothing this test configures can leak into another test's process.
 */
function probe(origins, extra = {}, { link = null } = {}) {
  const home = mkdtempSync(join(tmpdir(), "morning-office-cors-"));
  try {
    const state = join(home, "state");
    mkdirSync(state);
    mkdirSync(join(home, "repo"));
    if (link) writeFileSync(join(state, "cloud.json"), JSON.stringify(link));
    const env = { ...process.env };
    for (const k of PLANE_KEYS) delete env[k];
    Object.assign(env, { HOME: home, MORNING_HOME: state, MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1", ...extra });
    const script = `
      import net from "node:net";
      import http from "node:http";
      const { startCompanionServer, isAllowedCompanionOrigin } = await import(${JSON.stringify(pathToFileURL(join(ROOT, "lib", "companion.js")).href)});
      const s = net.createServer();
      await new Promise((r) => s.listen(0, "127.0.0.1", r));
      const port = s.address().port;
      await new Promise((r) => s.close(r));
      const server = await startCompanionServer({ port, repo: ${JSON.stringify(join(home, "repo"))}, onLog: () => {} });
      const get = (origin) => new Promise((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port, method: "GET", path: "/health",
          headers: origin ? { Origin: origin } : {} }, (res) => {
          res.resume();
          res.on("end", () => resolve({ status: res.statusCode, acao: res.headers["access-control-allow-origin"] ?? null }));
        });
        req.on("error", reject);
        req.end();
      });
      const out = {};
      for (const o of ${JSON.stringify(origins)}) out[o] = { ...(await get(o)), allowed: isAllowedCompanionOrigin(o) };
      out.__plain = await get("");
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
      process.stdout.write(JSON.stringify(out));
    `;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: ROOT, env, encoding: "utf8", timeout: 60_000 });
    assert.equal(r.signal, null, `HARNESS FAILURE: the companion child was killed (${r.signal}):\n${r.stderr}`);
    assert.equal(r.status, 0, `HARNESS FAILURE: the companion child did not run:\n${r.stdout}\n${r.stderr}`);
    const out = JSON.parse(r.stdout);
    // Rule 5: the server answered at all — a plain same-host request is always served.
    assert.equal(out.__plain.status, 200, `HARNESS FAILURE: the companion did not serve /health: ${JSON.stringify(out.__plain)}`);
    return out;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const LOOKALIKES = [
  `${OFFICE}.attacker.example`,
  "https://evil-office.example.com",
  "http://office.example.com",
  `${OFFICE}:8443`,
  "https://attacker.example",
  "*",
  "null",
];

describe("the companion answers the office it is configured for, and nothing wider", () => {
  it("CONTROL: with no office configured, the office's origin is refused", () => {
    const out = probe([OFFICE], { MORNING_SUPABASE_REF: TEST_REF });
    assert.equal(out[OFFICE].status, 403, JSON.stringify(out[OFFICE]));
    assert.equal(out[OFFICE].allowed, false);
  });

  it("MORNING_OFFICE_URL's origin is admitted and reflected exactly; lookalikes and * are not", () => {
    const out = probe([OFFICE, ...LOOKALIKES], { MORNING_SUPABASE_REF: TEST_REF, MORNING_OFFICE_URL: `${OFFICE}/os?view=x` });
    assert.equal(out[OFFICE].status, 200, `the configured office was refused: ${JSON.stringify(out[OFFICE])}`);
    assert.equal(out[OFFICE].acao, OFFICE, "the configured origin must be reflected exactly");
    for (const o of LOOKALIKES) {
      assert.equal(out[o].status, 403, `${o} was admitted: ${JSON.stringify(out[o])}`);
      assert.equal(out[o].allowed, false, `${o} passes the allowlist`);
    }
    for (const [o, v] of Object.entries(out)) assert.notEqual(v.acao, "*", `a response to ${o || "(no origin)"} carried ACAO *`);
  });

  it("the office recorded with this machine's link is admitted", () => {
    const out = probe([OFFICE, "https://attacker.example"], {}, {
      link: { workspace_id: "ws", api_base: `https://${TEST_REF}.supabase.co/functions/v1`, office_url: OFFICE, credential_store: "file" },
    });
    assert.equal(out[OFFICE].status, 200, JSON.stringify(out[OFFICE]));
    assert.equal(out[OFFICE].acao, OFFICE);
    assert.equal(out["https://attacker.example"].status, 403);
  });

  it("a configured office of * or plain http on another host widens nothing", () => {
    const asked = [OFFICE, "http://office.example.com", "https://attacker.example", "*", "https://*.example.com"];
    // With a plane (whose office must be https) and with none (where only their own
    // setting names an office, so the companion's own https rule is what decides).
    for (const plane of [{ MORNING_SUPABASE_REF: TEST_REF }, {}]) {
      for (const bad of ["*", "http://office.example.com", "https://*.example.com"]) {
        const out = probe(asked, { ...plane, MORNING_OFFICE_URL: bad });
        for (const [o, v] of Object.entries(out)) {
          if (o === "__plain") continue;
          assert.equal(v.status, 403, `MORNING_OFFICE_URL=${bad} (${plane.MORNING_SUPABASE_REF ? "a plane" : "no plane"}) admitted ${o}: ${JSON.stringify(v)}`);
          assert.notEqual(v.acao, "*");
        }
      }
    }
  });
});

describe("the tarball npm pack writes is never committed", () => {
  it("git ignores sessiontwin-morning-<version>.tgz at the root, and still tracks the vendored runtime", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    // npm's own naming: the scope's @ dropped and its / turned into -.
    const packed = `${pkg.name.replace(/^@/, "").replace("/", "-")}-${pkg.version}.tgz`;
    assert.equal(packed, `sessiontwin-morning-${pkg.version}.tgz`, `HARNESS: the package is named ${pkg.name}`);
    const ignored = (p) => {
      const r = spawnSync("git", ["check-ignore", "-q", "--no-index", p], { cwd: ROOT, encoding: "utf8" });
      assert.ok(r.status === 0 || r.status === 1, `HARNESS FAILURE: git check-ignore exited ${r.status}: ${r.stderr}`);
      return r.status === 0;
    };
    assert.equal(ignored(packed), true, `${packed} (npm pack's output) is not ignored — one git add -A commits it`);
    assert.equal(ignored(`sessiontwin-morning-9.9.9.tgz`), true, "the next version's tarball is not ignored");
    // The control: the rule must not swallow the vendored runtime, which IS an input.
    const vendored = spawnSync("git", ["ls-files", "vendor"], { cwd: ROOT, encoding: "utf8" }).stdout.split("\n").filter((f) => f.endsWith(".tgz"));
    assert.ok(vendored.length >= 1, "HARNESS: no vendored runtime tarball is tracked");
    for (const f of vendored) assert.equal(ignored(f), false, `${f} is ignored — the committed runtime would drop out of the next commit`);
  });
});

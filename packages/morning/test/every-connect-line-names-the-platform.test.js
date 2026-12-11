/**
 * EVERY LINE `morning connect` PRINTS NAMES THE PLATFORM TRULY.
 *
 * E5 (PRODUCTION-READINESS-2026-10-28, COS-E2E 2026-10-29), second half. The
 * first fix (test/a-linux-machine-is-not-called-a-mac.test.js) changed the
 * happy path — the banner, the "asking as" line, the label — and the verifier
 * rejected it as partly fixed: on Linux the refusals still said
 *
 *     ✗ Not linked — the owner denied this Mac — nothing was stored
 *     approved, but this Mac could not store the credential (…)
 *     … one this Mac never received, so this Mac and your other Macs …
 *     → check this Mac's network, VPN or proxy, then run `morning connect` again
 *     this Mac's link to workspace … is unchanged
 *
 * A guard that drives only the happy path cannot see a refusal. So three
 * layers here (rule 6):
 *
 *   1. the pairing loop, platform given: every refusal it words (denied,
 *      answer_lost, store_failed) on linux, darwin as the control;
 *   2. the CLI, on this machine's platform: a denied pairing, `--help`, and
 *      the `morning link` usage line that names connect (the network
 *      refusals are driven by test/connect-offline-names-host-and-remedy);
 *   3. the source: no string literal in lib/device-connect.js, in bin's
 *      `connect` block, in connect's help, or in any bin line that names
 *      `morning connect` may say "Mac" — except the two `"Mac"` literals that
 *      ARE the darwin answer (machineNoun, LABEL_PREFIX). This is the guard
 *      that catches a NEW hardcoded "this Mac" on a path no test drives yet.
 *
 * THE OBSERVABLE: on linux the refusal text says "this machine" and contains
 * no word "Mac"/"Macs" (broken: "the owner denied this Mac"); on darwin it
 * still says "this Mac". The source scan's observable is the list of
 * Mac-bearing literals: exactly [`"Mac"`, `"Mac"`] in device-connect.js and
 * none in the connect regions of bin (broken: any other entry). The scanner
 * is first shown to catch a planted "this Mac" in each literal form, and to
 * find the regions it claims to scan — a scan of nothing would pass (rule 13).
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { connectWithDeviceCode } from "../lib/device-connect.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BIN = join(ROOT, "bin", "morning.js");
const LIB = join(ROOT, "lib", "device-connect.js");
const PLANE_KEYS = ["MORNING_SUPABASE_REF", "MORNING_API_BASE", "SESSIONTWIN_API_BASE", "MORNING_OFFICE_URL",
  "MORNING_HOSTED", "SESSIONTWIN_WORKER_TOKEN", "MORNING_HOME", "MORNING_CREDENTIAL_STORE"];
// A fake CLI credential; the name keeps the public tree's secret-shape scan quiet.
const FAKE_CLI = "stwin_test_token_value_padding_1234567890";
const MAC_WORD = /\bMacs?\b/;
const NOUN = process.platform === "darwin" ? "Mac" : "machine";

/* ── 1. the loop ─────────────────────────────────────────────────────────── */

/** Pair on `platform` against a plane whose polls answer `poll(n)`. */
async function pairOn(platform, { poll, save = () => {} }) {
  let t = 1_000_000;
  let starts = 0;
  let polls = 0;
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.action === "device_code_start") {
      starts += 1;
      return json(200, { device_code: "dc", user_code: "BCDF-GHJK", verification_uri: "https://x/connect", expires_in: 600, interval: 1 });
    }
    polls += 1;
    return poll(polls, json);
  };
  const lines = [];
  const r = await connectWithDeviceCode({
    apiBase: "https://p.example/functions/v1", platform, fetchImpl,
    sleep: async (ms) => { t += ms; }, now: () => t,
    openBrowser: () => false, save, log: (l) => lines.push(l),
  });
  assert.equal(starts, 1, "HARNESS FAILURE: the pairing never started");
  assert.ok(polls >= 1, "HARNESS FAILURE: the pairing never polled");
  return { r, text: lines.join("\n") };
}

const REFUSALS = {
  denied: { poll: (_n, json) => json(403, { error: "access_denied", reason: "access_denied" }) },
  answer_lost: {
    poll: (n, json) => {
      if (n === 1) { const e = new Error("The operation was aborted due to timeout"); e.name = "TimeoutError"; throw e; }
      return json(410, { error: "this pairing was already used", reason: "device_code_used" });
    },
  },
  store_failed: {
    poll: (_n, json) => json(200, { token: FAKE_CLI, workspace_id: "ws-1" }),
    save: () => { throw new Error("keychain and file store failed"); },
  },
};

describe("every refusal the pairing loop words names the platform", () => {
  for (const [reason, plane] of Object.entries(REFUSALS)) {
    it(`${reason}: on linux it says "this machine" and never "Mac"`, async () => {
      const { r, text } = await pairOn("linux", plane);
      assert.equal(r.ok, false, `HARNESS FAILURE: expected a refusal, got ${JSON.stringify(r)}`);
      assert.equal(r.reason, reason, `HARNESS FAILURE: drove ${r.reason}, not ${reason}: ${r.error}`);
      assert.match(r.error, /this machine\b/, r.error);
      assert.doesNotMatch(r.error, MAC_WORD, `a Linux ${reason} refusal said "Mac": ${r.error}`);
      assert.doesNotMatch(text, MAC_WORD, `a Linux pairing printed "Mac":\n${text}`);
      if (reason !== "denied") assert.match(r.error, /your other machines/, r.error);
    });

    it(`CONTROL ${reason}: on darwin it is still "this Mac"`, async () => {
      const { r } = await pairOn("darwin", plane);
      assert.equal(r.reason, reason, `HARNESS FAILURE: drove ${r.reason}, not ${reason}: ${r.error}`);
      assert.match(r.error, /this Mac\b/, r.error);
      if (reason !== "denied") assert.match(r.error, /your other Macs/, r.error);
    });
  }
});

/* ── 2. the CLI ──────────────────────────────────────────────────────────── */

let T;
let server;
let api;
let starts = 0;
let polls = 0;

before(async () => {
  T = mkdtempSync(join(tmpdir(), "morning-connect-platform-"));
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { /* {} */ }
      const json = (s, o) => { res.writeHead(s, { "content-type": "application/json", Connection: "close" }); res.end(JSON.stringify(o)); };
      if (body.action === "device_code_start") {
        starts += 1;
        return json(200, { device_code: "dc-1", user_code: "BCDF-GHJK", interval: 1, expires_in: 60 });
      }
      if (body.action === "device_code_poll") {
        polls += 1;
        return json(403, { error: "access_denied", reason: "access_denied" });
      }
      return json(404, { error: "not here" });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  api = `http://127.0.0.1:${server.address().port}/functions/v1`;
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((r) => (server ? server.close(() => r()) : r()));
  if (T) rmSync(T, { recursive: true, force: true });
});

function morning(args, name) {
  const home = join(T, name);
  mkdirSync(home);
  const env = { ...process.env };
  for (const k of PLANE_KEYS) delete env[k];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd: home, stdio: ["ignore", "pipe", "pipe"],
      env: { ...env, HOME: home, MORNING_HOME: join(home, ".morning"), MORNING_CREDENTIAL_STORE: "file", NO_COLOR: "1" },
    });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000); // our own child, by handle (rule 8)
    child.on("exit", (code, signal) => { clearTimeout(timer); resolve({ code, signal, out }); });
  });
}

describe("the CLI's connect refusals name THIS machine's platform", () => {
  it("a denied pairing: `✗ Not linked — the owner denied this <platform>`", async () => {
    const s0 = starts;
    const p0 = polls;
    const r = await morning(["connect", "--no-tty", "--no-browser", "--api", api], "denied");
    assert.equal(r.signal, null, `HARNESS FAILURE: morning connect was killed (${r.signal}):\n${r.out}`);
    assert.equal(starts, s0 + 1, `HARNESS FAILURE: the CLI never reached the plane:\n${r.out}`);
    assert.equal(polls, p0 + 1, `HARNESS FAILURE: the CLI never polled:\n${r.out}`);
    assert.notEqual(r.code, 0, `a denied pairing exited 0:\n${r.out}`);
    assert.match(r.out, new RegExp(`✗ Not linked — the owner denied this ${NOUN} — nothing was stored`), r.out);
    if (process.platform !== "darwin") assert.doesNotMatch(r.out, MAC_WORD, r.out);
  });

  it("`morning --help` names this platform on the connect line", async () => {
    const r = await morning(["--help"], "help");
    assert.equal(r.code, 0, `HARNESS FAILURE: --help did not run:\n${r.out}`);
    const line = r.out.split("\n").find((l) => /^\s*morning connect\s/.test(l));
    assert.ok(line, `HARNESS FAILURE: no connect line in --help:\n${r.out}`);
    assert.match(line, new RegExp(`link this ${NOUN} to your company`), line);
  });

  it("`morning link` with nothing names this platform when it points at connect", async () => {
    const r = await morning(["link"], "link");
    assert.equal(r.signal, null, `HARNESS FAILURE: morning link was killed:\n${r.out}`);
    assert.match(r.out, /usage: morning link/, `HARNESS FAILURE: the usage refusal did not run:\n${r.out}`);
    assert.match(r.out, new RegExp(`morning connect links this ${NOUN} with a code`), r.out);
  });
});

/* ── 3. the source ───────────────────────────────────────────────────────── */

/**
 * Every string literal in `src` (quoted strings and each text chunk of a
 * template), with its offset, and the source with comments and literal text
 * blanked so braces can be matched. Regex literals are skipped (a `/` after an
 * operator or an opening bracket).
 */
function literalsOf(src) {
  const lits = [];
  const code = src.split("");
  const blank = (a, b) => { for (let k = a; k < b; k++) if (code[k] !== "\n") code[k] = " "; };
  let i = 0;
  let last = "";
  function quoted(q) {
    const s = i;
    i += 1;
    let text = "";
    while (i < src.length && src[i] !== q) {
      if (src[i] === "\\") { text += src[i + 1]; i += 2; continue; }
      text += src[i]; i += 1;
    }
    i += 1;
    lits.push({ text, at: s });
    blank(s + 1, i - 1);
  }
  function template() {
    let s = i + 1;
    i += 1;
    let text = "";
    while (i < src.length && src[i] !== "`") {
      if (src[i] === "\\") { text += src[i + 1]; i += 2; continue; }
      if (src[i] === "$" && src[i + 1] === "{") {
        lits.push({ text, at: s }); blank(s, i);
        text = "";
        i += 2;
        walk("}");
        i += 1;
        s = i;
        continue;
      }
      text += src[i]; i += 1;
    }
    lits.push({ text, at: s }); blank(s, i);
    i += 1;
  }
  function walk(stop) {
    let depth = 0;
    while (i < src.length) {
      const c = src[i];
      if (stop && c === stop && depth === 0) return;
      if (c === "{") depth += 1;
      if (c === "}") depth -= 1;
      if (c === "/" && src[i + 1] === "/") { const e = src.indexOf("\n", i); const end = e < 0 ? src.length : e; blank(i, end); i = end; continue; }
      if (c === "/" && src[i + 1] === "*") { const e = src.indexOf("*/", i + 2) + 2; blank(i, e); i = e; continue; }
      if (c === "\"" || c === "'") { quoted(c); last = "x"; continue; }
      if (c === "`") { template(); last = "x"; continue; }
      if (c === "/" && (last === "" || /[(,=:[!&|?{};+\-*%<>~^]/.test(last) || /\breturn$/.test(src.slice(Math.max(0, i - 8), i).trimEnd()))) {
        // a regex literal: skip to its closing slash (classes may hold a slash)
        i += 1;
        let cls = false;
        while (i < src.length && (src[i] !== "/" || cls)) {
          if (src[i] === "\\") { i += 2; continue; }
          if (src[i] === "[") cls = true;
          if (src[i] === "]") cls = false;
          i += 1;
        }
        i += 1;
        last = "x";
        continue;
      }
      if (!/\s/.test(c)) last = c;
      i += 1;
    }
  }
  walk(null);
  return { lits, code: code.join("") };
}

/** The [start, end) of the block whose opening line is `head`. */
function blockOf(src, code, head) {
  const at = src.indexOf(head);
  if (at < 0) return null;
  const open = code.indexOf("{", at + head.length - 1);
  let depth = 0;
  for (let k = open; k < code.length; k++) {
    if (code[k] === "{") depth += 1;
    if (code[k] === "}" && --depth === 0) return [at, k + 1];
  }
  return null;
}

/*
 * The one Mac a connect line may name: --label's help lists the default per
 * platform ("Mac-XXXX on macOS, Linux-XXXX on Linux"), which is true on every
 * platform. Whitespace is collapsed first, so a re-wrap does not move it.
 */
const HELP_LABEL_TRUTH = "Mac-XXXX on macOS";
const saysMac = (text) => MAC_WORD.test(text.replace(/\s+/g, " ").replace(HELP_LABEL_TRUTH, ""));

/** What a reader of the connect path could see that says "Mac", in `bin`. */
function macLinesInBin(src) {
  const { lits, code } = literalsOf(src);
  const block = blockOf(src, code, 'if (cmd === "connect") {');
  const help = blockOf(src, code, "function help() {");
  const found = [];
  let scanned = 0;
  let helpSection = "";
  for (const l of lits) {
    if (block && l.at >= block[0] && l.at < block[1]) {
      scanned += 1;
      if (saysMac(l.text)) found.push(l.text);
    } else if (help && l.at >= help[0] && l.at < help[1] && l.text.includes("\n    morning connect ")) {
      const from = l.text.indexOf("\n    morning connect ");
      const to = l.text.indexOf("\n    morning link ", from);
      helpSection = l.text.slice(from, to < 0 ? undefined : to);
      // the help literal is split at each ${…}: the connect section may run
      // past this chunk, so the next chunks up to `morning link` count too
      for (const m of lits.filter((x) => x.at > l.at && x.at < help[1])) {
        if (m.text.includes("\n    morning link ")) { helpSection += m.text.slice(0, m.text.indexOf("\n    morning link ")); break; }
        helpSection += m.text;
      }
      if (saysMac(helpSection)) found.push(helpSection);
    } else if (l.text.includes("morning connect") && saysMac(l.text)) {
      found.push(l.text);
    }
  }
  return { found, scanned, block, helpSection };
}

describe("no hardcoded Mac on the connect path (the source)", () => {
  it("HARNESS: the scanner catches a planted 'this Mac' in every literal form", () => {
    const plants = [
      'const a = "the owner denied this Mac";',
      "const a = 'this Mac\\'s network';",
      "const a = `this Mac's link to ${ws} is unchanged`;",
      "const a = `${x} other Macs`;",
      'const a = "this " + "Mac";',
      "const a = `x ${y ? \"this Mac\" : \"\"}`;",
      'const re = /[/]x/g; const a = "this Mac";',
    ];
    for (const p of plants) {
      const hits = literalsOf(p).lits.filter((l) => MAC_WORD.test(l.text));
      assert.equal(hits.length, 1, `the scanner missed the Mac in: ${p}`);
    }
    assert.equal(literalsOf("// this Mac\n/* this Mac */ const a = 1;").lits.length, 0, "a comment is not a literal");
    const planted = 'if (cmd === "connect") {\n  if (x) { die("check this Mac"); }\n}\n';
    assert.deepEqual(macLinesInBin(planted).found, ["check this Mac"], "a planted connect-block line was not found");
  });

  it("lib/device-connect.js says \"Mac\" only as machineNoun's and LABEL_PREFIX's darwin answer", () => {
    const src = readFileSync(LIB, "utf8");
    const { lits } = literalsOf(src);
    assert.ok(lits.some((l) => l.text.includes("Connect this ")), "HARNESS FAILURE: the scanner did not see the banner literal");
    assert.ok(lits.some((l) => l.text.includes("the owner denied this ")), "HARNESS FAILURE: the scanner did not see the denied refusal");
    const mac = lits.filter((l) => MAC_WORD.test(l.text)).map((l) => l.text);
    assert.deepEqual(mac, ["Mac", "Mac"], `a hardcoded Mac in lib/device-connect.js: ${JSON.stringify(mac)}`);
    assert.match(src, /return platform === "darwin" \? "Mac" : "machine";/, "the darwin answer moved — re-read this guard");
    assert.match(src, /LABEL_PREFIX = \{ darwin: "Mac",/, "the darwin label prefix moved — re-read this guard");
  });

  it("bin/morning.js: no literal in connect, its help, or a line naming `morning connect` says Mac", () => {
    const src = readFileSync(BIN, "utf8");
    const { found, scanned, block, helpSection } = macLinesInBin(src);
    assert.ok(block, "HARNESS FAILURE: the `connect` block was not found in bin/morning.js");
    assert.ok(scanned >= 10, `HARNESS FAILURE: only ${scanned} literals scanned in the connect block`);
    assert.match(helpSection, /--label <name>/, `HARNESS FAILURE: connect's help section not found:\n${helpSection}`);
    assert.deepEqual(found, [], `a hardcoded Mac on the connect path in bin/morning.js:\n${found.join("\n---\n")}`);
  });
});

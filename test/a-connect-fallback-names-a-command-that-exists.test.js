/**
 * A CONNECT FALLBACK NAMES A COMMAND THAT EXISTS.
 *
 * The defect, read off main 96ae435. The connect door has two fallbacks for a
 * Mac that did not pair, and both told a stranger to "Run morning connect in
 * Terminal" (src/components/ConnectWorkspacePreview.jsx — Confirm's "No page?"
 * line, and the store_failed / answer_lost sentence). The only way a stranger
 * gets the worker is the Connect helper, and the helper
 * (public/helper/Connect This Mac.command, a byte copy of
 * helpers/macos/connect.sh) installs it with
 * `npm install --prefix "$WORKER_HOME"`, WORKER_HOME defaulting to
 * `$HOME/.sessiontwin/worker`, and puts nothing on PATH. On their Mac a bare
 * `morning connect` is `command not found`, exit 127. The tools page's link
 * step (machineToolConnectSteps → link_machine) had no command at all.
 *
 * npm links a package's `bin` into `<prefix>/node_modules/.bin/`, so the
 * command the user can run is MAC_RELINK_COMMAND_INSTALLED
 * (src/lib/team-and-workers.js). This file holds:
 *   · the constant names the helper's install prefix and morning's bin name;
 *   · the two sentences the door really says (its own functions, executed)
 *     carry that command, and no longer hand them the bare one;
 *   · every quoted sentence in the door that names `morning connect` names it
 *     at the installed path;
 *   · the link step's command is the same command.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageDir } from "../bin/packages.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DOOR_PATH = join(ROOT, "src", "components", "ConnectWorkspacePreview.jsx");
const HELPER_PATH = join(ROOT, "public", "helper", "Connect This Mac.command");
const MORNING_PKG = join(packageDir("morning", ROOT), "package.json");

/* Imported inside each test: a missing export fails that test, not the file. */
const installed = async () => (await import("../src/lib/team-and-workers.js")).MAC_RELINK_COMMAND_INSTALLED;

/** A bare `morning connect` — not reached through a path. */
const BARE = /(^|[^/\w])morning connect\b/;

/** The text of `function <name>` in `src`, braces balanced. */
function sliceFunction(src, header) {
  const start = src.indexOf(header);
  assert.ok(start >= 0, `harness failure — ${header} is not in the door`);
  let depth = 0;
  for (let i = src.indexOf("{", start); i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`harness failure — ${header} never closes`);
}

/** Every sentence the door's Confirm sets as its hint, and the error it ends on, run against a stub helper. */
async function confirmSays(ending) {
  const src = readFileSync(DOOR_PATH, "utf8");
  const why = sliceFunction(src, "function whyThisMacDidNotConnect(");
  const probe = sliceFunction(src, "async function probeCompanion()");
  const confirm = sliceFunction(src, "async function connectMac()");
  const hints = [];
  let err = "";
  let probes = 0;
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  const scope = {
    client: {},
    workspaceId: "ws-founder",
    isOwner: true,
    pairing: false,
    computerOk: false,
    keepOnline: false,
    runAsMe: true,
    companionBase: () => "http://127.0.0.1:1",
    supabaseFunctionsBase: () => "https://plane.example/functions/v1",
    fetch: async (url) => {
      if (String(url).endsWith("/connect")) return json(202, { ok: true, state: "waiting" });
      probes += 1;
      return json(200, {
        ok: true,
        service: "morning-companion",
        companion_nonce: "nonce-1",
        connect: probes === 1 ? null : ending,
      });
    },
    setStep: () => {},
    setPairing: () => {},
    setErr: (m) => { err = String(m || ""); },
    setPairHint: (m) => { if (m) hints.push(String(m)); },
    setCompanion: () => {},
    onRefreshHealth: async () => {},
    setTimeout: (fn) => { fn(); return 0; },
  };
  const names = Object.keys(scope);
  // eslint-disable-next-line no-new-func
  const build = new Function(...names, `${why}\n${probe}\n${confirm}\nreturn connectMac;`);
  await build(...names.map((n) => scope[n]))();
  return { hints, err };
}

describe("the command the connect door hands them is the one the helper installed", () => {
  it("MAC_RELINK_COMMAND_INSTALLED is morning's bin under the helper's install prefix", async () => {
    const cmd = await installed();
    assert.equal(typeof cmd, "string", "MAC_RELINK_COMMAND_INSTALLED is not exported from src/lib/team-and-workers.js");
    assert.equal(cmd, "~/.sessiontwin/worker/node_modules/.bin/morning connect");
  });

  it("the helper a stranger downloads installs into that prefix and nowhere on PATH", () => {
    assert.ok(existsSync(HELPER_PATH), `${HELPER_PATH} is gone — this guard fails rather than skips`);
    const helper = readFileSync(HELPER_PATH, "utf8");
    assert.match(helper, /WORKER_HOME="\$\{SESSIONTWIN_WORKER_HOME:-\$HOME\/\.sessiontwin\/worker\}"/,
      "the helper's default install prefix moved — the command the door prints must move with it");
    assert.match(helper, /npm_bin" install [^\n]*--prefix "\$WORKER_HOME"/,
      "the helper no longer installs the worker with --prefix $WORKER_HOME");
    assert.doesNotMatch(helper, /npm_bin" install [^\n]*(\s-g\b|--global)/,
      "the helper installs globally now — a bare command might then be on PATH; re-measure before changing the door");
  });

  it("morning's bin is named morning, so npm links node_modules/.bin/morning", (t) => {
    if (!existsSync(MORNING_PKG)) {
      t.skip("NOT_MEASURED — no sibling morning checkout beside this sessiontwin");
      return;
    }
    const pkg = JSON.parse(readFileSync(MORNING_PKG, "utf8"));
    assert.equal(pkg.bin?.morning, "./bin/morning.js");
  });

  it("Confirm's 'No page?' line names the installed command, not a bare morning connect", async () => {
    const cmd = await installed();
    const { hints } = await confirmSays({ state: "failed", reason: "denied" });
    const noPage = hints.find((h) => /No page\?/.test(h));
    assert.ok(noPage, `Confirm said no 'No page?' line: ${JSON.stringify(hints)}`);
    assert.ok(noPage.includes(cmd), `the fallback does not name ${cmd}: ${noPage}`);
    assert.doesNotMatch(noPage, BARE, `the fallback still hands them a bare morning connect: ${noPage}`);
  });

  for (const reason of ["store_failed", "answer_lost"]) {
    it(`${reason}: reconnecting their other Macs names the installed command`, async () => {
      const cmd = await installed();
      const { err } = await confirmSays({ state: "failed", reason });
      assert.match(err, /other connected machines/i, `harness: ${reason} did not reach its sentence: ${err}`);
      assert.ok(err.includes(cmd), `${reason} does not name ${cmd}: ${err}`);
      assert.doesNotMatch(err, BARE, `${reason} still hands them a bare morning connect: ${err}`);
    });
  }

  it("every quoted sentence in the door that names morning connect names it at the installed path", async () => {
    const cmd = await installed();
    const src = readFileSync(DOOR_PATH, "utf8");
    const quoted = [...src.matchAll(/"([^"\n]*morning connect[^"\n]*)"/g)].map((m) => m[1]);
    assert.ok(quoted.length >= 2, `harness: expected the door's two fallback strings, found ${quoted.length}`);
    for (const q of quoted) {
      assert.doesNotMatch(q, BARE, `a sentence in the door hands them a bare morning connect: "${q}"`);
      assert.ok(q.includes(cmd.replace(/ morning connect$/, "")), `"${q}" does not reach morning through ${cmd}`);
    }
  });

  it("the tools page's link step gives them that same command to run", async () => {
    const cmd = await installed();
    const { machineToolConnectSteps } = await import("../src/lib/machine-tools.js");
    const link = machineToolConnectSteps("cli://claude-code", { cli_linked: false }).find((s) => s.id === "link_machine");
    assert.ok(link, "harness: no link_machine step for an unlinked machine");
    assert.equal(link.cmd, cmd, `the link step's command is ${JSON.stringify(link.cmd)}, not ${cmd}`);
  });

  it("guards the guard: BARE tells the bare command from the installed one", async () => {
    assert.match("Run morning connect in Terminal", BARE);
    assert.match("morning connect", BARE);
    assert.doesNotMatch("run ~/.sessiontwin/worker/node_modules/.bin/morning connect in Terminal", BARE);
  });
});

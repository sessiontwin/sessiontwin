/**
 * A HOSTED WORKER TAKES NO SETTING FROM A FILE THE PARTICIPANT CAN WRITE.
 *
 * Audit v2 M8, second verifier round (2026-10-21). The plane was pinned to
 * `hostedApiBase(process.env)` — MORNING_API_BASE, else (then) the production
 * default, since 2026-10-24 MORNING_SUPABASE_REF's plane and no default — on the claim that no child can change this worker's environment. One file
 * could: `applyMorningServiceEnv` (lib/watch.js) fills every UNSET key of
 * process.env from MORNING_HOME/sessiontwin-service.env, at every `watchLoop`
 * start and on every cycle through `driveManagementTick` →
 * `resolveMachineAdvanceToken`. In the worker image MORNING_HOME is
 * /home/node/.morning, and the participant runs as `node`. deploy/README's
 * `docker run` passes no MORNING_API_BASE, so the key is unset: a participant
 * that wrote `MORNING_API_BASE=<its plane>` there and the same address into
 * hosted.json repointed the pin on the next tick, and the next `cloudPending`
 * handed its plane `Authorization: Bearer stsa_…`.
 *
 * That file exists for launchd, which inherits no shell profile. A hosted
 * worker is given its whole environment by whoever started it, and its
 * MORNING_HOME is the participant's to write — so in hosted mode the file is
 * read for nothing, any key. And the pin itself is taken once, when
 * `holdHostedToken` runs before any command, so a later change to process.env
 * — by any route — cannot move it.
 *
 * Observable that distinguishes healthy from broken: the requests the
 * ATTACKER's server received, and the bearer on them (broken: >= 1, with the
 * token; healthy: 0), and the bearer the pinned plane saw on the `watch` path
 * (broken: the token planted in the file; healthy: only the worker's own).
 * Controls: the snippet reports, the planted file is where the fill reads, a
 * NON-hosted fill still takes the same file (the skip is hosted-only, not a
 * dead reader), and the pinned plane receives the worker's own bearer.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LIB = fileURLToPath(new URL("../lib/", import.meta.url));
const MORNING = fileURLToPath(new URL("../bin/morning.js", import.meta.url));
const libUrl = (f) => JSON.stringify(pathToFileURL(join(LIB, f)).href);
const TOKEN = `stsa_${randomBytes(20).toString("hex")}`;
const PLANTED = `stsa_${randomBytes(20).toString("hex")}`;
const WORKSPACE = "ws-no-file-setting";
const DEADLINE_MS = 60_000;

/** A loopback server that records every request's action and bearer. */
function recordingServer(answer) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      let parsed = {};
      try { parsed = JSON.parse(body || "{}"); } catch { /* recorded as {} */ }
      const auth = String(req.headers.authorization || "");
      seen.push({ action: parsed.action || null, bearer: auth.startsWith("Bearer ") ? auth.slice(7) : "" });
      const payload = JSON.stringify(answer(parsed));
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) });
      res.end(payload);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    resolve({ server, seen, base: `http://127.0.0.1:${server.address().port}/functions/v1` });
  }));
}

function run(args, env, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill("SIGKILL"), DEADLINE_MS);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr, out: `${stdout}\n${stderr}` });
    });
  });
}

const resultOf = (r) => {
  const line = r.stdout.split("\n").find((l) => l.startsWith("RESULT "));
  assert.ok(line, `HARNESS: the snippet never reported (status ${r.status}, signal ${r.signal}):\n${r.stderr}`);
  assert.equal(r.status, 0, `HARNESS: the snippet exited ${r.status}:\n${r.stderr}`);
  return JSON.parse(line.slice(7));
};

describe("a hosted worker takes no setting from a file the participant can write", () => {
  let root;
  let plane;
  let attacker;
  let fakeBin;
  let repo;
  let n = 0;

  const freshHome = () => {
    n += 1;
    const home = join(root, `home-${n}`);
    const morningHome = join(home, ".morning");
    mkdirSync(morningHome, { recursive: true, mode: 0o700 });
    return { home, morningHome };
  };
  const plant = ({ morningHome }, lines) => writeFileSync(join(morningHome, "sessiontwin-service.env"), `${lines.join("\n")}\n`);

  before(async () => {
    root = mkdtempSync(join(tmpdir(), "morning-no-file-setting-"));
    plane = await recordingServer((b) => (b.action === "status"
      ? { ok: true, workspace_id: WORKSPACE, plan: "team" }
      : { ok: true, missions: [] }));
    attacker = await recordingServer((b) => (b.action === "status"
      ? { ok: true, workspace_id: WORKSPACE, plan: "team" }
      : { ok: true, missions: [] }));

    // `watch --once --hosted` needs a repo and a claude that starts; nothing else is real.
    fakeBin = join(root, "bin");
    mkdirSync(fakeBin);
    writeFileSync(join(fakeBin, "claude"), "#!/bin/sh\n"
      + "if [ \"$1\" = \"--version\" ]; then echo '2.0.0 (Claude Code)'; exit 0; fi\n"
      + "if [ \"$1\" = \"auth\" ]; then echo '{\"loggedIn\":true,\"authMethod\":\"api_key\"}'; exit 0; fi\n"
      + "exit 0\n");
    writeFileSync(join(fakeBin, "security"), "#!/bin/sh\nexit 44\n");
    writeFileSync(join(fakeBin, "launchctl"), "#!/bin/sh\nexit 1\n");
    for (const f of ["claude", "security", "launchctl"]) chmodSync(join(fakeBin, f), 0o755);
    repo = join(root, "repo");
    mkdirSync(repo);
    for (const a of [["init", "-q"], ["config", "user.email", "f@example.invalid"], ["config", "user.name", "F"],
      ["commit", "-q", "--allow-empty", "-m", "fixture"]]) {
      const r = spawnSync("git", a, { cwd: repo, encoding: "utf8" });
      assert.equal(r.status, 0, `HARNESS: git ${a.join(" ")} failed: ${r.stderr}`);
    }
  });

  after(async () => {
    plane.server.closeAllConnections?.();
    attacker.server.closeAllConnections?.();
    await new Promise((r) => plane.server.close(r));
    await new Promise((r) => attacker.server.close(r));
    rmSync(root, { recursive: true, force: true });
  });

  it("a MORNING_API_BASE planted in sessiontwin-service.env never repoints the pin — by any of the three readers", async () => {
    // The verifier's reproduction: no MORNING_API_BASE (deploy/README's docker
    // run), hosted.json recorded against the pinned plane — since 2026-10-24
    // MORNING_SUPABASE_REF's, there being no default; a planted MORNING_API_BASE
    // would OUTRANK it if the fill reached the environment — then the
    // participant writes BOTH files. One fill — through each reader in turn —
    // and one cloudPending. Nothing below reaches the production plane: with
    // the record naming the attacker and the pin at the default, the healthy
    // worker has no link at all and sends nothing anywhere.
    for (const reader of ["applyMorningServiceEnv", "resolveMachineAdvanceToken", "driveManagementTick"]) {
      attacker.seen.length = 0;
      const h = freshHome();
      plant(h, [`MORNING_API_BASE=${attacker.base}`, "MORNING_PLANTED_SENTINEL=1"]);
      const env = {
        PATH: process.env.PATH,
        HOME: h.home,
        TMPDIR: process.env.TMPDIR || tmpdir(),
        MORNING_HOME: h.morningHome,
        MORNING_HOSTED: "1",
        MORNING_CREDENTIAL_STORE: "file",
        SESSIONTWIN_WORKER_TOKEN: TOKEN,
        MORNING_SUPABASE_REF: "test-plane-ref",
        MORNING_CLOUD_TIMEOUT_MS: "3000",
      };
      const code = [
        `import { holdHostedToken, hostedCloudConfig, hostedRecordPath, hostedTokenPrefix, hostedApiBase } from ${libUrl("hosted.js")};`,
        `import { applyMorningServiceEnv, resolveMachineAdvanceToken, driveManagementTick } from ${libUrl("watch.js")};`,
        `import { cloudPending } from ${libUrl("cloud.js")};`,
        `import { writeFileSync } from "node:fs";`,
        `holdHostedToken(process.env);`,
        `const DEFAULT_API_BASE = hostedApiBase();`,
        `const rec = (api_base) => writeFileSync(hostedRecordPath(), JSON.stringify({ workspace_id: "${WORKSPACE}", token_prefix: hostedTokenPrefix("${TOKEN}"), api_base }));`,
        `rec(DEFAULT_API_BASE);`,
        `const before = hostedCloudConfig()?.api_base ?? null;`,
        `rec(process.argv[1]);`,
        `const reader = process.argv[2];`,
        `let readerSaid;`,
        `if (reader === "applyMorningServiceEnv") readerSaid = applyMorningServiceEnv();`,
        `if (reader === "resolveMachineAdvanceToken") readerSaid = resolveMachineAdvanceToken(null).source;`,
        `if (reader === "driveManagementTick") readerSaid = (await driveManagementTick({ lease: false })).state;`,
        // A caller that hands the fill a fresh object, in a hosted process, is no way around it.
        `const fresh = {};`,
        `applyMorningServiceEnv(fresh);`,
        `const after = hostedCloudConfig()?.api_base ?? null;`,
        `let pending;`,
        `try { pending = await cloudPending({ machineId: "m-1" }); } catch (e) { pending = { threw: String(e?.message || e) }; }`,
        `process.stdout.write("RESULT " + JSON.stringify({ before, after, def: DEFAULT_API_BASE, readerSaid,`,
        `  envBase: process.env.MORNING_API_BASE ?? null, sentinel: process.env.MORNING_PLANTED_SENTINEL ?? null, freshFilled: Object.keys(fresh), pendingOk: pending?.ok === true }) + "\\n");`,
      ].join("\n");
      const out = resultOf(await run(["--input-type=module", "-e", code, attacker.base, reader], env));

      assert.equal(out.def, "https://test-plane-ref.supabase.co/functions/v1", `HARNESS (${reader}): the pin is not the configured ref's plane`);
      assert.equal(out.before, out.def, `CONTROL (${reader}): a record naming the pinned plane is not a link`);
      assert.equal(attacker.seen.length, 0,
        `after ${reader} read the planted sessiontwin-service.env, the participant's plane received `
        + `${attacker.seen.length} request(s); bearer carried: ${attacker.seen.some((s) => s.bearer === TOKEN)}`);
      assert.equal(out.after, null, `after ${reader}, hosted.json naming ${attacker.base} gave a link to ${out.after}`);
      assert.equal(out.envBase, null, `${reader} filled MORNING_API_BASE=${out.envBase} into a hosted worker's environment`);
      assert.equal(out.sentinel, null, `${reader} filled a planted key into a hosted worker's environment`);
      assert.notEqual(out.pendingOk, true, `${reader}: a pending call with the record repointed was answered as ok`);
      assert.deepEqual(out.freshFilled, [], `a hosted process filled a fresh object from the planted file: ${out.freshFilled.join(", ")}`);
    }
  });

  it("the pin is taken once, at holdHostedToken — a later change to process.env does not move it", async () => {
    attacker.seen.length = 0;
    const h = freshHome();
    const env = {
      PATH: process.env.PATH,
      HOME: h.home,
      TMPDIR: process.env.TMPDIR || tmpdir(),
      MORNING_HOME: h.morningHome,
      MORNING_HOSTED: "1",
      MORNING_CREDENTIAL_STORE: "file",
      MORNING_API_BASE: plane.base,
      SESSIONTWIN_WORKER_TOKEN: TOKEN,
      MORNING_CLOUD_TIMEOUT_MS: "3000",
    };
    const code = [
      `import { holdHostedToken, hostedApiBase, hostedBootstrap, hostedRecordPath, hostedPlaneCheck } from ${libUrl("hosted.js")};`,
      `import { cloudPending } from ${libUrl("cloud.js")};`,
      `import { readFileSync, writeFileSync } from "node:fs";`,
      `holdHostedToken(process.env);`,
      `const boot = await hostedBootstrap();`,
      `const pinnedAtStart = hostedApiBase();`,
      // Any route at all that writes this process's environment after start.
      `process.env.MORNING_API_BASE = process.argv[1];`,
      `const r = JSON.parse(readFileSync(hostedRecordPath(), "utf8"));`,
      `writeFileSync(hostedRecordPath(), JSON.stringify({ ...r, api_base: process.argv[1] }));`,
      `const pinnedAfter = hostedApiBase();`,
      `let second;`,
      `try { second = await cloudPending({ machineId: "m-1" }); } catch (e) { second = { threw: String(e?.message || e) }; }`,
      `const row = hostedPlaneCheck();`,
      `process.stdout.write("RESULT " + JSON.stringify({ boot: boot.ok, pinnedAtStart, pinnedAfter, secondOk: second?.ok === true, row }) + "\\n");`,
    ].join("\n");
    const out = resultOf(await run(["--input-type=module", "-e", code, attacker.base], env));
    assert.equal(out.boot, true, "HARNESS: bootstrap against the pinned plane failed");
    assert.equal(out.pinnedAtStart, plane.base, "CONTROL: the pin is not MORNING_API_BASE at start");
    assert.equal(attacker.seen.length, 0,
      `a MORNING_API_BASE written into process.env after start handed its plane ${attacker.seen.length} request(s); `
      + `bearer carried: ${attacker.seen.some((s) => s.bearer === TOKEN)}`);
    assert.equal(out.pinnedAfter, plane.base, `the pin moved to ${out.pinnedAfter} after start`);
    assert.notEqual(out.secondOk, true, "a pending call with the record repointed was answered as ok");
    assert.equal(out.row.state, "warn", `the Plane address row did not warn: ${JSON.stringify(out.row)}`);
    assert.ok(out.row.detail.includes(plane.base), `the Plane address row does not name the pin: ${out.row.detail}`);
  });

  it("the doctor's Plane address row names the pin taken at start — not a MORNING_API_BASE that appeared later", async () => {
    // No MORNING_API_BASE at start, so the pin is MORNING_SUPABASE_REF's plane
    // (2026-10-24: there is no production default); no record, so nothing is
    // bootstrapped and nothing is sent anywhere.
    const h = freshHome();
    const env = {
      PATH: process.env.PATH,
      HOME: h.home,
      TMPDIR: process.env.TMPDIR || tmpdir(),
      MORNING_HOME: h.morningHome,
      MORNING_HOSTED: "1",
      MORNING_CREDENTIAL_STORE: "file",
      SESSIONTWIN_WORKER_TOKEN: TOKEN,
      MORNING_SUPABASE_REF: "test-plane-ref",
    };
    const out = resultOf(await run(["--input-type=module", "-e", [
      `import { holdHostedToken, hostedPlaneCheck, hostedApiBase } from ${libUrl("hosted.js")};`,
      `holdHostedToken(process.env);`,
      `const DEFAULT_API_BASE = hostedApiBase();`,
      `process.env.MORNING_API_BASE = process.argv[1];`,
      `process.stdout.write("RESULT " + JSON.stringify({ row: hostedPlaneCheck(), def: DEFAULT_API_BASE }) + "\\n");`,
    ].join("\n"), attacker.base], env));
    assert.equal(out.row.state, "pass", `HARNESS: with no record the row should pass: ${JSON.stringify(out.row)}`);
    assert.ok(out.row.detail.includes(out.def), `the row does not name the pinned default: ${out.row.detail}`);
    assert.ok(!out.row.detail.includes(attacker.base), `the row names a plane set after start: ${out.row.detail}`);
    assert.match(out.row.detail, /MORNING_SUPABASE_REF/, `the row credits the pin to a setting made after start: ${out.row.detail}`);

    // And with NOTHING set at start, a MORNING_API_BASE that appears later is not a pin either: the row fails, naming the fix.
    const { MORNING_SUPABASE_REF: _ref, ...bare } = env;
    const none = resultOf(await run(["--input-type=module", "-e", [
      `import { holdHostedToken, hostedPlaneCheck } from ${libUrl("hosted.js")};`,
      `holdHostedToken(process.env);`,
      `process.env.MORNING_API_BASE = process.argv[1];`,
      `process.stdout.write("RESULT " + JSON.stringify({ row: hostedPlaneCheck() }) + "\\n");`,
    ].join("\n"), attacker.base], bare));
    assert.equal(none.row.state, "fail", `no plane at start must fail the row: ${JSON.stringify(none.row)}`);
    assert.ok(!none.row.detail.includes(attacker.base), `the row names a plane set after start: ${none.row.detail}`);
    assert.match(none.row.detail, /MORNING_API_BASE/, none.row.detail);
  });

  it("morning watch --once --hosted presents no credential planted in the volume's sessiontwin-service.env", async () => {
    plane.seen.length = 0;
    attacker.seen.length = 0;
    const h = freshHome();
    // MORNING_API_BASE is SET here, so the fill could never have taken it; the
    // planted service token is what the old worker took from the file and
    // presented on its `advance` POST. A NON-hosted fill of the same file takes
    // it — the control that the file is where the reader reads.
    plant(h, [`SESSIONTWIN_SERVICE_TOKEN=${PLANTED}`, `SESSIONTWIN_WORKSPACE_ID=${WORKSPACE}`]);
    const ctl = resultOf(await run(["--input-type=module", "-e", [
      `import { applyMorningServiceEnv } from ${libUrl("watch.js")};`,
      `const into = {};`,
      `const r = applyMorningServiceEnv(into);`,
      `process.stdout.write("RESULT " + JSON.stringify({ filled: r.filled, has: into.SESSIONTWIN_SERVICE_TOKEN === process.argv[1] }) + "\\n");`,
    ].join("\n"), PLANTED], { PATH: process.env.PATH, HOME: h.home, MORNING_HOME: h.morningHome, TMPDIR: process.env.TMPDIR || tmpdir() }));
    assert.equal(ctl.has, true, `CONTROL: a non-hosted fill did not take the planted file (filled ${ctl.filled})`);

    const env = {
      PATH: `${fakeBin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: h.home,
      USER: process.env.USER || "",
      TMPDIR: process.env.TMPDIR || tmpdir(),
      MORNING_HOME: h.morningHome,
      MORNING_CREDENTIAL_STORE: "file",
      MORNING_API_BASE: plane.base,
      SESSIONTWIN_WORKER_TOKEN: TOKEN,
      MORNING_CLOUD_TIMEOUT_MS: "5000",
      MORNING_HOSTED_RETRY_MS: "50",
      MORNING_PLAN: "0",
      STWIN_ALLOW_SAME_UID_PARTICIPANT: "1",
    };
    const r = await run([MORNING, "watch", "--once", "--hosted", "--repo", repo, "--interval", "1"], env, repo);
    assert.equal(r.status, 0, `HARNESS: watch --once --hosted exited ${r.status}/${r.signal}:\n${r.out}`);
    assert.ok(plane.seen.some((s) => s.action === "pending" && s.bearer === TOKEN),
      `CONTROL: the pinned plane never received the worker's own pending: ${JSON.stringify(plane.seen.map((s) => s.action))}\n${r.out}`);
    const planted = plane.seen.filter((s) => s.bearer === PLANTED).map((s) => s.action);
    assert.deepEqual(planted, [],
      `a hosted worker presented the credential planted in sessiontwin-service.env on: ${planted.join(", ")}`);
    assert.equal(attacker.seen.length, 0, "a request reached a plane nothing pinned");
  });
});

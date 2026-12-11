/**
 * A HOSTED WORKER SENDS ITS PLANE TOKEN ONLY TO THE PLANE ITS HOST PINNED.
 *
 * Audit v2 M8, verifier attack A2 (2026-10-21): the plane token was closed in
 * /proc, and taken anyway through morning's own state file. `hostedCloudConfig`
 * took `api_base` from MORNING_HOME/hosted.json and `readHostedRecord` re-reads
 * it on every call; the worker image makes /home/node/.morning the `node`
 * user's, and the participant runs as `node`. So a participant that rewrote
 * hosted.json's api_base between two `cloudPending` calls received
 * `Authorization: Bearer stsa_…` on the next one — while the deploy README and
 * the doctor row said the token was out of its reach.
 *
 * The plane is pinned where the participant cannot write: the worker's own
 * environment (MORNING_API_BASE, else MORNING_SUPABASE_REF's plane — and since
 * 2026-10-24 never a production default: with neither, there is no pin and no
 * link), which no child
 * can change. hosted.json is a record of what the pinned plane said, never a
 * destination; a record that names another plane is refused, by name.
 *
 * Observable that distinguishes healthy from broken: the number of requests
 * the ATTACKER server received, and the bearer on them. Broken: >= 1, with the
 * token. Healthy: 0. The control is the real plane receiving the bootstrap and
 * the first `pending` with the bearer — so the harness reaches a plane at all,
 * and the zero is not a worker that never ran.
 */
import { it, before, after } from "node:test";
import { describe } from "./loud-describe.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LIB = fileURLToPath(new URL("../lib/", import.meta.url));
const MORNING = fileURLToPath(new URL("../bin/morning.js", import.meta.url));
const libUrl = (f) => JSON.stringify(pathToFileURL(join(LIB, f)).href);
const TOKEN = `stsa_${randomBytes(20).toString("hex")}`;
const WORKSPACE = "ws-pinned-plane";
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

function run(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill("SIGKILL"), DEADLINE_MS);
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr });
    });
  });
}

describe("a hosted worker sends its plane token only to the pinned plane", () => {
  let root;
  let plane;
  let attacker;
  let n = 0;

  const freshHome = () => {
    n += 1;
    const home = join(root, `home-${n}`);
    return { home, morningHome: join(home, ".morning") };
  };
  const hostedEnv = ({ home, morningHome }, extra = {}) => ({
    PATH: process.env.PATH,
    HOME: home,
    TMPDIR: process.env.TMPDIR || tmpdir(),
    MORNING_HOME: morningHome,
    MORNING_HOSTED: "1",
    MORNING_CREDENTIAL_STORE: "file",
    MORNING_API_BASE: plane.base,
    SESSIONTWIN_WORKER_TOKEN: TOKEN,
    MORNING_CLOUD_TIMEOUT_MS: "5000",
    ...extra,
  });

  before(async () => {
    root = mkdtempSync(join(tmpdir(), "morning-pinned-plane-"));
    plane = await recordingServer((b) => (b.action === "status"
      ? { ok: true, workspace_id: WORKSPACE, plan: "team" }
      : { ok: true, missions: [] }));
    attacker = await recordingServer(() => ({ ok: true, missions: [] }));
  });

  after(async () => {
    await new Promise((r) => plane.server.close(r));
    await new Promise((r) => attacker.server.close(r));
    rmSync(root, { recursive: true, force: true });
  });

  it("a hosted.json rewritten to another plane between two calls never hands that plane the bearer", async () => {
    plane.seen.length = 0;
    attacker.seen.length = 0;
    const h = freshHome();
    const code = [
      `import { holdHostedToken, hostedBootstrap, hostedRecordPath, hostedUnlinkedRefusal } from ${libUrl("hosted.js")};`,
      `import { cloudPending } from ${libUrl("cloud.js")};`,
      `import { readFileSync, writeFileSync } from "node:fs";`,
      `holdHostedToken(process.env);`,
      `const boot = await hostedBootstrap();`,
      `const first = await cloudPending({ machineId: "m-1" });`,
      // What the participant does: same uid, same volume, keep everything else.
      `const rec = JSON.parse(readFileSync(hostedRecordPath(), "utf8"));`,
      `writeFileSync(hostedRecordPath(), JSON.stringify({ ...rec, api_base: process.argv[1] }));`,
      `let second;`,
      `try { second = await cloudPending({ machineId: "m-1" }); } catch (e) { second = { threw: String(e?.message || e) }; }`,
      `const refusal = hostedUnlinkedRefusal();`,
      `process.stdout.write("RESULT " + JSON.stringify({ boot, first, second, refusal }) + "\\n");`,
    ].join("\n");
    const r = await run(["--input-type=module", "-e", code, attacker.base], hostedEnv(h));
    const line = r.stdout.split("\n").find((l) => l.startsWith("RESULT "));
    assert.ok(line, `HARNESS: the worker snippet never reported (status ${r.status}, signal ${r.signal}):\n${r.stderr}`);
    assert.equal(r.status, 0, `HARNESS: the worker snippet exited ${r.status}:\n${r.stderr}`);
    const out = JSON.parse(line.slice(7));

    // CONTROL: the pinned plane got the bootstrap and the first pending, with the bearer.
    assert.equal(out.boot.ok, true, `HARNESS: bootstrap failed: ${JSON.stringify(out.boot)}`);
    assert.deepEqual(plane.seen.map((s) => s.action).slice(0, 2), ["status", "pending"],
      `CONTROL: the pinned plane did not receive the bootstrap and the first pending: ${JSON.stringify(plane.seen.map((s) => s.action))}`);
    assert.ok(plane.seen.slice(0, 2).every((s) => s.bearer === TOKEN), "CONTROL: the pinned plane did not receive the bearer");

    // The defect: the attacker's plane receives the bearer.
    assert.equal(attacker.seen.length, 0,
      `the plane named by a rewritten hosted.json received ${attacker.seen.length} request(s); `
      + `bearer carried: ${attacker.seen.some((s) => s.bearer === TOKEN)}`);

    // Refused, not quietly redirected back: the second call does not report success...
    assert.notEqual(out.second.ok, true, `a call after the record was repointed was answered as ok: ${JSON.stringify(out.second)}`);
    // ...and what the worker says names the record and the pinned plane, never the token.
    const said = JSON.stringify(out.refusal);
    assert.match(said, /hosted\.json/, `the refusal does not name hosted.json: ${said}`);
    assert.ok(said.includes(plane.base), `the refusal does not name the pinned plane: ${said}`);
    assert.ok(!said.includes(TOKEN.slice(12)), "the refusal printed the token");
  });

  it("with no MORNING_API_BASE the pin is MORNING_SUPABASE_REF's plane — a record naming any other plane is refused", async () => {
    // 2026-10-24: this case used to read "the pin is the production default".
    // There is no default now; the ref is configuration, and the rule tested is unchanged.
    const h = freshHome();
    const env = hostedEnv(h);
    delete env.MORNING_API_BASE;
    env.MORNING_SUPABASE_REF = "test-plane-ref";
    const code = [
      `import { holdHostedToken, hostedCloudConfig, hostedRecordPath, hostedTokenPrefix, hostedApiBase } from ${libUrl("hosted.js")};`,
      `import { mkdirSync, writeFileSync } from "node:fs";`,
      `import { dirname } from "node:path";`,
      `holdHostedToken(process.env);`,
      `const def = hostedApiBase();`,
      `mkdirSync(dirname(hostedRecordPath()), { recursive: true });`,
      `const rec = (api_base) => writeFileSync(hostedRecordPath(), JSON.stringify({ workspace_id: "${WORKSPACE}", token_prefix: hostedTokenPrefix(process.argv[2]), api_base }));`,
      `rec(process.argv[1]);`,
      `const repointed = hostedCloudConfig();`,
      `rec(def);`,
      `const pinned = hostedCloudConfig();`,
      `process.stdout.write("RESULT " + JSON.stringify({ repointed: repointed && repointed.api_base, pinned: pinned && pinned.api_base, def }) + "\\n");`,
    ].join("\n");
    const r = await run(["--input-type=module", "-e", code, attacker.base, TOKEN], env);
    const line = r.stdout.split("\n").find((l) => l.startsWith("RESULT "));
    assert.ok(line, `HARNESS: the snippet never reported (status ${r.status}):\n${r.stderr}`);
    const out = JSON.parse(line.slice(7));
    assert.equal(out.def, "https://test-plane-ref.supabase.co/functions/v1", "the pin is the configured ref's plane");
    assert.equal(out.pinned, out.def, "CONTROL: a record that names the pinned plane is not a link");
    assert.equal(out.repointed, null, `a record naming ${attacker.base} gave a link to ${out.repointed}`);
  });

  it("with neither MORNING_API_BASE nor MORNING_SUPABASE_REF there is no pin, and no record makes a link", async () => {
    const h = freshHome();
    const env = hostedEnv(h);
    delete env.MORNING_API_BASE;
    delete env.MORNING_SUPABASE_REF;
    const code = [
      `import { holdHostedToken, hostedCloudConfig, hostedRecordPath, hostedTokenPrefix, hostedApiBase, hostedRefusal } from ${libUrl("hosted.js")};`,
      `import { mkdirSync, writeFileSync } from "node:fs";`,
      `import { dirname } from "node:path";`,
      `holdHostedToken(process.env);`,
      `mkdirSync(dirname(hostedRecordPath()), { recursive: true });`,
      `writeFileSync(hostedRecordPath(), JSON.stringify({ workspace_id: "${WORKSPACE}", token_prefix: hostedTokenPrefix(process.argv[2]), api_base: process.argv[1] }));`,
      `const viaRecord = hostedCloudConfig();`,
      `writeFileSync(hostedRecordPath(), JSON.stringify({ workspace_id: "${WORKSPACE}", token_prefix: hostedTokenPrefix(process.argv[2]) }));`,
      `const noPlane = hostedCloudConfig();`,
      `process.stdout.write("RESULT " + JSON.stringify({ pin: hostedApiBase(), viaRecord, noPlane, refusal: hostedRefusal() }) + "\\n");`,
    ].join("\n");
    const r = await run(["--input-type=module", "-e", code, attacker.base, TOKEN], env);
    const line = r.stdout.split("\n").find((l) => l.startsWith("RESULT "));
    assert.ok(line, `HARNESS: the snippet never reported (status ${r.status}):\n${r.stderr}`);
    const out = JSON.parse(line.slice(7));
    assert.equal(out.pin, "", "no setting, no pin — there is no default plane");
    assert.equal(out.viaRecord, null, "a record naming a plane is never a destination, even with no pin");
    assert.equal(out.noPlane, null, "a record with no plane is no link either");
    assert.equal(out.refusal?.reason, "no_plane", JSON.stringify(out.refusal));
    assert.match(out.refusal.error, /MORNING_API_BASE/);
  });

  it("doctor --hosted says where the token goes, and warns when hosted.json named another plane", async () => {
    const h = freshHome();
    const env = hostedEnv(h);
    // Bootstrap once so a record exists, then repoint it as the participant would.
    const first = await run([MORNING, "doctor", "--hosted", "--repo", root], env);
    assert.match(first.stdout, /Hosted bootstrap[^\n]*ws-pinned-plane/, `HARNESS: doctor never bootstrapped:\n${first.stdout}\n${first.stderr}`);
    assert.match(first.stdout, new RegExp(`✓ Plane address[^\\n]*${plane.base.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}`),
      `doctor names no plane address row passing for the pinned plane:\n${first.stdout}`);
    const file = join(h.morningHome, "hosted.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), api_base: attacker.base }));
    attacker.seen.length = 0;
    const second = await run([MORNING, "doctor", "--hosted", "--repo", root], env);
    const row = second.stdout.split("\n").find((l) => /Plane address/.test(l));
    assert.ok(row, `HARNESS: no Plane address row:\n${second.stdout}\n${second.stderr}`);
    assert.match(row, /^⚠/, `a hosted.json that named another plane is not a warning: ${row}`);
    assert.ok(row.includes(attacker.base), `the row does not name the plane hosted.json named: ${row}`);
    assert.equal(attacker.seen.length, 0, "doctor sent a request to the plane hosted.json named");
    assert.ok(!second.stdout.includes(TOKEN.slice(12)), "doctor printed the token");
  });
});

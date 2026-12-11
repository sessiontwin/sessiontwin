/**
 * Everything `npm run selfhost` hands the office, the edge functions and the
 * worker points at THIS machine — or the command refuses to start.
 *
 * WHY IT NEEDS A GUARD. Two defaults in this repository point at the hosted
 * product: vite.config.js proxies /functions/v1 to it, and morning's
 * DEFAULT_API_BASE is it. A self-host that inherited either would quietly put
 * a stranger's office in front of someone else's plane. The observable is a
 * thrown refusal naming the value for any non-loopback URL, and the generated
 * files containing no http(s) host that is not loopback.
 *
 * Also here, because they are the other two gates `up` relies on:
 *   · migrationsAgree compares SETS — a missing file plus an extra row has the
 *     right count and must still refuse;
 *   · the edge runtime's boot failure is read from the line the runtime really
 *     printed on this machine (2026-10-24), and --vendor-deps can vendor
 *     exactly the remote imports the functions have TODAY — a new one makes
 *     this test name it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertLoopback, bootFailureCause, dbMajorFromConfig, exposedPorts, lanDecision, functionNames, functionsEnvText, isLoopbackUrl,
  migrationsAgree, officeEnv, parsePort, planeUrls, remoteSpecifiers, selfhostConfigToml, vendorPlan,
} from "../scripts/selfhost/lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// A hosted plane, as a value this test can name. Not the product's own
// project: the production ref is a default nowhere, not even in a test.
const HOSTED = "https://hosted-plane.example.com";
const SECRET = "x".repeat(40);

function nonLoopbackUrls(text) {
  return [...String(text).matchAll(/https?:\/\/[^\s"'\]]+/g)].map((m) => m[0]).filter((u) => !isLoopbackUrl(u));
}

test("the plane's URLs are loopback, and a non-loopback one is refused by name", () => {
  const u = planeUrls();
  assert.deepEqual(u, {
    apiUrl: "http://127.0.0.1:54321",
    functionsUrl: "http://127.0.0.1:54321/functions/v1",
    officeUrl: "http://localhost:8787",
  });
  assert.throws(() => assertLoopback({ api: HOSTED }), /api is "https:\/\/hosted-plane\.example\.com", which is not this machine/);
  // Look-alikes are not loopback.
  for (const bad of ["http://127.0.0.1.example.com", "http://localhost.evil.test", "file:///tmp/x", "", "127.0.0.1:54321"]) {
    assert.equal(isLoopbackUrl(bad), false, bad);
  }
});

test("the office env refuses the hosted plane, and the env it builds also re-points the dev proxy", () => {
  assert.throws(() => officeEnv({ apiUrl: HOSTED, functionsUrl: `${HOSTED}/functions/v1`, anonKey: "k" }), /not this machine/);
  assert.throws(() => officeEnv({ apiUrl: "http://127.0.0.1:54321", functionsUrl: "http://127.0.0.1:54321/functions/v1", anonKey: " " }), /no anon key/);
  const env = officeEnv({ apiUrl: "http://127.0.0.1:54321", functionsUrl: "http://127.0.0.1:54321/functions/v1", anonKey: "anon" });
  assert.equal(env.SESSIONTWIN_DEV_PLANE_URL, "http://127.0.0.1:54321");
  assert.deepEqual(nonLoopbackUrls(JSON.stringify(env)), []);
});

test("vite.config.js's /functions/v1 proxy follows SESSIONTWIN_DEV_PLANE_URL (the config, evaluated — not its source text)", () => {
  const MARK = "PROXY_JSON=";
  const probe = `const m = await import(${JSON.stringify(new URL("../vite.config.js", import.meta.url).href)});
const cfg = typeof m.default === "function" ? m.default({ command: "serve", mode: "development" }) : m.default;
console.log(${JSON.stringify(MARK)} + JSON.stringify(cfg.server.proxy));`;
  // A scrubbed environment: an operator's own VITE_SUPABASE_URL must not
  // decide what this test sees. The repository's .env files still can, and
  // the "unset" row below says which value they named.
  const run = (env) => {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", probe], {
      cwd: ROOT, encoding: "utf8", timeout: 60_000,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || "/tmp", ...env },
    });
    const line = String(r.stdout || "").split("\n").find((l) => l.startsWith(MARK));
    assert.ok(line, `harness failure: vite.config.js could not be evaluated (exit ${r.status}, signal ${r.signal}):\n${r.stderr}`);
    return JSON.parse(line.slice(MARK.length));
  };
  const local = run({ SESSIONTWIN_DEV_PLANE_URL: "http://127.0.0.1:54321" })["/functions/v1"];
  assert.equal(local.target, "http://127.0.0.1:54321");
  assert.equal(local.secure, false);
  // What `npm run selfhost` really hands the office it starts.
  const env = officeEnv({ apiUrl: "http://127.0.0.1:55321", functionsUrl: "http://127.0.0.1:55321/functions/v1", anonKey: "anon" });
  assert.equal(run(env)["/functions/v1"].target, "http://127.0.0.1:55321");
  // Unset: never the hosted product. Whatever is proxied is what this
  // checkout itself names, and with nothing named it is nothing at all.
  const dflt = run({ SESSIONTWIN_DEV_PLANE_URL: "" })["/functions/v1"];
  assert.notEqual(dflt?.target, HOSTED);
  if (dflt) assert.ok(isLoopbackUrl(dflt.target) || /^https:\/\//.test(dflt.target), `unset proxied to ${dflt.target}`);
  // A hosted value in the self-host variable is a refusal by name, not a target.
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", probe], {
    cwd: ROOT, encoding: "utf8", timeout: 60_000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, SESSIONTWIN_DEV_PLANE_URL: HOSTED },
  });
  assert.ok(r.status !== null, `harness failure: the probe did not exit (signal ${r.signal})`);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /SESSIONTWIN_DEV_PLANE_URL is "https:\/\/hosted-plane\.example\.com", which is not a loopback origin/);
});

test("the functions' env names only the local office and refuses a hosted SITE_URL or a short secret", () => {
  const text = functionsEnvText({ officeUrl: "http://localhost:8787", founderEmail: "Them@Example.com", encryptionSecret: SECRET, socialSecret: SECRET });
  assert.match(text, /^SITE_URL=http:\/\/localhost:8787$/m);
  assert.match(text, /^SIGNUP_ADMIN_EMAILS=them@example\.com$/m);
  assert.match(text, /^INVITE_ONLY=1$/m);
  assert.deepEqual(nonLoopbackUrls(text), []);
  assert.throws(() => functionsEnvText({ officeUrl: "https://sessiontwin.ai", founderEmail: "a@b.co", encryptionSecret: SECRET, socialSecret: SECRET }), /not this machine/);
  assert.throws(() => functionsEnvText({ officeUrl: "http://localhost:8787", founderEmail: "a@b.co", encryptionSecret: "short", socialSecret: SECRET }), /at least 32/);
  assert.throws(() => functionsEnvText({ officeUrl: "http://localhost:8787", founderEmail: "not-an-email", encryptionSecret: SECRET, socialSecret: SECRET }), /not an email/);
});

test("the generated config: every real function unverified-at-the-gateway (as deployed), sign-up closed, loopback only", () => {
  const repoToml = readFileSync(join(ROOT, "supabase", "config.toml"), "utf8");
  const dbMajor = dbMajorFromConfig(repoToml);
  assert.ok(Number.isInteger(dbMajor), "the repository's config.toml must name a [db] major_version");
  const fnRoot = join(ROOT, "supabase", "functions");
  const names = functionNames(readdirSync(fnRoot, { withFileTypes: true }).map((e) => ({
    name: e.name, isDirectory: e.isDirectory(), hasIndex: (() => { try { return statSync(join(fnRoot, e.name, "index.ts")).isFile(); } catch { return false; } })(),
  })));
  assert.ok(names.includes("workspace") && names.includes("report") && names.includes("verify") && !names.includes("_shared"), names.join(","));
  const toml = selfhostConfigToml({ dbMajor, functions: names, officeUrl: "http://localhost:8787" });
  for (const fn of names) assert.match(toml, new RegExp(`\\[functions\\.${fn}\\]\\nverify_jwt = false`), fn);
  // The deploy script deploys exactly these, all with --no-verify-jwt.
  const deploy = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts["deploy:supabase"];
  for (const fn of names) assert.ok(deploy.split(/\s+/).includes(fn), `deploy:supabase does not deploy ${fn}; the self-host would serve a function production does not`);
  assert.match(toml, /\[auth\]\nenabled = true\nsite_url = "http:\/\/localhost:8787"[\s\S]*?\nenable_signup = false\n/);
  assert.match(toml, /\[realtime\]\nenabled = false/);
  assert.deepEqual(nonLoopbackUrls(toml), []);
  assert.throws(() => selfhostConfigToml({ dbMajor: Number.NaN, functions: names, officeUrl: "http://localhost:8787" }), /major_version/);
  assert.throws(() => selfhostConfigToml({ dbMajor, functions: [], officeUrl: "http://localhost:8787" }), /no edge functions/);
});

test("migrations agree only as SETS: the right count with the wrong versions is refused, and nothing is not agreement", () => {
  const files = ["20260101000000_a.sql", "20260102000000_b.sql"];
  assert.equal(migrationsAgree(files, ["20260101000000", "20260102000000", ""]).ok, true);
  const swapped = migrationsAgree(files, ["20260101000000", "20269999000000"]);
  assert.equal(swapped.ok, false);
  assert.equal(swapped.want, swapped.have, "same count — a count-only gate would have passed this");
  assert.deepEqual(swapped.missing, ["20260102000000"]);
  assert.deepEqual(swapped.extra, ["20269999000000"]);
  assert.equal(migrationsAgree([], []).ok, false, "no migration files is not a database that holds them all");
});

test("the boot failure the edge runtime printed here is read as an import that could not be downloaded", () => {
  const measured = "worker boot error: failed to bootstrap runtime: failed to create the graph: Import 'https://esm.sh/@supabase/supabase-js@2.49.1' failed: error sending request for url (https://esm.sh/@supabase/supabase-js@2.49.1): client error (Connect): dns error";
  assert.deepEqual(bootFailureCause('{"code":"BOOT_ERROR","message":"Worker failed to boot (please check logs)"}', measured),
    { kind: "import", url: "https://esm.sh/@supabase/supabase-js@2.49.1" });
  assert.equal(bootFailureCause('{"ok":true}', ""), null);
  assert.deepEqual(bootFailureCause('{"code":"BOOT_ERROR"}', "some other crash"), { kind: "boot", url: null });
});

test("--vendor-deps can stand in for every remote import the edge functions have today, and refuses any other", () => {
  const files = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith(".ts")) files.push(readFileSync(p, "utf8"));
    }
  };
  walk(join(ROOT, "supabase", "functions"));
  const specs = remoteSpecifiers(files);
  const plan = vendorPlan(specs);
  assert.equal(plan.ok, true, `the functions import ${specs.join(", ")} — --vendor-deps cannot serve that: ${plan.error}`);
  assert.match(plan.version, /^\d+\.\d+\.\d+$/);
  assert.equal(vendorPlan([...specs, "https://deno.land/std/http/server.ts"]).ok, false);
  assert.equal(vendorPlan(["https://esm.sh/@supabase/supabase-js@2.49.1", "https://esm.sh/@supabase/supabase-js@2.50.0"]).ok, false);
  assert.equal(vendorPlan([]).ok, false);
});

test("ports Docker published on every interface are found — the measured 0.0.0.0 database binding is not reported as loopback", () => {
  const measured = [
    "supabase_kong_sessiontwin-selfhost\t8001/tcp, 8088/tcp, 8443-8444/tcp, 0.0.0.0:54321->8000/tcp",
    "supabase_db_sessiontwin-selfhost\t0.0.0.0:54322->5432/tcp",
    "supabase_rest_sessiontwin-selfhost\t3000/tcp",
  ].join("\n");
  assert.deepEqual(exposedPorts(measured).map((e) => [e.container, e.hostPort]), [
    ["supabase_kong_sessiontwin-selfhost", 54321], ["supabase_db_sessiontwin-selfhost", 54322],
  ]);
  assert.deepEqual(exposedPorts("supabase_db_x\t127.0.0.1:54322->5432/tcp"), [], "a loopback binding is not exposure");
  assert.equal(exposedPorts("supabase_db_x\t[::]:54322->5432/tcp").length, 1, "the IPv6 any-address is exposure too");
});

test("a port named on the command line is a real unprivileged port or a refusal — never a silent default", () => {
  assert.equal(parsePort("55322", "--db-port"), 55322);
  for (const bad of ["", "abc", "0", "80", "70000", "5432.5", " ", undefined, null, "1e4"]) {
    assert.throws(() => parsePort(bad, "--db-port"), /--db-port must be a port number from 1024 to 65535/, String(bad));
  }
  const toml = selfhostConfigToml({ dbMajor: 15, functions: ["health"], officeUrl: "http://localhost:8787", apiPort: 55321, dbPort: 55322, shadowPort: 55320 });
  assert.match(toml, /\[api\]\nenabled = true\nport = 55321\n/);
  assert.match(toml, /\[db\]\nport = 55322\nshadow_port = 55320\n/);
  assert.throws(() => selfhostConfigToml({ dbMajor: 15, functions: ["health"], officeUrl: "http://localhost:8787", apiPort: 55322, dbPort: 55322, shadowPort: 55320 }), /must differ/);
  assert.equal(planeUrls({ apiPort: 55321 }).functionsUrl, "http://127.0.0.1:55321/functions/v1");
});

test("colliding or malformed ports on the command line are usage errors (exit 2), checked before anything starts", () => {
  const bin = join(ROOT, "bin", "selfhost.mjs");
  for (const [args, re] of [
    [["up", "--db-port", "54321"], /collide/],
    [["up", "--api-port", "54320"], /collide/],
    [["up", "--db-port", "abc"], /--db-port must be a port number/],
  ]) {
    const r = spawnSync(process.execPath, [bin, ...args], { cwd: ROOT, encoding: "utf8", timeout: 30_000 });
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, re);
    assert.doesNotMatch(r.stdout, /preflight/, "a usage error must stop before the machine is even probed");
  }
});

test("ports on 0.0.0.0 stop `up` unless --allow-lan; unreadable bindings are not loopback", () => {
  const exposed = exposedPorts("supabase_db_x\t0.0.0.0:54322->5432/tcp");
  const refused = lanDecision({ psOk: true, exposed });
  assert.equal(refused.ok, false);
  assert.match(refused.refusal, /NOT STARTED — Docker published 54322 on all network interfaces, so the stack was stopped/);
  assert.match(refused.refusal, /npm run selfhost -- --allow-lan/);
  assert.equal(lanDecision({ psOk: true, exposed, allowLan: true }).ok, true);
  const loop = lanDecision({ psOk: true, exposed: exposedPorts("supabase_db_x\t127.0.0.1:54322->5432/tcp") });
  assert.equal(loop.ok, true);
  assert.match(loop.lines.join("\n"), /loopback only/);
  const unknown = lanDecision({ psOk: false, exposed: [] });
  assert.equal(unknown.ok, false, "a failed `docker ps` is UNKNOWN, not loopback");
  assert.match(unknown.refusal, /--allow-lan/);
  assert.equal(lanDecision({ psOk: false, exposed: [], allowLan: true }).ok, true);
  assert.equal(lanDecision({ exposed: [] }).ok, false, "no psOk is not a pass");
});

test("bin/selfhost.mjs takes --allow-lan and stops the stack on a refused binding", () => {
  const bin = readFileSync(join(ROOT, "bin", "selfhost.mjs"), "utf8");
  assert.match(bin, /a === "--allow-lan"\) opts\.allowLan = true/);
  assert.match(bin, /if \(!verdict\.ok\) \{\n\s+const stop = supabase\(\["stop"/);
  const r = spawnSync(process.execPath, [join(ROOT, "bin", "selfhost.mjs"), "--help"], { encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /--allow-lan/);
});

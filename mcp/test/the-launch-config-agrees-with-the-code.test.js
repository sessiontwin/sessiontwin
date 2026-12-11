/**
 * THE LAUNCH CONFIG AGREES WITH THE CODE — or the launch is green and serves
 * nobody.
 *
 * `mcp/Dockerfile` and `mcp/fly.toml` had never been compared with `bin/` and
 * `src/`, and the server had never been launched. Measured 2026-10-01 against
 * be9cfe3, `bin/ready.mjs` named seven disagreements, among them:
 *
 *   - fly.toml's health check declared no Host header. The app admits only the
 *     Hosts `allowedMcpHosts()` names, and with the private-address Host fly's
 *     checker is reported to send, GET /health was answered 403 Invalid Host —
 *     so the machine could never go healthy.
 *   - the documented `fly deploy` let fly create two machines while the OAuth
 *     store lives in one process's memory.
 *   - `npm run deploy:mcp`'s own prerequisites never set the two Supabase
 *     settings without which /oauth/authorize answers 503.
 *
 * The first row is the real tree. Every other row plants ONE disagreement in a
 * copy and requires the check to name that item and nothing else — a check
 * that fires on everything discriminates nothing, and a check that has never
 * fired has proved nothing.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { checkReadiness, flyCommands, majorSatisfies, parseTomlSubset } from "../bin/ready.mjs";

const MCP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEPLOY = resolve(MCP, "..", "bin", "deploy-mcp.js");

/** A copy laid out like the repo: <tmp>/mcp beside <tmp>/bin/deploy-mcp.js. */
function copyTree() {
  const root = mkdtempSync(join(tmpdir(), "mcp-ready-"));
  const dir = join(root, "mcp");
  cpSync(MCP, dir, { recursive: true, filter: (src) => !src.includes(`${MCP}/node_modules`) });
  symlinkSync(join(MCP, "node_modules"), join(dir, "node_modules"), "dir");
  cpSync(DEPLOY, join(root, "bin", "deploy-mcp.js"));
  return { root, dir };
}

function edit(path, from, to) {
  const s = readFileSync(path, "utf8");
  assert.ok(s.includes(from), `the plant needs "${from}" in ${path} — the fixture moved`);
  writeFileSync(path, s.replace(from, to));
}

async function planted(mutate) {
  const { root, dir } = copyTree();
  try {
    mutate(dir, root);
    return await checkReadiness({ dir });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function onlyIds(result) {
  return [...new Set(result.findings.map((f) => f.id))];
}

describe("the launch config agrees with the code", () => {
  test("the real tree: Dockerfile, fly.toml, docs and deploy script agree with bin/ and src/", async () => {
    const { findings } = await checkReadiness({ dir: MCP, deployScript: DEPLOY });
    assert.deepEqual(findings.map((f) => `[${f.id}] ${f.detail}`), []);
  });

  test("a clean copy is clean — the copy itself plants nothing", async () => {
    const r = await planted(() => {});
    assert.deepEqual(r.findings, []);
  });
});

describe("each disagreement is named, and only it", () => {
  test("port: fly routes to a port the process does not listen on", async () => {
    const r = await planted((dir) => edit(join(dir, "fly.toml"), "internal_port = 8787", "internal_port = 8080"));
    assert.deepEqual(onlyIds(r), ["port"]);
  });

  test("start-command: --no-oauth binds loopback, which fly cannot reach", async () => {
    const r = await planted((dir) => edit(join(dir, "Dockerfile"), '"--http",', '"--http", "--no-oauth",'));
    assert.deepEqual(onlyIds(r), ["start-command"]);
  });

  test("image-contents: a module the entry imports that the Dockerfile never copies", async () => {
    const r = await planted((dir) => {
      cpSync(join(dir, "src", "auth-context.js"), join(dir, "lib-not-copied.js"));
      edit(join(dir, "bin", "sessiontwin-mcp.js"), "#!/usr/bin/env node\n", '#!/usr/bin/env node\nimport "../lib-not-copied.js";\n');
    });
    assert.deepEqual(onlyIds(r), ["image-contents"]);
    assert.match(r.findings[0].detail, /lib-not-copied\.js/);
  });

  test("image-contents: a package imported and absent from dependencies", async () => {
    const r = await planted((dir) => edit(join(dir, "bin", "sessiontwin-mcp.js"), "#!/usr/bin/env node\n", '#!/usr/bin/env node\nimport "left-pad";\n'));
    assert.deepEqual(onlyIds(r), ["image-contents"]);
    assert.match(r.findings[0].detail, /left-pad/);
  });

  test("node-engines: an image older than what a shipped package needs", async () => {
    const r = await planted((dir) => edit(join(dir, "Dockerfile"), "FROM node:20-alpine", "FROM node:18-alpine"));
    assert.deepEqual(onlyIds(r), ["node-engines"]);
    assert.ok(r.findings.some((f) => f.detail.includes("@hono/node-server")), "the >=20 package is named");
  });

  test("fly-app-host: an app name whose .fly.dev the host allowlist refuses", async () => {
    const r = await planted((dir) => edit(join(dir, "fly.toml"), 'app = "sessiontwin-mcp"', 'app = "sessiontwin-mcp-eu"'));
    assert.deepEqual(onlyIds(r), ["fly-app-host"]);
  });

  test("health-check: no Host declared — the app answers 403 to the Host fly is reported to send", async () => {
    const r = await planted((dir) => {
      const p = join(dir, "fly.toml");
      writeFileSync(p, readFileSync(p, "utf8").replace(/^\s*headers = .*\n/m, ""));
    });
    assert.deepEqual(onlyIds(r), ["health-check"]);
    assert.match(r.findings[0].detail, /403/);
  });

  test("health-check: a path the app does not serve", async () => {
    const r = await planted((dir) => edit(join(dir, "fly.toml"), 'path = "/health"', 'path = "/healthz"'));
    assert.deepEqual(onlyIds(r), ["health-check"]);
    assert.match(r.findings[0].detail, /404/);
  });

  test("env-documented: a variable the code reads that no document names", async () => {
    const r = await planted((dir) => {
      for (const f of ["README.md", "docs/OAUTH-DOOR.md", "docs/SUBMISSION.md"]) {
        const p = join(dir, f);
        writeFileSync(p, readFileSync(p, "utf8").replaceAll("MCP_ALLOWED_HOSTS", "MCP_ALLOWED_H0STS"));
      }
    });
    assert.deepEqual(onlyIds(r), ["env-documented"]);
    assert.match(r.findings[0].detail, /MCP_ALLOWED_HOSTS/);
  });

  test("launch-secrets: a launch document that never sets a required setting", async () => {
    const r = await planted((dir) => {
      const p = join(dir, "docs", "SUBMISSION.md");
      writeFileSync(p, readFileSync(p, "utf8").replace(/^fly secrets set MCP_SUPABASE_PROVIDER=.*\n/m, ""));
    });
    assert.deepEqual(onlyIds(r), ["launch-secrets"]);
    assert.match(r.findings[0].detail, /MCP_SUPABASE_PROVIDER/);
  });

  test("launch-secrets: the deploy script's own prerequisites, not only the doc", async () => {
    const r = await planted((_dir, root) => {
      const p = join(root, "bin", "deploy-mcp.js");
      writeFileSync(p, readFileSync(p, "utf8").replace(/^.*fly secrets set OAUTH_JWT_SECRET=.*\n/m, ""));
    });
    assert.deepEqual(onlyIds(r), ["launch-secrets"]);
    assert.match(r.findings[0].detail, /deploy-mcp\.js.*OAUTH_JWT_SECRET/);
  });

  test("single-machine: a fly deploy that lets fly start two machines over a process-local store", async () => {
    const r = await planted((dir) => edit(join(dir, "docs", "SUBMISSION.md"), "fly deploy --ha=false", "fly deploy"));
    assert.deepEqual(onlyIds(r), ["single-machine"]);
  });

  test("single-machine lifts when the store says it is shared — the rule follows the code", async () => {
    const r = await planted((dir) => {
      edit(join(dir, "docs", "SUBMISSION.md"), "fly deploy --ha=false", "fly deploy");
      edit(join(dir, "src", "oauth", "store.js"), 'export const STORE_SCOPE = "process";', 'export const STORE_SCOPE = "shared";');
    });
    assert.deepEqual(r.findings, []);
  });

  test("no-secret-in-fly-toml: a secret written into [env] in plain text", async () => {
    const r = await planted((dir) => edit(join(dir, "fly.toml"), '  MCP_PORT = "8787"', '  MCP_PORT = "8787"\n  OAUTH_JWT_SECRET = "oops"'));
    assert.deepEqual(onlyIds(r), ["no-secret-in-fly-toml"]);
  });

  test("an unparseable fly.toml is a finding, never a pass", async () => {
    const r = await planted((dir) => edit(join(dir, "fly.toml"), "[deploy]", "[deploy\n"));
    assert.deepEqual(onlyIds(r), ["fly-toml-parse"]);
  });
});

/* MCP-HARDEN, 2026-10-03 (CTO decisions):
 *   - the login store is in one process's memory, so an idle auto-stop of the
 *     last machine logs everyone out: fly.toml must keep one machine running;
 *   - "fly launch" deploys (and by default asks for spare machines), and
 *     "fly scale count N>1" adds machines — the single-machine check missed both;
 *   - a one-line "fly secrets set A=\"x y\" B=\"$(cmd …)\"" was read as setting
 *     only A, so a correct launch doc would be called incomplete;
 *   - whether Fly's checker sends a declared Host header is not in Fly's own
 *     documentation, so that item is UNVERIFIED, never READY. */
const SUBMISSION = (dir) => join(dir, "docs", "SUBMISSION.md");
const ONE_LINE_SECRETS = 'fly secrets set OAUTH_JWT_SECRET="$(openssl rand -base64 32)" '
  + "MCP_PUBLIC_URL='https://mcp.sessiontwin.ai' "
  + 'MCP_SUPABASE_ANON_KEY="<the project\'s anon key>" '
  + 'MCP_SUPABASE_PROVIDER="<a provider enabled in the Supabase dashboard>"\n';
const FOUR_LINES = /^fly secrets set OAUTH_JWT_SECRET=.*\n(?:^fly secrets set .*\n){3}/m;

describe("always on: the last machine is never stopped while the store is in memory", () => {
  test("min_machines_running = 0 with auto_stop — idle stops the only machine and logs everyone out", async () => {
    const r = await planted((dir) => {
      const p = join(dir, "fly.toml");
      writeFileSync(p, readFileSync(p, "utf8").replace(/min_machines_running = \d+/, "min_machines_running = 0"));
    });
    assert.deepEqual(onlyIds(r), ["always-on"]);
    assert.match(r.findings[0].detail, /min_machines_running/);
  });

  test("auto_stop_machines = \"suspend\" with no floor is a stop too", async () => {
    const r = await planted((dir) => {
      const p = join(dir, "fly.toml");
      writeFileSync(p, readFileSync(p, "utf8")
        .replace(/min_machines_running = \d+/, "min_machines_running = 0")
        .replace(/auto_stop_machines = .*/, 'auto_stop_machines = "suspend"'));
    });
    assert.deepEqual(onlyIds(r), ["always-on"]);
  });

  test("auto_stop_machines = \"off\" keeps it running even with no floor — the rule is the outcome, not one spelling", async () => {
    const r = await planted((dir) => {
      const p = join(dir, "fly.toml");
      writeFileSync(p, readFileSync(p, "utf8")
        .replace(/min_machines_running = \d+/, "min_machines_running = 0")
        .replace(/auto_stop_machines = .*/, 'auto_stop_machines = "off"'));
    });
    assert.deepEqual(r.findings, []);
  });

  test("min_machines_running = 2 asks fly for a second machine over a process-local store", async () => {
    const r = await planted((dir) => {
      const p = join(dir, "fly.toml");
      writeFileSync(p, readFileSync(p, "utf8").replace(/min_machines_running = \d+/, "min_machines_running = 2"));
    });
    assert.deepEqual(onlyIds(r), ["single-machine"]);
  });

  test("always-on lifts when the store says it is shared", async () => {
    const r = await planted((dir) => {
      const p = join(dir, "fly.toml");
      writeFileSync(p, readFileSync(p, "utf8").replace(/min_machines_running = \d+/, "min_machines_running = 0"));
      edit(join(dir, "src", "oauth", "store.js"), 'export const STORE_SCOPE = "process";', 'export const STORE_SCOPE = "shared";');
    });
    assert.deepEqual(r.findings, []);
  });
});

describe("single-machine: every way a launch doc can add a second machine", () => {
  test("fly launch — it deploys, and asks for spare machines unless told not to", async () => {
    const r = await planted((dir) => edit(SUBMISSION(dir), "fly apps create sessiontwin-mcp\n", "fly launch\n"));
    assert.deepEqual(onlyIds(r), ["single-machine"]);
    assert.match(r.findings[0].detail, /fly launch/);
  });

  test("flyctl launch --now in the deploy script is caught too", async () => {
    const r = await planted((_dir, root) => {
      const p = join(root, "bin", "deploy-mcp.js");
      writeFileSync(p, readFileSync(p, "utf8").replace(" *   fly apps create sessiontwin-mcp  (once)", " *   flyctl launch --now"));
    });
    assert.deepEqual(onlyIds(r), ["single-machine"]);
    assert.match(r.findings[0].detail, /deploy-mcp\.js/);
  });

  test("fly launch --no-deploy and fly launch --ha=false add no second machine", async () => {
    for (const line of ["fly launch --no-deploy", "fly launch --ha=false --copy-config"]) {
      const r = await planted((dir) => edit(SUBMISSION(dir), "fly apps create sessiontwin-mcp\n", `${line}\n`));
      assert.deepEqual(r.findings, [], line);
    }
  });

  test("fly scale count 2 — and the process-group spelling app=3", async () => {
    for (const line of ["fly scale count 2", "fly scale count app=3 --region ams", "flyctl scale count 2 -y"]) {
      const r = await planted((dir) => edit(SUBMISSION(dir), "fly deploy --ha=false\n", `fly deploy --ha=false\n${line}\n`));
      assert.deepEqual(onlyIds(r), ["single-machine"], line);
      assert.match(r.findings[0].detail, /scale count/, line);
    }
  });

  test("fly scale count 1 is the single machine, not a second one", async () => {
    const r = await planted((dir) => edit(SUBMISSION(dir), "fly deploy --ha=false\n", "fly deploy --ha=false\nfly scale count 1\n"));
    assert.deepEqual(r.findings, []);
  });

  test("a scale count this check cannot read is a finding, never a pass", async () => {
    const r = await planted((dir) => edit(SUBMISSION(dir), "fly deploy --ha=false\n", "fly deploy --ha=false\nfly scale count $N\n"));
    assert.deepEqual(onlyIds(r), ["single-machine"]);
  });
});

describe("launch-secrets reads a one-line fly secrets set the way a shell does", () => {
  test("four settings on one line, quoted values with spaces and $(…) — all four are seen", async () => {
    const r = await planted((dir) => {
      const p = SUBMISSION(dir);
      const s = readFileSync(p, "utf8");
      assert.match(s, FOUR_LINES, "the fixture moved");
      writeFileSync(p, s.replace(FOUR_LINES, ONE_LINE_SECRETS));
    });
    assert.deepEqual(r.findings, []);
  });

  test("the same line missing one setting names that one, and only it", async () => {
    const r = await planted((dir) => {
      const p = SUBMISSION(dir);
      writeFileSync(p, readFileSync(p, "utf8").replace(FOUR_LINES,
        ONE_LINE_SECRETS.replace(' MCP_SUPABASE_ANON_KEY="<the project\'s anon key>"', "")));
    });
    assert.deepEqual(r.findings.map((f) => f.id), ["launch-secrets"]);
    assert.match(r.findings[0].detail, /SUBMISSION\.md.*MCP_SUPABASE_ANON_KEY/);
  });

  test("a name inside a quoted value is not a setting", () => {
    const { secrets } = flyCommands('fly secrets set A="x OAUTH_JWT_SECRET=y" B=$(echo "MCP_PUBLIC_URL=z w")\n');
    assert.deepEqual([...secrets].sort(), ["A", "B"]);
  });

  test("the line ends at ; && | or #, and a backslash continues it", () => {
    const { secrets } = flyCommands([
      "fly secrets set A=1 && export B=2",
      "fly secrets set C='q r' # D=4",
      "fly secrets set E=1 \\",
      '  F="x y" ; G=3',
    ].join("\n"));
    assert.deepEqual([...secrets].sort(), ["A", "C", "E", "F"]);
  });

  test("an unterminated quote is unreadable — reported, never a silent pass", async () => {
    const { unreadable } = flyCommands('fly secrets set A="x y\n');
    assert.equal(unreadable.length, 1);
    const r = await planted((dir) => edit(SUBMISSION(dir), "fly deploy --ha=false\n", "fly deploy --ha=false\nfly secrets set X=\"open\n"));
    assert.deepEqual(onlyIds(r), ["launch-secrets"]);
    assert.match(r.findings[0].detail, /cannot read/);
  });
});

describe("the health check's Host header: declared, answered, and UNVERIFIED at Fly", () => {
  test("the real tree: health-check-host is UNVERIFIED with the documentation it rests on, and not counted as checked", async () => {
    const r = await checkReadiness({ dir: MCP, deployScript: DEPLOY });
    assert.deepEqual(r.findings, []);
    const u = (r.unverified || []).find((x) => x.id === "health-check-host");
    assert.ok(u, `no UNVERIFIED health-check-host item: ${JSON.stringify(r.unverified)}`);
    assert.match(u.detail, /docs\.fly\.io\/reference\/configuration/);
    assert.ok(!r.checked.includes("health-check-host"), "an unverified item may not also be counted as checked");
  });

  test("the command line says UNVERIFIED for it, and READY only for the rest", () => {
    const out = spawnSync(process.execPath, [join(MCP, "bin", "ready.mjs")], { encoding: "utf8", timeout: 60000 });
    assert.equal(out.status, 0, out.stdout + out.stderr);
    const ready = out.stdout.split("\n").find((l) => l.startsWith("READY"));
    assert.ok(ready, out.stdout);
    assert.doesNotMatch(ready, /health-check-host/);
    assert.match(out.stdout, /^UNVERIFIED — .*health-check-host/m);
  });

  test("a health check with no declared Host has nothing to be unverified about — it is a finding", async () => {
    const r = await planted((dir) => {
      const p = join(dir, "fly.toml");
      writeFileSync(p, readFileSync(p, "utf8").replace(/^\s*headers = .*\n/m, ""));
    });
    assert.deepEqual(onlyIds(r), ["health-check"]);
    assert.deepEqual((r.unverified || []).map((x) => x.id), []);
  });
});

describe("the parsers this check stands on", () => {
  test("engines: >= floors, carets, alternatives, and the ranges it cannot read", () => {
    assert.equal(majorSatisfies(20, ">=20"), true);
    assert.equal(majorSatisfies(18, ">=20"), false);
    assert.equal(majorSatisfies(20, ">= 16.20.0"), true);
    assert.equal(majorSatisfies(20, "^18.18.0 || ^20.9.0 || >=21.1.0"), true);
    assert.equal(majorSatisfies(19, "^18.18.0 || ^20.9.0 || >=21.1.0"), false);
    assert.equal(majorSatisfies(20, "lts/iron"), null);
  });

  test("toml: array tables, sub-tables of the last element, inline tables", () => {
    const t = parseTomlSubset([
      'app = "a" # comment',
      "[[x.checks]]",
      '  path = "/one"',
      '  headers = { Host = "h.example", X-Y = "z" }',
      "[[x.checks]]",
      '  path = "/two"',
      "  [x.checks.more]",
      "    n = 3",
    ].join("\n"));
    assert.equal(t.app, "a");
    assert.equal(t.x.checks.length, 2);
    assert.deepEqual(t.x.checks[0].headers, { Host: "h.example", "X-Y": "z" });
    assert.equal(t.x.checks[1].more.n, 3);
    assert.throws(() => parseTomlSubset("weird line"), /line 1 not understood/);
  });
});

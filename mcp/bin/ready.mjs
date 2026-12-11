#!/usr/bin/env node
/**
 * IS THIS SERVER LAUNCHABLE AS CONFIGURED — config against code, no network.
 *
 * `mcp/Dockerfile` and `mcp/fly.toml` describe a process; `bin/` and `src/`
 * are the process. Nothing compared the two, and the server has never been
 * launched, so every disagreement between them would first be seen as a
 * deployment that is green and serves nobody (the shape `config.js`
 * `assertServableInProduction` was written against).
 *
 * Each item below is one way the two can disagree. A finding names the item and
 * what it costs. Exit 0 READY, exit 1 NOT READY, and a file this script cannot
 * read or a line it cannot parse is a finding, never a silent pass.
 *
 * What this does NOT measure: the image build (no Docker run here), Fly itself,
 * DNS, the secrets' values, or anything in the Supabase dashboard. It reads
 * files, imports the app, and makes HTTP requests to a loopback listener only.
 *
 * Usage: node bin/ready.mjs [mcp-dir]
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { request } from "node:http";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const MCP_DIR = resolve(HERE, "..");

/* Fly's health checker sends a Host header nobody documents. Community reports
 * (Django ALLOWED_HOSTS failures on Fly) show the machine's private address and
 * port. That is UNVERIFIED from here; it is used only when fly.toml declares no
 * Host of its own, to show what this app answers to a Host it did not name. */
const UNDECLARED_FLY_CHECK_HOST = (port) => `172.19.0.2:${port}`;

/* WHAT FLY'S OWN DOCUMENTATION SAYS ABOUT A DECLARED HOST — read 2026-10-03.
 *
 * https://docs.fly.io/reference/configuration (fly.io/docs/reference/configuration
 * redirects there) documents `[http_service.checks.headers]`: "It uses the
 * key/value pairs as a specification of header and header values that will get
 * passed with the check call", and says checks run against the machine over the
 * app's private network, not against the public appname.fly.dev name. So the
 * headers table IS supported and IS sent — that much is confirmed.
 *
 * What the page does NOT say is that a `Host` entry replaces the Host the
 * checker puts on the request (in Go's net/http, for one, a Host set as an
 * ordinary header is ignored unless the client copies it to the request's
 * host). The only evidence that it does is a community thread, not Fly staff:
 * https://community.fly.io/t/error-invalid-http-host-header-ip-8000-you-may-need-to-add-ip-to-allowed-hosts/22709
 * So this item is reported UNVERIFIED — never READY — until a deployed
 * machine's check is seen passing, which nothing in this file can do. */
const FLY_CHECK_HEADERS_DOC = "https://docs.fly.io/reference/configuration";
const FLY_CHECK_HOST_COMMUNITY = "https://community.fly.io/t/error-invalid-http-host-header-ip-8000-you-may-need-to-add-ip-to-allowed-hosts/22709";

/* ------------------------------------------------------------------ toml ---- */

/** The subset of TOML fly.toml uses. Anything else throws with its line number. */
export function parseTomlSubset(text) {
  const root = {};
  let cur = root;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]).trim();
    if (!line) continue;
    let m;
    if ((m = line.match(/^\[\[\s*([A-Za-z0-9_.-]+)\s*\]\]$/))) {
      const { parent, key } = walk(root, m[1].split("."), i);
      if (!Array.isArray(parent[key])) parent[key] = [];
      const t = {};
      parent[key].push(t);
      cur = t;
    } else if ((m = line.match(/^\[\s*([A-Za-z0-9_.-]+)\s*\]$/))) {
      const { parent, key } = walk(root, m[1].split("."), i);
      if (parent[key] === undefined) parent[key] = {};
      cur = parent[key];
    } else if ((m = line.match(/^([A-Za-z0-9_-]+|"[^"]+")\s*=\s*(.+)$/))) {
      cur[unquote(m[1])] = parseValue(m[2].trim(), i);
    } else {
      throw new Error(`line ${i + 1} not understood: ${lines[i]}`);
    }
  }
  return root;
}

function stripComment(line) {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') inStr = !inStr;
    else if (line[i] === "#" && !inStr) return line.slice(0, i);
  }
  return line;
}

function unquote(k) {
  return k.startsWith('"') ? k.slice(1, -1) : k;
}

/** Descend a dotted path; an array segment means its LAST element (TOML rule). */
function walk(root, parts, i) {
  let node = root;
  for (const p of parts.slice(0, -1)) {
    if (node[p] === undefined) node[p] = {};
    node = Array.isArray(node[p]) ? node[p][node[p].length - 1] : node[p];
    if (typeof node !== "object" || node === null) throw new Error(`line ${i + 1}: ${p} is not a table`);
  }
  return { parent: node, key: parts[parts.length - 1] };
}

function parseValue(v, i) {
  if (/^"([^"\\]|\\.)*"$/.test(v)) return JSON.parse(v);
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v === "true" || v === "false") return v === "true";
  if (v.startsWith("{") && v.endsWith("}")) {
    const out = {};
    const body = v.slice(1, -1).trim();
    if (!body) return out;
    for (const pair of body.split(",")) {
      const m = pair.trim().match(/^([A-Za-z0-9_-]+|"[^"]+")\s*=\s*(.+)$/);
      if (!m) throw new Error(`line ${i + 1}: inline table entry not understood: ${pair}`);
      out[unquote(m[1])] = parseValue(m[2].trim(), i);
    }
    return out;
  }
  throw new Error(`line ${i + 1}: value not understood: ${v}`);
}

/* ------------------------------------------------------------ dockerfile ---- */

export function parseDockerfile(text) {
  const out = { from: null, workdir: null, env: {}, expose: [], copies: [], cmd: null };
  const joined = text.replace(/\\\r?\n/g, " ");
  for (const raw of joined.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [instr, ...restParts] = line.split(/\s+/);
    const rest = line.slice(instr.length).trim();
    switch (instr.toUpperCase()) {
      case "FROM": out.from = restParts[0]; break;
      case "WORKDIR": out.workdir = rest; break;
      case "ENV": {
        const m = rest.match(/^([A-Za-z0-9_]+)(?:=|\s+)(.*)$/);
        if (m) out.env[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
        break;
      }
      case "EXPOSE": out.expose.push(...restParts.map((p) => Number(p.split("/")[0]))); break;
      case "COPY": out.copies.push(restParts.filter((p) => !p.startsWith("--"))); break;
      case "CMD": {
        try { out.cmd = JSON.parse(rest); } catch { out.cmd = rest.split(/\s+/); }
        break;
      }
      default: break;
    }
  }
  return out;
}

/** Relative paths (from the mcp dir) the image holds: every COPY source whose
 *  destination keeps its own name under WORKDIR. Anything else is a finding. */
function imagePaths(docker, findings) {
  const held = [];
  for (const parts of docker.copies) {
    if (parts.length < 2) continue;
    const dest = parts[parts.length - 1].replace(/^\.\//, "").replace(/\/$/, "");
    for (const src of parts.slice(0, -1)) {
      const s = src.replace(/^\.\//, "").replace(/\/$/, "");
      if (dest === "" || dest === "." || dest === s) held.push(s);
      else findings.push(item("dockerfile-copy", `COPY ${src} ${dest} renames its source; this check cannot follow it`));
    }
  }
  return held;
}

/* --------------------------------------------------------------- imports ---- */

const IMPORT_RE = /(?:^|[\s;])(?:import|export)\s[^'"`]*?from\s*["']([^"']+)["']|(?:^|[\s;])import\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm;

/** Every module reachable from `entry`: relative files and bare packages. */
function reachableModules(entry) {
  const files = new Set();
  const packages = new Set();
  const missing = [];
  const queue = [entry];
  while (queue.length) {
    const f = queue.pop();
    if (files.has(f)) continue;
    if (!existsSync(f)) { missing.push(f); continue; }
    files.add(f);
    const src = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    for (const m of src.matchAll(IMPORT_RE)) {
      const spec = m[1] || m[2] || m[3];
      if (spec.startsWith(".")) queue.push(resolve(dirname(f), spec));
      else if (spec.startsWith("node:") || builtinModules.includes(spec.split("/")[0])) continue;
      else packages.add(spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]);
    }
  }
  return { files, packages, missing };
}

/* ---------------------------------------------------------------- engines --- */

/** Does a Node major satisfy an engines range? true / false / null (cannot tell). */
export function majorSatisfies(major, range) {
  let decided = false;
  for (const alt of String(range).split("||").map((s) => s.trim())) {
    let m;
    if ((m = alt.match(/^>=\s*v?(\d+)(?:\.\d+)?(?:\.\d+)?$/))) {
      // node:N is the newest N.x, so >=N.a.b holds for any N >= the floor's major.
      if (major >= Number(m[1])) return true;
      decided = true;
    } else if ((m = alt.match(/^\^?\s*v?(\d+)(?:\.(?:\d+|x))?(?:\.(?:\d+|x))?$/))) {
      if (major === Number(m[1])) return true;
      decided = true;
    } else if (alt === "*" || alt === "") {
      return true;
    }
  }
  return decided ? false : null;
}

/* ------------------------------------------------------------------ http ---- */

function getWithHost(port, path, method, headers) {
  return new Promise((ok, fail) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => ok({ status: res.statusCode, body }));
    });
    req.on("error", fail);
    req.end();
  });
}

/* ----------------------------------------------------------------- checks --- */

function item(id, detail) {
  return { id, detail };
}

function read(dir, rel, findings) {
  const p = join(dir, rel);
  if (!existsSync(p)) { findings.push(item("missing-file", `${rel} does not exist`)); return null; }
  return readFileSync(p, "utf8");
}

/** Env names the server reads, from its own source. */
function envNamesRead(files) {
  const names = new Set();
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/\benv\.([A-Z][A-Z0-9_]+)\b/g)) names.add(m[1]);
    for (const m of src.matchAll(/\benv\[\s*["']([A-Z][A-Z0-9_]+)["']\s*\]/g)) names.add(m[1]);
  }
  return names;
}

function listJs(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listJs(p));
    else if (/\.(m?js)$/.test(name)) out.push(p);
  }
  return out;
}

/**
 * Shell words from `text[start]` to the end of the command, the way sh reads
 * them: whitespace separates words; '…' and "…" quote; $(…) nests (with its own
 * quotes); a backslash escapes; an unquoted ; & | ) or newline, or a # that
 * starts a word, ends the command. Each word keeps `lead` — its text up to the
 * first quote or $( — so `A="x B=y"` is the assignment A and never B.
 *
 * A quote or $( still open at a newline or at the end of the text is returned
 * as `{ error }`: a launch line this cannot read is a finding, never a pass.
 */
export function shellWords(text, start = 0) {
  const words = [];
  let i = start;
  let word = null; // { lead, leadOpen }
  const finish = () => { if (word) words.push(word.lead); word = null; };
  const begin = () => { if (!word) word = { lead: "", leadOpen: true }; };
  /** Skip a $( … ) starting at text[j] === "(" ; returns the index after ")" or -1. */
  const skipSubst = (j) => {
    let depth = 0;
    for (; j < text.length; j++) {
      const c = text[j];
      if (c === "\n") return -1;
      if (c === "\\") { j++; continue; }
      if (c === "'") { const e = text.indexOf("'", j + 1); if (e < 0 || text.slice(j, e).includes("\n")) return -1; j = e; continue; }
      if (c === '"') { const e = skipDouble(j + 1); if (e < 0) return -1; j = e - 1; continue; }
      if (c === "(") depth++;
      else if (c === ")" && --depth === 0) return j + 1;
    }
    return -1;
  };
  /** From inside "…" at j, the index after the closing quote, or -1. */
  const skipDouble = (j) => {
    for (; j < text.length; j++) {
      const c = text[j];
      if (c === "\n") return -1;
      if (c === "\\") { j++; continue; }
      if (c === "$" && text[j + 1] === "(") { const e = skipSubst(j + 1); if (e < 0) return -1; j = e - 1; continue; }
      if (c === '"') return j + 1;
    }
    return -1;
  };
  while (i < text.length) {
    const c = text[i];
    if (c === "\n" || c === ";" || c === "&" || c === "|" || c === ")") break;
    if (c === " " || c === "\t" || c === "\r") { finish(); i++; continue; }
    if (c === "#" && !word) break;
    begin();
    if (c === "\\") { if (word.leadOpen) word.lead += text[i + 1] ?? ""; i += 2; continue; }
    if (c === "'") {
      const e = text.indexOf("'", i + 1);
      if (e < 0 || text.slice(i, e).includes("\n")) return { error: "a single quote is never closed on its line" };
      word.leadOpen = false; i = e + 1; continue;
    }
    if (c === '"') {
      const e = skipDouble(i + 1);
      if (e < 0) return { error: "a double quote is never closed on its line" };
      word.leadOpen = false; i = e; continue;
    }
    if (c === "$" && text[i + 1] === "(") {
      const e = skipSubst(i + 1);
      if (e < 0) return { error: "a $( is never closed on its line" };
      word.leadOpen = false; i = e; continue;
    }
    if (word.leadOpen) word.lead += c;
    i++;
  }
  finish();
  return { words };
}

/** Counts a `fly scale count` asks for: [n, …], or null when one cannot be read. */
function scaleCounts(rest) {
  const VALUE_FLAGS = new Set(["-a", "--app", "-c", "--config", "-r", "--region", "--process-group", "--max-per-region", "--vm-size", "--vm-cpus", "--vm-memory", "--from-snapshot"]);
  const tokens = (rest.match(/^[^;&|#"'`)]*/)[0]).trim().split(/\s+/).filter(Boolean);
  const counts = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.startsWith("-")) { if (VALUE_FLAGS.has(t)) k++; continue; }
    const m = t.match(/^(?:[A-Za-z0-9_-]+=)?(\d+)$/);
    if (!m) return null;
    counts.push(Number(m[1]));
  }
  return counts.length ? counts : null;
}

/**
 * The fly commands in a launch document: `fly deploy`, `fly launch` and
 * `fly scale count` lines, the names every `fly secrets set` assigns, and the
 * `fly secrets set` lines this cannot read.
 */
export function flyCommands(text) {
  const lines = text.split(/\r?\n/);
  const joined = text.replace(/\\\r?\n/g, " ");
  const secrets = new Set();
  const unreadable = [];
  for (const m of joined.matchAll(/\bfly(?:ctl)?\s+secrets\s+set\b/g)) {
    const r = shellWords(joined, m.index + m[0].length);
    const lineText = joined.slice(m.index).split("\n")[0].trim();
    if (r.error) { unreadable.push({ line: lineText, why: r.error }); continue; }
    for (const w of r.words) {
      const a = w.match(/^([A-Za-z_][A-Za-z0-9_]*)=/);
      if (a) secrets.add(a[1]);
    }
  }
  return {
    deploys: lines.filter((l) => /\bfly(ctl)?\s+deploy\b/.test(l)),
    launches: lines.filter((l) => /\bfly(ctl)?\s+launch\b/.test(l)),
    scales: lines.flatMap((l) => {
      const m = l.match(/\bfly(?:ctl)?\s+scale\s+count\b(.*)$/);
      return m ? [{ line: l, counts: scaleCounts(m[1]) }] : [];
    }),
    secrets,
    unreadable,
  };
}

/**
 * @param {{ dir?: string, deployScript?: string | null }} [opts]
 * @returns {Promise<{ findings: {id: string, detail: string}[], checked: string[], unverified: {id: string, detail: string}[] }>}
 */
export async function checkReadiness(opts = {}) {
  const dir = resolve(opts.dir || MCP_DIR);
  const deployScript = opts.deployScript === undefined
    ? resolve(dir, "..", "bin", "deploy-mcp.js")
    : opts.deployScript;
  const findings = [];
  const checked = [];
  /* Items this script cannot decide from here. Never findings (they do not
   * fail the launch) and never `checked` (they are not READY). */
  const unverified = [];

  const dockerText = read(dir, "Dockerfile", findings);
  const flyText = read(dir, "fly.toml", findings);
  const pkgText = read(dir, "package.json", findings);
  if (!dockerText || !flyText || !pkgText) return { findings, checked, unverified };

  let fly;
  try { fly = parseTomlSubset(flyText); } catch (e) {
    findings.push(item("fly-toml-parse", `fly.toml ${e.message}`));
    return { findings, checked, unverified };
  }
  const docker = parseDockerfile(dockerText);
  const pkg = JSON.parse(pkgText);
  const svc = fly.http_service || {};
  const internalPort = Number(svc.internal_port);
  const cmd = docker.cmd || [];

  /* 1. PORT — one number, five places. */
  checked.push("port");
  const portFlag = cmd.indexOf("--port") >= 0 ? Number(cmd[cmd.indexOf("--port") + 1]) : null;
  const ports = {
    "fly.toml [http_service] internal_port": internalPort,
    "Dockerfile CMD --port": portFlag ?? (docker.env.MCP_PORT ? Number(docker.env.MCP_PORT) : 8787),
    "Dockerfile EXPOSE": docker.expose[0],
    "Dockerfile ENV MCP_PORT": docker.env.MCP_PORT !== undefined ? Number(docker.env.MCP_PORT) : undefined,
    "fly.toml [env] MCP_PORT": fly.env?.MCP_PORT !== undefined ? Number(fly.env.MCP_PORT) : undefined,
  };
  for (const [where, p] of Object.entries(ports)) {
    if (p !== undefined && p !== internalPort) {
      findings.push(item("port", `${where} is ${p} but fly routes to internal_port ${internalPort} — the proxy reaches nothing`));
    }
  }

  /* 2. START COMMAND — the HTTP door, with auth, on an entry the image holds. */
  checked.push("start-command");
  const held = imagePaths(docker, findings);
  if (cmd[0] !== "node" || !cmd[1]) {
    findings.push(item("start-command", `Dockerfile CMD is not "node <entry> …": ${JSON.stringify(cmd)}`));
  }
  const entryRel = (cmd[1] || "").replace(/^\.\//, "");
  if (!cmd.includes("--http")) findings.push(item("start-command", "Dockerfile CMD lacks --http: the server speaks stdio and fly has nothing to route to"));
  if (cmd.includes("--no-oauth")) findings.push(item("start-command", "Dockerfile CMD carries --no-oauth: the listener binds 127.0.0.1 and fly cannot reach it"));
  if (entryRel && !existsSync(join(dir, entryRel))) findings.push(item("start-command", `Dockerfile CMD entry ${entryRel} does not exist`));

  /* 3. IMAGE CONTENTS — every module the entry reaches is copied in, every
   *    package it imports survives `npm ci --omit=dev`. */
  checked.push("image-contents");
  if (entryRel && existsSync(join(dir, entryRel))) {
    const { files, packages, missing } = reachableModules(join(dir, entryRel));
    for (const f of missing) findings.push(item("image-contents", `${relative(dir, f)} is imported and does not exist`));
    for (const f of files) {
      const rel = relative(dir, f).split(sep).join("/");
      if (rel.startsWith("..")) findings.push(item("image-contents", `${rel} is imported from outside mcp/ — the image build context cannot hold it`));
      else if (!held.some((h) => rel === h || rel.startsWith(`${h}/`))) findings.push(item("image-contents", `${rel} is imported and the Dockerfile never copies it`));
    }
    const deps = pkg.dependencies || {};
    for (const p of packages) {
      if (!deps[p]) findings.push(item("image-contents", `package ${p} is imported and is not in package.json dependencies — npm ci --omit=dev leaves it out`));
    }
  }

  /* 4. NODE — the image's Node satisfies every shipped package's engines. */
  checked.push("node-engines");
  const fromMatch = String(docker.from || "").match(/^node:(\d+)/);
  if (!fromMatch) findings.push(item("node-engines", `Dockerfile FROM ${docker.from} names no node:<major>`));
  else {
    const major = Number(fromMatch[1]);
    const lockPath = join(dir, "package-lock.json");
    const lock = existsSync(lockPath) ? JSON.parse(readFileSync(lockPath, "utf8")) : null;
    if (!lock) findings.push(item("node-engines", "package-lock.json is absent — npm ci in the Dockerfile fails"));
    const ranges = [["@sessiontwin/mcp", pkg.engines?.node]];
    for (const [k, v] of Object.entries(lock?.packages || {})) {
      if (k && !v.dev && v.engines?.node) ranges.push([k.replace(/^.*node_modules\//, ""), v.engines.node]);
    }
    for (const [name, range] of ranges) {
      if (!range) continue;
      const ok = majorSatisfies(major, range);
      if (ok === false) findings.push(item("node-engines", `${name} needs node ${range}; the image is node:${major}`));
      if (ok === null) findings.push(item("node-engines", `${name} declares node "${range}", which this check cannot evaluate`));
    }
  }

  /* 5–6. HOSTS AND THE HEALTH CHECK — run the app, ask it what fly will ask. */
  checked.push("fly-app-host", "health-check");
  const checks = Array.isArray(svc.checks) ? svc.checks : [];
  if (!checks.length) findings.push(item("health-check", "fly.toml [[http_service.checks]] is empty — nothing tells fly the process is serving"));
  const saved = { ...process.env };
  try {
    for (const k of ["MCP_ALLOWED_HOSTS", "MCP_PUBLIC_URL", "OAUTH_JWT_SECRET"]) delete process.env[k];
    Object.assign(process.env, fly.env || {}, {
      NODE_ENV: "production",
      MCP_PUBLIC_URL: "https://launch-check.invalid",
      OAUTH_JWT_SECRET: "launch-check-only",
    });
    const config = await import(pathToFileURL(join(dir, "src", "config.js")).href);
    const hosts = config.allowedMcpHosts();
    const flyHost = `${fly.app}.fly.dev`;
    if (!fly.app) findings.push(item("fly-app-host", "fly.toml names no app"));
    else if (!hosts.includes(flyHost)) {
      findings.push(item("fly-app-host", `fly app "${fly.app}" is reached as ${flyHost}, which allowedMcpHosts() refuses (403 Invalid Host): ${hosts.join(", ")}`));
    }

    const { createApp } = await import(pathToFileURL(join(dir, "src", "app.js")).href);
    const oauth = !cmd.includes("--no-oauth");
    const app = createApp({ oauth, requireMcpAuth: oauth });
    const listener = await new Promise((ok) => { const l = app.listen(0, "127.0.0.1", () => ok(l)); });
    try {
      const port = listener.address().port;
      for (const c of checks) {
        const path = c.path || "/";
        const method = String(c.method || "GET").toUpperCase();
        const declared = Object.entries(c.headers || {}).find(([k]) => k.toLowerCase() === "host")?.[1];
        const host = declared || UNDECLARED_FLY_CHECK_HOST(internalPort);
        const res = await getWithHost(port, path, method, { ...(c.headers || {}), Host: host });
        if (res.status === 200 && declared) {
          unverified.push(item("health-check-host", `${method} ${path} with Host ${host} (declared in fly.toml) is answered 200 here. Fly documents that [http_service.checks.headers] are "passed with the check call" (${FLY_CHECK_HEADERS_DOC}), but not that a Host entry replaces the Host its checker sends; only a community report says it does (${FLY_CHECK_HOST_COMMUNITY}). UNVERIFIED until a deployed machine's check is seen passing`));
        }
        if (res.status !== 200) {
          findings.push(item("health-check", declared
            ? `${method} ${path} with Host ${host} (declared in fly.toml) is answered ${res.status}: ${res.body.slice(0, 120)}`
            : `${method} ${path} declares no Host header; fly's checker sends one this repo cannot read (reported: the machine's private address), and with Host ${host} this app answers ${res.status}: ${res.body.slice(0, 120)}. Declare headers = { Host = "${flyHost}" }`));
        }
      }
    } finally {
      await new Promise((ok) => listener.close(ok));
    }
  } catch (e) {
    findings.push(item("health-check", `the app could not be started to answer its own health check: ${e.message}`));
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }

  /* 7. ENV — every variable the server reads is written down somewhere an
   *    operator looks; every variable a launch needs is supplied by fly. */
  checked.push("env-documented", "launch-secrets", "no-secret-in-fly-toml");
  const sources = [...listJs(join(dir, "bin")), ...listJs(join(dir, "src"))].filter((f) => !f.endsWith(`${sep}ready.mjs`));
  const docs = [join(dir, "README.md"), ...(existsSync(join(dir, "docs")) ? readdirSync(join(dir, "docs")).filter((n) => n.endsWith(".md")).map((n) => join(dir, "docs", n)) : [])]
    .filter((p) => existsSync(p))
    .map((p) => readFileSync(p, "utf8"))
    .join("\n");
  const configured = new Set([...Object.keys(docker.env), ...Object.keys(fly.env || {})]);
  for (const name of [...envNamesRead(sources)].sort()) {
    if (configured.has(name)) continue;
    if (!new RegExp(`\\b${name}\\b`).test(docs)) {
      findings.push(item("env-documented", `${name} is read by the server and appears in neither README.md nor docs/*.md`));
    }
  }

  const required = new Map();
  try {
    const config = await import(pathToFileURL(join(dir, "src", "config.js")).href);
    for (const name of Object.keys(config.PRODUCTION_REQUIRED_SETTINGS || {})) required.set(name, "the production boot guard refuses to start without it");
    const savedEnv = { ...process.env };
    try {
      for (const k of Object.keys(process.env)) if (/^MCP_SUPABASE_/.test(k)) delete process.env[k];
      for (const name of config.supabaseAuthConfig().missing) required.set(name, "/oauth/authorize answers 503 supabase_auth_not_configured without it");
    } finally {
      Object.assign(process.env, savedEnv);
    }
    if (!config.PRODUCTION_REQUIRED_SETTINGS) findings.push(item("launch-secrets", "src/config.js exports no PRODUCTION_REQUIRED_SETTINGS — the boot guard's list cannot be read"));
  } catch (e) {
    findings.push(item("launch-secrets", `src/config.js could not be read for its required settings: ${e.message}`));
  }

  const launchDocs = [["docs/SUBMISSION.md", join(dir, "docs", "SUBMISSION.md")]];
  if (deployScript) launchDocs.push([relative(dir, deployScript).split(sep).join("/"), deployScript]);
  let store = {};
  try { store = await import(pathToFileURL(join(dir, "src", "oauth", "store.js")).href); } catch { /* reported below */ }
  if (store.STORE_SCOPE === undefined) findings.push(item("single-machine", "src/oauth/store.js exports no STORE_SCOPE — whether the store survives two machines cannot be read"));
  checked.push("single-machine", "always-on");
  const processLocal = store.STORE_SCOPE === "process";
  /* ALWAYS ON (CTO decision 2026-10-03). The login store is one process's
   * memory, so an idle auto-stop of the only machine logs every user out.
   * Fly: "min_machines_running: The number of Machines to keep running, in the
   * primary region only, when auto_stop_machines is "stop" or "suspend""
   * (https://docs.fly.io/reference/configuration). So either auto-stop is off,
   * or the floor is at least one — and above one it asks for a second machine. */
  if (processLocal) {
    const autoStop = svc.auto_stop_machines;
    const stops = !(autoStop === false || autoStop === "off");
    const floor = svc.min_machines_running === undefined ? 0 : Number(svc.min_machines_running);
    if (stops && !(floor >= 1)) {
      findings.push(item("always-on", `fly.toml [http_service] auto_stop_machines = ${JSON.stringify(autoStop ?? "(unset)")} with min_machines_running = ${svc.min_machines_running ?? "(unset)"} — fly may stop the only machine when idle, and the OAuth store lives in its memory, so every signed-in client is logged out. Set min_machines_running = 1`));
    }
    if (floor > 1) {
      findings.push(item("single-machine", `fly.toml [http_service] min_machines_running = ${floor} asks fly to keep ${floor} machines running, and the OAuth store lives in one process's memory. Set it to 1`));
    }
  }
  for (const [label, p] of launchDocs) {
    if (!existsSync(p)) { findings.push(item("launch-secrets", `${label} does not exist — no launch path is written down`)); continue; }
    const { deploys, launches, scales, secrets, unreadable } = flyCommands(readFileSync(p, "utf8"));
    for (const u of unreadable) {
      findings.push(item("launch-secrets", `${label}: this check cannot read "${u.line}" (${u.why}) — so it cannot say which settings it sets`));
    }
    for (const [name, why] of required) {
      if (fly.env && name in fly.env) continue;
      if (!secrets.has(name)) findings.push(item("launch-secrets", `${label} never runs "fly secrets set ${name}=…" — ${why}`));
    }
    if (processLocal) {
      const twoMachines = "and the OAuth store lives in one process's memory — a client registered on one is invalid_client on the other";
      for (const d of deploys) {
        if (!/--ha[= ]false\b/.test(d)) {
          findings.push(item("single-machine", `${label}: "${d.trim()}" lets fly create two machines, ${twoMachines}. Add --ha=false`));
        }
      }
      /* fly launch deploys unless --no-deploy, and its --ha flag ("Create spare
       * machines that increases app availability (default true)",
       * https://docs.fly.io/flyctl/launch/) defaults to a second machine. */
      for (const l of launches) {
        if (!/--no-deploy\b/.test(l) && !/--ha[= ]false\b/.test(l)) {
          findings.push(item("single-machine", `${label}: "${l.trim()}" deploys, and with --ha defaulting to true lets fly create two machines, ${twoMachines}. Add --ha=false or --no-deploy`));
        }
      }
      for (const { line, counts } of scales) {
        if (counts === null) {
          findings.push(item("single-machine", `${label}: "${line.trim()}" — this check cannot read how many machines that fly scale count asks for, so it cannot say it is one`));
        } else if (counts.some((n) => n > 1)) {
          findings.push(item("single-machine", `${label}: "${line.trim()}" asks fly for ${Math.max(...counts)} machines, ${twoMachines}. A process-local store runs on exactly one`));
        }
      }
    }
  }
  for (const k of Object.keys(fly.env || {})) {
    if (/SECRET|TOKEN|PASSWORD|SERVICE_ROLE/.test(k)) {
      findings.push(item("no-secret-in-fly-toml", `fly.toml [env] sets ${k} in plain text — it belongs in fly secrets`));
    }
  }

  return { findings, checked, unverified };
}

async function main() {
  const dir = process.argv[2] ? resolve(process.argv[2]) : MCP_DIR;
  const { findings, checked, unverified } = await checkReadiness({ dir });
  if (!findings.length) {
    console.log(`READY — ${checked.length} items agree between Dockerfile, fly.toml, docs and code: ${checked.join(", ")}`);
    for (const u of unverified) console.log(`UNVERIFIED — ${u.id}: ${u.detail}`);
    console.log("NOT_MEASURED here: the image build, fly itself, DNS, secret values, the Supabase dashboard.");
    process.exit(0);
  }
  console.log(`NOT READY — ${findings.length} finding(s):`);
  for (const f of findings) console.log(`  [${f.id}] ${f.detail}`);
  process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

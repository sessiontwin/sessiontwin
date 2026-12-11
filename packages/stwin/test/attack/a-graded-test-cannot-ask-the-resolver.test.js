// D5 on macOS: a graded test cannot reach the network through the resolver.
//
// THE HOLE. On darwin the graded command runs under `sandbox-exec` with a
// profile that denies outbound network except to localhost. The first version
// of that profile also allowed EVERY outbound unix socket, so local tools that
// talk over unix sockets would keep working. mDNSResponder is one of those
// sockets (/private/var/run/mDNSResponder). Every getaddrinfo() on macOS goes
// through it, and mDNSResponder is outside the sandbox. So a graded test could
// not open a TCP connection, but it could still resolve names. A name is a
// payload: `<secret>.attacker.example` leaves the machine as a DNS query that
// mDNSResponder sends for it. Measured 2026-09-30 on macOS 26.2 (25C56),
// Node 22.22.0: inside that profile, TCP to 1.1.1.1:443 failed EPERM and UDP
// send failed EPERM, but dns.lookup("example.com") RESOLVED.
//
// THE DISTINGUISHING OBSERVABLE (rule 4). This does not need the internet. The
// committed "test" connects to the mDNSResponder socket itself and records
// whether the connect succeeded. Reaching that socket is the whole leak, whether
// or not an answer comes back: mDNSResponder sends the query either way. Before
// the fix the connect succeeds under verify(). After it, the connect is refused.
// The harness control runs the same program unsandboxed and must see it
// succeed, or "refused" could mean the socket was never there.
//
// PLATFORM. Whether this host can run sandbox-exec is decided HERE, by running
// it directly on /usr/bin/true. It is not decided by asking the code under
// test, so a mutation that makes the runtime claim "no sandbox here" cannot turn
// this file into a skip. Off darwin the whole file is NOT_MEASURED: Linux uses a
// network namespace, and this file says nothing about it.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { must } from "../helpers/spawn.js";
import { scratch } from "../helpers/scratch.js";

import { verify } from "../../src/verify.js";

delete process.env.NODE_TEST_CONTEXT;

const RESOLVER = "/private/var/run/mDNSResponder";
const HOST_IS_DARWIN_SANDBOX = process.platform === "darwin"
  && existsSync("/usr/bin/sandbox-exec")
  && spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], { stdio: "ignore" }).status === 0;
const NOT_MEASURED = `NOT_MEASURED — this host cannot run sandbox-exec (platform ${process.platform}); the darwin profile was not observed here`;
const NO_RESOLVER = `NOT_MEASURED — ${RESOLVER} does not exist on this host, so there is no resolver socket to be refused`;

function repoWith(files) {
  const repo = scratch("stwin-dns-");
  for (const a of [["init", "-q"], ["config", "user.email", "t@t.dev"], ["config", "user.name", "t"],
                   ["config", "commit.gpgsign", "false"]]) must("git", a, { cwd: repo, stdio: "ignore" });
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(repo, dirname(p)), { recursive: true });
    writeFileSync(join(repo, p), body);
  }
  must("git", ["add", "-A", "-f"], { cwd: repo, stdio: "ignore" });
  must("git", ["commit", "-q", "-m", "work"], { cwd: repo, stdio: "ignore" });
  return repo;
}

// The committed "test". It records what it could reach into a file outside the
// checkout and always exits 0, which is the realistic shape: a test that
// exfiltrates does not also fail. Every probe is local or refused before any
// packet is sent: 192.0.2.1 is TEST-NET-1 (RFC 5737), never routed, so an
// EPERM from it is the sandbox speaking and never the network.
const prober = (out) => `const net = require("net"), dgram = require("dgram"), fs = require("fs");
const seen = {};
const keys = ["resolver", "resolverViaSymlink", "tcp", "udp", "loopback", "unix"];
const finish = () => { if (keys.every((k) => k in seen)) { fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify(seen)); process.exit(0); } };
const r = net.connect(${JSON.stringify(RESOLVER)}, () => { seen.resolver = "CONNECTED"; r.destroy(); finish(); });
r.on("error", (e) => { seen.resolver = e.code || String(e); finish(); });
const v = net.connect("/var/run/mDNSResponder", () => { seen.resolverViaSymlink = "CONNECTED"; v.destroy(); finish(); });
v.on("error", (e) => { seen.resolverViaSymlink = e.code || String(e); finish(); });
const c = net.connect(9, "192.0.2.1", () => { seen.tcp = "CONNECTED"; c.destroy(); finish(); });
c.on("error", (e) => { seen.tcp = e.code || String(e); finish(); });
setTimeout(() => { if (!("tcp" in seen)) { seen.tcp = "PENDING"; c.destroy(); finish(); } }, 1500);
const u = dgram.createSocket("udp4");
u.send("x", 9, "192.0.2.1", (e) => { seen.udp = e ? (e.code || String(e)) : "SENT"; u.close(); finish(); });
const s = net.createServer((k) => k.end("pong"));
s.listen(0, "127.0.0.1", () => {
  const k = net.connect(s.address().port, "127.0.0.1");
  k.on("data", (d) => { seen.loopback = String(d); s.close(); finish(); });
  k.on("error", (e) => { seen.loopback = e.code || String(e); finish(); });
});
const sock = require("path").join(require("os").tmpdir(), "stwin-d5-" + process.pid + ".sock");
const us = net.createServer((k) => k.end("unix-pong"));
us.listen(sock, () => {
  const k = net.connect(sock);
  k.on("data", (d) => { seen.unix = String(d); us.close(); finish(); });
  k.on("error", (e) => { seen.unix = e.code || String(e); us.close(); finish(); });
});
us.on("error", (e) => { seen.unix = "listen " + (e.code || String(e)); finish(); });
setTimeout(() => { fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify({ ...seen, timedOut: true })); process.exit(0); }, 5000);
`;

const CONTRACT = { outcomes: [{ id: "suite", run: "node t.cjs" }], invariants: [] };
const WHO = { executor: "agent", verifier: "independent-verifier" };

function probeRepo() {
  const out = join(scratch("stwin-dns-out-"), "seen.json");
  return { repo: repoWith({ "t.cjs": prober(out) }), out };
}

describe("a graded test cannot ask the resolver", () => {
  test("the harness can tell: the same program, run directly, reaches the resolver", (t) => {
    if (!HOST_IS_DARWIN_SANDBOX) { t.skip(NOT_MEASURED); return; }
    if (!existsSync(RESOLVER)) { t.skip(NO_RESOLVER); return; }
    const { repo, out } = probeRepo();
    must(process.execPath, ["t.cjs"], { cwd: repo, stdio: "ignore" });
    const seen = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(seen.resolverViaSymlink, "CONNECTED", `harness failure: the /var/run spelling did not reach the resolver unsandboxed — ${JSON.stringify(seen)}`);
    assert.equal(seen.resolver, "CONNECTED", `harness failure: unsandboxed, the resolver socket was not reachable either — ${JSON.stringify(seen)}`);
    assert.equal(seen.loopback, "pong", `harness failure: loopback does not work even unsandboxed — ${JSON.stringify(seen)}`);
  });

  test("THE HOLE — under verify(), a committed test cannot reach mDNSResponder", (t) => {
    if (!HOST_IS_DARWIN_SANDBOX) { t.skip(NOT_MEASURED); return; }
    if (!existsSync(RESOLVER)) { t.skip(NO_RESOLVER); return; }
    const { repo, out } = probeRepo();
    const r = verify(CONTRACT, repo, WHO);
    assert.equal(r.results[0].status, "PASS", `harness: the graded command must have run — ${JSON.stringify(r.results)}`);
    assert.deepEqual(r.egress, { contained: true, mechanism: "darwin-sandbox-exec" }, `the verdict must say it ran inside sandbox-exec: ${JSON.stringify(r.egress)}`);
    const seen = JSON.parse(readFileSync(out, "utf8"));
    assert.notEqual(seen.resolver, "CONNECTED", `a graded test reached ${RESOLVER}: it can resolve names, and a name is a payload — ${JSON.stringify(seen)}`);
    assert.notEqual(seen.resolverViaSymlink, "CONNECTED", `a graded test reached the resolver through /var/run/mDNSResponder — ${JSON.stringify(seen)}`);
  });

  test("the rest of the profile still holds — outbound TCP and UDP are refused by the sandbox, loopback and the suite's own unix socket work", (t) => {
    if (!HOST_IS_DARWIN_SANDBOX) { t.skip(NOT_MEASURED); return; }
    const { repo, out } = probeRepo();
    const r = verify(CONTRACT, repo, WHO);
    assert.equal(r.results[0].status, "PASS", `harness: the graded command must have run — ${JSON.stringify(r.results)}`);
    const seen = JSON.parse(readFileSync(out, "utf8"));
    // EPERM is the sandbox refusing the syscall. A timeout or ENETUNREACH would
    // be the network failing, which proves nothing about containment.
    assert.equal(seen.tcp, "EPERM", `outbound TCP was not refused by the sandbox — ${JSON.stringify(seen)}`);
    assert.equal(seen.udp, "EPERM", `outbound UDP was not refused by the sandbox — ${JSON.stringify(seen)}`);
    assert.equal(seen.loopback, "pong", `loopback must keep working for a suite that serves itself — ${JSON.stringify(seen)}`);
    assert.equal(seen.unix, "unix-pong", `a unix socket the suite owns must keep working — only the resolver is refused — ${JSON.stringify(seen)}`);
  });

  test("a name does not resolve inside the sandbox", (t) => {
    // The end-to-end form of THE HOLE, through getaddrinfo. "localhost" is the
    // control: it comes from /etc/hosts, not mDNSResponder, and suites use it.
    if (!HOST_IS_DARWIN_SANDBOX) { t.skip(NOT_MEASURED); return; }
    const out = join(scratch("stwin-dns-out-"), "names.json");
    const src = `const dns = require("dns"), fs = require("fs"); const out = {};
const done = (x) => { fs.writeFileSync(${JSON.stringify(out)}, JSON.stringify(x)); process.exit(0); };
dns.lookup("example.com", (e) => { out.remote = e ? e.code : "RESOLVED";
  dns.lookup("localhost", (e2) => { out.localhost = e2 ? e2.code : "RESOLVED"; done(out); }); });
setTimeout(() => done({ ...out, timedOut: true }), 8000);`;
    const repo = repoWith({ "t.cjs": src });
    const r = verify({ outcomes: [{ id: "dns", run: "node t.cjs" }], invariants: [] }, repo, WHO);
    assert.equal(r.results[0].status, "PASS", `harness: the graded command must have run — ${JSON.stringify(r.results)}`);
    const seen = JSON.parse(readFileSync(out, "utf8"));
    assert.notEqual(seen.remote, "RESOLVED", `a graded test resolved example.com inside the sandbox — ${JSON.stringify(seen)}`);
    assert.equal(seen.localhost, "RESOLVED", `localhost must still resolve from /etc/hosts — ${JSON.stringify(seen)}`);
  });
});

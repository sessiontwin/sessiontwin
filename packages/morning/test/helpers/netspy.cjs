/**
 * Records every outbound network ATTEMPT this process makes, then lets it fail.
 *
 * Loaded with `--require` so it is in place before any application code runs.
 * It patches the four layers a phone-home could use — `fetch`, `http`/`https`
 * `.request`, `net.Socket.prototype.connect`, and `dns.lookup`/`resolve` — because
 * patching only `fetch` would miss a bare `https.request`, and patching only the
 * HTTP layer would miss a raw socket.
 *
 * It appends rather than truncates: a governed run spawns many processes, and a
 * spy that each new child resets would report the last one only.
 *
 * Target: process.env.NETSPY_LOG.
 */
const fs = require("node:fs");
const LOG = process.env.NETSPY_LOG;
function note(line) {
  try { fs.appendFileSync(LOG, line + "\n"); } catch { /* nothing to do about it here */ }
}

if (typeof globalThis.fetch === "function") {
  const real = globalThis.fetch;
  globalThis.fetch = function (input, init) {
    const url = String(input && input.url ? input.url : input);
    // A `data:` URI is inline bytes, not the network. A bundled dependency
    // decodes a wasm module through fetch("data:application/octet-stream;…"),
    // and counting it would make this spy cry wolf on `morning doctor`.
    // Same for `file:` and `blob:` — nothing leaves the machine.
    if (!/^(data|file|blob):/i.test(url)) note("FETCH " + url);
    return real.apply(this, arguments);
  };
}

for (const mod of ["http", "https"]) {
  const m = require("node:" + mod);
  for (const fn of ["request", "get"]) {
    const real = m[fn];
    m[fn] = function (a, b) {
      const url = typeof a === "string" ? a : (a && a.href) || (a && a.host) || "?";
      note(mod.toUpperCase() + " " + String(url));
      return real.apply(this, arguments);
    };
  }
}

const net = require("node:net");
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const o = args[0];
  const where = o && typeof o === "object" ? `${o.host || o.path || "?"}:${o.port || ""}` : String(o);
  // A unix socket is not the network. Node's own IPC and many test harnesses use
  // them, and counting them would make the spy cry wolf on every run.
  if (!(o && typeof o === "object" && o.path)) note("CONNECT " + where);
  return realConnect.apply(this, args);
};

const dns = require("node:dns");
for (const fn of ["lookup", "resolve", "resolve4", "resolve6"]) {
  if (typeof dns[fn] !== "function") continue;
  const real = dns[fn];
  dns[fn] = function (host) { note("DNS " + String(host)); return real.apply(this, arguments); };
}

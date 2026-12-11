// A throwaway HTTP server for the readback probe's tests, in its own process.
//
// It has to be its own process. `probe()` is synchronous — it blocks on
// spawnSync — so a server living in the test process could never answer the
// request the test just triggered, and every readback would time out. That
// deadlock is an artefact of testing a blocking call, not of the product: the
// runtime never probes itself.
//
// Kill your own child by pid, delete only what you created (CLAUDE.md rule 8).

import { spawn } from "node:child_process";

const SERVER = `
const { createServer } = require("node:http");
const srv = createServer((req, res) => {
  const path = req.url.split("?")[0];
  if (path === "/ok")   return void res.writeHead(200).end("ok");
  if (path === "/down") return void res.writeHead(503).end("unavailable");
  if (path === "/v")    return void res.writeHead(200).end("build v2.1.0 healthy");
  if (path === "/r")    return void res.writeHead(302, { location: "http://example.invalid/" }).end();
  if (path === "/slow") return;                       // deliberately never answers
  res.writeHead(404).end("no");
});
srv.listen(0, "127.0.0.1", () => process.stdout.write("PORT " + srv.address().port + "\\n"));
`;

/**
 * Start the fixture server. Resolves once it has reported its port, so a test
 * never races the listen(). `close()` kills it by pid and waits for the exit.
 */
export async function httpd() {
  const child = spawn(process.execPath, ["-e", SERVER], { stdio: ["ignore", "pipe", "ignore"] });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("harness failure: fixture server never reported a port")), 10_000);
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d;
      const m = buf.match(/PORT (\d+)/);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    child.on("error", (e) => { clearTimeout(timer); reject(new Error(`harness failure: ${e.message}`)); });
    child.on("exit", (c) => { clearTimeout(timer); reject(new Error(`harness failure: fixture server exited ${c}`)); });
  });
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((r) => { child.removeAllListeners("exit"); child.on("exit", r); child.kill("SIGKILL"); }),
  };
}

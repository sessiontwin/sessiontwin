/**
 * A FAILED QUESTION IS NOT A MISSING DOOR.
 *
 * Audit F18 (2026-09-29). The rail on every /os screen sends a plain question
 * to `founder_query`, which the Supabase plane serves. Its catch was bare, so
 * a 503 read refusal, the client's 60 s timeout and an expired session were
 * all told to them as "The query door is not on this control plane." — a claim
 * that the feature does not exist, made over a read that merely failed, with
 * the server's own sentence thrown away. The `status === 404` check above it
 * could never fire: `res` is the parsed body, not a response.
 *
 * `test/chat-rail-hire.test.js` pinned that sentence and that dead check by
 * source regex as the "honest 404 fallback"; those two pins are replaced by
 * this file, which DRIVES the real `send`.
 *
 * HOW THIS FILE MEASURES. ChatRail.jsx is compiled with vite's
 * transformWithOxc and rendered once through react-dom/server; the compile
 * patches two lines so the test can hold the component's own `send` and see
 * what it passes to `setMessages` (the seeding approach
 * `mission-detail-steps-read-as-narrative.test.js` uses). The client's
 * `functions.invoke` throws exactly what `supabase-os-client.js` throws for a
 * non-2xx — an Error carrying `response: { data, status }` — and the real
 * `os-api.js` / `web/api.js` path turns it into what the catch receives.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(ROOT, "package.json"));
const RAIL = join(ROOT, "src/components/os/ChatRail.jsx");

const RIVE_STUB = "data:text/javascript;base64," + Buffer.from(
  "export class Rive {} export const Alignment = {}; export const Fit = {}; export class Layout {}",
).toString("base64");

const STATE_LINE = "const [messages, setMessages] = useState([]);";
const SEND_LINE = "const send = useCallback(";

function patch(file, raw) {
  if (file !== RAIL) return null;
  assert.ok(raw.includes(STATE_LINE), "HARNESS: the messages state line moved");
  assert.ok(raw.includes(SEND_LINE), "HARNESS: the send callback moved");
  return raw
    .replace(STATE_LINE, "const [messages] = useState([]); const setMessages = globalThis.__RAIL__.setMessages;")
    .replace(SEND_LINE, "const send = globalThis.__RAIL__.send = useCallback(");
}

async function compile(file, seen = new Map()) {
  if (seen.has(file)) return seen.get(file);
  const { transformWithOxc } = await import("vite");
  const raw = readFileSync(file, "utf8");
  const out = await transformWithOxc(patch(file, raw) ?? raw, file.split("/").pop(), {
    jsx: { runtime: "automatic" },
  });
  const dir = dirname(file);
  const map = {};
  for (const [, spec] of out.code.matchAll(/from\s+"([^"]+)"/g)) {
    if (spec in map) continue;
    if (spec.startsWith(".")) {
      const abs = join(dir, spec);
      // eslint-disable-next-line no-await-in-loop
      map[spec] = abs.endsWith(".jsx") ? await compile(abs, seen) : pathToFileURL(abs).href;
    } else if (spec === "@rive-app/canvas") {
      map[spec] = RIVE_STUB;
    } else {
      map[spec] = pathToFileURL(require.resolve(spec)).href;
    }
  }
  const code = out.code.replace(/from\s+"([^"]+)"/g, (_w, spec) => `from "${map[spec]}"`);
  const url = "data:text/javascript;base64," + Buffer.from(code).toString("base64");
  seen.set(file, url);
  return url;
}

/** Render the rail once with `invoke`, send one question, return what it said last. */
async function ask(question, invoke) {
  let messages = [];
  globalThis.__RAIL__ = {
    setMessages: (f) => { messages = typeof f === "function" ? f(messages) : f; },
    send: null,
  };
  const mod = await import(await compile(RAIL));
  const { createElement } = require("react");
  const { renderToStaticMarkup } = require("react-dom/server");
  renderToStaticMarkup(createElement(mod.default, {
    client: { platform: "supabase", functions: { invoke } },
    workspaceId: "ws-1",
    snapshot: null,
  }));
  assert.equal(typeof globalThis.__RAIL__.send, "function", "HARNESS: send was not captured");
  await globalThis.__RAIL__.send(question);
  return messages[messages.length - 1];
}

/** What supabase-os-client.js throws for a non-2xx. */
function planeError(status, body) {
  const err = new Error(body?.error || `Supabase workspace failed (${status})`);
  err.response = { data: body, status };
  return err;
}

const Q = "Who shipped the billing fix last week";
const NO_DOOR = /not on this control plane/;

describe("the rail tells a failed question as a failure, and keeps the server's reason", () => {
  it("a 503 read refusal is shown in the server's words, not as a missing door", async () => {
    const sentence = "The company could not be read just now — try again in a moment";
    const last = await ask(Q, async () => { throw planeError(503, { error: sentence, reason: "read_failed" }); });
    assert.doesNotMatch(last.text, NO_DOOR, `a transient 503 was shown as: ${JSON.stringify(last)}`);
    assert.match(last.text, /could not be read just now/);
  });

  it("a timeout is shown as a failure that changed nothing", async () => {
    const last = await ask(Q, async () => { throw new Error("workspace did not answer within 60s"); });
    assert.doesNotMatch(last.text, NO_DOOR, `a timeout was shown as: ${JSON.stringify(last)}`);
    assert.match(last.text, /did not answer within 60s/);
  });

  it("an error with no words still says it failed and that nothing changed", async () => {
    const last = await ask(Q, async () => { throw new Error(""); });
    assert.doesNotMatch(last.text, NO_DOOR);
    assert.match(last.text, /nothing was changed/i);
  });

  it("only a plane that answers `unknown action` is told the door is missing", async () => {
    const last = await ask(Q, async () => { throw planeError(400, { error: "unknown action: founder_query" }); });
    assert.match(last.text, NO_DOOR);
  });

  it("an answer still renders as the answer", async () => {
    const last = await ask(Q, async () => ({ data: { answer: "Sarah shipped it on Tuesday.", citations: [] } }));
    assert.equal(last.text, "Sarah shipped it on Tuesday.");
  });
});

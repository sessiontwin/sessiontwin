/**
 * THE HONEST SENTENCE ONLY SURVIVED THE FIRST VISIT.
 *
 * `EmployeeChatView` already refuses to synthesise a greeting for a
 * conversation whose fetch threw — `test/nothing-invents-what-it-did-not-load.test.js`
 * pins that, and the catch says why in full. But the thread-loading effect
 * marked the key loaded BEFORE the fetch and never unmarked it on failure:
 *
 *     if (loadedRef.current.has(selectedKey)) return;   // ← the only affordance
 *     loadedRef.current.add(selectedKey);               // ← before the fetch
 *
 * so the second visit to that person early-returned. No refetch, no error —
 * and `threadError` is a single boolean that the visit in between had already
 * reset. Measured (audit, live SPA; reproduced here against the real effect
 * source): Sarah → Blake → Sarah gave
 *
 *     Sarah #1  the honest "could not be loaded" banner
 *     Blake     Blake's thread
 *     Sarah #2  nothing at all — no banner, no opener, no history
 *
 * which is exactly the fiction the catch was written to prevent, arrived at
 * from the other side. If the user then types, `append` writes their instruction into
 * a conversation whose real history is invisible to them.
 *
 * ── HOW THIS FILE TESTS IT ───────────────────────────────────────────────────
 *
 * No jsdom in this repo, so the effect cannot be mounted. This file slices the
 * ACTUAL `useEffect(...)` block out of `EmployeeChatView.jsx` — paren-balanced
 * from the `useEffect(` that encloses the `loadedRef` line, never by a
 * character count — and runs it against stubs, rebuilding the closure once per
 * selection (which is what a re-render does) and calling the cleanup between
 * selections (which is what React does).
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED:
 *   · delete `loadedRef.current.delete(selectedKey);` from the catch
 *     (measured: turns the two tests below red)
 *   · drop the `loadedRef.current.add(selectedKey)` guard entirely (every
 *     revisit would refetch a thread that is already loaded)
 *
 * NO LONGER A MUTATION — CORRECTED 2026-09-06, MEASURED, NOT ASSUMED:
 *   · "move that delete below the `if (cancelled) return;`" used to belong on
 *     the list above. It does not any more, and the file stays GREEN under it.
 *     The effect's cleanup now releases a key whose read was still in flight
 *     (see the block at the bottom of this file), so a failure the user had already
 *     navigated away from is released BEFORE the catch runs at all, and where
 *     the catch's delete sits no longer decides whether it is retryable. The
 *     catch's delete is still load-bearing for a failure that lands while the user
 *     is still on the person, which is what the first bullet pins.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CHAT = readFileSync(join(ROOT, "src/components/os/views/EmployeeChatView.jsx"), "utf8");

/** The `useEffect(...)` block containing `anchor`, without its dependency array. */
function effectSourceAround(src, anchor) {
  const at = src.indexOf(anchor);
  assert.ok(at > -1, `HARNESS: anchor not found: ${anchor}`);
  const start = src.lastIndexOf("useEffect(", at);
  assert.ok(start > -1, "HARNESS: no enclosing useEffect");
  let i = start + "useEffect".length;
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  assert.ok(i < src.length, "HARNESS: unbalanced parens reading the thread-load effect");
  const inner = src.slice(start + "useEffect(".length, i);
  const depsAt = inner.lastIndexOf("[");
  assert.ok(depsAt > -1, "HARNESS: no dependency array on the thread-load effect");
  return inner.slice(0, inner.lastIndexOf(",", depsAt)).trim();
}

const EFFECT_SOURCE = effectSourceAround(CHAT, "if (loadedRef.current.has(selectedKey)) return;");

const NAMES = [
  "selectedKey", "selected", "client", "workspaceId", "loadedRef",
  "setThreadError", "setLoadingThread", "setThreads", "openerFor", "fetchEmployeeChat",
];
// eslint-disable-next-line no-new-func
const makeEffect = new Function(...NAMES, `return (${EFFECT_SOURCE});`);

const settle = () => new Promise((resolve) => { setTimeout(resolve, 5); });

/** The thread-load effect, driven the way React would drive it. */
function harness({ respond }) {
  const state = { threadError: false, loadingThread: false, threads: {}, fetches: [] };
  const shared = {
    client: {},
    workspaceId: "ws-1",
    loadedRef: { current: new Set() },
    setThreadError: (v) => { state.threadError = v; },
    setLoadingThread: (v) => { state.loadingThread = v; },
    setThreads: (next) => {
      state.threads = typeof next === "function" ? next(state.threads) : next;
    },
    openerFor: (agent) => `${agent?.name || "this employee"} — opener`,
    fetchEmployeeChat: async (_c, _ws, key) => {
      state.fetches.push(key);
      return respond(key);
    },
  };

  const mount = (key, name) => makeEffect(
    key,
    { name, agent_id: key },
    shared.client,
    shared.workspaceId,
    shared.loadedRef,
    shared.setThreadError,
    shared.setLoadingThread,
    shared.setThreads,
    shared.openerFor,
    shared.fetchEmployeeChat,
  )();

  return {
    state,
    /** Select a person, let the fetch settle, return React's cleanup. */
    async select(key, name) {
      const cleanup = mount(key, name);
      await settle();
      return typeof cleanup === "function" ? cleanup : () => {};
    },
    /** Select a person and unmount BEFORE the response lands. */
    selectAndLeave(key, name) {
      const cleanup = mount(key, name);
      if (typeof cleanup === "function") cleanup();
    },
    /** Exactly the render condition in EmployeeChatView. */
    screen(key) {
      const messages = state.threads[key] || [];
      return { messages: messages.length, banner: Boolean(state.threadError && !messages.length) };
    },
  };
}

const failsForSarah = (key) => {
  if (/sarah/.test(key)) throw new Error("network");
  return { messages: [{ role: "employee", text: `${key} history`, cite: "Chat" }] };
};

describe("PREMISE — the render condition and the only retry affordance", () => {
  it("the honest banner is shown only when the flag is set and the thread is empty", () => {
    assert.match(CHAT, /\{threadError && !messages\.length \? \(/);
    assert.match(CHAT, /could not be loaded\. It has not been lost/);
  });

  it("re-selecting a person is the only thing that can re-run the load", () => {
    assert.ok(
      CHAT.includes("if (loadedRef.current.has(selectedKey)) return;"),
      "HARNESS: the loaded-set early return is gone — re-read this file's premise",
    );
  });

  it("the flag really is one boolean for the whole roster, so it cannot carry the error alone", () => {
    assert.match(CHAT, /const \[threadError, setThreadError\] = useState\(false\);/);
  });
});

describe("a thread whose load failed is fetched again when the user comes back", () => {
  it("THE DEFECT: Sarah → Blake → Sarah does not end on a silent empty conversation", async () => {
    const h = harness({ respond: failsForSarah });

    (await h.select("ag-sarah", "Sarah"))();
    assert.deepEqual(h.screen("ag-sarah"), { messages: 0, banner: true },
      "the first visit must say the conversation could not be loaded");

    (await h.select("ag-blake", "Blake"))();
    assert.equal(h.screen("ag-blake").messages, 1, "HARNESS: Blake's thread did not load");

    (await h.select("ag-sarah", "Sarah"))();
    assert.deepEqual(h.screen("ag-sarah"), { messages: 0, banner: true },
      "an empty conversation with no error: the user cannot tell a failed read from a person "
      + "the user has never spoken to, and anything the user types now lands on top of history the user cannot see");
    assert.deepEqual(h.state.fetches, ["ag-sarah", "ag-blake", "ag-sarah"],
      "the second visit did not refetch — the thread was unrecoverable for the life of the view");
  });

  it("a failure the user navigated away from before it landed is still retryable", async () => {
    const h = harness({ respond: failsForSarah });
    h.selectAndLeave("ag-sarah", "Sarah");
    await settle();
    (await h.select("ag-sarah", "Sarah"))();
    assert.deepEqual(h.state.fetches, ["ag-sarah", "ag-sarah"],
      "a cancelled failure was never unmarked, so coming back never retried it");
    assert.equal(h.screen("ag-sarah").banner, true);
  });

  it("a thread that LOADED is not refetched on every revisit", async () => {
    const h = harness({ respond: (key) => ({ messages: [{ role: "employee", text: `${key} history` }] }) });
    (await h.select("ag-blake", "Blake"))();
    (await h.select("ag-sarah", "Sarah"))();
    (await h.select("ag-blake", "Blake"))();
    assert.deepEqual(h.state.fetches, ["ag-blake", "ag-sarah"],
      "the loaded-set must still stop a successful thread from refetching on every click");
  });

  it("a fetch that succeeded and returned nothing still gets its honest opener, not the banner", async () => {
    const h = harness({ respond: () => ({ messages: [] }) });
    (await h.select("ag-new", "Nadia"))();
    assert.equal(h.state.threads["ag-new"]?.[0]?.cite, "Chat · opener");
    assert.equal(h.state.threadError, false, "a successful empty read is not a failed one");
  });
});

/**
 * ── THE SAME HOLE FROM THE SUCCESS SIDE ──────────────────────────────────────
 *
 * The catch releases the key. The SUCCESS path did not: it early-returns on
 * `cancelled` while `loadedRef` still holds the key, so a read the user navigated
 * away from mid-flight left the thread marked loaded forever. Coming back
 * early-returned at `loadedRef.current.has(selectedKey)` — no fetch, no error,
 * no banner. Measured against the real effect:
 *
 *     fetches            ["ag-sarah", "ag-blake"]
 *     Sarah's screen     {"messages": 0, "banner": false}
 *     threadError        false
 *
 * An existing conversation rendered as a person the user has never messaged, for the
 * life of the mounted view. React 18 StrictMode's double mount in dev is the
 * same shape, and so is any read slower than the dwell on the next person.
 *
 * MUTATIONS THAT MUST TURN THIS BLOCK RED:
 *   · drop the `if (!settled) loadedRef.current.delete(selectedKey);` release
 *     from the effect's cleanup (measured: both tests below go red)
 *
 * AND ONE THAT DOES NOT, SO IT IS NOT CLAIMED:
 *   · moving `settled = true` above the success path's `if (cancelled) return;`
 *     leaves this block GREEN, and measurement says that is right rather than a
 *     gap: `cancelled` is only ever set by the cleanup, so by the time either
 *     ordering is reached the cleanup has already read `settled` and made its
 *     decision. The two orderings cannot differ. It is written below the check
 *     because that is where it is TRUE, not because a test can tell.
 */
describe("a read the user navigated away from mid-flight is not a loaded thread", () => {
  const rest = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  const body = (key) => ({ messages: [{ role: "employee", text: `${key} history`, cite: "Chat" }] });

  /** Sarah's read is slower than the dwell on Blake. Everyone else answers at once. */
  const slowSarah = (key) => (/sarah/.test(key)
    ? new Promise((resolve) => { setTimeout(() => resolve(body(key)), 60); })
    : body(key));

  /** Sarah's read FAILS, and late — after the user is already reading Blake. */
  const slowFailSarah = (key) => (/sarah/.test(key)
    ? new Promise((_resolve, reject) => { setTimeout(() => reject(new Error("network")), 60); })
    : body(key));

  it("THE DEFECT: Sarah → Blake → Sarah, Sarah's read still in flight, is not an empty conversation", async () => {
    const h = harness({ respond: slowSarah });

    // The user opens Sarah and moves on before the read lands.
    (await h.select("ag-sarah", "Sarah"))();
    // Blake answers at once.
    (await h.select("ag-blake", "Blake"))();
    assert.equal(h.screen("ag-blake").messages, 1, "HARNESS: Blake's thread did not load");

    // Back to Sarah. Their real conversation must arrive.
    const leaveSarah = await h.select("ag-sarah", "Sarah");
    await rest(140);
    leaveSarah();

    assert.deepEqual(h.state.fetches, ["ag-sarah", "ag-blake", "ag-sarah"],
      "the abandoned read left the key marked loaded, so coming back never fetched again");
    assert.deepEqual(h.screen("ag-sarah"), { messages: 1, banner: false },
      "their real conversation rendered empty with no banner — indistinguishable from someone "
      + "the user has never messaged, and their next message lands on top of history the user cannot see");
  });

  it("the cancellation guard is preserved: a late read does not land on the person the user is now reading", async () => {
    const h = harness({ respond: slowFailSarah });
    (await h.select("ag-sarah", "Sarah"))();
    const onBlake = await h.select("ag-blake", "Blake");
    await rest(140);
    assert.equal(h.state.threadError, false,
      "a dead read for one person must not raise the banner over another person's thread");
    assert.deepEqual(h.screen("ag-blake"), { messages: 1, banner: false });
    onBlake();
  });
});

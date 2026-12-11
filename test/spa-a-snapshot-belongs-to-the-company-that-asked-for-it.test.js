/**
 * A SNAPSHOT THAT ARRIVES LATE IS NOT NEWS, AND ONE THAT NAMES ANOTHER COMPANY
 * IS NOT THEIRS.
 *
 * `OS.runtime.jsx`'s `load()` is called from three places that never cancel
 * each other: the 15s/60s poll, `switchWorkspace`, and every mutation handler
 * (approve, hire, start, close...). Two or more snapshot requests are
 * routinely in flight, and `setSnapshot(data)` used to be unconditional — so
 * the LAST TO RESOLVE won, whichever was issued first. Two ways that shows the
 * founder something untrue:
 *
 *   · across a company switch — a slow request for the company the user just left
 *     lands under the new company's header. Measured live by the audit:
 *     "Brightwell" in the header, Ashgrove's empty Needs You in the body, and a
 *     real pending approval silently absent from the queue.
 *   · within one company — a poll issued before an approve round-trip lands
 *     after it, and the decision the user just answered reappears as pending.
 *
 * §38: a screen must not present one company's measurements as another's, and
 * must not roll a measured state backwards without saying so.
 *
 * ── TWO DEFECTS THIS FILE WAS BLIND TO UNTIL 2026-09-06 ──────────────────────
 *
 * 1. THE FAILED REQUEST THAT CLAIMED THE HIGH-WATER MARK. The catch branch set
 *    `appliedSeqRef.current = seq` beside the success branch, so a request that
 *    returned NO SNAPSHOT still claimed "a newer snapshot is already applied".
 *    The approve reload (slow, succeeded) was therefore thrown away because the
 *    quiet poll issued after it failed fast — the exact outcome the ordering
 *    mechanism exists to prevent. Nothing here caught it because every test
 *    below ordered the FAST response as the newer one.
 *
 * 2. THE IDENTITY CHECK THAT NEVER LOOKED AT THE ANSWER. `isCurrent` compares
 *    `wsId`, the argument `load` was CALLED with — a request-ordering check
 *    wearing an identity check's name. Nothing here could see it because this
 *    harness FABRICATED the response's company from the request's: the stub
 *    resolved `{ workspace: wsId, ...body }`, so request and answer could not
 *    disagree however wrong the product was. A stub that cannot express the
 *    defect is not a weak test, it is no test. `plan.serves` is the fix: a plan
 *    may now answer for a company nobody asked about.
 *
 * ── WHY THIS FILE EXECUTES THE REAL FUNCTION ─────────────────────────────────
 *
 * There is no jsdom or React test harness in this repo, so `OS.runtime.jsx`
 * cannot be rendered. But `load` is a plain async function that touches only
 * setters and refs, so this file reads its ACTUAL SOURCE TEXT off disk — sliced
 * to its own `useCallback(...)` block by paren balancing, never by a character
 * count — and runs it against stubs standing in for the component's state. A
 * guard that only grepped for the word "seq" would pass on a comment; this one
 * fails if the ordering is wrong, however it is spelled. Every guard under test
 * lives INSIDE that slice, including the response-identity check, so a stub
 * here cannot stand in for one of them.
 *
 * MUTATIONS THAT MUST TURN THIS FILE RED:
 *   · delete the `seq === loadSeqRef.current` half of `isCurrent`
 *   · delete the `wsId === workspaceIdRef.current` half of `isCurrent`
 *   · make that `wsId` comparison vacuously true
 *   · drop `workspaceIdRef.current = id;` from `switchWorkspace`
 *   · let the catch path bypass `isCurrent`
 *   · put `appliedSeqRef.current = seq` back in the catch path
 *   · drop the response-vs-request company comparison, or make it vacuous
 *   · accept a load while no company is selected
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUNTIME = readFileSync(join(ROOT, "src/pages/OS.runtime.jsx"), "utf8");

/**
 * The text of a `const <name> = useCallback(<fn>, [deps])`, without the deps.
 * Paren-balanced from the `useCallback(` that opens it, so the slice is bounded
 * by the block it is about rather than by a magic length.
 */
function callbackSource(src, name) {
  const marker = `const ${name} = useCallback(`;
  const at = src.indexOf(marker);
  assert.ok(at > -1, `HARNESS: \`${marker}\` not found — has ${name} been renamed?`);
  let i = at + marker.length - 1;
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === "(") depth += 1;
    else if (src[i] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  assert.ok(i < src.length, `HARNESS: unbalanced parens reading ${name}`);
  const inner = src.slice(at + marker.length, i);
  const depsAt = inner.lastIndexOf("[");
  assert.ok(depsAt > -1, `HARNESS: no dependency array on ${name}`);
  return inner.slice(0, inner.lastIndexOf(",", depsAt)).trim();
}

/**
 * A live `load`, wired to observable stand-ins for the component's state.
 *
 * `plans` is consumed IN CALL ORDER, not keyed by workspace: two requests for
 * the SAME company with different latencies is precisely the case only a
 * sequence number can decide, and a per-workspace stub could not express it.
 *
 * A plan is `{ ms, body?, throws?, serves?, shape? }`:
 *   · `serves`  — the company the SERVER answers for. Defaults to the one that
 *                 was asked for, because that is the ordinary case; naming it
 *                 differently is how a mis-scoped edge reply or a cross-tenant
 *                 cache hit is expressed. This is the field the old stub did
 *                 not have, and its absence is why defect 2 lived here.
 *   · `shape`   — how the reply carries that id, mirroring the wire:
 *                 "full" (default) is `workspace_id` + `workspace:{id}`, which
 *                 is what `supabase/functions/workspace/index.ts` returns for
 *                 `action:"os"`; "nested" drops `workspace_id`; "anonymous"
 *                 carries neither, which is what the local dev client's
 *                 fixtures do.
 */
function harness(plans) {
  const state = {
    snapshot: null,
    loading: true,
    loadErr: "",
    staleErr: "",
    fetches: [],
  };
  const queue = [...plans];
  const scope = {
    setSnapshot: (v) => { state.snapshot = v; },
    setLoading: (v) => { state.loading = v; },
    setLoadErr: (v) => { state.loadErr = v; },
    setStaleErr: (v) => { state.staleErr = v; },
    snapshotRef: { current: null },
    workspaceIdRef: { current: "" },
    loadSeqRef: { current: 0 },
    appliedSeqRef: { current: 0 },
    spokeSeqRef: { current: 0 },
    loadingSeqRef: { current: 0 },
    fetchOSSnapshot: (_c, wsId) => new Promise((resolve, reject) => {
      state.fetches.push(wsId);
      const plan = queue.shift();
      assert.ok(plan, `HARNESS: an unplanned ${wsId} request was issued`);
      const served = "serves" in plan ? plan.serves : wsId;
      const shape = plan.shape || "full";
      const identity = shape === "anonymous"
        ? {}
        : {
          ...(shape === "full" ? { workspace_id: served } : {}),
          workspace: { id: served, name: `Company ${served}`, plan: "founder" },
        };
      setTimeout(
        () => (plan.throws
          ? reject(new Error(plan.throws))
          : resolve({ ok: true, ...identity, ...plan.body })),
        plan.ms,
      );
    }),
  };
  // eslint-disable-next-line no-new-func
  const make = new Function(
    ...Object.keys(scope),
    `return (${callbackSource(RUNTIME, "load")});`,
  );
  return { state, scope, load: make(...Object.values(scope)) };
}

describe("PREMISE — load() really is called from several uncancelled places", () => {
  it("a bare interval polls it while the company is running", () => {
    assert.match(RUNTIME, /setInterval\(\(\) => load\(client, workspaceId, \{ quiet: true \}\), ms\)/);
  });

  it("switchWorkspace calls it too, so a switch overlaps a poll", () => {
    const at = RUNTIME.indexOf("const switchWorkspace = async (id) => {");
    assert.ok(at > -1, "HARNESS: switchWorkspace not found");
    const body = RUNTIME.slice(at, RUNTIME.indexOf("\n  };", at));
    assert.match(body, /await load\(client, id\)/);
  });
});

describe("the rendered snapshot is the one the selected company asked for", () => {
  it("THE DEFECT: a slow response for the company the user left does not land under the new header", async () => {
    const { state, scope, load } = harness([
      { ms: 1, body: { decisions: ["Enable production checkout?"] } },  // ws-brightwell
      { ms: 40, body: { decisions: [] } },                              // ws-ashgrove, slow
      { ms: 1, body: { decisions: ["Enable production checkout?"] } },  // ws-brightwell again
    ]);

    // Brightwell -> Ashgrove -> Brightwell, faster than the slowest response.
    scope.workspaceIdRef.current = "ws-brightwell";
    const a = load(null, "ws-brightwell");
    scope.workspaceIdRef.current = "ws-ashgrove";
    const b = load(null, "ws-ashgrove");
    scope.workspaceIdRef.current = "ws-brightwell";
    const c = load(null, "ws-brightwell");
    await Promise.all([a, b, c]);

    assert.deepEqual(state.fetches, ["ws-brightwell", "ws-ashgrove", "ws-brightwell"],
      "HARNESS: the three requests were not all issued");
    assert.equal(state.snapshot?.workspace_id, "ws-brightwell",
      "the header names ws-brightwell and the body came from another company");
    assert.deepEqual(state.snapshot?.decisions, ["Enable production checkout?"],
      "a real pending approval went missing from Needs You");
  });

  it("a straggler poll for the company the user LEFT is dropped even though it was issued last", async () => {
    /* The interval closes over the OLD workspaceId. Its cleanup runs on the
     * next render, so one tick can fire after switchWorkspace has already
     * issued the load for the new company — making the WRONG company's request
     * the newest one. A sequence number alone would then render it. */
    const { state, scope, load } = harness([
      { ms: 30, body: { name: "Ashgrove" } },   // switchWorkspace -> ws-b, slow
      { ms: 1, body: { name: "Brightwell" } },    // straggler tick -> ws-a, fast, issued LAST
    ]);
    scope.workspaceIdRef.current = "ws-b";
    const wanted = load(null, "ws-b");
    const straggler = load(null, "ws-a", { quiet: true });
    await Promise.all([wanted, straggler]);
    assert.equal(state.snapshot?.workspace_id, "ws-b",
      "the company the user left rendered under the company the user chose");
    assert.equal(state.snapshot?.name, "Ashgrove");
    assert.equal(state.loading, false,
      "the good snapshot must also take the skeleton down — dropping both would strand them on it");
  });

  it("a poll issued earlier cannot overwrite a newer snapshot for the SAME company", async () => {
    const { state, scope, load } = harness([
      { ms: 30, body: { generation: "poll (older)" } },
      { ms: 1, body: { generation: "after approve (newer)" } },
    ]);
    scope.workspaceIdRef.current = "ws-1";
    const poll = load(null, "ws-1", { quiet: true });
    // The approve handler reloads while the poll is still out. SAME workspace,
    // so the workspace check cannot separate these — only the sequence can.
    const afterApprove = load(null, "ws-1");
    await Promise.all([poll, afterApprove]);
    assert.equal(state.snapshot?.generation, "after approve (newer)",
      "the answered decision reappeared: a stale poll overwrote the post-approve snapshot");
  });

  it("a late FAILURE cannot post an error over a newer successful snapshot", async () => {
    const { state, scope, load } = harness([
      { ms: 30, throws: "network died" },
      { ms: 1, body: { ok: true } },
    ]);
    // Same workspace again: a superseded request must not speak at all.
    scope.workspaceIdRef.current = "ws-1";
    const failing = load(null, "ws-1");
    const good = load(null, "ws-1");
    await Promise.all([failing, good]);
    assert.equal(state.snapshot?.ok, true);
    assert.equal(state.loadErr, "", "a superseded request wrote its error over a good screen");
    assert.equal(state.staleErr, "");
  });

  it("an ordinary single load still renders and still clears the skeleton", async () => {
    const { state, scope, load } = harness([{ ms: 1, body: { team: [] } }]);
    scope.workspaceIdRef.current = "ws-1";
    const data = await load(null, "ws-1");
    assert.equal(data?.workspace_id, "ws-1", "the caller still gets its snapshot back");
    assert.equal(state.snapshot?.workspace_id, "ws-1");
    assert.equal(state.loading, false, "the skeleton must still come down on the happy path");
  });

  it("an ordinary single failure still reaches the founder", async () => {
    const { state, scope, load } = harness([{ ms: 1, throws: "Edge 500" }]);
    scope.workspaceIdRef.current = "ws-1";
    await load(null, "ws-1");
    assert.equal(state.loadErr, "Edge 500", "a current failure must still be shown, not swallowed");
    assert.equal(state.loading, false);
  });

  it("a quiet poll failure over an existing snapshot is still the stale banner, not a blank screen", async () => {
    const { state, scope, load } = harness([{ ms: 1, throws: "poll timed out" }]);
    scope.workspaceIdRef.current = "ws-1";
    scope.snapshotRef.current = { workspace_id: "ws-1" };
    await load(null, "ws-1", { quiet: true });
    assert.equal(state.staleErr, "poll timed out");
    assert.equal(state.loadErr, "");
  });
});

describe("DEFECT 1 — a request that failed has no snapshot, so it may not claim one", () => {
  it("THE DEFECT: the reload after an approve survives a poll that failed after it", async () => {
    /* The measured sequence. `handleApprove` awaits `load(client, workspaceId)`
     * — seq N, a full round trip. While it is out, the 15s quiet poll fires as
     * seq N+1 and dies fast on a 503. The catch branch claimed the applied mark
     * for N+1, so N's SUCCESSFUL post-approve snapshot was dropped on arrival:
     * the decision the user had just answered sat in Needs You under "Showing cached
     * data", which is the one thing this whole mechanism exists to prevent. */
    const { state, scope, load } = harness([
      { ms: 40, body: { decisions: [] } },   // the approve reload: slow, SUCCEEDS
      { ms: 1, throws: "poll 503" },         // the poll issued after it: fast, FAILS
    ]);
    scope.workspaceIdRef.current = "ws-1";
    scope.snapshotRef.current = {
      workspace_id: "ws-1",
      decisions: ["Approve the refund for order 8812?"],
    };
    const afterApprove = load(null, "ws-1");
    const poll = load(null, "ws-1", { quiet: true });
    await Promise.all([afterApprove, poll]);

    assert.deepEqual(state.fetches, ["ws-1", "ws-1"], "HARNESS: both requests were not issued");
    assert.ok(state.snapshot,
      "the post-approve snapshot was discarded because a LATER request FAILED — "
      + "the answered decision is still sitting in Needs You");
    assert.deepEqual(state.snapshot.decisions, [],
      "the applied snapshot is not the one that came back from the approve reload");
    assert.equal(state.staleErr, "",
      "'Showing cached data' over data that was just fetched successfully is a fiction");
  });

  it("REGRESSION — an older failure still cannot overwrite a newer failure's message", async () => {
    /* Deleting the applied-mark assignment from the catch path without putting
     * an error-ordering mark in its place would regress this: two failures in
     * flight, the newer resolving first, and the older one's stale message
     * landing on top of it. */
    const { state, scope, load } = harness([
      { ms: 30, throws: "older 500" },
      { ms: 1, throws: "newer 503" },
    ]);
    scope.workspaceIdRef.current = "ws-1";
    await Promise.all([load(null, "ws-1"), load(null, "ws-1")]);
    assert.equal(state.loadErr, "newer 503",
      "a superseded failure spoke over the newest one the founder actually has");
  });

  it("REGRESSION — a failure still does not roll a successful snapshot backwards", async () => {
    const { state, scope, load } = harness([
      { ms: 1, body: { generation: "good" } },
      { ms: 20, throws: "later 503" },
    ]);
    scope.workspaceIdRef.current = "ws-1";
    scope.snapshotRef.current = { workspace_id: "ws-1" };
    await load(null, "ws-1");
    await load(null, "ws-1", { quiet: true });
    assert.equal(state.snapshot?.generation, "good",
      "the snapshot on screen must survive a later poll failure");
    assert.equal(state.staleErr, "later 503",
      "and the failure must still be reported — silence about it is the other §38 lie");
  });
});

describe("DEFECT 2 — the company the SERVER answered for is the one that is checked", () => {
  it("THE DEFECT: a reply carrying another company's id is refused, not rendered", async () => {
    /* Every table is RLS deny-all, so the edge function is the whole tenant
     * boundary. A mis-scoped query or a shared cache hit puts ws-ashgrove's rows
     * on the wire in answer to a ws-brightwell request, and `isCurrent` — which
     * only ever compared the argument `load` was CALLED with — waved it
     * through under the Brightwell header. */
    const { state, scope, load } = harness([
      { ms: 1, serves: "ws-ashgrove", body: { name: "Ashgrove", headcount: 9 } },
    ]);
    scope.workspaceIdRef.current = "ws-brightwell";
    const data = await load(null, "ws-brightwell");

    assert.equal(state.snapshot, null,
      "ws-ashgrove's snapshot rendered in answer to a ws-brightwell request");
    assert.equal(data, null,
      "and it was handed back to the caller, which reloads after every mutation");
    assert.match(state.loadErr, /ws-brightwell/,
      "the refusal must name the company that was asked for");
    assert.match(state.loadErr, /ws-ashgrove/,
      "and the company that answered — a blank screen explains nothing");
    assert.equal(state.loading, false,
      "a refusal must take the skeleton down, not spin over a decision it will not show");
  });

  it("the check reads the nested workspace row too, not only the flat id", async () => {
    // `workspace: { id }` is the second thing the edge sends. If `workspace_id`
    // is ever dropped from that payload the boundary must not drop with it.
    const { state, scope, load } = harness([
      { ms: 1, serves: "ws-ashgrove", shape: "nested", body: { name: "Ashgrove" } },
    ]);
    scope.workspaceIdRef.current = "ws-brightwell";
    await load(null, "ws-brightwell");
    assert.equal(state.snapshot, null, "a mis-scoped reply passed because it omitted workspace_id");
    assert.match(state.loadErr, /ws-ashgrove/);
  });

  it("an agreeing reply is still applied — the check refuses mismatches, not answers", async () => {
    const { state, scope, load } = harness([
      { ms: 1, serves: "ws-brightwell", body: { headcount: 3 } },
    ]);
    scope.workspaceIdRef.current = "ws-brightwell";
    await load(null, "ws-brightwell");
    assert.equal(state.snapshot?.headcount, 3);
    assert.equal(state.loadErr, "");
  });

  it("a reply that names no company at all is Unknown, not a mismatch", async () => {
    /* The local dev client's fixture snapshots carry no workspace id. Absence
     * is not disagreement, and refusing it would blank the screen over an
     * answer that never contradicted anything — this guard closes the
     * mis-scoped reply, and says so rather than pretending to close more. */
    const { state, scope, load } = harness([
      { ms: 1, shape: "anonymous", body: { team: [] } },
    ]);
    scope.workspaceIdRef.current = "ws-1";
    await load(null, "ws-1");
    assert.deepEqual(state.snapshot?.team, []);
    assert.equal(state.loadErr, "");
  });

  it("an older failure cannot bury the refusal under an ordinary error message", async () => {
    const { state, scope, load } = harness([
      { ms: 30, throws: "poll 503" },                          // older, resolves last
      { ms: 1, serves: "ws-ashgrove", body: { name: "J" } },     // newer, mis-scoped
    ]);
    scope.workspaceIdRef.current = "ws-brightwell";
    await Promise.all([load(null, "ws-brightwell"), load(null, "ws-brightwell")]);
    assert.match(state.loadErr, /ws-ashgrove/,
      "the cross-company refusal was replaced by a stale network error");
  });

  it("with no company selected the guard cannot run — and refuses instead of accepting anything", async () => {
    /* The latent half. `isCurrent` used to begin `!workspaceIdRef.current ||`,
     * so an empty ref disabled the company comparison entirely rather than
     * admitting it could not be made. Both live callers publish the ref first,
     * so this was not reachable — it was a trap set for the next one. */
    const { state, scope, load } = harness([]);
    scope.workspaceIdRef.current = "";
    const data = await load(null, "ws-brightwell");
    assert.equal(data, null);
    assert.deepEqual(state.fetches, [],
      "a load whose answer cannot be checked against a company was issued anyway");
    assert.match(state.loadErr, /Unknown/,
      "§38: say which company this would be about is Unknown, do not render empty");
    assert.equal(state.loading, false, "and do not leave them on a skeleton that cannot end");
  });
});

describe("the ref the guard reads is written before the request it must outrank", () => {
  it("switchWorkspace sets workspaceIdRef synchronously, before awaiting load", () => {
    const at = RUNTIME.indexOf("const switchWorkspace = async (id) => {");
    const body = RUNTIME.slice(at, RUNTIME.indexOf("\n  };", at));
    const refAt = body.indexOf("workspaceIdRef.current = id;");
    const loadAt = body.indexOf("await load(client, id)");
    assert.ok(refAt > -1, "switchWorkspace must publish the new company id before it loads");
    assert.ok(refAt < loadAt, "the ref must be set BEFORE the load it has to outrank");
  });

  it("switchWorkspace also drops the company the user is leaving, before it awaits", () => {
    /* The header re-renders on `workspaceId` the moment it is set, while
     * `snapshot` still holds the previous company — so for one round trip them
     * Needs You, headcount and missions were the OLD company's numbers under
     * the NEW company's name. A skeleton is the honest thing to show for data
     * that has not arrived. */
    const at = RUNTIME.indexOf("const switchWorkspace = async (id) => {");
    const body = RUNTIME.slice(at, RUNTIME.indexOf("\n  };", at));
    const clearAt = body.indexOf("setSnapshot(null)");
    const loadAt = body.indexOf("await load(client, id)");
    assert.ok(clearAt > -1,
      "the previous company's snapshot renders under the new company's header");
    assert.ok(clearAt < loadAt, "it must be cleared BEFORE the new load is awaited");
  });

  it("the bootstrap sets it too, so the very first load is not orphaned", () => {
    const at = RUNTIME.indexOf("const saved = getWorkspaceId();");
    assert.ok(at > -1, "HARNESS: bootstrap workspace pick not found");
    const body = RUNTIME.slice(at, RUNTIME.indexOf("await load(auth.client, id)", at));
    assert.match(body, /workspaceIdRef\.current = id;/);
  });
});

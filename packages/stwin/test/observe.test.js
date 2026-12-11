// Watching the worker: what the runtime learns from a launch, and what it
// refuses to invent.
//
// `src/observe.js` is where a supervised process's own words become evidence.
// Everything it produces originates in a process the runtime does not trust, so
// every test here is really the same question asked five ways: can the thing the
// participant SAID change what the runtime BELIEVES, beyond what was measured?

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "./helpers/scratch.js";
import {
  TranscriptSink, attributedModel, helperModels, tokensFrom, parseAgentResult,
  isSessionId, lastJsonObject, liveRenderer, renderLaunchResult, transcriptDir,
} from "../src/observe.js";

describe("a transcript is captured under a bound, and the bound is real", () => {
  test("the operator sees every byte while the file stays capped", async () => {
    const dir = scratch("stwin-observe-");
    const path = join(dir, "t.log");
    const seen = [];
    const sink = new TranscriptSink(path, { maxBytes: 4096, tailBytes: 1024, tee: (s) => seen.push(s) });

    // Ten times the cap, in chunks that do not divide it — a cap that only
    // holds on chunk boundaries is a cap that a different writer defeats.
    const chunk = "A".repeat(777);
    const chunks = 60;
    for (let i = 0; i < chunks; i++) sink.write(chunk);
    const out = await sink.close();

    const produced = chunk.length * chunks;
    // THE THREE DISTINGUISHING OBSERVABLES, and they must disagree with each
    // other or nothing here is being tested:
    //   produced   what the child wrote            46,620
    //   on disk    what survived                   ≤ 4096 + the elision note
    //   teed       what the human saw              46,620
    assert.equal(out.bytes, produced, "the sink must report what the child PRODUCED, not what it stored");
    assert.equal(out.truncated, true, "a 46KB write into a 4KB cap must be reported as truncated");
    assert.equal(seen.join("").length, produced, "the operator's live view must not be truncated — tee, do not swallow");

    const size = statSync(path).size;
    assert.ok(size <= 4096 + 200, `the stored transcript blew its cap: ${size} bytes`);
    const body = readFileSync(path, "utf8");
    assert.match(body, /elided/, "a transcript that drops its middle must say so, in the file");
    assert.ok(out.elided > 0, "the elision must be counted, not merely mentioned");
  });

  test("the tail survives truncation — the result object arrives LAST", async () => {
    const dir = scratch("stwin-observe-");
    const path = join(dir, "t.log");
    const sink = new TranscriptSink(path, { maxBytes: 4096, tailBytes: 1024 });
    sink.write("B".repeat(50_000));
    // The line the whole capture exists for is the one the tool prints at the
    // end. A cap that keeps only the head would throw away the accounting.
    sink.write('\n{"type":"result","session_id":"3f7c1b52-9d4a-4e18-8c2b-7a1e5d0f6b93"}\n');
    const out = await sink.close();

    assert.match(sink.tailText(), /"type":"result"/, "the in-memory window lost the result object");
    assert.match(readFileSync(path, "utf8"), /"type":"result"/, "the stored transcript lost the result object");
    assert.ok(out.truncated);
  });

  /* Output larger than the head budget but within the cap lost nothing, and
   * must not be recorded as if it had. The distinguishing observables: the
   * stored file equals the input byte for byte (broken: the head/ring overlap
   * stored twice under a "0 byte(s) elided" banner) and `truncated` is false
   * (broken: true, which turns tool_uses.window to "tail"). */
  for (const [what, chunks] of [
    ["one write", ["ABCDEFGH"]],
    ["many small writes", ["AB", "CD", "EF", "GH"]],
    ["exactly the cap", ["ABCDEFGHIJ"]],
  ]) {
    test(`output between the head budget and the cap is stored once, untruncated — ${what}`, async () => {
      const path = join(scratch("stwin-observe-"), "t.log");
      const sink = new TranscriptSink(path, { maxBytes: 10, tailBytes: 6 });
      for (const c of chunks) sink.write(c);
      const out = await sink.close();
      const input = chunks.join("");
      assert.equal(readFileSync(path, "utf8"), input, "the stored transcript is not what the child wrote");
      assert.equal(out.truncated, false, `${input.length} bytes under a ${10}-byte cap were reported as truncated`);
      assert.equal(out.elided, 0);
      assert.equal(out.bytes, input.length);
      assert.equal(out.stored, input.length);
    });
  }

  test("one byte past what head and ring can hold is still truncated, and counted", async () => {
    // The other side of the line: the ring dropped a whole chunk, so a byte
    // really is gone, and the fix must not hide it.
    const path = join(scratch("stwin-observe-"), "t.log");
    const sink = new TranscriptSink(path, { maxBytes: 10, tailBytes: 6 });
    sink.write("ABCDE"); sink.write("FGHIJ");
    const out = await sink.close();
    assert.equal(out.truncated, true);
    assert.equal(out.elided, 1, "the byte the ring dropped was not counted");
    assert.match(readFileSync(path, "utf8"), /^ABCD\n\n… \[stwin: 1 byte\(s\) elided[^\n]*\n\nFGHIJ$/);
  });

  /* A launch stored in full is not therefore a launch whose RING is whole.
   * `tailText()` is what the tool tally and `parseAgentResult` read; between
   * `tailBytes` and the cap the file holds everything and the ring does not.
   * The distinguishing observable is `tailWhole`: true only while the ring
   * still holds every byte the child produced. */
  test("the sink says whether its ring holds the whole launch — not the same as untruncated", async () => {
    const run = async (chunks) => {
      const sink = new TranscriptSink(join(scratch("stwin-observe-"), "t.log"), { maxBytes: 10, tailBytes: 6 });
      for (const c of chunks) sink.write(c);
      return { tail: sink.tailText(), out: await sink.close() };
    };
    const small = await run(["ABC", "DEF"]);
    assert.equal(small.tail, "ABCDEF");
    assert.equal(small.out.tailWhole, true, "a ring holding every byte said it did not");

    const stored = await run(["ABCDEFGH"]);
    assert.equal(stored.out.truncated, false, "harness: 8 bytes under a 10-byte cap must be stored whole");
    assert.equal(stored.tail, "CDEFGH", "harness: the ring keeps only the last 6 bytes");
    assert.equal(stored.out.tailWhole, false,
      "a ring that dropped AB claimed to hold the whole launch, because the file did");

    const capped = await run(["ABCDE", "FGHIJ", "K"]);
    assert.equal(capped.out.truncated, true);
    assert.equal(capped.out.tailWhole, false);
  });

  test("an unbounded child costs a fixed amount of memory", () => {
    // The heap ceiling is the ring, not the output. Writing 8MB through a
    // 64KB window must leave 64KB retained — if the ring grew, this is where a
    // runaway participant becomes an OOM in the supervisor.
    const sink = new TranscriptSink(null, { maxBytes: 1 << 20, tailBytes: 64 * 1024 });
    for (let i = 0; i < 128; i++) sink.write("C".repeat(64 * 1024));
    assert.equal(sink.bytes, 128 * 64 * 1024, "the produced count must still be honest");
    assert.ok(sink.tailLen <= 64 * 1024, `the tail ring grew to ${sink.tailLen}`);
    assert.ok(sink.tailText().length <= 64 * 1024);
  });

  test("one enormous line is split, not dropped whole", async () => {
    // A cap enforced per chunk stores NOTHING when the child emits a single
    // 100KB line — the check would still be there and would still guard nothing.
    const dir = scratch("stwin-observe-");
    const path = join(dir, "t.log");
    const sink = new TranscriptSink(path, { maxBytes: 8192, tailBytes: 1024 });
    sink.write("D".repeat(100_000));
    await sink.close();
    assert.ok(statSync(path).size > 1000, "a single huge chunk stored nothing — the cap became a drop");
  });

  test("a cap that is not a number is refused, never carried", () => {
    // R11: `written < NaN` is false forever. That does not FAIL the bound, it
    // deletes it, and nothing goes red. The argument is refused instead.
    // `undefined` is deliberately absent from this list: it is how JavaScript
    // spells "I did not pass this argument", so the documented default applies.
    // Everything else is a value somebody MEANT, and every one of them would
    // turn `stored < headBudget` into a comparison that is false forever.
    for (const bad of [NaN, 0, -1, "4096", null, Infinity]) {
      assert.throws(() => new TranscriptSink(null, { maxBytes: bad }), /maxBytes/,
        `maxBytes: ${String(bad)} was accepted — the cap would silently cease to exist`);
    }
    for (const bad of [NaN, 0, -1, "1024"]) {
      assert.throws(() => new TranscriptSink(null, { tailBytes: bad }), /tailBytes/);
    }
  });

  test("a transcript that cannot be written does not take the mission down", async () => {
    // Evidence lost is a fact to RECORD. An exception thrown out of the
    // supervisor's watch loop is a supervised process halting the process
    // supervising it.
    // A path whose PARENT is a regular file. A merely missing directory is not
    // the failure — the sink creates those on purpose — so a test written that
    // way would pass while asserting nothing.
    const dir = scratch("stwin-observe-");
    writeFileSync(join(dir, "iam-a-file"), "not a directory\n");
    const sink = new TranscriptSink(join(dir, "iam-a-file", "t.log"));
    assert.doesNotThrow(() => sink.write("hello"));
    const out = await sink.close();
    assert.ok(out.error, "a failed transcript must report its failure, not pretend it wrote");
    assert.equal(sink.bytes, 5, "the bytes the child produced are still counted");
  });

  test("transcripts live where the verifier cannot see them", () => {
    // An artifact the verifier can grade is an artifact that can change a
    // verdict. `.stwin/` is skipped by both verify() and the indexer.
    assert.equal(transcriptDir("/repo"), join("/repo", ".stwin", "transcripts"));
  });
});

describe("attribution comes from the usage table, never the self-report", () => {
  // Measured on the real CLI: asked twice with an identical prompt, the same
  // request said "claude-sonnet-5" once and "claude-sonnet-4-6" the next, while
  // the usage table said sonnet-5 both times.
  const HOSTILE = {
    // The helper is FIRST and has more output tokens than the model that
    // answered — both obvious rules name the wrong one.
    "helper-haiku": { inputTokens: 441, outputTokens: 13, costUSD: 0.000506 },
    "answered-opus": { inputTokens: 2, outputTokens: 4, costUSD: 0.019935 },
  };

  test("the first key of modelUsage is not the answer", () => {
    assert.equal(Object.keys(HOSTILE)[0], "helper-haiku",
      "harness failure: this table is supposed to put the helper first");
    assert.equal(
      attributedModel(HOSTILE, { usage: { input_tokens: 2, output_tokens: 4 } }),
      "answered-opus");
  });

  test("nor is the entry with the most output tokens", () => {
    assert.ok(HOSTILE["helper-haiku"].outputTokens > HOSTILE["answered-opus"].outputTokens,
      "harness failure: the helper is supposed to out-talk the model that answered");
    assert.notEqual(
      attributedModel(HOSTILE, { usage: { input_tokens: 2, output_tokens: 4 } }),
      "helper-haiku");
  });

  test("an explicit --model that appears in the table wins — the operator said so", () => {
    assert.equal(attributedModel(HOSTILE, { requested: "helper-haiku" }), "helper-haiku");
  });

  test("two entries that both match the identity fall through rather than guess", () => {
    const tie = {
      a: { inputTokens: 2, outputTokens: 4, costUSD: 0.001 },
      b: { inputTokens: 2, outputTokens: 4, costUSD: 0.500 },
    };
    // Picking either would be a guess wearing an identity's clothes; the cost
    // rung answers instead.
    assert.equal(attributedModel(tie, { usage: { input_tokens: 2, output_tokens: 4 } }), "b");
  });

  test("an empty or absent table never invents a model", () => {
    assert.equal(attributedModel(null, { requested: "m" }), "m");
    assert.equal(attributedModel({}, {}), null);
    assert.equal(attributedModel([], {}), null);
    assert.equal(attributedModel("nope", {}), null);
  });

  test("every other model that saw the prompt is recorded, not hidden", () => {
    const helpers = helperModels(HOSTILE, { usage: { input_tokens: 2, output_tokens: 4 } });
    assert.deepEqual(helpers, ["helper-haiku"],
      "an audit trail that omits a model which read the brief is not an audit trail");
  });
});

describe("a number nobody measured is not a zero", () => {
  test("tokens are measured or absent", () => {
    assert.deepEqual(tokensFrom({ input_tokens: 5, output_tokens: 7 }), { input: 5, output: 7, cachedInput: 0 });
    // Each of these would display as a free mission if coerced to 0, which is
    // how a budget dimension stops being enforced while still on the dashboard.
    for (const bad of [null, undefined, {}, { input_tokens: 5 }, { input_tokens: "5", output_tokens: 7 },
                       { input_tokens: -1, output_tokens: 7 }, { input_tokens: NaN, output_tokens: 7 }]) {
      assert.equal(tokensFrom(bad), null, `${JSON.stringify(bad)} was read as a measurement`);
    }
  });

  test("a result with no cost reports null, not free", () => {
    const r = parseAgentResult('{"type":"result","session_id":"3f7c1b52-9d4a-4e18-8c2b-7a1e5d0f6b93"}', "claude-json");
    assert.equal(r.costUsd, null);
    assert.equal(r.tokens, null);
  });
});

describe("a worker's own account of itself is read, never trusted", () => {
  const RESULT = {
    type: "result", subtype: "success", is_error: false,
    session_id: "3f7c1b52-9d4a-4e18-8c2b-7a1e5d0f6b93",
    num_turns: 2, duration_ms: 1234, result: "done",
    usage: { input_tokens: 2, output_tokens: 4, cache_read_input_tokens: 7 },
    total_cost_usd: 0.019935,
    modelUsage: {
      "helper-haiku": { inputTokens: 441, outputTokens: 13, costUSD: 0.000506 },
      "answered-opus": { inputTokens: 2, outputTokens: 4, costUSD: 0.019935 },
    },
  };
  const stream = [
    '{"type":"system","subtype":"init"}',
    '{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}',
    JSON.stringify(RESULT),
  ].join("\n") + "\n";

  test("the whole account is read from the stream", () => {
    const r = parseAgentResult(stream, "claude-json");
    assert.equal(r.sessionId, RESULT.session_id);
    assert.equal(r.model, "answered-opus");
    assert.deepEqual(r.helperModels, ["helper-haiku"]);
    assert.deepEqual(r.tokens, { input: 2, output: 4, cachedInput: 7 });
    assert.equal(r.costUsd, 0.019935);
    assert.equal(r.numTurns, 2);
    assert.equal(r.isError, false);
  });

  test("the format is DECLARED, never sniffed", () => {
    // An adapter that declares no format reports nothing, even when the
    // transcript happens to contain a perfectly good result object. Sniffing
    // would make the runtime's reading depend on what the SUPERVISED process
    // chose to print — the provenance that made `requires` an injection vector.
    assert.equal(parseAgentResult(stream, null), null);
    assert.equal(parseAgentResult(stream, undefined), null);
    assert.equal(parseAgentResult(stream, "some-other-format"), null);
  });

  test("`is_error` is an identity, not a truthiness", () => {
    // A result object is written by the process being supervised, and
    // `is_error: "no"` is truthy.
    const sneaky = JSON.stringify({ ...RESULT, is_error: "no" });
    assert.equal(parseAgentResult(sneaky, "claude-json").isError, false);
    assert.equal(parseAgentResult(JSON.stringify({ ...RESULT, is_error: true }), "claude-json").isError, true);
  });

  test("prose around the JSON does not stop the account being found", () => {
    const noisy = "warning: something\n" + stream + "\ntrailing chatter\n";
    assert.equal(parseAgentResult(noisy, "claude-json").sessionId, RESULT.session_id);
  });

  test("no result object at all is null, not an invented one", () => {
    assert.equal(parseAgentResult("just prose, no json here\n", "claude-json"), null);
    assert.equal(parseAgentResult("", "claude-json"), null);
  });

  test("lastJsonObject reads the LAST match, which is where the result is", () => {
    const two = '{"type":"result","session_id":"a"}\n{"type":"result","session_id":"b"}\n';
    assert.equal(lastJsonObject(two, (o) => o.type === "result").session_id, "b");
  });
});

describe("a session id from a supervised process is not a command line", () => {
  test("only a UUID is carried onto an argv", () => {
    assert.equal(isSessionId("3f7c1b52-9d4a-4e18-8c2b-7a1e5d0f6b93"), true);
    // `spawn` without a shell stops a value becoming a second COMMAND. Nothing
    // but this stops it becoming a second FLAG — and a worker that can choose
    // its successor's flags is a worker that can disarm what watches it.
    for (const bad of [
      "--dangerously-skip-permissions",
      "--setting-sources user",
      "3f7c1b52-9d4a-4e18-8c2b-7a1e5d0f6b93 --bare",
      "", null, undefined, 42, {}, "not-a-uuid",
    ]) {
      assert.equal(isSessionId(bad), false, `${JSON.stringify(bad)} would have reached a child process's argv`);
    }
  });

  test("a hostile session id in a result is dropped, not carried", () => {
    const r = parseAgentResult('{"type":"result","session_id":"--dangerously-skip-permissions"}', "claude-json");
    assert.notEqual(r, null, "harness failure: the result object must still be found");
    assert.equal(r.sessionId, null, "a non-UUID session id was accepted for carry-forward");
  });
});

describe("what the human watching sees", () => {
  test("a line the renderer cannot parse is shown verbatim, never dropped", () => {
    // Rendering is a courtesy; showing is the contract. A renderer that drops
    // what it does not understand hides the stack trace, the auth failure, and
    // the vendor's new event type.
    const out = [];
    const feed = liveRenderer("claude-json", (s) => out.push(s));
    feed("Error: credit balance is too low\n");
    feed('{"type":"brand_new_event_type","detail":"who knows"}\n');
    feed('{"type":"assistant","message":{"content":[{"type":"text","text":"working"}]}}\n');
    feed("{not json at all}\n");
    const shown = out.join("");
    assert.match(shown, /credit balance is too low/, "plain stderr was swallowed");
    assert.match(shown, /brand_new_event_type/, "an unknown event was dropped instead of shown");
    assert.match(shown, /working/, "the model's own text did not reach the operator");
    assert.match(shown, /\{not json at all\}/, "an unparseable line was dropped");
  });

  test("an adapter with no declared format is a pass-through, not a filter", () => {
    const out = [];
    const feed = liveRenderer(null, (s) => out.push(s));
    feed("ordinary output\n");
    assert.equal(out.join(""), "ordinary output\n");
  });

  test("a timeout reads as a timeout in the operator's line", () => {
    // R7: a verdict nothing acts on is decoration, and a killed launch that
    // prints like a finished one is worse than decoration.
    const line = renderLaunchResult({ reason: "timeout", code: null, durationMs: 61_000, helperModels: [], tokens: null, costUsd: null });
    assert.match(line, /TIMEOUT/);
    assert.doesNotMatch(line, /exit 0/);
    assert.match(line, /tokens —/, "an unmeasured launch must not print a zero");
    assert.match(line, /\$—/, "an unmeasured cost must not print $0.0000");
  });

  test("a truncated transcript says so where the operator is looking", () => {
    const line = renderLaunchResult({
      reason: "exit", code: 0, durationMs: 1000, helperModels: [], tokens: null, costUsd: null,
      transcript: { truncated: true, elided: 999 },
    });
    assert.match(line, /TRUNCATED/);
  });
});

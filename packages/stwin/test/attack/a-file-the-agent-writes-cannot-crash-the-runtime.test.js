// A file in the tree the participant edits cannot halt the runtime.
//
// `participants.json` decides what the supervisor spawns. `capability.json`
// decides how credentials are obtained. Both live in the repository the agent
// is told to work in, and both reached the terminal as raw exceptions:
//
//     {oops}                       SyntaxError, out of `stwin run`
//     null                         TypeError: reading 'participants' of null
//     {"participants":"script"}    iterated a string → "participant undefined
//                                  has no command"
//     capability.json = {oops}     SyntaxError, out of `stwin effect propose`
//
// That is the same provenance argument as `K0.2`, where `requires` from this
// exact file reached a shell. The consequence here is milder than injection and
// still unacceptable: a participant can stop the process that supervises it by
// writing four characters into its own workspace. A supervisor that a
// supervised process can crash is not supervising.
//
// The distinguishing observable is the absence of a stack trace plus a nonzero
// exit — both builds fail, only one explains.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { startedMission } from "../helpers/mission.js";

/** No raw exception reached the user. */
function assertRefusedCleanly(r, what) {
  const out = r.stdout + r.stderr;
  assert.notEqual(r.status, 0, `${what} exited 0 on an unusable file\n${out}`);
  for (const leak of [/^\s+at .+:\d+:\d+$/m, /\bTypeError\b/, /\bSyntaxError\b/, /node:internal/]) {
    assert.doesNotMatch(out, leak, `${what}: a raw exception reached the user\n${out}`);
  }
}

describe("a file the agent writes cannot crash the runtime", () => {
  for (const [name, body] of [
    ["malformed JSON", "{oops}"],
    ["null", "null"],
    ["a string", '"script"'],
    ["a number", "42"],
    ["participants is a string", '{"participants":"script"}'],
    ["participants is an object", '{"participants":{"id":"x"}}'],
    ["an entry that is null", '{"participants":[null]}'],
    ["an entry with no id", '{"participants":[{"command":"echo"}]}'],
    ["requires that is not a list", '{"participants":[{"id":"x","command":"echo","requires":"sh"}]}'],
    ["requires holding a non-string", '{"participants":[{"id":"x","command":"echo","requires":[42]}]}'],
  ]) {
    test(`\`run\` refuses a participants.json that is ${name}`, () => {
      const m = startedMission({ prefix: "stwin-participants-" });
      try {
        writeFileSync(join(m.repo, "participants.json"), body);
        const r = m.cli("run", "--failover", "script", "--script", "/nonexistent.js");
        assertRefusedCleanly(r, "stwin run");
        assert.match(r.stdout + r.stderr, /participants\.json cannot be used/,
          "the refusal must name the file the operator has to fix");
      } finally { m.cleanup(); }
    });
  }

  // Each case pins its OWN diagnosis, not merely "it refused".
  //
  // The first version asserted `/capability\.json|broker/` for all of them, and
  // an independent mutation run found that the `"providers" must be an array`
  // check could be deleted with nothing red: `for (const p of "gh")` iterates
  // the string's characters, `p.id` is undefined, and the surviving
  // `if (!p.id)` throws "a **broker** provider needs an id" — which exits 3,
  // leaks no stack trace, and matches that loose regex.
  //
  // So the guard was decorative from the suite's point of view, and a
  // `{"providers": {...}}` typo would have silently degraded from a precise
  // message to a misleading one. That is this repository's signature defect,
  // committed inside the guard against it.
  for (const [name, body, expected] of [
    ["malformed JSON", "{oops}", /capability\.json is not valid JSON/],
    ["null", "null", /must be an object with a "providers" array/],
    ["an array", "[]", /must be an object with a "providers" array/],
    ["providers that is not an array", '{"providers":"gh"}', /"providers" must be an array, got string/],
    ["providers that is an object", '{"providers":{"id":"p"}}', /"providers" must be an array, got object/],
    ["a provider that is not an object", '{"providers":[null]}', /each provider must be an object/],
    ["a provider with no id", '{"providers":[{"type":"exec","command":"true"}]}', /needs an id/],
    ["a provider of an unimplemented type", '{"providers":[{"id":"p","type":"github-app"}]}', /only type "exec" is implemented/],
  ]) {
    test(`\`effect propose\` refuses a capability.json that is ${name}`, () => {
      const m = startedMission({ prefix: "stwin-capability-" });
      try {
        writeFileSync(join(m.repo, "capability.json"), body);
        const r = m.cli("effect", "propose",
          JSON.stringify({ kind: "file.write", target: { path: "z.txt" }, idempotencyKey: "k1" }));
        assertRefusedCleanly(r, "stwin effect propose");
        assert.match(r.stdout + r.stderr, expected,
          `the refusal must give this case's own diagnosis, not a neighbouring one`);
      } finally { m.cleanup(); }
    });
  }

  test("a valid participants.json is still merged over the defaults", () => {
    // The fix removed crashes, not the feature: a repo may still declare its own
    // participants, and they must reach the registry.
    const m = startedMission({ prefix: "stwin-participants-control-" });
    try {
      writeFileSync(join(m.repo, "participants.json"),
        JSON.stringify({ participants: [{ id: "my-agent", command: "echo", args: ["hi"] }] }));
      const r = m.cli("start", "second goal", "--as");
      // `--as` with no value lists the known participants, which is the cheapest
      // way to see the merged registry from outside.
      assert.match(r.stdout + r.stderr, /my-agent/,
        `a declared participant must appear in the registry:\n${r.stdout}${r.stderr}`);
    } finally { m.cleanup(); }
  });

  test("no capability.json at all is not an error", () => {
    const m = startedMission({ prefix: "stwin-capability-absent-" });
    try {
      const r = m.must(["effect", "propose",
        JSON.stringify({ kind: "file.write", target: { path: "z.txt" }, idempotencyKey: "k1" })],
        { what: "stwin effect propose" });
      assert.match(r.stdout, /ef_/, "a repo declaring no brokers must still propose effects");
    } finally { m.cleanup(); }
  });
});

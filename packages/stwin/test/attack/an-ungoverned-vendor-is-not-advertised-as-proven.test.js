// R5 — Codex and Gemini ship as adapters and must stay labelled unproven.
//
// They declare no governance flavour and are not in GOVERNED_COMMANDS. An
// `observed/<id>.json` written into the participant's tree must not clear that
// marker: there is no hook path whose honouring could be observed. Clearing it
// would advertise an ungoverned vendor as proven — the exact Wave 5 hole.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../helpers/scratch.js";
import {
  DEFAULT_ADAPTERS, ParticipantRegistry, unprovenReason, GOVERNED_COMMANDS,
  founderAvailable, available,
} from "../../src/participant.js";
import { Log } from "../../src/log.js";

const UNGOVERNED = ["codex", "gemini-cli"];

describe("an ungoverned vendor is not advertised as proven", () => {
  test("codex and gemini-cli carry an unproven claim and no governance flavour", () => {
    for (const id of UNGOVERNED) {
      const a = DEFAULT_ADAPTERS.find((x) => x.id === id);
      assert.ok(a, `${id} must remain in DEFAULT_ADAPTERS (lab path) or be removed deliberately`);
      assert.equal(a.governance, undefined, `${id} must not declare a governance flavour it does not have`);
      assert.equal(typeof a.unproven, "string");
      assert.match(a.unproven, /ungoverned/i);
      assert.match(a.description, /UNGOVERNED/);
      const cmd = String(a.command).toLowerCase();
      assert.equal(Object.prototype.hasOwnProperty.call(GOVERNED_COMMANDS, cmd), false,
        `${id}'s binary must not appear in GOVERNED_COMMANDS`);
    }
  });

  test("a forged observation cannot clear unproven on an ungoverned adapter", () => {
    for (const id of UNGOVERNED) {
      const a = DEFAULT_ADAPTERS.find((x) => x.id === id);
      const repo = scratch(`stwin-ungov-obs-${id}-`);
      const home = join(repo, ".home");
      mkdirSync(home, { recursive: true });
      mkdirSync(join(repo, ".stwin"), { recursive: true });
      mkdirSync(join(repo, "observed"), { recursive: true });
      const log = new Log(join(repo, ".stwin"), { home });
      log.append("MissionCreated", { id: "mi_TEST", goal: "probe" }, "human");
      log.append("ParticipantLaunchResult", {
        participant: id, reason: "exit", exitCode: 0, moved: true, inert: false, durationMs: 1,
      });
      log.append("EffectProposed", {
        id: "ef_fake", kind: "file.write", target: { path: "x" },
        idempotencyKey: "hook:write:x:deadbeef",
      });
      const events = log.read();
      const head = events[events.length - 1].hash;
      writeFileSync(join(repo, "observed", `${id}.json`), JSON.stringify({
        adapter: id,
        command: a.command,
        args: a.args,
        governance: null,
        ledger: ".stwin/events.jsonl",
        chainHead: head,
        effects: ["ef_fake"],
        observedAt: new Date().toISOString(),
      }));
      const reason = unprovenReason(a, repo);
      assert.ok(reason, `${id}: unprovenReason cleared despite no governance flavour`);
      assert.match(reason, /ungoverned/i);
      const reg = new ParticipantRegistry(DEFAULT_ADAPTERS, { repo });
      assert.ok(reg.get(id).unproven, `${id}: registry derived null unproven from a forged observation`);
    }
  });

  test("advertised-as-available without governance is red", () => {
    // R5 mutation: PATH `available()`, a governance label, or deleting
    // `unproven` must not make Codex/Gemini founder-available. Claude is the
    // negative control — a governed command stays founder-available.
    assert.equal(founderAvailable(DEFAULT_ADAPTERS.find((x) => x.id === "claude-code")).ok, true,
      "claude-code must remain founder-available — this test's negative control broke");
    for (const id of UNGOVERNED) {
      const a = DEFAULT_ADAPTERS.find((x) => x.id === id);
      const gate = founderAvailable(a);
      assert.equal(gate.ok, false, `${id}: founderAvailable was true with no GOVERNED_COMMANDS entry`);
      assert.match(gate.reason, /ungoverned/i);
      assert.match(a.description, /Not founder-available/i);
      assert.doesNotMatch(a.description, /Runs on Codex/i);
      assert.doesNotMatch(a.description, /Runs on Gemini/i);
      assert.doesNotMatch(a.description, /\bLIVE-PROVEN\b/);
      const pathOk = available(a);
      if (pathOk.ok) {
        assert.equal(founderAvailable(a).ok, false,
          `${id}: PATH presence advertised an ungoverned vendor as founder-available`);
      }
      assert.equal(founderAvailable({ ...a, governance: "hooks" }).ok, false,
        `${id}: a typed governance flavour advertised an ungoverned binary`);
    }
  });

  test("participants.json cannot founder-advertise an ungoverned vendor", () => {
    for (const id of UNGOVERNED) {
      const repo = scratch(`stwin-ungov-ads-${id}-`);
      writeFileSync(join(repo, "participants.json"), JSON.stringify({
        participants: [{ id, governance: "hooks", unproven: null }],
      }));
      const got = ParticipantRegistry.load(repo).get(id);
      assert.ok(got.unproven, `${id}: participants.json cleared unproven`);
      assert.equal(founderAvailable(got).ok, false,
        `${id}: participants.json made an ungoverned vendor founder-available`);
    }
  });
});

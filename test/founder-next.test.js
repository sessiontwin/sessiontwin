import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildFounderNextSuggestions,
  founderChatOpener,
} from "../src/lib/founder-next.js";

describe("buildFounderNextSuggestions", () => {
  it("returns empty when nothing is blocking and direction is set", () => {
    assert.deepEqual(buildFounderNextSuggestions(null), []);
    // Quiet, staffed company with a live objective and healthy connectors → no nudges.
    assert.deepEqual(
      buildFounderNextSuggestions(
        {
          objectives: [{ id: "o1", status: "executing" }],
          agents: [{ id: "a1", hire_phase: "ready" }],
          judgment: { items: [] },
        },
        {
          workspace: {
            cli_linked: true,
            worker_online: true,
            claude_code_connected: true,
            github_connected: true,
            repos_registered: 1,
            watched_repos: ["acme/app"],
            work_claimable: true,
            gmail_connected: true,
          },
        },
      ),
      [],
    );
  });

  it("a beating watch on the wrong repo is not a quiet company", () => {
    const snapshot = {
      objectives: [{ id: "o1", status: "executing" }],
      agents: [{ id: "a1", hire_phase: "ready" }],
      judgment: { items: [] },
    };
    const unmeasured = buildFounderNextSuggestions(snapshot, {
      workspace: {
        cli_linked: true,
        worker_online: true,
        claude_code_connected: true,
        github_connected: true,
        repos_registered: 1,
        gmail_connected: true,
      },
    });
    const unmeasuredHit = unmeasured.find((s) => s.id === "conn:watch-repo");
    assert.ok(unmeasuredHit, "an unmeasured watch must not vanish from Next");
    assert.match(unmeasuredHit.why, /has not been measured/);

    const wrong = buildFounderNextSuggestions(snapshot, {
      workspace: {
        cli_linked: true,
        worker_online: true,
        claude_code_connected: true,
        github_connected: true,
        repos_registered: 1,
        watched_repos: ["other/repo"],
        work_claimable: false,
        gmail_connected: true,
      },
    });
    const wrongHit = wrong.find((s) => s.id === "conn:watch-repo");
    assert.ok(wrongHit);
    assert.match(wrongHit.why, /other\/repo|another repo/);
  });

  it("names empty direction and staffing as real next steps", () => {
    const list = buildFounderNextSuggestions({});
    assert.ok(list.some((s) => s.id === "direction:none"));
    assert.ok(list.some((s) => s.id === "staffing:none"));
  });

  it("surfaces judgment before generic connector tips", () => {
    const list = buildFounderNextSuggestions(
      {
        judgment: {
          items: [{ id: "j1", kind: "approval", approval_id: "ap1", title: "Approve payment cap" }],
        },
        objectives: [{ id: "o1", status: "executing" }],
        agents: [{ id: "a1", hire_phase: "ready" }],
      },
      { workspace: { cli_linked: false } },
    );
    assert.equal(list[0].source, "judgment");
    assert.equal(list[0].action.type, "prompt");
    assert.equal(list[0].action.text, "Approve: ap1");
    assert.ok(list.some((s) => s.id === "conn:cli"));
  });

  it("asks for an objective when none are live", () => {
    const list = buildFounderNextSuggestions({
      objectives: [],
      agents: [{ id: "a1", hire_phase: "ready" }],
    });
    assert.ok(list.some((s) => s.id === "direction:none"));
    assert.equal(list.find((s) => s.id === "direction:none").action.type, "prompt");
  });

  it("names a brain bottleneck with a real section", () => {
    const list = buildFounderNextSuggestions({
      brain: {
        bottleneck: {
          known: true,
          bottleneck: "no_execution_capacity",
          why: "No Environment has checked in.",
        },
        decisions: [],
      },
      objectives: [{ id: "o1", status: "planning" }],
      agents: [{ id: "a1", hire_phase: "ready" }],
    });
    const b = list.find((s) => s.id === "brain:bottleneck:no_execution_capacity");
    assert.ok(b);
    assert.equal(b.action.section, "connections");
    assert.match(b.label, /machine/i);
  });

  it("caps at five and never fabricates urgency from silence", () => {
    const list = buildFounderNextSuggestions(
      {
        judgment: {
          items: [1, 2, 3, 4, 5, 6].map((n) => ({
            id: `j${n}`,
            kind: "approval",
            title: `Item ${n}`,
          })),
        },
      },
      {
        workspace: {
          cli_linked: false,
          github_connected: false,
          gmail_connected: false,
        },
      },
    );
    assert.ok(list.length <= 5);
  });
});

describe("founderChatOpener", () => {
  it("leads with the top suggestion when one exists", () => {
    const text = founderChatOpener(null, [{
      id: "x",
      label: "Link your machine",
      why: "No CLI token.",
      source: "connectors",
      cite: "c",
      action: { type: "section", section: "connections" },
    }]);
    assert.match(text, /Link your machine/);
    assert.match(text, /No CLI token/);
  });

  it("stays quiet-honest when there is nothing to suggest", () => {
    const text = founderChatOpener({
      stats: { completed: 0, stopped_safely: 0, awaiting_you: 0 },
      headline: { primary: "Quiet morning" },
    }, []);
    assert.match(text, /Quiet morning/);
    assert.match(text, /Nothing is queued/);
  });
});

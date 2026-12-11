/**
 * Machine claim — pure helpers + enqueue/claim security.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isClaimableByMachine,
  isMachineQueueMission,
  leaseIsActive,
  isSameClaimHolder,
  claimTokenMatchesStored,
  digestClaimToken,
  isClaimDigest,
  memberMissionExposesClaimSecret,
  repoMatchesMission,
  normalizeRepoId,
  mintClaimToken,
  doneWhenFromContract,
  machineMissionUiState,
  expectedLeasePreimage,
  leasePreimageMatches,
  MACHINE_CLAIM_TTL_MS,
  CLAIM_DIGEST_PREFIX,
} from "../base44/shared/machine-claim.js";
import { enqueueMachineMission } from "../base44/shared/enqueue-machine-mission.js";
import { buildMissionRoute } from "../base44/shared/mission-router.js";

describe("machine-claim helpers", () => {
  /**
   * THE FIXTURE NOW CARRIES A REPO, and that is the whole correction.
   *
   * It used to omit one, and asserted `ready` — pinning, as the guarantee of
   * this file, the exact row the founder's board rendered as "Ready" beside two
   * live workers that could not see it. `enqueueMachineMission` has required
   * `repo` for every queue row it writes since the funnel existed, so the
   * fixture was not a smaller version of a real mission; it was a shape the
   * funnel refuses, standing in for one it accepts.
   *
   * The repo-less row is not dropped — it is asserted below, as what it is.
   */
  it("queued machine_queue mission with a repo and no lease is claimable", () => {
    const m = {
      source: "cli",
      kind: "machine_queue",
      status: "running",
      repo: "acme/billing",
      lease_holder: null,
    };
    assert.equal(isMachineQueueMission(m), true);
    assert.equal(isClaimableByMachine(m), true);
    assert.equal(machineMissionUiState(m).state, "ready");
  });

  it("CLI morning-run missions without machine_queue kind are never claimable", () => {
    const m = { source: "cli", status: "running", lease_holder: null };
    assert.equal(isMachineQueueMission(m), false);
    assert.equal(isClaimableByMachine(m), false);
  });

  it("active lease blocks other machines; UI is Starting until evidence", () => {
    const m = {
      source: "cli",
      kind: "machine_queue",
      status: "running",
      lease_holder: "claimdig:deadbeef",
      leased_at: new Date().toISOString(),
    };
    assert.equal(leaseIsActive(m), true);
    assert.equal(isClaimableByMachine(m), false);
    assert.equal(machineMissionUiState(m).state, "starting");
    assert.equal(machineMissionUiState(m, Date.now(), { hasEvidence: true }).state, "working");
  });

  it("expired lease is reclaimable", () => {
    const m = {
      source: "cli",
      kind: "machine_queue",
      status: "running",
      lease_holder: "claimdig:other",
      leased_at: new Date(Date.now() - MACHINE_CLAIM_TTL_MS - 1000).toISOString(),
    };
    assert.equal(leaseIsActive(m), false);
    assert.equal(isClaimableByMachine(m), true);
  });

  it("same claim token matches legacy plaintext holder", () => {
    const tok = mintClaimToken("host");
    assert.match(tok, /^morning:/);
    assert.equal(isSameClaimHolder({ lease_holder: tok }, tok), true);
  });

  it("digest holder matches raw token; sync isSameClaimHolder refuses digests", async () => {
    const tok = mintClaimToken("host");
    const dig = await digestClaimToken(tok);
    assert.ok(isClaimDigest(dig));
    assert.ok(dig.startsWith(CLAIM_DIGEST_PREFIX));
    assert.equal(await claimTokenMatchesStored(dig, tok), true);
    assert.equal(await claimTokenMatchesStored(dig, "wrong"), false);
    assert.equal(isSameClaimHolder({ lease_holder: dig }, tok), false);
    assert.equal(
      await claimTokenMatchesStored(tok, tok),
      false,
      "legacy plaintext lease_holder must not verify — reclaim after expiry migrates to digest",
    );
  });

  it("ADVERSARIAL: replay of a different/stolen claim token against digest fails", async () => {
    const holder = mintClaimToken("machine-a");
    const attacker = mintClaimToken("machine-a"); // same machine id, different nonce
    const dig = await digestClaimToken(holder);
    assert.notEqual(holder, attacker);
    assert.equal(await claimTokenMatchesStored(dig, holder), true);
    assert.equal(await claimTokenMatchesStored(dig, attacker), false);
    // After release, lease_holder cleared — old token must not match empty/null.
    assert.equal(await claimTokenMatchesStored(null, holder), false);
    assert.equal(await claimTokenMatchesStored("", holder), false);
  });

  it("ADVERSARIAL: member-readable Mission row must not contain raw claim_token", async () => {
    const tok = mintClaimToken("host-a");
    const dig = await digestClaimToken(tok);
    const memberRow = {
      id: "m1",
      source: "cli",
      kind: "machine_queue",
      status: "running",
      lease_holder: dig,
      leased_at: new Date().toISOString(),
      workspace_member_emails: ["alice@ex.co", "bob@ex.co"],
      goal: "fix tax",
    };
    assert.equal(
      memberMissionExposesClaimSecret(memberRow, tok),
      false,
      "workspace member entity read must not obtain machine-claim secret",
    );
    // Pre-fix failure mode (must stay covered so we do not regress):
    assert.equal(
      memberMissionExposesClaimSecret({ ...memberRow, lease_holder: tok }, tok),
      true,
    );
  });

  it("repo filter uses exact owner/name match (no suffix bypass)", () => {
    assert.equal(repoMatchesMission("acme/billing", "acme/billing"), true);
    assert.equal(repoMatchesMission("acme/billing", "other/x"), false);
    assert.equal(repoMatchesMission("acme/billing", "evil/acme/billing"), false);
    assert.equal(repoMatchesMission("https://github.com/Acme/Billing.git", "acme/billing"), true);
    assert.equal(repoMatchesMission(null, "anything"), false);
    assert.equal(repoMatchesMission("", "acme/billing"), false);
    assert.equal(normalizeRepoId("github.com/foo/bar"), "foo/bar");
  });

  it("lease preimage CAS helper detects concurrent claim", () => {
    const before = { lease_holder: null, leased_at: null };
    const expected = expectedLeasePreimage(before);
    assert.equal(leasePreimageMatches({ lease_holder: null, leased_at: null }, expected), true);
    assert.equal(
      leasePreimageMatches({ lease_holder: "claimdig:x", leased_at: "2026-01-01T00:00:00.000Z" }, expected),
      false,
    );
  });

  it("cloud missions are never claimable by machine claim", () => {
    assert.equal(isClaimableByMachine({ source: "cloud", kind: "machine_queue", status: "running" }), false);
  });

  it("terminal missions are not claimable", () => {
    assert.equal(isClaimableByMachine({ source: "cli", kind: "machine_queue", status: "completed" }), false);
    assert.equal(machineMissionUiState({ source: "cli", status: "failed" }).state, "blocked");
  });

  it("doneWhenFromContract reads Local verification prefix", () => {
    assert.equal(
      doneWhenFromContract({
        checks: [{ id: "local-done", description: "Local verification: pytest -q" }],
      }),
      "pytest -q",
    );
  });
});

describe("enqueueMachineMission", () => {
  it("creates source:cli mission with empty lease", async () => {
    const missions = [];
    const contracts = [];
    const steps = [];
    const sr = {
      entities: {
        Mission: {
          async create(row) {
            const rec = { id: `m-${missions.length + 1}`, ...row };
            missions.push(rec);
            return rec;
          },
          async update(id, patch) {
            const m = missions.find((x) => x.id === id);
            Object.assign(m, patch);
            return m;
          },
        },
        Contract: {
          async create(row) {
            const rec = { id: `c-${contracts.length + 1}`, ...row };
            contracts.push(rec);
            return rec;
          },
        },
        /* REGISTERED, because the mission below names `acme/billing`.
         *
         * This fixture used to return `[]` — no repository registered — and the
         * test still passed, which is how the confused-deputy hole survived:
         * `enqueueMachineMission` read `route.source` instead of `route.ok`, so
         * the router's refusal was computed and ignored. The happy path is only
         * a happy path if the repository is actually allowed; the refusal is
         * asserted separately below. */
        Repository: {
          async filter() {
            return [{ id: "repo-1", workspace_id: "ws1", full_name: "acme/billing", status: "active" }];
          },
        },
      },
    };
    const out = await enqueueMachineMission(sr, {
      workspace: { id: "ws1", owner_email: "a@ex.co", member_emails: ["a@ex.co"], acl_epoch: 1 },
      ownerEmail: "a@ex.co",
      members: ["a@ex.co"],
      goal: "fix tax rounding",
      agentId: "agent-1",
      repo: "acme/billing",
      doneWhen: "python3 -m unittest -q",
      appendStep: async (_sr, step) => { steps.push(step); },
    });
    assert.equal(out.ok, true);
    assert.equal(missions[0].source, "cli");
    assert.equal(missions[0].executor, "cli://claude-code");
    assert.equal(missions[0].lease_holder, null);
    assert.equal(missions[0].agent_id, "agent-1");
    assert.equal(missions[0].kind, "machine_queue");
    assert.equal(contracts[0].checks[0].description.includes("unittest"), true);
    assert.equal(steps[0].payload.machine_queue, true);
    assert.equal(out.ui.state, "ready");
  });

  /**
   * The confused deputy, guarded at the funnel every enqueue route passes
   * through — `report`, `workspace/start_machine_mission`, the GitHub webhook,
   * the customer-case bridge and the Super Agent all inherit this.
   *
   * The defect was not a wrong comparison. `buildMissionRoute` computed the
   * RIGHT answer — `ok:false, repo_allowed:false, error:"repository not
   * registered for this workspace"` — and the caller read `route.source`, a
   * different property of the same object, which says `"cli"` either way. The
   * repo then survived `stripServerDerived` (it is not a server-derived field)
   * and landed on the Mission row, so a linked machine was told to check out a
   * repository the workspace does not own.
   *
   * The distinguishing observable is `out.ok` plus the ABSENCE of a Mission row:
   * "the router refused" and "the router refused and we wrote the row anyway"
   * both leave `route.ok === false`, and only one of them is a bug.
   */
  function storeWithRepos(rows) {
    const missions = [];
    return {
      missions,
      sr: {
        entities: {
          Mission: {
            async filter() { return []; },
            async create(row) { const r = { id: `m-${missions.length + 1}`, ...row }; missions.push(r); return r; },
            async update() { return null; },
            async get() { return null; },
          },
          Contract: { async filter() { return []; }, async create(row) { return { id: "c-1", ...row }; } },
          Repository: { async filter() { return rows; } },
        },
      },
    };
  }

  const enqueueArgs = (over = {}) => ({
    workspace: { id: "ws1", owner_email: "a@ex.co", member_emails: ["a@ex.co"], acl_epoch: 1 },
    ownerEmail: "a@ex.co",
    members: ["a@ex.co"],
    goal: "read the private repo",
    appendStep: async () => null,
    ...over,
  });

  it("REFUSES a repository this workspace has not registered, and writes no Mission", async () => {
    const s = storeWithRepos([]);
    const out = await enqueueMachineMission(s.sr, enqueueArgs({ repo: "victim-org/private-repo" }));
    assert.equal(out.ok, false, "the router said no; the funnel must say no too");
    assert.equal(out.status, 403, "same answer the route_mission preview gives for this input");
    assert.match(out.error, /repository not registered/);
    assert.equal(out.repo_allowed, false);
    assert.deepEqual(s.missions, [], "no Mission row may carry the refused repo");
  });

  it("and the preview and the start now agree — a registered repo passes both", async () => {
    const rows = [{ id: "repo-1", workspace_id: "ws1", full_name: "acme/billing", status: "active" }];
    const preview = await buildMissionRoute(storeWithRepos(rows).sr, {
      goal: "g", workspace_id: "ws1", repo: "acme/billing", executor: "cli://claude-code",
    });
    assert.equal(preview.ok, true);

    const s = storeWithRepos(rows);
    const out = await enqueueMachineMission(s.sr, enqueueArgs({ repo: "acme/billing" }));
    assert.equal(out.ok, true, out.error);
    assert.equal(s.missions[0].repo, "acme/billing");
  });

  it("a mission with no repository is refused (fail closed)", async () => {
    const s = storeWithRepos([]);
    const out = await enqueueMachineMission(s.sr, enqueueArgs({ repo: null }));
    assert.equal(out.ok, false);
    assert.match(String(out.error || ""), /repo is required/i);
    assert.equal(s.missions.length, 0);
  });

  it("a repo registered to ANOTHER workspace is still refused", async () => {
    // `findRegisteredRepo` and `isRepoAllowedForWorkspace` both filter on
    // workspace_id, so the row below is invisible to ws1 — the fake store
    // enforces that rather than assuming it.
    const rows = [{ id: "repo-2", workspace_id: "ws2", full_name: "acme/billing", status: "active" }];
    const s = {
      missions: [],
      sr: {
        entities: {
          Mission: {
            async filter() { return []; },
            async create(row) { s.missions.push(row); return { id: "m-1", ...row }; },
            async update() { return null; },
            async get() { return null; },
          },
          Contract: { async filter() { return []; }, async create(row) { return { id: "c-1", ...row }; } },
          Repository: {
            async filter(q) { return rows.filter((r) => r.workspace_id === q.workspace_id); },
          },
        },
      },
    };
    const out = await enqueueMachineMission(s.sr, enqueueArgs({ repo: "acme/billing" }));
    assert.equal(out.ok, false);
    assert.equal(out.status, 403);
    assert.deepEqual(s.missions, []);
  });
});

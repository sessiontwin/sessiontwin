/**
 * Company OS can download sessiontwin.evidence.v1 — third party checks it.
 *
 * WHAT THIS PROVES: the product door returns the same format Session G's
 * exporter writes; a bundle that claims isolation LIVE / enterprise security /
 * tamper-proof is refused; unauthenticated is 401; another tenant is 404.
 * WHAT THIS DOES NOT PROVE: isolation LIVE, tamper-proof storage, or that
 * this is an "enterprise audit export".
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  reset,
  seedWorkspace,
  setUser,
  createClient,
  rules,
} from "./harness/base44-fake.js";
import { generateIdentity, sign, fingerprint } from "../base44/shared/sign.js";
import { stepMessage, stepLeaf } from "../base44/shared/steps.js";
import {
  EVIDENCE_FORMAT,
  EVIDENCE_CLAIMS,
  verifyEvidence,
} from "../base44/shared/evidence-export.js";
import {
  evidenceExportAccess,
  refuseOverclaimingBundle,
  assembleWorkspaceEvidence,
} from "../base44/shared/workspace-evidence.js";
import { machineMayRequestAction } from "../base44/shared/service-token.js";
import { fetchEvidenceExport } from "../src/lib/os-api.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const ALICE = { email: "alice@os-evidence.test", id: "u-alice", role: "user" };
const BOB = { email: "bob@os-evidence.test", id: "u-bob", role: "user" };

function loadEntityRules() {
  const dir = join(ROOT, "base44/entities");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const schema = JSON.parse(readFileSync(join(dir, f), "utf8"));
    const name = schema.name || f.replace(".json", "");
    if (schema.rls) rules.set(name, schema.rls);
  }
}

async function seedSignedMission(sr, { workspaceId, owner, goal }) {
  const { publicJwk, privateKey } = await generateIdentity();
  const signer = await fingerprint(publicJwk);
  await sr.entities.Identity.create({
    fingerprint: signer,
    public_jwk: publicJwk,
    label: "os-evidence fixture",
  });
  const mission = await sr.entities.Mission.create({
    workspace_id: workspaceId,
    owner_email: owner.email,
    workspace_member_emails: [owner.email],
    goal,
    status: "running",
    acl_epoch: 0,
  });
  const events = [];
  for (let seq = 0; seq < 4; seq++) {
    const core = {
      mission_id: mission.id,
      kind: "edit",
      title: `step-${seq}`,
      detail: "",
      state: "done",
      payload: { at: seq },
    };
    const row = {
      seq,
      ...core,
      signer,
      signature: await sign(privateKey, stepMessage(core)),
      owner_email: owner.email,
      workspace_member_emails: [owner.email],
      workspace_id: workspaceId,
    };
    row.leaf_hash = await stepLeaf(row);
    await sr.entities.Step.create(row);
    events.push(row);
  }
  return { mission, events, identities: [{ fingerprint: signer, public_jwk: publicJwk }] };
}

describe("OS evidence download — access gate", () => {
  it("unauthenticated is 401", () => {
    const ws = { id: "ws-a", owner_email: ALICE.email, member_emails: [ALICE.email] };
    const none = evidenceExportAccess({ user: null, workspace: ws, isMember: true });
    assert.equal(none.status, 401);
    assert.equal(none.error, "Unauthorized");
    const empty = evidenceExportAccess({ user: {}, workspace: ws, isMember: true });
    assert.equal(empty.status, 401);
  });

  it("other tenant is 404, never a confirmation that the workspace exists", () => {
    const aliceWs = { id: "ws-a", owner_email: ALICE.email, member_emails: [ALICE.email] };
    const bob = evidenceExportAccess({
      user: BOB,
      workspace: aliceWs,
      isMember: false,
    });
    assert.equal(bob.status, 404);
    assert.equal(bob.error, "workspace not found");
    const missing = evidenceExportAccess({
      user: BOB,
      workspace: null,
      isMember: false,
    });
    assert.equal(missing.status, 404);
    assert.equal(missing.error, "workspace not found");
  });

  it("a member of this workspace is allowed through to iam()", () => {
    const ws = { id: "ws-a", owner_email: ALICE.email, member_emails: [ALICE.email] };
    const ok = evidenceExportAccess({ user: ALICE, workspace: ws, isMember: true });
    assert.equal(ok.ok, true);
    assert.equal(ok.status, 200);
  });
});

describe("OS evidence download — bundle shape and forbidden claims", () => {
  it("download shape is sessiontwin.evidence.v1 with honest claims", async () => {
    loadEntityRules();
    reset();
    setUser(ALICE);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(ALICE);
    await seedSignedMission(sr, { workspaceId: wsId, owner: ALICE, goal: "Alice ledger" });
    const ws = await sr.entities.Workspace.get(wsId);

    const result = await assembleWorkspaceEvidence(sr, {
      workspace: ws,
      email: ALICE.email,
    });
    assert.equal(result.ok, true);
    const bundle = result.bundle;
    assert.equal(bundle.format, EVIDENCE_FORMAT);
    assert.equal(bundle.size, 4);
    assert.equal(bundle.claims.isolation_live, false);
    assert.equal(bundle.claims.enterprise_security, false);
    assert.equal(bundle.claims.tamper_proof, false);
    assert.equal(bundle.claims.revoke, "eventual");
    assert.deepEqual(result.does_not_prove, [...EVIDENCE_CLAIMS.does_not_prove]);
    assert.ok(bundle.identities.every((i) => i.public_jwk && !i.private_jwk && !i.d));
    assert.equal(refuseOverclaimingBundle(bundle).ok, true);

    const verdict = await verifyEvidence(JSON.parse(JSON.stringify(bundle)));
    assert.equal(verdict.ok, true, verdict.reasons?.join("; "));
  });

  it("a bundle that would claim isolation_live is refused", async () => {
    loadEntityRules();
    reset();
    setUser(ALICE);
    const sr = createClient().asServiceRole;
    const wsId = seedWorkspace(ALICE);
    await seedSignedMission(sr, { workspaceId: wsId, owner: ALICE, goal: "honest log" });
    const ws = await sr.entities.Workspace.get(wsId);
    const result = await assembleWorkspaceEvidence(sr, {
      workspace: ws,
      email: ALICE.email,
    });
    const forged = {
      ...result.bundle,
      claims: { ...result.bundle.claims, isolation_live: true },
    };
    const refused = refuseOverclaimingBundle(forged);
    assert.equal(refused.ok, false);
    assert.equal(refused.status, 400);
    assert.match(refused.error, /overclaims/);

    const verify = await verifyEvidence(forged);
    assert.equal(verify.ok, false);
    assert.ok(verify.reasons.some((r) => /overclaims/.test(r)));
  });

  it("enterprise_security and tamper_proof overclaims are refused too", () => {
    for (const flag of ["enterprise_security", "tamper_proof"]) {
      const refused = refuseOverclaimingBundle({
        format: EVIDENCE_FORMAT,
        claims: { ...EVIDENCE_CLAIMS, [flag]: true },
      });
      assert.equal(refused.ok, false, flag);
    }
  });

  it("Bob cannot export Alice's mission by naming it", async () => {
    loadEntityRules();
    reset();
    setUser(ALICE);
    const sr = createClient().asServiceRole;
    const aliceWs = seedWorkspace(ALICE);
    const bobWs = seedWorkspace(BOB);
    const { mission } = await seedSignedMission(sr, {
      workspaceId: aliceWs,
      owner: ALICE,
      goal: "Alice secret",
    });
    const bobWorkspace = await sr.entities.Workspace.get(bobWs);
    const stolen = await assembleWorkspaceEvidence(sr, {
      workspace: bobWorkspace,
      email: BOB.email,
      missionId: mission.id,
    });
    assert.equal(stolen.ok, false);
    assert.equal(stolen.status, 404);
    assert.equal(stolen.error, "workspace not found");
  });
});

describe("OS evidence download — product door", () => {
  it("workspace action export_evidence sits behind 401 then tenant 404 then audit:read", () => {
    const entry = read("base44/functions/workspace/entry.js");
    const auth401 = entry.indexOf('if (!user?.email) return Response.json({ error: "Unauthorized" }, { status: 401 })');
    const action = entry.indexOf('if (action === "export_evidence")');
    assert.ok(auth401 >= 0, "unauthenticated 401 must exist");
    assert.ok(action > auth401, "export_evidence must run after the session 401");
    const blockStart = action;
    const next = entry.indexOf("\n    if (action ===", action + 1);
    const block = entry.slice(blockStart, next > 0 ? next : entry.length);
    assert.match(block, /evidenceExportAccess/);
    assert.match(block, /iam\("audit:read"/);
    assert.match(block, /assembleWorkspaceEvidence/);
    assert.doesNotMatch(block, /isolation_live:\s*true/);
    assert.doesNotMatch(block, /enterprise audit/i);
  });

  it("machines cannot request the founder download", () => {
    assert.equal(machineMayRequestAction("export_evidence"), false);
  });

  it("os-api sends export_evidence for this workspace", () => {
    const src = read("src/lib/os-api.js");
    assert.match(src, /action: "export_evidence"/);
    assert.match(src, /fetchEvidenceExport/);
  });

  it("fetchEvidenceExport is the workspace invoke the UI uses", async () => {
    const calls = [];
    const client = {
      functions: {
        invoke: async (name, data) => {
          calls.push({ name, data });
          return { data: { ok: true, bundle: { format: EVIDENCE_FORMAT } } };
        },
      },
    };
    const res = await fetchEvidenceExport(client, "ws-1");
    assert.equal(calls[0].name, "workspace");
    assert.equal(calls[0].data.action, "export_evidence");
    assert.equal(calls[0].data.workspace_id, "ws-1");
    assert.equal(res.ok, true);
  });
});

describe("OS evidence download — founder surface quotes does_not_prove", () => {
  it("Overview and Settings both offer Download evidence", () => {
    const overview = read("src/components/os/views/OverviewView.jsx");
    const settings = read("src/pages/Settings.jsx");
    const card = read("src/components/os/EvidenceDownload.jsx");
    assert.match(overview, /EvidenceDownload/);
    assert.match(settings, /EvidenceDownload/);
    assert.match(card, /Download evidence/);
    assert.match(card, /EVIDENCE_CLAIMS\.does_not_prove/);
    assert.match(card, /fetchEvidenceExport/);
  });

  it("the caption lists every does_not_prove line and invents no enterprise audit SKU", () => {
    const card = read("src/components/os/EvidenceDownload.jsx");
    for (const line of EVIDENCE_CLAIMS.does_not_prove) {
      assert.ok(
        card.includes("EVIDENCE_CLAIMS.does_not_prove"),
        "UI must quote the frozen does_not_prove list, not a paraphrase",
      );
      assert.ok(EVIDENCE_CLAIMS.does_not_prove.includes(line));
    }
    assert.match(card, /EVIDENCE_CLAIMS\.revoke/);
    assert.match(card, /EVIDENCE_CLAIMS\.d4_6/);
    assert.match(card, /Revoke is eventual/);
    assert.doesNotMatch(card, /enterprise audit/i);
    assert.doesNotMatch(card, /isolation LIVE/);
    assert.doesNotMatch(card, /tamper-proof/);
    const settings = read("src/pages/Settings.jsx");
    const overview = read("src/components/os/views/OverviewView.jsx");
    assert.doesNotMatch(settings, /enterprise audit/i);
    assert.doesNotMatch(overview, /enterprise audit/i);
  });
});

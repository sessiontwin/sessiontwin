/* GitHub webhook → advance wake path (signature + check_run.completed). */
import { registerFunction, reset, setUser, rules } from "./base44-fake.js";
import {
  verifyGitHubWebhookSignature,
  ensureWorkspaceWebhookSecret,
} from "../../base44/shared/github-webhook.js";

const ROOT = new URL("../../", import.meta.url);
for await (const f of Deno.readDir(new URL("base44/entities/", ROOT)))
  if (f.name.endsWith(".json")) rules.set(f.name.replace(".json",""), JSON.parse(await Deno.readTextFile(new URL(`base44/entities/${f.name}`,ROOT))).rls ?? {});

const H = new Map();
const real = Deno.serve;
for (const n of ["advance","verify","github-webhook"]) {
  const c = [];
  Deno.serve = (h) => { c.push(h); return { finished: Promise.resolve() }; };
  await import(new URL(`base44/functions/${n}/entry.js`, ROOT).href + `?v=${n}`);
  Deno.serve = real;
  H.set(n, c[0]);
  registerFunction(n, c[0]);
}

Deno.env.set("GITHUB_WEBHOOK_SECRET", "test-gh-webhook-secret");
Deno.env.set("GIT_TOKEN_ENCRYPTION_SECRET", "harness-webhook-key");
Deno.env.set("ALLOW_ANY_GITHUB_REPO", "1");
Deno.env.set("ALLOW_OPEN_INTERNAL", "1");
Deno.env.set("STWIN_SIGNING_JWK", JSON.stringify(await crypto.subtle.exportKey("jwk",(await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"])).privateKey)));

const ALICE = { email: "alice@example.com", id: "u1", role: "user" };
setUser(ALICE);
reset();

const sr = (await import("./base44-fake.js")).createClientFromRequest(new Request("http://x",{headers:{"x-user":JSON.stringify(ALICE)}})).asServiceRole;

const ws = await sr.entities.Workspace.create({
  name: "WH", slug: "wh", owner_email: ALICE.email, member_emails: [ALICE.email], plan: "pro",
});
const mission = await sr.entities.Mission.create({
  goal: "webhook wake test",
  status: "verifying",
  owner_email: ALICE.email,
  workspace_id: ws.id,
  workspace_member_emails: [ALICE.email],
  source: "cloud",
  executor: "agent://worker",
  verifier: "ci://github",
  repo: "acme/demo",
  head_sha: "deadbeef",
  pr_number: 7,
});
const contract = await sr.entities.Contract.create({
  mission_id: mission.id,
  owner_email: ALICE.email,
  checks: [{ id: "ci", description: "CI", kind: "ci_passes", spec: {} }],
  budget: { max_attempts: 2, max_steps: 20 },
  frozen_at: new Date().toISOString(),
});
await sr.entities.Mission.update(mission.id, { contract_id: contract.id });
await sr.entities.Step.create({
  mission_id: mission.id,
  owner_email: ALICE.email,
  seq: 1,
  kind: "edit",
  title: "edit",
  payload: { code: "x=1" },
});

async function signWith(body, secret) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `sha256=${hex}`;
}
const sign = (body) => signWith(body, "test-gh-webhook-secret");

const post = (body, sigHeader, event) => H.get("github-webhook")(
  new Request("http://fn/github-webhook", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": sigHeader,
      "X-GitHub-Event": event,
    },
    body,
  }),
);

let bad = 0;
const ck = (l, ok, d = "") => { console.log(`  ${ok ? "✓" : "✗"} ${l}${d ? ` — ${d}` : ""}`); if (!ok) bad++; };

console.log("\n── GitHub webhook entry ────────────────────────────────────");
const body = JSON.stringify({
  repository: { full_name: "acme/demo" },
  action: "completed",
  check_run: { head_sha: "deadbeef", status: "completed", conclusion: "success" },
});
const badSig = await H.get("github-webhook")(new Request("http://fn/github-webhook", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=00", "X-GitHub-Event": "check_run" },
  body,
}));
ck("rejects bad signature", badSig.status === 400);

const goodSig = await H.get("github-webhook")(new Request("http://fn/github-webhook", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Hub-Signature-256": await sign(body),
    "X-GitHub-Event": "check_run",
  },
  body,
}));
const whBody = await goodSig.json();
ck("accepts valid check_run", goodSig.status === 200 && whBody.received === true, JSON.stringify(whBody));
ck("matched verifying mission", whBody.missions >= 1, String(whBody.missions));

console.log("\n── GitHub PR → machine_queue enqueue ───────────────────────");
await sr.entities.Repository.create({
  workspace_id: ws.id,
  full_name: "acme/demo",
  status: "active",
  owner_email: ALICE.email,
});

const prBody = JSON.stringify({
  repository: { full_name: "acme/demo" },
  action: "opened",
  pull_request: {
    number: 42,
    title: "Fix race in claim",
    draft: false,
    head: { sha: "abc123ff" },
  },
});
const prRes = await H.get("github-webhook")(new Request("http://fn/github-webhook", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Hub-Signature-256": await sign(prBody),
    "X-GitHub-Event": "pull_request",
  },
  body: prBody,
}));
const prJson = await prRes.json();
ck("PR opened enqueues", prRes.status === 200 && prJson.ok === true && prJson.enqueued >= 1, JSON.stringify(prJson));

const queued = (await sr.entities.Mission.filter({ workspace_id: ws.id, status: "running" }, "-created_date", 20))
  .filter((m) => m.kind === "machine_queue" && Number(m.pr_number) === 42);
ck("machine_queue mission created", queued.length >= 1, queued[0]?.id || "none");
ck("PR metadata stamped", queued[0]?.head_sha === "abc123ff", String(queued[0]?.head_sha));

const draftBody = JSON.stringify({
  repository: { full_name: "acme/demo" },
  action: "opened",
  pull_request: { number: 43, title: "wip", draft: true, head: { sha: "d" } },
});
const draftRes = await H.get("github-webhook")(new Request("http://fn/github-webhook", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Hub-Signature-256": await sign(draftBody),
    "X-GitHub-Event": "pull_request",
  },
  body: draftBody,
}));
const draftJson = await draftRes.json();
ck("draft PR ignored", draftRes.status === 200 && draftJson.ignored === true && draftJson.reason === "draft_pr", JSON.stringify(draftJson));

const dupRes = await H.get("github-webhook")(new Request("http://fn/github-webhook", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Hub-Signature-256": await sign(prBody),
    "X-GitHub-Event": "pull_request",
  },
  body: prBody,
}));
const dupJson = await dupRes.json();
ck("duplicate PR open ignored", dupRes.status === 200 && dupJson.ignored === true && dupJson.reason === "already_open", JSON.stringify(dupJson));

console.log("\n── per-workspace secret: one tenant cannot forge another's ─");

/* The secret used to be one global value, which made a per-workspace hook
 * impossible AND meant one tenant's leaked secret forged another tenant's
 * events. Two workspaces, two secrets, two repos — signed through the real
 * function entry, not the helper. */
const ws2 = await sr.entities.Workspace.create({
  name: "WH2", slug: "wh2", owner_email: ALICE.email, member_emails: [ALICE.email], plan: "pro",
});
await sr.entities.Repository.create({
  workspace_id: ws2.id, full_name: "acme/other", status: "active", owner_email: ALICE.email,
});
const s1 = (await ensureWorkspaceWebhookSecret(sr, await sr.entities.Workspace.get(ws.id))).secret;
const s2 = (await ensureWorkspaceWebhookSecret(sr, await sr.entities.Workspace.get(ws2.id))).secret;
ck("each workspace minted its own secret", s1 !== s2 && s1.length === 64 && s2.length === 64);

const otherBody = JSON.stringify({
  repository: { full_name: "acme/other" },
  action: "completed",
  check_run: { head_sha: "nomatch", status: "completed", conclusion: "success" },
});

const ownRes = await post(otherBody, await signWith(otherBody, s2), "check_run");
const ownJson = await ownRes.json();
ck("workspace's own secret verifies its repo's event",
  ownRes.status === 200 && ownJson.verified_by === "workspace", JSON.stringify(ownJson));

// THE ATTACK: workspace 1 holds a perfectly valid secret and signs a
// well-formed event naming workspace 2's repository.
const forgedRes = await post(otherBody, await signWith(otherBody, s1), "check_run");
ck("another workspace's secret is rejected for that repo", forgedRes.status === 400,
  String(forgedRes.status));

// The operator fallback still verifies, so env-allowlisted repos and hooks
// added by hand keep working.
const envRes = await post(otherBody, await sign(otherBody), "check_run");
const envJson = await envRes.json();
ck("operator env secret still verifies (fallback intact)",
  envRes.status === 200 && envJson.verified_by === "operator_env", JSON.stringify(envJson));

// A verified delivery is the only thing that may claim events flow.
const stamped = (await sr.entities.Repository.filter({ workspace_id: ws2.id }, "-created_date", 5))[0];
ck("a verified delivery stamped webhook_last_event_at", Boolean(stamped?.webhook_last_event_at),
  String(stamped?.webhook_last_event_at));

console.log("\n"+"─".repeat(58));
console.log(bad === 0 ? "ALL PASSED — GitHub webhook wake + enqueue." : `${bad} FAILED`);
Deno.exit(bad === 0 ? 0 : 1);

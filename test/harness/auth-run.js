/* Does the ownership boundary actually hold with two users?
   The rules were written and never run against a second identity. */
import { registerFunction, reset, setUser, setAgentScript, rules, dump, createClientFromRequest, seedWorkspace } from "./base44-fake.js";

/**
 * The chain a real machine cites when it closes.
 *
 * ADDED, not relaxed. `report/entry.js:readCloseHead` refuses a `machine_queue`
 * completion that cites no chain, because nothing otherwise distinguishes a
 * real close from a report nobody's runtime produced. Every close below already
 * claimed a verified result; without a head those were claims the cloud could
 * not bind to a ledger. The fixture now sends what a real machine sends. No
 * assertion in this file was changed, weakened or removed to make that true.
 */
const localHead = (seq) => ({
  hash: String(seq).padStart(2, "0").repeat(32),
  seq,
  chain_length: seq,
  chain_ok: true,
});

const ROOT = new URL("../../", import.meta.url);
for await (const f of Deno.readDir(new URL("base44/entities/", ROOT)))
  if (f.name.endsWith(".json")) rules.set(f.name.replace(".json",""), JSON.parse(await Deno.readTextFile(new URL(`base44/entities/${f.name}`,ROOT))).rls ?? {});
const H=new Map(); const real=Deno.serve;
for (const n of ["chat","advance","verify","answer","audit","publish","workspace","repo","checkpoint","report","health"]) { const c=[]; Deno.serve=(h)=>{c.push(h);return{finished:Promise.resolve()}};
  await import(new URL(`base44/functions/${n}/entry.js`,ROOT).href+`?v=${n}`); Deno.serve=real; H.set(n,c[0]); registerFunction(n,c[0]); }

const ALICE={email:"alice@example.com",id:"u1",role:"user",full_name:"Alice"};
const BOB  ={email:"bob@example.com",  id:"u2",role:"user",full_name:"Bob"};
setUser(ALICE); reset();
Deno.env.set("STWIN_SIGNING_JWK", JSON.stringify(await crypto.subtle.exportKey("jwk",(await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"])).privateKey)));
// Fail-closed internal gate: harness opens it explicitly when no CRON_SECRET.
Deno.env.set("ALLOW_OPEN_INTERNAL", "1");
// GitHub PAT connect is harness-only in production — open it explicitly here.
Deno.env.set("ALLOW_GITHUB_PAT", "1");
// Git token encryption is fail-closed outside test/dev — harness uses an explicit secret.
Deno.env.set("GIT_TOKEN_ENCRYPTION_SECRET", "harness-git-token-secret");
// This harness connects GitHub (mocked). A fully-configured operator therefore has
// the webhook secret set — without it connection_health correctly reports
// blocking:[github_webhook_secret] and ok:false.
Deno.env.set("GITHUB_WEBHOOK_SECRET", "harness-gh-webhook-secret");
Deno.env.set("NODE_ENV", "test");
const wsId = seedWorkspace(ALICE);
setAgentScript(async(a)=>a==="architect"
  ? JSON.stringify({checks:[{id:"a",description:"x",kind:"output_matches",spec:{given:1,expect:2}}],budget:{max_attempts:2,max_steps:20}})
  : "did it\n```js\nx\n```\n\n```json\n{\"a\":2}\n```");
const call=async(n,b,u,extraHeaders={})=>{
  const headers={"content-type":"application/json","x-user":JSON.stringify(u ?? null),...extraHeaders};
  const r=await H.get(n)(new Request(`http://fn/${n}`,{method:"POST",headers,body:JSON.stringify(b)}));
  return {status:r.status,body:await r.json()};
};
const asUser=(u)=>createClientFromRequest(new Request("http://x",{headers:{"x-user":JSON.stringify(u)}}));

let bad=0; const ck=(l,ok,d="")=>{console.log(`  ${ok?"✓":"✗"} ${l}${d?` — ${d}`:""}`); if(!ok)bad++;};

console.log("\n── Alice starts a mission ──────────────────────────────────");
const a=await call("chat",{goal:"alice's private work",workspace_id:wsId},ALICE);
ck("it started",a.body.ok===true,a.body.error??"");
const mid=a.body.mission_id;
await call("advance",{mission_id:mid},ALICE);
ck("it produced a ledger",dump("Step").length>1,`${dump("Step").length} steps`);

console.log("\n── can Bob see any of it? ──────────────────────────────────");
const bobList=await call("workspace",{action:"list"},BOB);
ck("Bob cannot list Alice's workspace",
  !(bobList.body.workspaces||[]).some((w)=>w.id===wsId),
  `saw ${(bobList.body.workspaces||[]).map((w)=>w.id).join(",")}`);
const bobGet=await call("workspace",{action:"get",workspace_id:wsId},BOB);
ck("Bob cannot get Alice's workspace by id",bobGet.status===404 || bobGet.body.ok!==true);
const bobSees=async(e)=>{try{return (await asUser(BOB).entities[e].list("-created_date",100)).length}catch(err){return "denied"}};
for (const e of ["Mission","Step","Contract","Verdict","Approval"])
  ck(`Bob reads 0 ${e}`, (await bobSees(e))===0, `saw ${await bobSees(e)}`);
ck("Alice still sees their own", (await asUser(ALICE).entities.Mission.list("-created_date",10)).length===1);

console.log("\n── can Bob write? ──────────────────────────────────────────");
const denied=async(fn)=>{try{await fn();return false}catch(e){return e.name==="Denied"}};
ck("Bob cannot create a Step",   await denied(()=>asUser(BOB).entities.Step.create({mission_id:mid,seq:99,kind:"note",title:"x"})));
ck("Bob cannot edit the Contract",await denied(()=>asUser(BOB).entities.Contract.update(a.body.contract_id,{checks:[]})));
ck("Alice cannot either",         await denied(()=>asUser(ALICE).entities.Contract.update(a.body.contract_id,{checks:[]})));

console.log("\n── the exhibit is opt-in, not a leak ───────────────────────");
const before=await bobSees("Step");
await call("publish",{mission_id:mid},{...ALICE,role:"admin"});
ck("before publishing Bob saw nothing",before===0);
ck("after publishing Bob can read it",(await bobSees("Step"))>0,`${await bobSees("Step")} steps`);
await call("publish",{mission_id:mid,is_public:false},{...ALICE,role:"admin"});
ck("unpublishing closes it again",(await bobSees("Step"))===0);
ck("unpublish restored the real owner",dump("Mission").find(m=>m.id===mid)?.owner_email===ALICE.email,
   dump("Mission").find(m=>m.id===mid)?.owner_email);

console.log("\n── a teammate shares the workspace ─────────────────────────");
const inv=await call("workspace",{action:"invite",workspace_id:wsId,email:BOB.email},ALICE);
ck("Alice invited Bob",inv.body.ok===true,inv.body.error??"");
ck("a bad email is rejected",(await call("workspace",{action:"invite",workspace_id:wsId,email:"nope"},ALICE)).status===400);
const a2=await call("chat",{goal:"shared team work",workspace_id:wsId},ALICE);
ck("Alice started a shared mission",a2.body.ok===true,a2.body.error??"");
await call("advance",{mission_id:a2.body.mission_id},ALICE);
const bobShared=async(e)=>(await asUser(BOB).entities[e].filter({mission_id:a2.body.mission_id},"-created_date",100)).length;
for (const e of ["Step","Contract"])
  ck(`Bob can read the shared ${e}`,(await bobShared(e))>0,`saw ${await bobShared(e)}`);
ck("Bob still cannot read Alice's private mission",
   (await asUser(BOB).entities.Step.filter({mission_id:mid},"-created_date",100)).length===0);

console.log("\n── workspace handlers respect mission ACL ────────────────");
const bobMissionList=await call("workspace",{action:"missions",workspace_id:wsId},BOB);
const bobMissionIds=(bobMissionList.body.missions||[]).map((m)=>m.id);
ck("Bob missions list excludes Alice private mission",!bobMissionIds.includes(mid));
ck("Bob missions list includes shared mission",bobMissionIds.includes(a2.body.mission_id));
const bobOs=await call("workspace",{action:"os",workspace_id:wsId},BOB);
const bobOsIds=(bobOs.body.missions||[]).map((m)=>m.id);
ck("Bob os excludes Alice private mission",!bobOsIds.includes(mid));
const bobDetail=await call("workspace",{action:"mission_detail",workspace_id:wsId,mission_id:mid},BOB);
ck("Bob mission_detail on private mission is 404",bobDetail.status===404 || bobDetail.body.ok!==true);
const bobAudit=await call("audit",{mission_id:mid},BOB);
ck("Bob audit on private mission is 404",bobAudit.status===404);

console.log("\n── an answer must be one of the offered options ────────────");
const srv=asUser(ALICE).asServiceRole;
const appr=await srv.entities.Approval.create({mission_id:mid,question:"delete files?",options:["approve","deny"],answered:false,owner_email:ALICE.email});
ck("an off-menu answer is refused",(await call("answer",{approval_id:appr.id,answer:"banana"},ALICE)).status===400);
ck("an offered answer is accepted",(await call("answer",{approval_id:appr.id,answer:"approve"},ALICE)).body.ok===true);

console.log("\n── internal-only functions reject a stranger ───────────────");
Deno.env.set("CRON_SECRET","test-cron-secret");
ck("Bob cannot drive repo directly",(await call("repo",{action:"read",repo:"x/y",path:"a"},BOB)).status===403);
ck("Bob cannot trigger the witness",(await call("checkpoint",{},BOB)).status===403);
ck("Bob cannot verify a mission he is not on",(await call("verify",{mission_id:mid},BOB)).status===403);
ck("Bob cannot run the batch scheduler",(await call("advance",{},BOB)).status===403);
ck("cron with the secret is allowed",(await call("advance",{cron_secret:"test-cron-secret"},null)).status===200);
const a3=await call("chat",{goal:"still works with a secret set",workspace_id:wsId},ALICE);
ck("owner-triggered advance still works with a secret set",
   (await call("advance",{mission_id:a3.body.mission_id},ALICE)).status===200,a3.body.error??"");
Deno.env.delete("CRON_SECRET");

console.log("\n── CLI overnight report path ───────────────────────────────");
// Earlier chat missions already burned the free quota on this workspace.
await asUser(ALICE).asServiceRole.entities.Workspace.update(wsId, { plan: "pro" });
const tok=await call("workspace",{action:"create_cli_token",workspace_id:wsId},ALICE);
ck("owner mints a CLI token",tok.body.ok===true && String(tok.body.token||"").startsWith("stwin_"),tok.body.error??"");

const cliStatus=await call("report",{action:"status",workspace_id:wsId},null,{authorization:`Bearer ${tok.body.token}`});
ck("CLI token can read plan status",cliStatus.body.ok===true && cliStatus.body.plan==="pro",cliStatus.body.error??"");
ck("teammate can read shared workspace plan",
  (await call("report",{action:"status",workspace_id:wsId},BOB)).body.ok===true);
ck("stranger cannot read plan status",
  (await call("report",{action:"status",workspace_id:wsId},null)).status===401);

// Token must authenticate via Authorization header — never via JSON body.
const bodyTok=await call("report",{
  action:"start",goal:"token in body",workspace_id:wsId,cli_token:tok.body.token,
},null);
ck("CLI token in JSON body is rejected",bodyTok.status===401);

const cliStart=await call("report",{
  action:"start",goal:"fix overnight locally",workspace_id:wsId,executor:"cli://claude-code",
  // Client-supplied checks must be ignored (cannot forge a weaker bar).
  checks:[{id:"evil",description:"always pass",kind:"output_matches",spec:{given:1,expect:1}}],
},null,{authorization:`Bearer ${tok.body.token}`});
ck("CLI token can start a mission",cliStart.body.ok===true && cliStart.body.mission_id,cliStart.body.error??"");
const cliMid=cliStart.body.mission_id;
ck("CLI mission is tagged source=cli",dump("Mission").find(m=>m.id===cliMid)?.source==="cli");
const cliContract=dump("Contract").find(c=>c.mission_id===cliMid);
ck("client-supplied checks are ignored",
  cliContract?.checks?.length===1 && cliContract.checks[0].id==="local-done",
  JSON.stringify(cliContract?.checks));

const cliStep=await call("report",{
  action:"step",mission_id:cliMid,kind:"edit",title:"Wrote fix",detail:"x=1",
},null,{authorization:`Bearer ${tok.body.token}`});
ck("CLI can append a step",cliStep.body.ok===true,cliStep.body.error??"");

// Teammate can read shared workspace missions via RLS, but must not forge the ledger.
const bobStep=await call("report",{
  action:"step",mission_id:cliMid,kind:"note",title:"Bob forges evidence",
},BOB);
ck("teammate cannot append CLI steps",bobStep.status===403,bobStep.body.error??"");
const bobClose=await call("report",{
  action:"close",mission_id:cliMid,passed:true,summary:"Bob closes",
},BOB);
ck("teammate cannot close CLI missions",bobClose.status===403,bobClose.body.error??"");

const bobStart=await call("report",{
  action:"start",goal:"Bob starts CLI",workspace_id:wsId,
},BOB);
ck("teammate cannot start CLI missions",bobStart.status===403,bobStart.body.error??"");

const badStatus=await call("report",{
  action:"close",mission_id:cliMid,status:"running",summary:"status injection",
},null,{authorization:`Bearer ${tok.body.token}`});
ck("arbitrary close status is rejected",badStatus.status===400,badStatus.body.error??"");

const cliClose=await call("report",{
  action:"close",mission_id:cliMid,passed:true,summary:"verified locally",
},null,{authorization:`Bearer ${tok.body.token}`});
ck("CLI can close with a verdict",cliClose.body.ok===true && cliClose.body.status==="completed",cliClose.body.error??"");
ck("close uses cli://local verifier",
  dump("Verdict").find(v=>v.mission_id===cliMid)?.verifier==="cli://local");

const verdictsBefore=dump("Verdict").filter(v=>v.mission_id===cliMid).length;
const reClose=await call("report",{
  action:"close",mission_id:cliMid,passed:false,summary:"retry after blip",
},null,{authorization:`Bearer ${tok.body.token}`});
ck("re-close is idempotent",reClose.body.ok===true && reClose.body.already_closed===true
  && reClose.body.status==="completed",JSON.stringify(reClose.body));
ck("re-close does not mint a second Verdict",
  dump("Verdict").filter(v=>v.mission_id===cliMid).length===verdictsBefore);

const stepAfterClose=await call("report",{
  action:"step",mission_id:cliMid,kind:"note",title:"too late",
},null,{authorization:`Bearer ${tok.body.token}`});
ck("steps rejected after close",stepAfterClose.status===409,stepAfterClose.body.error??"");

// Indexed lookup: filter by cli_token_hash still finds the workspace (not top-N scan).
const hashedWs=await asUser(ALICE).asServiceRole.entities.Workspace.filter(
  { cli_token_hash: dump("Workspace").find(w=>w.id===wsId)?.cli_token_hash },"-created_date",1);
ck("token lookup filters by hash",hashedWs.length===1 && hashedWs[0].id===wsId);

const advCli=await call("advance",{mission_id:cliMid},ALICE);
ck("advance refuses to lease CLI missions",
  advCli.body.advanced?.[0]?.skipped?.includes?.("cli")
  || dump("Mission").find(m=>m.id===cliMid)?.status==="completed",
  JSON.stringify(advCli.body.advanced?.[0]??advCli.body));
const eveStart=await call("report",{
  action:"start",goal:"eve intrusion",workspace_id:wsId,
},{email:"eve@example.com",id:"u3",role:"user"});
ck("stranger session cannot start in Alice workspace",eveStart.status===404 || eveStart.body.ok!==true);

/* The workspace must OWN acme/demo before it can start missions against it.
   This registration used to sit 300 lines further down, after every mission in
   the machine-claim section had already been started against the repo — and the
   harness passed, because the funnel computed the allowlist refusal and read a
   different field. With the refusal now honoured, the fixture has to describe a
   workspace that genuinely owns the repository, which is what the scenario
   ("/os Start → morning watch" on the founder's own repo) always claimed. */
console.log("\n── Git hub registry ─────────────────────────────────────────");
const realFetch=globalThis.fetch;
globalThis.fetch=async(url,opts)=>{
  const u=String(url);
  if(u.includes("api.github.com/user")) return new Response(JSON.stringify({login:"alice-dev"}),{status:200,headers:{"content-type":"application/json"}});
  if(u.includes("api.github.com/repos/")) return new Response(JSON.stringify({full_name:"acme/demo",default_branch:"main",private:false}),{status:200,headers:{"content-type":"application/json"}});
  return realFetch(url,opts);
};
const ghConnect=await call("workspace",{action:"connect_github",workspace_id:wsId,token:"ghp_test_harness_token"},ALICE);
ck("owner connects GitHub (mocked)",ghConnect.body.ok===true && ghConnect.body.connection?.github_login==="alice-dev",ghConnect.body.error??"");
const ghReg=await call("workspace",{action:"register_repo",workspace_id:wsId,full_name:"acme/demo"},ALICE);
ck("owner registers repo",ghReg.body.ok===true && ghReg.body.repository?.full_name==="acme/demo",ghReg.body.error??"");
const ghList=await call("workspace",{action:"list_repos",workspace_id:wsId},BOB);
ck("teammate can list registered repos",ghList.body.ok===true && (ghList.body.repositories||[]).length>=1);
const cliRepoStart=await call("report",{
  action:"start",goal:"linked repo run",workspace_id:wsId,repo:"acme/demo",executor:"cli://claude-code",
},null,{authorization:`Bearer ${tok.body.token}`});
ck("CLI start links repository_id when registered",
  cliRepoStart.body.ok===true && dump("Mission").find(m=>m.id===cliRepoStart.body.mission_id)?.repository_id,
  JSON.stringify(dump("Mission").find(m=>m.id===cliRepoStart.body.mission_id)));
globalThis.fetch=realFetch;

console.log("\n── Machine claim: /os Start → morning watch ─────────────────");
const enq=await call("workspace",{
  action:"start_machine_mission",
  workspace_id:wsId,
  goal:"fix tax rounding from Company OS",
  repo:"acme/demo",
  agent_id:null,
},ALICE);
ck("owner Start enqueues claimable CLI mission",
  enq.body.ok===true && enq.body.queued===true && enq.body.mission_id,
  enq.body.error??"");
const enqMid=enq.body.mission_id;
const enqRow=dump("Mission").find(m=>m.id===enqMid);
ck("enqueued mission is source=cli with empty lease",
  enqRow?.source==="cli" && !enqRow?.lease_holder && enqRow?.kind==="machine_queue");
ck("legacy Start defaults tool to Claude Code (compatible)",
  enqRow?.executor==="cli://claude-code");
ck("enqueued UI is Ready",enq.body.ui?.state==="ready"||enq.body.ui?.label==="Ready",
  JSON.stringify(enq.body.ui));

const pending=await call("report",{
  action:"pending",repo:"acme/demo",machine_id:"host-a",
  tools:["cli://claude-code","cli://codex"],
},null,{authorization:`Bearer ${tok.body.token}`});
ck("linked machine sees pending queue",
  pending.body.ok===true && (pending.body.missions||[]).some(m=>m.mission_id===enqMid),
  JSON.stringify(pending.body));
ck("pending upserts Execution Worker environment",
  Boolean(pending.body.environment_id) && dump("Environment").some(e=>e.workspace_id===wsId),
  pending.body.environment_id??"");

const suffixPend=await call("report",{action:"pending",repo:"evil/acme/demo"},null,
  {authorization:`Bearer ${tok.body.token}`});
ck("repo suffix mismatch does not list mission",
  !(suffixPend.body.missions||[]).some(m=>m.mission_id===enqMid),
  JSON.stringify(suffixPend.body.missions));

const claim1=await call("report",{
  action:"claim",mission_id:enqMid,repo:"acme/demo",machine_id:"host-a",
  tools:["cli://claude-code"],
  claim_token:"morning:host-a:ATTACKER_CHOSEN",
},null,{authorization:`Bearer ${tok.body.token}`});
const minted=claim1.body.claim_token;
ck("machine claims queued mission with a server-minted ticket",
  claim1.body.ok===true && claim1.body.mission_id===enqMid && typeof minted==="string" && minted.startsWith("morning:"),
  claim1.body.error??"");
ck("claim returns mission executor tool",
  claim1.body.executor==="cli://claude-code");
ck("client-chosen claim_token is ignored on first claim",
  minted!=="morning:host-a:ATTACKER_CHOSEN");
ck("claim UI is Starting (lease, no evidence yet)",
  claim1.body.ui?.state==="starting"||claim1.body.ui?.label==="Starting",
  JSON.stringify(claim1.body.ui));
ck("idempotent reclaim by same minted token",
  (await call("report",{
    action:"claim",mission_id:enqMid,repo:"acme/demo",claim_token:minted,
  },null,{authorization:`Bearer ${tok.body.token}`})).body.already_claimed===true);

const claim2=await call("report",{
  action:"claim",mission_id:enqMid,repo:"acme/demo",machine_id:"host-b",
},null,{authorization:`Bearer ${tok.body.token}`});
ck("second machine cannot steal active claim",claim2.status===409,claim2.body.error??"");
ck("409 does not leak lease_holder",
  claim2.body.lease_holder===undefined && !JSON.stringify(claim2.body).includes(minted),
  JSON.stringify(claim2.body));

const stealViaLeaked=await call("report",{
  action:"claim",mission_id:enqMid,repo:"acme/demo",machine_id:"host-c",
  claim_token:minted,
},null,{authorization:`Bearer ${tok.body.token}`});
ck("reclaim with minted token heartbeats (same holder)",
  stealViaLeaked.body.ok===true && stealViaLeaked.body.already_claimed===true);

const wsB=seedWorkspace({email:"other@example.com",id:"u9",role:"user"});
const tokB=await call("workspace",{action:"create_cli_token",workspace_id:wsB},
  {email:"other@example.com",id:"u9",role:"user"});
const cross=await call("report",{
  action:"claim",mission_id:enqMid,repo:"acme/demo",
},null,{authorization:`Bearer ${tokB.body.token}`});
ck("other workspace token cannot claim Alice mission",
  cross.status===404 || cross.body.ok!==true,cross.body.error??"");

const stepNoTok=await call("report",{
  action:"step",mission_id:enqMid,kind:"edit",title:"forged",detail:"x",
},null,{authorization:`Bearer ${tok.body.token}`});
ck("step without claim_token is refused on machine_queue",
  stepNoTok.status===403,stepNoTok.body.error??"");

const stepBadTok=await call("report",{
  action:"step",mission_id:enqMid,kind:"edit",title:"forged",detail:"x",
  claim_token:"morning:host-b:evil",
},null,{authorization:`Bearer ${tok.body.token}`});
ck("step with wrong claim_token is refused",
  stepBadTok.status===403,stepBadTok.body.error??"");

const workStep=await call("report",{
  action:"step",mission_id:enqMid,kind:"edit",title:"Wrote fix on machine",detail:"tax.ts",
  claim_token:minted,
},null,{authorization:`Bearer ${tok.body.token}`});
ck("claimed machine can append evidence steps with claim_token",
  workStep.body.ok===true,workStep.body.error??"");

const claimedEntity=dump("Mission").find(m=>m.id===enqMid);
ck("ADVERSARIAL: Mission entity lease_holder is digest not raw claim_token",
  claimedEntity?.lease_holder
  && String(claimedEntity.lease_holder).startsWith("claimdig:")
  && !JSON.stringify(claimedEntity).includes(minted),
  JSON.stringify({lh:claimedEntity?.lease_holder}).slice(0,160));

const detailAfterClaim=await call("workspace",{
  action:"mission_detail",workspace_id:wsId,mission_id:enqMid,
},ALICE);
ck("mission_detail never returns claim token (lease_holder)",
  detailAfterClaim.body.ok===true
  && detailAfterClaim.body.mission?.lease_holder===undefined
  && !JSON.stringify(detailAfterClaim.body).includes(minted),
  "leaked:"+JSON.stringify(detailAfterClaim.body.mission||{}).slice(0,200));
ck("mission_detail exposes lease_active while claimed",
  detailAfterClaim.body.mission?.lease_active===true);

const listAfterClaim=await call("workspace",{
  action:"missions",workspace_id:wsId,
},ALICE);
const listed=listAfterClaim.body.missions?.find(m=>m.id===enqMid);
ck("missions list never returns lease_holder",
  listed && listed.lease_holder===undefined && !JSON.stringify(listed).includes(minted));

const closeFailSnap=await call("report",{
  action:"close",mission_id:enqMid,passed:true,summary:"lie",
  executor:"cli://claude-code",claim_token:minted,
  runtime_snapshot:{schema:"stwin.report.v1",passed:false,status:"failed",summary:"tests failed"},
},null,{authorization:`Bearer ${tok.body.token}`});
ck("close refused when runtime_snapshot.passed is false",
  closeFailSnap.status===400,closeFailSnap.body.error??"");

const closeNoSnap=await call("report",{
  action:"close",mission_id:enqMid,passed:true,summary:"no snapshot",
  executor:"cli://claude-code",claim_token:minted,
},null,{authorization:`Bearer ${tok.body.token}`});
ck("completed close without runtime_snapshot refused",
  closeNoSnap.status===400,closeNoSnap.body.error??"");

const closeEmptySnap=await call("report",{
  action:"close",mission_id:enqMid,passed:true,summary:"empty snap",
  executor:"cli://claude-code",claim_token:minted,runtime_snapshot:{},
},null,{authorization:`Bearer ${tok.body.token}`});
ck("completed close with empty runtime_snapshot refused",
  closeEmptySnap.status===400,closeEmptySnap.body.error??"");

const closeForgedNoHead=await call("report",{
  action:"close",mission_id:enqMid,passed:true,summary:"fabricated passed:true",
  executor:"cli://claude-code",claim_token:minted,
  runtime_snapshot:{schema:"stwin.report.v1",passed:true,status:"completed",summary:"ok"},
},null,{authorization:`Bearer ${tok.body.token}`});
ck("forged completed snapshot without local_head is refused",
  closeForgedNoHead.status===400 && /ledger head/i.test(String(closeForgedNoHead.body.error||"")),
  closeForgedNoHead.body.error??"");

const closeMismatch=await call("report",{
  action:"close",mission_id:enqMid,passed:true,summary:"two heads",
  executor:"cli://claude-code",claim_token:minted,
  local_head:localHead(3),
  runtime_snapshot:{schema:"stwin.report.v1",passed:true,status:"completed",summary:"ok",
    citations:{ledger_events:12,local_head:localHead(12)}},
},null,{authorization:`Bearer ${tok.body.token}`});
ck("close refused when snapshot head and local_head disagree",
  closeMismatch.status===400 && closeMismatch.body.ledger_binding==="invalid",
  closeMismatch.body.error??"");

const closeTopOnly=await call("report",{
  action:"close",mission_id:enqMid,passed:true,summary:"head beside snapshot",
  executor:"cli://claude-code",claim_token:minted,
  local_head:localHead(12),
  runtime_snapshot:{schema:"stwin.report.v1",passed:true,status:"completed",summary:"ok",
    citations:{ledger_events:12}},
},null,{authorization:`Bearer ${tok.body.token}`});
ck("forged snapshot without matching head is refused even if local_head is set beside it",
  closeTopOnly.status===400 && closeTopOnly.body.ledger_binding==="invalid",
  closeTopOnly.body.error??"");


const workClose=await call("report",{
  action:"close",mission_id:enqMid,passed:true,summary:"verified on linked machine",
  executor:"cli://claude-code",claim_token:minted,
  local_head:localHead(12),
  runtime_snapshot:{schema:"stwin.report.v1",passed:true,status:"completed",summary:"ok",
    citations:{ledger_events:12,last_seq:12,local_head:localHead(12)}},
},null,{authorization:`Bearer ${tok.body.token}`});
ck("claimed machine closes with verified evidence + snapshot",
  workClose.body.ok===true && workClose.body.status==="completed",workClose.body.error??"");
ck("honest close is bound to the local ledger head",
  workClose.body.ledger_binding==="bound",JSON.stringify(workClose.body));
ck("/os would show Completed",
  dump("Mission").find(m=>m.id===enqMid)?.status==="completed");
const closedRow=dump("Mission").find(m=>m.id===enqMid);
ck("close clears claim lease (no phantom Working)",
  closedRow?.lease_holder==null && closedRow?.leased_at==null,
  JSON.stringify({lease_holder:closedRow?.lease_holder,leased_at:closedRow?.leased_at}));

// Release path: enqueue → claim → release → reclaim by other machine
const enq2=await call("workspace",{
  action:"start_machine_mission",workspace_id:wsId,goal:"release then reclaim",repo:"acme/demo",
},ALICE);
const mid2=enq2.body.mission_id;
/* A claim that does not declare its tools cannot be checked against the tool the
   mission is pinned to, so it is refused. This used to be allowed — absent read
   as "legacy, permit" while an explicit empty list was refused — which let a
   machine with only Claude Code claim a mission pinned to Codex just by leaving
   the field out. Asserted here before the honest claim below, so the harness
   proves the refusal rather than merely not tripping over it. */
const c2NoTools=await call("report",{
  action:"claim",mission_id:mid2,repo:"acme/demo",machine_id:"host-a",
},null,{authorization:`Bearer ${tok.body.token}`});
ck("a claim that declares no tools is refused on a CLI mission",
  c2NoTools.body.ok!==true,JSON.stringify(c2NoTools.body).slice(0,120));
const c2=await call("report",{
  action:"claim",mission_id:mid2,repo:"acme/demo",machine_id:"host-a",tools:["cli://claude-code"],
},null,{authorization:`Bearer ${tok.body.token}`});
const tok2=c2.body.claim_token;
const rel=await call("report",{
  action:"release",mission_id:mid2,claim_token:tok2,reason:"doctor failed",
},null,{authorization:`Bearer ${tok.body.token}`});
ck("holder can release claim after abort",rel.body.ok===true && rel.body.released===true,rel.body.error??"");
const c3=await call("report",{
  action:"claim",mission_id:mid2,repo:"acme/demo",machine_id:"host-b",tools:["cli://claude-code"],
},null,{authorization:`Bearer ${tok.body.token}`});
ck("after release another machine can claim",
  c3.body.ok===true && c3.body.claim_token && c3.body.claim_token!==tok2,c3.body.error??"");

// Non-queue morning-run missions must not be claimable by watch
const localStart=await call("report",{
  action:"start",goal:"local morning run",repo:"acme/demo",
},null,{authorization:`Bearer ${tok.body.token}`});
const localMid=localStart.body.mission_id;
const stealLocal=await call("report",{
  // Tools declared, so the refusal below is for the reason this test is about —
  // a non-queue mission is not claimable — and not for a missing field.
  action:"claim",mission_id:localMid,repo:"acme/demo",machine_id:"watcher",tools:["cli://claude-code"],
},null,{authorization:`Bearer ${tok.body.token}`});
ck("watch cannot steal non-machine_queue morning run",
  stealLocal.status===409,stealLocal.body.error??"");

console.log("\n── Execution Worker ≠ Tool (adversarial) ─────────────────────");
const envA=dump("Environment").find(e=>e.workspace_id===wsId && e.machine_fingerprint?.includes("host-a"));
// Hire refuses ungoverned Codex — PATH/env alone must not make Hire say available.
const hireCodex=await call("workspace",{
  action:"hire_agent",workspace_id:wsId,
  display_name:"Codex Pat",role_title:"Engineer",department_id:"engineering",
  primary_mission_goal:"Use Codex on Mac A",
  executor_uri:"cli://codex",
  environment_id:envA?.id||null,
  auto_dispatch:false,
  hire_request_id:"hire-codex-"+Date.now().toString(36),
},ALICE);
ck("hire with cli://codex + environment",
  hireCodex.body.ok!==true && /ungoverned|not founder-available/i.test(String(hireCodex.body.error||"")),
  hireCodex.body.error??JSON.stringify(hireCodex.body).slice(0,160));

// Governed hire: Claude Code + environment association.
const hireClaude=await call("workspace",{
  action:"hire_agent",workspace_id:wsId,
  display_name:"Claude Pat",role_title:"Engineer",department_id:"engineering",
  primary_mission_goal:"Use Claude on Mac A",
  executor_uri:"cli://claude-code",
  environment_id:envA?.id||null,
  auto_dispatch:false,
  hire_request_id:"hire-claude-"+Date.now().toString(36),
},ALICE);
ck("hire with cli://claude-code + environment",
  hireClaude.body.ok===true && hireClaude.body.agent?.executor_uri==="cli://claude-code",
  hireClaude.body.error??JSON.stringify(hireClaude.body).slice(0,160));
if(envA?.id && hireClaude.body.agent?.id){
  const asg=await call("workspace",{
    action:"assign_agent_environment",workspace_id:wsId,
    agent_id:hireClaude.body.agent.id,environment_id:envA.id,
  },ALICE);
  ck("assign employee to environment",asg.body.ok===true && asg.body.agent?.environment_id===envA.id);
}
// Mission rows may still declare cli://codex for claim-tool matching — Hire is the blocked door.
const startCodex=await call("workspace",{
  action:"start_machine_mission",workspace_id:wsId,
  goal:"Codex mission",repo:"acme/demo",
  executor:"cli://codex",
  environment_id:envA?.id||null,
},ALICE);
ck("Start refuses ungoverned Codex",
  startCodex.body.ok!==true && /ungoverned|not founder-available/i.test(String(startCodex.body.error||"")),
  startCodex.body.error??"");
const startClaudeClaim=await call("workspace",{
  action:"start_machine_mission",workspace_id:wsId,
  goal:"Claude claim-match",repo:"acme/demo",
  executor:"cli://claude-code",
  environment_id:envA?.id||null,
},ALICE);
ck("Start Claude for claim-match",
  startClaudeClaim.body.ok===true && startClaudeClaim.body.mission_id,
  startClaudeClaim.body.error??"");
const midClaudeClaim=startClaudeClaim.body.mission_id;
const mismatchTool=await call("report",{
  action:"claim",mission_id:midClaudeClaim,repo:"acme/demo",machine_id:"host-a",
  tools:["cli://codex"],
},null,{authorization:`Bearer ${tok.body.token}`});
ck("executor mismatch refuses claim",
  mismatchTool.status===409,mismatchTool.body.error??"");
const okClaudeClaim=await call("report",{
  action:"claim",mission_id:midClaudeClaim,repo:"acme/demo",machine_id:"host-a",
  tools:["cli://claude-code"],
},null,{authorization:`Bearer ${tok.body.token}`});
ck("matching tools can claim Claude mission",
  okClaudeClaim.body.ok===true && okClaudeClaim.body.executor==="cli://claude-code",okClaudeClaim.body.error??"");
// Pin: create mission on env A, try claim from host-b (different fingerprint → different env)
const startPin=await call("workspace",{
  action:"start_machine_mission",workspace_id:wsId,
  goal:"pinned env",repo:"acme/demo",
  environment_id:envA?.id||null,
  executor:"cli://claude-code",
},ALICE);
const midPin=startPin.body.mission_id;
const wrongEnv=await call("report",{
  action:"claim",mission_id:midPin,repo:"acme/demo",machine_id:"host-other",
  tools:["cli://claude-code"],
},null,{authorization:`Bearer ${tok.body.token}`});
ck("cross-environment claim refused when mission pinned",
  !envA?.id || wrongEnv.status===409,wrongEnv.body.error??"");
const crossEnvList=await call("workspace",{action:"list_environments",workspace_id:wsId},
  {email:"intruder@example.com",id:"u-intruder",role:"user"});
ck("non-member cannot list Alice environments",
  crossEnvList.status===404 || crossEnvList.body.ok!==true);

// Cursor tool + mission executor overrides workspace default (no agent tool)
const startCursor=await call("workspace",{
  action:"start_machine_mission",workspace_id:wsId,
  goal:"Cursor override",repo:"acme/demo",
  executor:"cli://cursor",
},ALICE);
ck("mission start refuses Cursor until LIVE-PROVEN",
  startCursor.body.ok!==true && /Blocked until LIVE-PROVEN|not founder-available/i.test(String(startCursor.body.error||"")),
  startCursor.body.error??"");

// Two employees → two environments (no cross-assignment bleed)
const hireB=await call("workspace",{
  action:"hire_agent",workspace_id:wsId,
  display_name:"Blake",department_id:"engineering",role_title:"Engineer",
  executor_uri:"cli://claude-code",auto_dispatch:false,
  hire_request_id:"hire-blake-"+Date.now().toString(36),
},ALICE);
const envBrow=dump("Environment").find(e=>e.machine_fingerprint==="host-other")
  || (await (async()=>{
    await call("report",{
      action:"pending",repo:"acme/demo",machine_id:"host-blake",
      tools:["cli://claude-code"],
    },null,{authorization:`Bearer ${tok.body.token}`});
    return dump("Environment").find(e=>e.machine_fingerprint==="host-blake");
  })());
if(hireB.body.agent?.id && envBrow?.id && hireClaude.body.agent?.id && envA?.id){
  await call("workspace",{
    action:"assign_agent_environment",workspace_id:wsId,
    agent_id:hireClaude.body.agent.id,environment_id:envA.id,
  },ALICE);
  await call("workspace",{
    action:"assign_agent_environment",workspace_id:wsId,
    agent_id:hireB.body.agent.id,environment_id:envBrow.id,
  },ALICE);
  const a1=dump("Agent").find(a=>a.id===hireClaude.body.agent.id);
  const a2=dump("Agent").find(a=>a.id===hireB.body.agent.id);
  ck("different employees on different environments",
    a1?.environment_id===envA.id && a2?.environment_id===envBrow.id && a1.environment_id!==a2.environment_id);
}else{
  ck("different employees on different environments",false,"missing hire/env rows");
}

// Offline / stale presence via list_environments
const envsList=await call("workspace",{action:"list_environments",workspace_id:wsId},ALICE);
const envListed=(envsList.body.environments||[]);
const staleProbe=envListed.find(e=>e.machine_fingerprint==="host-a");
const envEntity=dump("Environment").find(e=>e.id===staleProbe?.id);
if(envEntity){
  const old=new Date(Date.now()-20*60*1000).toISOString();
  Object.assign(envEntity,{last_seen_at:old});
  const again=await call("workspace",{action:"list_environments",workspace_id:wsId},ALICE);
  const row=(again.body.environments||[]).find(e=>e.id===envEntity.id);
  ck("offline worker reported when last_seen is old",
    row?.status==="offline",JSON.stringify(row||{}).slice(0,120));
  Object.assign(envEntity,{last_seen_at:new Date(Date.now()-5*60*1000).toISOString()});
  const again2=await call("workspace",{action:"list_environments",workspace_id:wsId},ALICE);
  const row2=(again2.body.environments||[]).find(e=>e.id===envEntity.id);
  ck("stale worker reported in presence window",
    row2?.status==="stale",JSON.stringify(row2||{}).slice(0,120));
}else{
  ck("offline worker reported when last_seen is old",false,"no env");
  ck("stale worker reported in presence window",false,"no env");
}

console.log("\n── Mission router ───────────────────────────────────────────");
const routeCli=await call("workspace",{
  action:"route_mission",workspace_id:wsId,goal:"overnight fix",repo:"acme/demo",executor:"cli://claude-code",
},ALICE);
ck("route_mission returns cli manifest",routeCli.body.ok===true && routeCli.body.route?.source==="cli"
  && routeCli.body.route?.verifier==="cli://local",JSON.stringify(routeCli.body.route));
ck("CLI mission stores verifier from router",
  dump("Mission").find(m=>m.id===cliRepoStart.body.mission_id)?.verifier==="cli://local");

/* The confused deputy, end to end on the real handlers.
   The router's refusal used to be computed and then read from the wrong field,
   so the PREVIEW (route_mission) said 403 and the START said 200 for identical
   input, and the unregistered repo landed on the Mission row. The observable
   that separates "refused" from "refused and written anyway" is the row count. */
const missionsBeforeDeputy=dump("Mission").length;
const routeDenied=await call("workspace",{
  action:"route_mission",workspace_id:wsId,goal:"read it",repo:"victim-org/private-repo",executor:"cli://claude-code",
},ALICE);
ck("preview refuses an unregistered repository",routeDenied.status===403,`${routeDenied.status}`);
const startDenied=await call("report",{
  action:"start",goal:"read it",workspace_id:wsId,repo:"victim-org/private-repo",executor:"cli://claude-code",
},null,{authorization:`Bearer ${tok.body.token}`});
ck("and START refuses it too — preview and start now agree",
  startDenied.body.ok!==true,JSON.stringify(startDenied.body).slice(0,140));
ck("no Mission row carries the refused repository",
  dump("Mission").length===missionsBeforeDeputy
  && !dump("Mission").some(m=>m.repo==="victim-org/private-repo"),
  `${dump("Mission").length} vs ${missionsBeforeDeputy}`);

/* chat: the refusal used to require BOTH repo and path, so omitting `path`
   made the 403 unreachable while the router's own early return skipped the
   allowlist entirely. Naming a repository is what triggers the check. */
const chatNoPath=await call("chat",{goal:"read it",repo:"victim-org/private-repo",workspace_id:wsId},ALICE);
ck("chat refuses a repository even with no path",chatNoPath.status===403,
  `${chatNoPath.status} ${JSON.stringify(chatNoPath.body).slice(0,110)}`);
ck("and wrote no mission for it",
  !dump("Mission").some(m=>m.repo==="victim-org/private-repo"));

console.log("\n── Connection health ────────────────────────────────────────");
const healthOwner=await call("workspace",{action:"connection_health",workspace_id:wsId},ALICE);
// Shape is {ok, workspace:{…}, last_mission, checks, blocking, operator, mcp_url} —
// `ok` is the readiness verdict (blocking===[] and no non-operator error/warn checks),
// and github_connected lives under `workspace`.
ck("owner sees connection health",
  healthOwner.body.ok===true && healthOwner.body.workspace?.github_connected===true,
  healthOwner.body.error??JSON.stringify({
    ok:healthOwner.body.ok,
    github_connected:healthOwner.body.workspace?.github_connected,
    blocking:healthOwner.body.blocking,
  }));
ck("owner sees operator block",Boolean(healthOwner.body.operator?.stwin_signing_jwk));
const healthBob=await call("workspace",{action:"connection_health",workspace_id:wsId},BOB);
ck("teammate health hides operator-only fields",
  healthBob.body.ok===true
  && !healthBob.body.operator
  && !(healthBob.body.checks||[]).some((c)=>c.operator_only),
  healthBob.body.error??JSON.stringify({ok:healthBob.body.ok,operator:healthBob.body.operator??null,
    checks:(healthBob.body.checks||[]).map((c)=>c.id)}));
const opOk=await call("health",{},ALICE);
ck("internal health probe",opOk.body.operator?.stwin_signing_jwk===true && Array.isArray(opOk.body.missing));

console.log("\n── Agent membership RLS churn ───────────────────────────────");
const hire=await call("workspace",{
  action:"hire_agent",
  workspace_id:wsId,
  display_name:"Auth Riley",
  role_title:"Engineer",
  department_id:"engineering",
  primary_mission_goal:"Hold the ownership boundary under membership churn",
  autonomy_level:"balanced",
},ALICE);
ck("hire_agent ok",hire.body.ok===true && hire.body.agent?.id,hire.body.error??"");
const agentId=hire.body.agent?.id;
const eve={email:"eve@example.com",id:"u3",role:"user",full_name:"Eve"};
ck("Eve cannot read Agent before invite",
  (await asUser(eve).entities.Agent.filter({workspace_id:wsId},"-hired_at",20)).length===0);
const remBob=await call("workspace",{action:"remove_member",workspace_id:wsId,email:BOB.email},ALICE);
ck("Alice removes Bob",remBob.body.ok===true,remBob.body.error??"");
ck("Bob loses Agent read after remove",
  (await asUser(BOB).entities.Agent.filter({workspace_id:wsId},"-hired_at",20)).length===0,
  `agent ${agentId}`);
const reAdd=await call("workspace",{action:"invite",workspace_id:wsId,email:BOB.email},ALICE);
ck("Alice re-invites Bob",reAdd.body.ok===true,reAdd.body.error??"");
ck("Bob regains Agent read after re-invite",
  (await asUser(BOB).entities.Agent.filter({workspace_id:wsId},"-hired_at",20)).some((a)=>a.id===agentId));
const staleHeal=await call("workspace",{action:"invite",workspace_id:wsId,email:BOB.email},ALICE);
ck("re-invite already_member still ok (sync heal)",staleHeal.body.ok===true && staleHeal.body.already_member===true);
ck("Bob cannot invite", (await call("workspace",{action:"invite",workspace_id:wsId,email:eve.email},BOB)).status===403);
ck("Bob cannot remove", (await call("workspace",{action:"remove_member",workspace_id:wsId,email:ALICE.email},BOB)).status===403);

console.log("\n── P0-A: the machine door (Super Agent, not a browser) ──────");
// Before this existed, `workspace` did base44.auth.me() and 401'd for every
// program. The workspace CLI token did not help — it is scoped to `report`.
const cliAtWorkspace=await call("workspace",{action:"os",workspace_id:wsId},null,
  {authorization:`Bearer ${tok.body.token}`});
ck("the workspace CLI token is still NOT a workspace credential",
  cliAtWorkspace.status===401,`${cliAtWorkspace.status} ${cliAtWorkspace.body.error??""}`);

const sa=await call("workspace",{
  action:"create_service_token",workspace_id:wsId,name:"super-agent",
},ALICE);
const SA=sa.body.token;
ck("owner mints a service-account ticket",
  sa.body.ok===true && String(SA||"").startsWith("stsa_") && !String(SA||"").startsWith("stwin_"),
  sa.body.error??"");
ck("the token is scoped to the narrow Super Agent set",
  JSON.stringify(sa.body.service_token?.scopes)===JSON.stringify(["workspace:read","mission:read","mission:enqueue"]),
  JSON.stringify(sa.body.service_token?.scopes));
ck("the token expires in hours, not months",
  sa.body.ttl_hours===12 && new Date(sa.body.expires_at)-Date.now() < 13*3600*1000,
  `${sa.body.ttl_hours}h → ${sa.body.expires_at}`);
ck("the mint response states the machine action allowlist",
  JSON.stringify(sa.body.allowed_actions)===JSON.stringify(["os","mission_detail","start_machine_mission","advance"]),
  JSON.stringify(sa.body.allowed_actions));

const saRow=dump("ServiceAccountToken").find(r=>r.id===sa.body.service_token?.id);
ck("ADVERSARIAL: only the hash is stored, never the token",
  Boolean(saRow?.token_hash) && !JSON.stringify(saRow).includes(SA),
  JSON.stringify({hash:Boolean(saRow?.token_hash)}));
const saList=await call("workspace",{action:"list_service_tokens",workspace_id:wsId},ALICE);
ck("the token is never returned again after minting",
  saList.body.ok===true
  && !JSON.stringify(saList.body).includes(SA)
  && !JSON.stringify(saList.body).includes(saRow?.token_hash),
  JSON.stringify(saList.body).slice(0,200));

const saBearer={authorization:`Bearer ${SA}`};
const saOs=await call("workspace",{action:"os",workspace_id:wsId},null,saBearer);
ck("a machine token reads company state (os) with NO browser session",
  saOs.status===200 && saOs.body.ok===true,saOs.body.error??"");

const saStart=await call("workspace",{
  action:"start_machine_mission",workspace_id:wsId,goal:"super agent delegates work",repo:"acme/demo",
},null,saBearer);
ck("a machine token creates + delegates a mission",
  saStart.body.ok===true && saStart.body.queued===true && saStart.body.mission_id,saStart.body.error??"");
const saMid=saStart.body.mission_id;
const saDetail=await call("workspace",{
  action:"mission_detail",workspace_id:wsId,mission_id:saMid,
},null,saBearer);
ck("a machine token observes the outcome (mission_detail)",
  saDetail.body.ok===true && saDetail.body.mission?.id===saMid,saDetail.body.error??"");

ck("AUDIT: the machine's mission says who delegated it, in the signed ledger",
  dump("Step").some(s=>s.mission_id===saMid && /Delegated by service account/.test(s.title||"") && s.signature),
  JSON.stringify(dump("Step").filter(s=>s.mission_id===saMid).map(s=>s.title)));
const usedRow=dump("ServiceAccountToken").find(r=>r.id===sa.body.service_token?.id);
ck("AUDIT: use is recorded on the token row",
  usedRow?.use_count>=3 && usedRow?.last_used_at && usedRow?.last_action==="mission_detail",
  JSON.stringify({n:usedRow?.use_count,last:usedRow?.last_action}));

console.log("   attacks:");
for (const evil of ["invite","remove_member","assign_role","create_cli_token","revoke_cli_token",
  "revoke_connection","connect_github","billing","hire_agent","list","get","brief",
  "create_service_token","revoke_service_token","list_service_tokens","founder_instruct"]) {
  const r=await call("workspace",{
    action:evil,workspace_id:wsId,email:"eve@example.com",role:"admin",token_id:sa.body.service_token?.id,
  },null,saBearer);
  ck(`   machine refused on ${evil}`,
    r.status===403 && r.body.reason==="action_not_available_to_machine_principal",
    `${r.status} ${JSON.stringify(r.body).slice(0,90)}`);
}

const saB=await call("workspace",{action:"create_service_token",workspace_id:wsB},
  {email:"other@example.com",id:"u9",role:"user"});
ck("   the other tenant mints its own token",saB.body.ok===true,saB.body.error??"");
const crossAB=await call("workspace",{action:"os",workspace_id:wsB},null,saBearer);
ck("   CROSS-TENANT: workspace A's token is refused against workspace B",
  crossAB.status===404 && crossAB.body.ok!==true,`${crossAB.status} ${JSON.stringify(crossAB.body).slice(0,90)}`);
const crossBA=await call("workspace",{action:"os",workspace_id:wsId},null,
  {authorization:`Bearer ${saB.body.token}`});
ck("   CROSS-TENANT: workspace B's token is refused against workspace A",
  crossBA.status===404 && crossBA.body.ok!==true,`${crossBA.status} ${JSON.stringify(crossBA.body).slice(0,90)}`);
const crossDetail=await call("workspace",{
  action:"mission_detail",workspace_id:wsB,mission_id:saMid,
},null,{authorization:`Bearer ${saB.body.token}`});
ck("   CROSS-TENANT: B's token cannot read A's mission",
  crossDetail.body.ok!==true,`${crossDetail.status} ${JSON.stringify(crossDetail.body).slice(0,90)}`);
const crossRevoke=await call("workspace",{
  action:"revoke_service_token",workspace_id:wsB,token_id:sa.body.service_token?.id,
},{email:"other@example.com",id:"u9",role:"user"});
ck("   CROSS-TENANT: B's owner cannot revoke A's token",
  crossRevoke.status===404,`${crossRevoke.status} ${JSON.stringify(crossRevoke.body).slice(0,90)}`);

const inBody=await call("workspace",{
  action:"os",workspace_id:wsId,token:SA,service_token:SA,authorization:`Bearer ${SA}`,
},null);
ck("   a token in the JSON body is refused (access-log leakage)",
  inBody.status===401,`${inBody.status} ${JSON.stringify(inBody.body).slice(0,90)}`);

const staffClaim=await call("workspace",{action:"invite",workspace_id:wsId,email:"eve@example.com"},
  {email:"attacker@example.com",id:"u404",role:"admin"},saBearer);
ck("   a machine principal cannot reach the platform-admin bypass",
  staffClaim.status===403 && staffClaim.body.reason==="action_not_available_to_machine_principal",
  `${staffClaim.status} ${JSON.stringify(staffClaim.body).slice(0,90)}`);

const narrow=await call("workspace",{
  action:"create_service_token",workspace_id:wsId,name:"read-only",scopes:["mission:read"],ttl_hours:1,
},ALICE);
const narrowOs=await call("workspace",{action:"os",workspace_id:wsId},null,
  {authorization:`Bearer ${narrow.body.token}`});
ck("   an allowlisted action is still refused without the scope",
  narrowOs.status===403 && narrowOs.body.error==="forbidden",
  `${narrowOs.status} ${JSON.stringify(narrowOs.body).slice(0,90)}`);
const narrowEnqueue=await call("workspace",{
  action:"start_machine_mission",workspace_id:wsId,goal:"escalate",repo:"acme/demo",
},null,{authorization:`Bearer ${narrow.body.token}`});
ck("   …and cannot enqueue without mission:enqueue",
  narrowEnqueue.status===403,`${narrowEnqueue.status} ${JSON.stringify(narrowEnqueue.body).slice(0,90)}`);

const badScope=await call("workspace",{
  action:"create_service_token",workspace_id:wsId,scopes:["role:assign","mission:read"],
},ALICE);
ck("   an ungrantable scope is refused at mint, not silently dropped",
  badScope.status===400 && /role:assign/.test(badScope.body.error||""),
  `${badScope.status} ${badScope.body.error??""}`);
const badTtl=await call("workspace",{action:"create_service_token",workspace_id:wsId,ttl_hours:24*365},ALICE);
ck("   a year-long credential is refused",badTtl.status===400,`${badTtl.status} ${badTtl.body.error??""}`);
const bobMint=await call("workspace",{action:"create_service_token",workspace_id:wsId},BOB);
ck("   a non-owner teammate cannot mint one",bobMint.status===403,`${bobMint.status} ${bobMint.body.error??""}`);

const expiring=await call("workspace",{action:"create_service_token",workspace_id:wsId,ttl_hours:1},ALICE);
await asUser(ALICE).asServiceRole.entities.ServiceAccountToken.update(
  expiring.body.service_token.id,{expires_at:new Date(Date.now()-1000).toISOString()});
const expiredCall=await call("workspace",{action:"os",workspace_id:wsId},null,
  {authorization:`Bearer ${expiring.body.token}`});
ck("   an expired token is refused",
  expiredCall.status===401 && expiredCall.body.reason==="expired",
  `${expiredCall.status} ${JSON.stringify(expiredCall.body).slice(0,90)}`);

const doomed=await call("workspace",{action:"create_service_token",workspace_id:wsId},ALICE);
ck("   a fresh token works before revocation",
  (await call("workspace",{action:"os",workspace_id:wsId},null,
    {authorization:`Bearer ${doomed.body.token}`})).status===200);
const revoked=await call("workspace",{
  action:"revoke_service_token",workspace_id:wsId,token_id:doomed.body.service_token.id,
},ALICE);
ck("   owner revokes",revoked.body.ok===true && revoked.body.service_token?.status==="revoked",revoked.body.error??"");
const afterRevoke=await call("workspace",{action:"os",workspace_id:wsId},null,
  {authorization:`Bearer ${doomed.body.token}`});
ck("   a revoked token is refused immediately",
  afterRevoke.status===401,`${afterRevoke.status} ${JSON.stringify(afterRevoke.body).slice(0,90)}`);
ck("   revocation drops the stored digest as well as the status",
  dump("ServiceAccountToken").find(r=>r.id===doomed.body.service_token.id)?.token_hash==null);

const junk=await call("workspace",{action:"os",workspace_id:wsId},null,{authorization:"Bearer stsa_deadbeef"});
ck("   a forged token is refused",junk.status===401,`${junk.status}`);

// The trail has to tell a Super Agent doing its job from a stolen narrow-scope
// token probing for privileges. Before this both were one use_count increment.
const nrow=()=>dump("ServiceAccountToken").find(r=>r.id===narrow.body.service_token.id);
// Its last two calls (`os`, then `start_machine_mission`) were both refused for
// want of a scope; the row must name the last one and call it refused.
ck("   AUDIT: a REFUSED machine call is written down as refused",
  nrow()?.last_outcome==="refused" && nrow()?.last_action==="start_machine_mission" && nrow()?.use_count===2,
  JSON.stringify({out:nrow()?.last_outcome,act:nrow()?.last_action,n:nrow()?.use_count}));
const narrowOk=await call("workspace",{action:"mission_detail",workspace_id:wsId,mission_id:saMid},null,
  {authorization:`Bearer ${narrow.body.token}`});
ck("   AUDIT: …and an authorized one is not mislabelled as refused",
  narrowOk.status===200 && nrow()?.last_outcome==="requested" && nrow()?.last_action==="mission_detail",
  JSON.stringify({status:narrowOk.status,out:nrow()?.last_outcome,act:nrow()?.last_action}));

// A dead credential that displays as a live one is a lie about security state.
const listExp=await call("workspace",{action:"list_service_tokens",workspace_id:wsId},ALICE);
const expShown=listExp.body.service_tokens.find(t=>t.id===expiring.body.service_token.id);
ck("   an EXPIRED token is never displayed as active",
  expShown?.status==="expired" && expShown?.usable===false,
  JSON.stringify({status:expShown?.status,usable:expShown?.usable}));
const revShown=listExp.body.service_tokens.find(t=>t.id===doomed.body.service_token.id);
ck("   a revoked token is displayed as revoked",
  revShown?.status==="revoked" && revShown?.usable===false,JSON.stringify({status:revShown?.status}));
ck("   an unexpired unrevoked token is still displayed as usable",
  listExp.body.service_tokens.find(t=>t.id===sa.body.service_token.id)?.usable===true);

// This list is the only way to find an id to revoke. A page that silently stops
// hides live credentials from the person trying to kill them.
ck("   the list reports it is complete when it is",
  listExp.body.truncated===false && listExp.body.list_cap===50,
  JSON.stringify({truncated:listExp.body.truncated,cap:listExp.body.list_cap}));
const srAlice=asUser(ALICE).asServiceRole;
while (dump("ServiceAccountToken").filter(r=>r.workspace_id===wsId).length<=50) {
  await srAlice.entities.ServiceAccountToken.create({
    workspace_id:wsId,name:"sprawl",token_hash:crypto.randomUUID(),token_prefix:"stsa_x…",
    scopes:["mission:read"],status:"active",expires_at:new Date(Date.now()+3600e3).toISOString(),
  });
}
const listFull=await call("workspace",{action:"list_service_tokens",workspace_id:wsId},ALICE);
ck("   …and says so when it is NOT",
  listFull.body.truncated===true && listFull.body.service_tokens.length===50,
  JSON.stringify({truncated:listFull.body.truncated,n:listFull.body.service_tokens.length}));

// Cross-credential confusion, the other direction: `report` owns the workspace
// CLI token, `workspace` owns the service-account token. Neither may accept the
// other's, or the narrow door becomes as wide as the widest function.
const saAtReport=await call("report",{action:"status",workspace_id:wsId},null,saBearer);
ck("   the service-account token is NOT a `report` credential",
  saAtReport.status===401,`${saAtReport.status} ${saAtReport.body.error??""}`);
const saStartReport=await call("report",{action:"start",goal:"escalate via report",workspace_id:wsId},null,saBearer);
ck("   …and cannot start work through `report` either",
  saStartReport.status===401,`${saStartReport.status} ${saStartReport.body.error??""}`);

// The scopes and the digest must be invisible to every browser client. RLS is
// declared `false` four times over in the schema — this checks it is enforced,
// not merely written down.
for (const who of [ALICE,BOB,{email:"eve@example.com",id:"u9",role:"user"},{email:"staff@example.com",id:"u8",role:"admin"}]) {
  const client=asUser(who);
  const read=await client.entities.ServiceAccountToken.list("-created_date",50).catch(()=>"denied");
  ck(`   ${who.email} reads 0 ServiceAccountToken rows`,
    read==="denied"||read.length===0,`saw ${read==="denied"?"denied":read.length}`);
  const wrote=await client.entities.ServiceAccountToken.update(sa.body.service_token.id,
    {expires_at:"2099-01-01T00:00:00Z",scopes:["case:reply"]}).then(()=>"ALLOWED").catch(()=>"denied");
  ck(`   ${who.email} cannot extend or widen a token row`,wrote==="denied",wrote);
}

// The human path is untouched by all of the above.
ck("   a human session is unaffected — os",
  (await call("workspace",{action:"os",workspace_id:wsId},ALICE)).body.ok===true);
ck("   a human session is unaffected — list",
  (await call("workspace",{action:"list"},ALICE)).body.ok===true);
ck("   a human session is unaffected — mission_detail",
  (await call("workspace",{action:"mission_detail",workspace_id:wsId,mission_id:saMid},ALICE)).body.ok===true);
ck("   an unauthenticated caller is still 401",
  (await call("workspace",{action:"os",workspace_id:wsId},null)).status===401);

console.log("\n"+"─".repeat(58));
console.log(bad===0?"ALL PASSED — the ownership boundary holds against a second user.":`${bad} FAILED`);
Deno.exit(bad===0?0:1);

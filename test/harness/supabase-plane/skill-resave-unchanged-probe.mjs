/**
 * RE-SAVING A SKILL WITH THE SAME BYTES MUST NOT MINT A VERSION.
 *
 * `skill_create` upserts on (workspace_id, slug). The column comment on
 * `skills.version` (20260830090000_a_skill_upsert_bumps_a_version.sql) promises
 * a bump "when the instruction bytes change" — and ACCEPTANCE-23 criterion 22's
 * L3 reads "the skill's version rose after the ruling" as proof the
 * instruction changed. A version minted over identical text would let that
 * pass with nothing behind it. Driven through the REAL handler
 * (workspace-probe-kit.mjs); the stored row is read back from the fake's
 * tables (`dump("skills")`), never trusted from the response alone.
 *
 * Every case seeds ONE row at version 3 with a fixed, old `updated_at`, calls
 * `skill_create` once, and reports the response plus the row before and after.
 *
 *   · same / same_padded — active row, identical (trimmed) bytes
 *   · body / title / trigger — active row, exactly one field differs
 *   · retired_same — RETIRED row, identical bytes: revival is a real write
 *   · fresh — a slug that never existed
 *
 * Prints one JSON object; a throw is a harness failure (exit 1).
 *
 *   deno run -A test/harness/supabase-plane/skill-resave-unchanged-probe.mjs
 */
import { dump, resetSupabaseFake, seedSkill, seedWorkspace } from "./supabase-fake.js";
import { loadWorkspaceHandler, workspaceCaller } from "./workspace-probe-kit.mjs";

const handler = await loadWorkspaceHandler("skill-resave-unchanged-probe");
const call = workspaceCaller(handler);
const OWNER = "founder@example.com";
const OLD = "2020-01-01T00:00:00.000Z";
const SKILL = { slug: "house-style", title: "House style", trigger: "before writing copy", body: "Short sentences." };

const view = (r) => r && { version: r.version, status: r.status, updated_at: r.updated_at, title: r.title, trigger: r.trigger, body: r.body, retired_at: r.retired_at ?? null };
const stored = (wsId, slug) => view(dump("skills").find((r) => r.workspace_id === wsId && r.slug === slug) || null);

async function run({ seeded = true, status = "active", input = {} }) {
  resetSupabaseFake();
  const ws = seedWorkspace({ owner_email: OWNER, member_emails: [OWNER], plan: "founder" });
  if (seeded) {
    seedSkill(ws.id, {
      ...SKILL, status, version: 3, updated_at: OLD,
      ...(status === "retired" ? { retired_at: OLD } : {}),
    });
  }
  const before = stored(ws.id, SKILL.slug);
  const res = await call({ action: "skill_create", workspace_id: ws.id, ...SKILL, ...input }, OWNER);
  return {
    status: res.status,
    ok: res.body.ok ?? null,
    created: res.body.created ?? null,
    unchanged: res.body.unchanged ?? null,
    response_version: res.body.skill?.version ?? null,
    before,
    after: stored(ws.id, SKILL.slug),
    rows: dump("skills").length,
  };
}

console.log(JSON.stringify({
  same: await run({}),
  same_padded: await run({ input: {
    title: `  ${SKILL.title}\n`, trigger: `\t${SKILL.trigger}  `, body: `\n\n${SKILL.body}   \n`,
  } }),
  body: await run({ input: { body: "Short sentences. No adverbs." } }),
  title: await run({ input: { title: "House style (v2)" } }),
  trigger: await run({ input: { trigger: "before writing any copy" } }),
  retired_same: await run({ status: "retired" }),
  fresh: await run({ seeded: false }),
}));

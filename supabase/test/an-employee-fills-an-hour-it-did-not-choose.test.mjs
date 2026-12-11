/**
 * AN EMPLOYEE FILLS AN HOUR THE FOUNDER DECLARED — IT DOES NOT CHOOSE ONE.
 *
 * THE DEFECT (measured 2026-09-06). `social_post_create` was behind
 * `requireOwnerMutation`, and `createSocialPost` had exactly ONE caller in the
 * product: `src/pages/OS.runtime.jsx:902`, the founder's own button. So a social
 * employee could write a post and had no way to put it on the calendar. The
 * publish pipe — 17 actions, a pg_cron clock, image and video upload, four
 * networks — began at the founder's click and not at the employee.
 *
 * FOUNDER RULING 2026-09-06 reversed the stated intent of
 * `20260822140000_social_slot.sql:6` ("founder still writes every post").
 * `social:fill_slot` is the narrow shape it takes.
 *
 * WHAT THIS SUITE GUARDS, and it is the half that can rot: the scope must not
 * become a general posting permission. A machine may send `use_next_slot`; a
 * machine that sends `scheduled_at` is choosing the hour, and that is the
 * founder's. If a later edit drops that distinction the scope silently becomes
 * "post whenever you like", which is the permission nobody agreed to.
 */
import { it } from "node:test";
import { describe } from "../../test/loud-describe.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KNOWN_SCOPES } from "../functions/_shared/iam.ts";

const SRC = readFileSync(new URL("../functions/workspace/index.ts", import.meta.url), "utf8");
const BLOCK = SRC.slice(
  SRC.indexOf('if (action === "social_post_create")'),
  SRC.indexOf('const composed = composeSocialPost('),
);

describe("an employee fills an hour it did not choose", () => {
  it("the scope exists and is named, not a floating string", () => {
    assert.ok(KNOWN_SCOPES.includes("social:fill_slot"),
      "social:fill_slot is not in KNOWN_SCOPES — requireScope would still pass it, "
      + "but nothing would list it for a founder deciding what to grant");
  });

  it("the block asks for that scope, and only for a service token", () => {
    assert.match(BLOCK, /auth\.mode === "service_token"/,
      "a machine path that does not check the mode would let a browser session in");
    assert.match(BLOCK, /requireScope\(auth, "social:fill_slot"\)/);
  });

  it("THE LINE THAT MATTERS: a machine sending scheduled_at is refused", () => {
    /* The whole difference between filling a slot and choosing one. Deleting
     * this condition turns a narrow scope into "post at any time I like". */
    assert.match(BLOCK, /!body\.use_next_slot \|\| body\.scheduled_at/,
      "the machine path no longer refuses an arbitrary scheduled_at — the scope "
      + "has become a general posting permission");
    assert.match(BLOCK, /machine_must_use_slot/);
  });

  it("the founder's own path is untouched — the user still may pick any time", () => {
    assert.match(BLOCK, /requireOwnerMutation\(auth, action, workspace\)/,
      "the owner branch is gone: this change was supposed to ADD a caller, not "
      + "replace the founder's");
  });

  it("the refusal tells the employee what to send instead", () => {
    assert.match(BLOCK, /use_next_slot; scheduled_at is the founder's/,
      "a refusal that does not name the way out is a dead end");
  });
});

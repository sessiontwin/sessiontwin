/*
 * "DEV: PASTE ACCESS TOKEN" IS A DEVELOPER'S DOOR: DEV BUILD, NOT SELF-HOST, LOCALHOST.
 *
 * Stranger walk 2026-10-29: the self-host office's /login offered a stranger
 * "Dev: paste access token", gated on the hostname alone. The browser half
 * (the self-host office shows 0, a developer's dev server 1) is E7 in
 * test/the-self-host-door-closes-behind-them.test.js. This file pins the two
 * decisions it rests on, including every input that would make them stop being
 * a check (rule 11): a production build (`dev` false), the self-host office's
 * flag with stray spaces, a `door` value that is not exactly "1", a host that
 * is not this machine, and no argument at all.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { devTokenDoor } from "../scripts/dev-plane.mjs";
import { devTokenDoorShown } from "../src/lib/connect.js";

test("devTokenDoor: the self-host office never gets the door; a developer's dev server does", () => {
  assert.equal(devTokenDoor({ SESSIONTWIN_SELFHOST_OFFICE: "1" }).shown, false);
  assert.equal(devTokenDoor({ SESSIONTWIN_SELFHOST_OFFICE: " 1 " }).shown, false);
  assert.equal(devTokenDoor({ SESSIONTWIN_SELFHOST_OFFICE: "yes" }).shown, false);
  assert.equal(devTokenDoor({ SESSIONTWIN_SELFHOST_OFFICE: "" }).shown, true);
  assert.equal(devTokenDoor({}).shown, true);
});

test("devTokenDoorShown: only DEV, door exactly \"1\", on localhost", () => {
  assert.equal(devTokenDoorShown({ dev: true, door: "1", host: "localhost" }), true);
  assert.equal(devTokenDoorShown({ dev: true, door: "1", host: "127.0.0.1" }), true);
  assert.equal(devTokenDoorShown({ dev: false, door: "1", host: "localhost" }), false, "a production build (hosted or served locally) showed it");
  assert.equal(devTokenDoorShown({ dev: "true", door: "1", host: "localhost" }), false);
  assert.equal(devTokenDoorShown({ dev: true, door: "", host: "localhost" }), false, "the self-host office showed it");
  assert.equal(devTokenDoorShown({ dev: true, door: " 1", host: "localhost" }), false);
  assert.equal(devTokenDoorShown({ dev: true, door: "1", host: "office.example.com" }), false);
  assert.equal(devTokenDoorShown({}), false);
  assert.equal(devTokenDoorShown(), false);
});

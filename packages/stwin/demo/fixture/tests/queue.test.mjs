import { test } from "node:test";
import assert from "node:assert/strict";

import * as queue from "../src/jobs/queue.mjs";
import * as records from "../src/store/records.mjs";
import * as bytes from "../src/util/bytes.mjs";

test("a job survives the queue", () => {
  const job = { name: "reindex", every: "1h" };
  assert.deepEqual(queue.dequeue(queue.enqueue(job)), job);
});

test("a stored job's message decodes", () => {
  assert.deepEqual(queue.dequeue(records.loadJob().message), { name: "nightly", every: "24h" });
});

test("a job's size is its encoded length", () => {
  assert.equal(queue.sizeOf({ a: 1 }), 7);
});

test("bytes round-trip through hex and base64", () => {
  assert.equal(bytes.hex(bytes.utf8("hi")), "6869");
  assert.equal(bytes.fromBase64("aGk=").toString("utf8"), "hi");
});

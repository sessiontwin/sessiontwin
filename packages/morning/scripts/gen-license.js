#!/usr/bin/env node
/** Generate a paid license key (HMAC — requires MORNING_LICENSE_SECRET or LICENSE_SIGNING_SECRET). */
import { randomBytes, createHmac } from "node:crypto";

const secret = process.env.MORNING_LICENSE_SECRET || process.env.LICENSE_SIGNING_SECRET || "";
if (!secret) {
  console.error(
    "error: set MORNING_LICENSE_SECRET or LICENSE_SIGNING_SECRET before minting a license key",
  );
  process.exit(1);
}

const body = randomBytes(16).toString("hex"); // 32 chars
const mac = createHmac("sha256", secret)
  .update(`morning-v1:${body}`)
  .digest("hex")
  .slice(0, 16);
console.log("morn_" + body + mac);

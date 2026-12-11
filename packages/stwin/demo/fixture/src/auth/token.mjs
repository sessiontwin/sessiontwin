// Session tokens.

import { randomBytes } from "node:crypto";

export const SECRET_LENGTH = 16;

export function issue(subject) {
  return { sub: subject, secret: randomBytes(SECRET_LENGTH / 2).toString("hex") };
}

// The bytes a token is signed with. A fresh token carries its secret as text.
// A token row read back from the database carries only the secret's length
// (see store/records.mjs) and gets zeroed space of that size, which the vault
// fills in later.
export function secretBytes(token) {
  return new Buffer(token.secret);
}

export function encode(token) {
  return new Buffer(JSON.stringify({ sub: token.sub }), "utf8").toString("base64url");
}

export function decode(text) {
  return JSON.parse(new Buffer(text, "base64url").toString("utf8"));
}

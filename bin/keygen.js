#!/usr/bin/env node
/**
 * Generate the runtime's signing identity.
 *
 * The private half goes into a Base44 secret, which functions can read and
 * entity rules can never expose. It is printed once, here, and never stored by
 * this script — if it were written to a file next to the repo it would end up
 * committed by somebody, eventually, and the whole guarantee rests on the
 * backend not holding it.
 */
import { generateIdentity, fingerprint } from "../base44/shared/sign.js";

const { publicJwk, privateKey } = await generateIdentity();
const jwk = await crypto.subtle.exportKey("jwk", privateKey);
const id = await fingerprint(publicJwk);

console.log(`
signer fingerprint
  ${id}

install it (the value must stay on one line):

  base44 secrets set STWIN_SIGNING_JWK '${JSON.stringify(jwk)}'

for local runs:

  export STWIN_SIGNING_JWK='${JSON.stringify(jwk)}'

This is printed once and not saved anywhere. If you lose it, generate a new one —
steps signed by the old key will then read as "no registered key for signer", which
is the correct outcome rather than a bug: the ledger cannot vouch for a key nobody has.
`);

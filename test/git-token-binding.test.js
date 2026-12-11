/**
 * G-10 — AEAD binding on stored provider tokens.
 *
 * The finding: AES-GCM proves a ciphertext was made with the key, never that it
 * belongs to the row it sits on. Every connection in the deployment shares one
 * `GIT_TOKEN_ENCRYPTION_SECRET`, so a blob lifted off Alice's GitConnection and
 * pasted onto Bob's decrypted cleanly — Bob's missions would then act on GitHub
 * as Alice. A confused deputy that no tag catches, because the blob is
 * authentic; it is only in the wrong place.
 *
 * These tests are the attack, not the algorithm: relocation must fail, tampering
 * must fail, and the migration must not disconnect anyone who connected before
 * the binding existed.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  encryptGitToken,
  decryptGitToken,
  decryptGitTokenDetailed,
  decryptAndUpgradeGitToken,
  gitConnectionTokenContext,
  mailConnectionTokenContext,
  isLegacyGitTokenCiphertext,
  GIT_TOKEN_SCHEME,
} from "../base44/shared/git-token.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const ALICE_WS = "ws-alice-0001";
const BOB_WS = "ws-bob-0002";
const PAT = "ghp_alicetoken1234567890abcdef";

/** Run body with a fixed encryption secret, restoring the environment after. */
async function withSecret(secret, body) {
  const prevGit = process.env.GIT_TOKEN_ENCRYPTION_SECRET;
  const prevOauth = process.env.OAUTH_JWT_SECRET;
  const prevAllow = process.env.ALLOW_DEV_GIT_TOKEN_KEY;
  process.env.GIT_TOKEN_ENCRYPTION_SECRET = secret;
  delete process.env.OAUTH_JWT_SECRET;
  delete process.env.ALLOW_DEV_GIT_TOKEN_KEY;
  try {
    return await body();
  } finally {
    if (prevGit === undefined) delete process.env.GIT_TOKEN_ENCRYPTION_SECRET;
    else process.env.GIT_TOKEN_ENCRYPTION_SECRET = prevGit;
    if (prevOauth === undefined) delete process.env.OAUTH_JWT_SECRET;
    else process.env.OAUTH_JWT_SECRET = prevOauth;
    if (prevAllow === undefined) delete process.env.ALLOW_DEV_GIT_TOKEN_KEY;
    else process.env.ALLOW_DEV_GIT_TOKEN_KEY = prevAllow;
  }
}

/**
 * Reproduce the pre-v2 writer exactly: SHA-256(secret) → AES-GCM, no AAD, no
 * version marker. This is what is sitting in production rows today.
 */
async function writeLegacyBlob(secret, plaintext) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const key = await crypto.subtle.importKey("raw", hash, { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(plaintext),
  );
  return {
    token_ciphertext: Buffer.from(new Uint8Array(ct)).toString("base64"),
    token_iv: Buffer.from(iv).toString("base64"),
  };
}

/** Flip one bit inside a base64 payload, keeping the v2 prefix intact. */
function flipCiphertextBit(stored, offset = 0) {
  const marker = `${GIT_TOKEN_SCHEME}.`;
  const legacy = !stored.startsWith(marker);
  const body = legacy ? stored : stored.slice(marker.length);
  const bytes = Buffer.from(body, "base64");
  bytes[offset] ^= 0x01;
  return (legacy ? "" : marker) + bytes.toString("base64");
}

/** A minimal entity double: records updates the way the Base44 client would apply them. */
function entityDouble(row, { failUpdate = false } = {}) {
  const updates = [];
  return {
    row,
    updates,
    async update(id, patch) {
      if (failUpdate) throw new Error("storage unavailable");
      assert.equal(id, row.id);
      updates.push(patch);
      Object.assign(row, patch);
      return row;
    },
  };
}

describe("git token AEAD binding (G-10)", () => {
  it("round-trips with the context it was bound to", async () => {
    await withSecret("secret-under-test", async () => {
      const ctx = gitConnectionTokenContext({ workspace_id: ALICE_WS });
      const enc = await encryptGitToken(PAT, ctx);
      assert.equal(await decryptGitToken(enc.token_ciphertext, enc.token_iv, ctx), PAT);
    });
  });

  it("writes a version-marked blob that is not mistaken for a legacy one", async () => {
    await withSecret("secret-under-test", async () => {
      const enc = await encryptGitToken(PAT, gitConnectionTokenContext({ workspace_id: ALICE_WS }));
      assert.ok(enc.token_ciphertext.startsWith(`${GIT_TOKEN_SCHEME}.`));
      assert.equal(isLegacyGitTokenCiphertext(enc.token_ciphertext), false);
      // base64 has no ".", so the marker can never be produced by a legacy payload
      const legacy = await writeLegacyBlob("secret-under-test", PAT);
      assert.equal(legacy.token_ciphertext.includes("."), false);
      assert.equal(isLegacyGitTokenCiphertext(legacy.token_ciphertext), true);
    });
  });

  it("THE ATTACK: Alice's ciphertext moved onto Bob's workspace row does not decrypt", async () => {
    await withSecret("secret-under-test", async () => {
      const alice = await encryptGitToken(PAT, gitConnectionTokenContext({ workspace_id: ALICE_WS }));
      // Same deployment, same key, same GitConnection shape — only the row moved.
      await assert.rejects(
        () => decryptGitToken(
          alice.token_ciphertext,
          alice.token_iv,
          gitConnectionTokenContext({ workspace_id: BOB_WS }),
        ),
      );
    });
  });

  it("a git ciphertext replayed into a mail connection row does not decrypt", async () => {
    await withSecret("secret-under-test", async () => {
      const enc = await encryptGitToken(PAT, gitConnectionTokenContext({ workspace_id: ALICE_WS }));
      await assert.rejects(
        () => decryptGitToken(
          enc.token_ciphertext,
          enc.token_iv,
          mailConnectionTokenContext({ workspace_id: ALICE_WS }),
        ),
      );
    });
  });

  it("a tampered ciphertext fails — there is no partial plaintext", async () => {
    await withSecret("secret-under-test", async () => {
      const ctx = gitConnectionTokenContext({ workspace_id: ALICE_WS });
      const enc = await encryptGitToken(PAT, ctx);
      const tampered = flipCiphertextBit(enc.token_ciphertext, 0);
      assert.notEqual(tampered, enc.token_ciphertext);
      let leaked = null;
      await assert.rejects(async () => {
        leaked = await decryptGitToken(tampered, enc.token_iv, ctx);
      });
      assert.equal(leaked, null);
    });
  });

  it("a tampered authentication tag fails", async () => {
    await withSecret("secret-under-test", async () => {
      const ctx = gitConnectionTokenContext({ workspace_id: ALICE_WS });
      const enc = await encryptGitToken(PAT, ctx);
      const raw = Buffer.from(enc.token_ciphertext.slice(GIT_TOKEN_SCHEME.length + 1), "base64");
      const tagByte = raw.length - 1; // last byte of the 16-byte GCM tag
      const tampered = flipCiphertextBit(enc.token_ciphertext, tagByte);
      await assert.rejects(() => decryptGitToken(tampered, enc.token_iv, ctx));
    });
  });

  it("a tampered IV fails", async () => {
    await withSecret("secret-under-test", async () => {
      const ctx = gitConnectionTokenContext({ workspace_id: ALICE_WS });
      const enc = await encryptGitToken(PAT, ctx);
      const iv = Buffer.from(enc.token_iv, "base64");
      iv[0] ^= 0x01;
      await assert.rejects(() => decryptGitToken(enc.token_ciphertext, iv.toString("base64"), ctx));
    });
  });

  it("the wrong key fails", async () => {
    const ctx = gitConnectionTokenContext({ workspace_id: ALICE_WS });
    const enc = await withSecret("secret-one", () => encryptGitToken(PAT, ctx));
    await withSecret("secret-two", async () => {
      await assert.rejects(() => decryptGitToken(enc.token_ciphertext, enc.token_iv, ctx));
    });
  });

  it("two workspaces encrypting the same token produce blobs neither can open", async () => {
    await withSecret("secret-under-test", async () => {
      const a = await encryptGitToken(PAT, gitConnectionTokenContext({ workspace_id: ALICE_WS }));
      const b = await encryptGitToken(PAT, gitConnectionTokenContext({ workspace_id: BOB_WS }));
      assert.notEqual(a.token_ciphertext, b.token_ciphertext);
      await assert.rejects(
        () => decryptGitToken(a.token_ciphertext, a.token_iv, gitConnectionTokenContext({ workspace_id: BOB_WS })),
      );
      await assert.rejects(
        () => decryptGitToken(b.token_ciphertext, b.token_iv, gitConnectionTokenContext({ workspace_id: ALICE_WS })),
      );
    });
  });
});

describe("git token migration — legacy blobs keep working (G-10)", () => {
  it("a legacy (pre-AAD) blob still decrypts and is reported as needing upgrade", async () => {
    await withSecret("secret-under-test", async () => {
      const legacy = await writeLegacyBlob("secret-under-test", PAT);
      const detail = await decryptGitTokenDetailed(
        legacy.token_ciphertext,
        legacy.token_iv,
        gitConnectionTokenContext({ workspace_id: ALICE_WS }),
      );
      assert.equal(detail.token, PAT);
      assert.equal(detail.scheme, "legacy");
      assert.equal(detail.needs_upgrade, true);
    });
  });

  it("a legacy blob is rewritten bound on the next read, and then resists relocation", async () => {
    await withSecret("secret-under-test", async () => {
      const legacy = await writeLegacyBlob("secret-under-test", PAT);
      const conn = entityDouble({ id: "gc-1", workspace_id: ALICE_WS, ...legacy });

      const first = await decryptAndUpgradeGitToken(conn, conn.row, gitConnectionTokenContext(conn.row));
      assert.equal(first.token, PAT);
      assert.equal(first.upgraded, true);
      assert.equal(conn.updates.length, 1);
      assert.ok(conn.row.token_ciphertext.startsWith(`${GIT_TOKEN_SCHEME}.`));
      assert.notEqual(conn.row.token_iv, legacy.token_iv); // fresh IV, never reused

      // The upgraded blob is bound: the original attack now fails on it.
      await assert.rejects(
        () => decryptGitToken(
          conn.row.token_ciphertext,
          conn.row.token_iv,
          gitConnectionTokenContext({ workspace_id: BOB_WS }),
        ),
      );

      // And a second read is a no-op — no rewrite storm on every mission.
      const second = await decryptAndUpgradeGitToken(conn, conn.row, gitConnectionTokenContext(conn.row));
      assert.equal(second.token, PAT);
      assert.equal(second.upgraded, false);
      assert.equal(second.scheme, GIT_TOKEN_SCHEME);
      assert.equal(conn.updates.length, 1);
    });
  });

  it("a legacy mail blob upgrades under the mail context, not the git one", async () => {
    await withSecret("secret-under-test", async () => {
      const legacy = await writeLegacyBlob("secret-under-test", "1//refresh-token");
      const mail = entityDouble({ id: "mc-1", workspace_id: ALICE_WS, ...legacy });
      const out = await decryptAndUpgradeGitToken(mail, mail.row, mailConnectionTokenContext(mail.row));
      assert.equal(out.token, "1//refresh-token");
      assert.equal(out.upgraded, true);
      await assert.rejects(
        () => decryptGitToken(
          mail.row.token_ciphertext,
          mail.row.token_iv,
          gitConnectionTokenContext(mail.row),
        ),
      );
    });
  });

  it("the upgrade is best-effort — a failed rewrite still returns the token", async () => {
    await withSecret("secret-under-test", async () => {
      const legacy = await writeLegacyBlob("secret-under-test", PAT);
      const conn = entityDouble({ id: "gc-2", workspace_id: ALICE_WS, ...legacy }, { failUpdate: true });
      const out = await decryptAndUpgradeGitToken(conn, conn.row, gitConnectionTokenContext(conn.row));
      assert.equal(out.token, PAT);
      assert.equal(out.upgraded, false); // still legacy on disk; next read tries again
      assert.equal(isLegacyGitTokenCiphertext(conn.row.token_ciphertext), true);
    });
  });

  it("a row with no id cannot be upgraded and is not silently dropped", async () => {
    await withSecret("secret-under-test", async () => {
      const legacy = await writeLegacyBlob("secret-under-test", PAT);
      const conn = entityDouble({ workspace_id: ALICE_WS, ...legacy });
      const out = await decryptAndUpgradeGitToken(conn, conn.row, gitConnectionTokenContext(conn.row));
      assert.equal(out.token, PAT);
      assert.equal(out.upgraded, false);
      assert.equal(conn.updates.length, 0);
    });
  });

  it("a corrupt ciphertext still throws — decrypt never returns garbage", async () => {
    await withSecret("secret-under-test", async () => {
      await assert.rejects(() => decryptGitToken(
        "not-valid-base64!!!",
        "also-bad",
        mailConnectionTokenContext({ workspace_id: ALICE_WS }),
      ));
    });
  });

  it("GIT_TOKEN_REFUSE_LEGACY=1 closes the door on unbound blobs once migration is done", async () => {
    await withSecret("secret-under-test", async () => {
      const legacy = await writeLegacyBlob("secret-under-test", PAT);
      const bound = await encryptGitToken(PAT, gitConnectionTokenContext({ workspace_id: ALICE_WS }));
      const prev = process.env.GIT_TOKEN_REFUSE_LEGACY;
      process.env.GIT_TOKEN_REFUSE_LEGACY = "1";
      try {
        await assert.rejects(
          () => decryptGitToken(
            legacy.token_ciphertext,
            legacy.token_iv,
            gitConnectionTokenContext({ workspace_id: ALICE_WS }),
          ),
          /GIT_TOKEN_REFUSE_LEGACY/,
        );
        // bound blobs are unaffected by the switch
        assert.equal(
          await decryptGitToken(
            bound.token_ciphertext,
            bound.token_iv,
            gitConnectionTokenContext({ workspace_id: ALICE_WS }),
          ),
          PAT,
        );
      } finally {
        if (prev === undefined) delete process.env.GIT_TOKEN_REFUSE_LEGACY;
        else process.env.GIT_TOKEN_REFUSE_LEGACY = prev;
      }
    });
  });
});

describe("git token context is mandatory (G-10)", () => {
  it("a new write without a binding context is refused", async () => {
    await withSecret("secret-under-test", async () => {
      await assert.rejects(() => encryptGitToken(PAT), /workspace_id|purpose/);
      await assert.rejects(() => encryptGitToken(PAT, { purpose: "git-connection" }), /workspace_id/);
      await assert.rejects(() => encryptGitToken(PAT, { workspace_id: ALICE_WS }), /purpose/);
      // A row with no workspace_id cannot produce a usable context either.
      await assert.rejects(
        () => encryptGitToken(PAT, gitConnectionTokenContext({})),
        /workspace_id/,
      );
    });
  });

  it("a read without a binding context is refused, legacy blob or not", async () => {
    await withSecret("secret-under-test", async () => {
      const enc = await encryptGitToken(PAT, gitConnectionTokenContext({ workspace_id: ALICE_WS }));
      await assert.rejects(() => decryptGitToken(enc.token_ciphertext, enc.token_iv), /purpose|workspace_id/);
      const legacy = await writeLegacyBlob("secret-under-test", PAT);
      await assert.rejects(
        () => decryptGitToken(legacy.token_ciphertext, legacy.token_iv),
        /purpose|workspace_id/,
      );
    });
  });

  it("context fields cannot forge a different binding through the separators", async () => {
    await withSecret("secret-under-test", async () => {
      await assert.rejects(
        () => encryptGitToken(PAT, { purpose: "git-connection", workspace_id: `${BOB_WS}|purpose=x` }),
        /may not contain/,
      );
      await assert.rejects(
        () => encryptGitToken(PAT, { purpose: "git-connection|workspace=x", workspace_id: ALICE_WS }),
        /may not contain/,
      );
    });
  });
});

describe("every stored-token call site binds its context (G-10)", () => {
  const skip = (p) => p.includes(`functions${sep}`) && p.includes(`${sep}shared${sep}`);

  function sourceFiles(dir, out = []) {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) sourceFiles(full, out);
      else if (name.endsWith(".js")) out.push(full);
    }
    return out;
  }

  /** Top-level argument list of every `name(...)` call, parens balanced. */
  function callArgLists(src, name) {
    const found = [];
    const needle = `${name}(`;
    let idx = src.indexOf(needle);
    while (idx !== -1) {
      let depth = 0;
      let i = idx + needle.length - 1;
      for (; i < src.length; i++) {
        if (src[i] === "(") depth++;
        else if (src[i] === ")" && --depth === 0) break;
      }
      found.push(src.slice(idx + needle.length, i));
      idx = src.indexOf(needle, i);
    }
    return found;
  }

  function hasTopLevelComma(args) {
    let depth = 0;
    for (const ch of args) {
      if ("([{".includes(ch)) depth++;
      else if (")]}".includes(ch)) depth--;
      else if (ch === "," && depth === 0) return true;
    }
    return false;
  }

  it("no call passes a token to encrypt/decrypt without a context argument", () => {
    const files = sourceFiles(join(ROOT, "base44")).filter((f) => !skip(relative(ROOT, f)));
    const offenders = [];
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      if (file.endsWith(join("shared", "git-token.js"))) continue; // definitions live here
      for (const fn of ["encryptGitToken", "decryptGitToken", "decryptGitTokenDetailed"]) {
        for (const args of callArgLists(src, fn)) {
          if (args.trim() && !hasTopLevelComma(args)) {
            offenders.push(`${relative(ROOT, file)}: ${fn}(${args.trim().slice(0, 60)})`);
          }
        }
      }
    }
    assert.deepEqual(offenders, []);
  });

  it("the connect paths bind to the workspace that owns the row", () => {
    const gitConnect = readFileSync(join(ROOT, "base44/shared/git-connect.js"), "utf8");
    assert.match(gitConnect, /encryptGitToken\([\s\S]*?gitConnectionTokenContext\(\{\s*workspace_id:\s*workspace\.id\s*\}\)/);
    const gmailConnect = readFileSync(join(ROOT, "base44/shared/gmail-connect.js"), "utf8");
    assert.match(gmailConnect, /mailConnectionTokenContext\(\{ workspace_id: workspace\?\.id \}\)/);
  });
});

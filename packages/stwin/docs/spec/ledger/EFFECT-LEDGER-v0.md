# EFFECT-LEDGER v0: the stwin mission ledger, on disk

> **PRIVATE DRAFT, v0, 2026-10-19. Not published, not a standard, not frozen.**
> It describes ledger format 1 as `src/log.js` writes it at commit `b122971`.
> Under the open-source plan it is published only when a second implementation or host exists.
> Until then, a disagreement between this document and `src/log.js` is a defect in this document.

**Who this is for.** You are writing a ledger reader that is not stwin's own. It could be in another
language, or it could be an auditor's script that must not trust the runtime it audits. You have not
read `src/log.js`. After reading this document you can:

- check a `.stwin/events.jsonl`, and its `head.json`, without stwin's code;
- say which verdict you reached and what it does and does not prove.

`tools/spec/validate-ledger.mjs` is one such reader. It was written from this document and imports
only Node built-ins. `test/the-ledger-spec-matches-the-ledger.test.js` holds it to the ledgers the
runtime actually writes (§11).

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

---

## 1. What a ledger is

A mission's ledger is an append-only list of **records**, one per event. Each record commits to the
one before it by hash, so changing, removing or reordering a committed record breaks every link
after it. The runtime treats the ledger as its only source of truth. Every status, verdict and
report is computed from it.

A ledger lives in one directory, normally `<repo>/.stwin/`, as two files:

| file | role | authority |
|---|---|---|
| `events.jsonl` | the records | **the ledger.** Everything below is about this file unless it says otherwise. |
| `head.json` | a cache of the last record's position, plus an optional MAC | **never the source of truth.** A reader that disagrees with it trusts `events.jsonl` (§7). |

## 2. Encoding of `events.jsonl`

1. The file MUST be valid UTF-8. A reader MUST NOT replace invalid bytes and carry on, because it
   would then be judging text that is not on disk.
2. An empty file (zero bytes) is a valid ledger with zero records.
3. A non-empty file is a sequence of lines. Each line holds one record and ends with a single LF
   (`0x0A`). The last byte of a non-empty file MUST be LF. A file that ends without one has a
   **torn tail**, a record cut off mid-append, and MUST be rejected.
4. No line is empty. There is no CR, no byte-order mark, and no line that is not a record.

## 3. A record

A record is a JSON object with these members:

| member | type | rule |
|---|---|---|
| `seq` | integer | `1` for the first record, then increasing by exactly 1 |
| `ts` | string | when the record was appended, as ECMAScript `Date.prototype.toISOString()` writes it: UTC, a `Z` suffix, exactly three fractional digits (`2026-10-19T22:02:45.431Z`) |
| `actor` | non-empty string | who caused the event. The runtime writes `runtime`, `human`, or a participant's name, for example `claude-code`. This spec does not close that set. |
| `type` | non-empty string | the event's name, for example `MissionCreated` or `EffectProposed`. This spec does not close that set (§10). |
| `payload` | any JSON value | the event's data. It MAY be absent: the reference writer omits the member when a caller passes no payload. |
| `prev` | 64 lowercase hex digits | the `hash` of the previous record. For the first record it is 64 zeros (`GENESIS`). |
| `hash` | 64 lowercase hex digits | this record's hash (§5) |

A format-1 record has **no other members**. Adding a member is a format change (§8), because every
member other than `prev` and `hash` is inside the hash.

The reference writer emits members in the order `seq, ts, actor, type, payload, prev, hash`. The
hash does not depend on member order. Readers MUST NOT require that order.

### 3.1 The line must already be in normal form

Each line MUST be byte-identical to `JSON.stringify(JSON.parse(line))` as ECMAScript defines it.
This means:

- no insignificant whitespace;
- strings escaped exactly as `JSON.stringify` escapes them: `\"`, `\\`, `\b`, `\f`, `\n`, `\r`,
  `\t`, every other control character and every lone surrogate as `\u` followed by four
  **lowercase** hex digits, and everything else as raw UTF-8 (no `\/`, and no `\u` escape for a
  printable character);
- numbers in ECMAScript `Number::toString` form (`1e+21`, not `1E+21` or `1e21`; `0.1`, not `.1`
  or `0.10`);
- no duplicate member names;
- integer-like member names (`"0"`, `"10"`) before all others, in ascending numeric order. This is
  how ECMAScript orders an object's own keys. It is a JavaScript artefact, and §10 lists it as
  open.

**Why this rule exists.** The hash commits to the parsed **value** of a record, not to its bytes
(§5). An edit that changes bytes but not value is invisible to every hash. For example, `\u001f`
becomes `\u001F`, or `1e+21` becomes `1E+21`. This was measured on 2026-10-19: both one-byte edits,
applied to a ledger `src/log.js` had just written, left `Log.verifyChain()` returning
`{ ok: true }`. This rule is what makes such an edit visible. The reference writer always satisfies
it, because it writes each record with `JSON.stringify`.

## 4. Canonical form

The hash is computed over a **canonical form**, which is not the line as written. For a value
produced by `JSON.parse`:

| value | canonical form |
|---|---|
| `null`, `true`, `false` | `null`, `true`, `false` |
| number | its `JSON.stringify` form (ECMAScript `Number::toString`; `-0` is `0`) |
| string | its `JSON.stringify` form (the escaping rules in §3.1) |
| array | `[`, the canonical forms of the elements joined by `,`, `]` |
| object | `{`, then for each member in **sorted key order**, the key's `JSON.stringify` form, `:`, the value's canonical form, joined by `,`, then `}` |

**Sorted key order is UTF-16 code-unit order.** That is the default JavaScript `Array.prototype.sort`
order on strings. It differs from Unicode code-point order for keys outside the Basic Multilingual
Plane. `"\u{1F600}"` (UTF-16 `D83D DE00`) sorts **before** `"｡"`, although its code point is
larger. A reader that sorts by code point, as Python's `sorted()` or Rust's `str::cmp` do, computes a
different hash for such a record. The test writes exactly this pair.

There is no whitespace anywhere in the canonical form.

## 5. The record hash

```
core   = the record with its "prev" and "hash" members removed
hash   = lowercase-hex( SHA-256( UTF-8( prev ‖ canonical(core) ) ) )
```

`prev` is the 64-character hex string itself, not its decoded bytes. `‖` is string concatenation.
`core` keeps `payload` when the record has one and leaves it out when the record has none.

## 6. Verifying a chain

A reader MUST check, in this order, and stop at the first failure:

1. **Encoding** (§2). The file is UTF-8, not torn, and has no empty line.
2. **Each line**, for line number *n* counted from 1:
   1. it parses as JSON and is an object;
   2. it is in normal form (§3.1);
   3. its members are exactly those of §3, with the types of §3;
   4. **linkage:** `prev` equals the previous record's `hash`, or `GENESIS` when *n* = 1;
   5. **sequence:** `seq` equals *n*;
   6. **integrity:** `hash` equals the record hash of §5.
3. The chain's **head** is the last record's `hash`, or `GENESIS` for an empty ledger. Its **length**
   is the number of records.

Linkage, sequence and integrity are checked in that order, and the reference reader reports the
first failure under that name (`prev-hash mismatch`, `sequence gap`, `payload tampered`). A reader
SHOULD keep the order, so two readers name the same defect the same way.

## 7. The head sidecar and its MAC

`head.json` is a single JSON object (no trailing LF):

```
{ "seq": <int>, "hash": <hex64>, "fencingToken": <int>, "head_hmac": <hex64>?, "format": <int>? }
```

- `seq` and `hash` describe the last record: its `seq` and its `hash`. For an empty ledger they are
  `0` and `GENESIS`.
- `fencingToken` is a cache. A reader MUST NOT trust it. The **fencing token of a ledger** is derived
  from the records: it is the `payload.fencingToken` of the last record whose `type` is
  `LeaseAcquired` and whose `payload.fencingToken` is a number. With no such record, it is `0`.
- `head_hmac`, when present, is

  ```
  lowercase-hex( HMAC-SHA256( key, "stwin-head-v1:" + seq + ":" + hash + ":" + fencingToken ) )
  ```

  `seq` and `fencingToken` are written in decimal, and `fencingToken` is the derived value above.
  The key is the runtime's local key material, used as UTF-8 text with surrounding whitespace
  trimmed and at least 16 characters long. By default it is the file `~/.stwin/keys/ledger-hmac`.
  The environment variable `STWIN_LEDGER_HMAC_KEY` overrides that file.

**Without the key**, a reader cannot authenticate the head. It MUST report what it checked as the
chain only. It MUST NOT say the head was authenticated.

**With the key**, a reader MUST also check, after §6:

1. `head.json` exists and parses, unless the ledger is empty;
2. its `seq` and `hash` equal the chain's length and head;
3. `head_hmac` is present and non-empty, unless the ledger is empty. A stripped MAC MUST be rejected,
   not treated as unsigned and acceptable;
4. `head_hmac` equals the MAC above.

The reference reader names these failures `head auth missing`, `head cache disagrees with chain` and
`head auth mismatch`.

## 8. Versions

`head.json` MAY carry `format`, a positive integer. When it is absent, or is not a positive integer,
the ledger is **format 1**. That covers every ledger written before the marker existed. This
document is format 1.

A reader MUST read the marker **before** walking the chain. When `format` is greater than the
format the reader implements, the reader MUST NOT judge the chain, and MUST report a version
difference, not tampering. A newer format can add members, and an added member fails the older
hash rule. Calling that `payload tampered` would accuse an upgrade of being an attack.

The marker is not signed, deliberately. It tells versions apart, not attackers apart. An attacker
who can write `head.json` can already strip it, and §7 catches that under a key.

## 9. What verification proves

Every claim here is at its true size.

- **A valid chain, without the key**, proves that the bytes follow this algorithm. It does not
  prove a run produced them. This document, and the validator, is enough to mint a valid chain of
  invented events.
- **A valid chain with an authenticated head** additionally proves that the head was signed by a
  holder of the key. The key is machine-local. The runtime's own threat model says it does **not**
  protect against a same-UID participant that can read `~/.stwin/keys`, against theft of the key,
  or against an attacker who rewrites the whole chain **and** re-signs the head with a stolen key.
- **Partial tampering of genuine evidence** is caught. Editing one payload breaks every hash after
  it. Re-chaining the edit passes §6 and fails §7 under the key. The test performs this forgery.
- **Nothing here makes a ledger unforgeable.** That would need an external anchor: a key the
  participant's account cannot read, a head countersigned somewhere the participant cannot reach,
  or a timestamp authority. None exists today.

Never describe a verified ledger as "tamper-proof". The accurate phrase is "hash-chained, with
keyed head authentication when a key is held".

## 10. Not in v0

These are open, not settled by silence:

- **The event vocabulary.** v0 constrains `type` and `payload` only to "a non-empty string" and
  "any JSON value". Which types exist, and what their payloads hold, is the next spec, not this
  one.
- **JavaScript artefacts in the byte rules.** §3.1 and §4 inherit ECMAScript's number formatting,
  its integer-like-keys-first ordering and UTF-16 key sorting. A non-JavaScript implementation must
  reproduce all three. Whether v1 should define canonical bytes on disk instead is open.
- **Writer invariants v0 does not check.**
  - The reference writer refuses any record over 64,512 bytes, LF included. Ledgers written before
    2026-10-11 may hold larger ones.
  - The writer refuses a `LeaseAcquired` whose token does not exceed the current one, so lease
    tokens only increase. Ledgers from before that floor may not satisfy this.
  - `ts` is not required to increase, because clocks move.

  A v0 reader that rejected any of these would condemn ledgers the runtime reads as sound.
- **The name.** `effectlog` is held for this spec and has not been decided.

## 11. Conformance evidence

`node --test test/the-ledger-spec-matches-the-ledger.test.js` runs `bash demo/run.sh`. The demo is
real processes: real git, a real `kill -9`, and a head signed with a key minted in a scratch HOME.
The test then checks that:

1. the validator returns **VALID** with an **authenticated** head on the demo's ledger, and its head
   hash and record count equal those of the reference reader, `Log.verifyChain()`;
2. a copy with **one byte changed** is **INVALID** through the CLI (exit 1, `hash-mismatch` at the
   named record), while the unchanged copy is **VALID** in the same test;
3. every one-byte edit is **INVALID**. That covers every byte of three whole records, a 12-point
   sample of every other record, and two different bit flips at each position;
4. a re-chained forgery is VALID without the key, which this document says it must be, and
   `head-auth-mismatch` with the key. The reference reader refuses it too;
5. a `head.json` marking `format: 2` is **UNSUPPORTED** (exit 3), never INVALID;
6. a ledger the reference writer produced from deliberately awkward values is VALID and has the
   same head in both implementations. The values include astral and BMP keys, integer-like keys,
   control characters, a lone surrogate, `1e21`, `5e-324`, `-0`, a `Date`, and `undefined`. The two
   value-preserving edits of §3.1 are refused as `not-normal-form`;
7. the validator imports only `node:` built-ins. A planted import of `src/` or `hooks/`, a computed
   `import()`, and a `createRequire` are each shown to trip the scan. The validator also runs from a
   directory that holds nothing else.

These results are self-consistency between two implementations in one repository, written by one
author. They are not interoperability. Interoperability is `NOT_MEASURED` until an implementation
written by someone else, in another language, reads these ledgers.

## 12. The validator

```
node tools/spec/validate-ledger.mjs <events.jsonl | .stwin directory>
     [--head <head.json>] [--hmac-key-file <file>] [--json]
```

`head.json` is read from beside `events.jsonl` unless `--head` names another file. The key file is
trimmed, and a key under 16 characters is refused as a usage error.

| exit | verdict | meaning |
|---|---|---|
| 0 | `VALID` | every check of §6 ran and held. The output line says whether the head was also authenticated (§7). |
| 1 | `INVALID` | a check ran and failed. The first failure is named, with its record number. |
| 2 | `UNKNOWN` | the validator could not run: a bad argument, or an unreadable file or key. |
| 3 | `UNSUPPORTED` | `head.json` marks a format newer than this document. The chain was not judged (§8). |

The failure codes are `not-utf8`, `torn-tail`, `empty-line`, `unparseable`, `not-an-object`,
`not-normal-form`, `unknown-member`, `missing-member`, `bad-prev`, `bad-hash`, `bad-seq`, `bad-ts`,
`bad-actor`, `bad-type`, `prev-mismatch`, `sequence-gap`, `hash-mismatch`, `head-unparseable`,
`head-auth-missing`, `head-disagrees` and `head-auth-mismatch`.

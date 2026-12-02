# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-02

### Added

- `suppress` now keeps the first suppress of an entry as `firstReason` and
  `firstSuppressedAt`; a later suppress still replaces `reason` and `createdAt`
  but never these. Read them with `isSuppressed(ctx, hash, channel, { includeFirst:
  true })` (new optional `IsSuppressedOptions`), for example to show the first
  opt-out or complaint in an audit. Without the option `isSuppressed` returns the
  same four fields as before. Entries stored before this version have no
  first-suppress fields; they stay absent rather than being guessed.
- Upgrade note: the schema change is additive (two optional fields, no new index, no
  migration). Once this version has suppressed anything, those rows carry
  `firstReason` / `firstSuppressedAt`, so deploying back to 0.2.0 fails Convex's schema
  check. To downgrade, first remove the two fields from every `suppressions` row.

### Changed

- Internal: the privacy check gives the same result on macOS as on Linux (unsupported pattern
  forms are refused instead of silently missing); scripts run on macOS bash 3.2; CI fails red on
  an invalid private-pattern secret line. No runtime effect.

### Fixed

- README: the `resubscribeEmail` example now removes only the email entry. Before, it also removed
  the global entry that `blockEverywhere` wrote, so a contact who re-subscribed to email was opened
  again on SMS, push and every other channel. A note now says to clear the global entry only as its
  own explicit action.
- README and TSDoc: `createdAt` is the time of the latest `suppress` of an entry (a later one
  replaces it and `reason`). The audit example now names it `lastSuppressedAt` instead of `since`,
  and Limits and gotchas explains it (see Added for the first-suppress fields).

## [0.2.0] - 2026-11-28

### Added

- The npm package now ships `docs/API.md`, `CHANGELOG.md` and `llms.txt`, so
  coding agents can read docs that match the installed version from
  `node_modules/@vllnt/convex-suppression/`. `llms.txt` links to them with `./`
  paths.

### Changed

- **Breaking:** `suppress` and `recordOptIn` now throw
  `ConvexError({ code: "INVALID_ARGUMENT", field })` for a key over 256 UTF-8
  bytes (`contactHash` or `channel` in `suppress`; `contactHash`, `listKey` or
  `source` in `recordOptIn`), and for an opt-in `proof` over 16384 UTF-8 bytes
  of its JSON form (`field: "proof"`). Sizes count UTF-8 bytes, not characters:
  `"é"` is 2 bytes. Hash and normalize each contact to a short fixed-length key
  such as a hex SHA-256 (64 bytes). Keep `source` a short tag such as
  `"double-opt-in"` and move long text such as a URL into `proof`. Keep `proof`
  small: store large evidence in the host and pass a reference. Rows stored
  earlier with a longer key, or with a `proof` over 16384 bytes, stay readable
  through `isSuppressed`, `isEligible` and `getOptInProof`. `suppress` or
  `recordOptIn` on such a key now throws and leaves the row unchanged;
  `unsuppress` is not size-checked and still removes it. Recording that large
  `proof` again throws; recording a smaller one replaces it.
- **Breaking:** `suppress` and `recordOptIn` now throw
  `ConvexError({ code: "INVALID_ARGUMENT", field })` for an empty `contactHash`,
  `channel`, `listKey` or `source`; 0.1.0 stored it. Check for empty values
  before calling, and omit `channel` or `listKey` for the global entry instead
  of passing `""`. Rows that 0.1.0 stored with an empty key are kept:
  `isSuppressed` and `getOptInProof` still return them, and `unsuppress` removes
  them.
- `isEligible` now returns `false` for an empty `contactHash` or `channel`
  (0.1.0 could return `true`), so the send gate fails closed. Pass the real hash
  and the channel you send on.
- **Breaking:** A `proofValidator` error from `recordOptIn` now rejects the
  returned promise instead of throwing synchronously, as `getOptInProof` already
  did; nothing is written. `await` in a try/catch and `.catch()` on the promise
  both catch it. If you called `recordOptIn` inside a try/catch without `await`,
  add `await` or a `.catch()`.
- `engines.node` is now `>=20` (was `>=18`), because the lowest supported peer,
  `convex@1.45.0`, needs Node.js 20. Run Node.js 20 or later (22 or later with
  convex 1.49 and newer). The peer `convex` range is unchanged (`^1.45.0`).
- Every push to `main` now publishes a `@canary` build of that commit; `@latest`
  is published only from a `vX.Y.Z` tag on `main`, with npm provenance.
- README, `docs/API.md` and `llms.txt` rewritten and checked against the code,
  including behavior that was not documented before: keys match exactly (no
  case, whitespace or plus-address folding), `"*"` as a `channel` or `listKey`
  targets the global entry, `reason: "global"` does not make an entry global,
  and recording an opt-in again without `proof` removes the stored proof. TSDoc
  on every public export. New package description, keywords and homepage
  (`https://oss.vllnt.com/packages/convex-suppression`).
- Internal: CI, release, test and docs-check tooling; no runtime effect.

### Removed

- The unused `by_hash` index on `suppressions`, a prefix of `by_hash_channel`:
  one less index entry written per suppression. No migration is needed; the next
  deploy drops the index.

### Fixed

- The `./test` entry now type-checks under `moduleResolution: nodenext`
  (relative imports use `.js`; Vite client types are referenced). The README
  lists what it needs: `convex-test`, `vitest`, `vite` and `@edge-runtime/vm`.
- `register(t)` from `./test` now accepts the host app's
  `convexTest(hostSchema)`; it was typed against the component's own schema, so
  any host schema with its own tables failed with TS2345. Types only; no runtime
  change.
- The `proofValidator` example in the `Suppression` JSDoc passed
  `v.object(...).parse`, which Convex validators do not have; it now shows a
  host parser `(unknown) => TProof`, and the `Parser` TSDoc no longer recommends
  a `convex/values` `.parse`.

## [0.1.0] - 2026-09-01

### Added

- First release of `@vllnt/convex-suppression` — the hash-keyed do-not-contact
  suppression list + opt-in proof (GDPR opt-out / CAN-SPAM).
- `suppress(contactHash, reason, { channel? })` adds a `(contactHash, channel)`
  anti-membership tombstone; `reason` is `unsubscribe`/`bounce`/`complaint`/
  `manual`/`global`. Omitting `channel` marks a global all-channel suppression.
- `unsuppress(contactHash, channel?)` removes an entry (a rare, audited
  re-subscribe); returns whether an entry was removed.
- `isSuppressed(contactHash, channel?)` returns the matching suppression (a
  global tombstone matches every channel and wins) or `null`.
- `recordOptIn(contactHash, { listKey?, source, proof? })` records an opt-in
  proof; `getOptInProof(contactHash, listKey?)` fetches it.
- `isEligible(contactHash, { channel?, listKey?, requireOptIn? })` — the single
  send gate: `¬suppressed [∧ confirmed]`. Suppression always blocks; the opt-in
  requirement is per call.
- Hash-keyed: the component stores only the host's opaque `contactHash`, never
  raw PII, so a suppression survives erasure of the subject.
- Idempotent writes: re-suppressing or re-recording an opt-in on its key tuple
  updates in place — a replayed bounce/complaint/confirmation webhook never
  duplicates a row.
- Typed generics: `Suppression<TProof>` with an optional `proofValidator` host
  parser narrowing the opaque stored opt-in `proof` at the client boundary on
  write and read — no `v.any()` dump, no unchecked cast.
- Server-sourced time: every handler stamps `createdAt`/`confirmedAt` from
  `Date.now()` inside the mutation — no caller-supplied clock.
- Mount-safe: correct under multiple `app.use(component, { name })` mounts —
  each instance is a sandboxed, independent do-not-contact list.

### Changed

- Treat Convex `_generated` output as CLI-owned, exclude it from formatting, and
  expose a dedicated codegen script.
- Refresh all direct dependencies to their latest compatible releases for canary
  validation.
- Require `convex@^1.45.0` and update `convex-test` to `^0.0.56`.

import { v, type Value } from "convex/values";

import { mutation } from "./_generated/server.js";
import {
  assertKey,
  assertProofSize,
  jsonValue,
  suppressionReason,
} from "./validators.js";

/**
 * Suppress a `(contactHash, channel)` — add it to the do-not-contact list. The
 * host hashes and normalizes the contact itself and passes the opaque
 * `contactHash`; the component never sees a raw email/phone, so the entry survives
 * erasure of the underlying subject. `channel` is the host channel string
 * (`"email"`/`"sms"`/`"push"`/…) the suppression applies to; omit it for a global
 * (all-channel) suppression. `reason` is recorded for audit.
 *
 * Idempotent on `(contactHash, channel)`: re-suppressing an existing entry updates
 * its `reason` and refreshes `createdAt` rather than inserting a duplicate, so a
 * replayed bounce/complaint webhook can never fan the table out. `createdAt` is
 * stamped from the server clock (`Date.now()` inside the handler — never
 * caller-supplied). A new entry also stores the same values as `firstReason` and
 * `firstSuppressedAt`, which a later suppress never changes; an entry stored before
 * those fields existed keeps having none.
 *
 * Limits: `contactHash` and `channel` are each at most 256 UTF-8 bytes (pass a
 * short fixed-length hash such as a hex SHA-256). An empty or longer key throws
 * `ConvexError({ code: "INVALID_ARGUMENT", field })` and writes nothing, also when
 * the key matches a longer row stored by an earlier version (remove such a row
 * with `unsuppress`, which is not size-checked).
 */
export const suppress = mutation({
  args: {
    channel: v.string(),
    contactHash: v.string(),
    reason: suppressionReason,
  },
  handler: async (ctx, args) => {
    assertKey("contactHash", args.contactHash);
    assertKey("channel", args.channel);
    const existing = await ctx.db
      .query("suppressions")
      .withIndex("by_hash_channel", (q) =>
        q.eq("contactHash", args.contactHash).eq("channel", args.channel),
      )
      .unique();
    const now = Date.now();
    if (existing !== null) {
      await ctx.db.patch("suppressions", existing._id, {
        createdAt: now,
        reason: args.reason,
      });
      return null;
    }
    await ctx.db.insert("suppressions", {
      channel: args.channel,
      contactHash: args.contactHash,
      createdAt: now,
      firstReason: args.reason,
      firstSuppressedAt: now,
      reason: args.reason,
    });
    return null;
  },
  returns: v.null(),
});

/**
 * Remove a `(contactHash, channel)` from the do-not-contact list — a rare, audited
 * re-subscribe. Removing a global suppression (`channel` = the sentinel) clears
 * only the global row, not per-channel entries; removing a channel row clears only
 * that channel. Returns `true` if an entry was removed, `false` if none matched (a
 * no-op unsuppress of an address that was never suppressed is not an error).
 * Keys are not size-checked, so a row stored by an earlier version with a key over
 * the 256-UTF-8-byte limit can still be removed.
 */
export const unsuppress = mutation({
  args: { channel: v.string(), contactHash: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("suppressions")
      .withIndex("by_hash_channel", (q) =>
        q.eq("contactHash", args.contactHash).eq("channel", args.channel),
      )
      .unique();
    if (existing === null) {
      return false;
    }
    await ctx.db.delete("suppressions", existing._id);
    return true;
  },
  returns: v.boolean(),
});

/**
 * Record an opt-in proof for a `(contactHash, listKey)` — the legal evidence that
 * this contact confirmed receiving mail/messages for one list/purpose (a double
 * opt-in, an explicit checkbox, an import with consent). `listKey` scopes the
 * proof to one list or holds the global sentinel; `source` names the capture
 * method; `proof` is opaque host evidence (IP, token ref, form snapshot) narrowed
 * by the host's validator at the client boundary.
 *
 * Idempotent on `(contactHash, listKey)`: a second confirmation updates `source`,
 * `proof`, and `confirmedAt` rather than inserting a duplicate. `confirmedAt` is
 * server-sourced.
 *
 * Limits: `contactHash`, `listKey`, and `source` are each at most 256 UTF-8 bytes,
 * and `proof` is at most 16384 UTF-8 bytes of its JSON form
 * (`JSON.stringify(convexToJson(proof))`); store large evidence in the host and
 * pass a reference. An empty or longer key, or a larger proof, throws
 * `ConvexError({ code: "INVALID_ARGUMENT", field })` (`field` is the key name or
 * `"proof"`) and writes nothing, also when the key matches a longer row stored by
 * an earlier version (that row stays readable, unchanged).
 */
export const recordOptIn = mutation({
  args: {
    contactHash: v.string(),
    listKey: v.string(),
    proof: v.optional(jsonValue),
    source: v.string(),
  },
  handler: async (ctx, args) => {
    assertKey("contactHash", args.contactHash);
    assertKey("listKey", args.listKey);
    assertKey("source", args.source);
    const proof: undefined | Value = args.proof;
    assertProofSize(proof);
    const existing = await ctx.db
      .query("optInProofs")
      .withIndex("by_hash_list", (q) =>
        q.eq("contactHash", args.contactHash).eq("listKey", args.listKey),
      )
      .unique();
    const now = Date.now();
    if (existing !== null) {
      await ctx.db.patch("optInProofs", existing._id, {
        confirmedAt: now,
        proof: args.proof,
        source: args.source,
      });
      return null;
    }
    await ctx.db.insert("optInProofs", {
      confirmedAt: now,
      contactHash: args.contactHash,
      listKey: args.listKey,
      proof: args.proof,
      source: args.source,
    });
    return null;
  },
  returns: v.null(),
});

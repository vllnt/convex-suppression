import { v } from "convex/values";

import { GLOBAL_CHANNEL } from "../shared.js";

import type { Doc } from "./_generated/dataModel.js";
import { query, type QueryCtx } from "./_generated/server.js";
import { optInProofView, suppressionView } from "./validators.js";

/**
 * Project a stored suppression row to its public view (drops internal fields).
 * The first-suppress fields are added only on request and only when stored, so a
 * caller that does not ask gets the same four fields earlier versions returned.
 */
function view(row: Doc<"suppressions">, includeFirst: boolean) {
  const base = {
    channel: row.channel === GLOBAL_CHANNEL ? null : row.channel,
    contactHash: row.contactHash,
    createdAt: row.createdAt,
    reason: row.reason,
  };
  if (!includeFirst || row.firstSuppressedAt === undefined) {
    return base;
  }
  return {
    ...base,
    firstReason: row.firstReason,
    firstSuppressedAt: row.firstSuppressedAt,
  };
}

/**
 * The matching suppression for `(contactHash, channel)`, or `null` if the contact
 * is not suppressed on that channel. A `channel` argument matches a global
 * (all-channel) suppression OR a channel-specific one — a global tombstone wins
 * and is returned first. Omit `channel` (the sentinel) to check the global entry
 * only. Two bounded equality reads on `by_hash_channel`; never spans contacts.
 *
 * Pass `includeFirst: true` to also get `firstReason` / `firstSuppressedAt`, the
 * first suppress of the returned entry. A row stored before those fields existed
 * has none, so they stay absent for it.
 */
export const isSuppressed = query({
  args: {
    channel: v.string(),
    contactHash: v.string(),
    includeFirst: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const includeFirst = args.includeFirst === true;
    const globalRow = await ctx.db
      .query("suppressions")
      .withIndex("by_hash_channel", (q) =>
        q.eq("contactHash", args.contactHash).eq("channel", GLOBAL_CHANNEL),
      )
      .unique();
    if (globalRow !== null) {
      return view(globalRow, includeFirst);
    }
    if (args.channel === GLOBAL_CHANNEL) {
      return null;
    }
    const channelRow = await ctx.db
      .query("suppressions")
      .withIndex("by_hash_channel", (q) =>
        q.eq("contactHash", args.contactHash).eq("channel", args.channel),
      )
      .unique();
    return channelRow === null ? null : view(channelRow, includeFirst);
  },
  returns: v.union(v.null(), suppressionView),
});

/**
 * The opt-in proof for `(contactHash, listKey)`, or `null` if none is recorded.
 * `listKey` holds the global sentinel to fetch a global opt-in. `proof` is the
 * opaque host evidence, narrowed by the host validator at the client boundary.
 */
export const getOptInProof = query({
  args: { contactHash: v.string(), listKey: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("optInProofs")
      .withIndex("by_hash_list", (q) =>
        q.eq("contactHash", args.contactHash).eq("listKey", args.listKey),
      )
      .unique();
    if (row === null) {
      return null;
    }
    return {
      confirmedAt: row.confirmedAt,
      contactHash: row.contactHash,
      listKey: row.listKey === GLOBAL_CHANNEL ? null : row.listKey,
      proof: row.proof,
      source: row.source,
    };
  },
  returns: v.union(v.null(), optInProofView),
});

/** Whether a suppression row exists for `contactHash` on `channel` itself. */
async function suppressedOn(
  ctx: QueryCtx,
  contactHash: string,
  channel: string,
): Promise<boolean> {
  const row = await ctx.db
    .query("suppressions")
    .withIndex("by_hash_channel", (q) =>
      q.eq("contactHash", contactHash).eq("channel", channel),
    )
    .unique();
  return row !== null;
}

/**
 * The send gate: `true` when the contact may be contacted. A contact is eligible
 * when NOT suppressed on `channel` (global or channel-specific) and — when
 * `requireOptIn` is set — has a recorded opt-in proof for `listKey`. This is the
 * single call a sender makes before every send: `¬suppressed [∧ confirmed]`.
 * Suppression always blocks; the opt-in check is chosen per call (marketing
 * mail sets it; a transactional send may not). An empty `contactHash` or
 * `channel` answers `false` (fail closed).
 */
export const isEligible = query({
  args: {
    channel: v.string(),
    contactHash: v.string(),
    listKey: v.string(),
    requireOptIn: v.boolean(),
  },
  handler: async (ctx, args) => {
    // Fail closed: an empty key can never match a suppression row, so answering
    // "eligible" for it would be a silent fail-open. Reactive callers may pass
    // placeholders while ids load, so answer "not eligible" instead of throwing.
    if (args.contactHash === "" || args.channel === "") {
      return false;
    }
    if (await suppressedOn(ctx, args.contactHash, GLOBAL_CHANNEL)) {
      return false;
    }
    if (
      args.channel !== GLOBAL_CHANNEL &&
      (await suppressedOn(ctx, args.contactHash, args.channel))
    ) {
      return false;
    }
    if (args.requireOptIn) {
      const proof = await ctx.db
        .query("optInProofs")
        .withIndex("by_hash_list", (q) =>
          q.eq("contactHash", args.contactHash).eq("listKey", args.listKey),
        )
        .unique();
      if (proof === null) {
        return false;
      }
    }
    return true;
  },
  returns: v.boolean(),
});

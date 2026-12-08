import { v } from "convex/values";

import { query } from "./_generated/server";
import { dnc, marketingDnc, strictDnc } from "./shared";
import {
  optInProofView,
  suppressionAuditView,
  suppressionView,
} from "./validators";

export const isSuppressed = query({
  args: { channel: v.optional(v.string()), contactHash: v.string() },
  handler: (ctx, a) => dnc.isSuppressed(ctx, a.contactHash, a.channel),
  returns: v.union(v.null(), suppressionView),
});

export const isSuppressedWithFirst = query({
  args: { channel: v.optional(v.string()), contactHash: v.string() },
  handler: (ctx, a) =>
    dnc.isSuppressed(ctx, a.contactHash, a.channel, { includeFirst: true }),
  returns: v.union(v.null(), suppressionAuditView),
});

export const getOptInProof = query({
  args: { contactHash: v.string(), listKey: v.optional(v.string()) },
  handler: (ctx, a) => dnc.getOptInProof(ctx, a.contactHash, a.listKey),
  returns: v.union(v.null(), optInProofView),
});

export const isEligible = query({
  args: {
    channel: v.optional(v.string()),
    contactHash: v.string(),
    listKey: v.optional(v.string()),
    requireOptIn: v.optional(v.boolean()),
  },
  handler: (ctx, a) =>
    dnc.isEligible(ctx, a.contactHash, {
      ...(a.channel === undefined ? {} : { channel: a.channel }),
      ...(a.listKey === undefined ? {} : { listKey: a.listKey }),
      ...(a.requireOptIn === undefined ? {} : { requireOptIn: a.requireOptIn }),
    }),
  returns: v.boolean(),
});

export const isSuppressedMarketing = query({
  args: { contactHash: v.string() },
  handler: (ctx, a) => marketingDnc.isSuppressed(ctx, a.contactHash),
  returns: v.union(v.null(), suppressionView),
});

export const getOptInProofStrict = query({
  args: { contactHash: v.string() },
  handler: (ctx, a) => strictDnc.getOptInProof(ctx, a.contactHash, "news"),
  returns: v.union(v.null(), optInProofView),
});

export const getContactEmail = query({
  args: { contactHash: v.string() },
  handler: async (ctx, { contactHash }) => {
    const row = await ctx.db
      .query("contacts")
      .withIndex("by_hash", (q) => q.eq("contactHash", contactHash))
      .unique();
    return row?.rawEmail ?? null;
  },
  returns: v.union(v.null(), v.string()),
});

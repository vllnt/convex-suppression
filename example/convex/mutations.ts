import { v } from "convex/values";

import { mutation } from "./_generated/server";
import { dnc, marketingDnc, strictDnc } from "./shared";
import { proofValue, suppressionReason } from "./validators";

export const suppress = mutation({
  args: {
    channel: v.optional(v.string()),
    contactHash: v.string(),
    reason: suppressionReason,
  },
  handler: (ctx, a) =>
    dnc.suppress(
      ctx,
      a.contactHash,
      a.reason,
      a.channel === undefined ? {} : { channel: a.channel },
    ),
  returns: v.null(),
});

export const unsuppress = mutation({
  args: { channel: v.optional(v.string()), contactHash: v.string() },
  handler: (ctx, a) => dnc.unsuppress(ctx, a.contactHash, a.channel),
  returns: v.boolean(),
});

export const recordOptIn = mutation({
  args: {
    contactHash: v.string(),
    listKey: v.optional(v.string()),
    proof: v.optional(proofValue),
    source: v.string(),
  },
  handler: (ctx, a) =>
    dnc.recordOptIn(ctx, a.contactHash, {
      ...(a.listKey === undefined ? {} : { listKey: a.listKey }),
      ...(a.proof === undefined ? {} : { proof: a.proof }),
      source: a.source,
    }),
  returns: v.null(),
});

/** Named-mount variants — prove a second instance is independent. */
export const suppressMarketing = mutation({
  args: { contactHash: v.string(), reason: suppressionReason },
  handler: (ctx, a) => marketingDnc.suppress(ctx, a.contactHash, a.reason),
  returns: v.null(),
});

/** Strict-client variants — exercise the proof validator. */
export const recordOptInStrict = mutation({
  args: { contactHash: v.string(), proof: proofValue },
  handler: (ctx, a) =>
    strictDnc.recordOptIn(ctx, a.contactHash, {
      listKey: "news",
      proof: a.proof,
      source: "double-opt-in",
    }),
  returns: v.null(),
});

/**
 * Host-side contact helper — writes the host's own `contacts` table,
 * outside the component's sandbox, proving host/component table isolation. The host
 * keeps the raw contact ↔ hash mapping; the component only ever holds the hash.
 */
export const addContact = mutation({
  args: { contactHash: v.string(), rawEmail: v.string() },
  handler: async (ctx, { contactHash, rawEmail }) => {
    await ctx.db.insert("contacts", { contactHash, rawEmail });
    return null;
  },
  returns: v.null(),
});

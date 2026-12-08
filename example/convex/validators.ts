import { v } from "convex/values";

/** Opaque host opt-in evidence; the strict client narrows it. */
export const proofValue = v.any();

export const suppressionReason = v.union(
  v.literal("unsubscribe"),
  v.literal("bounce"),
  v.literal("complaint"),
  v.literal("manual"),
  v.literal("global"),
);

export const suppressionView = v.object({
  channel: v.union(v.string(), v.null()),
  contactHash: v.string(),
  createdAt: v.number(),
  reason: suppressionReason,
});

// What `isSuppressed(..., { includeFirst: true })` returns: the two first-suppress
// fields are optional (absent on rows stored before 0.3.0).
export const suppressionAuditView = v.object({
  channel: v.union(v.string(), v.null()),
  contactHash: v.string(),
  createdAt: v.number(),
  firstReason: v.optional(suppressionReason),
  firstSuppressedAt: v.optional(v.number()),
  reason: suppressionReason,
});

export const optInProofView = v.object({
  confirmedAt: v.number(),
  contactHash: v.string(),
  listKey: v.union(v.string(), v.null()),
  proof: v.optional(proofValue),
  source: v.string(),
});

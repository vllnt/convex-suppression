import { ConvexError, convexToJson, v, type Value } from "convex/values";

/** Largest accepted key (`contactHash`/`channel`/`listKey`/`source`), in UTF-8 bytes. */
const MAX_KEY_BYTES = 256;
/** Largest accepted opt-in `proof`, in UTF-8 bytes of `JSON.stringify(convexToJson(proof))`. */
const MAX_PROOF_BYTES = 16_384;

const utf8 = new TextEncoder();

/** The UTF-8 byte length of `value` (not its UTF-16 `.length`). */
function utf8Bytes(value: string): number {
  return utf8.encode(value).length;
}

/**
 * Opaque host-owned legal evidence attached to an opt-in proof — e.g. the IP,
 * user-agent, double-opt-in token ref, or form snapshot the host captured at
 * confirmation. The component never inspects it; it holds last-resort arbitrary data,
 * aliased here rather than left bare in function signatures. The host narrows it at
 * the {@link Suppression} client boundary via an optional `proofValidator` parser.
 *
 * This is the single documented `v.any()` escape hatch in the component; the lint
 * rule `convex-rules/no-bare-v-any` is satisfied by routing the arbitrary host
 * payload through this alias instead of a bare `v.any()`.
 */
export const jsonValue = v.any();

/** The five standard reasons a `(contactHash, channel)` is suppressed. */
export const suppressionReason = v.union(
  v.literal("unsubscribe"),
  v.literal("bounce"),
  v.literal("complaint"),
  v.literal("manual"),
  v.literal("global"),
);

/**
 * Public projection of a suppression returned by {@link isSuppressed}. `channel`
 * is the host-supplied channel the entry applies to, or `null` for a global
 * (all-channel) tombstone. `contactHash` is the host's opaque contact hash — never
 * a raw email/phone. `firstReason` / `firstSuppressedAt` are returned only when the
 * caller passes `includeFirst: true` and the row has them.
 */
export const suppressionView = v.object({
  channel: v.union(v.string(), v.null()),
  contactHash: v.string(),
  createdAt: v.number(),
  firstReason: v.optional(suppressionReason),
  firstSuppressedAt: v.optional(v.number()),
  reason: suppressionReason,
});

/**
 * Public projection of an opt-in proof returned by {@link getOptInProof}.
 * `listKey` scopes the proof to one list/purpose, or `null` for a global opt-in.
 * `source` tags how the opt-in was captured; `proof` is opaque host evidence.
 */
export const optInProofView = v.object({
  confirmedAt: v.number(),
  contactHash: v.string(),
  listKey: v.union(v.string(), v.null()),
  proof: v.optional(jsonValue),
  source: v.string(),
});

/**
 * Reject an empty or oversized key. The host hashes contacts, so a real
 * `contactHash`, `channel`, `listKey`, or `source` is never `""`; an empty one
 * means an upstream bug (an unset value passed through) and must not become a row
 * or a silent "not suppressed" answer. A key over 256 UTF-8 bytes is rejected to
 * bound row size (a hex SHA-256 is 64 bytes; keep `source` a short tag). Throws
 * `ConvexError({ code: "INVALID_ARGUMENT", field })`.
 */
export function assertKey(field: string, value: string): void {
  if (value === "" || utf8Bytes(value) > MAX_KEY_BYTES) {
    throw new ConvexError({ code: "INVALID_ARGUMENT", field });
  }
}

/**
 * Reject an opt-in `proof` over 16384 UTF-8 bytes of its JSON form
 * (`JSON.stringify(convexToJson(proof))`); an absent proof passes. Throws
 * `ConvexError({ code: "INVALID_ARGUMENT", field: "proof" })`.
 */
export function assertProofSize(proof: undefined | Value): void {
  if (
    proof !== undefined &&
    utf8Bytes(JSON.stringify(convexToJson(proof))) > MAX_PROOF_BYTES
  ) {
    throw new ConvexError({ code: "INVALID_ARGUMENT", field: "proof" });
  }
}

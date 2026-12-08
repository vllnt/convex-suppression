/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";

import { api } from "./_generated/api.js";
import schema from "./schema.js";

// The component as the root app: lets `t.run` write rows straight into its tables,
// the way an earlier version without size limits could have stored them.
const modules = import.meta.glob("./**/*.ts");
const setup = () => convexTest(schema, modules);

/** A proof whose Convex JSON form is 40 bytes plus `n` (see the bigint test). */
const pad = (n: number) => ({ n: 1n, p: "x".repeat(n) });
const bytes = (value: string) => new TextEncoder().encode(value).length;
/** Matches the `ConvexError` a key or proof check throws for `field`. */
function invalid(field: string): unknown {
  return expect.objectContaining({ data: { code: "INVALID_ARGUMENT", field } });
}

// Keys at 256 UTF-8 bytes, and one byte more. "é" is 2 bytes, 1 character:
// the multi-byte values prove the limit counts bytes, not characters.
const atLimit = ["a".repeat(256), "é".repeat(128), `${"é".repeat(127)}aa`];
const overLimit = [
  "a".repeat(257),
  `${"é".repeat(128)}a`, // 257 bytes, 129 characters
  "é".repeat(129), // 258 bytes, only 129 characters
];

// `[field]: key` must come after the defaults it replaces. A spread keeps it
// there: the sort rules never move a key across a spread.
const SUPPRESS_DEFAULTS = {
  channel: "email",
  contactHash: "h",
  reason: "manual" as const,
};
const suppressArgs = (field: "channel" | "contactHash", key: string) => ({
  ...SUPPRESS_DEFAULTS,
  [field]: key,
});

const OPT_IN_DEFAULTS = { contactHash: "h", listKey: "news", source: "form" };
const optInArgs = (
  field: "contactHash" | "listKey" | "source",
  key: string,
) => ({ ...OPT_IN_DEFAULTS, [field]: key });

// `{"p":"…"}` is 8 bytes of JSON around the string.
const proofOf = (payload: string) => ({ p: payload });
const proofAtLimit = [
  proofOf("x".repeat(16_376)),
  proofOf("é".repeat(8188)), // 16384 bytes, 8196 characters
];
const proofOverLimit = [
  proofOf("x".repeat(16_377)),
  proofOf(`${"é".repeat(8188)}x`), // 16385 bytes
  proofOf("é".repeat(8189)), // 16386 bytes, only 8197 characters
];

describe("key size limit: 256 UTF-8 bytes", () => {
  test("the test keys sit exactly at and one byte over the limit", () => {
    for (const key of atLimit) expect(bytes(key)).toBe(256);
    expect(overLimit.map(bytes)).toEqual([257, 257, 258]);
    expect(overLimit.map((key) => key.length)).toEqual([257, 129, 129]);
  });

  for (const field of ["contactHash", "channel"] as const) {
    test(`suppress accepts a ${field} of exactly 256 bytes`, async () => {
      const t = setup();
      for (const key of atLimit) {
        const args = suppressArgs(field, key);
        await t.mutation(api.mutations.suppress, args);
        const hit = await t.query(api.queries.isSuppressed, {
          channel: args.channel,
          contactHash: args.contactHash,
        });
        expect(hit?.[field]).toBe(key);
      }
    });

    test(`suppress rejects a ${field} of 257+ bytes and writes nothing`, async () => {
      const t = setup();
      for (const key of overLimit) {
        const args = suppressArgs(field, key);
        await expect(t.mutation(api.mutations.suppress, args)).rejects.toEqual(
          invalid(field),
        );
        expect(
          await t.query(api.queries.isSuppressed, {
            channel: args.channel,
            contactHash: args.contactHash,
          }),
        ).toBeNull();
      }
    });
  }

  for (const field of ["contactHash", "listKey", "source"] as const) {
    test(`recordOptIn accepts a ${field} of exactly 256 bytes`, async () => {
      const t = setup();
      for (const key of atLimit) {
        const args = optInArgs(field, key);
        await t.mutation(api.mutations.recordOptIn, args);
        const proof = await t.query(api.queries.getOptInProof, {
          contactHash: args.contactHash,
          listKey: args.listKey,
        });
        expect(proof?.[field]).toBe(key);
      }
    });

    test(`recordOptIn rejects a ${field} of 257+ bytes and writes nothing`, async () => {
      const t = setup();
      for (const key of overLimit) {
        const args = optInArgs(field, key);
        await expect(
          t.mutation(api.mutations.recordOptIn, args),
        ).rejects.toEqual(invalid(field));
        expect(
          await t.query(api.queries.getOptInProof, {
            contactHash: args.contactHash,
            listKey: args.listKey,
          }),
        ).toBeNull();
      }
    });
  }
});

describe("key size limit with a 4-byte character", () => {
  // "😀" is 4 UTF-8 bytes and 2 UTF-16 code units: 64 of them make 256 bytes.
  const emoji = "😀".repeat(64);

  test("64 emoji pass at 256 bytes; one more byte throws and writes nothing", async () => {
    expect(bytes(emoji)).toBe(256);
    expect(bytes(`${emoji}a`)).toBe(257);
    const t = setup();
    for (const field of ["contactHash", "channel"] as const) {
      await t.mutation(api.mutations.suppress, suppressArgs(field, emoji));
      await expect(
        t.mutation(api.mutations.suppress, suppressArgs(field, `${emoji}a`)),
      ).rejects.toEqual(invalid(field));
    }
    for (const field of ["contactHash", "listKey", "source"] as const) {
      await t.mutation(api.mutations.recordOptIn, optInArgs(field, emoji));
      await expect(
        t.mutation(api.mutations.recordOptIn, optInArgs(field, `${emoji}a`)),
      ).rejects.toEqual(invalid(field));
    }
    const rows = await t.run(async (ctx) => ({
      optInProofs: await ctx.db.query("optInProofs").collect(),
      suppressions: await ctx.db.query("suppressions").collect(),
    }));
    expect(rows.suppressions).toHaveLength(2);
    expect(rows.optInProofs).toHaveLength(3);
  });
});

describe("proof size limit: 16384 UTF-8 bytes of its JSON form", () => {
  test("the test proofs sit exactly at and over the limit", () => {
    const jsonBytes = (proof: object) => bytes(JSON.stringify(proof));
    expect(proofAtLimit.map(jsonBytes)).toEqual([16_384, 16_384]);
    expect(proofOverLimit.map(jsonBytes)).toEqual([16_385, 16_385, 16_386]);
    // The last one is under the limit in characters: only a byte count rejects it.
    expect(JSON.stringify(proofOverLimit[2]).length).toBe(8197);
  });

  test("recordOptIn accepts a proof of exactly 16384 bytes", async () => {
    const t = setup();
    for (const proof of proofAtLimit) {
      await t.mutation(api.mutations.recordOptIn, {
        ...optInArgs("source", "form"),
        proof,
      });
      const stored = await t.query(api.queries.getOptInProof, {
        contactHash: "h",
        listKey: "news",
      });
      expect(stored?.proof).toEqual(proof);
    }
  });

  test("recordOptIn rejects a proof of 16385+ bytes and writes nothing", async () => {
    const t = setup();
    for (const proof of proofOverLimit) {
      await expect(
        t.mutation(api.mutations.recordOptIn, {
          ...optInArgs("source", "form"),
          proof,
        }),
      ).rejects.toEqual(invalid("proof"));
    }
    expect(
      await t.query(api.queries.getOptInProof, {
        contactHash: "h",
        listKey: "news",
      }),
    ).toBeNull();
  });

  test("the proof is measured on its Convex JSON form (a bigint counts as $integer)", async () => {
    const t = setup();
    // convexToJson(1n) is {"$integer":"AQAAAAAAAAA="}, so
    // {"n":{"$integer":"AQAAAAAAAAA="},"p":"…"} is 40 bytes around the string.
    await t.mutation(api.mutations.recordOptIn, {
      ...optInArgs("source", "form"),
      proof: pad(16_384 - 40),
    });
    await expect(
      t.mutation(api.mutations.recordOptIn, {
        ...optInArgs("source", "form"),
        proof: pad(16_384 - 39),
      }),
    ).rejects.toEqual(invalid("proof"));
  });
});

describe("rows stored before the limit stay readable", () => {
  const longHash = "h".repeat(300);
  const longChannel = "é".repeat(200); // 400 bytes
  const longList = "l".repeat(1000);
  const longSource = "s".repeat(257);
  const bigProof = { p: "x".repeat(20_000) };

  async function seed() {
    const t = setup();
    await t.run(async (ctx) => {
      await ctx.db.insert("suppressions", {
        channel: longChannel,
        contactHash: longHash,
        createdAt: 5,
        reason: "bounce",
      });
      await ctx.db.insert("optInProofs", {
        confirmedAt: 7,
        contactHash: longHash,
        listKey: longList,
        proof: bigProof,
        source: longSource,
      });
    });
    return t;
  }

  test("isSuppressed, isEligible and getOptInProof read long-key rows", async () => {
    const t = await seed();
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: longChannel,
        contactHash: longHash,
      }),
    ).toEqual({
      channel: longChannel,
      contactHash: longHash,
      createdAt: 5,
      reason: "bounce",
    });
    expect(
      await t.query(api.queries.isEligible, {
        channel: longChannel,
        contactHash: longHash,
        listKey: longList,
        requireOptIn: false,
      }),
    ).toBe(false);
    // Another channel is not suppressed, and the long-key opt-in satisfies the gate.
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: longHash,
        listKey: longList,
        requireOptIn: true,
      }),
    ).toBe(true);
    expect(
      await t.query(api.queries.getOptInProof, {
        contactHash: longHash,
        listKey: longList,
      }),
    ).toEqual({
      confirmedAt: 7,
      contactHash: longHash,
      listKey: longList,
      proof: bigProof,
      source: longSource,
    });
  });

  test("suppress and recordOptIn on a long key throw and leave the row unchanged", async () => {
    const t = await seed();
    await expect(
      t.mutation(api.mutations.suppress, {
        channel: longChannel,
        contactHash: longHash,
        reason: "complaint",
      }),
    ).rejects.toEqual(invalid("contactHash"));
    await expect(
      t.mutation(api.mutations.recordOptIn, {
        contactHash: longHash,
        listKey: longList,
        source: "form",
      }),
    ).rejects.toEqual(invalid("contactHash"));
    const rows = await t.run(async (ctx) => ({
      optInProofs: await ctx.db.query("optInProofs").collect(),
      suppressions: await ctx.db.query("suppressions").collect(),
    }));
    expect(rows.suppressions).toHaveLength(1);
    expect(rows.suppressions[0]).toMatchObject({
      createdAt: 5,
      reason: "bounce",
    });
    expect(rows.optInProofs).toHaveLength(1);
    expect(rows.optInProofs[0]).toMatchObject({
      confirmedAt: 7,
      proof: bigProof,
      source: longSource,
    });
  });

  test("a short-key row with a proof over 16384 bytes stays readable; re-recording it throws, a smaller proof replaces it", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      await ctx.db.insert("optInProofs", {
        confirmedAt: 7,
        contactHash: "h",
        listKey: "news",
        proof: bigProof,
        source: "form",
      });
    });
    const read = () =>
      t.query(api.queries.getOptInProof, { contactHash: "h", listKey: "news" });
    const stored = await read();
    expect(stored?.proof).toEqual(bigProof);
    await expect(
      t.mutation(api.mutations.recordOptIn, {
        ...optInArgs("source", "form"),
        proof: bigProof,
      }),
    ).rejects.toEqual(invalid("proof"));
    expect(await read()).toMatchObject({ confirmedAt: 7, proof: bigProof });
    await t.mutation(api.mutations.recordOptIn, {
      ...optInArgs("source", "form"),
      proof: { p: "small" },
    });
    const replaced = await read();
    expect(replaced?.proof).toEqual({ p: "small" });
  });

  test("rows 0.1.0 stored with an empty key: isSuppressed and getOptInProof return them, unsuppress removes them", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      await ctx.db.insert("suppressions", {
        channel: "email",
        contactHash: "",
        createdAt: 1,
        reason: "bounce",
      });
      await ctx.db.insert("suppressions", {
        channel: "",
        contactHash: "h",
        createdAt: 2,
        reason: "manual",
      });
      await ctx.db.insert("optInProofs", {
        confirmedAt: 3,
        contactHash: "",
        listKey: "news",
        source: "form",
      });
      await ctx.db.insert("optInProofs", {
        confirmedAt: 4,
        contactHash: "h",
        listKey: "",
        source: "import",
      });
    });
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "email",
        contactHash: "",
      }),
    ).toEqual({
      channel: "email",
      contactHash: "",
      createdAt: 1,
      reason: "bounce",
    });
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "",
        contactHash: "h",
      }),
    ).toEqual({
      channel: "",
      contactHash: "h",
      createdAt: 2,
      reason: "manual",
    });
    expect(
      await t.query(api.queries.getOptInProof, {
        contactHash: "",
        listKey: "news",
      }),
    ).toMatchObject({
      confirmedAt: 3,
      contactHash: "",
      listKey: "news",
      source: "form",
    });
    expect(
      await t.query(api.queries.getOptInProof, {
        contactHash: "h",
        listKey: "",
      }),
    ).toMatchObject({
      confirmedAt: 4,
      contactHash: "h",
      listKey: "",
      source: "import",
    });
    // The send gate still fails closed on an empty key.
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "",
        listKey: "news",
        requireOptIn: false,
      }),
    ).toBe(false);
    expect(
      await t.mutation(api.mutations.unsuppress, {
        channel: "email",
        contactHash: "",
      }),
    ).toBe(true);
    expect(
      await t.mutation(api.mutations.unsuppress, {
        channel: "",
        contactHash: "h",
      }),
    ).toBe(true);
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "email",
        contactHash: "",
      }),
    ).toBeNull();
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "",
        contactHash: "h",
      }),
    ).toBeNull();
  });

  test("unsuppress is not size-checked and removes a long-key row", async () => {
    const t = await seed();
    expect(
      await t.mutation(api.mutations.unsuppress, {
        channel: longChannel,
        contactHash: longHash,
      }),
    ).toBe(true);
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: longChannel,
        contactHash: longHash,
      }),
    ).toBeNull();
  });
});

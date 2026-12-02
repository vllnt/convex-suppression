/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api.js";
import schema from "./schema.js";

// The component as the root app: lets `t.run` read and write its rows directly.
const modules = import.meta.glob("./**/*.ts");
const setup = () => convexTest(schema, modules);
const key = { contactHash: "h", channel: "email" };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the first suppress of an entry is kept", () => {
  test("a later bounce keeps the first complaint in firstReason / firstSuppressedAt", async () => {
    const t = setup();
    vi.setSystemTime(1_000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "complaint" });
    vi.setSystemTime(9_000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "bounce" });

    expect(
      await t.query(api.queries.isSuppressed, { ...key, includeFirst: true }),
    ).toEqual({
      contactHash: "h",
      channel: "email",
      reason: "bounce",
      createdAt: 9_000,
      firstReason: "complaint",
      firstSuppressedAt: 1_000,
    });
  });

  test("without includeFirst the result is exactly today's four fields", async () => {
    const t = setup();
    vi.setSystemTime(1_000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "complaint" });
    vi.setSystemTime(9_000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "bounce" });

    const expected = { contactHash: "h", channel: "email", reason: "bounce", createdAt: 9_000 };
    expect(await t.query(api.queries.isSuppressed, key)).toEqual(expected);
    expect(
      await t.query(api.queries.isSuppressed, { ...key, includeFirst: false }),
    ).toEqual(expected);
  });

  test("the global entry carries its first suppress too", async () => {
    const t = setup();
    vi.setSystemTime(1_000);
    await t.mutation(api.mutations.suppress, { contactHash: "h", channel: "*", reason: "manual" });
    vi.setSystemTime(2_000);
    await t.mutation(api.mutations.suppress, { contactHash: "h", channel: "*", reason: "global" });

    expect(
      await t.query(api.queries.isSuppressed, { ...key, includeFirst: true }),
    ).toMatchObject({ channel: null, reason: "global", firstReason: "manual", firstSuppressedAt: 1_000 });
  });

  test("unsuppress then suppress starts a new entry with a new first suppress", async () => {
    const t = setup();
    vi.setSystemTime(1_000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "complaint" });
    await t.mutation(api.mutations.unsuppress, key);
    vi.setSystemTime(5_000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "unsubscribe" });

    expect(
      await t.query(api.queries.isSuppressed, { ...key, includeFirst: true }),
    ).toMatchObject({ firstReason: "unsubscribe", firstSuppressedAt: 5_000 });
  });
});

describe("rows stored before the first-suppress fields existed", () => {
  async function seedLegacy() {
    const t = setup();
    await t.run(async (ctx) => {
      await ctx.db.insert("suppressions", { ...key, reason: "complaint", createdAt: 1_000 });
    });
    return t;
  }

  test("read without firstReason / firstSuppressedAt, also with includeFirst", async () => {
    const t = await seedLegacy();
    const expected = { contactHash: "h", channel: "email", reason: "complaint", createdAt: 1_000 };
    expect(await t.query(api.queries.isSuppressed, { ...key, includeFirst: true })).toEqual(expected);
    expect(await t.query(api.queries.isSuppressed, key)).toEqual(expected);
  });

  test("a later suppress does not invent a first suppress for them", async () => {
    const t = await seedLegacy();
    vi.setSystemTime(9_000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "bounce" });

    expect(
      await t.query(api.queries.isSuppressed, { ...key, includeFirst: true }),
    ).toEqual({ contactHash: "h", channel: "email", reason: "bounce", createdAt: 9_000 });
    const rows = await t.run((ctx) => ctx.db.query("suppressions").collect());
    expect(rows[0]).not.toHaveProperty("firstReason");
    expect(rows[0]).not.toHaveProperty("firstSuppressedAt");
  });
});

/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api } from "./_generated/api.js";
import schema from "./schema.js";

// The component as the root app: lets `t.run` read and write its rows directly.
const modules = import.meta.glob("./**/*.ts");
const setup = () => convexTest(schema, modules);
const key = { channel: "email", contactHash: "h" };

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
    vi.setSystemTime(1000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "complaint" });
    vi.setSystemTime(9000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "bounce" });

    expect(
      await t.query(api.queries.isSuppressed, { ...key, includeFirst: true }),
    ).toEqual({
      channel: "email",
      contactHash: "h",
      createdAt: 9000,
      firstReason: "complaint",
      firstSuppressedAt: 1000,
      reason: "bounce",
    });
  });

  test("without includeFirst the result is exactly today's four fields", async () => {
    const t = setup();
    vi.setSystemTime(1000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "complaint" });
    vi.setSystemTime(9000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "bounce" });

    const expected = {
      channel: "email",
      contactHash: "h",
      createdAt: 9000,
      reason: "bounce",
    };
    expect(await t.query(api.queries.isSuppressed, key)).toEqual(expected);
    expect(
      await t.query(api.queries.isSuppressed, { ...key, includeFirst: false }),
    ).toEqual(expected);
  });

  test("the global entry carries its first suppress too", async () => {
    const t = setup();
    vi.setSystemTime(1000);
    await t.mutation(api.mutations.suppress, {
      channel: "*",
      contactHash: "h",
      reason: "manual",
    });
    vi.setSystemTime(2000);
    await t.mutation(api.mutations.suppress, {
      channel: "*",
      contactHash: "h",
      reason: "global",
    });

    expect(
      await t.query(api.queries.isSuppressed, { ...key, includeFirst: true }),
    ).toMatchObject({
      channel: null,
      firstReason: "manual",
      firstSuppressedAt: 1000,
      reason: "global",
    });
  });

  test("unsuppress then suppress starts a new entry with a new first suppress", async () => {
    const t = setup();
    vi.setSystemTime(1000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "complaint" });
    await t.mutation(api.mutations.unsuppress, key);
    vi.setSystemTime(5000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "unsubscribe" });

    expect(
      await t.query(api.queries.isSuppressed, { ...key, includeFirst: true }),
    ).toMatchObject({ firstReason: "unsubscribe", firstSuppressedAt: 5000 });
  });
});

/** A store holding one suppression row written before 0.3.0. */
async function seedLegacy() {
  const t = setup();
  await t.run(async (ctx) => {
    await ctx.db.insert("suppressions", {
      ...key,
      createdAt: 1000,
      reason: "complaint",
    });
  });
  return t;
}

describe("rows stored before the first-suppress fields existed", () => {
  test("read without firstReason / firstSuppressedAt, also with includeFirst", async () => {
    const t = await seedLegacy();
    const expected = {
      channel: "email",
      contactHash: "h",
      createdAt: 1000,
      reason: "complaint",
    };
    expect(
      await t.query(api.queries.isSuppressed, { ...key, includeFirst: true }),
    ).toEqual(expected);
    expect(await t.query(api.queries.isSuppressed, key)).toEqual(expected);
  });

  test("a later suppress does not invent a first suppress for them", async () => {
    const t = await seedLegacy();
    vi.setSystemTime(9000);
    await t.mutation(api.mutations.suppress, { ...key, reason: "bounce" });

    expect(
      await t.query(api.queries.isSuppressed, { ...key, includeFirst: true }),
    ).toEqual({
      channel: "email",
      contactHash: "h",
      createdAt: 9000,
      reason: "bounce",
    });
    const rows = await t.run((ctx) => ctx.db.query("suppressions").collect());
    expect(rows[0]).not.toHaveProperty("firstReason");
    expect(rows[0]).not.toHaveProperty("firstSuppressedAt");
  });
});

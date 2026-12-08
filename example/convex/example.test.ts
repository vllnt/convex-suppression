import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { Suppression, type SuppressionReason } from "../../src/client";
import { register } from "../../src/test";

import { api, components } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  const t = convexTest(schema, modules);
  register(t); // default "suppression" mount
  register(t, "marketing"); // second named mount — proves mount-safety
  return t;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

/** Matches the `ConvexError` a key or proof check throws for `field`. */
function invalid(field: string): unknown {
  return expect.objectContaining({ data: { code: "INVALID_ARGUMENT", field } });
}

/** A strict client whose proof validator rejects every proof. */
function rejectAll() {
  return new Suppression<{ ip: string }>(components.suppression, {
    proofValidator: () => {
      throw new Error("invalid proof");
    },
  });
}

describe("suppression — the do-not-contact gate (happy path)", () => {
  test("suppress → isSuppressed → unsuppress walks a channel entry", async () => {
    const t = setup();
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "email",
        contactHash: "h1",
      }),
    ).toBeNull();

    vi.setSystemTime(1000);
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "h1",
      reason: "complaint",
    });
    const hit = await t.query(api.queries.isSuppressed, {
      channel: "email",
      contactHash: "h1",
    });
    expect(hit?.channel).toBe("email");
    expect(hit?.reason).toBe("complaint");
    expect(hit?.createdAt).toBe(1000);

    // suppressing email does not suppress sms
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "sms",
        contactHash: "h1",
      }),
    ).toBeNull();

    const removed = await t.mutation(api.mutations.unsuppress, {
      channel: "email",
      contactHash: "h1",
    });
    expect(removed).toBe(true);
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "email",
        contactHash: "h1",
      }),
    ).toBeNull();
  });

  test("a global suppression (no channel) matches every channel and reports null channel", async () => {
    const t = setup();
    await t.mutation(api.mutations.suppress, {
      contactHash: "hg",
      reason: "global",
    });
    const onEmail = await t.query(api.queries.isSuppressed, {
      channel: "email",
      contactHash: "hg",
    });
    expect(onEmail?.channel).toBeNull();
    expect(onEmail?.reason).toBe("global");
    // also matches a different channel
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "push",
        contactHash: "hg",
      }),
    ).not.toBeNull();
    // and the global-only check (no channel arg)
    expect(
      await t.query(api.queries.isSuppressed, { contactHash: "hg" }),
    ).not.toBeNull();
  });

  test("recordOptIn → getOptInProof round-trips on a list", async () => {
    const t = setup();
    expect(
      await t.query(api.queries.getOptInProof, {
        contactHash: "h2",
        listKey: "news",
      }),
    ).toBeNull();

    vi.setSystemTime(500);
    await t.mutation(api.mutations.recordOptIn, {
      contactHash: "h2",
      listKey: "news",
      proof: { ip: "1.2.3.4" },
      source: "double-opt-in",
    });
    const proof = await t.query(api.queries.getOptInProof, {
      contactHash: "h2",
      listKey: "news",
    });
    expect(proof?.listKey).toBe("news");
    expect(proof?.source).toBe("double-opt-in");
    expect(proof?.proof).toEqual({ ip: "1.2.3.4" });
    expect(proof?.confirmedAt).toBe(500);
  });

  test("a global opt-in (no listKey) reports a null listKey", async () => {
    const t = setup();
    await t.mutation(api.mutations.recordOptIn, {
      contactHash: "hgo",
      source: "import",
    });
    const proof = await t.query(api.queries.getOptInProof, {
      contactHash: "hgo",
    });
    expect(proof?.listKey).toBeNull();
    expect(proof?.source).toBe("import");
    expect(proof?.proof).toBeUndefined();
  });
});

describe("suppression — isEligible (the send gate)", () => {
  test("an unknown contact is eligible (not suppressed, no opt-in required)", async () => {
    const t = setup();
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "fresh",
      }),
    ).toBe(true);
  });

  test("a suppressed contact is not eligible", async () => {
    const t = setup();
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "sup",
      reason: "unsubscribe",
    });
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "sup",
      }),
    ).toBe(false);
    // a global suppression blocks every channel through the gate too
    await t.mutation(api.mutations.suppress, {
      contactHash: "supg",
      reason: "global",
    });
    expect(
      await t.query(api.queries.isEligible, {
        channel: "sms",
        contactHash: "supg",
      }),
    ).toBe(false);
  });

  test("requireOptIn blocks a contact without a recorded opt-in, allows one with it", async () => {
    const t = setup();
    // no opt-in yet → blocked when required
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "m1",
        listKey: "news",
        requireOptIn: true,
      }),
    ).toBe(false);
    await t.mutation(api.mutations.recordOptIn, {
      contactHash: "m1",
      listKey: "news",
      source: "double-opt-in",
    });
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "m1",
        listKey: "news",
        requireOptIn: true,
      }),
    ).toBe(true);
  });

  test("a global-only eligibility check skips the per-channel read", async () => {
    const t = setup();
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "ch",
      reason: "bounce",
    });
    // checking the global gate (no channel) does not see the email-only suppression
    expect(await t.query(api.queries.isEligible, { contactHash: "ch" })).toBe(
      true,
    );
  });
});

describe("suppression — idempotency & adversarial", () => {
  test("re-suppressing the same (hash, channel) updates in place, does not duplicate", async () => {
    const t = setup();
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "dup",
      reason: "bounce",
    });
    vi.setSystemTime(2000);
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "dup",
      reason: "complaint",
    });
    // .unique() would throw if a duplicate row existed — single row, reason updated
    const hit = await t.query(api.queries.isSuppressed, {
      channel: "email",
      contactHash: "dup",
    });
    expect(hit?.reason).toBe("complaint");
    expect(hit?.createdAt).toBe(2000);
  });

  test("re-suppressing keeps the first suppress, read with includeFirst", async () => {
    const t = setup();
    vi.setSystemTime(1000);
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "first",
      reason: "complaint",
    });
    vi.setSystemTime(9000);
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "first",
      reason: "bounce",
    });
    expect(
      await t.query(api.queries.isSuppressedWithFirst, {
        channel: "email",
        contactHash: "first",
      }),
    ).toEqual({
      channel: "email",
      contactHash: "first",
      createdAt: 9000,
      firstReason: "complaint",
      firstSuppressedAt: 1000,
      reason: "bounce",
    });
    // Without the option the result matches what earlier versions returned.
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "email",
        contactHash: "first",
      }),
    ).toEqual({
      channel: "email",
      contactHash: "first",
      createdAt: 9000,
      reason: "bounce",
    });
  });

  test("re-recording an opt-in for the same (hash, list) updates in place", async () => {
    const t = setup();
    await t.mutation(api.mutations.recordOptIn, {
      contactHash: "od",
      listKey: "news",
      source: "checkbox",
    });
    vi.setSystemTime(3000);
    await t.mutation(api.mutations.recordOptIn, {
      contactHash: "od",
      listKey: "news",
      proof: { ip: "9.9.9.9" },
      source: "double-opt-in",
    });
    const proof = await t.query(api.queries.getOptInProof, {
      contactHash: "od",
      listKey: "news",
    });
    expect(proof?.source).toBe("double-opt-in");
    expect(proof?.proof).toEqual({ ip: "9.9.9.9" });
    expect(proof?.confirmedAt).toBe(3000);
  });

  test("isSuppressed on an unknown address returns null", async () => {
    const t = setup();
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "email",
        contactHash: "ghost",
      }),
    ).toBeNull();
  });

  test("unsuppress on an address that was never suppressed is a no-op false", async () => {
    const t = setup();
    expect(
      await t.mutation(api.mutations.unsuppress, {
        channel: "email",
        contactHash: "ghost",
      }),
    ).toBe(false);
  });

  test("unsuppress with no channel clears the global entry only", async () => {
    const t = setup();
    await t.mutation(api.mutations.suppress, {
      contactHash: "ug",
      reason: "global",
    });
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "ug",
      reason: "bounce",
    });
    // unsuppress with no channel arg → clears the global row, leaves the email row
    expect(
      await t.mutation(api.mutations.unsuppress, { contactHash: "ug" }),
    ).toBe(true);
    // the global tombstone is gone, but the email-channel suppression remains
    const stillEmail = await t.query(api.queries.isSuppressed, {
      channel: "email",
      contactHash: "ug",
    });
    expect(stillEmail?.channel).toBe("email");
    expect(stillEmail?.reason).toBe("bounce");
  });

  test("getOptInProof on an unknown (hash, list) returns null", async () => {
    const t = setup();
    expect(
      await t.query(api.queries.getOptInProof, {
        contactHash: "ghost",
        listKey: "news",
      }),
    ).toBeNull();
  });
});

describe("suppression — host proof validator (strict client)", () => {
  test("a valid proof round-trips through the strict client", async () => {
    const t = setup();
    await t.mutation(api.mutations.recordOptInStrict, {
      contactHash: "s_ok",
      proof: { ip: "5.5.5.5" },
    });
    const proof = await t.query(api.queries.getOptInProofStrict, {
      contactHash: "s_ok",
    });
    expect(proof?.proof).toEqual({ ip: "5.5.5.5" });
  });

  test("a proof failing the host validator is rejected before storage", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.recordOptInStrict, {
        contactHash: "s_bad",
        proof: { ip: 123 },
      }),
    ).rejects.toThrow(/invalid proof/);
    expect(
      await t.query(api.queries.getOptInProof, {
        contactHash: "s_bad",
        listKey: "news",
      }),
    ).toBeNull();
  });
});

describe("suppression — mount-safety (independent named mount)", () => {
  test("the same contactHash suppressed in two mounts is independent", async () => {
    const t = setup();
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "shared",
      reason: "manual",
    });
    // marketing mount has no entry for the same hash
    expect(
      await t.query(api.queries.isSuppressedMarketing, {
        contactHash: "shared",
      }),
    ).toBeNull();
    // suppress on the marketing mount; the default mount is unaffected
    await t.mutation(api.mutations.suppressMarketing, {
      contactHash: "shared",
      reason: "global",
    });
    const view1 = await t.query(api.queries.isSuppressedMarketing, {
      contactHash: "shared",
    });
    expect(view1?.reason).toBe("global");
    // default mount still only has the email-channel manual entry
    const view2 = await t.query(api.queries.isSuppressed, {
      channel: "email",
      contactHash: "shared",
    });
    expect(view2?.reason).toBe("manual");
  });
});

describe("suppression — host/component table isolation", () => {
  test("the host's raw contact lives in the host table, separate from the component", async () => {
    const t = setup();
    await t.mutation(api.mutations.addContact, {
      contactHash: "iso",
      rawEmail: "a@b.com",
    });
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "iso",
      reason: "unsubscribe",
    });
    // the raw email is readable from the host table; the component never holds it
    expect(
      await t.query(api.queries.getContactEmail, { contactHash: "iso" }),
    ).toBe("a@b.com");
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "email",
        contactHash: "iso",
      }),
    ).not.toBeNull();
    // a suppression for a hash with no host contact is fine — fully decoupled
    // (the tombstone survives erasure of the host contact)
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "erased",
      reason: "unsubscribe",
    });
    expect(
      await t.query(api.queries.getContactEmail, { contactHash: "erased" }),
    ).toBeNull();
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "email",
        contactHash: "erased",
      }),
    ).not.toBeNull();
  });
});

describe("suppression — empty keys are rejected (fail closed)", () => {
  test("suppress rejects an empty contactHash or channel and writes nothing", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.suppress, { contactHash: "", reason: "manual" }),
    ).rejects.toEqual(invalid("contactHash"));
    await expect(
      t.mutation(api.mutations.suppress, {
        channel: "",
        contactHash: "h",
        reason: "manual",
      }),
    ).rejects.toEqual(invalid("channel"));
    expect(
      await t.query(api.queries.isSuppressed, { contactHash: "h" }),
    ).toBeNull();
  });

  test("recordOptIn rejects an empty contactHash, listKey, or source", async () => {
    const t = setup();
    await expect(
      t.mutation(api.mutations.recordOptIn, {
        contactHash: "",
        source: "form",
      }),
    ).rejects.toEqual(invalid("contactHash"));
    await expect(
      t.mutation(api.mutations.recordOptIn, {
        contactHash: "h",
        listKey: "",
        source: "form",
      }),
    ).rejects.toEqual(invalid("listKey"));
    await expect(
      t.mutation(api.mutations.recordOptIn, { contactHash: "h", source: "" }),
    ).rejects.toEqual(invalid("source"));
    expect(
      await t.query(api.queries.getOptInProof, { contactHash: "h" }),
    ).toBeNull();
  });

  test("isEligible fails closed (false, no throw) on an empty contactHash or channel", async () => {
    const t = setup();
    expect(await t.query(api.queries.isEligible, { contactHash: "" })).toBe(
      false,
    );
    expect(
      await t.query(api.queries.isEligible, { channel: "", contactHash: "h" }),
    ).toBe(false);
  });

  test("isSuppressed with an empty contactHash or channel: empty hash is null, empty channel checks only the global entry", async () => {
    const t = setup();
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "email",
        contactHash: "",
      }),
    ).toBeNull();
    // No global entry: an empty channel matches nothing.
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "",
        contactHash: "g",
      }),
    ).toBeNull();
    await t.mutation(api.mutations.suppress, {
      contactHash: "g",
      reason: "manual",
    });
    // With a global entry: an empty channel still returns it (global is read first).
    const entry = await t.query(api.queries.isSuppressed, {
      channel: "",
      contactHash: "g",
    });
    expect(entry?.channel).toBeNull();
    expect(entry?.reason).toBe("manual");
    expect(
      await t.query(api.queries.isEligible, { channel: "", contactHash: "g" }),
    ).toBe(false);
  });

  test("keys are exact-match: case and whitespace variants are distinct (host normalizes)", async () => {
    const t = setup();
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "abc",
      reason: "unsubscribe",
    });
    for (const [contactHash, channel] of [
      ["ABC", "email"],
      [" abc", "email"],
      ["abc", "Email"],
    ] as const) {
      expect(
        await t.query(api.queries.isEligible, { channel, contactHash }),
      ).toBe(true);
    }
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "abc",
      }),
    ).toBe(false);
  });
});

describe("suppression — size limits through the client (UTF-8 bytes)", () => {
  // 256 UTF-8 bytes each; "é" is 2 bytes, so 128 of them are 128 characters.
  const atLimit = ["a".repeat(256), "é".repeat(128)];
  // 257 and 258 bytes; "é" × 129 is only 129 characters.
  const overLimit = ["a".repeat(257), "é".repeat(129)];

  test("suppress: contactHash and channel pass at 256 bytes, throw at 257+", async () => {
    const t = setup();
    for (const key of atLimit) {
      await t.mutation(api.mutations.suppress, {
        channel: key,
        contactHash: key,
        reason: "manual",
      });
      expect(
        await t.query(api.queries.isEligible, {
          channel: key,
          contactHash: key,
        }),
      ).toBe(false);
    }
    for (const key of overLimit) {
      await expect(
        t.mutation(api.mutations.suppress, {
          contactHash: key,
          reason: "manual",
        }),
      ).rejects.toEqual(invalid("contactHash"));
      await expect(
        t.mutation(api.mutations.suppress, {
          channel: key,
          contactHash: "h",
          reason: "manual",
        }),
      ).rejects.toEqual(invalid("channel"));
    }
    expect(
      await t.query(api.queries.isSuppressed, { contactHash: "h" }),
    ).toBeNull();
  });

  test("recordOptIn: contactHash, listKey and source pass at 256 bytes, throw at 257+", async () => {
    const t = setup();
    for (const key of atLimit) {
      await t.mutation(api.mutations.recordOptIn, {
        contactHash: key,
        listKey: key,
        source: key,
      });
      const view3 = await t.query(api.queries.getOptInProof, {
        contactHash: key,
        listKey: key,
      });
      expect(view3?.source).toBe(key);
    }
    // `[field]` comes after the spread, so it replaces its default.
    const defaults = { contactHash: "h", listKey: "news", source: "form" };
    for (const key of overLimit) {
      for (const field of ["contactHash", "listKey", "source"] as const) {
        await expect(
          t.mutation(api.mutations.recordOptIn, { ...defaults, [field]: key }),
        ).rejects.toEqual(invalid(field));
      }
    }
    expect(
      await t.query(api.queries.getOptInProof, {
        contactHash: "h",
        listKey: "news",
      }),
    ).toBeNull();
  });

  test("recordOptIn: proof passes at 16384 JSON bytes, throws at 16385+", async () => {
    const t = setup();
    // {"p":"…"} is 8 bytes of JSON around the string.
    const record = (p: string) =>
      t.mutation(api.mutations.recordOptIn, {
        contactHash: "h",
        listKey: "news",
        proof: { p },
        source: "form",
      });
    await record("é".repeat(8188)); // 16384 bytes
    const view4 = await t.query(api.queries.getOptInProof, {
      contactHash: "h",
      listKey: "news",
    });
    expect(view4?.proof).toEqual({ p: "é".repeat(8188) });
    await expect(record("x".repeat(16_377))).rejects.toEqual(invalid("proof"));
    // 16386 bytes but only 8197 characters of JSON: a character count would pass it.
    await expect(record("é".repeat(8189))).rejects.toEqual(invalid("proof"));
  });
});

describe("suppression — a proofValidator error from recordOptIn is a rejected promise", () => {
  const options = { listKey: "news", proof: { ip: "1.1.1.1" }, source: "form" };

  test("the call does not throw synchronously; it returns a promise that rejects", async () => {
    const t = setup();
    await t.mutation(async (ctx) => {
      let pending: Promise<null> | undefined;
      expect(() => {
        pending = rejectAll().recordOptIn(ctx, "c_sync", options);
      }).not.toThrow();
      expect(pending).toBeInstanceOf(Promise);
      await expect(pending).rejects.toThrow("invalid proof");
    });
  });

  test("await inside try/catch catches it", async () => {
    const t = setup();
    const caught = await t.mutation(async (ctx) => {
      try {
        await rejectAll().recordOptIn(ctx, "c_try", options);
        return null;
      } catch (error) {
        return (error as Error).message;
      }
    });
    expect(caught).toBe("invalid proof");
  });

  test(".catch() on the returned promise catches it", async () => {
    const t = setup();
    const caught = await t.mutation((ctx) =>
      rejectAll()
        .recordOptIn(ctx, "c_catch", options)
        .then(
          () => null,
          (error: unknown) => (error as Error).message,
        )
        .catch(() => "unreachable"),
    );
    expect(caught).toBe("invalid proof");
    const viaCatch = await t.mutation((ctx) =>
      rejectAll()
        .recordOptIn(ctx, "c_catch", options)
        .catch((error: unknown) => (error as Error).message),
    );
    expect(viaCatch).toBe("invalid proof");
  });

  test("nothing is written when the validator rejects", async () => {
    const t = setup();
    await t.mutation(async (ctx) => {
      await expect(
        rejectAll().recordOptIn(ctx, "c_none", options),
      ).rejects.toThrow();
    });
    expect(
      await t.query(api.queries.getOptInProof, {
        contactHash: "c_none",
        listKey: "news",
      }),
    ).toBeNull();
  });
});

describe("suppression — documented channel, list and reason semantics", () => {
  test("a global entry wins over a channel entry: isSuppressed returns the global one", async () => {
    const t = setup();
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "gw",
      reason: "bounce",
    });
    await t.mutation(api.mutations.suppress, {
      contactHash: "gw",
      reason: "manual",
    });
    const hit = await t.query(api.queries.isSuppressed, {
      channel: "email",
      contactHash: "gw",
    });
    expect(hit).toMatchObject({
      channel: null,
      contactHash: "gw",
      reason: "manual",
    });
  });

  test("README resubscribeEmail keeps a blockEverywhere contact blocked on every channel", async () => {
    const t = setup();
    // README blockEverywhere, then resubscribeEmail (removes only the email entry).
    await t.mutation(api.mutations.suppress, {
      contactHash: "rs",
      reason: "manual",
    });
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "rs",
      reason: "bounce",
    });
    expect(
      await t.mutation(api.mutations.unsuppress, {
        channel: "email",
        contactHash: "rs",
      }),
    ).toBe(true);
    for (const channel of ["sms", "push", "email"]) {
      expect(
        await t.query(api.queries.isEligible, { channel, contactHash: "rs" }),
      ).toBe(false);
    }
    // An explicit removal of the global entry, and nothing else, re-opens the channels.
    expect(
      await t.mutation(api.mutations.unsuppress, { contactHash: "rs" }),
    ).toBe(true);
    expect(
      await t.query(api.queries.isEligible, {
        channel: "sms",
        contactHash: "rs",
      }),
    ).toBe(true);
  });

  test("removing a channel entry leaves the global entry", async () => {
    const t = setup();
    await t.mutation(api.mutations.suppress, {
      contactHash: "rc",
      reason: "manual",
    });
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "rc",
      reason: "bounce",
    });
    expect(
      await t.mutation(api.mutations.unsuppress, {
        channel: "email",
        contactHash: "rc",
      }),
    ).toBe(true);
    const view5 = await t.query(api.queries.isSuppressed, {
      channel: "email",
      contactHash: "rc",
    });
    expect(view5?.channel).toBeNull();
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "rc",
      }),
    ).toBe(false);
  });

  test('"*" as a channel or listKey targets the global entry', async () => {
    const t = setup();
    await t.mutation(api.mutations.suppress, {
      channel: "*",
      contactHash: "star",
      reason: "manual",
    });
    const view6 = await t.query(api.queries.isSuppressed, {
      channel: "sms",
      contactHash: "star",
    });
    expect(view6?.channel).toBeNull();
    expect(
      await t.mutation(api.mutations.unsuppress, { contactHash: "star" }),
    ).toBe(true);
    await t.mutation(api.mutations.recordOptIn, {
      contactHash: "star",
      listKey: "*",
      source: "import",
    });
    const view8 = await t.query(api.queries.getOptInProof, {
      contactHash: "star",
    });
    expect(view8?.listKey).toBeNull();
  });

  test('reason "global" with a channel blocks only that channel', async () => {
    const t = setup();
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "rg",
      reason: "global",
    });
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "rg",
      }),
    ).toBe(false);
    expect(
      await t.query(api.queries.isEligible, {
        channel: "sms",
        contactHash: "rg",
      }),
    ).toBe(true);
    expect(
      await t.query(api.queries.isSuppressed, { contactHash: "rg" }),
    ).toBeNull();
  });

  test("each of the five reasons is recorded; another reason fails argument validation and writes nothing", async () => {
    const t = setup();
    const reasons: SuppressionReason[] = [
      "unsubscribe",
      "bounce",
      "complaint",
      "manual",
      "global",
    ];
    for (const reason of reasons) {
      await t.mutation(api.mutations.suppress, {
        channel: "email",
        contactHash: "rs",
        reason,
      });
      const view7 = await t.query(api.queries.isSuppressed, {
        channel: "email",
        contactHash: "rs",
      });
      expect(view7?.reason).toBe(reason);
    }
    const dnc = new Suppression(components.suppression);
    await expect(
      t.mutation((ctx) =>
        dnc.suppress(ctx, "rs_bad", "spam" as SuppressionReason, {
          channel: "email",
        }),
      ),
    ).rejects.toThrow(/Validator error/);
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "email",
        contactHash: "rs_bad",
      }),
    ).toBeNull();
  });

  test("isEligible: requireOptIn defaults to false and listKey is ignored without it", async () => {
    const t = setup();
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "ro",
        listKey: "news",
      }),
    ).toBe(true);
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "ro",
        listKey: "news",
        requireOptIn: false,
      }),
    ).toBe(true);
  });

  test("isEligible: a global opt-in does not satisfy a named list, and a suppression blocks despite an opt-in", async () => {
    const t = setup();
    await t.mutation(api.mutations.recordOptIn, {
      contactHash: "go",
      source: "import",
    });
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "go",
        listKey: "news",
        requireOptIn: true,
      }),
    ).toBe(false);
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "go",
        requireOptIn: true,
      }),
    ).toBe(true);
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "go",
      reason: "unsubscribe",
    });
    expect(
      await t.query(api.queries.isEligible, {
        channel: "email",
        contactHash: "go",
        requireOptIn: true,
      }),
    ).toBe(false);
  });

  test("recording again without proof removes the stored proof, and recordOptIn never removes a suppression", async () => {
    const t = setup();
    await t.mutation(api.mutations.suppress, {
      channel: "email",
      contactHash: "rp",
      reason: "complaint",
    });
    await t.mutation(api.mutations.recordOptIn, {
      contactHash: "rp",
      listKey: "news",
      proof: { ip: "1.2.3.4" },
      source: "double-opt-in",
    });
    await t.mutation(api.mutations.recordOptIn, {
      contactHash: "rp",
      listKey: "news",
      source: "checkbox",
    });
    const proof = await t.query(api.queries.getOptInProof, {
      contactHash: "rp",
      listKey: "news",
    });
    expect(proof?.source).toBe("checkbox");
    expect(proof?.proof).toBeUndefined();
    expect(
      await t.query(api.queries.isSuppressed, {
        channel: "email",
        contactHash: "rp",
      }),
    ).not.toBeNull();
  });

  test("unsuppress with an empty contactHash returns false; getOptInProof with an empty key returns null", async () => {
    const t = setup();
    expect(
      await t.mutation(api.mutations.unsuppress, { contactHash: "" }),
    ).toBe(false);
    expect(
      await t.mutation(api.mutations.unsuppress, {
        channel: "",
        contactHash: "e",
      }),
    ).toBe(false);
    expect(
      await t.query(api.queries.getOptInProof, { contactHash: "" }),
    ).toBeNull();
    expect(
      await t.query(api.queries.getOptInProof, {
        contactHash: "e",
        listKey: "",
      }),
    ).toBeNull();
  });
});

describe("suppression — proofValidator contract", () => {
  test("the validator's return value is what is stored, and it does not run when proof is unset", async () => {
    const t = setup();
    const calls: unknown[] = [];
    const trimming = new Suppression<{ ip: string }>(components.suppression, {
      proofValidator: (value) => {
        calls.push(value);
        return { ip: (value as { ip: string }).ip.trim() };
      },
    });
    await t.mutation((ctx) =>
      trimming.recordOptIn(ctx, "pv", {
        proof: { ip: " 1.2.3.4 " },
        source: "form",
      }),
    );
    const view9 = await t.query(api.queries.getOptInProof, {
      contactHash: "pv",
    });
    expect(view9?.proof).toEqual({ ip: "1.2.3.4" });
    calls.length = 0;
    await t.mutation((ctx) =>
      trimming.recordOptIn(ctx, "pv", { source: "form" }),
    );
    const read = await t.query((ctx) => trimming.getOptInProof(ctx, "pv"));
    expect(read?.proof).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test("getOptInProof rejects with the validator's error when a stored proof fails it", async () => {
    const t = setup();
    // Stored through the unchecked client, read through the strict one.
    await t.mutation(api.mutations.recordOptIn, {
      contactHash: "stale",
      listKey: "news",
      proof: { ip: 42 },
      source: "form",
    });
    await expect(
      t.query(api.queries.getOptInProofStrict, { contactHash: "stale" }),
    ).rejects.toThrow(/invalid proof/);
  });
});

test("getOptInProof keeps its key order (runtime behavior)", async () => {
  const t = setup();
  const dnc = new Suppression(components.suppression);
  const keys = await t.run(async (ctx) => {
    await dnc.recordOptIn(ctx, "h", {
      listKey: "news",
      proof: { ip: "1.1.1.1" },
      source: "form",
    });
    const view = await dnc.getOptInProof(ctx, "h", "news");
    return view === null ? [] : Object.keys(view);
  });
  expect(keys).toEqual([
    "contactHash",
    "listKey",
    "source",
    "proof",
    "confirmedAt",
  ]);
});

import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, components } from "./_generated/api";
import schema from "./schema";
import { Suppression, type SuppressionReason } from "../../src/client";
import { register } from "../../src/test";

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

describe("suppression — the do-not-contact gate (happy path)", () => {
  test("suppress → isSuppressed → unsuppress walks a channel entry", async () => {
    const t = setup();
    expect(
      await t.query(api.example.isSuppressed, {
        contactHash: "h1",
        channel: "email",
      }),
    ).toBeNull();

    vi.setSystemTime(1_000);
    await t.mutation(api.example.suppress, {
      contactHash: "h1",
      reason: "complaint",
      channel: "email",
    });
    const hit = await t.query(api.example.isSuppressed, {
      contactHash: "h1",
      channel: "email",
    });
    expect(hit?.channel).toBe("email");
    expect(hit?.reason).toBe("complaint");
    expect(hit?.createdAt).toBe(1_000);

    // suppressing email does not suppress sms
    expect(
      await t.query(api.example.isSuppressed, {
        contactHash: "h1",
        channel: "sms",
      }),
    ).toBeNull();

    const removed = await t.mutation(api.example.unsuppress, {
      contactHash: "h1",
      channel: "email",
    });
    expect(removed).toBe(true);
    expect(
      await t.query(api.example.isSuppressed, {
        contactHash: "h1",
        channel: "email",
      }),
    ).toBeNull();
  });

  test("a global suppression (no channel) matches every channel and reports null channel", async () => {
    const t = setup();
    await t.mutation(api.example.suppress, {
      contactHash: "hg",
      reason: "global",
    });
    const onEmail = await t.query(api.example.isSuppressed, {
      contactHash: "hg",
      channel: "email",
    });
    expect(onEmail?.channel).toBeNull();
    expect(onEmail?.reason).toBe("global");
    // also matches a different channel
    expect(
      await t.query(api.example.isSuppressed, {
        contactHash: "hg",
        channel: "push",
      }),
    ).not.toBeNull();
    // and the global-only check (no channel arg)
    expect(
      await t.query(api.example.isSuppressed, { contactHash: "hg" }),
    ).not.toBeNull();
  });

  test("recordOptIn → getOptInProof round-trips on a list", async () => {
    const t = setup();
    expect(
      await t.query(api.example.getOptInProof, {
        contactHash: "h2",
        listKey: "news",
      }),
    ).toBeNull();

    vi.setSystemTime(500);
    await t.mutation(api.example.recordOptIn, {
      contactHash: "h2",
      source: "double-opt-in",
      listKey: "news",
      proof: { ip: "1.2.3.4" },
    });
    const proof = await t.query(api.example.getOptInProof, {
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
    await t.mutation(api.example.recordOptIn, {
      contactHash: "hgo",
      source: "import",
    });
    const proof = await t.query(api.example.getOptInProof, {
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
      await t.query(api.example.isEligible, {
        contactHash: "fresh",
        channel: "email",
      }),
    ).toBe(true);
  });

  test("a suppressed contact is not eligible", async () => {
    const t = setup();
    await t.mutation(api.example.suppress, {
      contactHash: "sup",
      reason: "unsubscribe",
      channel: "email",
    });
    expect(
      await t.query(api.example.isEligible, {
        contactHash: "sup",
        channel: "email",
      }),
    ).toBe(false);
    // a global suppression blocks every channel through the gate too
    await t.mutation(api.example.suppress, {
      contactHash: "supg",
      reason: "global",
    });
    expect(
      await t.query(api.example.isEligible, {
        contactHash: "supg",
        channel: "sms",
      }),
    ).toBe(false);
  });

  test("requireOptIn blocks a contact without a recorded opt-in, allows one with it", async () => {
    const t = setup();
    // no opt-in yet → blocked when required
    expect(
      await t.query(api.example.isEligible, {
        contactHash: "m1",
        channel: "email",
        listKey: "news",
        requireOptIn: true,
      }),
    ).toBe(false);
    await t.mutation(api.example.recordOptIn, {
      contactHash: "m1",
      source: "double-opt-in",
      listKey: "news",
    });
    expect(
      await t.query(api.example.isEligible, {
        contactHash: "m1",
        channel: "email",
        listKey: "news",
        requireOptIn: true,
      }),
    ).toBe(true);
  });

  test("a global-only eligibility check skips the per-channel read", async () => {
    const t = setup();
    await t.mutation(api.example.suppress, {
      contactHash: "ch",
      reason: "bounce",
      channel: "email",
    });
    // checking the global gate (no channel) does not see the email-only suppression
    expect(await t.query(api.example.isEligible, { contactHash: "ch" })).toBe(
      true,
    );
  });
});

describe("suppression — idempotency & adversarial", () => {
  test("re-suppressing the same (hash, channel) updates in place, does not duplicate", async () => {
    const t = setup();
    await t.mutation(api.example.suppress, {
      contactHash: "dup",
      reason: "bounce",
      channel: "email",
    });
    vi.setSystemTime(2_000);
    await t.mutation(api.example.suppress, {
      contactHash: "dup",
      reason: "complaint",
      channel: "email",
    });
    // .unique() would throw if a duplicate row existed — single row, reason updated
    const hit = await t.query(api.example.isSuppressed, {
      contactHash: "dup",
      channel: "email",
    });
    expect(hit?.reason).toBe("complaint");
    expect(hit?.createdAt).toBe(2_000);
  });

  test("re-suppressing keeps the first suppress, read with includeFirst", async () => {
    const t = setup();
    vi.setSystemTime(1_000);
    await t.mutation(api.example.suppress, {
      contactHash: "first",
      reason: "complaint",
      channel: "email",
    });
    vi.setSystemTime(9_000);
    await t.mutation(api.example.suppress, {
      contactHash: "first",
      reason: "bounce",
      channel: "email",
    });
    expect(
      await t.query(api.example.isSuppressedWithFirst, {
        contactHash: "first",
        channel: "email",
      }),
    ).toEqual({
      contactHash: "first",
      channel: "email",
      reason: "bounce",
      createdAt: 9_000,
      firstReason: "complaint",
      firstSuppressedAt: 1_000,
    });
    // Without the option the result is exactly what earlier versions returned.
    expect(
      await t.query(api.example.isSuppressed, {
        contactHash: "first",
        channel: "email",
      }),
    ).toEqual({ contactHash: "first", channel: "email", reason: "bounce", createdAt: 9_000 });
  });

  test("re-recording an opt-in for the same (hash, list) updates in place", async () => {
    const t = setup();
    await t.mutation(api.example.recordOptIn, {
      contactHash: "od",
      source: "checkbox",
      listKey: "news",
    });
    vi.setSystemTime(3_000);
    await t.mutation(api.example.recordOptIn, {
      contactHash: "od",
      source: "double-opt-in",
      listKey: "news",
      proof: { ip: "9.9.9.9" },
    });
    const proof = await t.query(api.example.getOptInProof, {
      contactHash: "od",
      listKey: "news",
    });
    expect(proof?.source).toBe("double-opt-in");
    expect(proof?.proof).toEqual({ ip: "9.9.9.9" });
    expect(proof?.confirmedAt).toBe(3_000);
  });

  test("isSuppressed on an unknown address returns null", async () => {
    const t = setup();
    expect(
      await t.query(api.example.isSuppressed, {
        contactHash: "ghost",
        channel: "email",
      }),
    ).toBeNull();
  });

  test("unsuppress on an address that was never suppressed is a no-op false", async () => {
    const t = setup();
    expect(
      await t.mutation(api.example.unsuppress, {
        contactHash: "ghost",
        channel: "email",
      }),
    ).toBe(false);
  });

  test("unsuppress with no channel clears the global entry only", async () => {
    const t = setup();
    await t.mutation(api.example.suppress, {
      contactHash: "ug",
      reason: "global",
    });
    await t.mutation(api.example.suppress, {
      contactHash: "ug",
      reason: "bounce",
      channel: "email",
    });
    // unsuppress with no channel arg → clears the global row, leaves the email row
    expect(
      await t.mutation(api.example.unsuppress, { contactHash: "ug" }),
    ).toBe(true);
    // the global tombstone is gone, but the email-channel suppression remains
    const stillEmail = await t.query(api.example.isSuppressed, {
      contactHash: "ug",
      channel: "email",
    });
    expect(stillEmail?.channel).toBe("email");
    expect(stillEmail?.reason).toBe("bounce");
  });

  test("getOptInProof on an unknown (hash, list) returns null", async () => {
    const t = setup();
    expect(
      await t.query(api.example.getOptInProof, {
        contactHash: "ghost",
        listKey: "news",
      }),
    ).toBeNull();
  });
});

describe("suppression — host proof validator (strict client)", () => {
  test("a valid proof round-trips through the strict client", async () => {
    const t = setup();
    await t.mutation(api.example.recordOptInStrict, {
      contactHash: "s_ok",
      proof: { ip: "5.5.5.5" },
    });
    const proof = await t.query(api.example.getOptInProofStrict, {
      contactHash: "s_ok",
    });
    expect(proof?.proof).toEqual({ ip: "5.5.5.5" });
  });

  test("a proof failing the host validator is rejected before storage", async () => {
    const t = setup();
    await expect(
      t.mutation(api.example.recordOptInStrict, {
        contactHash: "s_bad",
        proof: { ip: 123 },
      }),
    ).rejects.toThrow(/invalid proof/);
    expect(
      await t.query(api.example.getOptInProof, {
        contactHash: "s_bad",
        listKey: "news",
      }),
    ).toBeNull();
  });
});

describe("suppression — mount-safety (independent named mount)", () => {
  test("the same contactHash suppressed in two mounts is independent", async () => {
    const t = setup();
    await t.mutation(api.example.suppress, {
      contactHash: "shared",
      reason: "manual",
      channel: "email",
    });
    // marketing mount has no entry for the same hash
    expect(
      await t.query(api.example.isSuppressedMarketing, {
        contactHash: "shared",
      }),
    ).toBeNull();
    // suppress on the marketing mount; the default mount is unaffected
    await t.mutation(api.example.suppressMarketing, {
      contactHash: "shared",
      reason: "global",
    });
    expect(
      (
        await t.query(api.example.isSuppressedMarketing, {
          contactHash: "shared",
        })
      )?.reason,
    ).toBe("global");
    // default mount still only has the email-channel manual entry
    expect(
      (
        await t.query(api.example.isSuppressed, {
          contactHash: "shared",
          channel: "email",
        })
      )?.reason,
    ).toBe("manual");
  });
});

describe("suppression — host/component table isolation", () => {
  test("the host's raw contact lives in the host table, separate from the component", async () => {
    const t = setup();
    await t.mutation(api.example.addContact, {
      contactHash: "iso",
      rawEmail: "a@b.com",
    });
    await t.mutation(api.example.suppress, {
      contactHash: "iso",
      reason: "unsubscribe",
      channel: "email",
    });
    // the raw email is readable from the host table; the component never holds it
    expect(
      await t.query(api.example.getContactEmail, { contactHash: "iso" }),
    ).toBe("a@b.com");
    expect(
      await t.query(api.example.isSuppressed, {
        contactHash: "iso",
        channel: "email",
      }),
    ).not.toBeNull();
    // a suppression for a hash with no host contact is fine — fully decoupled
    // (the tombstone survives erasure of the host contact)
    await t.mutation(api.example.suppress, {
      contactHash: "erased",
      reason: "unsubscribe",
      channel: "email",
    });
    expect(
      await t.query(api.example.getContactEmail, { contactHash: "erased" }),
    ).toBeNull();
    expect(
      await t.query(api.example.isSuppressed, {
        contactHash: "erased",
        channel: "email",
      }),
    ).not.toBeNull();
  });
});

describe("suppression — empty keys are rejected (fail closed)", () => {
  const invalid = (field: string) =>
    expect.objectContaining({ data: { code: "INVALID_ARGUMENT", field } });

  test("suppress rejects an empty contactHash or channel and writes nothing", async () => {
    const t = setup();
    await expect(
      t.mutation(api.example.suppress, { contactHash: "", reason: "manual" }),
    ).rejects.toEqual(invalid("contactHash"));
    await expect(
      t.mutation(api.example.suppress, {
        contactHash: "h",
        reason: "manual",
        channel: "",
      }),
    ).rejects.toEqual(invalid("channel"));
    expect(
      await t.query(api.example.isSuppressed, { contactHash: "h" }),
    ).toBeNull();
  });

  test("recordOptIn rejects an empty contactHash, listKey, or source", async () => {
    const t = setup();
    await expect(
      t.mutation(api.example.recordOptIn, { contactHash: "", source: "form" }),
    ).rejects.toEqual(invalid("contactHash"));
    await expect(
      t.mutation(api.example.recordOptIn, {
        contactHash: "h",
        source: "form",
        listKey: "",
      }),
    ).rejects.toEqual(invalid("listKey"));
    await expect(
      t.mutation(api.example.recordOptIn, { contactHash: "h", source: "" }),
    ).rejects.toEqual(invalid("source"));
    expect(
      await t.query(api.example.getOptInProof, { contactHash: "h" }),
    ).toBeNull();
  });

  test("isEligible fails closed (false, no throw) on an empty contactHash or channel", async () => {
    const t = setup();
    expect(await t.query(api.example.isEligible, { contactHash: "" })).toBe(
      false,
    );
    expect(
      await t.query(api.example.isEligible, { contactHash: "h", channel: "" }),
    ).toBe(false);
  });

  test("isSuppressed with an empty contactHash or channel: empty hash is null, empty channel checks only the global entry", async () => {
    const t = setup();
    expect(
      await t.query(api.example.isSuppressed, {
        contactHash: "",
        channel: "email",
      }),
    ).toBeNull();
    // No global entry: an empty channel matches nothing.
    expect(
      await t.query(api.example.isSuppressed, {
        contactHash: "g",
        channel: "",
      }),
    ).toBeNull();
    await t.mutation(api.example.suppress, {
      contactHash: "g",
      reason: "manual",
    });
    // With a global entry: an empty channel still returns it (global is read first).
    const entry = await t.query(api.example.isSuppressed, {
      contactHash: "g",
      channel: "",
    });
    expect(entry?.channel).toBeNull();
    expect(entry?.reason).toBe("manual");
    expect(
      await t.query(api.example.isEligible, { contactHash: "g", channel: "" }),
    ).toBe(false);
  });

  test("keys are exact-match: case and whitespace variants are distinct (host normalizes)", async () => {
    const t = setup();
    await t.mutation(api.example.suppress, {
      contactHash: "abc",
      reason: "unsubscribe",
      channel: "email",
    });
    for (const [contactHash, channel] of [
      ["ABC", "email"],
      [" abc", "email"],
      ["abc", "Email"],
    ] as const) {
      expect(
        await t.query(api.example.isEligible, { contactHash, channel }),
      ).toBe(true);
    }
    expect(
      await t.query(api.example.isEligible, {
        contactHash: "abc",
        channel: "email",
      }),
    ).toBe(false);
  });
});

describe("suppression — size limits through the client (UTF-8 bytes)", () => {
  const invalid = (field: string) =>
    expect.objectContaining({ data: { code: "INVALID_ARGUMENT", field } });
  // 256 UTF-8 bytes each; "é" is 2 bytes, so 128 of them are 128 characters.
  const atLimit = ["a".repeat(256), "é".repeat(128)];
  // 257 and 258 bytes; "é" × 129 is only 129 characters.
  const overLimit = ["a".repeat(257), "é".repeat(129)];

  test("suppress: contactHash and channel pass at 256 bytes, throw at 257+", async () => {
    const t = setup();
    for (const key of atLimit) {
      await t.mutation(api.example.suppress, {
        contactHash: key,
        channel: key,
        reason: "manual",
      });
      expect(
        await t.query(api.example.isEligible, { contactHash: key, channel: key }),
      ).toBe(false);
    }
    for (const key of overLimit) {
      await expect(
        t.mutation(api.example.suppress, { contactHash: key, reason: "manual" }),
      ).rejects.toEqual(invalid("contactHash"));
      await expect(
        t.mutation(api.example.suppress, {
          contactHash: "h",
          channel: key,
          reason: "manual",
        }),
      ).rejects.toEqual(invalid("channel"));
    }
    expect(await t.query(api.example.isSuppressed, { contactHash: "h" })).toBeNull();
  });

  test("recordOptIn: contactHash, listKey and source pass at 256 bytes, throw at 257+", async () => {
    const t = setup();
    for (const key of atLimit) {
      await t.mutation(api.example.recordOptIn, {
        contactHash: key,
        listKey: key,
        source: key,
      });
      expect(
        (await t.query(api.example.getOptInProof, { contactHash: key, listKey: key }))
          ?.source,
      ).toBe(key);
    }
    for (const key of overLimit) {
      for (const field of ["contactHash", "listKey", "source"] as const) {
        await expect(
          t.mutation(api.example.recordOptIn, {
            contactHash: "h",
            listKey: "news",
            source: "form",
            [field]: key,
          }),
        ).rejects.toEqual(invalid(field));
      }
    }
    expect(
      await t.query(api.example.getOptInProof, { contactHash: "h", listKey: "news" }),
    ).toBeNull();
  });

  test("recordOptIn: proof passes at 16384 JSON bytes, throws at 16385+", async () => {
    const t = setup();
    // {"p":"…"} is 8 bytes of JSON around the string.
    const record = (p: string) =>
      t.mutation(api.example.recordOptIn, {
        contactHash: "h",
        listKey: "news",
        source: "form",
        proof: { p },
      });
    await record("é".repeat(8188)); // 16384 bytes
    expect(
      (await t.query(api.example.getOptInProof, { contactHash: "h", listKey: "news" }))
        ?.proof,
    ).toEqual({ p: "é".repeat(8188) });
    await expect(record("x".repeat(16377))).rejects.toEqual(invalid("proof"));
    // 16386 bytes but only 8197 characters of JSON: a character count would pass it.
    await expect(record("é".repeat(8189))).rejects.toEqual(invalid("proof"));
  });
});

describe("suppression — a proofValidator error from recordOptIn is a rejected promise", () => {
  const rejectAll = () =>
    new Suppression<{ ip: string }>(components.suppression, {
      proofValidator: () => {
        throw new Error("invalid proof");
      },
    });
  const opts = { listKey: "news", source: "form", proof: { ip: "1.1.1.1" } };

  test("the call does not throw synchronously; it returns a promise that rejects", async () => {
    const t = setup();
    await t.mutation(async (ctx) => {
      let pending: Promise<null> | undefined;
      expect(() => {
        pending = rejectAll().recordOptIn(ctx, "c_sync", opts);
      }).not.toThrow();
      expect(pending).toBeInstanceOf(Promise);
      await expect(pending).rejects.toThrow("invalid proof");
    });
  });

  test("await inside try/catch catches it", async () => {
    const t = setup();
    const caught = await t.mutation(async (ctx) => {
      try {
        await rejectAll().recordOptIn(ctx, "c_try", opts);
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
        .recordOptIn(ctx, "c_catch", opts)
        .then(
          () => null,
          (error: unknown) => (error as Error).message,
        )
        .catch(() => "unreachable"),
    );
    expect(caught).toBe("invalid proof");
    const viaCatch = await t.mutation((ctx) =>
      rejectAll()
        .recordOptIn(ctx, "c_catch", opts)
        .catch((error: unknown) => (error as Error).message),
    );
    expect(viaCatch).toBe("invalid proof");
  });

  test("nothing is written when the validator rejects", async () => {
    const t = setup();
    await t.mutation(async (ctx) => {
      await expect(rejectAll().recordOptIn(ctx, "c_none", opts)).rejects.toThrow();
    });
    expect(
      await t.query(api.example.getOptInProof, { contactHash: "c_none", listKey: "news" }),
    ).toBeNull();
  });
});

describe("suppression — documented channel, list and reason semantics", () => {
  test("a global entry wins over a channel entry: isSuppressed returns the global one", async () => {
    const t = setup();
    await t.mutation(api.example.suppress, {
      contactHash: "gw",
      reason: "bounce",
      channel: "email",
    });
    await t.mutation(api.example.suppress, { contactHash: "gw", reason: "manual" });
    const hit = await t.query(api.example.isSuppressed, {
      contactHash: "gw",
      channel: "email",
    });
    expect(hit).toMatchObject({ contactHash: "gw", channel: null, reason: "manual" });
  });

  test("README resubscribeEmail keeps a blockEverywhere contact blocked on every channel", async () => {
    const t = setup();
    // README blockEverywhere, then resubscribeEmail (removes only the email entry).
    await t.mutation(api.example.suppress, { contactHash: "rs", reason: "manual" });
    await t.mutation(api.example.suppress, { contactHash: "rs", reason: "bounce", channel: "email" });
    expect(
      await t.mutation(api.example.unsuppress, { contactHash: "rs", channel: "email" }),
    ).toBe(true);
    for (const channel of ["sms", "push", "email"]) {
      expect(await t.query(api.example.isEligible, { contactHash: "rs", channel })).toBe(false);
    }
    // Only an explicit removal of the global entry re-opens the channels.
    expect(await t.mutation(api.example.unsuppress, { contactHash: "rs" })).toBe(true);
    expect(await t.query(api.example.isEligible, { contactHash: "rs", channel: "sms" })).toBe(true);
  });

  test("removing a channel entry leaves the global entry", async () => {
    const t = setup();
    await t.mutation(api.example.suppress, { contactHash: "rc", reason: "manual" });
    await t.mutation(api.example.suppress, {
      contactHash: "rc",
      reason: "bounce",
      channel: "email",
    });
    expect(
      await t.mutation(api.example.unsuppress, { contactHash: "rc", channel: "email" }),
    ).toBe(true);
    expect(
      (await t.query(api.example.isSuppressed, { contactHash: "rc", channel: "email" }))
        ?.channel,
    ).toBeNull();
    expect(
      await t.query(api.example.isEligible, { contactHash: "rc", channel: "email" }),
    ).toBe(false);
  });

  test('"*" as a channel or listKey targets the global entry', async () => {
    const t = setup();
    await t.mutation(api.example.suppress, {
      contactHash: "star",
      reason: "manual",
      channel: "*",
    });
    expect(
      (await t.query(api.example.isSuppressed, { contactHash: "star", channel: "sms" }))
        ?.channel,
    ).toBeNull();
    expect(await t.mutation(api.example.unsuppress, { contactHash: "star" })).toBe(true);
    await t.mutation(api.example.recordOptIn, {
      contactHash: "star",
      source: "import",
      listKey: "*",
    });
    expect(
      (await t.query(api.example.getOptInProof, { contactHash: "star" }))?.listKey,
    ).toBeNull();
  });

  test('reason "global" with a channel blocks only that channel', async () => {
    const t = setup();
    await t.mutation(api.example.suppress, {
      contactHash: "rg",
      reason: "global",
      channel: "email",
    });
    expect(
      await t.query(api.example.isEligible, { contactHash: "rg", channel: "email" }),
    ).toBe(false);
    expect(
      await t.query(api.example.isEligible, { contactHash: "rg", channel: "sms" }),
    ).toBe(true);
    expect(await t.query(api.example.isSuppressed, { contactHash: "rg" })).toBeNull();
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
      await t.mutation(api.example.suppress, { contactHash: "rs", reason, channel: "email" });
      expect(
        (await t.query(api.example.isSuppressed, { contactHash: "rs", channel: "email" }))
          ?.reason,
      ).toBe(reason);
    }
    const dnc = new Suppression(components.suppression);
    await expect(
      t.mutation((ctx) =>
        dnc.suppress(ctx, "rs_bad", "spam" as SuppressionReason, { channel: "email" }),
      ),
    ).rejects.toThrow(/Validator error/);
    expect(
      await t.query(api.example.isSuppressed, { contactHash: "rs_bad", channel: "email" }),
    ).toBeNull();
  });

  test("isEligible: requireOptIn defaults to false and listKey is ignored without it", async () => {
    const t = setup();
    expect(
      await t.query(api.example.isEligible, {
        contactHash: "ro",
        channel: "email",
        listKey: "news",
      }),
    ).toBe(true);
    expect(
      await t.query(api.example.isEligible, {
        contactHash: "ro",
        channel: "email",
        listKey: "news",
        requireOptIn: false,
      }),
    ).toBe(true);
  });

  test("isEligible: a global opt-in does not satisfy a named list, and a suppression blocks despite an opt-in", async () => {
    const t = setup();
    await t.mutation(api.example.recordOptIn, { contactHash: "go", source: "import" });
    expect(
      await t.query(api.example.isEligible, {
        contactHash: "go",
        channel: "email",
        listKey: "news",
        requireOptIn: true,
      }),
    ).toBe(false);
    expect(
      await t.query(api.example.isEligible, {
        contactHash: "go",
        channel: "email",
        requireOptIn: true,
      }),
    ).toBe(true);
    await t.mutation(api.example.suppress, {
      contactHash: "go",
      reason: "unsubscribe",
      channel: "email",
    });
    expect(
      await t.query(api.example.isEligible, {
        contactHash: "go",
        channel: "email",
        requireOptIn: true,
      }),
    ).toBe(false);
  });

  test("recording again without proof removes the stored proof, and recordOptIn never removes a suppression", async () => {
    const t = setup();
    await t.mutation(api.example.suppress, {
      contactHash: "rp",
      reason: "complaint",
      channel: "email",
    });
    await t.mutation(api.example.recordOptIn, {
      contactHash: "rp",
      source: "double-opt-in",
      listKey: "news",
      proof: { ip: "1.2.3.4" },
    });
    await t.mutation(api.example.recordOptIn, {
      contactHash: "rp",
      source: "checkbox",
      listKey: "news",
    });
    const proof = await t.query(api.example.getOptInProof, {
      contactHash: "rp",
      listKey: "news",
    });
    expect(proof?.source).toBe("checkbox");
    expect(proof?.proof).toBeUndefined();
    expect(
      await t.query(api.example.isSuppressed, { contactHash: "rp", channel: "email" }),
    ).not.toBeNull();
  });

  test("unsuppress with an empty contactHash returns false; getOptInProof with an empty key returns null", async () => {
    const t = setup();
    expect(await t.mutation(api.example.unsuppress, { contactHash: "" })).toBe(false);
    expect(
      await t.mutation(api.example.unsuppress, { contactHash: "e", channel: "" }),
    ).toBe(false);
    expect(await t.query(api.example.getOptInProof, { contactHash: "" })).toBeNull();
    expect(
      await t.query(api.example.getOptInProof, { contactHash: "e", listKey: "" }),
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
      trimming.recordOptIn(ctx, "pv", { source: "form", proof: { ip: " 1.2.3.4 " } }),
    );
    expect(
      (await t.query(api.example.getOptInProof, { contactHash: "pv" }))?.proof,
    ).toEqual({ ip: "1.2.3.4" });
    calls.length = 0;
    await t.mutation((ctx) => trimming.recordOptIn(ctx, "pv", { source: "form" }));
    const read = await t.query((ctx) => trimming.getOptInProof(ctx, "pv"));
    expect(read?.proof).toBeUndefined();
    expect(calls).toEqual([]);
  });

  test("getOptInProof rejects with the validator's error when a stored proof fails it", async () => {
    const t = setup();
    // Stored through the unchecked client, read through the strict one.
    await t.mutation(api.example.recordOptIn, {
      contactHash: "stale",
      source: "form",
      listKey: "news",
      proof: { ip: 42 },
    });
    await expect(
      t.query(api.example.getOptInProofStrict, { contactHash: "stale" }),
    ).rejects.toThrow(/invalid proof/);
  });
});

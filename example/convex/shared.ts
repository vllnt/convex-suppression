import { Suppression } from "../../src/client";

import { components } from "./_generated/api";

/**
 * Host-app wrappers. The host owns auth and hashing: resolve identity here, hash
 * the contact (`hash(normalize(email|phone))`), then pass the opaque `contactHash`
 * into the client. Time is server-sourced inside the component — there is no clock
 * to pass.
 */
export const dnc = new Suppression(components.suppression);

/** A second client on the named `marketing` mount — proves mount-safe isolation. */
export const marketingDnc = new Suppression(components.marketing);

/**
 * A strict client that validates opt-in proof against a host parser — proves the
 * `proofValidator` boundary on write and read.
 */
export const strictDnc = new Suppression<{ ip: string }>(
  components.suppression,
  {
    proofValidator: (value) => {
      if (
        typeof value !== "object" ||
        value === null ||
        typeof (value as { ip?: unknown }).ip !== "string"
      ) {
        throw new Error("invalid proof: expected { ip: string }");
      }
      return value as { ip: string };
    },
  },
);

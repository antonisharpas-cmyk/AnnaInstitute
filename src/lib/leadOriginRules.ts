import { baseOf } from "@/lib/choices/lists";

/*
 * The rules of a lead's origin, with no server code, so the forms in the
 * browser and the actions on the server read them the same way.
 */

/** The stages that ask why: the lead is not going on, and the report wants the reason. */
export const STOP_STATUSES = ["NO_RESPONSE", "NOT_QUALIFIED", "LOST"] as const;
export const needsReason = (status: string) => (STOP_STATUSES as readonly string[]).includes(baseOf(status));

/** Who introduced them, by where they found us: a friend or an existing client. */
export function introducerKind(_contactMethod: string | null | undefined, foundUs: string | null | undefined): "client" | "friend" | null {
  const found = baseOf(foundUs ?? "");
  if (found === "EXISTING_CLIENT") return "client";
  if (found === "REFERRAL") return "friend";
  return null;
}

/** An agent is named whenever either answer is Agent, beside a friend or a client if there is one, so the commission has its owner. */
export const needsAgent = (contactMethod: string | null | undefined, foundUs: string | null | undefined) =>
  baseOf(contactMethod ?? "") === "AGENT" || baseOf(foundUs ?? "") === "AGENT";

/** The website's own fields are asked only for a website form. */
export const isWebsiteForm = (contactMethod: string | null | undefined) => baseOf(contactMethod ?? "") === "WEBSITE";

/**
 * The stages in the order a lead travels them, for the report and for the
 * stages that move by themselves, which only ever move a lead forward.
 */
export const STAGE_RANK: Record<string, number> = {
  NEW: 0,
  CONTACTED: 1,
  ACTIVE: 1,
  ON_HOLD: 1,
  NO_RESPONSE: 1,
  VIEWING_BOOKED: 2,
  VIEWING_DONE: 3,
  CONVERTED: 3,
  RESERVATION: 4,
  SALE: 5,
};

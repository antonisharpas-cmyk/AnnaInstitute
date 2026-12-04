import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { automaticEmails, clients, contracts, partnerReferrals, partners, projects, units } from "@/db/schema";
import { CHOICES_MARK, sendAndRecord, type LetterChoice } from "@/lib/messaging";
import { templateByKey } from "@/lib/templates";
import { fill } from "@/lib/automaticEmails";
import { appUrl } from "@/lib/unsubscribe";
import { titleWord } from "@/lib/titles";
import { emailList, hasSecondBuyer, secondName } from "@/lib/buyers";
import { CATEGORY_OF_SHOWROOM } from "@/lib/showrooms";

/*
 * Two things the office does for a buyer after the sale, each on a button on
 * the client's page.
 *
 * Air conditioning: every apartment says whether its price includes it. Where
 * it does not, one email asks the buyer, with a Yes and a No for each of those
 * apartments, and the answer is written on the apartment by itself.
 *
 * The showrooms: the buyer's details go to Studio Bagno or Ocriam, to the
 * people ticked to receive them in Partners, so they call to book a visit, and
 * the buyer is told in the same click.
 */

export const SHOWROOMS = ["BATHROOMS_TILES", "TIMBER"] as const;
export type Showroom = (typeof SHOWROOMS)[number];

/** What each showroom is visited for, as the letters say it. */
const WHAT_FOR: Record<Showroom, string> = {
  BATHROOMS_TILES: "the choice of tiles and bathroom fittings",
  TIMBER: "the choice of kitchen",
};

/** A buyer's sales that stand: the apartments they bought, each with its development. */
export async function salesOfClient(clientId: string) {
  return db
    .select({ contract: contracts, unit: units, project: projects })
    .from(contracts)
    .leftJoin(units, eq(units.id, contracts.unitId))
    .leftJoin(projects, eq(projects.id, units.projectId))
    .where(and(eq(contracts.clientId, clientId), eq(contracts.kind, "SALE"), ne(contracts.status, "CANCELLED")))
    .orderBy(asc(projects.name), asc(units.code));
}

type Sale = Awaited<ReturnType<typeof salesOfClient>>[number];
export const apartmentOf = (sale: Sale) =>
  [sale.project?.name, sale.unit?.code ? `apartment ${sale.unit.code}` : null].filter(Boolean).join(", ") || sale.contract.reference;

/* ---------------------------------------------------------------------------
   Air conditioning
   --------------------------------------------------------------------------- */

function secret(): string {
  const value = process.env.AUTH_SECRET;
  if (!value) throw new Error("AUTH_SECRET is not set.");
  return value;
}

/** The answer link carries the apartment, the answer and a short signature, so it works without a login. */
export function acToken(contractId: string, answer: "YES" | "NO"): string {
  return createHmac("sha256", secret()).update(`ac:${contractId}:${answer}`).digest("base64url").slice(0, 32);
}

export function acAnswerUrl(contractId: string, answer: "YES" | "NO"): string {
  return `${appUrl()}/ac?c=${encodeURIComponent(contractId)}&a=${answer}&t=${acToken(contractId, answer)}`;
}

export function acTokenIsGood(contractId: string, answer: string, token: string): answer is "YES" | "NO" {
  if (answer !== "YES" && answer !== "NO") return false;
  const expected = Buffer.from(acToken(contractId, answer));
  const given = Buffer.from(token ?? "");
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** The apartment an answer link is about, for the page that confirms it. */
export async function acSale(contractId: string) {
  const [row] = await db
    .select({ contract: contracts, unit: units, project: projects, client: clients })
    .from(contracts)
    .leftJoin(units, eq(units.id, contracts.unitId))
    .leftJoin(projects, eq(projects.id, units.projectId))
    .leftJoin(clients, eq(clients.id, contracts.clientId))
    .where(eq(contracts.id, contractId))
    .limit(1);
  return row ?? null;
}

/** The buyer's answer, written on the apartment. */
export async function recordAcAnswer(contractId: string, answer: "YES" | "NO") {
  await db.update(contracts).set({ acWanted: answer, acAnsweredAt: new Date(), updatedAt: new Date() }).where(eq(contracts.id, contractId));
}

/**
 * Ask the buyer, one email for all their apartments without air conditioning
 * in the price. The ones not answered yet are asked; when every one has an
 * answer, all of them are asked again, because pressing the button means the
 * office wants to ask.
 */
export async function sendAcQuestion(clientId: string): Promise<{ ok: boolean; said: string }> {
  const [client] = await db.select().from(clients).where(eq(clients.id, clientId)).limit(1);
  if (!client) return { ok: false, said: "The client is not there any more." };
  const email = client.email?.trim();
  if (!email) return { ok: false, said: "The client has no email address." };
  const template = await templateByKey("ac_question");
  if (!template) return { ok: false, said: "The air conditioning letter is not there." };
  if (!template.isActive) return { ok: false, said: "This letter is switched off in Automatic emails." };

  const without = (await salesOfClient(clientId)).filter((sale) => sale.contract.acIncluded === "NO");
  if (without.length === 0) return { ok: false, said: "No apartment of this client is marked Not included." };
  const unanswered = without.filter((sale) => !sale.contract.acWanted || sale.contract.acWanted === "UNDECIDED");
  const asking = unanswered.length > 0 ? unanswered : without;

  const name = `${client.firstName ?? ""} ${client.lastName ?? ""}`.trim() || email;
  const values: Record<string, string> = {
    title: titleWord(client.title),
    first_name: (client.firstName ?? "").trim() || name,
    last_name: client.lastName ?? "",
    name,
    /* The apartments are the questions: each one with its Yes and No, inside the letter. */
    apartments: CHOICES_MARK,
  };
  const choices: LetterChoice[] = asking.map((sale) => ({
    title: apartmentOf(sale),
    buttons: [
      { label: "Yes, I want air conditioning", url: acAnswerUrl(sale.contract.id, "YES") },
      { label: "No, thank you", url: acAnswerUrl(sale.contract.id, "NO") },
    ],
  }));
  const cc = hasSecondBuyer(client) ? emailList(client.secondEmail) : [];
  const result = await sendAndRecord({
    channel: "EMAIL",
    recipient: { name, email, clientId },
    subject: fill(template.subject || "", values),
    body: fill(template.body, values).replace(/[ \t]+\n/g, "\n"),
    withOptOut: false,
    choices,
    cc,
  });
  const sent = result.status === "SENT";
  if (sent) {
    await db
      .update(contracts)
      .set({ acAskedAt: new Date(), updatedAt: new Date() })
      .where(inArray(contracts.id, asking.map((sale) => sale.contract.id)));
  }
  const reason = sent ? "Sent." : (result.error ?? (result.status === "SIMULATED" ? "Email is not set up yet, so nothing left the building." : "It did not go."));
  await db.insert(automaticEmails).values({
    templateKey: "ac_question",
    clientId,
    status: sent ? "SENT" : result.status === "SIMULATED" ? "SKIPPED" : "FAILED",
    reason: `${name}: ${reason}`,
    sentAt: sent ? new Date() : null,
  });
  return { ok: sent, said: sent ? `to ${email}` : reason };
}

/* ---------------------------------------------------------------------------
   Studio Bagno and Ocriam
   --------------------------------------------------------------------------- */

/**
 * Who receives the buyers' details for the showroom: the partners under its
 * category (Bathrooms for Studio Bagno, Kitchens for Ocriam) ticked to receive
 * them, the manager say, whatever their company is typed as.
 */
export async function showroomPeople(showroom: Showroom) {
  return db
    .select()
    .from(partners)
    .where(and(eq(partners.getsClientDetails, true), eq(partners.category, CATEGORY_OF_SHOWROOM[showroom])))
    .orderBy(asc(partners.name));
}

/** When each showroom last had this client's details, for the card. */
export async function referralsOf(clientId: string) {
  return db.select().from(partnerReferrals).where(eq(partnerReferrals.clientId, clientId)).orderBy(desc(partnerReferrals.sentAt));
}

/**
 * The buyer's details to the showroom, then a word to the buyer that they
 * will be called. Both go on the one button; the buyer is told only once the
 * showroom's email went, so nobody is promised a call that will not come.
 */
export async function sendToShowroom(
  clientId: string,
  showroom: Showroom,
  label: string,
  by: string,
): Promise<{ ok: boolean; said: string }> {
  const [client] = await db.select().from(clients).where(eq(clients.id, clientId)).limit(1);
  if (!client) return { ok: false, said: "The client is not there any more." };
  const people = await showroomPeople(showroom);
  const to = emailList(...people.map((one) => one.email));
  if (to.length === 0) return { ok: false, said: `Nobody in Partners is ticked to receive the buyers' details for ${label}, with an email address.` };
  const [forPartner, forClient] = await Promise.all([templateByKey("partner_referral"), templateByKey("partner_referral_client")]);
  if (!forPartner || !forClient) return { ok: false, said: "The letters are not there." };
  if (!forPartner.isActive) return { ok: false, said: "This letter is switched off in Automatic emails." };

  const sales = await salesOfClient(clientId);
  const name = `${client.firstName ?? ""} ${client.lastName ?? ""}`.trim();
  const second = hasSecondBuyer(client) ? secondName(client) : "";
  const coBuyerLines = second
    ? `\n\nSecond buyer: ${second}${client.secondPhone ? `\nPhone: ${client.secondPhone}` : ""}${client.secondEmail ? `\nEmail: ${client.secondEmail}` : ""}`
    : "";
  const values: Record<string, string> = {
    partner: label,
    what: WHAT_FOR[showroom],
    title: titleWord(client.title),
    first_name: (client.firstName ?? "").trim() || name,
    last_name: client.lastName ?? "",
    name,
    phone: client.phone ?? "",
    email: client.email ?? "",
    co_buyer: coBuyerLines,
    apartments: sales.length > 0 ? sales.map((sale) => apartmentOf(sale)).join("\n") : "No apartment on record yet",
  };
  const coBuyerEmails = second ? emailList(client.secondEmail) : [];

  const toPartner = await sendAndRecord({
    channel: "EMAIL",
    recipient: { name: label, email: to.join(", "), partnerId: people[0]?.id ?? null },
    subject: fill(forPartner.subject || "", values),
    body: fill(forPartner.body, values).replace(/[ \t]+\n/g, "\n"),
    withOptOut: false,
    cc: coBuyerEmails,
  });
  const partnerSent = toPartner.status === "SENT";
  const partnerReason = partnerSent ? "Sent." : (toPartner.error ?? (toPartner.status === "SIMULATED" ? "Email is not set up yet, so nothing left the building." : "It did not go."));
  await db.insert(automaticEmails).values({
    templateKey: "partner_referral",
    clientId,
    status: partnerSent ? "SENT" : toPartner.status === "SIMULATED" ? "SKIPPED" : "FAILED",
    reason: `${name} to ${label}: ${partnerReason}`,
    sentAt: partnerSent ? new Date() : null,
  });
  /* Nothing went, so nothing is written on the card: the button stays as it was. */
  if (!partnerSent) return { ok: false, said: partnerReason };

  /* The buyer is told, with the second buyer copied in. */
  let clientEmailedAt: Date | null = null;
  let clientNote = "";
  const clientEmail = client.email?.trim();
  if (!forClient.isActive) clientNote = "The letter to the client is switched off.";
  else if (!clientEmail) clientNote = "The client has no email address, so they were not told.";
  else {
    const toClient = await sendAndRecord({
      channel: "EMAIL",
      recipient: { name, email: clientEmail, clientId },
      subject: fill(forClient.subject || "", values),
      body: fill(forClient.body, values).replace(/[ \t]+\n/g, "\n"),
      withOptOut: false,
      cc: coBuyerEmails,
    });
    const clientSent = toClient.status === "SENT";
    if (clientSent) clientEmailedAt = new Date();
    else clientNote = toClient.error ?? "The email to the client did not go.";
    await db.insert(automaticEmails).values({
      templateKey: "partner_referral_client",
      clientId,
      status: clientSent ? "SENT" : toClient.status === "SIMULATED" ? "SKIPPED" : "FAILED",
      reason: `${name}: ${clientSent ? "Sent." : clientNote}`,
      sentAt: clientSent ? new Date() : null,
    });
  }

  await db.insert(partnerReferrals).values({
    clientId,
    showroom,
    partnerEmails: to.join(", "),
    sentByEmail: by,
    clientEmailedAt,
    error: clientNote || null,
  });
  return { ok: true, said: clientNote ? `to ${to.join(", ")}. ${clientNote}` : `to ${to.join(", ")}, and the client was told` };
}

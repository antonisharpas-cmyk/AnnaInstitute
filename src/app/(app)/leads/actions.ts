"use server";

import { revalidatePath } from "next/cache";
import { letterToAgent, sendAgentFollowUp, sendLeadReminder } from "@/lib/automaticEmails";
import { redirect } from "next/navigation";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  clientNotes,
  clients,
  contracts,
  documents,
  leadFollowUps,
  leadNotes,
  leads,
  teamMembers,
} from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { flash } from "@/lib/flash";
import { offerUndo } from "@/lib/undo";
import { LEAD_STATUSES, listLeads } from "@/lib/leads";
import { baseOf, englishWord, isAllowed, listEntries, shownCode, splitChoice } from "@/lib/choices";
import { removeDocument } from "@/lib/uploads";
import { createApiKey, revokeApiKey } from "@/lib/apiKeys";
import { textChannelOf } from "@/lib/textChannel";
import { readInterest, readOrigin, saveInterests } from "@/lib/leadOrigin";
import { needsReason } from "@/lib/leadOriginRules";
import { countryFromPhone } from "@/lib/countries";

/* One list of statuses and one list of sources for the whole CRM, kept where
   the leads themselves are described rather than copied into each page. */
const STATUSES = LEAD_STATUSES;
type LeadStatus = (typeof STATUSES)[number];


/**
 * A status as it was picked.
 *
 * The built in status goes in the status column, where every count and every
 * automation reads it; the office's own status from the Builder, if that is
 * what was picked, goes beside it. Anything the list does not hold is refused.
 */
async function readStatus(value: string): Promise<{ status: LeadStatus; statusChoice: string | null } | null> {
  const { base, choice } = splitChoice(value);
  if (!STATUSES.includes(base as LeadStatus)) return null;
  if (choice && !(await isAllowed("leadStatus", choice))) return null;
  return { status: base as LeadStatus, statusChoice: choice };
}

/**
 * The office's own source, carried across when the client list has it too.
 *
 * The Builder keeps the two lists apart, so "Open day" on the lead becomes
 * "Open day" on the client only if the office added it to both; otherwise the
 * client simply reads as the built in source it counted as.
 */
async function clientSourceChoiceFor(lead: { sourceKind: string; sourceChoice: string | null }): Promise<string | null> {
  if (!lead.sourceChoice || shownCode(lead.sourceKind, lead.sourceChoice) !== lead.sourceChoice) return null;
  const name = (await englishWord("leadSource", lead.sourceChoice)).trim().toLowerCase();
  const base = clientSourceFor(lead.sourceKind);
  const match = (await listEntries("clientSource")).find(
    (one) => !one.builtin && one.base === base && (one.labelEn ?? "").trim().toLowerCase() === name,
  );
  return match?.code ?? null;
}

/**
 * The same source, on the client's side of the fence.
 *
 * Both lists hold the same ways of reaching One Eleven, so this is nearly an
 * identity: an Instagram lead becomes an Instagram client. The two that are
 * spelled differently are named here, and anything a client has no word for
 * falls back to Other rather than being quietly called a lead.
 */
function clientSourceFor(kind: string): typeof clients.$inferInsert.source {
  if (kind === "AGENT") return "AGENT_REFERRAL";
  const known = [
    "WEBSITE",
    "WHATSAPP",
    "INSTAGRAM",
    "FACEBOOK",
    "SOCIAL_MEDIA",
    "PHONE",
    "EMAIL",
    "REFERRAL",
    "ENQUIRY",
    "OTHER",
  ] as const;
  return (known as readonly string[]).includes(kind)
    ? (kind as (typeof known)[number])
    : "OTHER";
}

/**
 * A lead typed in by the office.
 *
 * The same record as one that arrives from the website, so a lead taken over
 * the phone or forwarded by an agent sits in the same list and follows the same
 * road to becoming a client.
 */
/**
 * What the lead form gets back when it cannot be saved as it stands.
 *
 * The message, and everything that was typed. React empties a form once its
 * action has run, so without carrying the answers back the office would be
 * told what was missing and handed a blank page to type again, which is worse
 * than the error page it replaced.
 */

/**
 * A lead that became a client is read only.
 *
 * Everything that changes about the person is changed on the client record,
 * which is where the office now looks after them. The pages hide the controls;
 * this is the same rule at the door, for a stale tab or a clever request.
 */
async function isClientNow(leadId: string): Promise<boolean> {
  const [row] = await db
    .select({ status: leads.status, statusChoice: leads.statusChoice })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);
  return row?.status === "CONVERTED";
}

async function refuseForClient(leadId: string): Promise<boolean> {
  if (!(await isClientNow(leadId))) return false;
  await flash("said.leadIsClient", "bad");
  revalidatePath(`/leads/${leadId}`);
  return true;
}

export type LeadFormState = {
  error: string;
  values: Record<string, string>;
  /** Counted up on each try, so the form knows to redraw with what was typed. */
  attempt: number;
} | null;

export async function createLead(
  previous: LeadFormState,
  formData: FormData,
): Promise<LeadFormState> {
  const user = await requireUser(["ADMIN"]);

  const firstName = String(formData.get("firstName") ?? "").trim() || null;
  const lastName = String(formData.get("lastName") ?? "").trim() || null;
  const email = String(formData.get("email") ?? "").trim() || null;
  const phone = String(formData.get("phone") ?? "").trim() || null;
  const note = String(formData.get("message") ?? "").trim() || null;

  /*
   * A foreseeable mistake is a message, not a crash.
   *
   * Forgetting both the email and the telephone number is the easiest thing in
   * the world to do, and the office was meeting a server error page for it,
   * which reads as the CRM being broken rather than as a field being empty. It
   * is answered on the form now, with what the office typed still in it.
   */
  const typedBack = () => {
    const typed: Record<string, string> = {};
    for (const [key, value] of formData.entries()) {
      if (typeof value !== "string") continue;
      /* The developments and apartments ticked come back together, so the picker can show them again. */
      typed[key] = key === "projects" || key === "units" ? [typed[key], value].filter(Boolean).join(",") : value;
    }
    return typed;
  };
  const refuse = (error: string): LeadFormState => ({ error, values: typedBack(), attempt: (previous?.attempt ?? 0) + 1 });
  if (!email && !phone) {
    return refuse("Give the lead an email address or a telephone number, or there is no way to reply.");
  }

  /* How they contacted us, where they found us, who introduced them. */
  const read = await readOrigin(formData);
  if ("error" in read) return refuse(read.error);
  const origin = read.origin;
  const interest = await readInterest(formData);

  /**
   * Consent said out loud is consent.
   *
   * Somebody who agrees on the telephone has agreed, and making the office go
   * to another screen afterwards to record it is how a campaign list ends up
   * with people on it who never said yes, or without people who did. It is
   * written on the lead with a note saying where it came from, and it
   * travels to the client record when the lead becomes a buyer.
   */
  const consented = String(formData.get("consent") ?? "") === "on";

  const inserted = await db
    .insert(leads)
    .values({
      firstName,
      lastName,
      email,
      phone,
      country: String(formData.get("country") ?? "").trim().slice(0, 80) || countryFromPhone(phone),
      textChannel: textChannelOf(String(formData.get("textChannel") ?? "")),
      message: note,
      ...origin,
      sourceChoice: null,
      /* Whose lead this is, from the moment it is written down. */
      assignedToId: String(formData.get("assignedToId") ?? "") || null,
      projectId: interest.projectId,
      projectName: interest.projectName,
      unitCode: interest.unitCode,
      budget: interest.budget,
      purpose: interest.purpose,
      consent: consented,
      consentText: consented ? "Given to the office when the lead was taken" : null,
      status: "NEW",
    })
    .returning({ id: leads.id });
  await saveInterests(inserted[0].id, interest.rows);

  await recordAudit({
    action: "lead.create",
    entity: "lead",
    entityId: inserted[0].id,
    detail: [firstName, lastName].filter(Boolean).join(" "),
    userId: user.id,
    userEmail: user.email,
  });

  /* The agent who brought them hears that they are with us. */
  if (origin.agentId) await letterToAgent("lead", inserted[0].id);

  await flash("said.leadCreated");
  revalidatePath("/leads");
  redirect(`/leads/${inserted[0].id}`);
}

export async function setLeadStatus(leadId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  if (await refuseForClient(leadId)) return;
  const status = String(formData.get("status") ?? "");
  const picked = await readStatus(status);
  if (!picked) return;

  /**
   * Became a client is not a status, it is a move.
   *
   * Setting it here does what the button on the lead does: the client record
   * is created from everything the lead knows, the lead leaves the
   * leads list, and the office lands on the new profile ready to assign an
   * apartment. Anything already converted is left alone rather than doubled.
   */
  if (status === "CONVERTED") {
    const clientId = await makeClient(leadId, user);
    if (clientId) {
      await flash("said.leadConverted");
      redirect(`/clients/${clientId}`);
    }
    return;
  }

  /* No answer, Not qualified and Lost say why, from the list, with a few words where they help. */
  const stop = await readStop(status, formData);
  if ("error" in stop) {
    await flash(stop.error, "bad");
    revalidatePath(`/leads/${leadId}`);
    return;
  }

  /* Read what it was, so the history says where it moved from rather than only
     where it landed. "Contacted to No response" is the sentence somebody wants
     three weeks later. */
  const [was] = await db
    .select({ status: leads.status, statusChoice: leads.statusChoice, firstContactAt: leads.firstContactAt })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);

  await db
    .update(leads)
    .set({
      status: picked.status,
      statusChoice: picked.statusChoice,
      stopReason: stop.reason,
      stopComment: stop.comment,
      /* The first move on from New is the first contact, for the time it took. */
      firstContactAt: was?.firstContactAt ?? (was?.status === "NEW" && picked.status !== "NEW" ? new Date() : null),
      updatedAt: new Date(),
    })
    .where(eq(leads.id, leadId));

  const moved = was && shownCode(was.status, was.statusChoice) !== status ? `${shownCode(was.status, was.statusChoice)} to ${status}` : status;
  await recordAudit({
    action: "lead.status",
    entity: "lead",
    entityId: leadId,
    detail: stop.reason ? `${moved}, because ${await englishWord("leadStopReason", stop.reason)}${stop.comment ? `: ${stop.comment}` : ""}` : moved,
    userId: user.id,
    userEmail: user.email,
  });

  await flash("said.statusSet");
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
}

/** The reason a lead stops, asked for No answer, Not qualified and Lost; nothing for any other stage. */
async function readStop(status: string, formData: FormData): Promise<{ reason: string | null; comment: string | null } | { error: string }> {
  if (!needsReason(status)) return { reason: null, comment: null };
  const reason = String(formData.get("stopReason") ?? "").trim();
  if (!reason || !(await isAllowed("leadStopReason", reason))) return { error: "said.stopReasonNeeded" };
  const comment = String(formData.get("stopComment") ?? "").trim().slice(0, 500) || null;
  if (baseOf(reason) === "OTHER" && !comment) return { error: "said.stopCommentNeeded" };
  return { reason, comment };
}

/** How they contacted us and where they found us, changed on the lead's own page. */
export async function saveLeadOrigin(leadId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!lead) return;
  const read = await readOrigin(formData);
  if ("error" in read) {
    await flash(read.error, "bad");
    revalidatePath(`/leads/${leadId}`);
    return;
  }
  const origin = read.origin;
  /* A converted lead keeps the older Came from it carried to the client; only the new answers change. */
  const { sourceKind, source, ...answers } = origin;
  await db
    .update(leads)
    .set({ ...answers, ...(lead.status === "CONVERTED" ? {} : { sourceKind, source, sourceChoice: null }), updatedAt: new Date() })
    .where(eq(leads.id, leadId));
  await recordAudit({
    action: "lead.origin",
    entity: "lead",
    entityId: leadId,
    detail: `${await englishWord("leadContact", origin.contactMethod)}, found us: ${await englishWord("leadFoundUs", origin.foundUs)}`,
    userId: user.id,
    userEmail: user.email,
  });
  await flash("said.saved");
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
}

/** The developments and apartments a lead asked about, its budget and purpose. */
export async function saveLeadInterest(leadId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  if (await refuseForClient(leadId)) return;
  const interest = await readInterest(formData);
  await db
    .update(leads)
    .set({
      projectId: interest.projectId,
      projectName: interest.projectName,
      unitCode: interest.unitCode,
      budget: interest.budget,
      purpose: interest.purpose,
      updatedAt: new Date(),
    })
    .where(eq(leads.id, leadId));
  await saveInterests(leadId, interest.rows);
  await recordAudit({
    action: "lead.interest",
    entity: "lead",
    entityId: leadId,
    detail: [interest.projectName, interest.unitCode].filter(Boolean).join(": ") || "no development",
    userId: user.id,
    userEmail: user.email,
  });
  await flash("said.saved");
  revalidatePath(`/leads/${leadId}`);
}

/**
 * Add one note to a lead's record.
 *
 * Notes are added, never overwritten: "contacted", then "contacted again, he
 * asked for the plans", then "meeting agreed for Tuesday" is the history the
 * office works from, and a single box that the next person types over destroys
 * exactly the part that was worth keeping. The lead's own updated stamp
 * moves too, so a list sorted by activity puts it where it belongs.
 */
export async function addLeadNote(leadId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  if (await refuseForClient(leadId)) return;
  const body = String(formData.get("body") ?? "").trim();

  if (!body) {
    await flash("said.noteEmpty", "bad");
    revalidatePath(`/leads/${leadId}`);
    return;
  }

  await db.insert(leadNotes).values({ leadId, body, writtenById: user.id });
  await db.update(leads).set({ updatedAt: new Date() }).where(eq(leads.id, leadId));

  await recordAudit({
    action: "lead.note",
    entity: "lead",
    entityId: leadId,
    detail: body.slice(0, 120),
    userId: user.id,
    userEmail: user.email,
  });

  await flash("said.noteAdded");
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
}

/**
 * Take one note back off the record.
 *
 * Kept deliberately plain: a note written by mistake goes, and the audit log
 * remembers that it was written and that it was removed, which is the honest
 * way round for a record somebody may have acted on.
 */
export async function removeLeadNote(leadId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  if (await refuseForClient(leadId)) return;
  const noteId = String(formData.get("noteId") ?? "").trim();
  if (!noteId) return;

  await db.delete(leadNotes).where(eq(leadNotes.id, noteId));

  await recordAudit({
    action: "lead.note.remove",
    entity: "lead",
    entityId: leadId,
    detail: `note ${noteId}`,
    userId: user.id,
    userEmail: user.email,
  });

  revalidatePath(`/leads/${leadId}`);
}

/**
 * A lead becomes a client.
 *
 * The consent box on a website form is not marketing consent on its own, so it
 * is carried over only when the office confirms it here. Everything else the
 * form said is copied into the client's notes rather than thrown away.
 */
/**
 * Make a client out of a lead.
 *
 * Written once and called from two places, because the office asked for both:
 * the button on the lead, where the name can be corrected and consent
 * confirmed first, and the status "Became a client", which is the way somebody
 * working down a list thinks about it. Whichever is used, the same thing
 * happens, and the lead leaves the leads list the moment it does.
 *
 * Everything the lead knew goes with it: the name, the contact details, what
 * they asked about, consent if it was given, and the agent who introduced them,
 * which the contract later picks up so the commission has an owner.
 */
async function makeClient(
  leadId: string,
  who: { id: string; email: string },
  chosen?: { firstName?: string; lastName?: string; optIn?: boolean },
): Promise<string | null> {
  const rows = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
  const lead = rows[0];
  if (!lead) return null;
  if (lead.clientId) return lead.clientId;

  const firstName = chosen?.firstName?.trim() || lead.firstName || "Lead";
  const lastName = chosen?.lastName?.trim() || lead.lastName || "";

  /**
   * Consent carries over, and can only be added by somebody saying so.
   *
   * The lead may already carry it, from the website's own box or from the
   * office ticking it while taking the call. The conversion form can confirm it
   * as well. Neither can take it away silently, and nothing here invents it.
   */
  const optIn = chosen?.optIn ?? lead.consent;

  const notes = [
    lead.message ? `From the lead: ${lead.message}` : null,
    lead.projectName ? `Asked about ${lead.projectName}` : null,
    lead.pageUrl ? `Page: ${lead.pageUrl}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const inserted = await db
    .insert(clients)
    .values({
      firstName,
      lastName,
      email: lead.email,
      phone: lead.phone,
      country: lead.country,
      /*
        The source carries over as it stands.
        
        It used to be flattened to "Lead" unless an agent had brought it,
        which threw away the one thing the office knew about where the buyer
        came from. A WhatsApp lead is now a WhatsApp client.
      */
      source: clientSourceFor(lead.sourceKind),
      sourceChoice: await clientSourceChoiceFor(lead),
      /* The agent who brought the lead brought the client. */
      agentId: lead.agentId ?? null,
      /* Whoever was looking after the lead goes on looking after the client. */
      assignedToId: lead.assignedToId ?? null,
      /* Texted the way the lead was. */
      textChannel: textChannelOf(lead.textChannel),
      marketingOptIn: optIn,
      marketingOptInAt: optIn ? new Date() : null,
      marketingOptInSource: optIn ? (lead.consentText ?? "the lead") : null,
      notes: notes || null,
    })
    .returning({ id: clients.id });

  await db
    .update(leads)
    .set({ status: "CONVERTED", clientId: inserted[0].id, updatedAt: new Date() })
    .where(eq(leads.id, leadId));

  await recordAudit({
    action: "lead.converted",
    entity: "lead",
    entityId: leadId,
    detail: `${firstName} ${lastName}`.trim(),
    userId: who.id,
    userEmail: who.email,
  });

  revalidatePath("/leads");
  revalidatePath("/clients");
  return inserted[0].id;
}

export async function convertLead(leadId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);

  const clientId = await makeClient(leadId, user, {
    firstName: String(formData.get("firstName") ?? ""),
    lastName: String(formData.get("lastName") ?? ""),
    optIn: String(formData.get("optIn") ?? "") === "on",
  });

  if (!clientId) return;

  await flash("said.leadConverted");
  redirect(`/clients/${clientId}`);
}

/**
 * Undo a conversion.
 *
 * Pressed by mistake, or the buyer changed their mind before anything was
 * signed: the client record goes and the lead returns to the leads list where
 * it can be picked up again. A client who already has a contract is never
 * removed this way, because that would take the contract with it. Cancel the
 * contract first, and the office keeps the choice rather than losing the record.
 */
export async function undoConversion(clientId: string) {
  const user = await requireUser(["ADMIN"]);

  const [signed] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(contracts)
    .where(eq(contracts.clientId, clientId));

  if ((signed?.total ?? 0) > 0) {
    redirect(`/clients/${clientId}?undo=contract`);
  }

  const found = await db.select().from(leads).where(eq(leads.clientId, clientId)).limit(1);
  const lead = found[0];

  // Their files go properly, so nothing is left on disk without a row.
  const filed = await db
    .select({ id: documents.id })
    .from(documents)
    .where(eq(documents.clientId, clientId));
  for (const doc of filed) await removeDocument(doc.id, user);

  if (lead) {
    /* The notes written on the client go back with them, onto the lead. */
    const written = await db.select().from(clientNotes).where(eq(clientNotes.clientId, clientId));
    if (written.length > 0) {
      await db.insert(leadNotes).values(
        written.map((note) => ({ leadId: lead.id, body: note.body, writtenById: note.writtenById, createdAt: note.createdAt })),
      );
    }
    await db
      .update(leads)
      .set({ clientId: null, status: "ACTIVE", updatedAt: new Date() })
      .where(eq(leads.id, lead.id));
  }

  await db.delete(clients).where(eq(clients.id, clientId));

  await recordAudit({
    action: "lead.conversion.undone",
    entity: "client",
    entityId: clientId,
    detail: lead ? `back to lead ${lead.id}` : "no lead behind this client",
    userId: user.id,
    userEmail: user.email,
  });

  await flash("said.leadReturned");
  revalidatePath("/clients");
  revalidatePath("/leads");
  redirect(lead ? `/leads/${lead.id}` : "/leads");
}

/**
 * Deleting a lead, which is not the same as destroying it.
 *
 * It goes to the recycle bin, disappears from every list and count, and can be
 * put back from the line at the bottom of the screen or from the bin itself for
 * the next thirty days.
 */
export async function deleteLead(leadId: string) {
  const user = await requireUser(["ADMIN"]);
  if (await refuseForClient(leadId)) return;

  await db
    .update(leads)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(eq(leads.id, leadId));

  await recordAudit({
    action: "lead.binned",
    entity: "lead",
    entityId: leadId,
    userId: user.id,
    userEmail: user.email,
  });

  await offerUndo({ kind: "lead.deleted", was: [{ id: leadId }] });
  await flash("said.movedToBin");
  revalidatePath("/leads");
  redirect("/leads");
}

/**
 * The status changed from the list itself.
 *
 * It answers with an error rather than throwing, because the cell that called
 * it shows the reason under itself and puts the old value back.
 */
export async function setLeadStatusInline(
  leadId: string,
  status: string,
): Promise<{ error?: string }> {
  const user = await requireUser(["ADMIN"]);
  const picked = await readStatus(status);
  if (!picked) return { error: "Unknown status" };
  if (await isClientNow(leadId)) return { error: "This lead is a client now, so it is changed on the client." };
  /* These three ask why, which the list has no room for: the lead's own page asks. */
  if (needsReason(status)) return { error: "Open the lead to give the reason for this stage." };

  const [before] = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!before) return { error: "That lead is gone" };

  if (before.status === "CONVERTED" && status !== "CONVERTED" && before.clientId) {
    // Undoing a conversion is its own action, with its own checks.
    return { error: "Use undo the conversion on the client" };
  }

  /**
   * Chosen from the list itself, Became a client does the same move, and the
   * row disappears from the list because a client is not a lead any more.
   */
  if (status === "CONVERTED") {
    const clientId = await makeClient(leadId, user);
    if (!clientId) return { error: "That lead is gone" };
    await flash("said.leadConverted");
    revalidatePath("/leads");
    revalidatePath("/clients");
    return {};
  }

  /* Read what it was, so the history says where it moved from rather than only
     where it landed. "Contacted to No response" is the sentence somebody wants
     three weeks later. */
  const [was] = await db
    .select({ status: leads.status, statusChoice: leads.statusChoice })
    .from(leads)
    .where(eq(leads.id, leadId))
    .limit(1);

  await db
    .update(leads)
    .set({
      status: picked.status,
      statusChoice: picked.statusChoice,
      stopReason: null,
      stopComment: null,
      firstContactAt: before.firstContactAt ?? (before.status === "NEW" ? new Date() : null),
      updatedAt: new Date(),
    })
    .where(eq(leads.id, leadId));

  await recordAudit({
    action: "lead.status",
    entity: "lead",
    entityId: leadId,
    detail: was && shownCode(was.status, was.statusChoice) !== status ? `${shownCode(was.status, was.statusChoice)} to ${status}` : status,
    userId: user.id,
    userEmail: user.email,
  });

  await offerUndo({ kind: "lead.status", was: [{ id: leadId, value: shownCode(before.status, before.statusChoice) }] });
  await flash("said.statusSet");
  revalidatePath("/leads");
  return {};
}

/**
 * The same two things, done to everything chosen.
 *
 * The bar sends either the ticked ids or, when somebody escalated to the whole
 * filtered set, the filters themselves. Sending the filters rather than three
 * thousand ids is what makes "all matching" honest: the server works out the
 * set the same way the list did.
 */
async function chosenLeadIds(formData: FormData): Promise<string[]> {
  if (String(formData.get("scope") ?? "page") === "all") {
    const { rows } = await listLeads({
      query: String(formData.get("q") ?? ""),
      status: String(formData.get("status") ?? ""),
      source: String(formData.get("source") ?? ""),
      limit: 5000,
      offset: 0,
    });
    return rows.map((row) => row.lead.id);
  }
  return formData.getAll("ids").map(String).filter(Boolean);
}

export async function bulkLeadStatus(formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  const status = String(formData.get("newStatus") ?? "");
  /* The ones that became clients are left as they are. */
  const picked = await chosenLeadIds(formData);
  const clientsNow =
    picked.length > 0
      ? new Set(
          (
            await db
              .select({ id: leads.id })
              .from(leads)
              .where(and(inArray(leads.id, picked), eq(leads.status, "CONVERTED")))
          ).map((row) => row.id),
        )
      : new Set<string>();
  const ids = picked.filter((id) => !clientsNow.has(id));

  /* Became a client, for everything chosen: each one is made a client the same
     way as the button on the lead does it, and leaves the list. */
  if (status === "CONVERTED") {
    if (ids.length === 0) {
      await flash("said.nothingChosen", "bad");
      revalidatePath("/leads");
      return;
    }
    let made = 0;
    for (const id of ids) if (await makeClient(id, user)) made += 1;
    await recordAudit({
      action: "lead.converted.bulk",
      entity: "lead",
      detail: `${made} made clients`,
      userId: user.id,
      userEmail: user.email,
    });
    await flash("said.leadConverted");
    revalidatePath("/leads");
    revalidatePath("/clients");
    return;
  }

  const chosen = await readStatus(status);
  /* No answer, Not qualified and Lost ask why, one lead at a time. */
  if (chosen && needsReason(status)) {
    await flash("said.stopReasonOneByOne", "bad");
    revalidatePath("/leads");
    return;
  }
  if (!chosen || ids.length === 0) {
    await flash("said.nothingChosen", "bad");
    revalidatePath("/leads");
    return;
  }

  // What each one was, so the whole change can be taken back in one go.
  const before = await db.select().from(leads).where(inArray(leads.id, ids));
  const movable = before.filter((row) => row.status !== "CONVERTED");

  await db
    .update(leads)
    .set({
      status: chosen.status,
      statusChoice: chosen.statusChoice,
      stopReason: null,
      stopComment: null,
      firstContactAt: sql`coalesce(${leads.firstContactAt}, case when ${leads.status} = 'NEW' then now() else null end)`,
      updatedAt: new Date(),
    })
    .where(
      inArray(
        leads.id,
        movable.map((row) => row.id),
      ),
    );

  await recordAudit({
    action: "lead.status.bulk",
    entity: "lead",
    detail: `${movable.length} set to ${status}, ${before.length - movable.length} left alone`,
    userId: user.id,
    userEmail: user.email,
  });

  await offerUndo({
    kind: "lead.status",
    was: movable.map((row) => ({ id: row.id, value: shownCode(row.status, row.statusChoice) })),
  });
  await flash("said.statusSet");
  revalidatePath("/leads");
}

export async function bulkLeadBin(formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  /* The ones that became clients are left as they are. */
  const picked = await chosenLeadIds(formData);
  const clientsNow =
    picked.length > 0
      ? new Set(
          (
            await db
              .select({ id: leads.id })
              .from(leads)
              .where(and(inArray(leads.id, picked), eq(leads.status, "CONVERTED")))
          ).map((row) => row.id),
        )
      : new Set<string>();
  const ids = picked.filter((id) => !clientsNow.has(id));

  if (ids.length === 0) {
    await flash("said.nothingChosen", "bad");
    revalidatePath("/leads");
    return;
  }

  await db
    .update(leads)
    .set({ deletedAt: new Date(), updatedAt: new Date() })
    .where(inArray(leads.id, ids));

  await recordAudit({
    action: "lead.binned.bulk",
    entity: "lead",
    detail: `${ids.length} moved to the bin`,
    userId: user.id,
    userEmail: user.email,
  });

  await offerUndo({ kind: "lead.deleted", was: ids.map((id) => ({ id })) });
  await flash("said.movedToBin");
  revalidatePath("/leads");
}

/**
 * A new key for the website.
 *
 * It is shown once, on the page that follows, and never again. The key itself is
 * not stored, only a hash of it, so nobody can read it back out of the database.
 */
export async function makeApiKey(formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  const name = String(formData.get("name") ?? "").trim() || "Website";

  const { key } = await createApiKey(name, user.email);

  await recordAudit({
    action: "apikey.create",
    entity: "api_key",
    detail: name,
    userId: user.id,
    userEmail: user.email,
  });

  await flash("said.keyMade");
  revalidatePath("/leads/api");
  redirect(`/leads/api?key=${encodeURIComponent(key)}`);
}

export async function killApiKey(keyId: string) {
  const user = await requireUser(["ADMIN"]);
  await revokeApiKey(keyId);
  await recordAudit({
    action: "apikey.revoke",
    entity: "api_key",
    entityId: keyId,
    userId: user.id,
    userEmail: user.email,
  });
  revalidatePath("/leads/api");
}

/* ---------------------------------------------------------------------------
   Follow ups: what happens next on this lead.

   A note is the past, a follow up is the future. It carries a day, a short
   line about what is to be done, and nothing else, because the office asked
   for something they would actually fill in rather than a form. It is pending
   until somebody says it is done, and it can be taken off the record when it
   was written by mistake.
   --------------------------------------------------------------------------- */

export async function addFollowUp(leadId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  if (await refuseForClient(leadId)) return;

  const day = String(formData.get("day") ?? "").trim();
  const time = String(formData.get("time") ?? "").trim() || "09:00";
  const note = String(formData.get("note") ?? "").trim() || null;

  if (!day) {
    await flash("said.needADay", "bad");
    revalidatePath(`/leads/${leadId}`);
    return;
  }

  const at = new Date(`${day}T${time.length === 5 ? time : "09:00"}:00`);
  if (Number.isNaN(at.getTime())) {
    await flash("said.needADay", "bad");
    revalidatePath(`/leads/${leadId}`);
    return;
  }

  const assignedToId = String(formData.get("assignedToId") ?? "").trim() || null;
  await db.insert(leadFollowUps).values({ leadId, at, note, assignedToId, createdById: user.id });
  await db.update(leads).set({ updatedAt: new Date() }).where(eq(leads.id, leadId));

  await recordAudit({
    action: "lead.followUp.add",
    entity: "lead",
    entityId: leadId,
    detail: `${at.toISOString().slice(0, 16)}${note ? `, ${note.slice(0, 80)}` : ""}`,
    userId: user.id,
    userEmail: user.email,
  });

  await flash("said.saved");
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  revalidatePath("/follow-ups");
  revalidatePath("/calendar");
}

/**
 * A follow up written from the follow ups section.
 *
 * With a lead, a client, an agent or somebody the CRM has no record of, the
 * same four ways as an appointment. One with a lead is the same record as one
 * written on the lead, so it shows on the lead's card at once.
 */
export async function addFollowUpFromList(formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  const raw = String(formData.get("with") ?? formData.get("leadId") ?? "").trim();
  const back = async (key: "said.followUpNeedsLead" | "said.needADay") => {
    await flash(key, "bad");
    revalidatePath("/follow-ups");
    revalidatePath("/calendar");
  };
  if (raw.startsWith("lead:") || (raw && !raw.includes(":") && raw !== "other")) {
    await addFollowUp(raw.startsWith("lead:") ? raw.slice(5) : raw, formData);
    revalidatePath("/follow-ups");
    revalidatePath("/calendar");
    return;
  }
  const who = {
    clientId: raw.startsWith("client:") ? raw.slice(7) || null : null,
    agentId: raw.startsWith("agent:") ? raw.slice(6) || null : null,
    otherName: raw === "other" ? String(formData.get("otherName") ?? "").trim() || null : null,
    otherEmail: raw === "other" ? String(formData.get("otherEmail") ?? "").trim() || null : null,
  };
  if (!who.clientId && !who.agentId && !who.otherName) return back("said.followUpNeedsLead");

  const day = String(formData.get("day") ?? "").trim();
  const time = String(formData.get("time") ?? "").trim() || "09:00";
  const at = new Date(`${day}T${time.length === 5 ? time : "09:00"}:00`);
  if (!day || Number.isNaN(at.getTime())) return back("said.needADay");
  const note = String(formData.get("note") ?? "").trim() || null;
  const assignedToId = String(formData.get("assignedToId") ?? "").trim() || null;

  const [row] = await db
    .insert(leadFollowUps)
    .values({ ...who, at, note, assignedToId, createdById: user.id })
    .returning({ id: leadFollowUps.id });
  await recordAudit({
    action: "followUp.add",
    entity: who.clientId ? "client" : who.agentId ? "agent" : "followUp",
    entityId: who.clientId ?? who.agentId ?? row.id,
    detail: `${at.toISOString().slice(0, 16)}${who.otherName ? `, ${who.otherName}` : ""}${note ? `, ${note.slice(0, 80)}` : ""}`,
    userId: user.id,
    userEmail: user.email,
  });
  await flash("said.saved");
  revalidatePath("/follow-ups");
  revalidatePath("/calendar");
  if (who.clientId) revalidatePath(`/clients/${who.clientId}`);
}

/** Done, cancelled, or back to pending when somebody pressed it too early. */
export async function setFollowUpStatus(
  followUpId: string,
  leadId: string | null,
  status: "PENDING" | "DONE" | "CANCELLED",
) {
  const user = await requireUser(["ADMIN"]);

  await db
    .update(leadFollowUps)
    .set({
      status,
      doneAt: status === "DONE" ? new Date() : null,
      updatedAt: new Date(),
    })
    .where(eq(leadFollowUps.id, followUpId));

  await recordAudit({
    action: "lead.followUp.status",
    entity: leadId ? "lead" : "followUp",
    entityId: leadId ?? followUpId,
    detail: `${followUpId} ${status}`,
    userId: user.id,
    userEmail: user.email,
  });

  await flash("said.saved");
  if (leadId) revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  revalidatePath("/follow-ups");
  revalidatePath("/calendar");
  revalidatePath("/clients/[id]", "page");
}

export async function deleteFollowUp(followUpId: string, leadId: string | null) {
  const user = await requireUser(["ADMIN"]);

  await db.delete(leadFollowUps).where(eq(leadFollowUps.id, followUpId));

  await recordAudit({
    action: "lead.followUp.delete",
    entity: leadId ? "lead" : "followUp",
    entityId: leadId ?? followUpId,
    detail: followUpId,
    userId: user.id,
    userEmail: user.email,
  });

  await flash("said.deleted");
  if (leadId) revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  revalidatePath("/follow-ups");
  revalidatePath("/calendar");
  revalidatePath("/clients/[id]", "page");
}

/** Whose lead this is. */
export async function assignLead(leadId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  if (await refuseForClient(leadId)) return;
  const assignedToId = String(formData.get("assignedToId") ?? "") || null;

  await db
    .update(leads)
    .set({ assignedToId, updatedAt: new Date() })
    .where(eq(leads.id, leadId));

  /* By name in the history, because an id tells nobody anything. */
  const [member] = assignedToId
    ? await db
        .select({ name: teamMembers.name })
        .from(teamMembers)
        .where(eq(teamMembers.id, assignedToId))
        .limit(1)
    : [];

  await recordAudit({
    action: "lead.assigned",
    entity: "lead",
    entityId: leadId,
    detail: member?.name ?? "nobody",
    userId: user.id,
    userEmail: user.email,
  });

  await flash("said.saved");
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
}

export type LeadDetailsState = { ok: true } | { error: string } | null;

/**
 * The lead's own details, corrected in place.
 *
 * A name taken down wrong on the phone, an email with a typo, a second number:
 * all of it can be put right on the lead. A lead that has become a client is
 * changed on the client instead, so the two never disagree.
 */
export async function saveLeadDetails(
  leadId: string,
  _previous: LeadDetailsState,
  formData: FormData,
): Promise<LeadDetailsState> {
  const user = await requireUser(["ADMIN"]);
  const [lead] = await db.select().from(leads).where(eq(leads.id, leadId)).limit(1);
  if (!lead) return { error: "This lead is not there any more." };
  if (lead.status === "CONVERTED") return { error: "This lead is a client now. Change the details on the client." };

  const text = (name: string) => String(formData.get(name) ?? "").trim() || null;
  const email = text("email");
  const phone = text("phone");
  if (!email && !phone) return { error: "Keep an email address or a telephone number, or there is no way to reply." };
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "That email address does not look right." };

  await db
    .update(leads)
    .set({
      firstName: text("firstName"),
      lastName: text("lastName"),
      email,
      phone,
      country: text("country") ?? (phone && phone !== lead.phone ? countryFromPhone(phone) : lead.country),
      message: text("message"),
      updatedAt: new Date(),
    })
    .where(eq(leads.id, leadId));

  const changed = (["firstName", "lastName", "email", "phone", "country", "message"] as const)
    .filter((key) => (lead[key] ?? null) !== text(key))
    .join(", ");
  await recordAudit({
    action: "lead.update",
    entity: "lead",
    entityId: leadId,
    detail: changed ? `changed ${changed}` : "saved with no change",
    userId: user.id,
    userEmail: user.email,
  });

  await flash("said.saved");
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  return { ok: true };
}

/** The reminder email to a lead, sent now, from the button on the lead's page. */
export async function remindLead(leadId: string) {
  const user = await requireUser(["ADMIN"]);
  const result = await sendLeadReminder(leadId);
  await recordAudit({
    action: "lead.reminder",
    entity: "lead",
    entityId: leadId,
    detail: result.said,
    userId: user.id,
    userEmail: user.email,
  });
  await flash(`${result.ok ? "said.reminderSent" : "said.reminderNotSent"}|${result.said}`, result.ok ? "good" : "bad");
  revalidatePath(`/leads/${leadId}`);
}

/** The follow up email to the agent who brought this lead, sent now, from the button on the lead's page. */
export async function followUpWithAgent(leadId: string) {
  const user = await requireUser(["ADMIN"]);
  const result = await sendAgentFollowUp(leadId);
  await recordAudit({
    action: "lead.agentFollowUp",
    entity: "lead",
    entityId: leadId,
    detail: result.ok ? `Follow up sent to the agent: ${result.said}` : `Follow up to the agent not sent: ${result.said}`,
    userId: user.id,
    userEmail: user.email,
  });
  await flash(`${result.ok ? "said.agentFollowUpSent" : "said.agentFollowUpNotSent"}|${result.said}`, result.ok ? "good" : "bad");
  revalidatePath(`/leads/${leadId}`);
}

/** Whether the office texts this lead, set with the SMS and None buttons on their page. */
export async function setLeadTextChannel(leadId: string, formData: FormData) {
  const user = await requireUser(["ADMIN"]);
  if (await refuseForClient(leadId)) return;
  const textChannel = textChannelOf(String(formData.get("channel") ?? ""));
  await db.update(leads).set({ textChannel, updatedAt: new Date() }).where(eq(leads.id, leadId));
  await recordAudit({
    action: "lead.textChannel",
    entity: "lead",
    entityId: leadId,
    detail: textChannel === "WHATSAPP" ? "texted by WhatsApp" : textChannel === "NONE" ? "no texts" : "texted by SMS",
    userId: user.id,
    userEmail: user.email,
  });
  await flash("said.saved");
  revalidatePath(`/leads/${leadId}`);
}

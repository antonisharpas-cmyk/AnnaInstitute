import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { agents, auditLogs, clients, leadInterests, projects, units } from "@/db/schema";
import { baseOf, englishWord, isAllowed } from "@/lib/choices";
import { introducerKind, isWebsiteForm, needsAgent } from "@/lib/leadOriginRules";

/*
 * Where a lead came from, and what it asked about.
 *
 * Two questions, asked of every lead: how they contacted us, and where they
 * found us. Who introduced them when somebody did, and for a website form the
 * source, campaign and ad the email names. Then the developments and the
 * apartments in them, the budget and the purpose. Read from a form here, once,
 * for the New lead form, the lead's own page and the QR code page alike.
 */

const typed = (formData: FormData, name: string, max = 200) =>
  String(formData.get(name) ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max) || null;

export type Origin = {
  contactMethod: string;
  contactOther: string | null;
  foundUs: string;
  foundUsOther: string | null;
  agentId: string | null;
  introducerClientId: string | null;
  introducerName: string | null;
  introducerPhone: string | null;
  webSource: string | null;
  webCampaign: string | null;
  webAd: string | null;
  /* The older Came from, still written so the lists and filters that read it go on working. */
  sourceKind: "WEBSITE" | "PHONE" | "WHATSAPP" | "EMAIL" | "AGENT" | "SOCIAL_MEDIA" | "OTHER";
  source: string;
};

/** The two questions and what hangs off them, or the reason the form cannot be saved. */
export async function readOrigin(formData: FormData): Promise<{ origin: Origin } | { error: string }> {
  const contactMethod = typed(formData, "contactMethod", 120);
  const foundUs = typed(formData, "foundUs", 120);
  if (!contactMethod || !(await isAllowed("leadContact", contactMethod))) return { error: "Choose how they contacted us." };
  if (!foundUs || !(await isAllowed("leadFoundUs", foundUs))) return { error: "Choose where they found us." };
  const foundUsOther = baseOf(foundUs) === "OTHER" ? typed(formData, "foundUsOther") : null;
  if (baseOf(foundUs) === "OTHER" && !foundUsOther) return { error: "Where they found us is Other: write where." };
  const contactOther = baseOf(contactMethod) === "OTHER" ? typed(formData, "contactOther") : null;

  let webSource: string | null = null;
  let webCampaign: string | null = null;
  let webAd: string | null = null;
  if (isWebsiteForm(contactMethod)) {
    webSource = typed(formData, "webSource", 120);
    if (!webSource || !(await isAllowed("leadWebSource", webSource))) return { error: "A website form: choose its source, Direct / unknown when the email does not say." };
    webCampaign = typed(formData, "webCampaign");
    webAd = typed(formData, "webAd");
  }

  let agentId: string | null = null;
  let introducerClientId: string | null = null;
  let introducerName: string | null = null;
  let introducerPhone: string | null = null;
  const kind = introducerKind(contactMethod, foundUs);
  if (needsAgent(contactMethod, foundUs)) {
    agentId = typed(formData, "agentId", 60);
    const [found] = agentId ? await db.select({ id: agents.id }).from(agents).where(eq(agents.id, agentId)).limit(1) : [];
    if (!found) return { error: "Choose which agent introduced them." };
  }
  if (kind === "client") {
    introducerClientId = typed(formData, "introducerClientId", 60);
    const [found] = introducerClientId
      ? await db.select({ id: clients.id }).from(clients).where(eq(clients.id, introducerClientId)).limit(1)
      : [];
    if (!found) return { error: "Choose which client introduced them." };
  } else if (kind === "friend") {
    introducerName = typed(formData, "introducerName", 120);
    introducerPhone = typed(formData, "introducerPhone", 40);
    if (!introducerName) return { error: "Write the name of the friend who introduced them." };
  }

  const base = baseOf(contactMethod);
  const sourceKind: Origin["sourceKind"] =
    base === "WEBSITE" || base === "PHONE" || base === "WHATSAPP" || base === "EMAIL" || base === "AGENT"
      ? base
      : base === "SOCIAL_MESSAGE"
        ? "SOCIAL_MEDIA"
        : "OTHER";
  const source = sourceKind === "OTHER" ? (contactOther ?? (await englishWord("leadContact", contactMethod))) : sourceKind.toLowerCase();

  return {
    origin: {
      contactMethod,
      contactOther,
      foundUs,
      foundUsOther,
      agentId,
      introducerClientId,
      introducerName,
      introducerPhone,
      webSource,
      webCampaign,
      webAd,
      sourceKind,
      source,
    },
  };
}

export type Interest = {
  rows: { projectId: string; unitId: string | null }[];
  /* The same in words, for the older fields that lists and emails still read. */
  projectId: string | null;
  projectName: string | null;
  unitCode: string | null;
  budget: string | null;
  purpose: string | null;
};

/** The developments and apartments ticked, the budget and the purpose. Only real ones are kept. */
export async function readInterest(formData: FormData): Promise<Interest> {
  const askedProjects = [...new Set(formData.getAll("projects").map(String).filter(Boolean))].slice(0, 20);
  const askedUnits = [...new Set(formData.getAll("units").map(String).filter(Boolean))].slice(0, 60);
  const found = askedProjects.length
    ? await db.select({ id: projects.id, name: projects.name }).from(projects).where(inArray(projects.id, askedProjects))
    : [];
  const ordered = askedProjects.map((id) => found.find((one) => one.id === id)).filter((one): one is { id: string; name: string } => Boolean(one));
  const flats = askedUnits.length && ordered.length
    ? await db
        .select({ id: units.id, code: units.code, projectId: units.projectId })
        .from(units)
        .where(and(inArray(units.id, askedUnits), inArray(units.projectId, ordered.map((one) => one.id))))
    : [];
  const rows: Interest["rows"] = [];
  for (const one of ordered) {
    const theirs = flats.filter((flat) => flat.projectId === one.id).sort((a, b) => a.code.localeCompare(b.code));
    if (theirs.length === 0) rows.push({ projectId: one.id, unitId: null });
    for (const flat of theirs) rows.push({ projectId: one.id, unitId: flat.id });
  }
  const budget = typed(formData, "budget", 120);
  const purpose = typed(formData, "purpose", 120);
  return {
    rows,
    projectId: ordered[0]?.id ?? null,
    projectName: ordered.map((one) => one.name).join(", ").slice(0, 300) || null,
    unitCode:
      flats
        .map((flat) => `${ordered.find((one) => one.id === flat.projectId)?.name ?? ""} ${flat.code}`.trim())
        .join(", ")
        .slice(0, 300) || null,
    budget: budget && (await isAllowed("leadBudget", budget)) ? budget : null,
    purpose: purpose && (await isAllowed("leadPurpose", purpose)) ? purpose : null,
  };
}

/** Writes what a lead asked about, in place of what it asked about before. */
export async function saveInterests(leadId: string, rows: Interest["rows"]): Promise<void> {
  await db.delete(leadInterests).where(eq(leadInterests.leadId, leadId));
  if (rows.length) await db.insert(leadInterests).values(rows.map((row) => ({ leadId, ...row })));
}

/** What a lead asked about, for its page: each development with the apartments in it. */
export async function interestsOf(leadId: string) {
  const rows = await db
    .select({ projectId: projects.id, projectName: projects.name, unitId: units.id, unitCode: units.code, unitStatus: units.status })
    .from(leadInterests)
    .innerJoin(projects, eq(projects.id, leadInterests.projectId))
    .leftJoin(units, eq(units.id, leadInterests.unitId))
    .where(eq(leadInterests.leadId, leadId))
    .orderBy(asc(leadInterests.createdAt), asc(projects.name), asc(units.code))
    .catch(() => []);
  const out: { id: string; name: string; units: { id: string; code: string; status: string }[] }[] = [];
  for (const row of rows) {
    let one = out.find((x) => x.id === row.projectId);
    if (!one) {
      one = { id: row.projectId, name: row.projectName, units: [] };
      out.push(one);
    }
    if (row.unitId && row.unitCode) one.units.push({ id: row.unitId, code: row.unitCode, status: row.unitStatus ?? "" });
  }
  return out;
}

/** Every development with every apartment in it, whatever its status, for the picker in the CRM. */
export async function developmentsWithUnits() {
  const [buildings, flats] = await Promise.all([
    db.select({ id: projects.id, name: projects.name }).from(projects).orderBy(asc(projects.name)),
    db.select({ id: units.id, projectId: units.projectId, code: units.code, status: units.status }).from(units).orderBy(asc(units.code)),
  ]);
  return buildings.map((one) => ({
    id: one.id,
    name: one.name,
    units: flats.filter((flat) => flat.projectId === one.id).map((flat) => ({ id: flat.id, code: flat.code, status: flat.status })),
  }));
}

/** The agents and clients who can be named as having introduced a lead, with how to reach them. */
export async function introducerChoices() {
  const [theAgents, theClients] = await Promise.all([
    db
      .select({ id: agents.id, name: agents.name, phone: agents.phone, email: agents.email })
      .from(agents)
      .where(eq(agents.isActive, true))
      .orderBy(asc(agents.name)),
    db
      .select({ id: clients.id, firstName: clients.firstName, lastName: clients.lastName, phone: clients.phone, email: clients.email })
      .from(clients)
      .where(isNull(clients.deletedAt))
      .orderBy(asc(clients.firstName), asc(clients.lastName)),
  ]);
  return {
    agents: theAgents.map((one) => ({ id: one.id, name: one.name, phone: one.phone ?? "", email: one.email ?? "" })),
    clients: theClients.map((one) => ({
      id: one.id,
      name: `${one.firstName ?? ""} ${one.lastName ?? ""}`.trim() || "?",
      phone: one.phone ?? "",
      email: one.email ?? "",
    })),
  };
}

/**
 * The stages that move by themselves.
 *
 * An appointment made with a lead, at the office or the building, is a viewing
 * booked; once it is marked done, a viewing done. Only a lead still on its way
 * moves: one already lost, not qualified or further along is left alone. Each
 * move is written in the lead's history, and the first one counts as the first
 * contact when nobody had moved the lead yet.
 */
const VIEWING_TYPES = ["OFFICE", "BUILDING", "OTHER"];
const MOVABLE = ["NEW", "CONTACTED", "NO_RESPONSE", "ACTIVE", "ON_HOLD"];

export async function moveViewingStages(): Promise<void> {
  try {
    for (const [to, wanted, from] of [
      ["VIEWING_DONE", ["DONE"], [...MOVABLE, "VIEWING_BOOKED"]],
      ["VIEWING_BOOKED", ["PLANNED"], MOVABLE],
    ] as const) {
      const moved = await db.execute(sql`
        with due as (
          select l.id, l.status::text as was
          from leads l
          where l.deleted_at is null and l.client_id is null
            and l.status::text in ${sql.raw(`(${from.map((one) => `'${one}'`).join(",")})`)}
            and exists (
              select 1 from appointments a
              where a.lead_id = l.id
                and a.status::text in ${sql.raw(`(${wanted.map((one) => `'${one}'`).join(",")})`)}
                and a.type::text in ${sql.raw(`(${VIEWING_TYPES.map((one) => `'${one}'`).join(",")})`)}
            )
        )
        update leads set status = ${sql.raw(`'${to}'::lead_status`)}, status_choice = null, updated_at = now(),
          first_contact_at = coalesce(leads.first_contact_at, now())
        from due where leads.id = due.id
        returning leads.id, due.was
      `);
      const rows = (Array.isArray(moved) ? moved : (moved as { rows: unknown[] }).rows) as { id: string; was: string }[];
      if (rows.length) {
        await db.insert(auditLogs).values(
          rows.map((row) => ({
            action: "lead.status.auto",
            entity: "lead",
            entityId: row.id,
            detail: `${row.was} to ${to}`,
            userEmail: "the CRM, from the appointment",
          })),
        );
      }
    }
  } catch {
    /* Before the update has run, nothing moves. */
  }
}

/**
 * How far a lead that became a client has gone, from the client's own
 * apartments: Sale once one is sold or handed over, Reservation once one is
 * reserved. Null while the client holds nothing yet.
 */
export async function clientStages(clientIds: string[]): Promise<Map<string, "RESERVATION" | "SALE">> {
  const out = new Map<string, "RESERVATION" | "SALE">();
  if (clientIds.length === 0) return out;
  const rows = await db
    .select({ clientId: units.clientId, status: units.status })
    .from(units)
    .where(and(inArray(units.clientId, clientIds), inArray(units.status, ["RESERVED", "SOLD", "DELIVERED"])));
  for (const row of rows) {
    if (!row.clientId) continue;
    const stage = row.status === "RESERVED" ? "RESERVATION" : "SALE";
    if (stage === "SALE" || !out.has(row.clientId)) out.set(row.clientId, stage);
  }
  return out;
}

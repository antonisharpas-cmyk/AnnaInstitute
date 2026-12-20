import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { and, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { db } from "@/db";
import { appointments, leadInterests, leads, projects } from "@/db/schema";
import { baseOf, englishWord, labelKey } from "@/lib/choices";
import { dictionaries } from "@/i18n/dictionaries";
import { clientStages } from "@/lib/leadOrigin";
import { STOP_STATUSES } from "@/lib/leadOriginRules";
import type { Range } from "@/lib/reports";

/*
 * Which channels bring buyers, and which only bring enquiries.
 *
 * Every lead that arrived in the period, counted by where they found us, how
 * they contacted us, the website's source and campaign, the development and
 * the stage: how many leads, how many came to a viewing, how many reserved and
 * how many bought. A lead that became a client is followed to the client's own
 * apartments, so a sale six months later still counts for the channel that
 * brought it. And why the leads that stopped, stopped.
 *
 * Numbers only. The PDF goes to the marketing team outside the CRM, so it
 * carries no name, telephone or email.
 */

export type ChannelRow = { key: string; label: string; leads: number; viewings: number; reservations: number; sales: number };
export type LeadReport = {
  totals: { leads: number; contacted: number; medianFirstContactMinutes: number | null; viewings: number; reservations: number; sales: number; stopped: number };
  byFoundUs: ChannelRow[];
  byContact: ChannelRow[];
  byWebSource: ChannelRow[];
  byCampaign: ChannelRow[];
  byDevelopment: ChannelRow[];
  byStage: { key: string; label: string; leads: number }[];
  stopReasons: { key: string; label: string; leads: number }[];
};

type Word = (list: "leadContact" | "leadFoundUs" | "leadWebSource" | "leadStopReason" | "leadStatus" | "leadSource", code: string) => Promise<string>;

/** The report for a period, in words from the given reader: the office's language on screen, English in the PDF. */
export async function leadReport(range: Range, word: Word, notGiven: string): Promise<LeadReport> {
  const rows = await db
    .select({
      id: leads.id,
      status: leads.status,
      statusChoice: leads.statusChoice,
      contactMethod: leads.contactMethod,
      sourceKind: leads.sourceKind,
      foundUs: leads.foundUs,
      webSource: leads.webSource,
      webCampaign: leads.webCampaign,
      utmCampaign: leads.utmCampaign,
      clientId: leads.clientId,
      stopReason: leads.stopReason,
      createdAt: leads.createdAt,
      firstContactAt: leads.firstContactAt,
    })
    .from(leads)
    .where(and(isNull(leads.deletedAt), gte(leads.createdAt, range.from), lte(leads.createdAt, range.to)));
  const ids = rows.map((one) => one.id);

  /* Who came to a viewing: an appointment at the office or the building marked done. */
  const viewed = new Set(
    ids.length
      ? (
          await db
            .selectDistinct({ id: appointments.leadId })
            .from(appointments)
            .where(and(inArray(appointments.leadId, ids), sql`${appointments.status} = 'DONE'`, sql`${appointments.type} in ('OFFICE','BUILDING','OTHER')`))
        ).map((one) => one.id as string)
      : [],
  );
  const stages = await clientStages(rows.map((one) => one.clientId).filter((one): one is string => Boolean(one)));
  const interests = ids.length
    ? await db
        .selectDistinct({ leadId: leadInterests.leadId, projectId: projects.id, name: projects.name })
        .from(leadInterests)
        .innerJoin(projects, sql`${projects.id} = ${leadInterests.projectId}`)
        .where(inArray(leadInterests.leadId, ids))
    : [];

  /* How far each lead went: a client by their apartments, a lead by its stage, a viewing by its appointments too. */
  const reached = new Map<string, { viewing: boolean; reservation: boolean; sale: boolean }>();
  for (const one of rows) {
    const status = one.status as string;
    const own = one.clientId ? stages.get(one.clientId) : undefined;
    const sale = own === "SALE" || status === "SALE";
    const reservation = sale || own === "RESERVATION" || status === "RESERVATION";
    const viewing = reservation || viewed.has(one.id) || status === "VIEWING_DONE";
    reached.set(one.id, { viewing, reservation, sale });
  }

  const group = async (keyOf: (row: (typeof rows)[number]) => string[], labelOf: (key: string) => Promise<string>, only?: (row: (typeof rows)[number]) => boolean) => {
    const out = new Map<string, ChannelRow>();
    for (const row of rows) {
      if (only && !only(row)) continue;
      const r = reached.get(row.id)!;
      for (const key of keyOf(row)) {
        const line = out.get(key) ?? { key, label: "", leads: 0, viewings: 0, reservations: 0, sales: 0 };
        line.leads += 1;
        if (r.viewing) line.viewings += 1;
        if (r.reservation) line.reservations += 1;
        if (r.sale) line.sales += 1;
        out.set(key, line);
      }
    }
    const lines = [...out.values()];
    for (const line of lines) line.label = line.key === "" ? notGiven : await labelOf(line.key);
    return lines.sort((a, b) => b.sales - a.sales || b.reservations - a.reservations || b.leads - a.leads || a.label.localeCompare(b.label));
  };

  const byFoundUs = await group((row) => [row.foundUs ?? ""], (key) => word("leadFoundUs", key));
  /* Older leads, written before the two questions, count under the Came from they were given. */
  const byContact = await group(
    (row) => [row.contactMethod ? `c:${row.contactMethod}` : `s:${row.sourceKind}`],
    async (key) => (key.startsWith("c:") ? word("leadContact", key.slice(2)) : `${await word("leadSource", key.slice(2))} *`),
  );
  const byWebSource = await group((row) => [row.webSource ?? ""], (key) => word("leadWebSource", key), (row) => (row.contactMethod ? baseOf(row.contactMethod) === "WEBSITE" : row.sourceKind === "WEBSITE"));
  const byCampaign = await group((row) => [(row.webCampaign || row.utmCampaign || "").trim()], async (key) => key, (row) => Boolean((row.webCampaign || row.utmCampaign || "").trim()));
  const names = new Map(interests.map((one) => [one.projectId, one.name]));
  const byDevelopment = await group(
    (row) => {
      const mine = interests.filter((one) => one.leadId === row.id).map((one) => one.projectId);
      return mine.length ? [...new Set(mine)] : [""];
    },
    async (key) => names.get(key) ?? key,
  );

  const stageCount = new Map<string, number>();
  for (const row of rows) {
    const code = row.statusChoice && baseOf(row.statusChoice) === row.status ? row.statusChoice : (row.status as string);
    stageCount.set(code, (stageCount.get(code) ?? 0) + 1);
  }
  const byStage = await Promise.all([...stageCount.entries()].map(async ([key, n]) => ({ key, label: await word("leadStatus", key), leads: n })));
  byStage.sort((a, b) => b.leads - a.leads);

  const stoppedRows = rows.filter((row) => (STOP_STATUSES as readonly string[]).includes(row.status as string));
  const reasonCount = new Map<string, number>();
  for (const row of stoppedRows) reasonCount.set(row.stopReason ?? "", (reasonCount.get(row.stopReason ?? "") ?? 0) + 1);
  const stopReasons = await Promise.all(
    [...reasonCount.entries()].map(async ([key, n]) => ({ key, label: key ? await word("leadStopReason", key) : notGiven, leads: n })),
  );
  stopReasons.sort((a, b) => b.leads - a.leads);

  const waits = rows
    .filter((row) => row.firstContactAt)
    .map((row) => Math.max(0, (row.firstContactAt!.getTime() - row.createdAt.getTime()) / 60000))
    .sort((a, b) => a - b);
  const median = waits.length ? waits[Math.floor((waits.length - 1) / 2)] : null;
  const all = [...reached.values()];

  return {
    totals: {
      leads: rows.length,
      contacted: waits.length,
      medianFirstContactMinutes: median === null ? null : Math.round(median),
      viewings: all.filter((one) => one.viewing).length,
      reservations: all.filter((one) => one.reservation).length,
      sales: all.filter((one) => one.sale).length,
      stopped: stoppedRows.length,
    },
    byFoundUs,
    byContact,
    byWebSource,
    byCampaign,
    byDevelopment,
    byStage,
    stopReasons,
  };
}

/** The office's words for a code, in English, for the PDF; an older code the list no longer holds reads as it always did. */
export const englishWords: Word = async (list, code) => {
  const said = await englishWord(list, code);
  if (said !== code.replace(/_/g, " ").toLowerCase()) return said;
  return (dictionaries.en as Record<string, string>)[labelKey(list, code)] ?? said;
};

/** "3 days 2 h", "2 h 15 min", "40 min", in English for the PDF. */
export function minutesInWords(minutes: number): string {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return `${days} days${hours ? ` ${hours} h` : ""}`;
  if (hours > 0) return `${hours} h${mins ? ` ${mins} min` : ""}`;
  return `${mins} min`;
}

const W = 595.28;
const H = 841.89;
const L = 44;
const R = W - 44;
const TEAL = rgb(0x3d / 255, 0x83 / 255, 0x97 / 255);
const TEAL_SOFT = rgb(0xe8 / 255, 0xf3 / 255, 0xf6 / 255);
const GRAPHITE = rgb(0x4d / 255, 0x4d / 255, 0x4f / 255);
const QUIET = rgb(0.45, 0.47, 0.5);
const LINE = rgb(0.86, 0.88, 0.9);
const STRIPE = rgb(0.975, 0.98, 0.985);
const WHITE = rgb(1, 1, 1);

const day = (d: Date) => `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "0%");

type Col = { title: string; width: number; align?: "left" | "right" | "center" };

/** The report as a PDF, in English, numbers only. */
export async function leadReportPdf(report: LeadReport, range: Range, companyName: string): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const shipped = (...parts: string[]) => path.join(process.cwd(), ...parts);
  const [plain, bold] = await Promise.all([
    pdf.embedFont(await readFile(shipped("assets", "fonts", "DejaVuSans.ttf")), { subset: true }),
    pdf.embedFont(await readFile(shipped("assets", "fonts", "DejaVuSans-Bold.ttf")), { subset: true }),
  ]);
  pdf.setTitle(`Leads report ${day(range.from)} to ${day(range.to)}`);
  pdf.setAuthor(companyName);

  let page: PDFPage = pdf.addPage([W, H]);
  let y = H - 52;
  const fresh = () => {
    page = pdf.addPage([W, H]);
    y = H - 52;
  };
  const room = (needed: number) => {
    if (y - needed < 56) fresh();
  };
  const text = (value: string, x: number, at: number, size: number, font: PDFFont = plain, color: RGB = GRAPHITE) =>
    page.drawText(value || " ", { x, y: at, size, font, color });
  const width = (value: string, size: number, font: PDFFont = plain) => font.widthOfTextAtSize(value || " ", size);
  const wrap = (value: string, size: number, max: number, font: PDFFont = plain) => {
    const words = (value || "").split(/\s+/).filter(Boolean);
    const out: string[] = [];
    let line = "";
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (width(next, size, font) <= max) line = next;
      else {
        if (line) out.push(line);
        line = w;
      }
    }
    if (line) out.push(line);
    return out.length ? out : [""];
  };
  const heading = (value: string, note?: string) => {
    room(110);
    y -= 14;
    text(value, L, y, 13, bold, TEAL);
    y -= 14;
    if (note) {
      for (const line of wrap(note, 8.5, R - L)) {
        text(line, L, y, 8.5, plain, QUIET);
        y -= 11;
      }
    }
    y -= 4;
  };
  const table = (cols: Col[], rows: { text: string; bold?: boolean }[][], foot?: { text: string; bold?: boolean }[]) => {
    const total = cols.reduce((a, c) => a + c.width, 0);
    const scale = (R - L) / total;
    const xs: number[] = [];
    let x = L;
    for (const c of cols) {
      xs.push(x);
      x += c.width * scale;
    }
    const at = (i: number, value: string, size: number, font: PDFFont) => {
      const c = cols[i];
      const w = width(value, size, font);
      return c.align === "right" ? xs[i] + c.width * scale - 6 - w : c.align === "center" ? xs[i] + (c.width * scale - w) / 2 : xs[i] + 6;
    };
    const drawHead = () => {
      const lines = cols.map((c) => wrap(c.title, 8, c.width * scale - 10, bold));
      const h = Math.max(...lines.map((l) => l.length)) * 10 + 12;
      page.drawRectangle({ x: L, y: y - h, width: R - L, height: h, color: TEAL });
      cols.forEach((_c, i) => lines[i].forEach((line, n) => text(line, at(i, line, 8, bold), y - 14 - n * 10, 8, bold, WHITE)));
      y -= h;
    };
    room(60);
    drawHead();
    const drawRow = (cells: { text: string; bold?: boolean }[], fill: RGB | null) => {
      const lines = cells.map((cell, i) => wrap(cell.text, 8.5, cols[i].width * scale - 10, cell.bold ? bold : plain));
      const h = Math.max(...lines.map((l) => l.length)) * 11 + 9;
      if (y - h < 56) {
        fresh();
        drawHead();
      }
      if (fill) page.drawRectangle({ x: L, y: y - h, width: R - L, height: h, color: fill });
      cells.forEach((cell, i) => {
        const font = cell.bold ? bold : plain;
        lines[i].forEach((line, n) => text(line, at(i, line, 8.5, font), y - 12 - n * 11, 8.5, font));
      });
      page.drawLine({ start: { x: L, y: y - h }, end: { x: R, y: y - h }, thickness: 0.4, color: LINE });
      y -= h;
    };
    rows.forEach((cells, i) => drawRow(cells, i % 2 ? STRIPE : null));
    if (foot) drawRow(foot, TEAL_SOFT);
    y -= 8;
  };

  /* The head. */
  text("LEADS REPORT", L, y, 19, bold, TEAL);
  y -= 18;
  text(companyName.toUpperCase(), L, y, 11.5, bold, GRAPHITE);
  y -= 15;
  text(`Leads that arrived from ${day(range.from)} to ${day(range.to)}  |  Made on ${day(new Date())}`, L, y, 9.5, plain, QUIET);
  y -= 12;
  page.drawLine({ start: { x: L, y }, end: { x: R, y }, thickness: 1, color: TEAL });
  y -= 18;

  const t = report.totals;
  table(
    [
      { title: "Leads", width: 1, align: "center" },
      { title: "Contacted", width: 1, align: "center" },
      { title: "Typical time to first contact", width: 1.3, align: "center" },
      { title: "Viewings", width: 1, align: "center" },
      { title: "Reservations", width: 1, align: "center" },
      { title: "Sales", width: 1, align: "center" },
      { title: "Stopped", width: 1, align: "center" },
    ],
    [
      [
        { text: String(t.leads), bold: true },
        { text: `${t.contacted} (${pct(t.contacted, t.leads)})` },
        { text: t.medianFirstContactMinutes === null ? "n/a" : minutesInWords(t.medianFirstContactMinutes) },
        { text: `${t.viewings} (${pct(t.viewings, t.leads)})` },
        { text: `${t.reservations} (${pct(t.reservations, t.leads)})` },
        { text: `${t.sales} (${pct(t.sales, t.leads)})`, bold: true },
        { text: String(t.stopped) },
      ],
    ],
  );

  const channel = (title: string, first: string, rows: ChannelRow[], note?: string) => {
    if (rows.length === 0) return;
    heading(title, note);
    const sum = (k: "leads" | "viewings" | "reservations" | "sales") => rows.reduce((a, r) => a + r[k], 0);
    table(
      [
        { title: first, width: 2.6 },
        { title: "Leads", width: 0.8, align: "right" },
        { title: "Viewings", width: 0.9, align: "right" },
        { title: "Reservations", width: 1, align: "right" },
        { title: "Sales", width: 0.8, align: "right" },
        { title: "Lead to sale", width: 0.9, align: "right" },
      ],
      rows.map((r) => [
        { text: r.label },
        { text: String(r.leads) },
        { text: String(r.viewings) },
        { text: String(r.reservations) },
        { text: String(r.sales), bold: r.sales > 0 },
        { text: pct(r.sales, r.leads) },
      ]),
      [
        { text: "Total", bold: true },
        { text: String(sum("leads")), bold: true },
        { text: String(sum("viewings")), bold: true },
        { text: String(sum("reservations")), bold: true },
        { text: String(sum("sales")), bold: true },
        { text: pct(sum("sales"), sum("leads")), bold: true },
      ],
    );
  };

  channel("Where they found us", "Channel", report.byFoundUs);
  channel("How they contacted us", "Way of contact", report.byContact, report.byContact.some((r) => r.label.endsWith(" *")) ? "* An older lead, recorded before the two questions were asked." : undefined);
  channel("Website leads by source", "Source", report.byWebSource);
  channel("By campaign", "Campaign", report.byCampaign);
  channel("By development", "Development", report.byDevelopment, "A lead asking about two developments counts for each.");

  if (report.byStage.length) {
    heading("Where the leads stand now");
    table(
      [
        { title: "Stage", width: 3 },
        { title: "Leads", width: 1, align: "right" },
        { title: "Share", width: 1, align: "right" },
      ],
      report.byStage.map((r) => [{ text: r.label }, { text: String(r.leads) }, { text: pct(r.leads, t.leads) }]),
    );
  }
  if (report.stopReasons.length) {
    heading("Why leads stopped", "No answer, Not qualified and Lost, by the reason given.");
    table(
      [
        { title: "Reason", width: 3 },
        { title: "Leads", width: 1, align: "right" },
        { title: "Share", width: 1, align: "right" },
      ],
      report.stopReasons.map((r) => [{ text: r.label }, { text: String(r.leads) }, { text: pct(r.leads, t.stopped) }]),
    );
  }

  /* Page numbers at the foot of every page. */
  const pages = pdf.getPages();
  pages.forEach((one, i) => {
    const label = `${companyName}  |  Leads report  |  Page ${i + 1} of ${pages.length}`;
    one.drawText(label, { x: L, y: 30, size: 7.5, font: plain, color: QUIET });
  });
  return Buffer.from(await pdf.save());
}

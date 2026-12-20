import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { rangeFrom } from "@/lib/reports";
import { englishWords, leadReport, leadReportPdf } from "@/lib/leadReport";
import { moveViewingStages } from "@/lib/leadOrigin";
import { readSetting } from "@/lib/settings";
import { recordAudit } from "@/lib/audit";

/**
 * The leads report as a PDF, for the period chosen on the page, to send to the
 * marketing team. Numbers only: no names, telephones or emails.
 *
 *   GET ?period=lastMonth   or   ?from=2026-11-01&to=2026-11-30
 */
export const dynamic = "force-dynamic";

const day = (d: Date) => d.toISOString().slice(0, 10);

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user || user.role !== "ADMIN") return new NextResponse("Not allowed", { status: 403 });
  const url = new URL(request.url);
  const { range } = rangeFrom({
    period: url.searchParams.get("period") ?? undefined,
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
  });
  await moveViewingStages();
  const report = await leadReport(range, englishWords, "Not given");
  const pdf = await leadReportPdf(report, range, (await readSetting("company.name")) || "One Eleven");
  await recordAudit({ action: "report.leads.pdf", entity: "report", detail: `${day(range.from)} to ${day(range.to)}`, userId: user.id, userEmail: user.email });
  const name = `Leads report ${day(range.from)} to ${day(range.to)}.pdf`;
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${url.searchParams.get("download") === "1" ? "attachment" : "inline"}; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}

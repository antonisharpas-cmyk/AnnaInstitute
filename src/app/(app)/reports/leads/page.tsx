import { getTranslator, type MessageKey } from "@/i18n";
import { leadFunnel, leadsByMonth, monthLabel, rangeFrom } from "@/lib/reports";
import { BackLink, Card, PageHeader } from "@/components/ui";
import { Breakdown, Figure, Funnel, LineSeries, SERIES } from "@/components/charts";
import PeriodPicker from "@/components/PeriodPicker";
import { periodLabels, periodQuery } from "../labels";
import { labelKey, type ListKey } from "@/lib/choices/lists";
import { leadReport, type ChannelRow } from "@/lib/leadReport";
import { moveViewingStages } from "@/lib/leadOrigin";

/** One channel table: leads, viewings, reservations and sales, and how many leads became a sale. */
function ChannelTable({ rows, first, t }: { rows: ChannelRow[]; first: string; t: (key: MessageKey) => string }) {
  if (rows.length === 0) return <p className="text-sm text-brand-graphite/60">{t("reports.noData")}</p>;
  const sum = (k: "leads" | "viewings" | "reservations" | "sales") => rows.reduce((a, r) => a + r[k], 0);
  const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "0%");
  return (
    <div className="overflow-x-auto">
      <table className="data" data-nosort="true">
        <thead>
          <tr>
            <th>{first}</th>
            <th className="text-right">{t("reports.leadsCol")}</th>
            <th className="text-right">{t("reports.viewingsCol")}</th>
            <th className="text-right">{t("reports.reservationsCol")}</th>
            <th className="text-right">{t("reports.salesCol")}</th>
            <th className="text-right">{t("reports.leadToSale")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.label}</td>
              <td className="text-right">{r.leads}</td>
              <td className="text-right">{r.viewings}</td>
              <td className="text-right">{r.reservations}</td>
              <td className="text-right font-semibold">{r.sales}</td>
              <td className="text-right">{pct(r.sales, r.leads)}</td>
            </tr>
          ))}
          <tr className="font-semibold">
            <td>{t("reports.total")}</td>
            <td className="text-right">{sum("leads")}</td>
            <td className="text-right">{sum("viewings")}</td>
            <td className="text-right">{sum("reservations")}</td>
            <td className="text-right">{sum("sales")}</td>
            <td className="text-right">{pct(sum("sales"), sum("leads"))}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export default async function LeadsReportPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; from?: string; to?: string }>;
}) {
  const params = await searchParams;
  const { locale, t } = await getTranslator();
  const { range, period } = rangeFrom(params);
  await moveViewingStages();

  /* The office's own words for every code, from the Builder lists. */
  const word = async (list: ListKey, code: string) => t(labelKey(list, code) as MessageKey);
  const [monthly, funnel, report] = await Promise.all([
    leadsByMonth(range),
    leadFunnel(range),
    leadReport(range, word, t("reports.notGiven")),
  ]);
  const minutes = (value: number) => {
    const days = Math.floor(value / 1440);
    const hours = Math.floor((value % 1440) / 60);
    const mins = value % 60;
    if (days > 0) return `${days} ${t("leads.took.days")}${hours ? ` ${hours} ${t("leads.took.hours")}` : ""}`;
    if (hours > 0) return `${hours} ${t("leads.took.hours")}${mins ? ` ${mins} ${t("leads.took.minutes")}` : ""}`;
    return `${mins} ${t("leads.took.minutes")}`;
  };

  const query = periodQuery(params);
  const rate = funnel.arrived > 0 ? Math.round((funnel.converted / funnel.arrived) * 100) : 0;
  const buying = funnel.arrived > 0 ? Math.round((funnel.bought / funnel.arrived) * 100) : 0;

  return (
    <>
      <BackLink
        href="/reports"
        label={`${t("common.backTo")} ${t("reports.title").toLowerCase()}`}
      />
      <PageHeader title={t("reports.leadsReport")} subtitle={t("reports.leadsNote")} />

      <PeriodPicker
        basePath="/reports/leads"
        period={period}
        from={params.from}
        to={params.to}
        labels={periodLabels(t)}
        exportHref={`/reports/export?report=leads${query ? `&${query}` : ""}`}
        presetsFirst={[
          { key: "lastMonth", label: t("reports.lastMonth") },
          { key: "month", label: t("reports.thisMonth") },
        ]}
      />

      {/* The same report as a PDF, numbers only, to send to the marketing team. */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <a
          href={`/api/reports/leads?download=1${query ? `&${query}` : ""}`}
          className="btn btn-primary"
          data-leads-pdf
        >
          {t("reports.downloadPdf")}
        </a>
        <span className="text-xs text-brand-graphite/60">{t("reports.leadsPdfNote")}</span>
      </div>

      {/* Leads, contacted, viewings, reservations and sales for the period. */}
      <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6" data-lead-totals>
        <Figure label={t("reports.leadsCol")} value={String(report.totals.leads)} />
        <Figure
          label={t("reports.contactedCol")}
          value={String(report.totals.contacted)}
          hint={report.totals.medianFirstContactMinutes === null ? undefined : `${t("reports.typicalFirstContact")} ${minutes(report.totals.medianFirstContactMinutes)}`}
        />
        <Figure label={t("reports.viewingsCol")} value={String(report.totals.viewings)} />
        <Figure label={t("reports.reservationsCol")} value={String(report.totals.reservations)} />
        <Figure label={t("reports.salesCol")} value={String(report.totals.sales)} />
        <Figure label={t("reports.stoppedCol")} value={String(report.totals.stopped)} />
      </div>

      {/* Each channel on its own, full width, so the six columns read without squeezing. */}
      <div className="mb-4 space-y-4">
        <Card title={t("leads.whereFound")}>
          <ChannelTable rows={report.byFoundUs} first={t("reports.channel")} t={t} />
        </Card>
        <Card title={t("leads.howContacted")}>
          <ChannelTable rows={report.byContact} first={t("reports.wayOfContact")} t={t} />
          {report.byContact.some((r) => r.label.endsWith(" *")) ? (
            <p className="mt-2 text-xs text-brand-graphite/60">{t("reports.olderLeadNote")}</p>
          ) : null}
        </Card>
        <Card title={t("reports.webLeadsBySource")}>
          <ChannelTable rows={report.byWebSource} first={t("leads.webSource")} t={t} />
        </Card>
        <Card title={t("reports.byCampaign")}>
          <ChannelTable rows={report.byCampaign} first={t("leads.webCampaign")} t={t} />
        </Card>
        <Card title={t("reports.byDevelopmentTitle")}>
          <ChannelTable rows={report.byDevelopment} first={t("leads.project")} t={t} />
          <p className="mt-2 text-xs text-brand-graphite/60">{t("reports.twoDevelopmentsNote")}</p>
        </Card>
      </div>
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card title={t("reports.byStage")}>
          <Breakdown
            empty={t("reports.noData")}
            rows={report.byStage.map((row) => ({ label: row.label, value: row.leads, display: String(row.leads) }))}
          />
        </Card>
        <Card title={t("reports.whyStopped")}>
          <Breakdown
            empty={t("reports.noData")}
            rows={report.stopReasons.map((row) => ({ label: row.label, value: row.leads, display: String(row.leads) }))}
          />
        </Card>
      </div>

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Figure label={t("reports.funnel.arrived")} value={String(funnel.arrived)} />
        <Figure label={t("reports.funnel.converted")} value={String(funnel.converted)} />
        <Figure label={t("reports.conversion")} value={`${rate}%`} />
        <Figure
          label={t("reports.funnel.bought")}
          value={String(funnel.bought)}
          hint={`${buying}% ${t("reports.funnel.arrived").toLowerCase()}`}
        />
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Card title={t("reports.leadsMonthly")}>
          <LineSeries
            empty={t("reports.noData")}
            labels={monthly.map((row) => monthLabel(row.month, locale))}
            series={[
              {
                label: t("reports.arrived"),
                colour: SERIES.primary,
                values: monthly.map((row) => row.arrived),
                format: (v) => String(Math.round(v)),
              },
              {
                label: t("reports.converted"),
                colour: SERIES.secondary,
                values: monthly.map((row) => row.converted),
                format: (v) => String(Math.round(v)),
              },
            ]}
          />
        </Card>

        <Card title={t("reports.funnel")}>
          <Funnel
            steps={[
              { label: t("reports.funnel.arrived"), value: funnel.arrived },
              { label: t("reports.funnel.answered"), value: funnel.answered },
              { label: t("reports.funnel.qualified"), value: funnel.qualified },
              { label: t("reports.funnel.converted"), value: funnel.converted },
              { label: t("reports.funnel.bought"), value: funnel.bought },
            ]}
          />
        </Card>
      </div>

    </>
  );
}

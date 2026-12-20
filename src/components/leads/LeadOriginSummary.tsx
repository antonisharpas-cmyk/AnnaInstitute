import Link from "next/link";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agents, clients, leads } from "@/db/schema";
import type { MessageKey } from "@/i18n";
import { shownCode } from "@/lib/choices";

/*
 * Where a client came from, read from the lead they were: how they contacted
 * us, where they found us, who introduced them, the website's source, campaign
 * and ad. Read from the lead itself rather than copied, so there is one record,
 * and a sale can always be traced back to the channel that brought it.
 */
export default async function LeadOriginSummary({
  lead,
  t,
}: {
  lead: typeof leads.$inferSelect;
  t: (key: MessageKey) => string;
}) {
  const [agent] = lead.agentId ? await db.select({ id: agents.id, name: agents.name }).from(agents).where(eq(agents.id, lead.agentId)).limit(1) : [];
  const [byClient] = lead.introducerClientId
    ? await db.select({ id: clients.id, firstName: clients.firstName, lastName: clients.lastName }).from(clients).where(eq(clients.id, lead.introducerClientId)).limit(1)
    : [];
  const rows: { label: string; value: React.ReactNode }[] = [
    {
      label: t("leads.howContacted"),
      value: lead.contactMethod
        ? `${t(`leads.contactBy.${lead.contactMethod}` as MessageKey)}${lead.contactOther ? ` . ${lead.contactOther}` : ""}`
        : `${t(`leads.source.${shownCode(lead.sourceKind, lead.sourceChoice)}` as MessageKey)}${lead.sourceKind === "OTHER" && lead.source ? ` . ${lead.source}` : ""}`,
    },
    {
      label: t("leads.whereFound"),
      value: lead.foundUs ? `${t(`leads.foundUsBy.${lead.foundUs}` as MessageKey)}${lead.foundUsOther ? ` . ${lead.foundUsOther}` : ""}` : t("leads.notAsked"),
    },
  ];
  if (byClient || lead.introducerName || agent) {
    rows.push({
      label: t("leads.introducedBy"),
      value: byClient ? (
        <Link href={`/clients/${byClient.id}`} className="hover:underline">
          {[byClient.firstName, byClient.lastName].filter(Boolean).join(" ")}
        </Link>
      ) : lead.introducerName ? (
        `${lead.introducerName}${lead.introducerPhone ? ` . ${lead.introducerPhone}` : ""}`
      ) : agent ? (
        <Link href={`/agents/${agent.id}`} className="hover:underline">
          {agent.name}
        </Link>
      ) : null,
    });
  }
  if (lead.webSource) rows.push({ label: t("leads.webSource"), value: t(`leads.webSourceOf.${lead.webSource}` as MessageKey) });
  if (lead.webCampaign) rows.push({ label: t("leads.webCampaign"), value: lead.webCampaign });
  if (lead.webAd) rows.push({ label: t("leads.webAd"), value: lead.webAd });

  return (
    <dl className="mb-3 grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-3 gap-y-1 text-sm" data-lead-origin-summary>
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-xs uppercase tracking-wide text-brand-graphite/60">{row.label}</dt>
          <dd className="min-w-0 break-words">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

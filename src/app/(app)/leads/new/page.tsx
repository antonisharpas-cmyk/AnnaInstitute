import { getTranslator } from "@/i18n";
import { BackLink, Card, PageHeader } from "@/components/ui";
import { whoCanGo } from "@/lib/team";
import { interestWords, leadFormData, originLabels } from "@/lib/leadFormData";
import LeadForm from "../LeadForm";
import { createLead } from "../actions";

export default async function NewLeadPage() {
  const { t } = await getTranslator();

  /* The lists, the agents and clients who can introduce a lead, the developments with their apartments, the office. */
  const [data, team] = await Promise.all([leadFormData(t), whoCanGo()]);

  return (
    <>
      <BackLink href="/leads" label={t("leads.backToLeads")} />
      <PageHeader title={t("leads.newLeadTitle")} subtitle={t("leads.newLeadNote")} />
      <div className="max-w-3xl">
        <Card title={t("leads.theEnquiry")}>
          <LeadForm
            action={createLead}
            cancelHref="/leads"
            team={team}
            origin={{
              contactOptions: data.contact,
              foundUsOptions: data.foundUs,
              webSourceOptions: data.webSource,
              agents: data.agents,
              clients: data.clients,
              labels: originLabels(t),
            }}
            interest={{ developments: data.developments, words: interestWords(t), budgets: data.budget, purposes: data.purpose }}
            labels={{
              firstName: t("common.name"),
              lastName: t("common.surname"),
              email: t("leads.email"),
              phone: t("leads.phone"),
              textBy: t("people.textBy"),
              textNone: t("people.textNone"),
              note: t("leads.note"),
              noteHint: t("leads.noteHint"),
              theyWrote: t("leads.theyWrote"),
              theyWroteHint: t("leads.theyWroteHint"),
              contactNote: t("leads.contactNote"),
              consent: t("leads.consentNow"),
              consentHint: t("leads.consentNowHint"),
              save: t("common.save"),
              cancel: t("common.cancel"),
              assignedTo: t("appointments.assignedTo"),
              nobody: t("appointments.nobody"),
              country: t("clients.country"),
              countryHint: t("leads.countryHint"),
              development: t("leads.developmentAndApartment"),
              budget: t("leads.budget"),
              purpose: t("leads.purpose"),
              choose: t("leads.chooseOne"),
              whereFrom: t("leads.whereFrom"),
              whatAbout: t("leads.whatAbout"),
            }}
          />
        </Card>
      </div>
    </>
  );
}

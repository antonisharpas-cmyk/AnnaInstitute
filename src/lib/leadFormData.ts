import "server-only";
import type { MessageKey } from "@/i18n";
import { optionsFor } from "@/lib/choices";
import { developmentsWithUnits, introducerChoices } from "@/lib/leadOrigin";
import type { OriginLabels } from "@/components/leads/LeadOriginFields";
import type { Development, InterestWords } from "@/app/personal-information/InterestPicker";

type T = (key: MessageKey) => string;

/** Everything the lead forms offer: the lists, the people who can introduce, the developments. */
export async function leadFormData(t: T, current: { contactMethod?: string | null; foundUs?: string | null; webSource?: string | null; budget?: string | null; purpose?: string | null } = {}) {
  const [contact, foundUs, webSource, budget, purpose, people, buildings] = await Promise.all([
    optionsFor("leadContact", t, { current: current.contactMethod }),
    optionsFor("leadFoundUs", t, { current: current.foundUs }),
    optionsFor("leadWebSource", t, { current: current.webSource }),
    optionsFor("leadBudget", t, { current: current.budget }),
    optionsFor("leadPurpose", t, { current: current.purpose }),
    introducerChoices(),
    developmentsWithUnits(),
  ]);
  const developments: Development[] = buildings.map((one) => ({
    id: one.id,
    name: one.name,
    units: one.units.map((unit) => ({
      id: unit.id,
      label: unit.status === "AVAILABLE" ? `${t("leads.apartmentWord")} ${unit.code}` : `${t("leads.apartmentWord")} ${unit.code} (${t(`units.status.${unit.status}` as MessageKey)})`,
    })),
  }));
  return { contact, foundUs, webSource, budget, purpose, agents: people.agents, clients: people.clients, developments };
}

export function originLabels(t: T): OriginLabels {
  return {
    contact: t("leads.howContacted"),
    contactOther: t("leads.contactOther"),
    foundUs: t("leads.whereFound"),
    foundUsOther: t("leads.foundUsOther"),
    choose: t("leads.chooseOne"),
    introducedBy: t("leads.introducedBy"),
    agent: t("leads.chooseAgent"),
    client: t("leads.chooseClient"),
    friendName: t("leads.friendName"),
    friendPhone: t("leads.friendPhone"),
    search: t("leads.searchByName"),
    noMatch: t("common.noMatch"),
    webSource: t("leads.webSource"),
    webCampaign: t("leads.webCampaign"),
    webAd: t("leads.webAd"),
    optional: t("leads.optional"),
    phone: t("leads.phone"),
    email: t("leads.email"),
  };
}

export function interestWords(t: T): InterestWords {
  return {
    any: t("leads.pick.any"),
    many: t("leads.pick.many"),
    done: t("leads.pick.done"),
    noneFree: t("leads.pick.none"),
    anyApartment: t("leads.pick.anyApartment"),
    manyApartments: t("leads.pick.manyApartments"),
    apartmentsOf: t("leads.pick.apartmentsOf"),
  };
}

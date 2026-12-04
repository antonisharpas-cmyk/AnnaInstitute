import { and, desc, eq, inArray, isNotNull, or } from "drizzle-orm";
import { db } from "@/db";
import { appointments, partners } from "@/db/schema";
import { Card, Pill } from "@/components/ui";
import SubmitButton from "@/components/SubmitButton";
import { dayAndTime } from "@/lib/when";
import { partnerName } from "@/lib/parties";
import { apartmentOf, referralsOf, salesOfClient, showroomPeople, SHOWROOMS } from "@/lib/clientExtras";
import type { getTranslator, MessageKey } from "@/i18n";
import { askAboutAc, sendClientToShowroom, setApartmentAc } from "../actions";

type T = Awaited<ReturnType<typeof getTranslator>>["t"];

/**
 * After the sale: air conditioning on each apartment, and the showrooms.
 *
 * Air conditioning is a term of each apartment, so every apartment the client
 * bought has its own line: included in the price or not, and where it is not,
 * what the buyer answered. One button asks them by email, every apartment
 * without it in one letter, and their click writes the answer here.
 *
 * The showrooms, Studio Bagno and Ocriam: a button sends the buyer's details to
 * them, and tells the buyer, and the line says when it last went. Under them,
 * every visit from the client's appointments.
 */
export default async function WishesAndVisits({
  client,
  t,
  locale,
}: {
  client: { id: string; email: string | null };
  t: T;
  locale: string;
}) {
  const [rows, sales, referrals] = await Promise.all([
    db
      .select({ appointment: appointments, partner: partners })
      .from(appointments)
      .leftJoin(partners, eq(partners.id, appointments.partnerId))
      .where(
        and(
          eq(appointments.clientId, client.id),
          or(inArray(appointments.type, [...SHOWROOMS]), isNotNull(appointments.partnerId)),
        ),
      )
      .orderBy(desc(appointments.at)),
    salesOfClient(client.id),
    referralsOf(client.id),
  ]);

  /* Who receives the buyers' details at each showroom, ticked in Partners, for the button. */
  const showroomLabel = (kind: (typeof SHOWROOMS)[number]) => t(`appointments.type.${kind}` as MessageKey);
  const reachable = new Map<string, number>();
  const receivers = new Map<string, string>();
  for (const kind of SHOWROOMS) {
    const people = (await showroomPeople(kind)).filter((one) => one.email?.trim());
    reachable.set(kind, people.length);
    receivers.set(kind, people.map((one) => `${one.name.trim()} (${one.email?.trim()})`).join(", "));
  }

  /*
   * One line a place: the showrooms first, then each partner met. Every
   * appointment there counts: how many times they went and when last, the
   * next one booked, and, when they never went, the last missed or unmarked.
   */
  type Appointment = (typeof rows)[number]["appointment"];
  type Place = { name: string; showroom: (typeof SHOWROOMS)[number] | null; went: number; lastWent: Appointment | null; next: Appointment | null; other: Appointment | null };
  const places = new Map<string, Place>();
  const blank = (name: string, showroom: Place["showroom"] = null): Place => ({ name, showroom, went: 0, lastWent: null, next: null, other: null });
  for (const kind of SHOWROOMS) places.set(kind, blank(showroomLabel(kind), kind));
  const now = Date.now();
  for (const row of rows) {
    const key = row.partner ? `partner:${row.partner.id}` : row.appointment.type;
    const name = row.partner ? partnerName(row.partner) : t(`appointments.type.${row.appointment.type}` as MessageKey);
    const place = places.get(key) ?? blank(name);
    places.set(key, place);
    const one = row.appointment;
    if (one.status === "DONE") {
      place.went += 1;
      if (!place.lastWent || one.at > place.lastWent.at) place.lastWent = one;
    } else if (one.status === "PLANNED" && one.at.getTime() > now) {
      /* The soonest booking still to come. */
      if (!place.next || one.at < place.next.at) place.next = one;
    } else if (one.status === "MISSED" || one.status === "PLANNED") {
      if (!place.other || one.at > place.other.at) place.other = one;
    }
  }

  const select = (name: string, current: string | null, options: { value: string; label: string }[]) => (
    <select name={name} defaultValue={current ?? ""} className="select !py-1 !text-xs">
      {options.map((one) => (
        <option key={one.value} value={one.value}>
          {one.label}
        </option>
      ))}
    </select>
  );
  const notIncluded = sales.filter((sale) => sale.contract.acIncluded === "NO");

  return (
    <Card title={t("clients.wishesTitle")}>
      {/* Air conditioning, a line for each apartment bought. */}
      <p className="label">{t("clients.ac.title")}</p>
      {sales.length === 0 ? (
        <p className="text-sm text-brand-graphite/60">{t("clients.ac.noSale")}</p>
      ) : (
        <form action={setApartmentAc.bind(null, client.id)} data-client-ac>
          <ul className="divide-y divide-brand-line rounded border border-brand-line text-sm">
            {sales.map((sale) => {
              const c = sale.contract;
              return (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2" data-ac-row={c.id}>
                  <span className="font-medium">{apartmentOf(sale)}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    {select(`acIncluded_${c.id}`, c.acIncluded, [
                      { value: "", label: t("clients.ac.notSet") },
                      { value: "YES", label: t("clients.ac.included") },
                      { value: "NO", label: t("clients.ac.notIncluded") },
                    ])}
                    {c.acIncluded === "NO"
                      ? select(`acWanted_${c.id}`, c.acWanted, [
                          { value: "", label: t("clients.wish.notAsked") },
                          { value: "YES", label: t("clients.ac.wants") },
                          { value: "NO", label: t("clients.ac.doesNotWant") },
                          { value: "UNDECIDED", label: t("clients.wish.undecided") },
                        ])
                      : null}
                    {c.acIncluded === "NO" && c.acAnsweredAt && c.acWanted ? (
                      <Pill tone={c.acWanted === "YES" ? "good" : "neutral"}>
                        {t("clients.ac.answered")} {dayAndTime(c.acAnsweredAt, locale)}
                      </Pill>
                    ) : c.acIncluded === "NO" && c.acAskedAt ? (
                      <Pill tone="warn">
                        {t("clients.ac.asked")} {dayAndTime(c.acAskedAt, locale)}
                      </Pill>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <SubmitButton className="btn btn-secondary">{t("common.save")}</SubmitButton>
          </div>
        </form>
      )}
      {notIncluded.length > 0 ? (
        <form action={askAboutAc.bind(null, client.id)} className="mt-2" data-ask-ac>
          {client.email?.trim() ? (
            <SubmitButton className="btn btn-secondary">{t("clients.ac.ask")}</SubmitButton>
          ) : (
            <button type="button" disabled className="btn btn-secondary cursor-not-allowed opacity-45">
              {t("clients.ac.ask")}
            </button>
          )}
          <p className="mt-1 text-xs text-brand-graphite/60">{client.email?.trim() ? t("clients.ac.askHint") : t("clients.ac.noEmail")}</p>
        </form>
      ) : null}

      {/* The showrooms and the partners met. */}
      <p className="label mt-5">{t("clients.visitsTitle")}</p>
      <ul className="divide-y divide-brand-line rounded border border-brand-line text-sm" data-client-visits>
        {[...places.values()].map(({ name, showroom, went, lastWent, next, other }) => {
          /* A missed or unmarked appointment matters only when it came after the last visit. */
          const pending = other && (!lastWent || other.at > lastWent.at) ? other : null;
          /* The last time the showroom had their details; a line is written only when that email went. */
          const lastSent = showroom ? referrals.find((one) => one.showroom === showroom) : null;
          return (
            <li key={name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="font-medium">{name}</span>
              <span className="flex flex-wrap items-center justify-end gap-1">
                {lastWent && (
                  <Pill tone="good">
                    {went > 1
                      ? `${t("clients.visit.wentTimes").replace("{n}", String(went))} ${dayAndTime(lastWent.at, locale)}`
                      : `${t("clients.visit.went")} ${dayAndTime(lastWent.at, locale)}`}
                  </Pill>
                )}
                {pending &&
                  (pending.status === "MISSED" ? (
                    <Pill tone="bad">
                      {t("clients.visit.missed")} {dayAndTime(pending.at, locale)}
                    </Pill>
                  ) : (
                    <Pill tone="warn">
                      {t("clients.visit.unmarked")} {dayAndTime(pending.at, locale)}
                    </Pill>
                  ))}
                {next && (
                  <Pill tone="teal">
                    {t("clients.visit.booked")} {dayAndTime(next.at, locale)}
                  </Pill>
                )}
                {!lastWent && !pending && !next && <Pill tone="neutral">{t("clients.visit.notYet")}</Pill>}
                {lastSent ? (
                  <Pill tone={lastSent.clientEmailedAt ? "teal" : "warn"}>
                    {t("clients.showroom.sent")} {dayAndTime(lastSent.sentAt, locale)}
                    {lastSent.clientEmailedAt ? "" : `. ${t("clients.showroom.clientNotTold")}`}
                  </Pill>
                ) : null}
                {showroom ? (
                  <form action={sendClientToShowroom.bind(null, client.id, showroom)} className="inline" data-send-showroom={showroom}>
                    {(reachable.get(showroom) ?? 0) > 0 ? (
                      <SubmitButton className="btn btn-secondary !px-3 !py-1 !text-xs">
                        {(lastSent ? t("clients.showroom.sendAgain") : t("clients.showroom.send")).replace("{partner}", name)}
                      </SubmitButton>
                    ) : (
                      <button type="button" disabled className="btn btn-secondary !px-3 !py-1 !text-xs cursor-not-allowed opacity-45">
                        {t("clients.showroom.send").replace("{partner}", name)}
                      </button>
                    )}
                  </form>
                ) : null}
              </span>
              {showroom && (reachable.get(showroom) ?? 0) === 0 ? (
                <p className="w-full text-xs text-[color:var(--color-warning)]">{t("clients.showroom.nobody").replace("{partner}", name)}</p>
              ) : showroom ? (
                <p className="w-full text-right text-xs text-brand-graphite/60" data-showroom-to={showroom}>
                  {t("clients.showroom.goesTo").replace("{people}", receivers.get(showroom) ?? "")}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs text-brand-graphite/60">{t("clients.showroom.hint")}</p>
    </Card>
  );
}

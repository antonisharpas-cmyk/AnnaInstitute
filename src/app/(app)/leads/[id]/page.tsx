import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agents, clients, leads, projects } from "@/db/schema";
import { clientStages, interestsOf, moveViewingStages } from "@/lib/leadOrigin";
import { interestWords, leadFormData, originLabels } from "@/lib/leadFormData";
import LeadOriginFields from "@/components/leads/LeadOriginFields";
import StageForm from "@/components/leads/StageForm";
import Disclosure from "@/components/Disclosure";
import InterestPicker from "@/app/personal-information/InterestPicker";
import { baseOf } from "@/lib/choices/lists";
import { getTranslator, type MessageKey } from "@/i18n";
import { leadStatusTone, notesForLead } from "@/lib/leads";
import { BackLink, Card, PageHeader, Pill } from "@/components/ui";
import SubmitButton from "@/components/SubmitButton";
import ProfileCard from "@/components/ProfileCard";
import NoteList from "@/components/NoteList";
import Pagination, { pageOf, pageWords } from "@/components/Pagination";
import { whoCanGo } from "@/lib/team";
import { followUpsForLead } from "@/lib/followUps";
import { historyForLead } from "@/lib/leads";
import { optionsFor, shownCode } from "@/lib/choices";
import DateField from "@/components/DateField";
import TimeField from "@/components/TimeField";
import ConfirmButton from "@/components/ConfirmButton";
import TextChannelSwitch from "@/components/TextChannelSwitch";
import { textChannelOf } from "@/lib/textChannel";
import {
  addFollowUp,
  addLeadNote,
  assignLead,
  setLeadTextChannel,
  convertLead,
  deleteFollowUp,
  deleteLead,
  remindLead,
  followUpWithAgent,
  removeLeadNote,
  saveLeadDetails,
  saveLeadInterest,
  saveLeadOrigin,
  setFollowUpStatus,
  setLeadStatus,
} from "../actions";

/** How long it took, in the largest units that read well: "3 days 2 h", "2 h 15 min", "40 min". */
function took(ms: number, t: (key: MessageKey) => string): string {
  const minutes = Math.max(0, Math.round(ms / 60000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return `${days} ${t("leads.took.days")}${hours ? ` ${hours} ${t("leads.took.hours")}` : ""}`;
  if (hours > 0) return `${hours} ${t("leads.took.hours")}${mins ? ` ${mins} ${t("leads.took.minutes")}` : ""}`;
  return `${mins} ${t("leads.took.minutes")}`;
}

const when = (value: Date, locale: string) =>
  new Date(value).toLocaleString(locale === "el" ? "el-GR" : "en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap gap-2 border-b border-brand-line py-2 text-sm last:border-0">
      <span className="w-40 shrink-0 text-xs uppercase tracking-wide text-brand-graphite/60">
        {label}
      </span>
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </div>
  );
}

export default async function LeadPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ fuPage?: string; historyPage?: string }>;
}) {
  const { id } = await params;
  const pages = await searchParams;
  const { locale, t } = await getTranslator();
  /* An appointment booked or done moves the stage by itself, before anything is read. */
  await moveViewingStages();

  const found = await db
    .select({ lead: leads, project: projects, client: clients, introducer: agents })
    .from(leads)
    .leftJoin(projects, eq(projects.id, leads.projectId))
    .leftJoin(clients, eq(clients.id, leads.clientId))
    .leftJoin(agents, eq(agents.id, leads.agentId))
    .where(eq(leads.id, id))
    .limit(1);

  const row = found[0];
  if (!row) notFound();
  const { lead, project, client, introducer } = row;

  const notes = await notesForLead(id);
  const [asked, forms, introducerClient] = await Promise.all([
    interestsOf(id),
    leadFormData(t, lead),
    lead.introducerClientId
      ? db.select().from(clients).where(eq(clients.id, lead.introducerClientId)).limit(1).then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
  ]);
  /* A lead that became a client goes on to a reservation and a sale on the client's own apartments. */
  const clientStage = lead.clientId ? (await clientStages([lead.clientId])).get(lead.clientId) ?? null : null;

  /* The office, for whoever this lead belongs to, and what is next on it. */
  const [team, followUps, history] = await Promise.all([
    whoCanGo(),
    /* What happens next on this lead, which is the one thing a list of
       notes never tells anybody. */
    followUpsForLead(id),
    /* Everything that has happened to this lead, read from the audit trail
       so it cannot disagree with what was actually done. */
    historyForLead(id),
  ]);
  /* The follow ups ten at a time and the history twenty five at a time, each with its own page numbers. */
  const followUpsShown = pageOf(followUps, pages, 10, "fuPage");
  const historyShown = pageOf(history, pages, 25, "historyPage");

  const name = [lead.firstName, lead.lastName].filter(Boolean).join(" ") || "?";
  /* "CONTACTED to LOST" in the office's words for the stages. */
  const stageWord = (code: string) => {
    const word = t(`leads.status.${code}` as MessageKey);
    return word === `leads.status.${code}` ? code : word;
  };
  const stageWords = (detail: string) =>
    detail.replace(/^([A-Z_]+(?:~\S+)?) to ([A-Z_]+(?:~[^\s,]+)?)/, (_all, from: string, to: string) => `${stageWord(from)} to ${stageWord(to)}`).replace(/^([A-Z_]+)$/, (_all, only: string) => stageWord(only));

  /*
   * Once a client, the lead is the record of how they arrived and nothing
   * more. It reads exactly as it did, and every change is made on the client,
   * so there is one place to keep up to date rather than two.
   */
  const locked = lead.status === "CONVERTED";
  /* The statuses the office picks from, in its own order and words, and the
     lead's own one even if it has since been made inactive. */
  const statusOptions = await optionsFor("leadStatus", t, { current: shownCode(lead.status, lead.statusChoice) }).then(
    (all) => all.filter((one) => one.value !== "NEW" && one.value !== "CONVERTED"),
  );

  return (
    <>
      <BackLink href="/leads" label={t("leads.backToLeads")} />
      <PageHeader
        title={name}
        subtitle={`${t("leads.received")} ${when(lead.createdAt, locale)}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            {/* What we have, sent to this enquiry, with the development they asked about already ticked. */}
            {!locked && lead.email ? (
              <Link
                href={`/campaigns/new?template=projects_showcase&audience=LEADS&leads=${lead.id}${lead.projectId ? `&project=${lead.projectId}` : ""}`}
                className="btn btn-secondary !px-3 !py-1 !text-xs"
                data-send-developments
                prefetch={false}
              >
                {t("leads.sendDevelopments")}
              </Link>
            ) : null}
            {/* A polite follow up on what we sent them, by email, now. */}
            {!locked && lead.email ? (
              <form action={remindLead.bind(null, lead.id)} data-lead-reminder>
                <SubmitButton className="btn btn-secondary !px-3 !py-1 !text-xs">{t("leads.sendReminder")}</SubmitButton>
              </form>
            ) : null}
            {/* A lead an agent brought: ask the agent for news, by email, now. */}
            {!locked && introducer ? (
              <form action={followUpWithAgent.bind(null, lead.id)} data-agent-follow-up>
                <SubmitButton className="btn btn-secondary !px-3 !py-1 !text-xs">{t("leads.followUpAgent")}</SubmitButton>
              </form>
            ) : null}
            <Pill tone={leadStatusTone(lead.status) as "good" | "warn" | "neutral"}>
              {t(`leads.status.${shownCode(lead.status, lead.statusChoice)}` as MessageKey)}
            </Pill>
            {/* Once a client: how far they have gone, from their own apartments. */}
            {clientStage ? (
              <Pill tone="good">
                {t("leads.reached")} {t(`leads.status.${clientStage}` as MessageKey)}
              </Pill>
            ) : null}
          </div>
        }
      />

      {locked ? (
        <div className="card mb-4 flex flex-wrap items-center justify-between gap-3 border-[color:var(--color-success,#2f855a)] p-3 text-sm">
          <span>{t("leads.lockedClient")}</span>
          {client ? (
            <Link href={`/clients/${client.id}`} className="btn btn-primary !px-3 !py-1 !text-xs" prefetch={false}>
              {t("leads.openClient")}
            </Link>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {/*
            No appointments card here.

            A lead is followed up, and a follow up is the thing with the
            date on it and the nagging attached. Two cards asking for the next
            contact, one of them without the nagging, is how an office ends up
            keeping the same thing in two places and trusting neither. Meetings
            with somebody who is still only a lead are arranged from the
            appointments section itself, which lists leads as well as
            clients.
          */}
          {/* Their details, put right in place while they are still a lead. */}
          {locked ? null : (
            <ProfileCard
              title={t("leads.details")}
              action={saveLeadDetails.bind(null, id)}
              labels={{ edit: t("common.edit"), save: t("common.save"), cancel: t("common.cancel") }}
              fields={[
                { name: "firstName", label: t("common.name"), value: lead.firstName ?? "" },
                { name: "lastName", label: t("common.surname"), value: lead.lastName ?? "" },
                { name: "email", label: t("leads.email"), value: lead.email ?? "", kind: "email" },
                { name: "phone", label: t("leads.phone"), value: lead.phone ?? "", kind: "tel" },
                { name: "country", label: t("clients.country"), value: lead.country ?? "" },
                { name: "message", label: t("leads.theirWords"), value: lead.message ?? "", kind: "textarea" },
              ]}
            />
          )}

          <Card title={t("leads.theEnquiry")}>
            {/* While it is still a lead, these are on the card above, where they can be changed. */}
            {locked ? (
              <>
                <Line label={t("leads.email")}>
                  {lead.email ? <a href={`mailto:${lead.email}`}>{lead.email}</a> : ""}
                </Line>
                <Line label={t("leads.phone")}>
                  {lead.phone ? <a href={`tel:${lead.phone}`}>{lead.phone}</a> : ""}
                </Line>
              </>
            ) : null}
            {/* What they asked about, once: each development, and the apartments in it. */}
            {asked.length > 0 ? (
              <>
                <Line label={t("leads.project")}>
                  {asked.map((one, index) => (
                    <span key={one.id}>
                      {index > 0 ? ", " : ""}
                      <Link href={`/projects/${one.id}`} className="hover:underline">
                        {one.name}
                      </Link>
                    </span>
                  ))}
                </Line>
                <Line label={t("leads.unitCode")}>
                  {asked.some((one) => one.units.length > 0)
                    ? asked
                        .flatMap((one) =>
                          one.units.map(
                            (unit) =>
                              `${asked.length > 1 ? `${one.name} ` : ""}${unit.code}${unit.status && unit.status !== "AVAILABLE" ? ` (${t(`units.status.${unit.status}` as MessageKey)})` : ""}`,
                          ),
                        )
                        .join(", ")
                    : /* An older lead keeps the apartment as it was typed. */
                      lead.unitCode || t("leads.pick.anyApartment")}
                </Line>
              </>
            ) : project || lead.projectName ? (
              /* An older lead, written before the developments were a list. */
              <Line label={t("leads.project")}>
                {project ? (
                  <Link href={`/projects/${project.id}`} className="hover:underline">
                    {project.name}
                  </Link>
                ) : (
                  lead.projectName
                )}
                {lead.unitCode ? ` . ${lead.unitCode}` : ""}
              </Line>
            ) : null}
            {lead.interest ? <Line label={t("leads.about")}>{lead.interest}</Line> : null}
            {lead.budget ? (
              <Line label={t("leads.budget")}>
                {forms.budget.find((one) => one.value === lead.budget)?.label ?? lead.budget}
              </Line>
            ) : null}
            {lead.purpose ? (
              <Line label={t("leads.purpose")}>
                {forms.purpose.find((one) => one.value === lead.purpose)?.label ?? lead.purpose}
              </Line>
            ) : null}
            {locked && lead.country ? <Line label={t("clients.country")}>{lead.country}</Line> : null}
            {locked ? null : (
              <div className="mt-3" data-edit-interest>
                <Disclosure showLabel={t("leads.changeInterest")} hideLabel={t("common.cancel")} tone="secondary">
                  <form action={saveLeadInterest.bind(null, id)} className="space-y-3">
                    <div>
                      <p className="label">{t("leads.developmentAndApartment")}</p>
                      <InterestPicker
                        developments={forms.developments}
                        words={interestWords(t)}
                        initialProjects={asked.map((one) => one.id)}
                        initialUnits={asked.flatMap((one) => one.units.map((unit) => unit.id))}
                      />
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="label" htmlFor="budget">{t("leads.budget")}</label>
                        <select id="budget" name="budget" defaultValue={lead.budget ?? ""} className="select">
                          <option value="">{t("leads.chooseOne")}</option>
                          {forms.budget.map((one) => (
                            <option key={one.value} value={one.value}>{one.label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="label" htmlFor="purpose">{t("leads.purpose")}</label>
                        <select id="purpose" name="purpose" defaultValue={lead.purpose ?? ""} className="select">
                          <option value="">{t("leads.chooseOne")}</option>
                          {forms.purpose.map((one) => (
                            <option key={one.value} value={one.value}>{one.label}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <SubmitButton>{t("common.save")}</SubmitButton>
                  </form>
                </Disclosure>
              </div>
            )}
            {locked && lead.message ? (
              <div className="mt-3 border-t border-brand-line pt-3">
                <p className="label">{t("leads.theirWords")}</p>
                <pre className="whitespace-pre-wrap font-sans text-sm text-brand-graphite">
                  {lead.message}
                </pre>
              </div>
            ) : null}
            <p className="mt-3 border-t border-brand-line pt-3 text-xs text-brand-graphite/60">
              {lead.consent ? t("leads.consentTicked") : t("leads.noConsent")}
              {lead.consentText ? `: ${lead.consentText}` : ""}
            </p>
          </Card>

          <Card title={t("leads.whereFrom")}>
            {lead.contactMethod ? (
              <Line label={t("leads.howContacted")}>
                {baseOf(lead.contactMethod) === "UNKNOWN" ? (
                  <span className="text-[color:var(--color-warning)]">{t("leads.stillToAsk")}</span>
                ) : (
                  <>
                    {t(`leads.contactBy.${lead.contactMethod}` as MessageKey)}
                    {lead.contactOther ? ` . ${lead.contactOther}` : ""}
                  </>
                )}
              </Line>
            ) : (
              /* An older lead: the one Came from it was given, until somebody answers the two questions. */
              <Line label={t("leads.camefrom")}>
                {t(`leads.source.${shownCode(lead.sourceKind, lead.sourceChoice)}` as MessageKey)}
                {lead.sourceKind === "OTHER" && lead.source ? ` . ${lead.source}` : ""}
              </Line>
            )}
            <Line label={t("leads.whereFound")}>
              {lead.foundUs && baseOf(lead.foundUs) === "UNKNOWN" ? (
                <span className="text-[color:var(--color-warning)]">{t("leads.stillToAsk")}</span>
              ) : lead.foundUs ? (
                <>
                  {t(`leads.foundUsBy.${lead.foundUs}` as MessageKey)}
                  {lead.foundUsOther ? ` . ${lead.foundUsOther}` : ""}
                </>
              ) : (
                <span className="text-brand-graphite/60">{t("leads.notAsked")}</span>
              )}
            </Line>
            {/* Who introduced them: a client or a friend here, an agent further down where it always was. */}
            {introducerClient ? (
              <Line label={t("leads.introducedBy")}>
                <Link href={`/clients/${introducerClient.id}`} className="text-brand-teal-dark hover:underline">
                  {[introducerClient.firstName, introducerClient.lastName].filter(Boolean).join(" ")}
                </Link>
                {introducerClient.phone ? <span className="text-brand-graphite/70">{` . ${introducerClient.phone}`}</span> : null}
                {introducerClient.email ? <span className="text-brand-graphite/70">{` . ${introducerClient.email}`}</span> : null}
              </Line>
            ) : lead.introducerName ? (
              <Line label={t("leads.introducedBy")}>
                {lead.introducerName}
                {lead.introducerPhone ? (
                  <>
                    {" . "}
                    <a href={`tel:${lead.introducerPhone}`} className="hover:underline">{lead.introducerPhone}</a>
                  </>
                ) : null}
              </Line>
            ) : null}
            {lead.webSource ? (
              <Line label={t("leads.webSource")}>
                {t(`leads.webSourceOf.${lead.webSource}` as MessageKey)}
                {lead.webCampaign ? ` . ${t("leads.webCampaign")}: ${lead.webCampaign}` : ""}
                {lead.webAd ? ` . ${t("leads.webAd")}: ${lead.webAd}` : ""}
              </Line>
            ) : null}
            {/* The time it took to get back to them: from the moment it arrived to the first move on from New. */}
            <Line label={t("leads.firstContact")}>
              {lead.firstContactAt ? (
                <>
                  {when(lead.firstContactAt, locale)}
                  <span className="text-brand-graphite/70">{` . ${t("leads.firstContactAfter").replace("{time}", took(lead.firstContactAt.getTime() - lead.createdAt.getTime(), t))}`}</span>
                </>
              ) : lead.status !== "NEW" ? (
                /* Moved on before the CRM kept the time. */
                <span className="text-brand-graphite/60">{t("leads.firstContactUnknown")}</span>
              ) : (
                <span className="text-[color:var(--color-warning)]">
                  {t("leads.notContactedYet").replace("{time}", took(Date.now() - lead.createdAt.getTime(), t))}
                </span>
              )}
            </Line>
            {lead.formName ? <Line label={t("leads.formName")}>{lead.formName}</Line> : null}
            {lead.pageUrl ? (
              <Line label={t("leads.pageUrl")}>
                <span className="break-all font-mono text-xs">{lead.pageUrl}</span>
              </Line>
            ) : null}
            {lead.referrer ? (
              <Line label={t("leads.referrer")}>
                <span className="break-all font-mono text-xs">{lead.referrer}</span>
              </Line>
            ) : null}
            {introducer ? (
              <Line label={introducerClient || lead.introducerName ? t("contracts.agent") : t("leads.agentIntroduced")}>
                <Link
                  href={`/agents/${introducer.id}`}
                  className="text-brand-teal-dark hover:underline"
                >
                  {introducer.name}
                </Link>
              </Line>
            ) : null}
            <Line label={t("clients.marketing")}>
              {lead.consent ? (
                <Pill tone="good">{t("clients.marketingOn")}</Pill>
              ) : (
                <Pill tone="warn">{t("clients.marketingOff")}</Pill>
              )}
            </Line>
            {lead.utmSource || lead.utmMedium || lead.utmCampaign ? (
              <Line label={t("leads.campaign")}>
                {[lead.utmSource, lead.utmMedium, lead.utmCampaign].filter(Boolean).join(" . ")}
              </Line>
            ) : null}
            {/* The two questions answered again, or for the first time on an older lead. */}
            <div className="mt-3" data-edit-origin>
              <Disclosure showLabel={t("leads.changeOrigin")} hideLabel={t("common.cancel")} tone="secondary">
                <form action={saveLeadOrigin.bind(null, id)} className="space-y-3">
                  <LeadOriginFields
                    contactOptions={forms.contact}
                    foundUsOptions={forms.foundUs}
                    webSourceOptions={forms.webSource}
                    agents={forms.agents}
                    clients={forms.clients}
                    labels={originLabels(t)}
                    initial={lead}
                  />
                  <SubmitButton>{t("common.save")}</SubmitButton>
                </form>
              </Disclosure>
            </div>
          </Card>

          {/*
            What happens next, above the record of what has happened.

            The office reads this card first: the next meeting or call, the day,
            and a line about what it is for. It is pending from the moment it is
            written, it appears in the notifications the evening before, and it
            stays there until somebody presses Done, which is the only way it
            stops asking.
          */}
          <div id="lead-follow-ups" className="scroll-mt-24">
          <Card title={t("leads.followUps")}>
            {locked ? null : (
            <form
              action={addFollowUp.bind(null, id)}
              className="mb-4 grid gap-3 rounded border border-brand-line bg-brand-surface p-3 sm:grid-cols-[1fr_1fr_2fr_auto]"
            >
              <div>
                <label className="label" htmlFor="followUpDay">
                  {t("leads.followUpDay")}
                </label>
                <DateField id="followUpDay" name="day" required />
              </div>
              <div>
                <label className="label" htmlFor="followUpTime">
                  {t("appointments.time")}
                </label>
                <TimeField id="followUpTime" name="time" locale={locale} />
              </div>
              <div>
                <label className="label" htmlFor="followUpNote">
                  {t("leads.followUpNote")}
                </label>
                <input
                  id="followUpNote"
                  name="note"
                  placeholder={t("leads.followUpNoteHint")}
                  className="input"
                />
              </div>
              <div className="flex items-end">
                <SubmitButton>{t("common.save")}</SubmitButton>
              </div>
            </form>
            )}

            {followUps.length === 0 ? (
              <p className="text-sm text-brand-graphite/60">{t("leads.followUpNone")}</p>
            ) : (
              <ul className="divide-y divide-brand-line text-sm">
                {followUpsShown.rows.map((one) => (
                  <li
                    key={one.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                  >
                    <span className="min-w-0">
                      <span className="font-semibold">{when(one.at, locale)}</span>
                      {one.note ? (
                        <span className="block text-xs text-brand-graphite/70">{one.note}</span>
                      ) : null}
                    </span>
                    <span className="flex flex-wrap items-center gap-2">
                      <Pill tone={one.status === "DONE" ? "good" : one.status === "CANCELLED" ? "bad" : "warn"}>
                        {t(
                          one.status === "DONE"
                            ? "leads.followUpDone"
                            : one.status === "CANCELLED"
                              ? "appointments.cancelled"
                              : "leads.followUpPending",
                        )}
                      </Pill>
                      {locked ? null : (
                      <>
                      <form
                        action={setFollowUpStatus.bind(
                          null,
                          one.id,
                          id,
                          one.status === "PENDING" ? "DONE" : "PENDING",
                        )}
                      >
                        <SubmitButton className="btn btn-secondary !px-3 !py-1 !text-xs">
                          {t(
                            one.status === "PENDING"
                              ? "leads.followUpMarkDone"
                              : "leads.followUpReopen",
                          )}
                        </SubmitButton>
                      </form>
                      {one.status === "PENDING" ? (
                        <form action={setFollowUpStatus.bind(null, one.id, id, "CANCELLED")}>
                          <SubmitButton className="btn btn-secondary !px-3 !py-1 !text-xs">
                            {t("followUps.cancel")}
                          </SubmitButton>
                        </form>
                      ) : null}
                      <ConfirmButton
                        action={deleteFollowUp.bind(null, one.id, id)}
                        label={t("common.delete")}
                        confirm={t("remove.sure")}
                      />
                      </>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <Pagination basePath={`/leads/${id}`} params={pages} pageKey="fuPage" anchor="lead-follow-ups" info={followUpsShown.info} labels={pageWords(t)} />
          </Card>
          </div>

          {/*
            The record, not a box. Each note keeps the day it was written and
            who wrote it, newest first, ten at a time with arrows back through
            the older ones. Nothing here is ever typed over.
          */}
          <Card
            title={t("leads.notes")}
            action={
              <span className="text-xs text-brand-graphite/60">
                {notes.length} {t("leads.noteCount")}
              </span>
            }
          >
            {locked ? null : (
            <form action={addLeadNote.bind(null, id)} className="mb-4 space-y-2">
              <textarea
                name="body"
                rows={3}
                required
                placeholder={t("leads.notePlaceholder")}
                className="textarea"
              />
              <SubmitButton>{t("leads.noteAdd")}</SubmitButton>
            </form>
            )}

            <NoteList
              notes={notes.map((note) => ({
                id: note.id,
                body: note.body,
                when: when(note.createdAt, locale),
                writtenBy: note.writtenBy,
              }))}
              labels={{
                none: t("leads.noteNone"),
                by: t("leads.noteBy"),
                older: t("leads.noteOlder"),
                newer: t("leads.noteNewer"),
                of: t("common.of"),
                delete: t("common.delete"),
              }}
              remove={removeLeadNote.bind(null, id)}
            />
          </Card>

          {/*
            What has happened to this lead, in order.

            The status moves, who it was given to, the follow ups made and
            answered, the notes, the appointments, the conversion. It is read
            out of the audit trail, which is written by the actions themselves,
            so nothing here is a second copy of anything.
          */}
          <div id="lead-history" className="scroll-mt-24">
          <Card title={t("leads.history")}>
            {history.length === 0 ? (
              <p className="text-sm text-brand-graphite/60">{t("leads.historyNone")}</p>
            ) : (
              <ol className="divide-y divide-brand-line text-sm">
                {historyShown.rows.map((line) => (
                  <li key={line.id} className="flex flex-wrap items-baseline gap-2 py-2">
                    <span className="w-40 shrink-0 text-xs text-brand-graphite/60">
                      {when(line.at, locale)}
                    </span>
                    <span className="min-w-0 flex-1">
                      {line.said}
                      {line.detail ? (
                        <span className="text-brand-graphite/70">{` . ${line.kind === "status" ? stageWords(line.detail) : line.detail}`}</span>
                      ) : null}
                      {line.who ? (
                        <span className="block text-xs text-brand-graphite/55">{line.who}</span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            <Pagination basePath={`/leads/${id}`} params={pages} pageKey="historyPage" anchor="lead-history" info={historyShown.info} labels={pageWords(t)} />
          </Card>
          </div>

          {lead.payload ? (
            <Card title={t("leads.raw")}>
              <p className="mb-2 text-xs text-brand-graphite/60">{t("leads.rawNote")}</p>
              <pre className="overflow-x-auto rounded border border-brand-line bg-brand-surface p-3 font-mono text-xs">
                {lead.payload}
              </pre>
            </Card>
          ) : null}
        </div>

        <div className="space-y-4">
          {locked ? null : (
          <>
          {/* How the office texts this lead: the appointment messages and campaigns follow it. */}
          <TextChannelSwitch
            action={setLeadTextChannel.bind(null, id)}
            current={textChannelOf(lead.textChannel)}
            labels={{ title: t("people.textBy"), hint: t("people.textByHint"), sms: "SMS", none: t("people.textNone") }}
          />

          {/* Whose enquiry this is. Changed here without opening the form. */}
          <Card title={t("appointments.assignedTo")}>
            <form action={assignLead.bind(null, id)} className="flex flex-wrap gap-2">
              <select
                name="assignedToId"
                defaultValue={lead.assignedToId ?? ""}
                className="select"
              >
                <option value="">{t("appointments.nobody")}</option>
                {team.map((one) => (
                  <option key={one.id} value={one.id}>
                    {one.name}
                  </option>
                ))}
              </select>
              <SubmitButton className="btn btn-secondary">{t("common.save")}</SubmitButton>
            </form>
          </Card>

          <Card title={t("leads.moveTo")}>
            {/*
              New is written by the CRM when the lead arrives, so it is only in
              the list while the lead still holds it: nobody moves a lead back
              to new. Became a client makes the client and leaves the list.
              No answer, Not qualified and Lost ask why.
            */}
            <StageForm
              action={setLeadStatus.bind(null, id)}
              current={shownCode(lead.status, lead.statusChoice)}
              options={[
                ...(lead.status === "NEW" ? [{ value: "NEW", label: t("leads.status.NEW") }] : []),
                ...statusOptions,
                ...(lead.clientId ? [] : [{ value: "CONVERTED", label: t("leads.status.CONVERTED") }]),
              ]}
              reasons={await optionsFor("leadStopReason", t, { current: lead.stopReason })}
              currentReason={lead.stopReason}
              currentComment={lead.stopComment}
              labels={{
                save: t("common.save"),
                reason: t("leads.stopReason"),
                comment: t("leads.stopComment"),
                choose: t("leads.chooseOne"),
                commentOther: t("leads.stopCommentOther"),
              }}
            />
            {lead.stopReason ? (
              <p className="mt-2 text-xs text-brand-graphite/70" data-current-reason>
                {t("leads.stopReason")}: {t(`leads.stopReasonOf.${lead.stopReason}` as MessageKey)}
                {lead.stopComment ? ` . ${lead.stopComment}` : ""}
              </p>
            ) : null}
            <p className="mt-2 text-xs text-brand-graphite/60">{t("leads.stagesAuto")}</p>
          </Card>

          </>
          )}

          <Card title={t("leads.convert")}>
            {client ? (
              <>
                <p className="mb-3 text-sm text-brand-graphite/70">{t("leads.alreadyClient")}</p>
                <Link href={`/clients/${client.id}`} className="btn btn-primary">
                  {t("leads.openClient")}
                </Link>
              </>
            ) : (
              <form action={convertLead.bind(null, id)} className="space-y-3">
                <p className="text-xs text-brand-graphite/60">{t("leads.convertNote")}</p>
                <div>
                  <label className="label" htmlFor="firstName">
                    {t("common.name")}
                  </label>
                  <input
                    id="firstName"
                    name="firstName"
                    defaultValue={lead.firstName ?? ""}
                    className="input"
                  />
                </div>
                <div>
                  <label className="label" htmlFor="lastName">
                    {t("common.surname")}
                  </label>
                  <input
                    id="lastName"
                    name="lastName"
                    defaultValue={lead.lastName ?? ""}
                    className="input"
                  />
                </div>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="optIn"
                    defaultChecked={lead.consent}
                    className="mt-0.5"
                  />
                  <span>{t("clients.marketingOn")}</span>
                </label>
                <p className="text-xs text-brand-graphite/60">{t("leads.consentNote")}</p>
                <button type="submit" className="btn btn-primary">
                  {t("leads.convert")}
                </button>
              </form>
            )}
          </Card>

          {locked ? null : (
          <Card>
            <form action={deleteLead.bind(null, id)}>
              <button type="submit" className="btn btn-secondary !text-xs">
                {t("leads.deleteLead")}
              </button>
            </form>
          </Card>
          )}
        </div>
      </div>
    </>
  );
}

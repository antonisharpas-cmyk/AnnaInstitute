"use client";

import { useState } from "react";
import SearchSelect from "@/components/SearchSelect";
import { baseOf } from "@/lib/choices/lists";
import { introducerKind, isWebsiteForm, needsAgent } from "@/lib/leadOriginRules";

/*
 * The two questions every lead answers, and what each answer opens.
 *
 * How they contacted us: a website form opens its Source, Campaign and Ad.
 * Where they found us: Other opens a box for where. Agent, Friend / referral
 * and Existing client open Introduced by: the agent or the client searched for
 * by name, with their phone and email shown once chosen, or the friend's name
 * and phone typed.
 */

type Option = { value: string; label: string };
type Person = { id: string; name: string; phone: string; email: string };

export type OriginValues = {
  contactMethod?: string | null;
  contactOther?: string | null;
  foundUs?: string | null;
  foundUsOther?: string | null;
  agentId?: string | null;
  introducerClientId?: string | null;
  introducerName?: string | null;
  introducerPhone?: string | null;
  webSource?: string | null;
  webCampaign?: string | null;
  webAd?: string | null;
};

export type OriginLabels = {
  contact: string;
  contactOther: string;
  foundUs: string;
  foundUsOther: string;
  choose: string;
  introducedBy: string;
  agent: string;
  client: string;
  friendName: string;
  friendPhone: string;
  search: string;
  noMatch: string;
  webSource: string;
  webCampaign: string;
  webAd: string;
  optional: string;
  phone: string;
  email: string;
};

/** How to reach the person chosen: their phone and email, once one is chosen. */
function Reach({ person, labels }: { person?: Person; labels: OriginLabels }) {
  if (!person || (!person.phone && !person.email)) return null;
  return (
    <p className="mt-2 text-xs text-brand-graphite/70" data-introducer-info>
      {person.phone ? (
        <>
          {labels.phone}: <a href={`tel:${person.phone}`} className="hover:underline">{person.phone}</a>
        </>
      ) : null}
      {person.phone && person.email ? " . " : null}
      {person.email ? (
        <>
          {labels.email}: <a href={`mailto:${person.email}`} className="hover:underline">{person.email}</a>
        </>
      ) : null}
    </p>
  );
}

export default function LeadOriginFields({
  contactOptions,
  foundUsOptions,
  webSourceOptions,
  agents,
  clients,
  initial = {},
  labels,
  onContactChange,
}: {
  contactOptions: Option[];
  foundUsOptions: Option[];
  webSourceOptions: Option[];
  agents: Person[];
  clients: Person[];
  initial?: OriginValues;
  labels: OriginLabels;
  onContactChange?: (code: string) => void;
}) {
  const [contact, setContact] = useState(initial.contactMethod ?? "");
  const [found, setFound] = useState(initial.foundUs ?? "");
  const [agentId, setAgentId] = useState(initial.agentId ?? "");
  const [clientId, setClientId] = useState(initial.introducerClientId ?? "");
  const kind = introducerKind(contact, found);
  const agentWanted = needsAgent(contact, found);

  return (
    <div className="grid gap-3 sm:grid-cols-2" data-lead-origin>
      <div>
        <label className="label" htmlFor="contactMethod">
          {labels.contact} *
        </label>
        <select
          id="contactMethod"
          name="contactMethod"
          required
          value={contact}
          onChange={(event) => {
            setContact(event.target.value);
            onContactChange?.(event.target.value);
          }}
          className="select"
        >
          <option value="" disabled>
            {labels.choose}
          </option>
          {contactOptions.map((one) => (
            <option key={one.value} value={one.value}>
              {one.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="foundUs">
          {labels.foundUs} *
        </label>
        <select id="foundUs" name="foundUs" required value={found} onChange={(event) => setFound(event.target.value)} className="select">
          <option value="" disabled>
            {labels.choose}
          </option>
          {foundUsOptions.map((one) => (
            <option key={one.value} value={one.value}>
              {one.label}
            </option>
          ))}
        </select>
      </div>

      {baseOf(contact) === "OTHER" ? (
        <div className="sm:col-start-1">
          <label className="label" htmlFor="contactOther">
            {labels.contactOther}
          </label>
          <input id="contactOther" name="contactOther" defaultValue={initial.contactOther ?? ""} className="input" maxLength={200} />
        </div>
      ) : null}
      {baseOf(found) === "OTHER" ? (
        <div className="sm:col-start-2">
          <label className="label" htmlFor="foundUsOther">
            {labels.foundUsOther} *
          </label>
          <input id="foundUsOther" name="foundUsOther" required defaultValue={initial.foundUsOther ?? ""} className="input" maxLength={200} />
        </div>
      ) : null}

      {/* A website form, typed in from its email: where the visit came from. */}
      {isWebsiteForm(contact) ? (
        <div className="grid gap-3 rounded border border-brand-line bg-brand-surface p-3 sm:col-span-2 sm:grid-cols-3" data-lead-web>
          <div>
            <label className="label" htmlFor="webSource">
              {labels.webSource} *
            </label>
            <select id="webSource" name="webSource" required defaultValue={initial.webSource ?? ""} className="select">
              <option value="" disabled>
                {labels.choose}
              </option>
              {webSourceOptions.map((one) => (
                <option key={one.value} value={one.value}>
                  {one.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="webCampaign">
              {labels.webCampaign} <span className="font-normal normal-case text-brand-graphite/60">({labels.optional})</span>
            </label>
            <input id="webCampaign" name="webCampaign" defaultValue={initial.webCampaign ?? ""} className="input" maxLength={200} />
          </div>
          <div>
            <label className="label" htmlFor="webAd">
              {labels.webAd} <span className="font-normal normal-case text-brand-graphite/60">({labels.optional})</span>
            </label>
            <input id="webAd" name="webAd" defaultValue={initial.webAd ?? ""} className="input" maxLength={200} />
          </div>
        </div>
      ) : null}

      {/* Who introduced them: the agent when either answer is Agent, and a client or a friend by where they found us. */}
      {kind || agentWanted ? (
        <div className="space-y-3 rounded border border-brand-line bg-brand-surface p-3 sm:col-span-2" data-lead-introducer={kind ?? "agent"}>
          <p className="label !mb-0">{labels.introducedBy} *</p>
          {agentWanted ? (
            <div data-introducer-agent>
              <SearchSelect
                id="agentId"
                name="agentId"
                required
                defaultValue={agentId}
                onChange={setAgentId}
                choose={labels.agent}
                searchPlaceholder={labels.search}
                noMatch={labels.noMatch}
                options={agents.map((one) => ({ value: one.id, label: one.name, hint: [one.phone, one.email].filter(Boolean).join(" ") }))}
              />
              <Reach person={agents.find((one) => one.id === agentId)} labels={labels} />
            </div>
          ) : null}
          {kind === "client" ? (
            <div data-introducer-client>
              <SearchSelect
                id="introducerClientId"
                name="introducerClientId"
                required
                defaultValue={clientId}
                onChange={setClientId}
                choose={labels.client}
                searchPlaceholder={labels.search}
                noMatch={labels.noMatch}
                options={clients.map((one) => ({ value: one.id, label: one.name, hint: [one.phone, one.email].filter(Boolean).join(" ") }))}
              />
              <Reach person={clients.find((one) => one.id === clientId)} labels={labels} />
            </div>
          ) : kind === "friend" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="introducerName">
                  {labels.friendName} *
                </label>
                <input id="introducerName" name="introducerName" required defaultValue={initial.introducerName ?? ""} className="input" maxLength={120} />
              </div>
              <div>
                <label className="label" htmlFor="introducerPhone">
                  {labels.friendPhone}
                </label>
                <input id="introducerPhone" name="introducerPhone" type="tel" defaultValue={initial.introducerPhone ?? ""} className="input" maxLength={40} />
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import SubmitButton from "@/components/SubmitButton";
import type { LeadFormState } from "./actions";
import PhoneField from "@/components/PhoneField";
import LeadOriginFields, { type OriginLabels } from "@/components/leads/LeadOriginFields";
import InterestPicker, { type Development, type InterestWords } from "@/app/personal-information/InterestPicker";
import { isWebsiteForm } from "@/lib/leadOriginRules";

/**
 * A lead typed in by hand.
 *
 * The same fields the website sends, so a lead taken on the phone or passed
 * on by an agent sits in the list next to the ones that arrive on their own. The
 * note is where the message goes, whether it came from a form or from whoever
 * took the call.
 *
 * Two things belong here rather than being fixed up afterwards. The agent, which
 * only appears once the lead is said to have come from one, because the
 * person taking the call is the one who knows who passed it on. And consent to
 * be contacted with offers: somebody who says yes on the telephone has said yes,
 * and asking the office to remember to tick a box on another screen later is how
 * a marketing list ends up unlawful.
 */
export default function LeadForm({
  action,
  labels,
  cancelHref,
  team,
  origin,
  interest,
}: {
  action: (prev: LeadFormState, formData: FormData) => Promise<LeadFormState>;
  cancelHref: string;
  labels: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    /** Whether the lead is texted: SMS or none. */
    textBy: string;
    /** "None": no texts at all. */
    textNone: string;
    note: string;
    noteHint: string;
    /** The note's name when the lead is a website form: what they wrote in it. */
    theyWrote: string;
    theyWroteHint: string;
    contactNote: string;
    consent: string;
    consentHint: string;
    save: string;
    cancel: string;
    /** Whose lead this is. */
    assignedTo: string;
    nobody: string;
    country: string;
    countryHint: string;
    development: string;
    budget: string;
    purpose: string;
    choose: string;
    whereFrom: string;
    whatAbout: string;
  };
  /** The office, for the person the lead belongs to. */
  team: { id: string; name: string }[];
  /** The two questions and who can be named as introducing them. */
  origin: {
    contactOptions: { value: string; label: string }[];
    foundUsOptions: { value: string; label: string }[];
    webSourceOptions: { value: string; label: string }[];
    agents: { id: string; name: string; phone: string; email: string }[];
    clients: { id: string; name: string; phone: string; email: string }[];
    labels: OriginLabels;
  };
  /** The developments with their apartments, the budgets and the purposes. */
  interest: {
    developments: Development[];
    words: InterestWords;
    budgets: { value: string; label: string }[];
    purposes: { value: string; label: string }[];
  };
}) {
  const [state, formAction] = useActionState(action, null);
  const was = state?.values ?? {};
  const [contact, setContact] = useState(was.contactMethod ?? "");
  /* The country follows the phone's code until somebody types a country of their own. */
  const [country, setCountry] = useState(was.country ?? "");
  const [countryTyped, setCountryTyped] = useState(Boolean(was.country));

  return (
    /*
      The key changes on every refused attempt, so the form is drawn again with
      what the office typed rather than emptied by React after the action.
    */
    <form key={state?.attempt ?? 0} action={formAction} className="space-y-4">
      {/*
        What went wrong, said where the mistake was made, with everything the
        office typed still on the screen.
      */}
      {state?.error ? (
        <p className="rounded border border-[color:var(--color-negative)] bg-brand-paper px-3 py-2 text-sm text-[color:var(--color-negative)]">
          {state.error}
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="firstName">
            {labels.firstName}
          </label>
          <input
            id="firstName"
            name="firstName"
            defaultValue={was.firstName ?? ""}
            className="input"
          />
        </div>
        <div>
          <label className="label" htmlFor="lastName">
            {labels.lastName}
          </label>
          <input
            id="lastName"
            name="lastName"
            defaultValue={was.lastName ?? ""}
            className="input"
          />
        </div>
        <div>
          <label className="label" htmlFor="email">
            {labels.email}
          </label>
          <input
            id="email"
            name="email"
            defaultValue={was.email ?? ""}
            type="email"
            className="input"
          />
        </div>
        <div>
          <label className="label" htmlFor="phone">
            {labels.phone}
          </label>
          <PhoneField
            id="phone"
            name="phone"
            defaultValue={was.phone}
            onCountry={(name) => {
              if (!countryTyped && name) setCountry(name);
            }}
          />
        </div>
        <div>
          <label className="label" htmlFor="country">
            {labels.country}
          </label>
          <input
            id="country"
            name="country"
            value={country}
            onChange={(event) => {
              setCountry(event.target.value);
              setCountryTyped(true);
            }}
            className="input"
            data-lead-country
          />
          <p className="mt-1 text-xs text-brand-graphite/60">{labels.countryHint}</p>
        </div>
        <div>
          <label className="label" htmlFor="textChannel">
            {labels.textBy}
          </label>
          <select id="textChannel" name="textChannel" defaultValue="SMS" className="select">
            <option value="SMS">SMS</option>
            <option value="NONE">{labels.textNone}</option>
          </select>
        </div>
      </div>

      <p className="text-xs text-brand-graphite/60">{labels.contactNote}</p>

      {/* Where it came from: how they contacted us, where they found us, who introduced them. */}
      <fieldset className="space-y-2 border-t border-brand-line pt-3">
        <legend className="label">{labels.whereFrom}</legend>
        <LeadOriginFields
          contactOptions={origin.contactOptions}
          foundUsOptions={origin.foundUsOptions}
          webSourceOptions={origin.webSourceOptions}
          agents={origin.agents}
          clients={origin.clients}
          labels={origin.labels}
          initial={was}
          onContactChange={setContact}
        />
      </fieldset>

      {/* What they asked about: the developments, the apartments in them, the budget and the purpose. */}
      <fieldset className="space-y-3 border-t border-brand-line pt-3">
        <legend className="label">{labels.whatAbout}</legend>
        <div>
          <p className="label">{labels.development}</p>
          <InterestPicker
            developments={interest.developments}
            words={interest.words}
            initialProjects={(was.projects ?? "").split(",").filter(Boolean)}
            initialUnits={(was.units ?? "").split(",").filter(Boolean)}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="budget">
              {labels.budget}
            </label>
            <select id="budget" name="budget" defaultValue={was.budget ?? ""} className="select">
              <option value="">{labels.choose}</option>
              {interest.budgets.map((one) => (
                <option key={one.value} value={one.value}>
                  {one.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="purpose">
              {labels.purpose}
            </label>
            <select id="purpose" name="purpose" defaultValue={was.purpose ?? ""} className="select">
              <option value="">{labels.choose}</option>
              {interest.purposes.map((one) => (
                <option key={one.value} value={one.value}>
                  {one.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </fieldset>

      {/*
        Whose lead this is.
        
        Beside the source rather than at the bottom, because the two questions
        are asked at the same moment: where did this come from, and who is
        looking after it. A lead with nobody's name on it is the one nobody
        follows up.
      */}
      <div className="sm:w-1/2">
        <label className="label" htmlFor="assignedToId">
          {labels.assignedTo}
        </label>
        <select
          id="assignedToId"
          name="assignedToId"
          className="select"
          defaultValue={was.assignedToId ?? ""}
        >
          <option value="">{labels.nobody}</option>
          {team.map((one) => (
            <option key={one.id} value={one.id}>
              {one.name}
            </option>
          ))}
        </select>
      </div>

      <label className="flex items-start gap-2 rounded border border-brand-line bg-brand-surface p-3 text-sm">
        <input
          type="checkbox"
          name="consent"
          value="on"
          defaultChecked={was.consent === "on"}
          className="mt-0.5"
        />
        <span>
          {labels.consent}
          <span className="mt-0.5 block text-xs text-brand-graphite/60">{labels.consentHint}</span>
        </span>
      </label>

      <div>
        <label className="label" htmlFor="message">
          {isWebsiteForm(contact) ? labels.theyWrote : labels.note}
        </label>
        <textarea
          id="message"
          name="message"
          defaultValue={was.message ?? ""}
          rows={4}
          className="input"
        />
        <p className="mt-1 text-xs text-brand-graphite/60">{isWebsiteForm(contact) ? labels.theyWroteHint : labels.noteHint}</p>
      </div>

      <div className="flex flex-wrap gap-2">
        <SubmitButton>{labels.save}</SubmitButton>
        <Link href={cancelHref} className="btn btn-secondary">
          {labels.cancel}
        </Link>
      </div>
    </form>
  );
}

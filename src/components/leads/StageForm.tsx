"use client";

import { useState } from "react";
import SubmitButton from "@/components/SubmitButton";
import { needsReason } from "@/lib/leadOriginRules";
import { baseOf } from "@/lib/choices/lists";

/*
 * Move to: the stage, and for No answer, Not qualified and Lost the reason,
 * from the list, with a few words. The reason is asked the moment one of the
 * three is chosen, so it is never forgotten and the report can count it.
 */
export default function StageForm({
  action,
  current,
  options,
  reasons,
  currentReason,
  currentComment,
  labels,
}: {
  action: (formData: FormData) => Promise<void>;
  current: string;
  options: { value: string; label: string }[];
  reasons: { value: string; label: string }[];
  currentReason: string | null;
  currentComment: string | null;
  labels: { save: string; reason: string; comment: string; choose: string; commentOther: string };
}) {
  const [stage, setStage] = useState(current);
  const [reason, setReason] = useState(currentReason ?? "");
  return (
    <form action={action} className="space-y-2" data-stage-form>
      <div className="flex flex-wrap gap-2">
        <select name="status" value={stage} onChange={(event) => setStage(event.target.value)} className="select" data-stage>
          {options.map((one) => (
            <option key={one.value} value={one.value}>
              {one.label}
            </option>
          ))}
        </select>
        <SubmitButton className="btn btn-secondary">{labels.save}</SubmitButton>
      </div>
      {needsReason(stage) ? (
        <div className="space-y-2 rounded border border-brand-line bg-brand-surface p-2" data-stop-reason>
          <div>
            <label className="label" htmlFor="stopReason">
              {labels.reason} *
            </label>
            <select id="stopReason" name="stopReason" required value={reason} onChange={(event) => setReason(event.target.value)} className="select">
              <option value="" disabled>
                {labels.choose}
              </option>
              {reasons.map((one) => (
                <option key={one.value} value={one.value}>
                  {one.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="stopComment">
              {labels.comment}
              {baseOf(reason) === "OTHER" ? " *" : ""}
            </label>
            <input
              id="stopComment"
              name="stopComment"
              required={baseOf(reason) === "OTHER"}
              defaultValue={currentComment ?? ""}
              placeholder={baseOf(reason) === "OTHER" ? labels.commentOther : ""}
              maxLength={500}
              className="input"
            />
          </div>
        </div>
      ) : null}
    </form>
  );
}

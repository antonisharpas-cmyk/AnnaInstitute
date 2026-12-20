"use client";

import { useState } from "react";

/** "Where did you find us?", with a box for where when the answer is Other. */
export default function FoundUsField({ options }: { options: { value: string; label: string; other: boolean }[] }) {
  const [picked, setPicked] = useState("");
  const other = options.find((one) => one.value === picked)?.other ?? false;
  return (
    <div className="space-y-2" data-found-us>
      <label className="label" htmlFor="foundUs">
        Where did you find us?
      </label>
      <select id="foundUs" name="foundUs" required value={picked} onChange={(event) => setPicked(event.target.value)} className="select">
        <option value="" disabled>
          Choose…
        </option>
        {options.map((one) => (
          <option key={one.value} value={one.value}>
            {one.label}
          </option>
        ))}
      </select>
      {other ? (
        <input name="foundUsOther" required maxLength={200} placeholder="Please tell us where" className="input" aria-label="Where" />
      ) : null}
    </div>
  );
}

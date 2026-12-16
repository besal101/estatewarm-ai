"use client";

import { useEffect, useState, type FormEvent } from "react";
import { session, aed, type RequirementsDraft, type RequirementsPatch } from "../lib/api";

// Shows what we know about the buyer and lets them correct it directly.
// Unknown values are shown as "not specified", never filled in with a guess.
export function PreferencesForm(props: {
  requirements: RequirementsDraft;
  disabled: boolean;
  onSave: (patch: RequirementsPatch) => void;
}) {
  const r = props.requirements;
  const prov = session.get()?.prov;
  const [minAed, setMinAed] = useState("");
  const [maxAed, setMaxAed] = useState("");
  const [bedrooms, setBedrooms] = useState("");
  const [radiusKm, setRadiusKm] = useState("");

  // Refill the form whenever a new requirements version arrives.
  useEffect(() => {
    setMinAed(r.minBudgetFils === undefined ? "" : String(r.minBudgetFils / 100));
    setMaxAed(r.maxBudgetFils === undefined ? "" : String(r.maxBudgetFils / 100));
    setBedrooms(r.bedrooms === undefined ? "" : String(r.bedrooms));
    setRadiusKm(r.radiusMeters === undefined ? "" : String(r.radiusMeters / 1000));
  }, [r.version, r.minBudgetFils, r.maxBudgetFils, r.bedrooms, r.radiusMeters]);

  function submit(event: FormEvent) {
    event.preventDefault();
    // Send only fields that were filled in and changed. The API validates everything again.
    const patch: RequirementsPatch = {};
    const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
    const min = num(minAed), max = num(maxAed), beds = num(bedrooms), km = num(radiusKm);
    if (min !== undefined && Math.round(min * 100) !== r.minBudgetFils) patch.minBudgetFils = Math.round(min * 100);
    if (max !== undefined && Math.round(max * 100) !== r.maxBudgetFils) patch.maxBudgetFils = Math.round(max * 100);
    if (beds !== undefined && beds !== r.bedrooms) patch.bedrooms = beds;
    if (km !== undefined && Math.round(km * 1000) !== r.radiusMeters) patch.radiusMeters = Math.round(km * 1000);
    if (Object.keys(patch).length > 0) props.onSave(patch);
  }

  const unknown = <em className="muted">not specified</em>;
  return (
    <section className="panel">

      <dl>
        <dt>Intent</dt>
        <dd>{r.intent?.toLowerCase() ?? unknown}</dd>
        <dt>Location</dt>
        <dd>{r.location ?? unknown}</dd>
        <dt>Budget</dt>
        <dd>
          {r.minBudgetFils !== undefined || r.maxBudgetFils !== undefined
            ? `${r.minBudgetFils !== undefined ? aed(r.minBudgetFils) : "any"} – ${r.maxBudgetFils !== undefined ? aed(r.maxBudgetFils) : "any"}`
            : unknown}
        </dd>
        {prov ? <><dt>Area matching</dt><dd>Community or building</dd></> : <><dt>Radius</dt>
        <dd>
          {r.radiusMeters !== undefined ? `${r.radiusMeters / 1000} km` : unknown}
          {r.radiusAssumed && <span className="muted"> (assumed)</span>}
        </dd>
        </>}
        <dt>Bedrooms</dt>
        <dd>{r.bedrooms ?? unknown}</dd>
        <dt>Purpose</dt>
        <dd>{r.purpose?.toLowerCase() ?? unknown}</dd>
        <dt>Payment</dt>
        <dd>{r.paymentMethod?.toLowerCase() ?? unknown}</dd>
      </dl>

      <form onSubmit={submit}>
        <label>
          Min budget (AED)
          <input inputMode="numeric" value={minAed} onChange={(e) => setMinAed(e.target.value)} />
        </label>
        <label>
          Max budget (AED)
          <input inputMode="numeric" value={maxAed} onChange={(e) => setMaxAed(e.target.value)} />
        </label>
        <label>
          Bedrooms
          <input inputMode="numeric" value={bedrooms} onChange={(e) => setBedrooms(e.target.value)} />
        </label>
        {!prov && <label>
          Radius (km)
          <input inputMode="decimal" value={radiusKm} onChange={(e) => setRadiusKm(e.target.value)} />
        </label>}
        <p>
          <button type="submit" disabled={props.disabled}>
            Update preferences
          </button>
        </p>
      </form>
    </section>
  );
}
